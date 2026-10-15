// 应用读本体（P1 设计 §5；计划 N8）：kumi.ontology.describe / query / metric / resolve / action。
//
// - 声明：kumi-app.json 的 ontology.use（本体标识）→ 权限 ontology.read:<标识>，ontology.actions → ontology.action:<动作>（manifest.ts）。
//   读能力按「已授权的 ontology.read:*」装运行时（loadRuntime，按使用者本人的查看权限，去掉 trusted）；动作只装已授权的。
// - 同一套口径：后端直接调 Agent 读工具的同一组函数（server/ontology/tools.ts ontologyReadApi），数字与出处（source）逐字相同；
//   个人信息照 P0 打码（同一组函数里做）；实时查询用使用者自己的凭据。
// - 使用者看不到声明的本体 → 403「你还不能查看本体「…」，请找它的负责人」（code ontology_forbidden）；
//   本体没发布、被删或改了标识 → describe() 返回空和原因（available: false），其余读能力 409（code ontology_unavailable）。
// - 动作必经确认：第一次返回 confirm（与 Agent 同一张动作确认卡，capabilities.ts confirmationRequired），使用者允许后带 confirmed 再发才执行；
//   要评审（review.when 为真且有别的评审人）时确认后提交评审，返回「已提交评审」；审计 ontology.action（via: app:<ref>）。
import { type KumiTool } from "../agent-types.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AssetOntologies, Assets } from "../../db/entities.ts";
import { ApiError, fail, requireRun, type Context } from "../../store";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { liveSourceLabel } from "../../../shared/ontology/labels.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { scopedName } from "../../../shared/ontology/names.ts";
import { coreRow, getOntology, publishedOf } from "../../ontology/defs.ts";
import { loadRuntime, type OntologyRuntime } from "../../ontology/runtime.ts";
import { ontologyReadApi, QUERY_MAX_LIMIT, ONTOLOGY_TOOL_LABELS, type OntologyToolKit } from "../../ontology/tools.ts";
import { Type } from "typebox";
import type { ToolContext } from "../tools.ts";
import { findMetric } from "../../ontology/metrics.ts";
import { ownedOids } from "../../ontology/owners.ts";
import { fetchLive, LIVE_MAX_ROWS } from "../../ontology/live.ts";
import { actionType, executeAction, planAction, type ActionArgs, type RuntimeAction } from "../../ontology/actions.ts";
import { actionPreview, integrationActionPreview } from "../../ontology/action-preview.ts";
import { reviewRoute, submitActionReview } from "../../ontology/action-review.ts";
import { platformName } from "../../ontology/action-integration.ts";
import { listAssets } from "../../assets/repo";
import { effectiveScopes } from "./installs";
import { ontologyScopeOf, scopeLabel, type AppManifest, type ScopeNames } from "./manifest";
// 只引用类型：capabilities.ts 在末尾注册这里的能力（运行时的 confirmationRequired 在处理函数里按需取，避免循环引用时取到未初始化的值）
import type { Capability, InvokeContext } from "./capabilities";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const NONE = "\u0000none";

// ---------------------------------------------------------------- 本体标识 → 资产

/** 本体标识（core / 场景标识）→ 资产（不判权限）；没有或在回收站 → null */
export async function ontologyBySlug(workspaceId: string, slug: string): Promise<{ id: string; name: string } | null> {
  if (slug === "core") {
    const row = await coreRow({ workspaceId });
    return row && !row.deletedAt ? { id: row.id, name: row.name } : null;
  }
  const d = await repo(AssetOntologies).findOne({ where: { workspaceId, slug }, select: { id: true } });
  if (!d) return null;
  const a = await repo(Assets).findOne({ where: { workspaceId, locatorId: d.id, kind: "ontology", deletedAt: IsNull() }, select: { id: true, name: true } });
  return a ? { id: a.id, name: a.name } : null;
}

/** 动作全名所在的本体标识：公共本体动作原样（core），场景动作「标识.动作」 */
const actionSlug = (name: string) => (name.includes(".") ? name.slice(0, name.indexOf(".")) : "core");

/** 授权页的名字：本体标识 → 本体名，动作全名 → 动作标题（按已发布定义；查不到时不给，标签里用标识） */
export async function ontologyScopeNames(workspaceId: string, m: Pick<AppManifest, "ontology">): Promise<ScopeNames> {
  const out: Required<ScopeNames> = { ontologies: {}, actions: {} };
  if (!m.ontology) return out;
  const defs = new Map<string, OntologyDef | null>();
  const slugs = new Set([...m.ontology.use, ...(m.ontology.actions ?? []).map(actionSlug)]);
  for (const slug of slugs) {
    const hit = await ontologyBySlug(workspaceId, slug);
    if (!hit) continue;
    out.ontologies[slug] = hit.name;
    defs.set(slug, await publishedOf(hit.id).catch(() => null));
  }
  for (const a of m.ontology.actions ?? []) {
    const local = a.includes(".") ? a.slice(a.indexOf(".") + 1) : a;
    const def = defs.get(actionSlug(a));
    const hit = def?.actions?.find((x) => x.name === local || x.name === a);
    if (hit?.title) out.actions[a] = hit.title;
  }
  return out;
}

// ---------------------------------------------------------------- 运行时

type Unavailable = { slug: string; name: string; reason: "not_found" | "unpublished"; message: string };
type AppOntology = { rt: OntologyRuntime; unavailable: Unavailable[]; slugs: string[] };

/** 已授权（且仍在 manifest 里）的本体权限 */
function granted(c: InvokeContext) {
  const scopes = effectiveScopes(c.app, c.install);
  const reads: string[] = [];
  const actions: string[] = [];
  for (const s of scopes) {
    const o = ontologyScopeOf(s);
    if (o?.kind === "read") reads.push(o.name);
    else if (o?.kind === "action") actions.push(o.name);
  }
  return { reads, actions };
}

/**
 * 按已授权的 ontology.read:* 装运行时（使用者本人的查看权限）。没有任何已授权的读权限 → 403 permission_denied；
 * 使用者看不到某个声明的本体 → 403 ontology_forbidden；没发布 / 不在了 → 记进 unavailable（不抛）。
 */
async function appOntology(c: InvokeContext): Promise<AppOntology> {
  const { reads, actions } = granted(c);
  if (!reads.length) {
    const declared = c.app.manifest.ontology?.use?.[0];
    if (!declared) throw new ApiError(403, msg("应用没有在 kumi-app.json 里声明 ontology.use，不能读取本体"), { code: "permission_denied" });
    // 权限名按请求语言（稳定性走查 P3-3）；details 与能力入口的权限拒绝同形，宿主据此给「授予并重新加载」
    const scope = `ontology.read:${declared}`;
    const label = scopeLabel(scope, c.app.manifest, c.locale ?? "zh");
    throw new ApiError(403, msg("应用没有获得「{scope}」权限"), { params: { scope: label }, code: "permission_denied", details: { scope, label, declared: c.app.manifest.permissions.includes(scope) } });
  }
  const user = asUser(c.ctx);
  const ids: string[] = [];
  const unavailable: Unavailable[] = [];
  const nameOf = new Map<string, { slug: string; name: string }>();
  for (const slug of reads) {
    const hit = await ontologyBySlug(c.ctx.workspaceId, slug);
    if (!hit) {
      unavailable.push({ slug, name: slug, reason: "not_found", message: msg("本体「{name}」已经不在了（可能被删除或改了标识）") });
      continue;
    }
    try {
      await getOntology(user, hit.id);
    } catch {
      throw new ApiError(403, msg("你还不能查看本体「{name}」，请找它的负责人"), { params: { name: hit.name }, code: "ontology_forbidden", details: { ontology: slug } });
    }
    ids.push(hit.id);
    nameOf.set(hit.id, { slug, name: hit.name });
  }
  // 动作：所在本体也要在已授权的读里
  const allowed = actions.filter((a) => reads.includes(actionSlug(a)));
  const rt = await loadRuntime(user, { ids, actions: allowed });
  for (const s of rt.skipped) {
    const n = nameOf.get(s.id);
    if (n) unavailable.push({ slug: n.slug, name: n.name, reason: s.reason === "unpublished" ? "unpublished" : "not_found", message: s.reason === "unpublished" ? msg("本体「{name}」还没有发布") : msg("本体「{name}」已经不在了（可能被删除或改了标识）") });
  }
  return { rt, unavailable, slugs: reads };
}

/** 读能力要有可用的本体：都不可用时 409 ontology_unavailable（第一个原因） */
function usable(o: AppOntology): OntologyRuntime {
  if (o.rt.types.size) return o.rt;
  const u = o.unavailable[0];
  throw new ApiError(409, u?.message ?? msg("应用声明的本体现在都不能用"), { params: { name: u?.name ?? "" }, code: "ontology_unavailable", details: { unavailable: o.unavailable.map((x) => ({ ontology: x.slug, reason: x.reason })) } });
}

const tr = (c: InvokeContext, m: string, p?: Record<string, string | number>) => translate(c.locale ?? "zh", m, p);

// ---------------------------------------------------------------- 参数

const where = z.record(z.string(), z.unknown());
const period = z.union([z.string().max(40), z.object({ from: z.string().max(20), to: z.string().max(20) }).strict()]);
const name = z.string().min(1).max(120);

const describeArgs = z.object({ type: name.optional(), metric: name.optional(), link: name.optional(), action: name.optional(), q: z.string().max(80).optional(), page: z.number().int().min(1).max(50).optional() }).strict();
const queryArgs = z
  .object({
    type: name,
    where: where.optional(),
    segment: name.optional(),
    mine: z.boolean().optional(),
    period: period.optional(),
    sort: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(QUERY_MAX_LIMIT).optional(),
    cursor: z.string().max(2000).nullable().optional(),
    include: z.array(z.object({ link: name, limit: z.number().int().min(1).max(50).optional() }).strict()).max(3).optional(),
    select: z.array(z.string().max(80)).max(40).optional(),
  })
  .strict();
const metricArgs = z
  .object({
    metric: name,
    period,
    groupBy: z.array(z.string().max(80)).max(3).optional(),
    grain: z.enum(["day", "week", "month"]).optional(),
    filters: where.optional(),
    segment: name.optional(),
    mine: z.boolean().optional(),
    compare: z.enum(["previous_period", "counterpart"]).optional(),
  })
  .strict();
const resolveArgs = z.object({ text: z.string().trim().min(1).max(200), type: name.optional(), limit: z.number().int().min(1).max(20).optional() }).strict();
const actionArgs = z
  .object({
    name: z.string().min(1).max(80),
    object: z.string().min(1).max(200).optional(),
    toIds: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

// ---------------------------------------------------------------- 「我负责的」

/** 指标的「我负责的」：按维度里第一个配了负责人的类型（分组的维度优先）筛使用者负责的对象 */
async function mineFilter(ctx: Context, rt: OntologyRuntime, metric: string, groupBy: string[] = []): Promise<Record<string, unknown>> {
  const m = findMetric(rt, metric);
  const typeOf = (d: string) => (rt.types.has(d) ? d : m.scope !== "core" && rt.types.has(scopedName("scenario", m.scope, d)) ? scopedName("scenario", m.scope, d) : null);
  const dims = [...groupBy, ...(m.def.dimensions ?? [])];
  const t = dims.map(typeOf).find((x) => x && rt.types.get(x)?.owner);
  if (!t) throw new ApiError(400, msg("「{metric}」不能按负责人筛：它能分组的对象都没有负责人"), { params: { metric: m.def.title }, code: "bad_filter" });
  const def = rt.types.get(t)!;
  const oids =
    def.origin === "source"
      ? (await fetchLive(ctx, rt, t, { where: { owner: "me" }, limit: LIVE_MAX_ROWS })).rows.map((r) => String(r._oid))
      : await ownedOids(ctx, rt, t, [{ op: "eq", value: ctx.userId }]);
  return { [t]: { in: oids.length ? oids : [NONE] } };
}

// ---------------------------------------------------------------- 出处

/** 对象查询的出处：「广告活动 · 实时 · 含 Meta」「营销活动 · 团队维护」；只查某个分群时加「分群：高潜活动 v1」 */
function querySource(r: { typeTitle: string; mode: string; sources?: string[]; segment?: { title: string; v: number } }, locale: Locale): string {
  const mode = r.mode === "live" ? liveSourceLabel(r.sources ?? [], locale) : translate(locale, msg("团队维护"));
  const segment = r.segment ? [translate(locale, msg("分群：{title} v{v}"), { title: r.segment.title, v: r.segment.v })] : [];
  return [r.typeTitle, ...segment, mode].join(" · ");
}

// ---------------------------------------------------------------- 能力

type Cap<A> = Capability<A>;

const describeCap: Cap<z.infer<typeof describeArgs>> = {
  name: "ontology.describe",
  // 读权限有多个（每个本体一个）：在处理函数里按已授权的 ontology.read:* 检查
  scope: () => "",
  schema: describeArgs,
  async handler(c, a) {
    const o = await appOntology(c);
    const unavailable = o.unavailable.map((u) => ({ ontology: u.slug, reason: u.reason, message: tr(c, u.message, { name: u.name }) }));
    if (!o.rt.types.size)
      return { available: false, reason: unavailable[0]?.message ?? tr(c, msg("应用声明的本体现在都不能用")), unavailable, ontology: { scenarios: [] }, types: [], links: [], metrics: [], actions: [], segments: [] };
    const out = (await ontologyReadApi(c.ctx, o.rt).describe(a)) as Record<string, unknown>;
    return { available: true, ...(unavailable.length ? { unavailable } : {}), ...out };
  },
};

const queryCap: Cap<z.infer<typeof queryArgs>> = {
  name: "ontology.query",
  scope: () => "",
  schema: queryArgs,
  async handler(c, a) {
    const rt = usable(await appOntology(c));
    const { mine, cursor, ...rest } = a;
    const r = (await ontologyReadApi(c.ctx, rt).query({ ...(rest as Parameters<ReturnType<typeof ontologyReadApi>["query"]>[0]), ...(cursor ? { cursor } : {}), ...(mine ? { where: { ...(a.where ?? {}), owner: "me" } } : {}) }, { signal: c.signal })) as Record<string, any>;
    // 给模型的说明（answerNotes / notes / next）不给应用
    const { answerNotes: _a, notes: _n, next: _x, ...out } = r;
    const provenance = { type: r.type, typeTitle: r.typeTitle, mode: r.mode, ontology: r.ontology, ...(r.sources ? { sources: r.sources } : {}), ...(r.asOf ? { asOf: r.asOf } : {}), ...(r.fetchedAt ? { fetchedAt: r.fetchedAt } : {}), ...(r.segment ? { segment: { name: r.segment.name, title: r.segment.title, v: r.segment.v } } : {}) };
    return { ...out, provenance, source: querySource(r as never, c.locale ?? "zh") };
  },
};

const metricCap: Cap<z.infer<typeof metricArgs>> = {
  name: "ontology.metric",
  scope: () => "",
  schema: metricArgs,
  async handler(c, a) {
    const rt = usable(await appOntology(c));
    const user = asUser(c.ctx);
    const { segment, mine, filters, ...rest } = a;
    const f: Record<string, unknown> = { ...(filters ?? {}), ...(segment ? { segment } : {}), ...(mine ? await mineFilter(user, rt, a.metric, a.groupBy) : {}) };
    const r = await ontologyReadApi(c.ctx, rt).metric({ ...rest, ...(Object.keys(f).length ? { filters: f } : {}) } as never, { signal: c.signal, locale: c.locale ?? "zh" });
    const { answerNotes: _a, notes: _n, ...out } = r as typeof r & { notes?: unknown };
    return { ...out, v: r.ontology.v };
  },
};

const resolveCap: Cap<z.infer<typeof resolveArgs>> = {
  name: "ontology.resolve",
  scope: () => "",
  schema: resolveArgs,
  async handler(c, a) {
    const rt = usable(await appOntology(c));
    return (await ontologyReadApi(c.ctx, rt).resolve(a, { signal: c.signal })).candidates;
  },
};

/** 运行者对动作作用的类型所在本体（与动作所在本体）有编辑权限（与 Agent 的动作工具同一规则） */
async function canEdit(ctx: Context, rt: OntologyRuntime, a: RuntimeAction): Promise<boolean> {
  try {
    const t = actionType(rt, a);
    await getOntology(ctx, t.ontologyId, { need: "edit" });
    if (a.ontologyId !== t.ontologyId) await getOntology(ctx, a.ontologyId, { need: "edit" });
    return true;
  } catch {
    return false;
  }
}

/** 结果不明时去哪里核对 */
const CONSOLE: Record<string, string> = { meta: "Meta 广告管理工具", google_ads: "Google Ads 后台" };

const actionCap: Cap<z.infer<typeof actionArgs>> = {
  name: "ontology.action",
  write: true,
  scope: (a) => `ontology.action:${a.name}`,
  schema: actionArgs,
  async handler(c, a) {
    requireRun(c.ctx);
    const o = await appOntology(c);
    const user = asUser(c.ctx);
    const action = o.rt.actions.get(a.name);
    if (!action) fail(404, "动作「{name}」不在本体的已发布版本里", { name: a.name }, { code: "action_not_found" });
    if (!(await canEdit(user, o.rt, action!))) fail(403, "你没有编辑本体的权限，不能执行动作「{name}」", { name: action!.title });
    const args: ActionArgs = { ...(a.object ? { object: a.object } : {}), ...(a.toIds ? { toIds: a.toIds } : {}), ...(a.params ? { params: a.params } : {}) };
    const plan = await planAction(user, o.rt, action!, args, { signal: c.signal });
    if (plan.errors.length)
      fail(400, "动作「{title}」这次不能执行：{reasons}", { title: action!.title, reasons: plan.errors.map((e) => tr(c, e.message, e.params as never)).join((c.locale ?? "zh") === "en" ? "; " : "；") }, { code: "action_check" });
    const route = await reviewRoute(user, action!, plan);
    if (!c.confirmed) {
      // 与 Agent 同一张动作确认卡：前后对比 / 集成预览 + 本体动作的说明；只有 params 下的简单属性能改
      const schema = { type: "object", properties: { name: { type: "string" }, object: { type: "string" }, toIds: { type: "array", items: { type: "string" } }, params: action!.parameters ?? { type: "object" } } };
      const view = action!.kind === "integration" && plan.integrationRef ? await integrationActionPreview(user, action!, plan, actionType(o.rt, action!), schema) : actionPreview(action!, plan, schema);
      const oa = view.data.ontologyAction as Record<string, any>;
      if (route && "self" in route) view.data = { ...view.data, ontologyAction: { ...oa, selfReview: route.self } };
      if (route && "reviewers" in route)
        view.data = { ...view.data, ontologyAction: { ...oa, warnings: [...(oa.warnings ?? []), { message: msg("确认后会先交给「{names}」评审，通过后才执行"), params: { names: route.reviewers.map((r) => r.name).join("、") } }] } };
      const { confirmationRequired } = await import("./capabilities");
      // 标题带上对象名（P1 营销人员通读：只写「改名」看不出改的是哪个营销活动）
      const label = plan.object ? tr(c, msg("{app} · 本体动作 · {action}「{object}」"), { app: c.app.name, action: action!.title, object: plan.object.title }) : tr(c, msg("{app} · 本体动作 · {action}"), { app: c.app.name, action: action!.title });
      confirmationRequired({ label, args: { name: a.name, ...args }, preview: view });
    }
    const via = `app:${c.app.ref}`;
    // 先请别人评审（P1 N4）：使用者确认后提交评审，通过后服务端以使用者的身份重新检查再执行
    if (route && "reviewers" in route) {
      const { review } = await submitActionReview(user, o.rt, action!, plan, args, { sessionId: "", via, reviewers: route.reviewers, ...(c.locale ? { locale: c.locale } : {}) });
      const names = route.reviewers.map((r) => r.name);
      return { ok: true, submitted: true, reviewId: review.id, reviewers: names, message: tr(c, msg("还没有执行：已提交「{names}」评审，通过后会自动执行"), { names: names.join("、") }) };
    }
    const out = await executeAction(user, o.rt, action!, plan, args, { actionId: `app_${randomUUID().replaceAll("-", "")}`, via, signal: c.signal });
    // 标题取执行之后的（改名动作改的就是标题）；执行结果里没有对象时（集成动作写平台）才用计划时的
    const titleProp = actionType(o.rt, action!).def.titleProperty;
    const after = out.object && typeof out.object._oid === "string" && titleProp && out.object[titleProp] != null ? { _oid: out.object._oid, title: String(out.object[titleProp]) } : null;
    const objectRef = after ?? (plan.object ? { _oid: plan.object._oid, title: plan.object.title } : null);
    if (out.unknown) {
      const p = out.integration?.platform ?? "";
      return { ok: false, unknown: true, object: objectRef, message: tr(c, msg("结果不明：没有收到 {platform} 的确认，不知道改没改成。请到 {console} 核对，不要重复操作"), { platform: platformName(p), console: CONSOLE[p] ?? platformName(p) }) };
    }
    return {
      ok: true,
      object: objectRef,
      changes: out.changes.map((x) => ({ property: x.property, title: x.title })),
      ...(out.warnings.length ? { warnings: out.warnings.map((w) => tr(c, w.message, w.params as never)) } : {}),
    };
  },
};

export const ontologyCapabilities: Cap<any>[] = [describeCap, queryCap, metricCap, resolveCap, actionCap];

// ---------------------------------------------------------------- 做应用时（Kumi 应用搭建 / 能做应用的 Agent）的 describe_ontology

const builderDescribeParams = Type.Object({
  type: Type.Optional(Type.String({ description: "对象类型名（看属性、关系、负责人、说明）" })),
  metric: Type.Optional(Type.String({ description: "指标名（看口径、可按的维度、能不能算）" })),
  link: Type.Optional(Type.String({ description: "关系名" })),
  action: Type.Optional(Type.String({ description: "动作名（看参数）" })),
  q: Type.Optional(Type.String({ maxLength: 80, description: "不带 type / metric / link / action 时按关键词筛概览（名字、标题、同义词、说明）" })),
  page: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "概览只列名字时翻第几页" })),
});

/**
 * 应用构建（P1 N8，设计 §5.4）：能做应用、没绑定本体的 Agent，工作空间有已发布本体时多一个只读的 describe_ontology——
 * 就是 Agent 用的那个（同一个 describe），绑定工作空间里使用者看得到的全部已发布本体（按使用者本人的权限裁剪）。
 * 一次运行内版本固定；没有可用的本体时 null（不产生工具）。Agent 已经绑定了本体（已有 describe_ontology）时也是 null。
 */
export async function compileAppBuilderOntologyTool(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext> | null> {
  if (tc.ontology) return null;
  const user = asUser(tc.ctx);
  const ids = (await listAssets(user, { kinds: ["ontology"] })).map((a) => a.id);
  if (!ids.length) return null;
  const rt = await loadRuntime(user, { ids });
  if (!rt.types.size) return null;
  const name = "describe_ontology";
  tc.labels.set(name, ONTOLOGY_TOOL_LABELS.describe_ontology);
  tc.approvalPolicy.set(name, () => false);
  kit.markIdempotent(tc, name, true);
  kit.markReadOnly(tc, name, "local");
  const slugs = [...(rt.core ? ["core"] : []), ...rt.scenarios.map((x) => x.slug)];
  return {
    name,
    label: ONTOLOGY_TOOL_LABELS.describe_ontology,
    description:
      "读工作空间里已发布的本体（做应用用）：不带参数是概览（本体标识，类型、关系、指标、分群、动作的名字与一句话；本体大时只列名字与每类数量，q 按关键词筛、page 翻页）；带 type / metric / link / action 之一看那一项的细节。" +
      "构建时在这里把要用的名字定好写进代码；应用运行时不要每次打开都调 kumi.ontology.describe()，直接取数，取数报 ontology_unavailable 时再用 describe() 拿原因做空状态。" +
      "应用里用 kumi.ontology 取数（见 app-creator 的 references/ontology.md）：kumi-app.json 的 ontology.use 写本体标识（公共本体是 core），" +
      "数字一律用 kumi.ontology.metric 算、不要在前端自己加减乘除，显示数字的地方必须显示 kumi.ontology.sourceLabel(result)。",
    parameters: builderDescribeParams,
    executionMode: "sequential",
    async execute(_id: string, params: { type?: string; metric?: string; link?: string; action?: string; q?: string; page?: number }, _u: unknown, toolContext: ToolContext, _inv: unknown, context: never) {
      await kit.check(toolContext, context);
      const out = (await ontologyReadApi(toolContext.ctx, rt).describe(params)) as Record<string, unknown>;
      const overview = !params.type && !params.metric && !params.link && !params.action;
      return kit.textResult(overview ? { ...out, appNote: `kumi-app.json 的 ontology.use 写本体标识：${slugs.join("、")}（公共本体是 core）；动作写进 ontology.actions，用到的分群写进 ontology.segments` } : out);
    },
  } as unknown as KumiTool<ToolContext>;
}
