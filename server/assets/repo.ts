// 资产存取（docs/superpowers/specs/2026-10-07-asset-model-design.md §3）：assets 主表 + 各类型明细表，读写都经权限检查。
// server/store.ts 的 resource() / resources() / addResource() / updateResource() 是它的兼容外观（Resource 形状不变）。
import { getBlobText, putBlob } from "../blobs/store.ts";
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThanOrEqual, Not, type EntitySchema } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import {
  AssetAgents,
  AssetApps,
  AssetFiles,
  AssetGrants,
  AssetLinks,
  AssetMcps,
  AssetMemories,
  AssetMessages,
  AssetPaths,
  AssetTemplates,
  AssetEvalsets,
  AssetPages,
  AssetProviders,
  Assets,
  AssetSkills,
  AssetTables,
  AssetTools,
  AssetIntegrations,
  AssetOntologies,
  AssetUiConfigs,
  LpComponents,
  AssetDesignSpecs,
  AssetVersions,
  Memberships,
  Users,
  type AssetRow,
  type AssetVersionRow,
} from "../db/entities.ts";
import { invalidateWorkspaceSecrets } from "../redact.ts";
import { decrypt, encrypt, fail, now, transaction, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { atLeast, permissionOf, permissionsOf, rank, type Level } from "./acl";
import { assertBlobWritable } from "./blobs";
import { notify } from "./notifications";
import { deletePaths, insertPaths, isWithin, lockTree, moveSubtree, subtree } from "./paths";
import { countVisible, findVisible, pageVisible, type ListFilter, type ListScope, type ListSort } from "./query";
import {
  ASSET_KINDS,
  CONFIG_KINDS,
  DETAIL_TABLE,
  SECRET_KINDS,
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
export const TRASH_DAYS = 30;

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
    : t === "asset_templates" ? AssetTemplates
    : t === "asset_evalsets" ? AssetEvalsets
    : t === "asset_tables" ? AssetTables
    : t === "asset_integrations" ? AssetIntegrations
    : t === "asset_ontologies" ? AssetOntologies
    : t === "asset_ui_configs" ? AssetUiConfigs
    : t === "lp_components" ? LpComponents
    : t === "asset_design_specs" ? AssetDesignSpecs
    : null;
  return schema ? repo(schema) : null;
}
const hasSecretColumn = (kind: AssetKind) => SECRET_KINDS.has(kind);
/** 明细行里要带 workspaceId 的类型（数据表、本体、界面配置：按工作空间建索引） */
const withWorkspace = (ctx: Context, kind: AssetKind, data: any) => (kind === "table" || kind === "ontology" || kind === "ui_config" || kind === "lp_component" ? { ...data, workspaceId: ctx.workspaceId } : data);

export function metaOf(row: AssetRow): AssetMeta {
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(row.summary || "{}");
  } catch {
    /* 坏数据当空 */
  }
  return { ...row, kind: row.kind as AssetKind, wireKind: wireKindOf(row.kind as AssetKind), summary, hasSecret: !!row.hasSecret };
}

/**
 * 明细里放对象存储的大字段（设计 §11，server/blobs/store.ts）：写入前把正文存进对象存储、明细只留 …Sha / …Size；读出时按 sha 取回
 * （有进程内缓存），codecs 照旧看到正文。nullable 的字段为 null 时 sha / 大小也是 null。
 */
const BLOB_FIELDS: Partial<Record<AssetKind, { col: string; nullable?: boolean }[]>> = {
  lp_component: [{ col: "html" }, { col: "css" }, { col: "js" }],
  page: [{ col: "content" }],
  // 本体草稿 / 已发布定义（迁移 1758000080900）：草稿哈希、已发布哈希仍在库里，定义正文按 sha 读（进程内缓存）
  ontology: [{ col: "draft" }, { col: "published", nullable: true }],
};
/** 配置 JSON（明细的 config 列）里放对象存储的字段：技能正文（SKILL.md 正文）、MCP 工具清单；其余配置留库。config 里改存 <字段>Sha / <字段>Size */
const CONFIG_BLOB_FIELD: Partial<Record<AssetKind, { key: string; json: boolean }>> = { skill: { key: "body", json: false }, mcp: { key: "tools", json: true } };
/** HTML 资产在库里留的可搜索文字（正文转文字后截到这么多字） */
const PAGE_SEARCH_TEXT_MAX = 32_000;

/** trustRecent：锁内重存（事务外刚存过同样内容），见 server/blobs/store.ts */
async function offloadDetail(workspaceId: string, kind: AssetKind, detail: Record<string, unknown> | null, put: { trustRecent?: boolean } = {}): Promise<Record<string, unknown> | null> {
  if (!detail) return detail;
  const out = { ...detail };
  for (const { col, nullable } of BLOB_FIELDS[kind] ?? []) {
    const v = out[col];
    delete out[col];
    if (nullable && v == null) {
      out[`${col}Sha`] = null;
      out[`${col}Size`] = null;
      continue;
    }
    const ref = await putBlob(workspaceId, String(v ?? ""), put);
    out[`${col}Sha`] = ref.sha;
    out[`${col}Size`] = ref.size;
  }
  if (kind === "page") {
    const { htmlToText } = await import("../engine/references.ts");
    out.searchText = htmlToText(String(detail.content ?? "")).slice(0, PAGE_SEARCH_TEXT_MAX);
  }
  const cf = CONFIG_BLOB_FIELD[kind];
  if (cf && typeof out.config === "string") {
    const cfg = (safeParse(out.config) || {}) as Record<string, unknown>;
    if (cfg[cf.key] !== undefined) {
      const ref = await putBlob(workspaceId, cf.json ? JSON.stringify(cfg[cf.key]) : String(cfg[cf.key] ?? ""), put);
      delete cfg[cf.key];
      out.config = JSON.stringify({ ...cfg, [`${cf.key}Sha`]: ref.sha, [`${cf.key}Size`]: ref.size });
    }
  }
  return out;
}

/** 按 sha 取回明细里放在对象存储的字段（只处理查询里选了 …Sha 的；没选的保持原样）。其他模块直接读明细表时也用它 */
export async function hydrateDetailRow(kind: AssetKind, workspaceId: string, row: any): Promise<any> {
  if (!row) return row;
  const fields = BLOB_FIELDS[kind];
  const cf = CONFIG_BLOB_FIELD[kind];
  if (!fields && !cf) return row;
  const out = { ...row };
  for (const { col, nullable } of fields ?? []) {
    if (!(`${col}Sha` in row)) continue;
    const sha = row[`${col}Sha`];
    out[col] = sha ? await getBlobText(workspaceId, sha) : nullable ? null : "";
  }
  if (cf && typeof row.config === "string" && row.config.includes(`"${cf.key}Sha"`)) {
    const cfg = (safeParse(row.config) || {}) as Record<string, unknown>;
    const sha = cfg[`${cf.key}Sha`];
    if (typeof sha === "string" && sha) {
      const text = await getBlobText(workspaceId, sha);
      const { [`${cf.key}Sha`]: _s, [`${cf.key}Size`]: _n, ...rest } = cfg;
      out.config = JSON.stringify({ ...rest, [cf.key]: cf.json ? JSON.parse(text) : text });
    }
  }
  return out;
}

async function readDetail(kind: AssetKind, row: AssetRow): Promise<any> {
  const r = detailRepo(kind);
  if (!r || !row.locatorId) return kind === "conversation" ? { sessionId: row.locatorId, ...(safeParse(row.summary)) } : {};
  const d = await r.findOneBy({ id: row.locatorId });
  return decodeDetail(kind, await hydrateDetailRow(kind, row.workspaceId, d), row);
}
const safeParse = (s: string) => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
};

/** 资产行（不检查权限）：同一工作空间内按 id */
export async function rowOf(ctx: Context, id: string, includeDeleted = false): Promise<AssetRow | null> {
  const row = await repo(Assets).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (!row || (!includeDeleted && row.deletedAt)) return null;
  return row;
}

const NOT_FOUND = msg("找不到资产，或资产不属于当前工作空间");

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
  if (!atLeast(permission, need)) {
    if (need === "manage") fail(403, "只有所有者或有管理权限的成员可以这样做");
    fail(403, "你对这个资产只有查看权限");
  }
  const data = o.withData === false ? undefined : await readDetail(row!.kind as AssetKind, row!);
  return { ...metaOf(row!), data, permission };
}

export type { ListScope };

type Listed = AssetMeta & { permission: Level; data?: any };

/** 已经由数据库筛过的行：计算精确权限（免检读取记为 view），再按范围最终确认一遍（回收站要 manage） */
async function finish(ctx: Context, rows: AssetRow[], scope: ListScope, o: { withData?: boolean; pageContent?: boolean }): Promise<Listed[]> {
  const checked = rows.filter((r) => !skipsAcl(ctx, r.kind as AssetKind));
  const perms = await permissionsOf(ctx, checked);
  for (const r of rows) if (skipsAcl(ctx, r.kind as AssetKind)) perms.set(r.id, "view");
  const need: Level = scope === "trash" && !ctx.system ? "manage" : "view";
  const visible = rows.filter((r) => atLeast(perms.get(r.id) ?? "none", need));
  const details = o.withData ? await readDetails(visible, { pageContent: o.pageContent !== false }) : null;
  return visible.map((r) => ({ ...metaOf(r), permission: perms.get(r.id)!, ...(details ? { data: details.get(r.id) } : {}) }));
}

/**
 * 列表（不分页）：只含有查看权限的资产，范围在数据库里过滤（server/assets/query.ts）。用于本身有界的场景：
 * bootstrap 的配置类、应用列表、引用检查。资产库用 pageAssets()。
 */
export async function listAssets(ctx: Context, o: ListFilter & { withData?: boolean; pageContent?: boolean } = {}): Promise<Listed[]> {
  return finish(ctx, await findVisible(ctx, o), o.scope ?? "all", o);
}

/** 资产库的一页：目录在前、其余按更新时间倒序；游标翻页，不重不漏 */
export async function pageAssets(ctx: Context, o: ListFilter & { cursor?: string | null; limit?: number; sort?: ListSort }): Promise<{ items: Listed[]; nextCursor: string | null; total?: number }> {
  const limit = Math.min(Math.max(Number(o.limit) || 50, 1), 200);
  const { rows, nextCursor } = await pageVisible(ctx, o, { cursor: o.cursor, limit, sort: o.sort });
  // 总数只在第一页算（翻页时不变）；只有一页时就是这页的条数
  const total = o.cursor ? undefined : nextCursor ? await countVisible(ctx, o) : rows.length;
  return { items: await finish(ctx, rows, o.scope ?? "all", {}), nextCursor, ...(total !== undefined ? { total } : {}) };
}

/** 成员被移出空间：撤掉他在本空间资产上的全部授权（按用户查，数量小；再次加入时不会自动恢复访问） */
export async function dropMemberGrants(workspaceId: string, userId: string): Promise<void> {
  const rows = await repo(AssetGrants)
    .createQueryBuilder("g")
    .innerJoin("assets", "a", "a.id = g.assetId")
    .select(["g.assetId AS \"assetId\""])
    .where("g.userId = :u AND a.workspaceId = :ws", { u: userId, ws: workspaceId })
    .getRawMany<{ assetId: string }>();
  for (let i = 0; i < rows.length; i += 500) await repo(AssetGrants).delete({ userId, assetId: In(rows.slice(i, i + 500).map((r) => r.assetId)) });
}

/** 这批会话里当前用户看得到的（不在回收站、有查看权限） */
export async function visibleConversations(ctx: Context, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(ids), kind: "conversation", deletedAt: IsNull() } });
  const perms = await permissionsOf(ctx, rows);
  return new Set(rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "view")).map((r) => r.id));
}

/** 批量读明细：每种类型一次 IN 查询（不逐条查）；pageContent=false 时页面正文不读（bootstrap，正文最大 1MB） */
async function readDetails(rows: AssetRow[], o: { pageContent: boolean }): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const byKind = new Map<AssetKind, AssetRow[]>();
  for (const r of rows) byKind.set(r.kind as AssetKind, [...(byKind.get(r.kind as AssetKind) ?? []), r]);
  for (const [kind, list] of byKind) {
    const r = detailRepo(kind);
    if (!r) {
      for (const row of list) out.set(row.id, await readDetail(kind, row));
      continue;
    }
    const locators = list.map((x) => x.locatorId).filter((x): x is string => !!x);
    const found = new Map<string, any>();
    for (let i = 0; i < locators.length; i += 500) {
      const ids = locators.slice(i, i + 500);
      const select = kind === "page" && !o.pageContent ? { id: true, agentId: true, sessionId: true } : undefined;
      for (const d of await r.find({ where: { id: In(ids) }, ...(select ? { select: select as never } : {}) })) found.set((d as { id: string }).id, d);
    }
    for (const row of list) out.set(row.id, decodeDetail(kind, row.locatorId ? await hydrateDetailRow(kind, row.workspaceId, found.get(row.locatorId)) : null, row));
  }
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
  if (o.parentId) {
    if (!FOLDERABLE.has(kind)) fail(400, "这类资产不能放进目录");
    await requireFolder(ctx, o.parentId, "edit");
  }
  // 文件正文：sha 必须是写入者自己存过的（产品稳定性审查 C1，server/assets/blobs.ts）
  if (kind === "file") await assertBlobWritable(ctx, data);
  const t = now();
  const aid = o.id ?? assetId(kind);
  const detail = await offloadDetail(ctx.workspaceId, kind, encodeDetail(kind, withWorkspace(ctx, kind, data)));
  const locatorId = o.locatorId ?? (detail ? locatorIdFor(kind) : kind === "conversation" ? aid : null);
  const owner = o.ownerId ?? (ctx.userId || (await workspaceOwner(ctx.workspaceId)));
  await transaction(async () => {
    if (o.parentId) {
      // 与移动、回收同一把锁：父目录的祖先在这期间不会变；锁内再确认父目录还在（没被同时删掉或放进回收站）
      await lockTree(ctx.workspaceId);
      const parent = await rowOf(ctx, o.parentId);
      if (!parent || parent.kind !== "folder") fail(409, "目录已被删除或移动，请刷新后重试");
    }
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
      // 在目录里新建：默认跟随目录（自己私有，权限由上级目录给）——docs/superpowers/specs/2026-10-07-folder-permissions-design.md §3
      visibility: o.visibility ?? (o.parentId ? "private" : defaultVisibility(kind, data)),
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
    await insertPaths(aid, o.parentId ?? null);
  });
  if (o.secret) invalidateWorkspaceSecrets(ctx.workspaceId);
  return reload(ctx, aid);
}

/** 写入后重读：读取本身不检查权限（为别人建的资产、刚改成私有的资产也要能返回），permission 按调用者真实计算 */
async function reload(ctx: Context, id: string): Promise<LoadedAsset> {
  const a = await getAsset({ ...ctx, system: true }, id);
  return ctx.system ? a : { ...a, permission: await permissionOf(ctx, a) };
}

export async function workspaceOwner(workspaceId: string): Promise<string> {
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
  o: {
    touch?: boolean;
    need?: Level;
    /** 调用方已在事务外存过这些内容（本体发布），预存也按「刚写过」处理 */
    trustRecent?: boolean;
    /** 乐观锁：资产的版本号还是它才写（行锁内比对），否则 409 stale_version（设计规范页的保存） */
    expectVersion?: number;
  } = {},
): Promise<LoadedAsset> {
  // 对象存储的写入放在事务（行锁）外面先做：正文按内容寻址、写入幂等，先存不会错；锁内类型 / 旧内容变了再按锁内的重算。
  // 先做与锁内同样的权限检查（看得到、能改、不是平台托管），过不了就不预存（不留没人引用的内容），锁内照常报错
  let pre: { kind: AssetKind; detail: Record<string, unknown> | null } | null = null;
  let preSnap: { text: string; cols: Awaited<ReturnType<typeof storeSnapshot>> } | null = null;
  const put = { trustRecent: !!o.trustRecent };
  if (patch.data !== undefined) {
    const before = await getAsset(ctx, id, { need: o.need ?? "edit", withData: false }).catch(() => null);
    let allowed = !!before;
    try {
      if (before) assertNotPlatformManaged(ctx, before);
    } catch {
      allowed = false;
    }
    if (before && allowed) {
      const kind = patch.kind ?? before.kind;
      pre = { kind, detail: await offloadDetail(ctx.workspaceId, kind, encodeDetail(kind, withWorkspace(ctx, kind, patch.data)), put) };
      const full = VERSIONED_KINDS.has(before.kind) ? await getAsset(ctx, id, { need: o.need ?? "edit" }).catch(() => null) : null;
      if (full) {
        const text = snapshotJson(full);
        preSnap = { text, cols: await storeSnapshot(ctx.workspaceId, text, put) };
      }
    }
  }
  const out = await transaction(async () => {
    if (getDataSource().options.type !== "better-sqlite3")
      await repo(Assets).createQueryBuilder("a").setLock("pessimistic_write").where("a.id = :id AND a.workspaceId = :ws", { id, ws: ctx.workspaceId }).getOne();
    const old = await getAsset(ctx, id, { need: o.need ?? "edit" });
    assertNotPlatformManaged(ctx, old);
    if (o.expectVersion !== undefined && Number(old.version) !== o.expectVersion) fail(409, "内容在别处改过了，请重新载入后再改", undefined, { code: "stale_version", details: { version: Number(old.version) } });
    const kind = patch.kind ?? old.kind;
    const name = patch.name ?? old.name;
    const fields: Partial<AssetRow> = { updatedBy: ctx.userId || "system" };
    if (o.touch !== false) fields.updatedAt = now();
    if (patch.name !== undefined) fields.name = patch.name;
    if (patch.data !== undefined) {
      // 文件正文：新出现的 sha 必须是这个资产已有的版本，或写入者自己存过的（产品稳定性审查 C1）
      if (kind === "file") await assertBlobWritable(ctx, patch.data, old.id, old.kind === "file" ? old.data?.sha : undefined);
      if (VERSIONED_KINDS.has(old.kind)) fields.version = (await archive(ctx, old, preSnap)) as number;
      const detail = pre && pre.kind === kind ? pre.detail : await offloadDetail(ctx.workspaceId, kind, encodeDetail(kind, withWorkspace(ctx, kind, patch.data)), { trustRecent: true });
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
const snapshotJson = (a: LoadedAsset) => JSON.stringify({ kind: a.kind, data: a.data });

/** pre：事务外先存好的快照（锁内读到的旧内容与它一样就直接用，不在锁内写对象存储） */
async function archive(ctx: Context, old: LoadedAsset, pre: { text: string; cols: Awaited<ReturnType<typeof storeSnapshot>> } | null = null): Promise<number> {
  const maxRow = await repo(AssetVersions).createQueryBuilder("v").select("MAX(v.version)", "v").where("v.assetId = :id", { id: old.id }).getRawOne();
  const next = Number(maxRow?.v) + 1 || 1;
  await repo(AssetVersions).insert({
    id: `ver_${randomUUID().replaceAll("-", "")}`,
    assetId: old.id,
    workspaceId: ctx.workspaceId,
    version: next,
    name: old.name,
    ...(await (async () => {
      const text = snapshotJson(old);
      return pre && pre.text === text ? pre.cols : storeSnapshot(ctx.workspaceId, text, { trustRecent: true });
    })()),
    createdAt: now(),
    createdBy: ctx.userId || "api-key",
  });
  await repo(AssetVersions).delete({ assetId: old.id, version: LessThanOrEqual(next - VERSION_HISTORY_LIMIT) });
  return next;
}

/** 版本快照存进对象存储（迁移 1758000080800）：返回明细列（sha、大小、快照里出现的 sha） */
export async function storeSnapshot(workspaceId: string, snapshot: string, put: { trustRecent?: boolean } = {}): Promise<{ snapshotSha: string; snapshotSize: number; refs: string }> {
  const ref = await putBlob(workspaceId, snapshot, put);
  return { snapshotSha: ref.sha, snapshotSize: ref.size, refs: [...new Set(snapshot.match(/[a-f0-9]{64}/g) ?? [])].join(" ") };
}

/** 读一个版本快照（JSON 文本） */
export const snapshotText = (r: Pick<AssetVersionRow, "workspaceId" | "snapshotSha">): Promise<string> => getBlobText(r.workspaceId, r.snapshotSha);

export async function assetVersions(ctx: Context, id: string) {
  await getAsset(ctx, id, { withData: false });
  const rows = await repo(AssetVersions).find({ where: { assetId: id, workspaceId: ctx.workspaceId }, order: { version: "DESC" } });
  const out = [];
  for (const r of rows) {
    const snap = safeParse(await snapshotText(r)) || {};
    out.push({ id: r.id, version: r.version, name: r.name, data: snap.data ?? {}, kind: snap.kind, createdAt: r.createdAt, createdBy: r.createdBy });
  }
  return out;
}

/** 某个版本的快照（回滚用；调用方负责重新校验 data） */
export async function assetVersion(ctx: Context, id: string, version: number) {
  const row = await repo(AssetVersions).findOneBy({ assetId: id, workspaceId: ctx.workspaceId, version });
  if (!row) fail(404, "找不到这个版本");
  const snap = safeParse(await snapshotText(row!)) || {};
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
export type MoveImpact = {
  /** 资产自己对全体成员的可见性：移动前 → 移动后 */
  from: Visibility;
  to: Visibility;
  /** 移动前 / 后对全体成员的有效可见性（取自己与目录链上的最大值）；private = 只有所有者与被授权的人 */
  effectiveBefore: Visibility;
  effectiveAfter: Visibility;
  /** 目标目录（根目录为 null）与它的目录链给全体成员的权限 */
  folder: { id: string; name: string; visibility: Visibility } | null;
  /** 会失去访问或权限降低的人（旧目录链与资产上授权的人、目录所有者……；不含资产所有者），最多列 20 个 */
  losing: { userId: string; name: string; before: Level; after: Level }[];
  losingCount: number;
  narrows: boolean;
  widens: boolean;
};

const VIS_RANK: Record<string, number> = { private: 0, view: 1, edit: 2 };
const maxVis = (...vs: string[]): Visibility => (vs.reduce((a, b) => (VIS_RANK[b] > VIS_RANK[a] ? b : a), "private") as Visibility);
const visLevel = (v: Visibility): Level => (v === "private" ? "none" : v);
const bump = (m: Map<string, Level>, u: string, l: Level) => {
  if (rank(l) > rank(m.get(u) ?? "none")) m.set(u, l);
};

type ChainFolder = { id: string; name: string; visibility: string; ownerId: string };
/** 目录链（含自身，没删的）：每一层目录、给全体成员的最大可见性、给每个人的权限（目录所有者算管理） */
async function chainAccess(ctx: Context, folderId: string | null): Promise<{ folders: ChainFolder[]; everyone: Visibility; users: Map<string, Level>; grantsOf: Map<string, { userId: string; permission: Level }[]> }> {
  const users = new Map<string, Level>();
  const grantsOf = new Map<string, { userId: string; permission: Level }[]>();
  if (!folderId) return { folders: [], everyone: "private", users, grantsOf };
  const ups = (await repo(AssetPaths).find({ where: { assetId: folderId }, select: { ancestorId: true } })).map((u) => u.ancestorId);
  const folders = await repo(Assets).find({ where: { id: In(ups), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true, visibility: true, ownerId: true } });
  const grants = folders.length ? await repo(AssetGrants).find({ where: { assetId: In(folders.map((f) => f.id)) } }) : [];
  for (const f of folders) bump(users, f.ownerId, "manage");
  for (const g of grants) {
    bump(users, g.userId, g.permission as Level);
    grantsOf.set(g.assetId, [...(grantsOf.get(g.assetId) ?? []), { userId: g.userId, permission: g.permission as Level }]);
  }
  return { folders, everyone: maxVis(...folders.map((f) => f.visibility)), users, grantsOf };
}

/** 资产（或目录链）对全体成员的有效可见性：自己与所有上级目录取最大（应用「是否分享到空间」等用） */
export async function everyoneVisibility(ctx: Context, a: { visibility: string; parentId: string | null }): Promise<Visibility> {
  return maxVis(a.visibility, (await chainAccess(ctx, a.parentId)).everyone);
}

/**
 * 移动对权限的影响（移动对话框据此说明、需要时确认）：follow = 移进目录后跟随目录（自己私有）、移出到根目录恢复类型默认；
 * keep = 保持资产自己的分享不变。既比较「对全体成员」的范围，也逐人比较（旧目录上授权的人移走后会失去访问）。
 */
async function moveImpact(ctx: Context, a: AssetMeta, parentId: string | null, sharing: "follow" | "keep"): Promise<MoveImpact> {
  const from = a.visibility as Visibility;
  const to: Visibility = sharing === "keep" ? from : parentId ? "private" : defaultVisibility(a.kind, {});
  const [oldChain, newChain] = await Promise.all([chainAccess(ctx, a.parentId), chainAccess(ctx, parentId)]);
  const selfGrants = await repo(AssetGrants).find({ where: { assetId: a.id } });
  const access = (chain: typeof oldChain, vis: Visibility) => {
    const users = new Map(chain.users);
    for (const g of selfGrants) bump(users, g.userId, g.permission as Level);
    return { everyone: maxVis(vis, chain.everyone), users };
  };
  const before = access(oldChain, from);
  const after = access(newChain, to);
  const losingAll: { userId: string; before: Level; after: Level }[] = [];
  for (const u of new Set([...before.users.keys(), ...after.users.keys()])) {
    if (u === a.ownerId) continue;
    const b = before.users.get(u) ?? "none";
    const x = after.users.get(u) ?? "none";
    const lb = rank(b) > rank(visLevel(before.everyone)) ? b : visLevel(before.everyone);
    const la = rank(x) > rank(visLevel(after.everyone)) ? x : visLevel(after.everyone);
    if (rank(la) < rank(lb)) losingAll.push({ userId: u, before: lb, after: la });
  }
  const shown = losingAll.slice(0, 20);
  const names = shown.length ? new Map((await repo(Users).find({ where: { id: In(shown.map((l) => l.userId)) }, select: { id: true, name: true } })).map((u) => [u.id, u.name])) : new Map<string, string>();
  const target = newChain.folders.find((f) => f.id === parentId);
  return {
    from,
    to,
    effectiveBefore: before.everyone,
    effectiveAfter: after.everyone,
    folder: target ? { id: target.id, name: target.name, visibility: newChain.everyone } : null,
    losing: shown.map((l) => ({ ...l, name: names.get(l.userId) || l.userId })),
    losingCount: losingAll.length,
    narrows: VIS_RANK[after.everyone] < VIS_RANK[before.everyone] || losingAll.length > 0,
    widens: VIS_RANK[after.everyone] > VIS_RANK[before.everyone],
  };
}

/** 移动前的检查（预览与真正移动共用，结果一致） */
async function assertMovable(ctx: Context, a: AssetMeta, parentId: string | null): Promise<void> {
  assertAppAuthor(ctx, a);
  if (!parentId) return;
  if (!FOLDERABLE.has(a.kind)) fail(400, "这类资产不能放进目录");
  await requireFolder(ctx, parentId, "edit");
  if (a.kind === "folder" && (parentId === a.id || (await isWithin(parentId, a.id)))) fail(400, "不能把目录移到它自己里面");
}

/** 只算移动的影响，不移动（dryRun） */
export async function previewMove(ctx: Context, id: string, parentId: string | null, sharing: "follow" | "keep" = "follow"): Promise<MoveImpact> {
  const a = await getAsset(ctx, id, { need: "manage", withData: false });
  await assertMovable(ctx, a, parentId);
  return moveImpact(ctx, a, parentId, sharing);
}

export async function patchAsset(ctx: Context, id: string, p: { name?: string; description?: string; parentId?: string | null; sharing?: "follow" | "keep" }): Promise<LoadedAsset> {
  const a = await getAsset(ctx, id, { need: "edit", withData: false });
  assertAppAuthor(ctx, a);
  assertNotPlatformManaged(ctx, a);
  const fields: Partial<AssetRow> = { updatedAt: now(), updatedBy: ctx.userId || "system" };
  if (p.name !== undefined) {
    const name = p.name.trim();
    // 域名：资产名就是主机名（docs/superpowers/specs/2026-11-22-domains.md §3.2），改名会让列表、发布地址对不上
    if (a.kind === "domain" && name !== a.name) fail(400, "域名的名称就是主机名，不能修改");
    if (!name || name.length > 200) fail(400, "名称要是 1–200 个字符");
    fields.name = name;
  }
  if (p.description !== undefined) fields.description = String(p.description).slice(0, 2000);
  if (p.parentId !== undefined && p.parentId !== a.parentId) {
    if (!atLeast(a.permission, "manage")) fail(403, "只有所有者或有管理权限的成员可以移动这个资产");
    await assertMovable(ctx, a, p.parentId);
  }
  const move = p.parentId !== undefined && p.parentId !== a.parentId;
  // 跟随目录（默认）：移进目录后自己私有、权限由目录给；移出到根目录恢复这个类型的默认可见性。单独授权保留
  if (move && (p.sharing ?? "follow") === "follow") fields.visibility = p.parentId ? "private" : defaultVisibility(a.kind, {});
  await transaction(async () => {
    // 移动走闭包表（同一空间串行、在事务里检查成环）
    if (move) await moveSubtree(ctx.workspaceId, id, p.parentId ?? null);
    await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, fields);
  });
  // 继承链变了：挪动的子树里已发布的落地页按新位置的代码标签更新线上（server/landing-pages/code.ts；失败只记日志，不挡移动）
  if (move) await afterMoved(ctx, [id]);
  return getAsset(ctx, id);
}

/** 分享：全体成员的可见性 + 指定成员的授权（需要 manage）；授权整体替换 */
export async function shareAsset(
  ctx: Context,
  id: string,
  s: { visibility?: Visibility; grants?: { userId: string; permission: Exclude<Level, "none"> }[] },
): Promise<{ visibility: string; grants: { userId: string; permission: string }[] }> {
  const a = await getAsset(ctx, id, { need: "manage", withData: false });
  assertAppAuthor(ctx, a);
  assertNotPlatformManaged(ctx, a);
  // A/B 测试的可见范围跟随它的落地页（server/assets/acl.ts）：自己的可见性与授权不起作用，单独分享会让人误以为给了权限
  if (a.kind === "ab_test") fail(400, "A/B 测试的可见范围跟随它的落地页：要让别人看到，请分享落地页", undefined, { code: "abtest_visibility_follows_page" });
  if (ctx.role === "viewer") fail(403, "查看者不能分享");
  let before = new Map<string, Level>();
  await transaction(async () => {
    if (s.visibility) await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, { visibility: s.visibility, updatedAt: now() });
    if (s.grants) {
      const members = new Set((await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } })).map((m) => m.userId));
      for (const g of s.grants) {
        if (!members.has(g.userId)) fail(400, "只能分享给当前工作空间的成员");
        if (!["view", "edit", "manage"].includes(g.permission)) fail(400, "权限只能是查看、编辑或管理");
      }
      before = new Map((await repo(AssetGrants).find({ where: { assetId: id } })).map((g) => [g.userId, g.permission as Level]));
      await repo(AssetGrants).delete({ assetId: id });
      const t = now();
      const rows = s.grants.filter((g) => g.userId !== a.ownerId).map((g) => ({ assetId: id, userId: g.userId, permission: g.permission, grantedBy: ctx.userId, createdAt: t }));
      if (rows.length) await repo(AssetGrants).insert(rows);
    }
  });
  // 通知新拿到权限、或权限提升的人（降级、撤销不通知）
  for (const g of s.grants ?? []) {
    const was = before.get(g.userId) ?? "none";
    if (g.userId !== a.ownerId && rank(g.permission) > rank(was))
      await notify({ workspaceId: ctx.workspaceId, userId: g.userId, actorId: ctx.userId, kind: "share", assetId: id, data: { name: a.name, assetKind: a.kind, permission: g.permission } });
  }
  return sharingOf(ctx, id);
}

export async function sharingOf(ctx: Context, id: string) {
  // 回收站里的资产同样能看分享设置（详情页带 ?trash=1 时）
  const a = await getAsset(ctx, id, { withData: false, includeDeleted: true });
  const grants = await repo(AssetGrants).find({ where: { assetId: id } });
  return { visibility: a.visibility, ownerId: a.ownerId, grants: grants.map((g) => ({ userId: g.userId, permission: g.permission })), inherited: await inheritedSharing(ctx, a.parentId) };
}

/**
 * 从上级目录继承的权限（分享对话框「跟随目录」的说明）：所在目录、目录链给全体成员的最大可见性、
 * 目录链上的单独授权与目录所有者（每人取最大）。根目录下的资产没有。
 * 只说出调用者自己看得到的那几层目录（名字、授权的人）——看不到的上级目录不显示名字（与面包屑一致）；
 * 所在目录看不到时 folder 为 null，hidden 表示有看不到的上级目录没列出。
 */
async function inheritedSharing(
  ctx: Context,
  parentId: string | null,
): Promise<{ folder: { id: string; name: string } | null; visibility: Visibility; grants: { userId: string; permission: string }[]; hidden: boolean } | null> {
  if (!parentId) return null;
  const chain = await chainAccess(ctx, parentId);
  if (!chain.folders.length) return null;
  const rows = await repo(Assets).find({ where: { id: In(chain.folders.map((f) => f.id)), workspaceId: ctx.workspaceId } });
  const perms = ctx.system ? null : await permissionsOf(ctx, rows);
  const seen = chain.folders.filter((f) => !perms || atLeast(perms.get(f.id) ?? "none", "view"));
  const per = new Map<string, Level>();
  for (const f of seen) {
    bump(per, f.ownerId, "manage");
    for (const g of chain.grantsOf.get(f.id) ?? []) bump(per, g.userId, g.permission);
  }
  const parent = seen.find((f) => f.id === parentId);
  return {
    folder: parent ? { id: parent.id, name: parent.name } : null,
    visibility: chain.everyone,
    grants: [...per.entries()].map(([userId, permission]) => ({ userId, permission })),
    hidden: seen.length < chain.folders.length,
  };
}

// ---------- 回收站与彻底删除 ----------

type PurgeHook = (ctx: Context, a: LoadedAsset) => Promise<void>;
const purgeHooks = new Map<AssetKind, PurgeHook[]>();
/** 各模块登记彻底删除时的清理（技能文件、应用下线、会话正文与沙箱、数据表的行……） */
export function onPurge(kind: AssetKind, hook: PurgeHook) {
  purgeHooks.set(kind, [...(purgeHooks.get(kind) ?? []), hook]);
}

/**
 * 「Kumi 模型」连接（计费 B1；硬约束 2 的例外）由平台维护：租户不能改内容、设密钥、改名、移动、分享、删除。
 * 系统维护（ctx.system：建连接、保留期清理）不受限。按资产摘要里的 protocol 判断，不用读明细。
 */
export function assertNotPlatformManaged(ctx: Context, a: Pick<AssetMeta, "kind" | "summary">, o: { removing?: boolean } = {}): void {
  if (!ctx.system && a.kind === "provider" && (a.summary as { protocol?: unknown } | undefined)?.protocol === "kumi") fail(403, "Kumi 模型由平台提供，不能修改或删除");
  // 沿用别的空间的模型（server/provider-inherit.ts）：只读引用，不能改内容、改名、分享；不想再沿用时可以删
  if (!ctx.system && !o.removing && a.kind === "provider" && (a.summary as { protocol?: unknown } | undefined)?.protocol === "inherit") fail(403, "沿用的模型由来源工作空间维护，不能在这里修改");
  // 主助手 Kumi（单一主助手设计 §3.1）：工作空间自带，不能删、改名、改配置、改权限、移动；在「Kumi 助手」设置里调整
  if (!ctx.system && a.kind === "agent" && (a.summary as { system?: unknown } | undefined)?.system === "kumi") fail(403, "Kumi 是工作空间自带的助手，在「工作空间设置 → Kumi 助手」里调整");
  // 团队默认界面（server/ui-config）：资产所有者可能已经不是工作空间所有者——改名、分享、删除只认现在的工作空间所有者
  if (!ctx.system && a.kind === "ui_config" && (a.summary as { scope?: unknown } | undefined)?.scope === "team" && ctx.role !== "owner") fail(403, "只有工作空间所有者能改团队默认的界面；可以只改你自己的");
}

/** 应用只有作者能改名、分享、删除（下线影响所有安装者；与 guardAppUpdate、setVisibility 一致） */
export function assertAppAuthor(ctx: Context, a: Pick<AssetMeta, "kind" | "ownerId">): void {
  if (a.kind === "app" && !ctx.system && a.ownerId !== ctx.userId) fail(403, "应用只有作者能修改、分享或删除");
}

/**
 * 可以放进目录的类型（docs/superpowers/specs/2026-10-07-folder-permissions-design.md §2）：模型连接、记忆、应用数据表不放。
 * 其中 Agent、技能、工具、MCP、系统集成、应用、模板、评估集不能进回收站（删除即彻底删除）：目录里有它们时目录不能删
 * （见 trashAsset），不会被连带删掉、绕过各自的引用检查与清理（资产终审 I2）。
 */
export const FOLDERABLE = new Set<AssetKind>(["folder", "page", "file", "message", "conversation", "app", "template", "evalset", "agent", "skill", "tool", "mcp", "integration", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "onsite_message"]);
/** 能进回收站的类型（与 server/assets/api.ts 的 TRASHABLE 一致）；本体（场景、公共本体）删除后定义进回收站 30 天（设计 §6.4） */
const TRASHABLE_KINDS = new Set<AssetKind>(["folder", "page", "file", "message", "conversation", "ontology", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"]);

/** batch：这次一起进回收站的全部资产 id（含自身；删目录时是目录与一起进回收站的内容），与恢复钩子对称：钩子据此排除同一批里一起删的依赖（例如档案与它的域名） */
type TrashHook = (ctx: Context, a: AssetMeta, o: { batch: string[] }) => Promise<void>;
const trashHooks = new Map<AssetKind, TrashHook[]>();
/** 进回收站前的检查（例如会话在运行时不能删），抛错即中止整次操作 */
export function onTrash(kind: AssetKind, hook: TrashHook): void {
  trashHooks.set(kind, [...(trashHooks.get(kind) ?? []), hook]);
}

/**
 * 移到回收站（需要 manage）；目录连同其中的内容。目录里调用者不能管理的内容（别人的私有文件放在共享目录里）
 * 不跟着进回收站，移回根目录——删目录不能顺带删掉自己无权删除的东西。
 */
export async function trashAsset(ctx: Context, id: string): Promise<void> {
  // 已经在回收站里：无操作（并发的两次「移到回收站」，后一次不报错、也不会变成别的操作——产品稳定性审查 I1）
  const a = await getAsset(ctx, id, { need: "manage", withData: false, includeDeleted: true });
  if (a.deletedAt) return;
  assertAppAuthor(ctx, a);
  assertNotPlatformManaged(ctx, a, { removing: true });
  // 目录结构锁内算「目录里有什么、谁能删」：期间不会有内容被移进 / 移出这个目录
  let movedOut: string[] = [];
  await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const inside = a.kind === "folder" ? await descendantRows(ctx, a.id) : [];
    // 这一批的时间戳要比目录里之前单独进回收站的都晚：恢复目录时靠它区分「一起删的」与「之前删的」（同一毫秒也不能撞）
    const earlier = a.kind === "folder" ? (await descendantRows(ctx, a.id, true)).map((r) => Number(r.deletedAt) || 0) : [];
    const t = Math.max(now(), ...earlier.map((x) => x + 1));
    const perms = ctx.system ? null : await permissionsOf(ctx, inside);
    assertNoStuck(ctx, inside, perms);
    const keep = inside.filter((r) => !canRemove(ctx, r, perms) || (!r.deletedAt && hiddenFromLibrary(r)));
    const keepIds = new Set(keep.map((r) => r.id));
    const self = await rowOf(ctx, a.id, true);
    if (!self) fail(404, NOT_FOUND);
    // 锁内重读：同时的另一次已经把它移进回收站了
    if (self!.deletedAt) return;
    const doomed = [metaOf(self!), ...inside.filter((r) => !keepIds.has(r.id)).map(metaOf)];
    const batch = doomed.map((d) => d.id);
    for (const d of doomed) for (const hook of trashHooks.get(d.kind) ?? []) await hook(ctx, d, { batch });
    // 留下的内容里，上级目录也要进回收站的那些移回根目录
    const doomedIds = new Set(doomed.map((d) => d.id));
    const orphaned = keep.filter((r) => r.parentId && doomedIds.has(r.parentId)).map((r) => r.id);
    for (const oid of orphaned) await moveSubtree(ctx.workspaceId, oid, null);
    movedOut = orphaned;
    await repo(Assets).update({ id: In([...doomedIds]), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, { deletedAt: t, updatedAt: t });
  });
  await afterMoved(ctx, movedOut);
}

/**
 * 挪动之后（事务外）：继承链变了，挪动的子树里已发布的落地页按新位置的代码标签更新线上（server/landing-pages/code.ts）。
 * 移动、删目录时留下来移回根目录的、恢复时上级不在了放回根目录的、彻底删除时留下的，都走这里；失败只记日志，不挡原操作。
 */
async function afterMoved(ctx: Context, ids: string[]): Promise<void> {
  if (!ids.length) return;
  try {
    const C = await import("../landing-pages/code.ts");
    for (const id of ids) await C.onSubtreeMoved(ctx, id);
  } catch (e) {
    console.warn("[assets] 移动后更新落地页代码失败", e instanceof Error ? e.message : String(e));
  }
}

/** batch：这次一起恢复的全部资产 id（含自身；恢复目录时是目录与一起进回收站的内容），钩子按它算上限等 */
type RestoreHook = (ctx: Context, a: AssetMeta, o: { batch: string[] }) => Promise<void>;
const restoreHooks = new Map<AssetKind, RestoreHook[]>();
/** 从回收站恢复前的处理（例如场景换回原标识），抛错即中止恢复。恢复目录时，一起恢复的每一项也跑自己类型的钩子 */
export function onRestore(kind: AssetKind, hook: RestoreHook): void {
  restoreHooks.set(kind, [...(restoreHooks.get(kind) ?? []), hook]);
}

/** 从回收站恢复：目录只恢复和它一起进回收站的内容（之前单独删掉的继续留在回收站） */
export async function restoreAsset(ctx: Context, id: string): Promise<LoadedAsset> {
  const a = await getAsset(ctx, id, { need: "manage", includeDeleted: true, withData: false });
  if (!a.deletedAt) return a;
  let rooted = false;
  await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const togetherRows = a.kind === "folder" ? (await descendantRows(ctx, a.id, true)).filter((r) => Number(r.deletedAt) === Number(a.deletedAt)) : [];
    const together = togetherRows.map((r) => r.id);
    const batch = [a.id, ...together];
    // 锁内、清 deletedAt 之前：自身与一起恢复的每一项都跑各自类型的钩子（目录里的域名要重新排检测、计上限）
    for (const hook of restoreHooks.get(a.kind) ?? []) await hook(ctx, a, { batch });
    for (const r of togetherRows) {
      const m = metaOf(r);
      for (const hook of restoreHooks.get(m.kind) ?? []) await hook(ctx, m, { batch });
    }
    // 上级目录已经不在了（被删或在回收站）：放回根目录
    const parent = a.parentId ? await rowOf(ctx, a.parentId) : null;
    await repo(Assets).update({ id: In([a.id, ...together]), workspaceId: ctx.workspaceId }, { deletedAt: null, updatedAt: now() });
    if (a.parentId && !parent) {
      await moveSubtree(ctx.workspaceId, a.id, null);
      rooted = true;
    }
  });
  if (rooted) await afterMoved(ctx, [a.id]);
  // 恢复钩子在事务里排的后台任务（例如域名重新检测）：提交后叫醒一次定时任务循环（pg 下提交前别的连接看不到）
  (await import("../engine/scheduler.ts")).kickScheduler();
  return reload(ctx, id);
}

/** 删目录时，目录里这一项调用者能不能一起删（不能的移回根目录）：要能管理；应用只有作者能删 */
function canRemove(ctx: Context, r: AssetRow, perms: Map<string, Level> | null): boolean {
  if (!perms) return true;
  if (r.kind === "app" && r.ownerId !== ctx.userId) return false;
  return perms.get(r.id) === "manage";
}

/**
 * 资产库不列的（工具在技能里管、内置技能；同 server/assets/query.ts 的 hideSystem，附录 A-1 / A-24）：用户在目录里看不到、
 * 也移不出来，删目录时不拦，移回根目录、不删（它们跟着技能走，不该因为老数据里放进过目录就让目录删不掉）。
 */
function hiddenFromLibrary(r: AssetRow): boolean {
  return r.kind === "tool" || (r.kind === "skill" && /"builtin":\s*true/.test(r.summary ?? ""));
}

/**
 * 目录里有调用者能删、但不能进回收站的资产（Agent、技能、工具、应用……）：不删目录，先让人移出或单独删除——
 * 它们有各自的引用检查与清理，不能随目录一起删掉。调用者不能管理的照常移回根目录（不阻止删目录）。
 */
function assertNoStuck(ctx: Context, inside: AssetRow[], perms: Map<string, Level> | null): void {
  const stuck = inside.filter((r) => !r.deletedAt && !TRASHABLE_KINDS.has(r.kind as AssetKind) && !hiddenFromLibrary(r) && canRemove(ctx, r, perms));
  if (stuck.length) fail(409, "目录里有 {n} 个不能进回收站的资产（Agent、技能、工具、应用等）：先把它们移出目录或单独删除", { n: stuck.length });
}

/**
 * 彻底删除（需要 manage）：先跑各类型的清理，再删明细、授权、版本、主表；目录连同其中的内容。
 * 目录里调用者不能管理的内容不删，放回根目录（同 trashAsset）。不能进回收站的资产从不随目录删除：
 * 调用者能管理的拦下（assertNoStuck），系统维护（保留期清理）时移回根目录。
 */
export async function purgeAsset(ctx: Context, id: string): Promise<void> {
  const a = await getAsset(ctx, id, { need: "manage", includeDeleted: true });
  assertAppAuthor(ctx, a);
  assertNotPlatformManaged(ctx, a, { removing: true });
  const all = a.kind === "folder" ? await descendantRows(ctx, a.id, true) : [];
  // 之前单独移进回收站的（删除时间与目录这一批不同）不属于这次删除：连同它下面的内容放回根目录、留在回收站，
  // 之后还能单独恢复或彻底删除（产品稳定性审查 M3）。同一批进回收站的时间戳相同（trashAsset），目录没进回收站时一批也没有
  const separate = new Set(all.filter((r) => r.deletedAt && Number(r.deletedAt) !== Number(a.deletedAt ?? NaN)).map((r) => r.id));
  const byId = new Map(all.map((r) => [r.id, r]));
  const underSeparate = (r: AssetRow): boolean => {
    for (let p = r.parentId; p && p !== a.id; p = byId.get(p)?.parentId ?? null) if (separate.has(p)) return true;
    return false;
  };
  const inside: AssetRow[] = [];
  const rooted: string[] = [];
  for (const r of all) {
    if (underSeparate(r)) continue;
    if (separate.has(r.id)) {
      await transaction(() => moveSubtree(ctx.workspaceId, r.id, null));
      rooted.push(r.id);
    } else inside.push(r);
  }
  const perms = ctx.system ? null : await permissionsOf(ctx, inside);
  if (!ctx.system) assertNoStuck(ctx, inside, perms);
  for (const r of inside.reverse()) {
    const spared = !TRASHABLE_KINDS.has(r.kind as AssetKind) && !r.deletedAt;
    if (spared || !canRemove(ctx, r, perms)) {
      await transaction(async () => {
        await moveSubtree(ctx.workspaceId, r.id, null);
        if (!spared) await repo(Assets).update({ id: r.id, workspaceId: ctx.workspaceId }, { deletedAt: null });
      });
      rooted.push(r.id);
      continue;
    }
    await purgeOne(ctx, await getAsset({ ...ctx, system: true }, r.id, { includeDeleted: true }));
  }
  await purgeOne(ctx, a);
  await afterMoved(ctx, rooted);
}

async function purgeOne(ctx: Context, a: LoadedAsset) {
  for (const hook of purgeHooks.get(a.kind) ?? []) await hook(ctx, a);
  await transaction(async () => {
    // 先锁 assets 行再动明细行：与 updateAsset、系统集成凭据的读-改-写同一加锁顺序（反过来会与它们死锁）
    if (getDataSource().options.type !== "better-sqlite3")
      await repo(Assets).createQueryBuilder("a").setLock("pessimistic_write").where("a.id = :id AND a.workspaceId = :ws", { id: a.id, ws: ctx.workspaceId }).getOne();
    if (a.locatorId && detailRepo(a.kind)) await detailRepo(a.kind)!.delete({ id: a.locatorId });
    await repo(AssetGrants).delete({ assetId: a.id });
    await repo(AssetLinks).delete({ assetId: a.id });
    await repo(AssetVersions).delete({ assetId: a.id });
    await repo(Assets).delete({ id: a.id, workspaceId: ctx.workspaceId });
    await deletePaths([a.id]);
  });
  if (a.hasSecret) invalidateWorkspaceSecrets(ctx.workspaceId);
}

/** 目录下全部内容的行（不含目录自身，按深度从浅到深；闭包表一次查出） */
async function descendantRows(ctx: Context, folderId: string, includeDeleted = false): Promise<AssetRow[]> {
  const nodes = (await subtree(folderId)).filter((n) => n.depth > 0);
  const depth = new Map(nodes.map((n) => [n.assetId, n.depth]));
  const out: AssetRow[] = [];
  for (let i = 0; i < nodes.length; i += 500) {
    const ids = nodes.slice(i, i + 500).map((n) => n.assetId);
    out.push(...(await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(ids), ...(includeDeleted ? {} : { deletedAt: IsNull() }) } })));
  }
  return out.sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
}

/** 回收站里超过 30 天的资产（保留期清理用，系统身份） */
export async function expiredTrash(before = now() - TRASH_DAYS * 86_400_000) {
  return repo(Assets).find({ where: { deletedAt: LessThanOrEqual(before) }, select: { id: true, workspaceId: true } });
}
