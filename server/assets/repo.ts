// 资产存取（docs/superpowers/specs/2026-10-07-asset-model-design.md §3）：assets 主表 + 各类型明细表，读写都经权限检查。
// server/store.ts 的 resource() / resources() / addResource() / updateResource() 是它的兼容外观（Resource 形状不变）。
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThanOrEqual, Not, type EntitySchema } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import {
  AssetAgents,
  AssetApps,
  AssetFiles,
  AssetGrants,
  AssetMcps,
  AssetMemories,
  AssetMessages,
  AssetPages,
  AssetProviders,
  Assets,
  AssetSkills,
  AssetTables,
  AssetTools,
  AssetVersions,
  Memberships,
  type AssetRow,
} from "../db/entities.ts";
import { invalidateWorkspaceSecrets } from "../redact.ts";
import { decrypt, encrypt, fail, now, transaction, type Context } from "../store";
import { atLeast, newAclCache, permissionOf, permissionsOf, isDescendant, type Level } from "./acl";
import {
  ASSET_KINDS,
  CONFIG_KINDS,
  DETAIL_TABLE,
  VERSIONED_KINDS,
  decodeDetail,
  defaultVisibility,
  describe,
  encodeDetail,
  sizeOf,
  summarize,
  wireKindOf,
  type AssetKind,
  type Visibility,
  type WireKind,
} from "./codecs";

export type AssetMeta = Omit<AssetRow, "kind" | "summary"> & { kind: AssetKind; wireKind: WireKind; summary: Record<string, unknown> };
export type LoadedAsset = AssetMeta & { data: any; permission: Level };

const VERSION_HISTORY_LIMIT = 20;
const TRASH_DAYS = 30;

/** 资产 id：沿用 `<前缀>_<uuid>`（工具名依赖 id 末尾字符），artifact 类型族沿用 artifact 前缀 */
export const assetId = (kind: AssetKind | WireKind) => `${kind === "page" || kind === "file" || kind === "app" ? "artifact" : kind}_${randomUUID().replaceAll("-", "")}`;
const locatorIdFor = (kind: AssetKind) => `${kind}d_${randomUUID().replaceAll("-", "")}`;

function detailRepo(kind: AssetKind) {
  const t = DETAIL_TABLE[kind];
  const schema: EntitySchema<any> | null =
    t === "asset_agents" ? AssetAgents
    : t === "asset_skills" ? AssetSkills
    : t === "asset_tools" ? AssetTools
    : t === "asset_mcps" ? AssetMcps
    : t === "asset_providers" ? AssetProviders
    : t === "asset_memories" ? AssetMemories
    : t === "asset_pages" ? AssetPages
    : t === "asset_files" ? AssetFiles
    : t === "asset_apps" ? AssetApps
    : t === "asset_messages" ? AssetMessages
    : t === "asset_tables" ? AssetTables
    : null;
  return schema ? repo(schema) : null;
}
const hasSecretColumn = (kind: AssetKind) => kind === "agent" || kind === "skill" || kind === "tool" || kind === "mcp" || kind === "provider" || kind === "memory";

export function metaOf(row: AssetRow): AssetMeta {
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(row.summary || "{}");
  } catch {
    /* 坏数据当空 */
  }
  return { ...row, kind: row.kind as AssetKind, wireKind: wireKindOf(row.kind as AssetKind), summary, hasSecret: !!row.hasSecret };
}

async function readDetail(kind: AssetKind, row: AssetRow): Promise<any> {
  const r = detailRepo(kind);
  if (!r || !row.locatorId) return kind === "conversation" ? { sessionId: row.locatorId, ...(safeParse(row.summary)) } : {};
  const d = await r.findOneBy({ id: row.locatorId });
  return decodeDetail(kind, d, row);
}
const safeParse = (s: string) => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
};

/** 资产行（不检查权限）：同一工作空间内按 id */
async function rowOf(ctx: Context, id: string, includeDeleted = false): Promise<AssetRow | null> {
  const row = await repo(Assets).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (!row || (!includeDeleted && row.deletedAt)) return null;
  return row;
}

const NOT_FOUND = "找不到资源或资源不属于当前工作空间";

/** 读取跳过权限检查：系统内部维护全部跳过；运行内部（trusted）只对配置类资产跳过 */
const skipsAcl = (ctx: Context, kind: AssetKind) => !!ctx.system || (!!ctx.trusted && CONFIG_KINDS.has(kind));

/**
 * 读一个资产。need：至少需要的权限（默认 view）；没有权限一律 404（不暴露存在性）、有 view 但不够时 403。
 * ctx.trusted：运行内部按 Agent 配置加载被引用的资产（技能、工具、模型连接……），只限读取、不做权限检查。
 */
export async function getAsset(
  ctx: Context,
  id: string,
  o: { need?: Level; kinds?: AssetKind[]; includeDeleted?: boolean; withData?: boolean } = {},
): Promise<LoadedAsset> {
  const row = await rowOf(ctx, id, o.includeDeleted);
  if (!row || (o.kinds && !o.kinds.includes(row.kind as AssetKind))) fail(404, NOT_FOUND);
  const need = o.need ?? "view";
  // 系统内部维护拥有全部权限（清理钩子删别人的私有会话、保留期清理）；运行内部只是能读配置类资产
  const permission: Level = ctx.system ? "manage" : skipsAcl(ctx, row!.kind as AssetKind) && need === "view" ? "view" : await permissionOf(ctx, row!);
  if (!atLeast(permission, "view")) fail(404, NOT_FOUND);
  if (!atLeast(permission, need)) fail(403, need === "manage" ? "只有所有者或管理者可以执行这个操作" : "你对这个资产只有查看权限");
  const data = o.withData === false ? undefined : await readDetail(row!.kind as AssetKind, row!);
  return { ...metaOf(row!), data, permission };
}

export type ListScope = "all" | "mine" | "shared" | "trash";

/** 列表：只含有查看权限的资产；默认不读明细（列表字段在 summary 里），withData 时一并读出（bootstrap 的配置类用） */
export async function listAssets(
  ctx: Context,
  o: { kinds?: AssetKind[]; parentId?: string | null; scope?: ListScope; q?: string; withData?: boolean; limit?: number } = {},
): Promise<(AssetMeta & { permission: Level; data?: any })[]> {
  const scope = o.scope ?? "all";
  const where: Record<string, unknown> = { workspaceId: ctx.workspaceId, deletedAt: scope === "trash" ? Not(IsNull()) : IsNull() };
  if (o.kinds?.length) where.kind = In(o.kinds);
  if (o.parentId !== undefined) where.parentId = o.parentId === null ? IsNull() : o.parentId;
  const rows = await repo(Assets).find({ where, order: { updatedAt: "DESC" }, ...(o.limit ? { take: o.limit } : {}) });
  // 上级目录不在结果里时，权限计算会按需补查（acl 的缓存）
  const checked = rows.filter((r) => !skipsAcl(ctx, r.kind as AssetKind));
  const perms = await permissionsOf(ctx, checked, newAclCache());
  for (const r of rows) if (skipsAcl(ctx, r.kind as AssetKind)) perms.set(r.id, "view");
  const q = o.q?.trim().toLowerCase();
  let visible = rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "view"));
  if (scope === "mine") visible = visible.filter((r) => r.ownerId === ctx.userId);
  if (scope === "shared") visible = visible.filter((r) => r.ownerId !== ctx.userId);
  if (scope === "trash") visible = visible.filter((r) => atLeast(perms.get(r.id) ?? "none", "manage"));
  if (q) visible = visible.filter((r) => r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
  const out: (AssetMeta & { permission: Level; data?: any })[] = [];
  for (const r of visible) out.push({ ...metaOf(r), permission: perms.get(r.id)!, ...(o.withData ? { data: await readDetail(r.kind as AssetKind, r) } : {}) });
  return out;
}

/** 新建资产（主表 + 明细）。所有者默认是当前用户（API Key 是创建它的成员）；目录要求对目标目录有 edit */
export async function createAsset(
  ctx: Context,
  kind: AssetKind,
  name: string,
  data: any,
  o: { secret?: string; parentId?: string | null; visibility?: Visibility; ownerId?: string; id?: string; locatorId?: string } = {},
): Promise<LoadedAsset> {
  if (!(ASSET_KINDS as readonly string[]).includes(kind)) fail(400, "不支持的资产类型");
  if (o.parentId) await requireFolder(ctx, o.parentId, "edit");
  const t = now();
  const aid = o.id ?? assetId(kind);
  const detail = encodeDetail(kind, kind === "table" ? { ...data, workspaceId: ctx.workspaceId } : data);
  const locatorId = o.locatorId ?? (detail ? locatorIdFor(kind) : kind === "conversation" ? aid : null);
  const owner = o.ownerId ?? (ctx.userId || (await workspaceOwner(ctx.workspaceId)));
  await transaction(async () => {
    if (detail) await detailRepo(kind)!.insert({ id: locatorId, ...detail, ...(hasSecretColumn(kind) ? { secret: o.secret ? encrypt(o.secret) : null } : {}) });
    await repo(Assets).insert({
      id: aid,
      workspaceId: ctx.workspaceId,
      kind,
      locatorId,
      parentId: o.parentId ?? null,
      name,
      description: describe(kind, data),
      ownerId: owner,
      visibility: o.visibility ?? defaultVisibility(kind, data),
      summary: JSON.stringify(summarize(kind, data)),
      size: sizeOf(kind, data),
      hasSecret: !!o.secret,
      version: 0,
      createdBy: ctx.userId || "system",
      updatedBy: ctx.userId || "system",
      createdAt: t,
      updatedAt: t,
      deletedAt: null,
    });
  });
  if (o.secret) invalidateWorkspaceSecrets(ctx.workspaceId);
  return reload(ctx, aid);
}

/** 写入后重读：读取本身不检查权限（为别人建的资产、刚改成私有的资产也要能返回），permission 按调用者真实计算 */
async function reload(ctx: Context, id: string): Promise<LoadedAsset> {
  const a = await getAsset({ ...ctx, system: true }, id);
  return ctx.system ? a : { ...a, permission: await permissionOf(ctx, a) };
}

async function workspaceOwner(workspaceId: string): Promise<string> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, role: "owner" }, select: { userId: true } });
  return m?.userId ?? "system";
}

async function requireFolder(ctx: Context, folderId: string, need: Level) {
  const f = await getAsset(ctx, folderId, { need, withData: false });
  if (f.kind !== "folder") fail(400, "只能放进目录里");
}

/**
 * 修改资产内容（需要 edit）：有版本历史的类型先存一份修改前的快照。artifact 类型族里 page ↔ file 可以互换（替换资产内容时），
 * 换类型时明细表跟着换。secret 为 undefined 时不动密钥；touch:false 不更新修改时间（OAuth 凭证刷新用：工具调用前会比对修改时间）。
 */
export async function updateAsset(
  ctx: Context,
  id: string,
  patch: { name?: string; data?: any; secret?: string; kind?: AssetKind },
  o: { touch?: boolean; need?: Level } = {},
): Promise<LoadedAsset> {
  const out = await transaction(async () => {
    if (getDataSource().options.type !== "better-sqlite3")
      await repo(Assets).createQueryBuilder("a").setLock("pessimistic_write").where("a.id = :id AND a.workspaceId = :ws", { id, ws: ctx.workspaceId }).getOne();
    const old = await getAsset(ctx, id, { need: o.need ?? "edit" });
    const kind = patch.kind ?? old.kind;
    const name = patch.name ?? old.name;
    const fields: Partial<AssetRow> = { updatedBy: ctx.userId || "system" };
    if (o.touch !== false) fields.updatedAt = now();
    if (patch.name !== undefined) fields.name = patch.name;
    if (patch.data !== undefined) {
      if (VERSIONED_KINDS.has(old.kind)) fields.version = (await archive(ctx, old)) as number;
      const detail = encodeDetail(kind, kind === "table" ? { ...patch.data, workspaceId: ctx.workspaceId } : patch.data);
      if (kind !== old.kind) {
        // page ↔ file：换明细表
        if (old.locatorId && detailRepo(old.kind)) await detailRepo(old.kind)!.delete({ id: old.locatorId });
        const loc = locatorIdFor(kind);
        if (detail) await detailRepo(kind)!.insert({ id: loc, ...detail });
        fields.kind = kind;
        fields.locatorId = loc;
      } else if (detail && old.locatorId) await detailRepo(kind)!.update({ id: old.locatorId }, detail);
      fields.description = describe(kind, patch.data);
      fields.summary = JSON.stringify(summarize(kind, patch.data));
      fields.size = sizeOf(kind, patch.data);
    }
    if (patch.secret !== undefined && hasSecretColumn(kind) && old.locatorId) {
      await detailRepo(kind)!.update({ id: old.locatorId }, { secret: patch.secret ? encrypt(patch.secret) : null });
      fields.hasSecret = !!patch.secret;
    }
    await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, fields);
    void name;
    return reload(ctx, id);
  });
  if (patch.secret !== undefined || patch.data !== undefined) invalidateWorkspaceSecrets(ctx.workspaceId);
  return out;
}

/** 修改前的快照进版本历史（最近 VERSION_HISTORY_LIMIT 个），返回新的版本号 */
async function archive(ctx: Context, old: LoadedAsset): Promise<number> {
  const maxRow = await repo(AssetVersions).createQueryBuilder("v").select("MAX(v.version)", "v").where("v.assetId = :id", { id: old.id }).getRawOne();
  const next = Number(maxRow?.v) + 1 || 1;
  await repo(AssetVersions).insert({
    id: `ver_${randomUUID().replaceAll("-", "")}`,
    assetId: old.id,
    workspaceId: ctx.workspaceId,
    version: next,
    name: old.name,
    snapshot: JSON.stringify({ kind: old.kind, data: old.data }),
    createdAt: now(),
    createdBy: ctx.userId || "api-key",
  });
  await repo(AssetVersions).delete({ assetId: old.id, version: LessThanOrEqual(next - VERSION_HISTORY_LIMIT) });
  return next;
}

export async function assetVersions(ctx: Context, id: string) {
  await getAsset(ctx, id, { withData: false });
  const rows = await repo(AssetVersions).find({ where: { assetId: id, workspaceId: ctx.workspaceId }, order: { version: "DESC" } });
  return rows.map((r) => {
    const snap = safeParse(r.snapshot);
    return { id: r.id, version: r.version, name: r.name, data: snap.data ?? {}, kind: snap.kind, createdAt: r.createdAt, createdBy: r.createdBy };
  });
}

/** 某个版本的快照（回滚用；调用方负责重新校验 data） */
export async function assetVersion(ctx: Context, id: string, version: number) {
  const row = await repo(AssetVersions).findOneBy({ assetId: id, workspaceId: ctx.workspaceId, version });
  if (!row) fail(404, "该版本不存在");
  const snap = safeParse(row!.snapshot);
  return { name: row!.name, kind: snap.kind as AssetKind, data: snap.data ?? {} };
}

/** 资产里加密存的密钥（读取不检查权限的只有运行内部：ctx.trusted） */
export async function assetSecret(ctx: Context, id: string): Promise<string> {
  const a = await getAsset(ctx, id, { withData: false });
  if (!hasSecretColumn(a.kind) || !a.locatorId) return "";
  const row = await detailRepo(a.kind)!.findOneBy({ id: a.locatorId });
  return decrypt(row?.secret ?? null);
}

/** 改名 / 描述 / 移动（需要 edit；移动到别的目录还需要本资产 manage 与目标目录 edit） */
export async function patchAsset(ctx: Context, id: string, p: { name?: string; description?: string; parentId?: string | null }): Promise<LoadedAsset> {
  const a = await getAsset(ctx, id, { need: "edit", withData: false });
  const fields: Partial<AssetRow> = { updatedAt: now(), updatedBy: ctx.userId || "system" };
  if (p.name !== undefined) {
    const name = p.name.trim();
    if (!name || name.length > 200) fail(400, "名称要是 1–200 个字符");
    fields.name = name;
  }
  if (p.description !== undefined) fields.description = String(p.description).slice(0, 2000);
  if (p.parentId !== undefined && p.parentId !== a.parentId) {
    if (!atLeast(a.permission, "manage")) fail(403, "只有所有者或管理者可以移动这个资产");
    if (p.parentId) {
      await requireFolder(ctx, p.parentId, "edit");
      if (p.parentId === a.id || (a.kind === "folder" && (await isDescendant(ctx, p.parentId, a.id)))) fail(400, "不能把目录移到它自己里面");
    }
    fields.parentId = p.parentId;
  }
  await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, fields);
  return getAsset(ctx, id);
}

/** 分享：全体成员的可见性 + 指定成员的授权（需要 manage）；授权整体替换 */
export async function shareAsset(
  ctx: Context,
  id: string,
  s: { visibility?: Visibility; grants?: { userId: string; permission: Exclude<Level, "none"> }[] },
): Promise<{ visibility: string; grants: { userId: string; permission: string }[] }> {
  const a = await getAsset(ctx, id, { need: "manage", withData: false });
  if (ctx.role === "viewer") fail(403, "查看者不能分享");
  await transaction(async () => {
    if (s.visibility) await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, { visibility: s.visibility, updatedAt: now() });
    if (s.grants) {
      const members = new Set((await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } })).map((m) => m.userId));
      for (const g of s.grants) {
        if (!members.has(g.userId)) fail(400, "只能分享给本工作空间的成员");
        if (!["view", "edit", "manage"].includes(g.permission)) fail(400, "权限只能是查看、编辑或管理");
      }
      await repo(AssetGrants).delete({ assetId: id });
      const t = now();
      const rows = s.grants.filter((g) => g.userId !== a.ownerId).map((g) => ({ assetId: id, userId: g.userId, permission: g.permission, grantedBy: ctx.userId, createdAt: t }));
      if (rows.length) await repo(AssetGrants).insert(rows);
    }
  });
  return sharingOf(ctx, id);
}

export async function sharingOf(ctx: Context, id: string) {
  const a = await getAsset(ctx, id, { withData: false });
  const grants = await repo(AssetGrants).find({ where: { assetId: id } });
  return { visibility: a.visibility, ownerId: a.ownerId, grants: grants.map((g) => ({ userId: g.userId, permission: g.permission })) };
}

// ---------- 回收站与彻底删除 ----------

type PurgeHook = (ctx: Context, a: LoadedAsset) => Promise<void>;
const purgeHooks = new Map<AssetKind, PurgeHook[]>();
/** 各模块登记彻底删除时的清理（技能文件、应用下线、会话正文与沙箱、数据表的行……） */
export function onPurge(kind: AssetKind, hook: PurgeHook) {
  purgeHooks.set(kind, [...(purgeHooks.get(kind) ?? []), hook]);
}

/** 移到回收站（需要 manage）；目录连同其中所有内容 */
export async function trashAsset(ctx: Context, id: string): Promise<void> {
  const a = await getAsset(ctx, id, { need: "manage", withData: false });
  const t = now();
  const ids = [a.id, ...(a.kind === "folder" ? await descendantIds(ctx, a.id) : [])];
  await repo(Assets).update({ id: In(ids), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, { deletedAt: t, updatedAt: t });
}

export async function restoreAsset(ctx: Context, id: string): Promise<LoadedAsset> {
  const a = await getAsset(ctx, id, { need: "manage", includeDeleted: true, withData: false });
  if (!a.deletedAt) return a;
  const ids = [a.id, ...(a.kind === "folder" ? await descendantIds(ctx, a.id, true) : [])];
  // 上级目录已经不在了（被删或在回收站）：放回根目录
  const parent = a.parentId ? await rowOf(ctx, a.parentId) : null;
  await repo(Assets).update({ id: In(ids), workspaceId: ctx.workspaceId }, { deletedAt: null, updatedAt: now() });
  if (a.parentId && !parent) await repo(Assets).update({ id: a.id }, { parentId: null });
  return getAsset(ctx, id);
}

/** 彻底删除（需要 manage）：先跑各类型的清理，再删明细、授权、版本、主表；目录连同其中所有内容 */
export async function purgeAsset(ctx: Context, id: string): Promise<void> {
  const a = await getAsset(ctx, id, { need: "manage", includeDeleted: true });
  const children = a.kind === "folder" ? await descendantIds(ctx, a.id, true) : [];
  for (const cid of children.reverse()) await purgeOne(ctx, await getAsset({ ...ctx, system: true }, cid, { includeDeleted: true }));
  await purgeOne(ctx, a);
}

async function purgeOne(ctx: Context, a: LoadedAsset) {
  for (const hook of purgeHooks.get(a.kind) ?? []) await hook(ctx, a);
  await transaction(async () => {
    if (a.locatorId && detailRepo(a.kind)) await detailRepo(a.kind)!.delete({ id: a.locatorId });
    await repo(AssetGrants).delete({ assetId: a.id });
    await repo(AssetVersions).delete({ assetId: a.id });
    await repo(Assets).delete({ id: a.id, workspaceId: ctx.workspaceId });
  });
  if (a.hasSecret) invalidateWorkspaceSecrets(ctx.workspaceId);
}

async function descendantIds(ctx: Context, folderId: string, includeDeleted = false): Promise<string[]> {
  const out: string[] = [];
  let frontier = [folderId];
  for (let depth = 0; frontier.length && depth < 64; depth++) {
    const rows = await repo(Assets).find({
      where: { workspaceId: ctx.workspaceId, parentId: In(frontier), ...(includeDeleted ? {} : { deletedAt: IsNull() }) },
      select: { id: true, kind: true },
    });
    out.push(...rows.map((r) => r.id));
    frontier = rows.filter((r) => r.kind === "folder").map((r) => r.id);
  }
  return out;
}

/** 回收站里超过 30 天的资产（保留期清理用，系统身份） */
export async function expiredTrash(before = now() - TRASH_DAYS * 86_400_000) {
  return repo(Assets).find({ where: { deletedAt: LessThanOrEqual(before) }, select: { id: true, workspaceId: true } });
}
