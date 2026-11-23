/**
 * 本体定义服务（计划 M1-4，设计 §1.1 / §6.1 / §6.4）：本体是配置类资产（kind = ontology，明细 asset_ontologies）。
 * - 公共本体：每个工作空间正好一个，第一次打开自动建（应用层锁工作空间行 + 唯一索引 coreMarker 兜底）；归工作空间所有者。
 * - 场景：任意多个；建它的人是负责人（可转移）；P0 对成员可查看、编辑者可编辑（defaultVisibility = edit，成员按角色封顶为查看）。
 * - 草稿：整份定义或变更（ChangeOp）保存，expectedDraftHash 对不上 409 conflict（details.draftHash 是当前值）。
 * - 发布、回滚、版本列表在 publish.ts；本体资产不进通用版本历史（VERSIONED_KINDS），版本就是 onto_versions。
 * ontologyId（onto_versions、onto_objects 等表里的列）= 本体资产 id。
 */
import { getBlobText } from "../blobs/store.ts";
import { In, IsNull } from "typeorm";
import { getDataSource, isUniqueViolation, repo } from "../db/data-source.ts";
import { AssetAgents, AssetOntologies, Assets, OntoExtensions, OntoLinks, OntoObjects, OntoObjectVersions, OntoVersions, OntoViolations } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, transaction, type Context } from "../store";
import { createAsset, getAsset, hydrateDetailRow, listAssets, metaOf, patchAsset, trashAsset, updateAsset, workspaceOwner, type AssetMeta, type LoadedAsset } from "../assets/repo";
import { atLeast, permissionsOf, type Level } from "../assets/acl";
import { lockTree } from "../assets/paths";
import { transferAsset } from "../assets/ownership";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { ChangeApplyError, applyChanges, applySettingChanges, diffDefs, normalizeChange } from "../../shared/ontology/diff.ts";
import { isValidSlug, scopedName } from "../../shared/ontology/names.ts";
import { changeOpSchema, parseDef, parseSettings } from "../../shared/ontology/schema.ts";
import { emptyDef, isMetricReuse, type ChangeOp, type Layer, type OntologyAssetData, type OntologyDef, type OntologySettings, type ScenarioKind } from "../../shared/ontology/types.ts";
import { validTimezone } from "../../shared/ontology/validate.ts";
import { definitionHash } from "../../shared/ontology/version.ts";
import { parseStoredDef } from "../../shared/ontology/upgrade.ts";
import { pendingOverview } from "../../shared/ontology/changes.ts";
import { requireEntitlement } from "../billing/subscriptions.ts";
import { coreMetricsInScope } from "../../shared/ontology/scope.ts";

export const CORE_REF = "core";
export const CORE_SLUG = "core";
/** 草稿（规范化 JSON）上限 */
export const DRAFT_MAX_BYTES = 2_000_000;

/** 路由里的 :id 是不是本体：资产 id（ontology_…）或别名 core */
export const isOntologyRef = (s: string | undefined): s is string => !!s && (s === CORE_REF || /^ontology_[A-Za-z0-9]+$/.test(s));

export type OntologySummary = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  layer: Layer;
  slug: string;
  v: number;
  dirty: boolean;
  /** 场景：自己的 + 引用的公共类型（与详情页同一口径，listOntologies 补算） */
  types: number;
  /** 场景：自己的（不算复用）+ 引用带来的公共指标（同上） */
  metrics: number;
  actions: number;
  /** 场景：引用的公共类型数 */
  uses: number;
  /** 绑定了它的 Agent 数（只数调用者看得到的；总览列表用） */
  agents: number;
  /** 公共本体：检查变化发现、还没处理掉的条目数（计划 M2-7） */
  pending: number;
  publishedAt: number | null;
  updatedAt: number;
  permission: Level;
};

export type OntologyDetail = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  updatedAt: number;
  permission: Level;
  data: OntologyAssetData;
  canEdit: boolean;
  canPublish: boolean;
  counts: { types: number; links: number; constraints: number; metrics: number; actions: number; objects: number };
  boundAgents: { id: string; name: string }[];
  /** 场景：引用的公共本体（总是用它最新的已发布版本） */
  core: { id: string; v: number } | null;
  /** 场景：公共本体「待处理」里有几项（场景里改公共本体的条目拆进了公共本体草稿，要在公共本体那边处理；走查 10） */
  corePending?: number;
  /**
   * 正在用的集成动作（已发布定义里的名字）：被 Agent 选中，或被没过期的自动规则用到（P1 N6）。
   * 关系图节点、类型状态的「能读，不能改」只看这些，和概览「数据接入」同一条判断。
   */
  actionsInUse: string[];
};

export const defaultSettings = (): OntologySettings => {
  const r = parseSettings({});
  if (!r.ok) throw new Error("默认设置解析失败");
  // 可见范围（P1 N2 预留，设置抽屉不显示）：P1 只有「全部可见」，P2 才有按负责人 / 属性限定
  return { ...r.value, access: { mode: "all" } };
};

const initialData = (layer: Layer, slug: string, draft: OntologyDef = emptyDef()): OntologyAssetData => ({
  layer,
  slug,
  draft,
  published: null,
  v: 0,
  draftHash: definitionHash(draft),
  publishedHash: null,
  settings: defaultSettings(),
  publishedAt: null,
});

/** 资产里的 data 规范成 OntologyAssetData（description 是资产列，写回时由 describe() 带上） */
export const ontologyData = (a: Pick<LoadedAsset, "data">): OntologyAssetData & { description?: string } => a.data as OntologyAssetData & { description?: string };

// ── 读 ──

/** 公共本体的资产行（不检查权限；含回收站里的） */
export async function coreRow(ctx: Pick<Context, "workspaceId">) {
  const d = await repo(AssetOntologies).findOne({ where: { workspaceId: ctx.workspaceId, coreMarker: 1 }, select: { id: true } });
  if (!d) return null;
  return repo(Assets).findOne({ where: { workspaceId: ctx.workspaceId, locatorId: d.id, kind: "ontology" } });
}

/**
 * 确保有公共本体：没有就建一个空的（归工作空间所有者）。公共本体在回收站里时不另建（恢复或彻底删除后再说），返回 null。
 * 并发：锁工作空间行后再查一次；唯一索引 (workspaceId, coreMarker) 兜底，撞了就读已有的。
 */
export async function ensureCore(ctx: Context, locale: Locale = "zh"): Promise<AssetMeta | null> {
  const found = await coreRow(ctx);
  if (found) return found.deletedAt ? null : metaOf(found);
  const ownerId = await workspaceOwner(ctx.workspaceId);
  const sys: Context = { workspaceId: ctx.workspaceId, userId: ownerId, role: "owner", system: true };
  try {
    await transaction(async () => {
      await lockTree(ctx.workspaceId);
      if (await coreRow(ctx)) return;
      // 时区按工作空间（创建者浏览器的时区，server/workspace-timezone.ts），没记的用 UTC
      const { storedWorkspaceTimezone } = await import("../workspace-timezone.ts");
      const tz = await storedWorkspaceTimezone(ctx.workspaceId);
      const init = initialData("core", CORE_SLUG);
      await createAsset(sys, "ontology", translate(locale, msg("公共本体")), tz ? { ...init, settings: { ...init.settings, timezone: tz } } : init, { ownerId });
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  const row = await coreRow(ctx);
  if (!row) fail(500, "公共本体没建成，请重试");
  return row!.deletedAt ? null : metaOf(row!);
}

/** 本体资产 id 的样子（ontology_ 开头）；别的写法按名字、标识找 */
const ONTOLOGY_ID = /^ontology_[A-Za-z0-9]+$/;

/**
 * 按名字或场景标识找本体（看得到的里面找；走查 11 严重 2：搭建模式用名字、标识读场景都报「找不到资产」）。
 * 对上不止一个时 400 列出候选（名字 + 标识 + id），一个也没有时 404 列出现有的本体。
 */
async function ontologyIdByName(ctx: Context, ref: string, locale: Locale): Promise<string> {
  const want = ref.trim().toLowerCase();
  const l = await listOntologies(ctx, locale);
  const all = [...(l.core ? [l.core] : []), ...l.scenarios];
  const hits = all.filter((x) => x.slug.toLowerCase() === want || x.name.trim().toLowerCase() === want);
  const line = (xs: typeof all) => xs.map((x) => `${x.name}（${x.layer === "core" ? CORE_REF : x.slug}，${x.id}）`).join("、");
  if (hits.length === 1) return hits[0].id;
  if (hits.length > 1) fail(400, "「{ref}」对上了不止一个本体：{list}。用 id 指定", { ref: ref.slice(0, 80), list: line(hits) }, { code: "ambiguous_ontology" });
  fail(404, "找不到本体「{ref}」。现有本体：{list}（可以写 id、名字或标识）", { ref: ref.slice(0, 80), list: line(all) || "—" }, { code: "not_found" });
}

/** :id → 资产 id（core 别名按需自动建公共本体；名字、场景标识也认） */
export async function resolveOntologyId(ctx: Context, ref: string, locale: Locale = "zh"): Promise<string> {
  if (ref !== CORE_REF) return ONTOLOGY_ID.test(ref) ? ref : ontologyIdByName(ctx, ref, locale);
  const core = await ensureCore(ctx, locale);
  if (!core) fail(404, "公共本体在回收站里：先恢复，或彻底删除后再重新开始");
  return core!.id;
}

/** 读一个本体（need 默认 view；看不到 404，权限不够 403） */
export async function getOntology(ctx: Context, ref: string, o: { need?: Level; locale?: Locale } = {}): Promise<LoadedAsset> {
  const id = await resolveOntologyId(ctx, ref, o.locale);
  return getAsset(ctx, id, { need: o.need ?? "view", kinds: ["ontology"] });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function summaryOf(a: AssetMeta & { permission: Level }): OntologySummary {
  const s = a.summary as Record<string, unknown>;
  return {
    id: a.id,
    name: a.name,
    description: a.description ?? "",
    ownerId: a.ownerId,
    layer: s.layer === "core" ? "core" : "scenario",
    slug: str(s.slug),
    v: num(s.v),
    dirty: s.dirty === true,
    types: num(s.types),
    metrics: num(s.metrics),
    actions: num(s.actions),
    uses: num(s.uses),
    agents: 0,
    pending: num(s.pending),
    publishedAt: typeof s.publishedAt === "number" ? s.publishedAt : null,
    updatedAt: Number(a.updatedAt),
    permission: a.permission,
  };
}

/**
 * 场景行的对象类型 / 指标数与场景详情（presentOntology + 详情页页签）同一口径（走查 9：列表写 0、概览写 3 / 9）：
 * 对象类型 = 自己的 + 引用的公共类型，指标 = 自己的（不算复用）+ 按公共本体已发布定义看得到的公共指标。
 * 只为有引用或有指标的场景读草稿：公共本体一次、场景草稿一次批量读，不逐个查。
 */
async function scenarioScopeCounts(scenarios: AssetMeta[], coreAsset: AssetMeta | null): Promise<Map<string, { types: number; metrics: number }>> {
  const out = new Map<string, { types: number; metrics: number }>();
  const need = scenarios.filter((a) => a.locatorId && (num(a.summary.uses) > 0 || num(a.summary.metrics) > 0));
  if (!need.length) return out;
  const coreLoc = coreAsset?.locatorId;
  const ids = [...need.map((a) => a.locatorId!), ...(coreLoc ? [coreLoc] : [])];
  // 定义在对象存储里（draftSha / publishedSha），按 sha 取回（进程内缓存）
  const rows = await Promise.all((await repo(AssetOntologies).find({ where: { id: In(ids) }, select: { id: true, workspaceId: true, draftSha: true, publishedSha: true, settings: true } })).map((r) => hydrateDetailRow("ontology", r.workspaceId, r)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const c = coreLoc ? byId.get(coreLoc) : undefined;
  const corePub = c?.published ? parseStoredDef(c.published, c.settings) : null;
  for (const a of need) {
    const r = byId.get(a.locatorId!);
    if (!r?.draft) continue;
    const draft = parseStoredDef(r.draft, r.settings);
    const uses = draft.uses ?? [];
    // 与 presentOntology 一致：引用的类型里至少有一个在公共本体已发布定义里，才算公共指标
    const sharedMetrics = corePub && uses.some((u) => corePub.types.some((t) => t.name === u)) ? coreMetricsInScope(draft, corePub).size : 0;
    out.set(a.id, { types: draft.types.length + uses.length, metrics: draft.metrics.filter((m) => !isMetricReuse(m)).length + sharedMetrics });
  }
  return out;
}

/** 总览：公共本体（第一次访问时自动建）与看得到的场景（按更新时间倒序） */
export async function listOntologies(ctx: Context, locale: Locale = "zh"): Promise<{ core: OntologySummary | null; coreTrashed: { id: string; name: string; deletedAt: number } | null; scenarios: OntologySummary[] }> {
  const core = await ensureCore(ctx, locale);
  const trashed = core ? null : await coreRow(ctx);
  const all = await listAssets(ctx, { kinds: ["ontology"] });
  const bound = await boundAgents(ctx, all.map((a) => a.id));
  const scoped = await scenarioScopeCounts(all.filter((a) => a.summary.layer !== "core"), core);
  const summaries = all.map((a) => ({ ...summaryOf(a), ...scoped.get(a.id), agents: bound.filter((b) => b.ontologyIds.includes(a.id)).length }));
  return {
    core: summaries.find((s) => s.layer === "core") ?? null,
    coreTrashed: trashed?.deletedAt ? { id: trashed.id, name: trashed.name, deletedAt: Number(trashed.deletedAt) } : null,
    scenarios: summaries.filter((s) => s.layer === "scenario").sort((a, b) => b.updatedAt - a.updatedAt),
  };
}

/** 能发布：公共本体要能管理（所有者或被授予管理的成员），场景要能编辑 */
export const canPublishOf = (layer: Layer, permission: Level) => atLeast(permission, layer === "core" ? "manage" : "edit");

/** 详情：定义、权限、计数、绑定的 Agent、场景引用的公共本体版本 */
export async function presentOntology(ctx: Context, a: LoadedAsset): Promise<OntologyDetail> {
  const data = ontologyData(a);
  const draft = data.draft ?? emptyDef();
  const objects = await repo(OntoObjects).count({ where: { workspaceId: ctx.workspaceId, ontologyId: a.id, deletedAt: IsNull() } });
  let core: OntologyDetail["core"] = null;
  let corePending: number | undefined;
  // 场景页头的计数也算上引用的公共本体类型带来的（走查 11 X3：只引用公共类型的场景显示关系 0、指标 0、对象 0）
  const shared = { links: 0, metrics: 0, objects: 0 };
  if (data.layer === "scenario") {
    const row = await coreRow(ctx);
    const d = row && !row.deletedAt && row.locatorId ? await hydrateDetailRow("ontology", ctx.workspaceId, await repo(AssetOntologies).findOne({ where: { id: row.locatorId }, select: { id: true, v: true, draftSha: true, publishedSha: true, settings: true } })) : null;
    if (row && d) {
      core = { id: row.id, v: Number(d.v) || 0 };
      const { consentCoverage } = await import("./consents.ts");
      const cov = await consentCoverage(ctx.workspaceId);
      const corePub = d.published ? parseStoredDef(d.published, d.settings) : null;
      corePending = pendingOverview({ published: corePub, draft: parseStoredDef(d.draft, d.settings), layer: "core", piiConsented: (t, p) => cov.covers(row.id, t, p) }).count;
      const uses = new Set((draft.uses ?? []).filter((u) => corePub?.types.some((t) => t.name === u)));
      if (corePub && uses.size) {
        shared.links = corePub.links.filter((l) => uses.has(l.from) && uses.has(l.to)).length;
        shared.metrics = coreMetricsInScope(draft, corePub).size;
        shared.objects = await repo(OntoObjects).count({ where: { workspaceId: ctx.workspaceId, ontologyId: row.id, type: In([...uses]), deletedAt: IsNull() } });
      }
    }
  }
  const { description: _d, ...rest } = data;
  return {
    id: a.id,
    name: a.name,
    description: a.description ?? "",
    ownerId: a.ownerId,
    updatedAt: Number(a.updatedAt),
    permission: a.permission,
    data: rest,
    canEdit: atLeast(a.permission, "edit"),
    canPublish: canPublishOf(data.layer, a.permission),
    counts: {
      types: draft.types.length,
      links: draft.links.length + shared.links,
      constraints: draft.constraints.length,
      metrics: draft.metrics.filter((m) => !isMetricReuse(m)).length + shared.metrics,
      actions: draft.actions.length,
      objects: objects + shared.objects,
    },
    boundAgents: (await boundAgents(ctx, [a.id])).map(({ id, name }) => ({ id, name })),
    core,
    ...(corePending !== undefined ? { corePending } : {}),
    ...(await packPublishersOf(ctx, a.id, data, canPublishOf(data.layer, a.permission))),
    actionsInUse: await actionsInUseOf(ctx, data),
  };
}

/** 数据包升级在草稿里等发布、看的人自己不能发布时：谁能发布（名字；「待处理」那一行写明找谁） */
async function packPublishersOf(ctx: Context, id: string, data: OntologyAssetData, canPublish: boolean): Promise<{ packPublishers?: string[] }> {
  if (canPublish || data.layer !== "core") return {};
  const { packUpgradeNotices } = await import("../../shared/ontology/pack-upgrade.ts");
  if (!packUpgradeNotices(data).length) return {};
  const { ontologyPublishers } = await import("./review-guard.ts");
  const ids = await ontologyPublishers(ctx, id).catch(() => [] as string[]);
  const { Users } = await import("../db/entities.ts");
  const users = ids.length ? await repo(Users).find({ where: { id: In(ids.slice(0, 20)) }, select: { id: true, name: true } }) : [];
  return { packPublishers: users.map((u) => u.name).filter(Boolean) };
}

/** 已发布定义里正在用的集成动作（Agent 选中的全名、自动规则里写的名字都认）；没有集成动作时不查 */
async function actionsInUseOf(ctx: Context, data: OntologyAssetData): Promise<string[]> {
  const actions = (data.published?.actions ?? []).filter((x) => x.kind === "integration");
  if (!actions.length) return [];
  try {
    const { enabledOntologyActions } = await import("./templates/apply.ts");
    const on = await enabledOntologyActions(ctx);
    return actions.filter((x) => on.has(x.name) || on.has(scopedName(data.layer, data.slug, x.name))).map((x) => x.name);
  } catch {
    return [];
  }
}

/**
 * 绑定了这些本体的 Agent（AgentConfig.ontology.ids，M1-7 加的字段）：只列调用者看得到的。actions = 这个 Agent 打开的本体动作（全名）。
 * 先用 LIKE 在 Agent 配置里粗筛（id 只含字母数字下划线），再解析确认。
 */
export async function boundAgents(ctx: Context, ontologyIds: string[]): Promise<{ id: string; name: string; ontologyIds: string[]; actions: string[] }[]> {
  const ids = ontologyIds.filter((x) => /^[A-Za-z0-9_]+$/.test(x));
  if (!ids.length) return [];
  const agents = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "agent", deletedAt: IsNull() } });
  const byLocator = new Map(agents.filter((a) => a.locatorId).map((a) => [a.locatorId!, a]));
  if (!byLocator.size) return [];
  const qb = repo(AssetAgents).createQueryBuilder("d").select(["d.id", "d.config"]).where("d.id IN (:...ids)", { ids: [...byLocator.keys()] });
  qb.andWhere(`(${ids.map((_, i) => `d.config LIKE :o${i}`).join(" OR ")})`, Object.fromEntries(ids.map((id, i) => [`o${i}`, `%"${id}"%`])));
  const hits: { row: (typeof agents)[number]; bound: string[]; actions: string[] }[] = [];
  for (const d of await qb.getMany()) {
    let bound: string[] = [];
    let actions: string[] = [];
    try {
      const cfg = JSON.parse(d.config || "{}");
      bound = Array.isArray(cfg?.ontology?.ids) ? cfg.ontology.ids.filter((x: unknown) => typeof x === "string" && ids.includes(x)) : [];
      actions = Array.isArray(cfg?.ontology?.actions) ? cfg.ontology.actions.filter((x: unknown) => typeof x === "string") : [];
    } catch {
      bound = [];
    }
    const row = byLocator.get(d.id);
    if (row && bound.length) hits.push({ row, bound, actions });
  }
  const perms = ctx.system ? null : await permissionsOf(ctx, hits.map((h) => h.row));
  return hits
    .filter((h) => !perms || atLeast(perms.get(h.row.id) ?? "none", "view"))
    .map((h) => ({ id: h.row.id, name: h.row.name, ontologyIds: h.bound, actions: h.actions }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ── 写 ──

/** 写之前锁住资产行（pg；sqlite 的事务本身串行），之后的读拿到的是最新值 */
export async function lockOntology(ctx: Context, id: string): Promise<void> {
  if (getDataSource().options.type !== "better-sqlite3")
    await repo(Assets).createQueryBuilder("a").setLock("pessimistic_write").where("a.id = :id AND a.workspaceId = :ws", { id, ws: ctx.workspaceId }).getOne();
}

/** 写回资产（明细 + 列表摘要）；data 带 description，资产的描述列不被清掉 */
export async function writeOntology(ctx: Context, a: LoadedAsset, next: Partial<OntologyAssetData>, need: Level = "edit", o: { trustRecent?: boolean } = {}): Promise<LoadedAsset> {
  return updateAsset(ctx, a.id, { data: { ...ontologyData(a), description: a.description ?? "", ...next } }, { need, ...o });
}

export function assertDraftHash(data: OntologyAssetData, expected: string | undefined) {
  if (expected !== undefined && expected !== data.draftHash)
    fail(409, "草稿已被别人改过，请刷新后再改", undefined, { code: "conflict", details: { draftHash: data.draftHash } });
}

/** 形状不对：400，details.issues 是问题清单（message 是源文案，界面翻译） */
export function parseDefinitionOrFail(raw: unknown): OntologyDef {
  const r = parseDef(raw);
  if (!r.ok) fail(400, "定义的格式不对", undefined, { code: "invalid_definition", details: { issues: r.issues } });
  const def = (r as { ok: true; value: OntologyDef }).value;
  if (Buffer.byteLength(JSON.stringify(def)) > DRAFT_MAX_BYTES) fail(400, "定义太大了：最多 {n} MB", { n: DRAFT_MAX_BYTES / 1_000_000 });
  return def;
}

export function parseChangesOrFail(raw: unknown): ChangeOp[] {
  if (!Array.isArray(raw)) fail(400, "变更要是数组");
  const out: ChangeOp[] = [];
  for (const [i, c] of (raw as unknown[]).entries()) {
    const r = changeOpSchema.safeParse(c);
    if (!r.success) fail(400, "第 {n} 条变更的格式不对", { n: i + 1 }, { code: "invalid_change" });
    out.push(normalizeChange(r.data as ChangeOp));
  }
  return out;
}

/** 构建元数据（构建进度、画像、评审结论）：导入的定义里没有时沿用原草稿的 */
const keepBuildMeta = (next: OntologyDef, prev: OntologyDef | null): OntologyDef => {
  const out = { ...next };
  for (const k of ["build", "profiles", "reviewed"] as const) if (out[k] === undefined && prev?.[k] !== undefined) (out as Record<string, unknown>)[k] = prev[k];
  return out;
};

export type DraftInput = { changes?: unknown; definition?: unknown; expectedDraftHash?: string };

/**
 * 保存草稿：整份定义（definition）或一组变更（changes，setting 类变更改设置）。草稿可以暂时不合法（发布时检查），
 * 只要求形状对。expectedDraftHash 不传时不做乐观锁（内部调用）；接口层要求必传。
 * 返回新资产与相对原草稿的差异。
 */
export async function saveDraft(ctx: Context, ref: string, input: DraftInput): Promise<{ asset: LoadedAsset; changes: ChangeOp[] }> {
  const id = await resolveOntologyId(ctx, ref);
  // 先在事务外解析（纯计算）：sqlite 的事务持进程锁，事务里只做数据库操作
  const definition = input.definition !== undefined ? parseDefinitionOrFail(input.definition) : null;
  const changes = input.changes !== undefined ? parseChangesOrFail(input.changes) : [];
  if (!definition && input.changes === undefined) fail(400, "要给 definition 或 changes");
  return transaction(async () => {
    await lockOntology(ctx, id);
    const a = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
    const data = ontologyData(a);
    assertDraftHash(data, input.expectedDraftHash);
    const prev = data.draft ?? emptyDef();
    let draft: OntologyDef;
    let settings = data.settings ?? defaultSettings();
    if (definition) draft = keepBuildMeta(definition, prev);
    else {
      try {
        draft = applyChanges(prev, changes.filter((c) => c.kind !== "setting"));
      } catch (e) {
        if (e instanceof ChangeApplyError) throw new ApiError(400, e.message, { params: e.params, code: "change_conflict" });
        throw e;
      }
      const settingChanges = changes.filter((c) => c.kind === "setting");
      if (settingChanges.length) settings = await changeSettings(ctx, a, applySettingChanges(settings, settingChanges));
    }
    if (Buffer.byteLength(JSON.stringify(draft)) > DRAFT_MAX_BYTES) fail(400, "定义太大了：最多 {n} MB", { n: DRAFT_MAX_BYTES / 1_000_000 });
    const asset = await writeOntology(ctx, a, { draft, draftHash: definitionHash(draft), settings });
    return { asset, changes: diffDefs(prev, draft) };
  });
}

/** 导入整份定义成为草稿（返回相对原草稿的差异，界面据此显示改了什么） */
export async function importDefinition(ctx: Context, ref: string, definition: unknown, expectedDraftHash?: string) {
  const out = await saveDraft(ctx, ref, { definition, expectedDraftHash });
  await audit(ctx, "ontology.import", out.asset.id, { name: out.asset.name, changes: out.changes.length });
  return out;
}

/** 导出：不给 v 是当前草稿，给 v 是那个已发布版本。去掉构建元数据（画像、评审、进度） */
export async function exportDefinition(ctx: Context, ref: string, v?: number): Promise<{ format: "kumi.ontology/1"; name: string; layer: Layer; slug: string; v: number | null; definitionHash: string; definition: OntologyDef }> {
  const a = await getOntology(ctx, ref);
  const data = ontologyData(a);
  let def: OntologyDef;
  if (v === undefined) def = data.draft ?? emptyDef();
  else {
    const row = await repo(OntoVersions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: a.id, v } });
    if (!row) fail(404, "找不到这个版本");
    def = parseStoredDef(await getBlobText(row!.workspaceId, row!.definitionSha));
  }
  const { build: _b, profiles: _p, reviewed: _r, ...definition } = def;
  return { format: "kumi.ontology/1", name: a.name, layer: data.layer, slug: data.slug, v: v ?? null, definitionHash: definitionHash(definition), definition };
}

/** 设置变更：校验时区、币种；改个人信息名单只有工作空间所有者能做（记审计） */
async function changeSettings(ctx: Context, a: LoadedAsset, next: OntologySettings): Promise<OntologySettings> {
  const r = parseSettings(next);
  if (!r.ok) fail(400, "设置的格式不对", undefined, { code: "invalid_settings", details: { issues: r.issues } });
  const s = (r as { ok: true; value: OntologySettings }).value;
  if (!validTimezone(s.timezone)) fail(400, "时区「{tz}」不认识", { tz: s.timezone });
  if (!/^[A-Z]{3}$/.test(s.currency)) fail(400, "币种要是三位大写字母代码（例如 CNY）");
  // 场景用公共本体的时区、币种（页面上也这么写）：场景自己改不了，要改就改公共本体的设置（真实模型走查 10 严重 7）
  if (ontologyData(a).layer === "scenario") {
    const core = await coreSettings(ctx);
    if (core && (s.timezone !== core.timezone || s.currency !== core.currency))
      fail(400, "场景用公共本体的时区、币种（{tz} · {currency}）：要改就改公共本体的设置", { tz: core.timezone, currency: core.currency }, { code: "scenario_settings_follow_core" });
  }
  const before = ontologyData(a).settings?.piiAccess ?? [];
  const after = s.piiAccess ?? [];
  if (JSON.stringify([...before].sort()) !== JSON.stringify([...after].sort())) {
    if (ctx.role !== "owner" || ctx.apiKeyId) fail(403, "只有工作空间所有者可以修改能查看个人信息的人");
    await audit(ctx, "ontology.pii_access", a.id, { name: a.name, count: after.length });
  }
  return s;
}

/** 公共本体的设置（没有公共本体时 null）。场景的时区、币种跟它 */
export async function coreSettings(ctx: Pick<Context, "workspaceId">): Promise<OntologySettings | null> {
  const d = await repo(AssetOntologies).findOne({ where: { workspaceId: ctx.workspaceId, coreMarker: 1 }, select: { id: true, settings: true } });
  if (!d) return null;
  try {
    return { ...defaultSettings(), ...(JSON.parse(d.settings || "{}") as Partial<OntologySettings>) };
  } catch {
    return defaultSettings();
  }
}

/** 公共本体改了时区、币种：各场景跟着改（场景用公共本体的设置） */
async function syncScenarioSettings(ctx: Context, core: OntologySettings): Promise<void> {
  const rows = await repo(AssetOntologies).find({ where: { workspaceId: ctx.workspaceId, coreMarker: IsNull() }, select: { id: true, settings: true } });
  for (const r of rows) {
    let cur: Partial<OntologySettings> = {};
    try {
      cur = JSON.parse(r.settings || "{}");
    } catch {
      cur = {};
    }
    if (cur.timezone === core.timezone && cur.currency === core.currency && cur.weekStart === core.weekStart) continue;
    await repo(AssetOntologies).update({ id: r.id }, { settings: JSON.stringify({ ...cur, timezone: core.timezone, currency: core.currency, ...(core.weekStart ? { weekStart: core.weekStart } : {}) }) });
  }
}

export type OntologyPatch = { name?: string; description?: string; settings?: Partial<OntologySettings>; ownerId?: string };

/** 改名称 / 说明 / 设置 / 负责人（负责人只有场景能转移） */
export async function patchOntology(ctx: Context, ref: string, p: OntologyPatch): Promise<LoadedAsset> {
  const id = await resolveOntologyId(ctx, ref);
  let a = await getAsset(ctx, id, { kinds: ["ontology"] });
  const layer = ontologyData(a).layer;
  const scenario = layer === "scenario";
  if (p.ownerId !== undefined && !scenario) fail(400, "公共本体归工作空间所有者，不能转移");
  if (p.name !== undefined || p.description !== undefined) {
    const name = p.name?.trim();
    if (p.name !== undefined && !name) fail(400, "名称不能为空");
    a = await patchAsset(ctx, id, { ...(name ? { name } : {}), ...(p.description !== undefined ? { description: p.description } : {}) });
    await audit(ctx, scenario ? "ontology.scenario.update" : "ontology.update", id, { name: a.name });
  }
  if (p.settings !== undefined) {
    a = await transaction(async () => {
      await lockOntology(ctx, id);
      const cur = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
      const curSettings = ontologyData(cur).settings ?? defaultSettings();
      // 数据包版本记录、删掉过的规则模板只由服务端写（upgradePlatformPack / deleteRule），设置接口传来的不收
      const settings = await changeSettings(ctx, cur, { ...curSettings, ...p.settings, packs: curSettings.packs, ruleTemplatesOff: curSettings.ruleTemplatesOff } as OntologySettings);
      const out = await writeOntology(ctx, cur, { settings });
      if (!scenario) await syncScenarioSettings(ctx, settings);
      return out;
    });
    await audit(ctx, "ontology.settings", id, { name: a.name });
  }
  if (p.ownerId !== undefined) {
    await transferAsset(ctx, id, { toUserId: p.ownerId, keepAccess: true });
    await audit(ctx, "ontology.scenario.transfer", id, { name: a.name, to: p.ownerId, agents: (await boundAgents({ ...ctx, system: true }, [id])).length });
  }
  return getAsset(ctx, id, { kinds: ["ontology"] });
}

/** kind：场景的种类（结构标记，审计 #99）：promo = 大促 / 促销类 */
export type ScenarioInput = { name: string; slug: string; description?: string; uses?: string[]; kind?: ScenarioKind };

/** 新建场景：标识工作空间内唯一（唯一索引兜底）；uses 只能引用公共本体已发布的类型 */
/**
 * 新建场景之前的检查（名字、标识合法、标识没被用过、不和公共本体的类型同名、uses 引用的类型已发布）：不对就 400 / 409。
 * create_scenario 在出确认卡之前就跑它（走查 11 一般 2：标识冲突在用户同意后才报错），新建时再跑一遍。不会顺手建公共本体。
 */
export async function checkScenarioInput(ctx: Context, input: ScenarioInput): Promise<void> {
  if (!input.name?.trim()) fail(400, "名称不能为空");
  if (!isValidSlug(input.slug) || input.slug === CORE_SLUG) fail(400, "场景标识「{slug}」不合法：用小写字母开头，只含小写字母、数字和下划线，2–24 个字", { slug: input.slug });
  // 场景数按套餐（计费 B4）：到了上限 402 plan_required；回收站里的不算，已有的照常使用。出确认卡之前也检查
  await requireEntitlement(ctx, "ontologyScenarios", () => liveScenarios(ctx.workspaceId));
  if (await repo(AssetOntologies).existsBy({ workspaceId: ctx.workspaceId, slug: input.slug })) fail(409, "已有标识为「{slug}」的场景，请换一个标识", { slug: input.slug });
  const row = await coreRow(ctx);
  const coreDraft = row?.locatorId && !row.deletedAt ? await hydrateDetailRow("ontology", ctx.workspaceId, await repo(AssetOntologies).findOne({ where: { id: row.locatorId }, select: { id: true, draftSha: true, settings: true } })) : null;
  const published = row && !row.deletedAt ? await publishedOf(row.id) : null;
  // 场景标识和公共类型同名时「store_event.store_event」解析不了（走查 10 严重 4）：不许重名
  const clash = [...(published?.types ?? []), ...(coreDraft ? parseStoredDef(coreDraft.draft, coreDraft.settings).types : [])].find((t) => t.name === input.slug);
  if (clash) fail(400, "场景标识「{slug}」和公共本体的类型「{title}」同名，场景里的名字会解析不了：换一个标识（例如 {slug}_ops）", { slug: input.slug, title: clash.title || clash.name });
  const uses = [...new Set(input.uses ?? [])];
  if (uses.length) {
    const known = new Set((published?.types ?? []).map((t) => t.name));
    const missing = uses.filter((u) => !known.has(u));
    if (missing.length) fail(400, "公共本体里还没有已发布的类型：{names}", { names: missing.join("、") });
  }
}

export async function createScenario(ctx: Context, input: ScenarioInput, locale: Locale = "zh"): Promise<LoadedAsset> {
  // 按实际角色出拒绝文案（稳定性反馈 M8：以前查看者也写「你是成员」）
  requireEdit(ctx);
  const name = input.name.trim();
  const uses = [...new Set(input.uses ?? [])];
  await ensureCore(ctx, locale);
  await checkScenarioInput(ctx, input);
  const draft: OntologyDef = { ...emptyDef(), uses, ...(input.kind ? { kind: input.kind } : {}) };
  // 场景用公共本体的时区、币种（不是默认的 UTC / USD；走查 10 严重 7）
  const cs = await coreSettings(ctx);
  let created: LoadedAsset;
  try {
    created = await transaction(async () => {
      await lockTree(ctx.workspaceId);
      if (await repo(AssetOntologies).existsBy({ workspaceId: ctx.workspaceId, slug: input.slug })) fail(409, "已有标识为「{slug}」的场景，请换一个标识", { slug: input.slug });
      const init = initialData("scenario", input.slug, draft);
      if (cs) init.settings = { ...init.settings, timezone: cs.timezone, currency: cs.currency };
      return createAsset(ctx, "ontology", name, { ...init, description: input.description ?? "" });
    });
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "已有标识为「{slug}」的场景，请换一个标识", { slug: input.slug });
    throw e;
  }
  await audit(ctx, "ontology.scenario.create", created!.id, { name, slug: input.slug });
  return created!;
}

/** 已发布定义（明细行；没发布过是 null） */
export async function publishedOf(ontologyId: string): Promise<OntologyDef | null> {
  const a = await repo(Assets).findOne({ where: { id: ontologyId }, select: { locatorId: true, workspaceId: true } });
  if (!a?.locatorId) return null;
  const d = await hydrateDetailRow("ontology", a.workspaceId, await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, publishedSha: true, settings: true } }));
  return d?.published ? parseStoredDef(d.published, d.settings) : null;
}

/** 删除（进回收站，30 天）：要能管理；公共本体要先删掉全部场景（onTrash 钩子检查） */
export async function deleteOntology(ctx: Context, ref: string): Promise<void> {
  const id = await resolveOntologyId(ctx, ref);
  const a = await getAsset(ctx, id, { need: "manage", kinds: ["ontology"] });
  const layer = ontologyData(a).layer;
  const agents = (await boundAgents({ ...ctx, system: true }, [id])).length;
  await trashAsset(ctx, id);
  await audit(ctx, layer === "scenario" ? "ontology.scenario.delete" : "ontology.delete", id, { name: a.name, agents });
}

// ── 回收站与彻底删除（server/assets/hooks.ts 登记） ──

async function layerOf(a: Pick<AssetMeta, "locatorId">): Promise<Layer | null> {
  if (!a.locatorId) return null;
  const d = await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, layer: true } });
  return d ? (d.layer === "core" ? "core" : "scenario") : null;
}

/** 还没删的场景（不在回收站） */
async function liveScenarios(workspaceId: string): Promise<number> {
  const ds = await repo(AssetOntologies).find({ where: { workspaceId, layer: "scenario" }, select: { id: true } });
  if (!ds.length) return 0;
  return repo(Assets).count({ where: { workspaceId, kind: "ontology", locatorId: In(ds.map((d) => d.id)), deletedAt: IsNull() } });
}

/** 回收站里的场景标识换成的占位（稳定性 S7：删掉的场景标识仍被占用，删了重建要换好几次标识）；恢复时换回原标识 */
const TRASHED_SLUG = /__del[a-z0-9]+$/;
export const trashedSlug = (slug: string, t: number) => `${slug}__del${t.toString(36)}`;
export const originalSlug = (slug: string) => slug.replace(TRASHED_SLUG, "");

/** 进回收站：公共本体要求先没有场景；对象、关系立即进入删除（软删，保留期任务 30 天后彻底删除），扩展值直接删除；场景的标识让出来 */
export async function onTrashOntology(ctx: Context, a: AssetMeta): Promise<void> {
  const layer = await layerOf(a);
  if (layer === "core" && (await liveScenarios(ctx.workspaceId)) > 0) fail(409, "先删除全部场景，再删除公共本体");
  const t = now();
  // 删掉（进回收站）就和彻底删除一样让出标识：同名重建不再撞「已有标识」；恢复时换回原标识（onRestoreOntology）
  if (layer === "scenario" && a.locatorId) {
    const d = await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, slug: true } });
    if (d && !TRASHED_SLUG.test(d.slug)) await repo(AssetOntologies).update({ id: d.id }, { slug: trashedSlug(d.slug, t) });
  }
  await repo(OntoObjects).update({ workspaceId: ctx.workspaceId, ontologyId: a.id, deletedAt: IsNull() }, { deletedAt: t, deletedReason: "ontology_deleted" });
  await repo(OntoLinks).update({ workspaceId: ctx.workspaceId, ontologyId: a.id, deletedAt: IsNull() }, { deletedAt: t });
  await repo(OntoExtensions).delete({ workspaceId: ctx.workspaceId, ontologyId: a.id });
}

/** 从回收站恢复场景：换回原标识；原标识已经被新建的场景用了时不恢复，说清怎么办 */
export async function onRestoreOntology(ctx: Context, a: AssetMeta): Promise<void> {
  if ((await layerOf(a)) !== "scenario" || !a.locatorId) return;
  const d = await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, slug: true } });
  if (!d || !TRASHED_SLUG.test(d.slug)) return;
  const slug = originalSlug(d.slug);
  if (await repo(AssetOntologies).existsBy({ workspaceId: ctx.workspaceId, slug })) fail(409, "标识「{slug}」已经被新建的场景用了：先给那个场景换个标识或删掉它，再恢复这个场景", { slug });
  await repo(AssetOntologies).update({ id: d.id }, { slug });
}

/** 彻底删除：发布版本、对象、关系、扩展值、违反记录、对象版本 */
export async function onPurgeOntology(ctx: Context, a: AssetMeta): Promise<void> {
  if ((await layerOf(a)) === "core" && (await liveScenarios(ctx.workspaceId)) > 0) fail(409, "先删除全部场景，再删除公共本体");
  await transaction(async () => {
    const ws = ctx.workspaceId;
    const objects = await repo(OntoObjects).find({ where: { workspaceId: ws, ontologyId: a.id }, select: { id: true } });
    for (let i = 0; i < objects.length; i += 500) await repo(OntoObjectVersions).delete({ workspaceId: ws, objectId: In(objects.slice(i, i + 500).map((o) => o.id)) });
    await repo(OntoViolations).delete({ workspaceId: ws, ontologyId: a.id });
    await repo(OntoLinks).delete({ workspaceId: ws, ontologyId: a.id });
    await repo(OntoExtensions).delete({ workspaceId: ws, ontologyId: a.id });
    await repo(OntoObjects).delete({ workspaceId: ws, ontologyId: a.id });
    await repo(OntoVersions).delete({ workspaceId: ws, ontologyId: a.id });
  });
}

/**
 * 定时任务替本体做事（每天检查变化、处理改进建议：读集成要有人的凭据）用谁的身份：最近一次发布它的人——是他确认了现在的来源与定义
 * （安全修复：以前用本体所有者，编辑者改来源绑定、发布后，到点就借所有者的凭据去调；与自动化 / 自动规则「运行身份跟着改了要做的事的人走」同一口径）。
 * 系统自动发布的版本往前找；这个人不在工作空间或只能查看了返回 null（这次不跑，不换成别人）。
 */
export async function publisherCtx(workspaceId: string, ontologyId: string): Promise<Context | null> {
  const rows = await repo(OntoVersions).find({ where: { workspaceId, ontologyId }, order: { v: "DESC" }, select: { id: true, v: true, publishedBy: true }, take: 50 });
  const by = rows.find((r) => r.publishedBy && r.publishedBy !== "system")?.publishedBy;
  if (!by) return null;
  const c = await authorize(by, workspaceId).catch(() => null);
  return c && c.role !== "viewer" ? c : null;
}
