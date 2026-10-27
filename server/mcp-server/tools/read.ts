// 只读工具（kumi:read，设计 §5.2）：复用 Kumi 内部的同一组引擎函数（ontologyReadApi、resolveResult、metricResult、basis、findContext、
// listAutomations），对外重新写名字、描述、参数与返回格式；Kumi 内部助手的工具一个字不改。
// 内部结果里写给 Kumi 模型的说明（answerNotes）引用的是内部工具名与卡片写法：对外换成对外的工具名，去掉卡片相关的句子。
import { ApiError, fail, ownRun, type Context } from "../../store.ts";
import { repo } from "../../db/data-source.ts";
import { Actions } from "../../db/entities.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { ontologyReadApi, resolveResult, metricResult, type MetricArgs } from "../../ontology/tools.ts";
import { findMetric } from "../../ontology/metrics.ts";
import { declaredBasis, familyOf, resolveBasis, type BasisFamily, type MemoryLike } from "../../ontology/basis.ts";
import { metricTrustOf, newMetricTrace } from "../../ontology/trust.ts";
import { metricExplainOf, assumptionsOf, type Assumption, type MetricExplain, type TrustFormula } from "../../../shared/ontology/trust.ts";
import { searchCatalog, entryView } from "../../ontology/kumi-scope.ts";
import { ontologySummary, SUMMARY_TOKEN_BUDGET } from "../../ontology/summary.ts";
import { describeOverview } from "../../ontology/tools.ts";
import { withLiveProgress } from "../../ontology/live-progress.ts";
import type { LiveProgressItem } from "../../../shared/live-progress.ts";
import { confirmUrl, fence, kumiLink, result, table } from "../format.ts";
import { changeOf } from "../confirm.ts";
import { loadCatalog, pickScope } from "../ontology.ts";
import { skillMarkdown, SKILL_NAMES } from "../skills.ts";
import { helpLlmsUrl } from "../../engine/read-help.ts";
import type { McpTool, ToolCall } from "../types.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const T = (lang: Locale, s: string, p?: Record<string, string | number>) => translate(lang, s, p);

/** 内部工具名 → 对外工具名（answerNotes 里的说明照样能用） */
const RENAME: [RegExp, string][] = [
  [/\bcompute_metric\b/g, "kumi_compute_metric"],
  [/\bquery_objects\b/g, "kumi_query_objects"],
  [/\bresolve_entity\b/g, "kumi_resolve_entity"],
  [/\bdescribe_ontology\b/g, "kumi_describe_ontology"],
  [/\bfind_context\b/g, "kumi_find_context"],
  [/\brecord_context\b/g, "kumi_record_context"],
  [/\bcreate_rule\b/g, "kumi_create_rule"],
  [/\bask_user\b/g, "问用户"],
];
/** 内部说明 → 对外说明：换工具名；关于卡片（show_card、$ref）的句子去掉 */
export function externalNotes(notes: unknown): string[] {
  if (!Array.isArray(notes)) return [];
  const out: string[] = [];
  for (const n of notes) {
    if (typeof n !== "string" || !n.trim()) continue;
    const parts = n.split(/(?<=[；;。])/).filter((p) => !/show_card|\$ref|卡片|\[step:|report_ontology_gap|start_build/.test(p));
    let s = parts.join("").trim();
    for (const [re, to] of RENAME) s = s.replace(re, to);
    // 外部客户端里没有 Kumi 的卡片：「写进卡片副标题」这类半句去掉（整句在上面按卡片字样去掉了）
    // i18n-ignore：匹配的是 Kumi 自己写的固定说明原文，不是用户输入（结构：没命中只是多留半句「写进卡片副标题」，不影响数字）
    s = s.replace(/,? and (in )?(the )?card subtitle/gi, "").replace(/(和|与)卡片副标题/g, "").trim();
    if (s) out.push(s);
  }
  return out;
}

/** 写进文字的数：整数原样；绝对值 ≥ 1 取两位小数；更小的留三位有效数字（结构化结果里仍是服务端原值） */
export function textNum(v: unknown): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return v === null || v === undefined ? "—" : String(v);
  if (Number.isInteger(v)) return String(v);
  return Math.abs(v) >= 1 ? v.toFixed(2) : String(Number(v.toPrecision(3)));
}

/** 本体读工具共用的参数 */
const ontologyParam = { type: "string", description: "Which ontology to use: its id/slug from kumi_describe_ontology (\"core\" is the shared ontology). Omit when there is only one." };
const periodSchema = {
  description:
    'Time range. A preset ("today", "yesterday", "last_7_days", "last_14_days", "last_30_days", "this_week", "last_week", "this_month", "last_month", "last_N_days") or { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" }. Kumi resolves relative dates in the workspace timezone.',
  anyOf: [{ type: "string" }, { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] }],
};
const looseOut = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, ...(required.length ? { required } : {}), additionalProperties: true });

// ---------------------------------------------------------------- kumi_guide

const guide: McpTool = {
  name: "kumi_guide",
  title: "Kumi usage guide",
  description:
    "Read how to use Kumi before answering marketing/business-data questions with it. Topics: basics (always read first), metrics, context, automations, actions, delegate. Same text as the skill files (skill://kumi-*/SKILL.md).",
  inputSchema: { type: "object", properties: { topic: { type: "string", enum: ["basics", ...SKILL_NAMES.map((n) => n.replace(/^kumi-/, "")).filter((n) => n !== "basics")], description: "Defaults to basics" } }, additionalProperties: false },
  outputSchema: looseOut({ topic: { type: "string" }, markdown: { type: "string" } }, ["topic", "markdown"]),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  async run(c) {
    const topic = String(c.args.topic ?? "basics");
    const md = skillMarkdown(`kumi-${topic}`);
    if (!md) fail(400, "没有这个主题：可以看 {list}", { list: SKILL_NAMES.map((n) => n.replace(/^kumi-/, "")).join(" / ") });
    // 配置了帮助中心（KUMI_HELP_URL）时末尾加一行 llms.txt 地址（help/PLAN-v2.md §5.7）：问 Kumi 自己怎么用时去那里查
    const llms = helpLlmsUrl();
    const text = llms ? `${md!}\n\nHow-to questions about Kumi itself (features, settings, errors): ${llms}` : md!;
    return result(c.lang, [text], { topic, markdown: text });
  },
};

// ---------------------------------------------------------------- kumi_describe_ontology

const describeOntology: McpTool = {
  name: "kumi_describe_ontology",
  title: "Describe Kumi's business ontology",
  description:
    "See which business objects (campaigns, products, stores…), metrics and relations Kumi knows, using business names. Call it first. " +
    "No arguments = the catalog of ontologies; with ontology = that ontology's summary (paged for large ones; filter with query); with type or metric = the details of one item (properties, the metric's definition and which dimensions it can be grouped by).",
  inputSchema: {
    type: "object",
    properties: {
      ontology: ontologyParam,
      query: { type: "string", maxLength: 80, description: "Keyword to find an ontology (without ontology) or items inside it (with ontology). Use English, the ontology id, or the wording shown in the catalog; results are matched against that wording" },
      type: { type: "string", maxLength: 120, description: "Object type name/title to describe" },
      metric: { type: "string", maxLength: 120, description: "Metric name/title to describe" },
      page: { type: "integer", minimum: 1, maximum: 50 },
    },
    additionalProperties: false,
  },
  outputSchema: looseOut({}),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  async run(c) {
    const a = c.args as { ontology?: string; query?: string; type?: string; metric?: string; page?: number };
    const cat = await loadCatalog(c.ctx);
    if (!cat.rt) return result(c.lang, [T(c.lang, msg("这个工作空间还没有你能查看的已发布本体：先在 Kumi 里搭建并发布本体（或请有权限的人分享给你）"))], { ontologies: [] });
    const view = (list: typeof cat.entries) => list.map(entryView).map((e) => ({ id: e.ontology, title: e.title, layer: e.layer, version: e.v, types: e.types, ...(e.summary ? { summary: e.summary } : {}), ...(e.triggers ? { triggers: e.triggers } : {}) }));
    const catalogText = (list: ReturnType<typeof view>) => list.map((e) => `- ${e.title} (\`${e.id}\`, ${e.layer === "core" ? T(c.lang, msg("公共本体")) : T(c.lang, msg("场景"))} v${e.version})${e.summary ? `: ${e.summary}` : ""}`).join("\n");
    if (!a.ontology && !a.type && !a.metric) {
      const list = a.query?.trim() ? view(searchCatalog(cat.entries, a.query)) : view(cat.entries);
      const head = a.query?.trim()
        ? list.length
          ? T(c.lang, msg("和「{q}」相关的本体有 {n} 套："), { q: a.query, n: list.length })
          : T(c.lang, msg("没有找到和「{q}」相关的本体。"), { q: a.query })
        : T(c.lang, msg("你能用的本体有 {n} 套："), { n: list.length });
      const next = T(c.lang, msg("接着用 kumi_describe_ontology 带 ontology 看那一套的摘要，或带 type / metric 看某一项。"));
      return result(c.lang, [head, list.length ? fence(c.lang, "Kumi · ontology", catalogText(list)) : null, next], { ontologies: list, data: { ontologies: list } }, { untrusted: ["/data"] });
    }
    const { rt, entry } = await pickScope(c.ctx, cat, a.ontology, a.metric ?? a.type);
    const api = ontologyReadApi(asUser(c.ctx), rt);
    if (a.type || a.metric) {
      const out = (await api.describe(a.metric ? { metric: a.metric } : { type: a.type })) as Record<string, unknown>;
      const md = "```json\n" + JSON.stringify(out, null, 1).slice(0, 40_000) + "\n```";
      return result(c.lang, [a.metric ? T(c.lang, msg("指标「{name}」的定义（口径、可按的维度）："), { name: a.metric }) : T(c.lang, msg("对象类型「{name}」的定义："), { name: a.type! }), fence(c.lang, "Kumi · ontology", md)], { data: out }, { untrusted: ["/data"] });
    }
    const overview = (await describeOverview(asUser(c.ctx), rt, { q: a.query, page: a.page })) as Record<string, unknown>;
    // 小本体：直接给摘要（业务名优先，与 Kumi 内部的摘要同一份）；大本体：分页的名字清单
    const summary = overview.detail === "summary" && !a.query ? ontologySummary(rt, c.lang, { budget: SUMMARY_TOKEN_BUDGET }) : "";
    const { note: _n, ...rest } = overview;
    const lists = ["types", "metrics", "segments", "links", "actions"]
      .map((k) => {
        const xs = (rest[k] as { name: string; title: string; summary?: string; count?: number }[] | undefined) ?? [];
        if (!xs.length) return null;
        const label = { types: msg("对象类型"), metrics: msg("指标"), segments: msg("分群"), links: msg("关系"), actions: msg("动作") }[k]!;
        return `**${T(c.lang, label)}**\n` + xs.map((x) => `- ${x.title} \`${x.name}\`${x.summary ? `: ${x.summary}` : ""}${typeof x.count === "number" ? ` (${x.count})` : ""}`).join("\n");
      })
      .filter(Boolean)
      .join("\n\n");
    const pages = Number(rest.pages ?? 1);
    const head = entry ? T(c.lang, msg("本体「{name}」："), { name: entry.title }) : T(c.lang, msg("本体概览："));
    const tail = pages > 1 ? T(c.lang, msg("本体较大，这里只列名字（第 {page} / {pages} 页）：带 query 按关键词筛，带 page 翻页，带 type / metric 看细节。"), { page: Number(rest.page ?? 1), pages }) : T(c.lang, msg("细节用 kumi_describe_ontology 带 type 或 metric 看（属性、口径、可按的维度）。"));
    return result(c.lang, [head, fence(c.lang, "Kumi · ontology", summary || lists), tail], { ...(entry ? { ontology: entry.slug } : {}), data: rest }, { untrusted: ["/data"] });
  },
};

// ---------------------------------------------------------------- kumi_resolve_entity

const resolveEntity: McpTool = {
  name: "kumi_resolve_entity",
  title: "Find a business object",
  description:
    "Turn what the user said (\"the spring launch campaign\", \"our featured product\") into specific Kumi objects. Use the returned oid in filters of kumi_compute_metric / kumi_query_objects. " +
    "If several candidates fit, ask the user which one; never guess.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", minLength: 1, maxLength: 200 }, type: { type: "string", maxLength: 120, description: "Only this object type (name or title)" }, ontology: ontologyParam },
    required: ["text"],
    additionalProperties: false,
  },
  outputSchema: looseOut({ coverage: { type: "string" } }),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const a = c.args as { text: string; type?: string; ontology?: string };
    const cat = await loadCatalog(c.ctx);
    const { rt } = await pickScope(c.ctx, cat, a.ontology, a.type);
    const r = await resolveResult(asUser(c.ctx), rt, { text: a.text, type: a.type, limit: 8 }, { signal: c.signal });
    const candidates = r.res.candidates.map((x) => ({ oid: x._oid, title: x.title, type: x.typeTitle, typeName: x.type, why: x.matchedBy, ...(x.detail ? { detail: x.detail } : {}) }));
    const head =
      r.res.coverage === "full"
        ? T(c.lang, msg("「{text}」就是「{title}」（{type}）：用它的 oid 继续算。"), { text: a.text, title: candidates[0]?.title ?? "", type: candidates[0]?.type ?? "" })
        : r.res.coverage === "partial"
          ? T(c.lang, msg("「{text}」对上了 {n} 个候选，分不出是哪个：请让用户从下面选一个，不要猜。"), { text: a.text, n: candidates.length })
          : T(c.lang, msg("没有找到「{text}」：照实告诉用户没找到，不要换成别的叫法再查、再给数。"), { text: a.text });
    const rows = candidates.map((x) => ({ oid: x.oid, title: x.title, type: x.type, detail: x.detail ? Object.values(x.detail).join(" · ") : "" }));
    const notes = externalNotes([r.out.note, ...(((r.out as { warnings?: string[] }).warnings) ?? [])]);
    return result(c.lang, [head, rows.length ? fence(c.lang, "Kumi · objects", table(rows).text) : null, notes.length ? notes.map((n) => `- ${n}`).join("\n") : null], { coverage: r.res.coverage, ...(r.scenario ? { scenario: r.scenario } : {}), data: { candidates } }, { untrusted: ["/data"] });
  },
};

// ---------------------------------------------------------------- kumi_query_objects

const queryObjects: McpTool = {
  name: "kumi_query_objects",
  title: "List business objects",
  description:
    "List objects of one type (campaigns, products, orders…) with filters, sorting and paging; live types are fetched from the connected platform on demand. For numbers (totals, ratios, rankings) use kumi_compute_metric instead—do not add up rows yourself.",
  inputSchema: {
    type: "object",
    properties: {
      type: { type: "string", maxLength: 120, description: "Object type name or title" },
      filters: { type: "object", additionalProperties: true, description: 'Property conditions, e.g. { "status": "active" } or { "spend": { "gt": 100 } }; { "owner": "me" } = objects you own' },
      fields: { type: "array", items: { type: "string" }, maxItems: 40, description: "Only these properties" },
      order: { type: "string", maxLength: 80, description: "Sort by a property; prefix with - for descending (\"-spend\")" },
      limit: { type: "integer", minimum: 1, maximum: 200 },
      cursor: { type: "string", maxLength: 2000, description: "nextCursor from the previous page" },
      period: periodSchema,
      ontology: ontologyParam,
    },
    required: ["type"],
    additionalProperties: false,
  },
  outputSchema: looseOut({}),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const a = c.args as { type: string; filters?: Record<string, unknown>; fields?: string[]; order?: string; limit?: number; cursor?: string; period?: unknown; ontology?: string };
    const cat = await loadCatalog(c.ctx);
    const { rt } = await pickScope(c.ctx, cat, a.ontology, a.type);
    const api = ontologyReadApi(asUser(c.ctx), rt);
    const out = (await withLiveProgress(progressSink(c), () =>
      api.query({ type: a.type, ...(a.filters ? { where: a.filters } : {}), ...(a.fields?.length ? { select: a.fields } : {}), ...(a.order ? { sort: a.order } : {}), ...(a.limit ? { limit: a.limit } : {}), ...(a.cursor ? { cursor: a.cursor } : {}), ...(a.period ? { period: a.period as never } : {}) }, { signal: c.signal }),
    )) as Record<string, any>;
    const rows = (out.rows ?? []) as Record<string, unknown>[];
    const source = `${out.typeTitle} · ${out.mode === "live" ? T(c.lang, msg("实时取数")) + (out.sources?.length ? ` (${(out.sources as string[]).join(", ")})` : "") : T(c.lang, msg("团队维护"))}`;
    const head = T(c.lang, msg("{type}：{n} 行"), { type: String(out.typeTitle ?? a.type), n: rows.length }) + (typeof out.total === "number" ? T(c.lang, msg("（共 {total} 个）"), { total: out.total }) : "");
    const tb = table(rows);
    const more = rows.length > tb.shown ? T(c.lang, msg("表格只列了前 {shown} 行（共 {n} 行，完整数据在结构化结果里）。"), { shown: tb.shown, n: rows.length }) : null;
    const notes = externalNotes([...(out.answerNotes ?? []), ...((out.notes as { text?: string }[] | undefined)?.map((n) => (typeof n === "string" ? n : n?.text ?? "")) ?? [])]);
    const { rows: _r, answerNotes: _a, notes: _n, next: _x, ...meta } = out;
    const footer = [T(c.lang, msg("来源：{source}"), { source }), out.fetchedAt ? T(c.lang, msg("取数时间：{time}"), { time: new Date(Number(out.fetchedAt)).toISOString() }) : null, out.nextCursor ? T(c.lang, msg("还有更多：带 cursor 继续读")) : null].filter(Boolean).join(" · ");
    return result(c.lang, [head, rows.length ? fence(c.lang, source, tb.text) : T(c.lang, msg("没有符合条件的对象。")), more, notes.length ? notes.map((n) => `- ${n}`).join("\n") : null, footer], { ...meta, source, data: { rows } }, { untrusted: ["/data"] });
  },
};

// ---------------------------------------------------------------- kumi_compute_metric

/** 进度：实时取数的分步进度拼成人话（与界面同一套文案） */
export function progressText(lang: Locale, items: LiveProgressItem[]): string {
  return items
    .map((it) => {
      if (it.kind === "fetch") return it.total > 1 ? T(lang, msg("正在从 {platform} 取数 · 已取 {done}/{total} 段"), { platform: it.platform, done: it.done, total: it.total }) : T(lang, msg("正在从 {platform} 取数…"), { platform: it.platform });
      if (it.kind === "wait") return T(lang, msg("{platform} 限流，等 {seconds} 秒后继续"), { platform: it.platform, seconds: it.seconds });
      if (it.kind === "split") return T(lang, msg("数据量大，拆小了再取（第 {n} 次）"), { n: it.attempt });
      if (it.kind === "sync")
        return it.seconds
          ? T(lang, msg("正在同步 {platform}：已回填 {done}/{total} 天，预计还要约 {minutes} 分钟"), { platform: it.platform, done: it.done, total: it.total, minutes: Math.max(1, Math.round(it.seconds / 60)) })
          : T(lang, msg("正在同步 {platform}：已回填 {done}/{total} 天"), { platform: it.platform, done: it.done, total: it.total });
      return it.count === 1 ? T(lang, msg("从 {platform} 读 1 件商品的库存"), { platform: it.platform }) : T(lang, msg("从 {platform} 读 {count} 件商品的库存"), { platform: it.platform, count: it.count });
    })
    .join(" · ");
}
const progressSink = (c: ToolCall) => (items: LiveProgressItem[]) => c.progress(progressText(c.lang, items));

/** 个人记忆里的偏好（带写入时的结构；开关关着就是空的） */
async function memoryEntries(ctx: Context): Promise<MemoryLike[]> {
  if (!ctx.userId) return [];
  const { activeMemoryEntries } = await import("../../memory/store.ts");
  return activeMemoryEntries({ workspaceId: ctx.workspaceId, userId: ctx.userId });
}

/**
 * 口径闸（与内部 basisGate 同判，与语言无关）：这个指标有多个口径时，basis 参数（needs_choice 选项的 metric 或 value、口径全名，或 platform / ours）
 * 确定性地对上族里的口径；没写时看个人记忆里的偏好；都没有就不算，返回 needs_choice。basis 对不上（「plataforma」这类按意思写的）返回 invalid，
 * 列出能写的值——不当成「没指明」再问一次（审计 #80）。返回 null = 不是多口径指标。
 */
export async function basisChoice(
  ctx: Context,
  rt: import("../../ontology/runtime.ts").OntologyRuntime,
  metricName: string,
  basis: unknown,
): Promise<{ family: BasisFamily; resolved: ReturnType<typeof resolveBasis>; invalid?: string } | null> {
  const f = familyOf(rt, metricName);
  if (!f) return null;
  const given = basis !== undefined && basis !== null && basis !== "" && !(Array.isArray(basis) && !basis.length);
  const d = given ? declaredBasis(f, basis) : null;
  if (d && "code" in d) return { family: f, resolved: null, invalid: d.hint };
  const r = resolveBasis(rt, f, { ...(d ? { declared: d.metrics } : {}), questions: [], memories: await memoryEntries(ctx) });
  return { family: f, resolved: r };
}

/** 怎么算的（人话） */
export function explainText(lang: Locale, title: string, ex: MetricExplain | null, source: string, fetchedAt?: number): { formula?: string; scope: string; data: string; complete: boolean } {
  const f: TrustFormula | undefined = ex?.formula;
  const formula = !f
    ? undefined
    : f.kind === "ratio"
      ? `${title} = ${f.numerator} ÷ ${f.denominator}${f.multiplier ? ` × ${f.multiplier}` : ""}`
      : f.kind === "derived"
        ? `${title} = ${f.parts.join(" · ")}`
        : `${title} = ${f.agg}(${f.measure}${f.property ? ` · ${f.property}` : ""}) · ${f.on}${f.condition ? ` (${f.condition})` : ""}`;
  const parts: string[] = [];
  if (ex?.period) parts.push(T(lang, msg("{from} 至 {to}"), { from: ex.period.from, to: ex.period.to }) + (ex.timezone ? ` (${ex.timezone})` : ""));
  else if (ex?.current) parts.push(T(lang, msg("现在的数（不按日期）")));
  if (ex?.groupBy?.length) parts.push(T(lang, msg("按 {dims} 分组"), { dims: ex.groupBy.join(" · ") }));
  for (const x of ex?.filters ?? []) parts.push(`${x.title}: ${x.values.join(", ")}`);
  const data = [source, fetchedAt ? T(lang, msg("取数时间：{time}"), { time: new Date(fetchedAt).toISOString() }) : null, ex && !ex.complete ? T(lang, msg("只取到一部分，数字偏小")) : null].filter(Boolean).join(" · ");
  return { ...(formula ? { formula } : {}), scope: parts.join(" · "), data, complete: ex?.complete ?? true };
}

/** 替用户做的选择（人话 + 可换的选项） */
export function assumptionText(lang: Locale, a: Assumption): { kind: string; text: string; alternatives: string[] } {
  if (a.kind === "period")
    return {
      kind: "period",
      text: T(lang, msg("「{arg}」按 {from} 至 {to} 算"), { arg: a.quote ?? a.arg, from: a.from, to: a.to }) + (a.timezone ? ` (${a.timezone})` : ""),
      alternatives: a.options,
    };
  if (a.kind === "basis")
    return {
      kind: "basis",
      text: T(lang, msg("「{term}」用了「{chosen}」"), { term: a.term, chosen: a.chosen }) + (a.why === "memory" ? T(lang, msg("（你的偏好）")) : a.why === "doc" ? T(lang, msg("（按资产里写的标准）")) : a.why === "team" ? T(lang, msg("（团队定的口径）")) : T(lang, msg("（默认口径）"))),
      alternatives: a.options,
    };
  if (a.kind === "sample")
    return {
      kind: "sample",
      text: T(lang, msg("只比较了{numerator}不为 0、{denominator}不低于 {threshold} 的 {kept} 个{dimension}，没比 {zero} 个没有{numerator}的"), { numerator: a.numerator, denominator: a.denominator, threshold: a.threshold, kept: a.kept, dimension: a.dimension, zero: a.zeroNumerator }),
      alternatives: [T(lang, msg("包括没有{numerator}的"), { numerator: a.numerator })],
    };
  if (a.kind === "premise") return { kind: "premise", text: T(lang, msg("前提：{text}"), { text: "text" in a ? a.text : T(lang, a.message, a.params) }), alternatives: [] };
  return {
    kind: "featured",
    text: T(lang, msg("按主推记录认成了「{title}」"), { title: a.picked.map((p) => p.title).join(", ") }) + (a.record ? ` (${a.record.title})` : ""),
    alternatives: a.options.map((o) => o.title),
  };
}

const computeMetric: McpTool = {
  name: "kumi_compute_metric",
  title: "Compute a metric (Kumi definition)",
  description:
    "Compute a business metric (ROAS, spend, conversions, revenue, stock…) server-side using Kumi's agreed definition. Quote the returned numbers as they are; never recompute, add or divide them yourself. " +
    "period is required (presets like last_7_days / last_week or {from,to}). Rankings: groupBy + order (asc = worst first) + limit. Lists above/below a threshold: having. " +
    "If the metric has several definitions and none was specified, it returns status needs_choice with a question and options: ask the user exactly that, then call again with basis set to the chosen option. " +
    "The result includes explain (how it was computed) and assumptions (choices Kumi made, with alternatives)—mention them in your answer.",
  inputSchema: {
    type: "object",
    properties: {
      metric: { type: "string", maxLength: 120, description: "Metric name, title or synonym" },
      period: periodSchema,
      groupBy: { type: "array", items: { type: "string" }, maxItems: 3, description: "Dimensions to group by (see the metric's dimensions in kumi_describe_ontology), e.g. platform, campaign, date" },
      grain: { type: "string", enum: ["day", "week", "month"], description: "Grain when grouping by date" },
      filters: { type: "object", additionalProperties: true, description: 'Dimension filters, e.g. { "platform": "meta" } or { "campaign": "<oid from kumi_resolve_entity>" }; { "featured": true } = only the featured item the team recorded' },
      compare: { type: "string", enum: ["previous_period", "counterpart"] },
      having: { type: "object", properties: { op: { type: "string", enum: [">", ">=", "<", "<="] }, value: { type: "number" } }, required: ["op", "value"], additionalProperties: false },
      order: { type: "string", enum: ["asc", "desc"] },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      basis: {
        anyOf: [{ type: "string", maxLength: 120 }, { type: "array", items: { type: "string", maxLength: 120 }, minItems: 1, maxItems: 4 }],
        description: "Which definition to use when the metric has several: an option's metric (or value) returned by needs_choice, or \"platform\" / \"ours\"; an array for several definitions side by side (the first is computed, call again for the others). Other text is rejected with the valid values.",
      },
      ontology: ontologyParam,
    },
    required: ["metric", "period"],
    additionalProperties: false,
  },
  outputSchema: looseOut({ status: { type: "string" } }, ["status"]),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const a = c.args as MetricArgs & { basis?: unknown; ontology?: string };
    const cat = await loadCatalog(c.ctx);
    const { rt } = await pickScope(c.ctx, cat, a.ontology, a.metric);
    let metricName: string;
    try {
      metricName = findMetric(rt, a.metric).name;
    } catch (e) {
      throw e;
    }
    // 口径闸：多口径、没指明 → needs_choice（问题与选项是业务名）
    let params: MetricArgs = { metric: a.metric, period: a.period, ...(a.groupBy ? { groupBy: a.groupBy } : {}), ...(a.grain ? { grain: a.grain } : {}), ...(a.filters ? { filters: a.filters } : {}), ...(a.compare ? { compare: a.compare } : {}), ...(a.having ? { having: a.having } : {}), ...(a.order ? { order: a.order } : {}), ...(a.limit ? { limit: a.limit } : {}) };
    if (typeof params.period === "string" && params.period.trim().startsWith("{")) {
      try {
        params.period = JSON.parse(params.period) as never;
      } catch {
        /* 照原样交给期间解析报错 */
      }
    }
    const gate = await basisChoice(c.ctx, rt, metricName, a.basis);
    let basisTrust: import("../../../shared/ontology/trust.ts").TrustBasis | undefined;
    if (gate) {
      const r = gate.resolved;
      if (gate.invalid) {
        const options = gate.family.variants.map((v) => ({ value: v.label, metric: v.name, title: v.title }));
        return result(c.lang, [gate.invalid, options.map((o) => `- ${o.metric} (${o.value})`).join("\n")], { status: "invalid_basis", options, metric: { name: metricName, term: gate.family.term } });
      }
      if (!r) {
        const f = gate.family;
        const options = f.variants.map((v) => ({ value: v.label, metric: v.name, title: v.title, description: (v.description.split(/[。.!?！？\n]/)[0] ?? "").trim() }));
        const question = T(c.lang, msg("「{term}」有 {n} 个口径，用哪个？"), { term: f.term, n: f.variants.length });
        const text = [question, options.map((o) => `- ${o.value}${o.description ? `: ${o.description}` : ""}`).join("\n"), T(c.lang, msg("把这个问题原样问用户；用户选了以后，带 basis（选项的名字）再调用一次。不要自己挑一个，也不要两个都算。"))];
        return result(c.lang, text, { status: "needs_choice", question, options, metric: { name: metricName, term: f.term } });
      }
      // 两种口径都要：这次按第一个算，调用方再按其余的各调一次
      const chosen = r.kind === "declared" ? r.metrics : [r.metric];
      params = { ...params, metric: chosen[0] };
      if (r.kind === "memory" || r.kind === "skipped" || r.kind === "nobody" || r.kind === "team") {
        const v = gate.family.variants.find((x) => x.name === chosen[0]);
        if (v) basisTrust = { why: r.kind, term: gate.family.term, chosen: { name: v.name, label: v.label }, alternatives: gate.family.variants.filter((x) => x.name !== v.name).map((x) => ({ name: x.name, label: x.label })) };
      }
    }
    const trace = newMetricTrace();
    const out = await withLiveProgress(progressSink(c), () => metricResult(asUser(c.ctx), rt, params, { signal: c.signal, locale: c.lang, trace }));
    const trust = metricTrustOf(rt, out.metric.name, params.period as never, params.filters as Record<string, unknown> | undefined, trace, basisTrust);
    const explainRaw = metricExplainOf(out, trust);
    const assumptions = assumptionsOf([{ tool: "compute_metric", args: params as Record<string, unknown>, result: JSON.stringify(out), details: trust, ok: true }]).map((x) => assumptionText(c.lang, x));
    const title = String(out.metric.title ?? out.metric.name);
    const fetchedAt = (out as { fetchedAt?: number }).fetchedAt;
    const explain = explainText(c.lang, title, explainRaw, String(out.source), fetchedAt);
    const rows = (out.rows ?? []) as { group?: Record<string, unknown>; value: number | null; rank?: number; numerator?: number | null; denominator?: number | null; currency?: string }[];
    const groupTitles = (out as { groupByTitles?: Record<string, string> }).groupByTitles ?? {};
    const isRatio = (out.metric as { type?: string }).type === "ratio";
    const flat = rows.map((r) => {
      const o: Record<string, unknown> = {};
      if (typeof r.rank === "number") o["#"] = r.rank;
      for (const [k, v] of Object.entries(r.group ?? {})) o[groupTitles[k] ?? k] = v && typeof v === "object" ? ((v as { title?: string; id?: string }).title ?? (v as { id?: string }).id) : v;
      o[title] = textNum(r.value);
      if (r.numerator !== undefined) o[explainRaw?.parts?.numerator ?? "numerator"] = textNum(r.numerator);
      if (r.denominator !== undefined) o[explainRaw?.parts?.denominator ?? "denominator"] = textNum(r.denominator);
      if (r.currency) o.currency = r.currency;
      return o;
    });
    const total = out.total as { value: number | null; currency?: string } | undefined;
    const topTotal = (out as { topTotal?: { value: number | null } }).topTotal;
    // 第一行（设计复核 C1）：组数与排名说明一致（共 of 组、列了 n 组）；比率不能相加，写「整体」不写「合计」、不给前 N 个合计；文字里的数取两位
    const of = (out as { ranking?: { of?: number } }).ranking?.of;
    const count = of && of > rows.length ? T(c.lang, msg("{metric}（{scope}）：共 {of} 组，列出 {n} 组"), { metric: title, scope: explain.scope, of, n: rows.length }) : T(c.lang, msg("{metric}（{scope}）：{n} 组"), { metric: title, scope: explain.scope, n: rows.length });
    const head = rows.length && out.groupBy.length
      ? count +
        (total && total.value !== null ? (isRatio ? T(c.lang, msg("，整体 {total}"), { total: textNum(total.value) }) : T(c.lang, msg("，合计 {total}"), { total: textNum(total.value) })) : "") +
        (!isRatio && topTotal && topTotal.value !== null ? T(c.lang, msg("，前 {n} 个合计 {total}"), { n: rows.length, total: textNum(topTotal.value) }) : "")
      : T(c.lang, msg("{metric}（{scope}）：{value}"), { metric: title, scope: explain.scope, value: total?.value === null || total?.value === undefined ? "—" : `${textNum(total.value)}${total.currency ? " " + total.currency : ""}` });
    const tb = flat.length && out.groupBy.length ? table(flat) : null;
    const notes = externalNotes([...(out.answerNotes ?? []), ...((out as { warnings?: string[] }).warnings ?? []), ...((out as { currencyWarning?: string }).currencyWarning ? [(out as { currencyWarning?: string }).currencyWarning!] : [])]);
    const explainLines = [explain.formula ? T(c.lang, msg("怎么算的：{formula}"), { formula: explain.formula }) : null, T(c.lang, msg("范围：{scope}"), { scope: explain.scope || "—" }), T(c.lang, msg("数据：{data}"), { data: explain.data })].filter(Boolean).join("\n");
    const assumeLines = assumptions.length ? T(c.lang, msg("Kumi 替你做了这些选择（可以问用户要不要换）：")) + "\n" + assumptions.map((x) => `- ${x.text}${x.alternatives.length ? ` (${T(c.lang, msg("可换成"))}: ${x.alternatives.join(", ")})` : ""}`).join("\n") : null;
    const footer = T(c.lang, msg("来源：{source}"), { source: String(out.source) });
    const { rows: _r, answerNotes: _a, notes: _n, ...meta } = out as Record<string, unknown>;
    return result(
      c.lang,
      [head, tb ? fence(c.lang, String(out.source), tb.text) : null, tb && rows.length > tb.shown ? T(c.lang, msg("表格只列了前 {shown} 行（共 {n} 行，完整数据在结构化结果里）。"), { shown: tb.shown, n: rows.length }) : null, explainLines, assumeLines, notes.length ? notes.map((n) => `- ${n}`).join("\n") : null, footer],
      { status: "ok", ...meta, explain, assumptions, answerNotes: notes, data: { rows } },
      { untrusted: ["/data"] },
    );
  },
};

// ---------------------------------------------------------------- kumi_find_context

const findContextTool: McpTool = {
  name: "kumi_find_context",
  title: "Find business context",
  description:
    "Look up the context your team recorded in Kumi—featured products, brand ambassadors, seasonal themes, goals and KPIs, strategies, competitor moves, decisions—plus external events. Use it before explaining why a number changed or giving advice. " +
    "Cite entries as returned; say \"possibly related\" for external events; never invent records that are not there.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", maxLength: 200, description: "What to look for (campaign, product, keyword, or the user's question)" },
      type: { type: "string", maxLength: 120, description: "Only this kind of context (name or title)" },
      period: periodSchema,
      region: { type: "string", maxLength: 60 },
      ontology: ontologyParam,
    },
    additionalProperties: false,
  },
  outputSchema: looseOut({}),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const a = c.args as { query?: string; type?: string; period?: unknown; region?: string; ontology?: string };
    const cat = await loadCatalog(c.ctx);
    const { rt } = await pickScope(c.ctx, cat, a.ontology, undefined).catch(async (e) => {
      // 背景信息在公共本体里：几套场景时不必指明
      if (e instanceof ApiError && e.code === "ontology_required" && cat.rt) return { rt: cat.rt, entry: null };
      throw e;
    });
    const { contextPeriod, findContext } = await import("../../ontology/context/retrieve.ts");
    const period = contextPeriod(rt, a.period as never);
    const words = (a.query ?? "").split(/[\s,，、]+/).filter(Boolean).slice(0, 10);
    const base = { ...(period ? { period } : {}), ...(a.query ? { about: a.query } : {}), ...(a.type ? { types: [a.type] } : {}), ...(a.region?.trim() ? { region: a.region.trim() } : {}) };
    let r = await findContext(asUser(c.ctx), rt, { ...base, ...(words.length ? { objects: words } : {}) }, { signal: c.signal });
    // 查询词按对象名收窄后一条都没有（例如问「featured」这种类别词，它不是对象名）：改成只按关键词排序再查一次，不让类别词把条目全筛掉
    if (!r.entries.length && words.length) r = await findContext(asUser(c.ctx), rt, { ...base, keywords: words }, { signal: c.signal });
    const records = r.entries.map((e) => ({ id: e.id, type: e.typeTitle, kind: e.kind, title: e.title, fields: e.fields, ...(e.time ? { time: e.time } : {}), ...(e.source?.url ? { source: { name: e.source.label, url: e.source.url } } : {}), ...(e.external ? { external: true } : {}), cite: e.cite }));
    const head = records.length ? T(c.lang, msg("找到 {n} 条相关的背景信息："), { n: records.length }) : T(c.lang, msg("没有相关的背景记录（不要推测或编造）。"));
    const body = records.map((x) => `- ${x.cite}${x.external ? ` [${T(c.lang, msg("外部事件，可能有关"))}]` : ""}`).join("\n");
    const goals = r.goals.map((g) => `- ${g.goal} (${g.metric}): ${g.actual ?? "—"} / ${g.target}${g.attainment !== null ? ` (${Math.round(g.attainment * 100)}%)` : ""}${g.error ? ` · ${g.error}` : ""}`).join("\n");
    return result(c.lang, [head, records.length ? fence(c.lang, "Kumi · context", body) : null, goals ? fence(c.lang, "Kumi · goals", goals) : null, r.stockNotes.length ? fence(c.lang, "Kumi · stock", r.stockNotes.map((s) => `- ${s}`).join("\n")) : null], { ...(period ? { period } : {}), data: { records, goals: r.goals, stock: r.stockNotes } }, { untrusted: ["/data"] });
  },
};

// ---------------------------------------------------------------- kumi_list_automations

const listAutomationsTool: McpTool = {
  name: "kumi_list_automations",
  title: "List automations and rules",
  description: "List the scheduled automations (\"every Monday send the weekly review\") and condition rules (\"alert me when ROAS < 1\") you can see in Kumi, with status and next run.",
  inputSchema: { type: "object", properties: { status: { type: "string", enum: ["active", "paused", "all"] } }, additionalProperties: false },
  outputSchema: looseOut({}),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  async run(c) {
    const { listAutomations } = await import("../../automations/routes.ts");
    const list = await listAutomations(asUser(c.ctx), c.lang);
    const want = String(c.args.status ?? "all");
    const items = list.items
      .filter((x) => want === "all" || (want === "active" ? x.status === "active" || x.status === "snoozed" : x.status !== "active" && x.status !== "snoozed"))
      .map((x) => ({ id: x.id, kind: x.trigger === "condition" ? "condition" : "schedule", title: x.title, description: x.description, status: x.status, next: x.nextAt ? new Date(Number(x.nextAt)).toISOString() : null, owner: x.createdByName }));
    const head = T(c.lang, msg("你能看到的自动化与自动规则有 {n} 条："), { n: items.length });
    return result(c.lang, [head, items.length ? fence(c.lang, "Kumi · automations", table(items, { columns: ["title", "kind", "status", "next", "owner", "id"] }).text) : null, T(c.lang, msg("在 Kumi 里看：{link}"), { link: kumiLink(c.base, "#/automations") })], { data: { items } }, { untrusted: ["/data"] });
  },
};

// ---------------------------------------------------------------- kumi_action_status

/** actions 行的状态 → 对外的状态 */
export function externalStatus(status: string): "awaiting_confirmation" | "approved" | "rejected" | "expired" | "executed" | "failed" {
  if (status === "awaiting_approval") return "awaiting_confirmation";
  if (status === "approved" || status === "running") return "approved";
  if (status === "rejected") return "rejected";
  if (status === "expired") return "expired";
  if (status === "completed") return "executed";
  return "failed";
}

const actionStatus: McpTool = {
  name: "kumi_action_status",
  title: "Check a confirmation",
  description: "Check whether a write request you submitted (an action, automation, rule or context record) has been confirmed by the user and what happened. Write requests only run after the user confirms them in Kumi or in a confirmation card.",
  inputSchema: { type: "object", properties: { actionId: { type: "string", maxLength: 80 } }, required: ["actionId"], additionalProperties: false },
  outputSchema: looseOut({ status: { type: "string" } }, ["status"]),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  async run(c) {
    const id = String(c.args.actionId ?? "");
    const row = await repo(Actions).findOne({ where: { id, workspaceId: c.ctx.workspaceId } });
    if (!row) fail(404, "找不到这个确认请求");
    await ownRun(c.ctx, row!.runId, "view").catch(() => fail(404, "找不到这个确认请求"));
    const status = externalStatus(row!.status);
    let outcome: unknown;
    try {
      outcome = (JSON.parse(row!.result ?? "null") as { outcome?: unknown } | null)?.outcome;
    } catch {
      outcome = undefined;
    }
    const link = confirmUrl(c.base, row!.id);
    const text: Record<typeof status, string> = {
      awaiting_confirmation: T(c.lang, msg("还在等你确认：请在确认卡或 Kumi 里处理（{link}）。没确认之前什么都没执行。"), { link }),
      approved: T(c.lang, msg("你已经允许了，正在执行。")),
      rejected: T(c.lang, msg("你拒绝了，没有执行。")),
      expired: T(c.lang, msg("已过期，没有执行。")),
      executed: T(c.lang, msg("已执行。")),
      failed: T(c.lang, msg("执行失败（没有重试）。")),
    };
    const { summary, reason, what } = changeOf(c.lang, row!, status);
    return result(
      c.lang,
      [text[status], what, outcome ? fence(c.lang, "Kumi · outcome", "```json\n" + JSON.stringify(outcome, null, 1).slice(0, 8000) + "\n```") : null],
      { status, actionId: row!.id, ...(summary ? { summary } : {}), ...(reason ? { reason } : {}), ...(status === "awaiting_confirmation" ? { confirmUrl: link } : {}), ...(outcome ? { data: { outcome } } : {}) },
      { untrusted: [...(summary ? ["/summary"] : []), ...(reason ? ["/reason"] : []), ...(outcome ? ["/data"] : [])] },
    );
  },
};

export const READ_TOOLS: McpTool[] = [guide, describeOntology, resolveEntity, queryObjects, computeMetric, findContextTool, listAutomationsTool, actionStatus];
