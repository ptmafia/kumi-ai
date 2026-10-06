// 应用的安装、授权、Agent 插槽与目录（spec 2026-10-06 §2.2 / §2.5 / §6）。
//
// 应用以 appRef 标识：阶段 1 只有 res:<应用资产 id>（空间内应用），阶段 2 加 store:<上架 id>。
// 每个人在每个空间里各自安装：菜单固定、已授权的权限、插槽绑定都记在 app_installs，所以每个人的菜单可以不一样。
// 权限以「安装时授权的 ∩ 当前 manifest 申请的」为准：新版多申请的权限要安装者再确认（再 install 一次）才生效。
import { In } from "typeorm";
import { isSerializationFailure, isUniqueViolation, repo } from "../../db/data-source.ts";
import { AppData, AppInstalls, StoreListings, Users, type AppInstallRow } from "../../db/entities.ts";
import { fail, id, isAppVisible, now, requireAgentScope, requireEdit, resource, resources, sha, updateResource, type Context } from "../../store";
import type { AppManifest } from "./manifest";
import type { AppAssetData } from "../cloudflare-publish";
import type { Resource } from "../../../shared/types";

/** res:<空间里的应用资产 id> 或 store:<商店上架 id> */
export type AppRef = `res:${string}` | `store:${string}`;
const REF = /^(res|store):[A-Za-z0-9_-]{1,100}$/;

export function parseAppRef(s: string): AppRef {
  if (!REF.test(String(s))) fail(400, "应用标识不合法");
  return s as AppRef;
}
export const refOf = (assetId: string): `res:${string}` => `res:${assetId}`;
export const storeRefOf = (listingId: string): `store:${string}` => `store:${listingId}`;

/**
 * 加载后的应用：来源可以是空间里的应用资产（source:"workspace"），也可以是商店的上架快照（source:"store"）。
 * 安装、能力调用、目录、菜单都只看这里的字段，不关心来源。
 */
export type LoadedApp = {
  ref: AppRef;
  source: "workspace" | "store";
  /** source=workspace：应用资产 id */
  assetId?: string;
  /** source=store：上架 id */
  listingId?: string;
  name: string;
  description: string;
  manifest: AppManifest;
  url: string;
  /** Workers for Platforms 里的脚本名（工具调用签名要用） */
  scriptName: string;
  version: number;
  ownerId: string;
  ownerName?: string;
  /** 空间应用的分享状态；商店应用固定为 "store" */
  visibility: "private" | "workspace" | "store";
  iconData?: string;
  available: boolean;
  unavailableReason?: string;
};

export type AppInstallState = {
  installed: boolean;
  pinned: boolean;
  position: number;
  grantedScopes: string[];
  /** 新版本申请、还没确认的权限（主动撤销过的不算） */
  pendingScopes: string[];
  /** 用户在权限管理里主动撤销的：确认新版本时不会被重新授予 */
  revokedScopes: string[];
  agentBindings: Record<string, string>;
  unboundSlots: string[];
  /** 可以调用这个应用的工具的 Agent（spec 2026-10-06 §8.5） */
  toolAgents: string[];
  /** 新版本的工具或出网主机与确认时不同：工具暂停，等重新确认（审查 I4） */
  toolsChanged: boolean;
};

export type AppSummary = {
  ref: AppRef;
  source: "workspace" | "store";
  name: string;
  description: string;
  iconUrl?: string;
  url: string;
  ownerId: string;
  ownerName: string;
  version: number;
  visibility: "private" | "workspace" | "store";
  installs: number;
  installed: boolean;
  pinned: boolean;
  mine: boolean;
  available: boolean;
  unavailableReason?: string;
};

const json = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

function fromAsset(ctx: Context, asset: Resource<AppAssetData>): LoadedApp {
  const d = asset.data;
  const visible = isAppVisible(ctx, asset);
  const unavailableReason = d.unpublishedAt ? "应用已下线" : !visible ? "应用已不再分享" : undefined;
  return {
    ref: refOf(asset.id),
    source: "workspace",
    assetId: asset.id,
    name: d.manifest.name || asset.name,
    description: d.manifest.description || d.description,
    manifest: d.manifest,
    url: d.url,
    scriptName: d.scriptName,
    version: d.version,
    ownerId: d.ownerId,
    visibility: d.visibility,
    ...(d.iconData ? { iconData: d.iconData } : {}),
    available: !unavailableReason,
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

function fromListing(l: import("../../db/entities.ts").StoreListingRow): LoadedApp {
  const unavailableReason = l.status === "listed" ? undefined : "应用已从商店下架";
  return {
    ref: storeRefOf(l.id),
    source: "store",
    listingId: l.id,
    name: l.name,
    description: l.description,
    manifest: JSON.parse(l.manifest) as AppManifest,
    url: l.url,
    scriptName: l.scriptName,
    version: l.sourceVersion,
    ownerId: l.ownerId,
    ownerName: l.ownerName,
    visibility: "store",
    ...(l.iconData ? { iconData: l.iconData } : {}),
    available: !unavailableReason,
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

async function installRow(ctx: Context, ref: AppRef): Promise<AppInstallRow | null> {
  return repo(AppInstalls).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId, appRef: ref });
}

/**
 * 读应用。空间应用看不到（别人的私有应用）时：装过它的人得到 available:false「已不再分享」，没装过的 404。
 * 商店应用对所有空间可见；下架后只有装过的人能看到（available:false）。
 */
export async function loadApp(ctx: Context, ref: AppRef): Promise<LoadedApp> {
  if (ref.startsWith("store:")) {
    const l = await repo(StoreListings).findOneBy({ id: ref.slice(6) });
    if (!l || (l.status !== "listed" && !(await installRow(ctx, ref)))) fail(404, "找不到这个应用");
    return fromListing(l!);
  }
  const r = (await resource(ctx, ref.slice(4), "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (r.data.format !== "app") fail(404, "找不到这个应用");
  if (!isAppVisible(ctx, r) && !(await installRow(ctx, ref))) fail(404, "找不到这个应用");
  return fromAsset(ctx, r);
}

/** 插槽：manifest 声明的 agents。绑定指向已删除的 Agent 也算未绑定。 */
async function stateOf(ctx: Context, app: LoadedApp, row: AppInstallRow | null): Promise<AppInstallState> {
  const granted = row ? json<string[]>(row.grantedScopes, []) : [];
  const revoked = row ? json<string[]>(row.revokedScopes, []) : [];
  const bindings = row ? json<Record<string, string>>(row.agentBindings, {}) : {};
  const agentIds = new Set((await resources(ctx, "agent")).map((a) => a.id));
  const liveBindings = Object.fromEntries(Object.entries(bindings).filter(([slot, aid]) => app.manifest.agents[slot] && agentIds.has(aid)));
  return {
    installed: !!row,
    pinned: !!row?.pinned,
    position: row?.position ?? 0,
    grantedScopes: granted.filter((s) => app.manifest.permissions.includes(s)),
    pendingScopes: app.manifest.permissions.filter((s) => !granted.includes(s) && !revoked.includes(s)),
    revokedScopes: revoked.filter((s) => app.manifest.permissions.includes(s)),
    agentBindings: liveBindings,
    unboundSlots: Object.keys(app.manifest.agents).filter((slot) => !liveBindings[slot]),
    toolAgents: (row ? json<string[]>(row.toolAgents, []) : []).filter((id) => agentIds.has(id)),
    toolsChanged: !!row && app.manifest.tools.length > 0 && json<string[]>(row.toolAgents, []).length > 0 && row.toolsDigest !== toolsDigestOf(app.manifest),
  };
}

export async function getInstall(ctx: Context, ref: AppRef): Promise<AppInstallState> {
  return stateOf(ctx, await loadApp(ctx, ref), await installRow(ctx, ref));
}

/** 工具与出网主机的指纹：名字、effect、是否要审批、参数与 network（审查 I4） */
export function toolsDigestOf(m: AppManifest): string {
  return sha(
    JSON.stringify({
      tools: [...m.tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ n: t.name, e: t.effect, a: !!t.approval, p: t.parameters })),
      network: [...m.network].sort(),
    }),
  );
}

/** 生效的权限：授权过且当前 manifest 仍在申请的。 */
export function effectiveScopes(app: LoadedApp, st: AppInstallState): string[] {
  return st.grantedScopes.filter((s) => app.manifest.permissions.includes(s));
}

/**
 * 安装 / 确认权限 / 绑定插槽（幂等）：授权 = 当前 manifest 申请的全部权限；绑定与已有的合并。
 * 新安装默认固定到菜单末尾。
 */
export async function install(ctx: Context, ref: AppRef, o: { agentBindings?: Record<string, string>; pinned?: boolean }): Promise<AppInstallState> {
  const app = await loadApp(ctx, ref);
  if (!app.available) fail(403, app.unavailableReason!);
  const row = await installRow(ctx, ref);
  const bindings = { ...(row ? json<Record<string, string>>(row.agentBindings, {}) : {}) };
  for (const [slot, agentId] of Object.entries(o.agentBindings ?? {})) {
    if (!app.manifest.agents[slot]) fail(400, `应用没有声明插槽「${slot}」`);
    await resource(ctx, agentId, "agent");
    bindings[slot] = agentId;
  }
  const t = now();
  // 确认 = 授予当前 manifest 申请的全部权限，主动撤销过的除外
  const revoked = row ? json<string[]>(row.revokedScopes, []) : [];
  const fields = {
    grantedScopes: JSON.stringify(app.manifest.permissions.filter((s) => !revoked.includes(s))),
    grantedVersion: app.version,
    toolsDigest: toolsDigestOf(app.manifest),
    agentBindings: JSON.stringify(bindings),
    updatedAt: t,
  };
  if (row) await repo(AppInstalls).update({ id: row.id }, { ...fields, ...(o.pinned !== undefined ? { pinned: o.pinned } : {}) });
  else {
    const last = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, order: { position: "DESC" }, take: 1 });
    try {
      await repo(AppInstalls).insert({
      id: id("appinst"),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      appRef: ref,
      pinned: o.pinned ?? true,
      position: (last[0]?.position ?? -1) + 1,
      toolAgents: "[]",
      revokedScopes: "[]",
      createdAt: t,
      ...fields,
      });
    } catch (e) {
      // 同时安装两次（例如双击「安装并打开」）：另一个请求先插进去了，按已安装处理
      if (!isUniqueViolation(e) && !isSerializationFailure(e)) throw e;
      await repo(AppInstalls).update({ workspaceId: ctx.workspaceId, userId: ctx.userId, appRef: ref }, fields);
    }
  }
  return stateOf(ctx, app, await installRow(ctx, ref));
}

/** 作者发布后自动安装并固定，插槽绑定到创建时的 Agent。 */
export async function autoInstallForCreator(ctx: Context, ref: AppRef, agentBindings: Record<string, string>): Promise<AppInstallState> {
  return install(ctx, ref, { agentBindings, pinned: true });
}

export async function uninstall(ctx: Context, ref: AppRef): Promise<void> {
  await repo(AppInstalls).delete({ workspaceId: ctx.workspaceId, userId: ctx.userId, appRef: ref });
}

/** 固定 / 排序 / 撤销权限 / 恢复撤销过的权限 */
export async function updateInstall(
  ctx: Context,
  ref: AppRef,
  o: { pinned?: boolean; position?: number; revoke?: string[]; grant?: string[]; toolAgents?: string[] },
): Promise<AppInstallState> {
  const app = await loadApp(ctx, ref);
  const row = await installRow(ctx, ref);
  if (!row) fail(404, "还没有安装这个应用");
  const revoke = (o.revoke ?? []).filter((s) => app.manifest.permissions.includes(s));
  const grant = (o.grant ?? []).filter((s) => app.manifest.permissions.includes(s));
  const granted = new Set(json<string[]>(row!.grantedScopes, []));
  const revoked = new Set(json<string[]>(row!.revokedScopes, []));
  for (const s of revoke) (granted.delete(s), revoked.add(s));
  for (const s of grant) (granted.add(s), revoked.delete(s));
  for (const agentId of o.toolAgents ?? []) {
    await resource(ctx, agentId, "agent");
    requireAgentScope(ctx, agentId);
  }
  await repo(AppInstalls).update(
    { id: row!.id },
    {
      grantedScopes: JSON.stringify([...granted]),
      revokedScopes: JSON.stringify([...revoked]),
      // 勾选 Agent 时界面上展示了当前的工具与出网主机，等于确认了这一版
      ...(o.toolAgents !== undefined ? { toolAgents: JSON.stringify([...new Set(o.toolAgents)]), toolsDigest: toolsDigestOf(app.manifest) } : {}),
      ...(o.pinned !== undefined ? { pinned: o.pinned } : {}),
      ...(o.position !== undefined ? { position: Math.max(0, Math.floor(o.position)) } : {}),
      updatedAt: now(),
    },
  );
  return stateOf(ctx, app, await installRow(ctx, ref));
}

/** 改分享状态：只有作者，只对空间应用。 */
export async function setVisibility(ctx: Context, ref: AppRef, visibility: "private" | "workspace"): Promise<LoadedApp> {
  const app = await loadApp(ctx, ref);
  if (app.source !== "workspace") fail(400, "商店应用不能改分享");
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改分享");
  requireEdit(ctx);
  const asset = (await resource(ctx, app.assetId!, "artifact")) as Resource<AppAssetData>;
  const updated = (await updateResource(ctx, asset.id, asset.name, { ...asset.data, visibility })) as Resource<AppAssetData>;
  return fromAsset(ctx, updated);
}

/**
 * 探索应用的目录：本空间看得到的应用 + 商店里上架中的应用 + 自己装过但已不可用（取消分享 / 下架）的。
 * 安装数：空间应用按本空间计；商店应用跨空间计。
 */
export async function catalog(ctx: Context): Promise<AppSummary[]> {
  const mineRows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId } });
  const installedRefs = new Set(mineRows.map((r) => r.appRef));
  const assets = (await resources(ctx, "artifact", { includeHidden: true })).filter(
    (r) => (r.data as AppAssetData).format === "app" && (isAppVisible(ctx, r) || installedRefs.has(refOf(r.id))),
  ) as Resource<AppAssetData>[];
  const listings = (await repo(StoreListings).find({ order: { listedAt: "DESC" } })).filter((l) => l.status === "listed" || installedRefs.has(storeRefOf(l.id)));
  const loaded = [...assets.map((a) => fromAsset(ctx, a)), ...listings.map(fromListing)];
  if (!loaded.length) return [];
  const counts = new Map<string, number>();
  const wsRefs = loaded.filter((a) => a.source === "workspace").map((a) => a.ref);
  const storeRefs = loaded.filter((a) => a.source === "store").map((a) => a.ref);
  if (wsRefs.length)
    for (const r of await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, appRef: In(wsRefs) }, select: { id: true, appRef: true } }))
      counts.set(r.appRef, (counts.get(r.appRef) ?? 0) + 1);
  if (storeRefs.length)
    for (const r of await repo(AppInstalls).find({ where: { appRef: In(storeRefs) }, select: { id: true, appRef: true } }))
      counts.set(r.appRef, (counts.get(r.appRef) ?? 0) + 1);
  const ownerIds = [...new Set(loaded.filter((a) => !a.ownerName).map((a) => a.ownerId))];
  const owners = new Map(ownerIds.length ? (await repo(Users).find({ where: { id: In(ownerIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  const byRef = new Map(mineRows.map((r) => [r.appRef, r]));
  return loaded.map((app) => {
    const row = byRef.get(app.ref);
    return {
      ref: app.ref,
      source: app.source,
      name: app.name,
      description: app.description,
      ...(app.iconData ? { iconUrl: app.iconData } : {}),
      url: app.url,
      ownerId: app.ownerId,
      ownerName: app.ownerName ?? owners.get(app.ownerId) ?? "",
      version: app.version,
      visibility: app.visibility,
      installs: counts.get(app.ref) ?? 0,
      installed: !!row,
      pinned: !!row?.pinned,
      mine: app.source === "workspace" && app.ownerId === ctx.userId,
      available: app.available,
      ...(app.unavailableReason ? { unavailableReason: app.unavailableReason } : {}),
    };
  });
}

/** 侧边栏：固定的应用（按 position）。 */
export async function pinnedApps(ctx: Context): Promise<{ ref: AppRef; name: string; iconUrl?: string; position: number; available: boolean }[]> {
  const list = await catalog(ctx);
  const rows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, pinned: true }, order: { position: "ASC" } });
  const byRef = new Map(list.map((a) => [a.ref, a]));
  return rows
    .map((r) => ({ row: r, app: byRef.get(r.appRef as AppRef) }))
    .filter((x) => x.app)
    .map(({ row, app }) => ({ ref: app!.ref, name: app!.name, ...(app!.iconUrl ? { iconUrl: app!.iconUrl } : {}), position: row.position, available: app!.available }));
}

/** 删除应用：清掉所有人的安装与应用数据。 */
export async function removeAppEverywhere(workspaceId: string, ref: AppRef): Promise<void> {
  await repo(AppInstalls).delete({ workspaceId, appRef: ref });
  await repo(AppData).delete({ workspaceId, appRef: ref });
}

/** 本次运行的用户在本空间里给这个 Agent 开了工具的应用（可用的才算）。 */
export async function appsWithToolsFor(ctx: Context, agentId: string): Promise<{ app: LoadedApp; install: AppInstallState }[]> {
  const rows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId } });
  const out: { app: LoadedApp; install: AppInstallState }[] = [];
  for (const row of rows) {
    if (!json<string[]>(row.toolAgents, []).includes(agentId)) continue;
    let app: LoadedApp;
    try {
      app = await loadApp(ctx, row.appRef as AppRef);
    } catch {
      continue;
    }
    if (!app.available || !app.manifest.tools.length) continue;
    const install = await stateOf(ctx, app, row);
    if (install.toolsChanged) continue;
    out.push({ app, install });
  }
  return out;
}
