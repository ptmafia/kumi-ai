// 应用的安装、授权、Agent 插槽与目录（spec 2026-10-06 §2.2 / §2.5 / §6）。
//
// 应用以 appRef 标识：阶段 1 只有 res:<应用资产 id>（空间内应用），阶段 2 加 store:<上架 id>。
// 每个人在每个空间里各自安装：菜单固定、已授权的权限、插槽绑定都记在 app_installs，所以每个人的菜单可以不一样。
// 权限以「安装时授权的 ∩ 当前 manifest 申请的」为准：新版多申请的权限要安装者再确认（再 install 一次）才生效。
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AppData, AppInstalls, Users, type AppInstallRow } from "../../db/entities.ts";
import { fail, id, isAppVisible, now, resource, resources, updateResource, type Context } from "../../store";
import type { AppManifest } from "./manifest";
import type { AppAssetData } from "../cloudflare-publish";
import type { Resource } from "../../../shared/types";

export type AppRef = `res:${string}`;
const REF = /^res:[A-Za-z0-9_-]{1,100}$/;

export function parseAppRef(s: string): AppRef {
  if (!REF.test(String(s))) fail(400, "应用标识不合法");
  return s as AppRef;
}
export const refOf = (assetId: string): AppRef => `res:${assetId}`;
const assetIdOf = (ref: AppRef) => ref.slice(4);

export type LoadedApp = {
  ref: AppRef;
  asset: Resource<AppAssetData>;
  manifest: AppManifest;
  url: string;
  version: number;
  ownerId: string;
  visibility: "private" | "workspace";
  available: boolean;
  unavailableReason?: string;
};

export type AppInstallState = {
  installed: boolean;
  pinned: boolean;
  position: number;
  grantedScopes: string[];
  pendingScopes: string[];
  agentBindings: Record<string, string>;
  unboundSlots: string[];
};

export type AppSummary = {
  ref: AppRef;
  name: string;
  description: string;
  iconUrl?: string;
  url: string;
  ownerId: string;
  ownerName: string;
  version: number;
  visibility: "private" | "workspace";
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

function toLoaded(ctx: Context, asset: Resource<AppAssetData>): LoadedApp {
  const d = asset.data;
  const visible = isAppVisible(ctx, asset);
  const unavailableReason = d.unpublishedAt ? "应用已下线" : !visible ? "应用已不再分享" : undefined;
  return {
    ref: refOf(asset.id),
    asset,
    manifest: d.manifest,
    url: d.url,
    version: d.version,
    ownerId: d.ownerId,
    visibility: d.visibility,
    available: !unavailableReason,
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

async function installRow(ctx: Context, ref: AppRef): Promise<AppInstallRow | null> {
  return repo(AppInstalls).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId, appRef: ref });
}

/**
 * 读应用。看不到（别人的私有应用）时：装过它的人得到 available:false「已不再分享」，没装过的 404。
 */
export async function loadApp(ctx: Context, ref: AppRef): Promise<LoadedApp> {
  const r = (await resource(ctx, assetIdOf(ref), "artifact", { includeHidden: true })) as Resource<AppAssetData>;
  if (r.data.format !== "app") fail(404, "找不到这个应用");
  if (!isAppVisible(ctx, r) && !(await installRow(ctx, ref))) fail(404, "找不到这个应用");
  return toLoaded(ctx, r);
}

/** 插槽：manifest 声明的 agents。绑定指向已删除的 Agent 也算未绑定。 */
async function stateOf(ctx: Context, app: LoadedApp, row: AppInstallRow | null): Promise<AppInstallState> {
  const granted = row ? json<string[]>(row.grantedScopes, []) : [];
  const bindings = row ? json<Record<string, string>>(row.agentBindings, {}) : {};
  const agentIds = new Set((await resources(ctx, "agent")).map((a) => a.id));
  const liveBindings = Object.fromEntries(Object.entries(bindings).filter(([slot, aid]) => app.manifest.agents[slot] && agentIds.has(aid)));
  return {
    installed: !!row,
    pinned: !!row?.pinned,
    position: row?.position ?? 0,
    grantedScopes: granted.filter((s) => app.manifest.permissions.includes(s)),
    pendingScopes: app.manifest.permissions.filter((s) => !granted.includes(s)),
    agentBindings: liveBindings,
    unboundSlots: Object.keys(app.manifest.agents).filter((slot) => !liveBindings[slot]),
  };
}

export async function getInstall(ctx: Context, ref: AppRef): Promise<AppInstallState> {
  return stateOf(ctx, await loadApp(ctx, ref), await installRow(ctx, ref));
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
  const fields = {
    grantedScopes: JSON.stringify(app.manifest.permissions),
    grantedVersion: app.version,
    agentBindings: JSON.stringify(bindings),
    updatedAt: t,
  };
  if (row) await repo(AppInstalls).update({ id: row.id }, { ...fields, ...(o.pinned !== undefined ? { pinned: o.pinned } : {}) });
  else {
    const last = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, order: { position: "DESC" }, take: 1 });
    await repo(AppInstalls).insert({
      id: id("appinst"),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      appRef: ref,
      pinned: o.pinned ?? true,
      position: (last[0]?.position ?? -1) + 1,
      toolAgents: "[]",
      createdAt: t,
      ...fields,
    });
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

export async function updateInstall(ctx: Context, ref: AppRef, o: { pinned?: boolean; position?: number; revoke?: string[] }): Promise<AppInstallState> {
  const app = await loadApp(ctx, ref);
  const row = await installRow(ctx, ref);
  if (!row) fail(404, "还没有安装这个应用");
  const granted = json<string[]>(row!.grantedScopes, []).filter((s) => !(o.revoke ?? []).includes(s));
  await repo(AppInstalls).update(
    { id: row!.id },
    {
      grantedScopes: JSON.stringify(granted),
      ...(o.pinned !== undefined ? { pinned: o.pinned } : {}),
      ...(o.position !== undefined ? { position: Math.max(0, Math.floor(o.position)) } : {}),
      updatedAt: now(),
    },
  );
  return stateOf(ctx, app, await installRow(ctx, ref));
}

/** 改分享状态：只有作者。 */
export async function setVisibility(ctx: Context, ref: AppRef, visibility: "private" | "workspace"): Promise<LoadedApp> {
  const app = await loadApp(ctx, ref);
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改分享");
  const updated = (await updateResource(ctx, app.asset.id, app.asset.name, { ...app.asset.data, visibility })) as Resource<AppAssetData>;
  return toLoaded(ctx, updated);
}

const iconUrlOf = (app: LoadedApp) => {
  if (!app.manifest.icon) return undefined;
  try {
    return new URL(app.manifest.icon, app.url).toString();
  } catch {
    return undefined;
  }
};

/** 探索应用的目录：看得到的应用 + 自己装过但已不可见（取消分享）的应用。 */
export async function catalog(ctx: Context): Promise<AppSummary[]> {
  const mineRows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId } });
  const installedRefs = new Set(mineRows.map((r) => r.appRef));
  const all = (await resources(ctx, "artifact", { includeHidden: true })).filter(
    (r) => (r.data as AppAssetData).format === "app" && (isAppVisible(ctx, r) || installedRefs.has(refOf(r.id))),
  ) as Resource<AppAssetData>[];
  if (!all.length) return [];
  const refs = all.map((r) => refOf(r.id));
  const counts = new Map<string, number>();
  for (const r of await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, appRef: In(refs) }, select: { id: true, appRef: true } }))
    counts.set(r.appRef, (counts.get(r.appRef) ?? 0) + 1);
  const owners = new Map(
    (await repo(Users).find({ where: { id: In([...new Set(all.map((r) => r.data.ownerId))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
  );
  const byRef = new Map(mineRows.map((r) => [r.appRef, r]));
  return all.map((asset) => {
    const app = toLoaded(ctx, asset);
    const row = byRef.get(app.ref);
    return {
      ref: app.ref,
      name: app.manifest.name || asset.name,
      description: app.manifest.description || asset.data.description,
      ...(iconUrlOf(app) ? { iconUrl: iconUrlOf(app) } : {}),
      url: app.url,
      ownerId: app.ownerId,
      ownerName: owners.get(app.ownerId) ?? "",
      version: app.version,
      visibility: app.visibility,
      installs: counts.get(app.ref) ?? 0,
      installed: !!row,
      pinned: !!row?.pinned,
      mine: app.ownerId === ctx.userId,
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

