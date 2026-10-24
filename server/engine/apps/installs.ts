// 应用的安装、授权、Agent 插槽与目录（spec 2026-10-06 §2.2 / §2.5 / §6）。
//
// 应用以 appRef 标识：阶段 1 只有 res:<应用资产 id>（空间内应用），阶段 2 加 store:<上架 id>。
// 每个人在每个空间里各自安装：菜单固定、已授权的权限、插槽绑定都记在 app_installs，所以每个人的菜单可以不一样。
// 权限以「安装时授权的 ∩ 当前 manifest 申请的」为准：新版多申请的权限要安装者再确认（再 install 一次）才生效。
import { In } from "typeorm";
import { isSerializationFailure, isUniqueViolation, repo } from "../../db/data-source.ts";
import { AppInstalls, Assets, StoreListings, Users, type AppInstallRow } from "../../db/entities.ts";
import { audit, fail, id, now, requireAgentScope, requireEdit, resource, resources, sha, toResource, transaction, updateResource, type Context } from "../../store";
import { listAssets, shareAsset } from "../../assets/repo";
import { atLeast, permissionOf, permissionsOf } from "../../assets/acl";
import { dropAppTables } from "./app-data";
import { KNOWN_SCOPES, type AppManifest } from "./manifest";
import { ensureDeclaredTables } from "../tables/store";
import type { AppAssetData } from "../cloudflare-publish";
import type { PinnedApp, Resource } from "../../../shared/types";
import { msg } from "../../../shared/i18n/index.ts";
import { isKumi } from "../kumi.ts";

/** res:<空间里的应用资产 id> 或 store:<商店上架 id>；preview:<哈希> 是发布前的预览（只在能力管线里用，preview-app.ts） */
export type AppRef = `res:${string}` | `store:${string}` | `preview:${string}`;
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
  /** preview：发布前的预览（server/engine/apps/preview-app.ts），没有资产与安装记录 */
  source: "workspace" | "store" | "preview";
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
  visibility: "private" | "workspace" | "folder" | "store";
  iconData?: string;
  available: boolean;
  unavailableReason?: string;
  /** source=workspace：当前用户对应用资产的权限、有没有源码快照、发布过几个版本（历史条数）、最近一次发布的会话 */
  permission?: string;
  /** 地址标识（K-14）：访问地址里的英文标识 */
  address?: string;
  hasSource?: boolean;
  versions?: number;
  sessionId?: string;
  /** 当前版本的发布时间（应用页据此等新版本在线上生效后再加载，稳定性走查 P2-4） */
  publishedAt?: number;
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
  visibility: "private" | "workspace" | "folder" | "store";
  installs: number;
  installed: boolean;
  pinned: boolean;
  mine: boolean;
  available: boolean;
  unavailableReason?: string;
  unavailable?: "offline" | "gone";
  /** 持续迭代与阶段（docs/superpowers/specs/2026-10-07-app-creation-design.md §4）：能不能发布新版本、有没有源码、
   * 已上架商店、版本数、最近一次发布所在的会话（自己看得到时才给） */
  canEdit: boolean;
  hasSource: boolean;
  listed: boolean;
  versions: number;
  buildSessionId?: string;
  /** 地址标识（K-14）：只给能编辑的人（改地址要编辑权限） */
  address?: string;
  /** 当前版本的发布时间（空间应用才有） */
  publishedAt?: number;
};

const json = <T>(s: string | null | undefined, d: T): T => {
  if (!s) return d; // 兜底迁移补出来的列在旧行里是 NULL
  try {
    return (JSON.parse(s) as T) ?? d;
  } catch {
    return d;
  }
};

/** visible：当前用户对这个应用资产有没有查看权限（资产权限，server/assets/acl.ts） */
function fromAsset(ctx: Context, asset: Resource<AppAssetData>, visible: boolean): LoadedApp {
  const d = asset.data;
  const unavailableReason = d.unpublishedAt ? msg("应用已停用") : !visible ? msg("应用已不再分享") : undefined;
  return {
    ref: refOf(asset.id),
    source: "workspace",
    assetId: asset.id,
    // 显示名就是资产名（K-14：发布时的 title、之后可以改）；manifest.name 是项目里的技术名，不拿来显示
    name: asset.name || d.manifest.name,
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
    permission: asset.permission,
    ...(d.nameKey ? { address: d.nameKey } : {}),
    hasSource: !!d.sourceSha,
    versions: d.version,
    ...(d.sessionId ? { sessionId: d.sessionId } : {}),
    ...(d.publishedAt ? { publishedAt: d.publishedAt } : {}),
  };
}

function fromListing(l: import("../../db/entities.ts").StoreListingRow): LoadedApp {
  const unavailableReason = l.status === "listed" ? undefined : l.status === "pending" ? msg("应用正在上架，请稍后重试") : msg("应用已从商店下架");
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
  const permission = await permissionOf(ctx, { id: r.id, kind: "app", ownerId: r.ownerId ?? "", visibility: r.visibility ?? "private", summary: "{}" });
  const visible = atLeast(permission, "view");
  if (!visible && !(await installRow(ctx, ref))) fail(404, "找不到这个应用");
  // includeHidden 读出的资产不带当前用户的真实权限：按上面算出的为准（能不能编辑、看不看得到地址标识）
  return fromAsset(ctx, { ...r, permission }, visible);
}

/**
 * 插槽：manifest 声明的 agents。绑定指向还在的 Agent（含 Kumi）才算数；没绑、或绑的 Agent 已被删除的插槽默认由 Kumi 回答
 * （2026-10-14 走查：单一主助手迁移删了原搭建 / 示例 Agent 后，应用不该因此要求重新选 Agent）。只有工作空间里没有 Kumi 时才算未绑定。
 */
async function stateOf(ctx: Context, app: LoadedApp, row: AppInstallRow | null): Promise<AppInstallState> {
  const granted = row ? json<string[]>(row.grantedScopes, []) : [];
  const revoked = row ? json<string[]>(row.revokedScopes, []) : [];
  const bindings = row ? json<Record<string, string>>(row.agentBindings, {}) : {};
  const agents = await resources(ctx, "agent");
  const agentIds = new Set(agents.map((a) => a.id));
  const kumiId = agents.find((a) => isKumi(a))?.id;
  const liveBindings = Object.fromEntries(
    Object.keys(app.manifest.agents)
      .map((slot) => [slot, bindings[slot] && agentIds.has(bindings[slot]) ? bindings[slot] : kumiId] as const)
      .filter((e): e is readonly [string, string] => !!e[1]),
  );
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

/** 工具与出网主机的指纹：名字、effect、是否要审批、参数、界面、可见范围、预览与 network（审查 I4；manifest v2 交互卡片 §5.3） */
export function toolsDigestOf(m: AppManifest): string {
  return sha(
    JSON.stringify({
      tools: [...m.tools]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => ({ n: t.name, e: t.effect, a: !!t.approval, p: t.parameters, u: t.ui ?? null, v: t.visibility ?? null, pv: t.preview ?? null })),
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
    if (!app.manifest.agents[slot]) fail(400, "应用没有声明插槽「{slot}」", { slot });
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
  // 数据表（spec 2026-10-09-app-tables §1 D4）：安装时建好共享表与这个人的个人表，资产库里马上看得到
  await ensureDeclaredTables(ctx, app);
  return stateOf(ctx, app, await installRow(ctx, ref));
}

/** 作者发布后自动安装并固定，插槽绑定到创建时的 Agent（Kumi 做的应用就绑 Kumi）。 */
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

/** 能在应用页一键补上的权限（不依赖别的声明：插槽、本体、集成要在 kumi-app.json 里另外声明，交给 Kumi 改） */
export const declarableScope = (scope: string): boolean => (KNOWN_SCOPES as readonly string[]).includes(scope);

/**
 * 补上应用代码在用、但 kumi-app.json 没申请的权限，并为自己授予（2026-10-14 走查：周报助手 v5 的 manifest 漏了 data.user，
 * 打开就 403）。只给能编辑这个空间应用的人，只限 declarableScope。写进当前版本的 manifest（版本历史最新一条也换成它，回滚到这一版不丢）；
 * 其他使用者下次打开时照常在授权页确认「新版本申请了新的权限」。已经申请了的只做授予（撤销过的恢复）。
 */
export async function declareScope(ctx: Context, ref: AppRef, scope: string): Promise<AppInstallState> {
  const app = await loadApp(ctx, ref);
  if (!app.available) fail(403, app.unavailableReason!);
  if (!app.manifest.permissions.includes(scope)) {
    if (!declarableScope(scope)) fail(400, "这项权限要在 kumi-app.json 里声明，请让 Kumi 修改应用");
    if (app.source !== "workspace" || !app.assetId) fail(400, "商店应用不能修改权限");
    requireEdit(ctx);
    if (app.permission !== "edit" && app.permission !== "manage") fail(403, "只有能编辑这个应用的人能补上权限，请联系应用作者");
    const a = (await resource(ctx, app.assetId!, "artifact")) as Resource<AppAssetData>;
    const manifest = { ...a.data.manifest, permissions: [...a.data.manifest.permissions, scope] };
    const history = [...(a.data.history ?? [])];
    const last = history.at(-1);
    if (last && last.version === a.data.version) history[history.length - 1] = { ...last, manifest };
    await updateResource(ctx, a.id, a.name, { ...a.data, manifest, ...(a.data.history ? { history } : {}) });
    await audit(ctx, "app.permission.declare", ref, { scope, version: a.data.version });
  }
  const row = await installRow(ctx, ref);
  if (!row) return install(ctx, ref, {});
  return updateInstall(ctx, ref, { grant: [scope] });
}

/** 改分享状态：只有作者，只对空间应用。分享 = 资产对全体成员可查看（server/assets） */
export async function setVisibility(ctx: Context, ref: AppRef, visibility: "private" | "workspace"): Promise<LoadedApp> {
  const app = await loadApp(ctx, ref);
  if (app.source !== "workspace") fail(400, "商店应用不能改分享");
  if (app.ownerId !== ctx.userId) fail(403, "只有应用作者可以修改分享");
  // 分享出去需要编辑权限；撤回成私有是收紧，被降为查看者的作者也可以
  if (visibility === "workspace") requireEdit(ctx);
  await shareAsset({ ...ctx, role: ctx.role === "viewer" ? "editor" : ctx.role }, app.assetId!, { visibility: visibility === "workspace" ? "view" : "private" });
  return loadApp(ctx, ref);
}

/** 本空间里的应用资产（带当前用户能不能看到；装过但已不再分享的应用也要列出来） */
export async function workspaceAppAssets(ctx: Context): Promise<(Resource<AppAssetData> & { visible: boolean })[]> {
  const all = await listAssets({ ...ctx, system: true }, { kinds: ["app"], withData: true });
  const perms = await permissionsOf(ctx, all.map((a) => ({ id: a.id, kind: a.kind, parentId: a.parentId, ownerId: a.ownerId, visibility: a.visibility, summary: JSON.stringify(a.summary) })));
  return all.map((a) => ({ ...(toResource({ ...a, permission: perms.get(a.id) ?? "none" }) as Resource<AppAssetData>), visible: atLeast(perms.get(a.id) ?? "none", "view") }));
}

/** 安装数：空间应用按本空间计，商店应用跨空间计（GROUP BY，不把安装行读进内存） */
async function installCounts(ctx: Context, refs: { workspace: string[]; store: string[] }): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const run = async (list: string[], workspaceScoped: boolean) => {
    if (!list.length) return;
    const qb = repo(AppInstalls).createQueryBuilder("i").select("i.appRef", "appRef").addSelect("COUNT(*)", "n").where("i.appRef IN (:...refs)", { refs: list });
    if (workspaceScoped) qb.andWhere("i.workspaceId = :ws", { ws: ctx.workspaceId });
    for (const r of await qb.groupBy("i.appRef").getRawMany<{ appRef: string; n: string | number }>()) counts.set(r.appRef, Number(r.n));
  };
  await run(refs.workspace, true);
  await run(refs.store, false);
  return counts;
}

/** 这些资产里当前用户权限至少为 need 的（没删的） */
async function visibleIds(ctx: Context, ids: string[], need: "view" | "edit" = "view"): Promise<Set<string>> {
  const rows = await repo(Assets).find({
    where: { id: In(ids), workspaceId: ctx.workspaceId },
    select: { id: true, kind: true, parentId: true, ownerId: true, visibility: true, summary: true, deletedAt: true },
  });
  const live = rows.filter((r) => !r.deletedAt);
  const perms = await permissionsOf(ctx, live);
  return new Set(live.filter((r) => atLeast(perms.get(r.id) ?? "none", need)).map((r) => r.id));
}

/** 不可用的原因分类：作者下线了（offline，能编辑的人可以重新上线）还是不再分享 / 下架（gone） */
const unavailableKind = (app: LoadedApp): "offline" | "gone" => (app.source === "workspace" && app.unavailableReason === msg("应用已停用") ? "offline" : "gone");

/** 把加载好的应用拼成目录条目（目录、详情、菜单共用） */
async function summarize(ctx: Context, loaded: LoadedApp[], mineRows: AppInstallRow[]): Promise<AppSummary[]> {
  if (!loaded.length) return [];
  const counts = await installCounts(ctx, {
    workspace: loaded.filter((a) => a.source === "workspace").map((a) => a.ref),
    store: loaded.filter((a) => a.source === "store").map((a) => a.ref),
  });
  const ownerIds = [...new Set(loaded.filter((a) => !a.ownerName).map((a) => a.ownerId))];
  const owners = new Map(ownerIds.length ? (await repo(Users).find({ where: { id: In(ownerIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  const byRef = new Map(mineRows.map((r) => [r.appRef, r]));
  const assetIds = loaded.filter((a) => a.assetId).map((a) => a.assetId!);
  const listedIds = new Set(
    assetIds.length ? (await repo(StoreListings).find({ where: { sourceAppId: In(assetIds), status: "listed" }, select: { id: true, sourceAppId: true } })).map((l) => l.sourceAppId) : [],
  );
  // 最近一次发布的会话：只给自己能在里面接着改的（能编辑；会话默认私有）——与「回到原会话接着迭代」的条件一致
  const sessionIds = [...new Set(loaded.map((a) => a.sessionId).filter((s): s is string => !!s))];
  const visibleSessions = sessionIds.length ? await visibleIds(ctx, sessionIds, "edit") : new Set<string>();
  return loaded.map((app) => {
    const row = byRef.get(app.ref);
    return {
      ref: app.ref,
      // 目录只列已发布的应用（预览不会进来）
      source: app.source === "store" ? "store" : "workspace",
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
      ...(app.unavailableReason ? { unavailableReason: app.unavailableReason, unavailable: unavailableKind(app) } : {}),
      canEdit: app.permission === "edit" || app.permission === "manage",
      hasSource: !!app.hasSource,
      listed: app.source === "store" || (!!app.assetId && listedIds.has(app.assetId)),
      versions: app.versions ?? app.version,
      ...(app.address && (app.permission === "edit" || app.permission === "manage") ? { address: app.address } : {}),
      ...(app.sessionId && visibleSessions.has(app.sessionId) ? { buildSessionId: app.sessionId } : {}),
      ...(app.publishedAt ? { publishedAt: app.publishedAt } : {}),
    };
  });
}

const myInstallRows = (ctx: Context) => repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId } });

/**
 * 探索应用的目录：本空间看得到的应用 + 商店里上架中的应用 + 自己装过但已不可用（取消分享 / 下架）的。
 */
export async function catalog(ctx: Context): Promise<AppSummary[]> {
  const mineRows = await myInstallRows(ctx);
  const installedRefs = new Set(mineRows.map((r) => r.appRef));
  const assets = (await workspaceAppAssets(ctx)).filter((r) => r.visible || installedRefs.has(refOf(r.id)));
  const listings = (await repo(StoreListings).find({ order: { listedAt: "DESC" } })).filter((l) => l.status === "listed" || installedRefs.has(storeRefOf(l.id)));
  return summarize(ctx, [...assets.map((a) => fromAsset(ctx, a, a.visible)), ...listings.map(fromListing)], mineRows);
}

/** 当前用户装上的商店应用（名字、说明）：Kumi 按名字打开应用时用（商店应用不是本空间的资产，search_assets 搜不到） */
export async function installedStoreApps(ctx: Context): Promise<{ ref: `store:${string}`; name: string; description: string }[]> {
  const ids = (await myInstallRows(ctx)).map((r) => r.appRef).filter((r) => r.startsWith("store:")).map((r) => r.slice("store:".length));
  if (!ids.length) return [];
  const rows = await repo(StoreListings).find({ where: { id: In(ids) } });
  return rows.map((l) => ({ ref: storeRefOf(l.id), name: l.name, description: l.description }));
}

/** 单个应用的目录条目（详情页用，不跑整个目录） */
export async function summaryOf(ctx: Context, app: LoadedApp): Promise<AppSummary> {
  return (await summarize(ctx, [app], await myInstallRows(ctx)))[0];
}

/** 侧边栏：固定的应用（按 position）。只加载固定的那几个，不跑整个目录（bootstrap 每次都要算）。 */
export async function pinnedApps(ctx: Context): Promise<PinnedApp[]> {
  const rows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, pinned: true }, order: { position: "ASC" } });
  const out: PinnedApp[] = [];
  for (const row of rows) {
    let app: LoadedApp;
    try {
      app = await loadApp(ctx, row.appRef as AppRef);
    } catch {
      continue;
    }
    // 侧边栏条目的 ⋯ 菜单要的信息（接着改 / 分享与可见范围 / 版本历史按权限显隐），不再为菜单另取详情
    out.push({
      ref: app.ref as PinnedApp["ref"],
      name: app.name,
      ...(app.iconData ? { iconUrl: app.iconData } : {}),
      position: row.position,
      available: app.available,
      source: app.source === "store" ? "store" : "workspace",
      version: app.version,
      visibility: app.visibility,
      canEdit: app.permission === "edit" || app.permission === "manage",
      mine: app.source === "workspace" && app.ownerId === ctx.userId,
      ...(app.available ? {} : { unavailable: unavailableKind(app) }),
    });
  }
  return out;
}

/** 菜单排序一次提交（事务内）：按给定顺序重排当前用户固定的应用；不在其中的保持在后面 */
export async function reorderPinned(ctx: Context, refs: string[]): Promise<void> {
  await transaction(async () => {
    const rows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, pinned: true }, order: { position: "ASC" } });
    const known = new Set(rows.map((r) => r.appRef));
    const wanted = [...new Set(refs)].filter((r) => known.has(r));
    const ordered = [...wanted, ...rows.map((r) => r.appRef).filter((r) => !wanted.includes(r))];
    for (const [i, ref] of ordered.entries()) await repo(AppInstalls).update({ workspaceId: ctx.workspaceId, userId: ctx.userId, appRef: ref }, { position: i });
  });
}

/** 删除应用：清掉所有人的安装与应用数据。 */
export async function removeAppEverywhere(workspaceId: string, ref: AppRef): Promise<void> {
  await repo(AppInstalls).delete({ workspaceId, appRef: ref });
  await dropAppTables(workspaceId, ref);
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
