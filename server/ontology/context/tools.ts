// 背景信息的 Kumi 工具（feat/ctx-inventory）：用户在对话里说「以后把 X 也记进来」就能新加一类，三种录入方式都在同一个对话里完成，
// 回答「为什么」、给建议时按「时间 + 关联 + 来源」检索并引用。
// - define_context_type（要确认，确认卡是本体变更清单）：新加一类背景信息（内置示例模板或自定义字段），建在公共本体里；
//   只新增、没有个人信息的直接生效；带着「毛利 ROAS」这类新指标时，能发布的人确认即生效，否则进草稿待评审。
// - record_context（要确认，确认卡列出要记的每一条）：在对话里录入几条；来源记「对话录入」。
// - sync_context（要确认）：从已连接的集成读一次（Google Sheets 的表格：第一行是表头；Notion 等的一页文档：整页文字记成一条），
//   替换上次从同一来源同步的条目；只用读动作。
// - find_context（只读）：按期间、对象、关键词找相关条目，附带主推商品库存、目标的实际值与达成率、策略。
// 上传表格走已有的 preview_import / import_objects（背景信息就是团队维护的类型；没映射「来源」列时记上文件名）。
import { type KumiTool, type ChordContext } from "../../engine/agent-types.ts";
import { agentCfgOf } from "../../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resources, type Context } from "../../store";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types.ts";
import { CONTEXT_FEEDS, CONTEXT_SOURCE_PROP, isContextType, type ContextFeed, type ContextSpec } from "../../../shared/ontology/context.ts";
import { getPointer } from "../../../shared/ontology/map-expr.ts";
import { ONTO_NAME, type MetricDef, type ObjectTypeDef, type PropertyDef, type PropertyType } from "../../../shared/ontology/types.ts";
import { repo } from "../../db/data-source.ts";
import { Sessions } from "../../db/entities.ts";
import { runOf } from "../../engine/run-context";
import { CallRefused } from "../../engine/approval";
import { callIntegration, engineMaxResponseBytes } from "../../integrations/engine.ts";
import { getOntology, ontologyData } from "../defs.ts";
import { changesPreview } from "../change-tools.ts";
import { saveChangeSet } from "../change-set.ts";
import { autoApply } from "../auto-apply.ts";
import { canPublishOntology } from "../change-review.ts";
import { loadInstanceRuntime } from "../catalog.ts";
import { deleteObject, insertObject, queryObjects } from "../objects.ts";
import { loadRuntime, type OntologyRuntime } from "../runtime.ts";
import type { OntologyToolKit } from "../tools.ts";
import type { ToolContext } from "../../engine/tools.ts";
import { contextTemplateOf, contextTypeFromTemplate, CONTEXT_TEMPLATES, contextSourceProp } from "./templates.ts";
import { contextPeriod, findContext, type GoalProgress } from "./retrieve.ts";
import { txOf } from "../packs/build.ts";

export const CONTEXT_TOOL_LABELS = {
  define_context_type: "新加一类背景信息",
  record_context: "记进背景信息",
  sync_context: "同步背景信息",
  find_context: "查背景信息",
} as const;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.message, e.params) : e instanceof Error ? e.message : String(e));
/** 一次最多记几条（再多请上传表格） */
export const RECORD_MAX = 20;
/** 同步一次最多多少行（和上传导入同一个量级） */
export const SYNC_MAX_ROWS = 2000;
/** 文档同步：一页文字最多留多少字 */
const DOC_MAX_CHARS = 8000;
const FIELD_TYPES = ["text", "long_text", "number", "currency", "percentage", "date", "datetime", "boolean", "link", "single_select"] as const;

async function isEvalSession(tc: ToolContext): Promise<boolean> {
  const row = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return row?.kind === "eval";
}

/** 这次运行看得到的本体（每次现取：同一个对话里刚新加的一类马上能用） */
async function runtimeOf(tc: ToolContext): Promise<OntologyRuntime> {
  const cfg = await agentCfgOf(tc);
  const ids = cfg.ontology?.ids ?? [];
  if (!ids.length) fail(400, "还没有已发布的本体：先搭建公共本体，再记背景信息");
  return loadRuntime(asUser(tc.ctx), { ids, actions: cfg.ontology?.actions ?? [] });
}

/** 按类型名、标题、同义词找背景信息类型 */
function contextTypeOf(rt: OntologyRuntime, name: string): ObjectTypeDef & { ontologyId: string } {
  const n = String(name ?? "").trim().toLowerCase();
  const all = [...rt.types.values()].filter((t) => isContextType(t));
  const hit = all.find((t) => t.name === n) ?? all.find((t) => (t.title || "").toLowerCase() === n || (t.synonyms ?? []).some((s) => s.toLowerCase() === n));
  if (!hit) fail(400, "没有背景信息「{name}」：已有的是 {types}；要新加一类先用 define_context_type", { name: String(name).slice(0, 60), types: all.map((t) => `${t.title}（${t.name}）`).join("、") || "—" });
  return hit!;
}

/** 写背景信息要能编辑它所在的本体（按本体权限控制，和上传导入同一条规则） */
async function assertEditable(tc: ToolContext, t: { ontologyId: string; title: string }): Promise<void> {
  try {
    await getOntology(asUser(tc.ctx), t.ontologyId, { need: "edit" });
  } catch (e) {
    throw new CallRefused(`你不能改「${t.title}」：${zh(e)}。请有编辑权限的人来记。`);
  }
}

/** 条目里写的键（属性名或标题）→ 属性名 */
function valuesOf(t: ObjectTypeDef, entry: Record<string, unknown>): { value: Record<string, unknown>; unknown: string[] } {
  const props = t.properties.filter((p) => !p.retired);
  const value: Record<string, unknown> = {};
  const unknown: string[] = [];
  for (const [k, v] of Object.entries(entry ?? {})) {
    const key = k.trim().toLowerCase();
    const p = props.find((x) => x.name === key) ?? props.find((x) => (x.title || "").toLowerCase() === key || (x.synonyms ?? []).some((s) => s.toLowerCase() === key));
    if (!p) unknown.push(k);
    else value[p.name] = v;
  }
  return { value, unknown };
}

const cell = (v: unknown): string | number | null => (v === null || v === undefined || v === "" ? null : typeof v === "number" || typeof v === "string" ? v : typeof v === "boolean" ? String(v) : JSON.stringify(v));

/** 「对话录入 · 10/15」：来源写清怎么来的 */
function chatSource(): string {
  // i18n-ignore：写进数据的来源说明（团队内容）
  return "对话录入";
}

// ---------------------------------------------------------------- define_context_type

const fieldParam = Type.Object({
  name: Type.String({ description: "属性名：小写英文、数字、下划线，例如 competitor_price" }),
  title: Type.String({ description: "显示名，例如「竞品价格」" }),
  type: Type.Union(FIELD_TYPES.map((x) => Type.Literal(x)), { description: "text 短文本 / long_text 长文本 / number / currency 金额 / percentage / date 日期 / boolean / link 网址 / single_select 单选" }),
  description: Type.String({ description: "一句营销人员看得懂的说明" }),
  required: Type.Optional(Type.Boolean()),
  options: Type.Optional(Type.Array(Type.String(), { description: "单选的选项", maxItems: 20 })),
});
const defineParams = Type.Object({
  template: Type.Optional(Type.String({ description: `内置示例模板：${CONTEXT_TEMPLATES.map((t) => t.id).join(" / ")}。用模板时其余参数都可以不写` })),
  name: Type.Optional(Type.String({ description: "类型名（小写英文、下划线，例如 competitor_price）；用模板时不写" })),
  title: Type.Optional(Type.String({ description: "显示名，例如「竞品价格」" })),
  description: Type.Optional(Type.String({ description: "一句话说明这类信息是什么" })),
  usage: Type.Optional(Type.String({ description: "Kumi 什么时候用它（例如「解释转化为什么变了时，看那几天竞品有没有调价」）" })),
  kind: Type.Optional(Type.Union([Type.Literal("fact"), Type.Literal("strategy"), Type.Literal("goal"), Type.Literal("mapping")], { description: "fact 事实与事件（默认）/ strategy 策略原则 / goal 目标 / mapping 对照表" })),
  fields: Type.Optional(Type.Array(fieldParam, { description: "字段（不含「来源」，会自动加）", maxItems: 15 })),
  titleField: Type.Optional(Type.String({ description: "哪个字段当标题（默认第一个）" })),
  timeFrom: Type.Optional(Type.String({ description: "哪个日期字段是开始（或发生）日期" })),
  timeTo: Type.Optional(Type.String({ description: "哪个日期字段是结束日期" })),
  relates: Type.Optional(Type.Array(Type.Object({ field: Type.String(), type: Type.String({ description: "关联到的对象类型名，例如 product、campaign" }) }), { maxItems: 6, description: "哪些字段写的是别的对象（按名称对上）" })),
  feeds: Type.Optional(Type.Array(Type.Union(CONTEXT_FEEDS.map((x) => Type.Literal(x))), { description: "怎么录入：chat 对话 / upload 上传表格 / sheets Google Sheets 同步 / integration 已有集成的读动作 / signal 外部采集" })),
  maintainer: Type.Optional(Type.String({ description: "谁维护（成员姓名或角色）" })),
  sync: Type.Optional(Type.Object({ integration: Type.String({ description: "集成的 id 或标识" }), action: Type.String({ description: "读动作名" }), input: Type.Optional(Type.Record(Type.String(), Type.Unknown())), mode: Type.Union([Type.Literal("table"), Type.Literal("document")]), items: Type.Optional(Type.String()) })),
  defaultMargin: Type.Optional(Type.Number({ minimum: 0.01, maximum: 0.99, description: "利润与成本模板：平均毛利率（0–1，例如 0.45），给了就同时加「毛利 ROAS」指标" })),
});
type DefineArgs = Static<typeof defineParams>;

/** 定义 → 要提交的变更（新类型 + 可能的新指标） */
async function defineChanges(tc: ToolContext, a: DefineArgs): Promise<{ changes: Record<string, unknown>[]; type: ObjectTypeDef; coreId: string }> {
  const core = await getOntology(asUser(tc.ctx), "core", { need: "edit" }).catch((e) => {
    throw new CallRefused(`不能改公共本体：${zh(e)}。请有编辑权限的人来加。`);
  });
  const d = ontologyData(core);
  const pub = d.published;
  if (!pub) throw new CallRefused("公共本体还没发布：先发布公共本体，再加背景信息。");
  const has = (n: string) => pub.types.some((t) => t.name === n);
  const locale = localeOf(tc);
  const feeds = (a.feeds?.length ? a.feeds : ["chat", "upload", "sheets"]) as ContextFeed[];
  let type: ObjectTypeDef;
  if (a.template) {
    const tpl = contextTemplateOf(a.template);
    if (!tpl) throw new CallRefused(`没有模板「${a.template}」：可以用 ${CONTEXT_TEMPLATES.map((x) => x.id).join("、")}，或者不写 template、自己写 fields。`);
    type = contextTypeFromTemplate(tpl!, { locale, has, feeds, ...(a.maintainer ? { maintainer: a.maintainer } : {}), ...(a.name ? { name: a.name } : {}) });
    if (a.title) type.title = a.title;
    if (a.usage) type.context!.usage = a.usage;
  } else {
    if (!a.name || !ONTO_NAME.test(a.name)) throw new CallRefused("name 要写小写英文、数字、下划线（以字母开头，最多 40 个字符），例如 competitor_price。");
    if (!a.title?.trim() || !a.description?.trim() || !a.usage?.trim()) throw new CallRefused("自定义的一类要写 title、description（是什么）和 usage（Kumi 什么时候用它）。");
    if (!a.fields?.length) throw new CallRefused("自定义的一类要写 fields（至少一个字段）。");
    const props: PropertyDef[] = a.fields!.map((f) => ({
      name: f.name,
      title: f.title,
      description: f.description,
      type: f.type as PropertyType,
      ...(f.required ? { required: true } : {}),
      ...(f.type === "single_select" && f.options?.length ? { options: f.options.map((o) => ({ value: o, label: o })) } : {}),
    }));
    const bad = props.filter((p) => !ONTO_NAME.test(p.name) || p.name === CONTEXT_SOURCE_PROP);
    if (bad.length) throw new CallRefused(`字段名不对：${bad.map((p) => p.name).join("、")}（小写英文、数字、下划线；「source」留给来源，不用写）。`);
    const relates = (a.relates ?? []).map((r) => ({ property: r.field, type: r.type }));
    const missing = relates.filter((r) => !has(r.type));
    if (missing.length) throw new CallRefused(`关联的对象类型 ${missing.map((r) => r.type).join("、")} 在公共本体里没有：去掉这几项，或换成已有的类型（${pub.types.filter((t) => !t.context).map((t) => `${t.title}（${t.name}）`).join("、")}）。`);
    const ctx: ContextSpec = {
      kind: a.kind ?? "fact",
      usage: a.usage!.trim(),
      ...(a.timeFrom ? { time: { from: a.timeFrom, ...(a.timeTo ? { to: a.timeTo } : {}) } } : {}),
      ...(relates.length ? { relates } : {}),
      feeds,
      ...(a.maintainer ? { maintainer: a.maintainer } : {}),
    };
    type = {
      name: a.name!,
      title: a.title!.trim(),
      description: a.description!.trim(),
      kind: "entity",
      origin: "native",
      storage: "stored",
      primaryKey: ["_auto"],
      titleProperty: a.titleField && props.some((p) => p.name === a.titleField) ? a.titleField : props[0].name,
      properties: [...props, contextSourceProp(txOf(locale))],
      context: ctx,
    };
  }
  if (a.sync) type.context!.sync = { integration: a.sync.integration, action: a.sync.action, mode: a.sync.mode, ...(a.sync.input ? { input: a.sync.input } : {}), ...(a.sync.items ? { items: a.sync.items } : {}) };
  if (pub.types.some((t) => t.name === type.name) || (d.draft?.types ?? []).some((t) => t.name === type.name))
    throw new CallRefused(`公共本体里已经有「${type.name}」了：直接用 record_context 记，或者换一个 name。`);
  const changes: Record<string, unknown>[] = [{ op: "add", kind: "type", name: type.name, value: type, reason: "背景信息" }];
  // 利润与成本：给了平均毛利率就加「毛利 ROAS」（平台自报的转化价值 × 毛利率 ÷ 花费）
  if (a.template === "unit_economics" && a.defaultMargin) {
    const base = pub.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef | undefined;
    if (base && !pub.metrics.some((m) => "name" in m && m.name === "profit_roas")) {
      const pct = Math.round(a.defaultMargin * 1000) / 10;
      const tx = txOf(locale);
      const metric: MetricDef = {
        name: "profit_roas",
        title: tx(msg("毛利 ROAS")),
        // 不和「ROAS（平台口径）」共用叫法、不写对照口径：这是另一个指标（按毛利算），不是 ROAS 的另一种口径，问 ROAS 时不用先问口径
        synonyms: ["利润 ROAS", "毛利回报", "profit ROAS", "POAS", "粗利 ROAS"],
        description: translate(locale, msg("每花 1 块钱带回多少毛利：平台自报的转化价值 × 平均毛利率 {pct}%（来自「利润与成本」）÷ 花费。按平均毛利率算，没按单个商品的毛利拆；毛利率变了要改这个指标。"), { pct }),
        type: "ratio",
        numerator: base.numerator,
        denominator: base.denominator,
        multiplier: a.defaultMargin,
        dimensions: base.dimensions,
        grains: base.grains,
        timezone: base.timezone,
        perspective: "platform",
        format: "ratio",
      };
      changes.push({ op: "add", kind: "metric", name: "profit_roas", value: metric, reason: "利润口径的 ROAS" });
    }
  }
  return { changes, type, coreId: core.id };
}

// ---------------------------------------------------------------- record_context

const recordParams = Type.Object({
  type: Type.String({ description: "背景信息的类型名（或显示名）" }),
  entries: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: RECORD_MAX, description: "要记的条目：属性名（或显示名）→ 值；日期写 YYYY-MM-DD；不写「来源」" }),
});
type RecordArgs = Static<typeof recordParams>;

// ---------------------------------------------------------------- sync_context

const syncParams = Type.Object({
  type: Type.String({ description: "同步到哪一类背景信息" }),
  integration: Type.Optional(Type.String({ description: "集成的 id 或标识（类型里写了同步来源时不用写）" })),
  action: Type.Optional(Type.String({ description: "读动作名，例如 Google Sheets 的 get_values、Notion 的 get_page_blocks" })),
  input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "动作参数，例如 { spreadsheet_id, range }" })),
  mode: Type.Optional(Type.Union([Type.Literal("table"), Type.Literal("document")], { description: "table 表格（第一行是表头）/ document 一页文档（整页文字记成一条）" })),
  items: Type.Optional(Type.String({ description: "响应里表格在哪（JSON Pointer，默认 /values）" })),
  title: Type.Optional(Type.String({ description: "document 模式：这一条的标题（默认用文档第一行）" })),
});
type SyncArgs = Static<typeof syncParams>;

type SyncPlan = { type: ObjectTypeDef & { ontologyId: string }; integration: Resource<IntegrationConfig>; action: string; label: string; rows: Record<string, unknown>[]; unmatched: string[]; previous: number; truncated: boolean };

async function integrationOf(ctx: Context, ref: string): Promise<Resource<IntegrationConfig>> {
  const list = (await resources(asUser(ctx), "integration")) as Resource<IntegrationConfig>[];
  const r = list.find((x) => x.id === ref) ?? list.find((x) => x.data?.slug === ref) ?? list.find((x) => x.name === ref);
  if (!r) fail(404, "找不到集成「{name}」：先在这个对话里接入（Google Sheets、Notion 等），连接账号后再同步", { name: String(ref).slice(0, 60) });
  return r!;
}

/** 一页文档里的文字（Notion 的 rich_text.plain_text、Google Docs 的 textRun.content、通用的 text 字段） */
export function documentText(doc: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, key: string) => {
    if (out.join("\n").length > DOC_MAX_CHARS) return;
    if (typeof v === "string") {
      if (["plain_text", "content", "text"].includes(key) && v.trim()) out.push(v.trim());
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
    if (v && typeof v === "object") {
      // Notion 的 rich_text 里 text.content 和 plain_text 是同一段，只取 plain_text
      const o = v as Record<string, unknown>;
      if (typeof o.plain_text === "string") return walk(o.plain_text, "plain_text");
      for (const [k, x] of Object.entries(o)) walk(x, k);
    }
  };
  walk(doc, "");
  return out.join("\n").slice(0, DOC_MAX_CHARS);
}

/** 表格（二维数组带表头，或对象数组）→ 条目；表头按属性名 / 显示名 / 同义词对 */
export function tableRows(t: ObjectTypeDef, raw: unknown): { rows: Record<string, unknown>[]; unmatched: string[]; truncated: boolean } {
  const list = Array.isArray(raw) ? raw : [];
  let records: Record<string, unknown>[] = [];
  if (list.length && Array.isArray(list[0])) {
    const header = (list[0] as unknown[]).map((h) => String(h ?? "").trim());
    records = list.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r as unknown[])[i] ?? null])));
  } else records = list.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  const unmatched = new Set<string>();
  const rows: Record<string, unknown>[] = [];
  for (const rec of records.slice(0, SYNC_MAX_ROWS)) {
    const { value, unknown } = valuesOf(t, rec);
    unknown.forEach((u) => u && unmatched.add(u));
    if (Object.values(value).some((v) => v !== null && v !== undefined && String(v).trim() !== "")) rows.push(value);
  }
  return { rows, unmatched: [...unmatched], truncated: records.length > SYNC_MAX_ROWS };
}

async function planSync(tc: ToolContext, a: SyncArgs): Promise<SyncPlan> {
  const rt = await runtimeOf(tc);
  const t = contextTypeOf(rt, a.type);
  await assertEditable(tc, t);
  const spec = t.context!.sync;
  const ref = a.integration ?? spec?.integration;
  const action = a.action ?? spec?.action;
  const mode = a.mode ?? spec?.mode ?? "table";
  if (!ref || !action) throw new CallRefused(`「${t.title}」没写同步来源：带上 integration（集成）和 action（读动作），例如 Google Sheets 的读取区域动作。`);
  const integ = await integrationOf(tc.ctx, ref!);
  const act = integ.data.actions?.find((x) => x.name === action);
  if (!act) throw new CallRefused(`集成「${integ.name}」没有动作「${action}」：已有的读动作 ${(integ.data.actions ?? []).filter((x) => x.effect !== "write").map((x) => x.name).join("、") || "—"}。`);
  if (act!.effect === "write") throw new CallRefused(`「${action}」是写操作：同步只用读动作。`);
  const input = { ...(spec?.input ?? {}), ...(a.input ?? {}) };
  const res = await callIntegration(asUser(tc.ctx), integ, action!, input, { maxBytes: engineMaxResponseBytes() });
  if (!res.ok) throw new CallRefused(`读「${integ.name}」失败（HTTP ${res.status}）：先确认集成已连接、参数对（例如表格 id、区域、页面 id）。`);
  let rows: Record<string, unknown>[] = [];
  let unmatched: string[] = [];
  let truncated = false;
  // i18n-ignore：写进数据的来源说明（团队内容）
  let label = `${integ.name}：${action}`;
  if (mode === "document") {
    const text = documentText(res.data);
    if (!text) throw new CallRefused(`「${integ.name}」这一页没读到文字：确认动作返回的是页面内容（例如 Notion 的页面块）。`);
    const title = (a.title?.trim() || text.split("\n")[0]).slice(0, 120);
    const longProp = t.properties.find((p) => !p.retired && p.type === "long_text") ?? t.properties.find((p) => !p.retired && p.name !== t.titleProperty && p.type === "text" && p.name !== CONTEXT_SOURCE_PROP);
    if (!longProp) throw new CallRefused(`「${t.title}」没有能放整页文字的字段（长文本）：先给它加一个，或换成「策略与原则」。`);
    rows = [{ [t.titleProperty]: title, [longProp!.name]: text }];
    label = `${integ.name}：${title}`.slice(0, 200);
  } else {
    const items = a.items ?? spec?.items ?? "/values";
    const raw = getPointer(res.data, items);
    const r = tableRows(t, raw);
    if (!r.rows.length) throw new CallRefused(`在响应的 ${items} 里没读到表格行（或表头一个都对不上「${t.title}」的字段：${t.properties.filter((p) => !p.retired).map((p) => p.title).join("、")}）。`);
    rows = r.rows;
    unmatched = r.unmatched;
    truncated = r.truncated;
  }
  const previous = (await sameSourceRows(tc, rt, t, label)).length;
  return { type: t, integration: integ, action: action!, label, rows: rows.map((r) => ({ ...r, [CONTEXT_SOURCE_PROP]: label })), unmatched, previous, truncated };
}

async function sameSourceRows(tc: ToolContext, rt: OntologyRuntime, t: ObjectTypeDef, label: string): Promise<string[]> {
  const { rows } = await queryObjects(asUser(tc.ctx), rt, t.name, { where: { [CONTEXT_SOURCE_PROP]: label }, limit: 200 });
  return (rows as Record<string, unknown>[]).map((r) => String(r._oid));
}

// ---------------------------------------------------------------- find_context

const periodParam = Type.Union([Type.String({ description: "预设：today / yesterday / last_7_days / last_week / this_week / this_month / last_month / last_30_days …" }), Type.Object({ from: Type.String(), to: Type.String() })]);
const findParams = Type.Object({
  period: Type.Optional(periodParam),
  objects: Type.Optional(Type.Array(Type.String(), { maxItems: 10, description: "问题里提到的广告活动、商品、品类（写名称）" })),
  keywords: Type.Optional(Type.Array(Type.String({ maxLength: 60 }), { maxItems: 20, description: "其他关键词：品牌、品类、热点词（外部事件按它对标题、摘要、关键词）" })),
  about: Type.Optional(Type.String({ description: "用户的原话（用来对关键词）" })),
  types: Type.Optional(Type.Array(Type.String(), { maxItems: 10, description: "只看这几类（类型名或显示名）" })),
  region: Type.Optional(Type.String({ maxLength: 60, description: "地区（用户问到的城市 / 地区，例如「东京」）：外部事件按它对，同一国家的全国性事件（节假日）也会给出" })),
  kinds: Type.Optional(Type.Array(Type.String({ maxLength: 30 }), { maxItems: 6, description: "外部事件只看哪些类别：weather / holiday / hot_topic / local_event" })),
  weather: Type.Optional(Type.Boolean({ description: "同时实时查这个地区这段时间的每日天气（气温、降水），默认 false；只在用户问天气或要逐日对照时用" })),
});
type FindArgs = Static<typeof findParams>;

function goalLine(g: GoalProgress): string {
  const fmt = (n: number | null) => (n === null ? "—" : Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 100) / 100));
  const scope = g.scope.length ? `（${g.scope.join("、")}）` : "";
  if (g.error) return `目标「${g.goal}」${scope}：实际值算不出来（${g.error}）`;
  if (g.actual === null) return `目标「${g.goal}」${scope}：${g.metric} 目标 ${fmt(g.target)}，期间还没开始或没有数据`;
  const dir = g.direction === "at_most" ? "不高于" : "不低于";
  const pct = g.attainment === null ? "" : `，达成率 ${Math.round(g.attainment * 1000) / 10}%`;
  const gap = g.gap === null ? "" : g.direction === "at_least" ? (g.gap > 0 ? `，还差 ${fmt(g.gap)}` : "，已达成") : g.gap >= 0 ? `，还剩 ${fmt(g.gap)} 的空间` : `，已超出 ${fmt(-g.gap)}`;
  const pace = g.projected === null ? "" : g.direction === "at_most" ? (g.projected > g.target ? "，会超出目标" : "，在目标内") : g.projected >= g.target ? "，能达成" : "，达不成";
  const proj = g.projected !== null ? `；按目前进度（期间过了 ${Math.round(g.elapsed * 100)}%）到期末约 ${fmt(g.projected)}${pace}` : "";
  return `目标「${g.goal}」${scope}：${g.metric} ${dir} ${fmt(g.target)}，${g.measured.from}–${g.measured.to} 实际 ${fmt(g.actual)}${g.currency ? ` ${g.currency}` : ""}${pct}${gap}${proj}`;
}

// ---------------------------------------------------------------- 编译

export async function compileContextTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || !tc.ontology) return [];
  if (tc.ctx.apiKeyId) return [];
  const cfg = await agentCfgOf(tc).catch(() => undefined);
  if (!cfg || !(cfg.ontology?.ids ?? []).length) return [];
  const canEdit = tc.ctx.role === "owner" || tc.ctx.role === "editor" || tc.ctx.role === "member";
  for (const [k, v] of Object.entries(CONTEXT_TOOL_LABELS)) tc.labels.set(k, v);
  tc.approvalPolicy.set("find_context", () => false);
  kit.markIdempotent(tc, "find_context", true);
  kit.markReadOnly(tc, "find_context", "remote");
  const tools: KumiTool<ToolContext>[] = [];

  tools.push({
    name: "find_context",
    label: CONTEXT_TOOL_LABELS.find_context,
    description:
      "查背景信息（唯一的入口）：团队记下的（代言人档期、季节主题、本月主推、目标与 KPI、策略与原则、利润与成本、竞品动态、决策记录，以及用户新加的各类）" +
      "和外部事件（天气、节假日、新闻 / X 热点、地区事件，带出处链接）。按期间（团队条目往前多看 14 天）、提到的对象（广告活动会展开成它的主推商品和品类）、地区（region）、关键词找相关条目；" +
      "附带这些活动主推商品现在的库存、进行中目标的实际值 / 达成率 / 差距、要遵守的策略，以及期间里的大促时段；weather: true 时附这个地区每天的天气（实时查）。" +
      "用户问「为什么」（ROAS / 转化 / 花费为什么变了，「上周东京为什么转化低」）、「该怎么调」「离目标还差多少」时，先用 compute_metric 算出数，再用同一段期间调它。回答里引用条目时照 cite 写（含来源、日期、出处链接）；外部事件只说「可能有关」；没有相关条目就说没有记录，不推测、不编。",
    parameters: findParams,
    executionMode: "sequential",
    async execute(_id: string, p: FindArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      const rt = await runtimeOf(t);
      const period = contextPeriod(rt, p.period as never);
      const r = await findContext(asUser(t.ctx), rt, { ...(period ? { period } : {}), ...(p.objects?.length || p.keywords?.length ? { objects: [...(p.objects ?? []), ...(p.keywords ?? [])] } : {}), ...(p.about ? { about: p.about } : {}), ...(p.types?.length ? { types: p.types } : {}), ...(p.region?.trim() ? { region: p.region.trim() } : {}), ...(p.kinds?.length ? { kinds: p.kinds } : {}) }, { signal: context?.abortSignal });
      const strategies = r.entries.filter((e) => e.kind === "strategy");
      // 外部信号才有的：大促时段、实时天气（server/ontology/signals/find.ts）
      const { signalExtras, UNTRUSTED_NOTE } = await import("../signals/find.ts");
      const today = new Date().toISOString().slice(0, 10);
      const extras = await signalExtras(rt, period ?? { from: today, to: today }, { region: p.region, weather: p.weather === true, settings: r.signalSettings as never, signal: context?.abortSignal });
      const external = r.external || "weather" in extras;
      // 读到外部内容：之后写记忆要确认（和外部信号的工具同一条规则）
      if (external) {
        const { markExternalSeen } = await import("../../engine/external-content.ts");
        markExternalSeen(t.runId);
      }
      return kit.textResult({
        ...(period ? { period } : {}),
        ...(p.region ? { region: p.region } : {}),
        entries: r.entries.map((e) => ({ type: e.typeTitle, kind: e.kind, title: e.title, fields: e.fields, ...(e.time ? { time: e.time } : {}), ...(e.relates ? { relates: e.relates } : {}), ...(e.source.url ? { source: { name: e.source.label, url: e.source.url } } : {}), ...(e.external ? { external: true } : {}), why: e.why, cite: e.cite })),
        ...extras,
        ...(external ? { untrusted: UNTRUSTED_NOTE } : {}),
        ...(r.goals.length ? { goals: r.goals.map(goalLine) } : {}),
        ...(r.stockNotes.length ? { stock: r.stockNotes, stockThreshold: r.stock?.threshold } : {}),
        types: r.types.map((x) => ({ type: x.title, kind: x.kind, entries: x.count, usage: x.usage })),
        ...(r.errors.length ? { errors: r.errors } : {}),
        answerNotes: [
          "引用背景信息时照 cite 原样写（「…」（类别，日期；来源：…）），不改日期、不补没写的细节；没有命中的类别就说「没有这段时间的记录」。",
          "解释原因时把「数据显示」（compute_metric 算出的）和「可能的原因」（这里的条目、库存）分开写；条目只说明同时发生了什么，不要说成已经证实的因果。",
          ...(r.stockNotes.length ? ["主推商品缺货 / 库存低要在回答里点明（「库存都没了还在投」），并建议先补货或暂停对应活动；暂停要用户确认。"] : []),
          ...(r.goals.length ? ["目标对比照 goals 里的实际值、达成率和差距写，不要自己重算。"] : []),
          ...(strategies.length ? [`给建议必须符合这些策略：${strategies.map((s) => `「${s.title}」`).join("、")}；有冲突的建议不要提，或者明确指出和哪条策略冲突。`] : []),
        ],
      });
    },
  } as unknown as KumiTool<ToolContext>);

  if (!canEdit) return tools;

  // —— define_context_type ——
  tc.approvalPolicy.set("define_context_type", () => true);
  kit.markIdempotent(tc, "define_context_type", false);
  (tc.previews ??= new Map()).set("define_context_type", async (raw: unknown) => {
    const { changes } = await defineChanges(tc, (raw ?? {}) as DefineArgs);
    return changesPreview(tc, { target: "core", changes }, "agent");
  });
  tools.push({
    name: "define_context_type",
    label: CONTEXT_TOOL_LABELS.define_context_type,
    description:
      "新加一类背景信息（用户说「以后把 X 也记进来」「这类信息也要考虑」时用）：内置示例模板 template = " +
      CONTEXT_TEMPLATES.map((x) => x.id).join(" / ") +
      "；别的（竞品价格、KOL 合作、门店活动、客服投诉热点……）自己写 name、title、description、usage（Kumi 什么时候用它）、fields、时间字段（timeFrom / timeTo）、关联（relates：哪个字段写的是商品 / 广告活动）、录入方式（feeds）、谁维护（maintainer）。" +
      "要用户确认（确认卡是本体变更清单），建在公共本体里、确认后马上能记。字段一律不放个人信息（手机号、邮箱、顾客姓名）。建好后告诉用户三种录入方式：在对话里说、上传表格、从 Google Sheets 同步。",
    parameters: defineParams,
    executionMode: "sequential",
    async execute(id: string, p: DefineArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      const { changes, type, coreId } = await defineChanges(t, p);
      const user = asUser(t.ctx);
      const saved = await saveChangeSet(user, { target: "core", changes }, { by: t.ctx.userId ?? "", via: "assistant", sessionId: t.sessionId }, { locale: localeOf(t) });
      let published = !!saved.autoApplied && saved.autoApplied.count >= changes.length;
      let pendingNote = "";
      if (!published) {
        // 带着新指标（必须评审）：能发布的人在确认卡上确认过，就是评审通过（§3.3「同一张卡，不叠加」）
        if (await canPublishOntology(user, coreId).catch(() => false)) {
          const d = ontologyData(await getOntology(user, coreId));
          const open = changes.filter((c) => !(d.published?.types ?? []).some((x) => x.name === c.name) && !(d.published?.metrics ?? []).some((m) => "name" in m && m.name === c.name));
          const { normalizeChange } = await import("../../../shared/ontology/diff.ts");
          const ops = open.map((c) => normalizeChange(c as never));
          const r = await autoApply(user, coreId, ops, { approved: true }).catch((e) => {
            pendingNote = zh(e);
            return null;
          });
          published = r?.status === "applied" || (!open.length && !!saved.autoApplied);
        } else pendingNote = "带着新指标，要能发布公共本体的人评审通过后才生效";
      }
      void id;
      return kit.textResult({
        type: { name: type.name, title: type.title, kind: type.context!.kind, usage: type.context!.usage, fields: type.properties.map((x) => ({ name: x.name, title: x.title, type: x.type })) },
        published,
        ...(pendingNote ? { pending: pendingNote } : {}),
        next: published
          ? `「${type.title}」已经生效。告诉用户三种录入方式：直接在对话里说（你用 record_context 记，确认卡上能看到每一条）、上传 CSV / Excel（preview_import → import_objects）、从 Google Sheets 同步（sync_context）。并用一句话说清你什么时候会用到它：${type.context!.usage}`
          : `「${type.title}」写进了公共本体草稿，还没生效（${pendingNote || "待评审"}）。照实告诉用户。`,
      });
    },
  } as unknown as KumiTool<ToolContext>);

  // —— record_context ——
  tc.approvalPolicy.set("record_context", () => true);
  kit.markIdempotent(tc, "record_context", false);
  tc.previews.set("record_context", async (raw: unknown): Promise<PreviewView> => {
    const a = (raw ?? {}) as RecordArgs;
    const rt = await runtimeOf(tc).catch((e) => {
      throw new CallRefused(zh(e));
    });
    let t: ReturnType<typeof contextTypeOf>;
    try {
      t = contextTypeOf(rt, a.type);
    } catch (e) {
      throw new CallRefused(zh(e));
    }
    await assertEditable(tc, t);
    const entries = Array.isArray(a.entries) ? a.entries.slice(0, RECORD_MAX) : [];
    if (!entries.length) throw new CallRefused("entries 是空的：至少写一条。");
    const rows: { label: string; before: null; after: string | number | null }[] = [];
    const bad: string[] = [];
    entries.forEach((e, i) => {
      const { value, unknown } = valuesOf(t, e);
      if (unknown.length) bad.push(`第 ${i + 1} 条的 ${unknown.join("、")}`);
      for (const p of t.properties.filter((x) => !x.retired && x.name !== CONTEXT_SOURCE_PROP)) {
        if (p.required && (value[p.name] === undefined || value[p.name] === null || value[p.name] === "")) bad.push(`第 ${i + 1} 条缺「${p.title}」`);
        if (value[p.name] !== undefined && value[p.name] !== null && value[p.name] !== "") rows.push({ label: `${entries.length > 1 ? `#${i + 1} · ` : ""}${p.title}`.slice(0, 80), before: null, after: cell(value[p.name]) });
      }
    });
    if (bad.length) throw new CallRefused(`没出确认卡：${bad.join("；")}。「${t.title}」的字段是 ${t.properties.filter((x) => !x.retired && x.name !== CONTEXT_SOURCE_PROP).map((x) => `${x.title}（${x.name}${x.required ? "，必填" : ""}）`).join("、")}；按字段改好再调。`);
    return {
      component: "diff",
      data: { rows: rows.slice(0, 60), ontologyAction: { name: "record_context", title: CONTEXT_TOOL_LABELS.record_context, op: "create", typeTitle: t.title, object: null, linksAdded: [], linksRemoved: [], warnings: [] } },
      impact: [],
      editable: [],
      schema: recordParams as unknown as Record<string, unknown>,
      fields: {},
      warnings: [],
    };
  });
  tools.push({
    name: "record_context",
    label: CONTEXT_TOOL_LABELS.record_context,
    description:
      "把用户在对话里说的背景信息记进对应的一类（例如「代言人张三的档期到 10 月 10 日结束」→ 代言人；「A 品牌风衣降到 599」→ 竞品价格）。" +
      "要用户确认（确认卡列出每一条要记的字段）。键写属性名或显示名，日期写 YYYY-MM-DD，不写「来源」（自动记成对话录入）。一次最多 20 条，更多的请用户上传表格。没有合适的一类时先 define_context_type。",
    parameters: recordParams,
    executionMode: "sequential",
    async execute(_id: string, p: RecordArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      const rt = await runtimeOf(t);
      const ty = contextTypeOf(rt, p.type);
      await assertEditable(t, ty).catch((e) => {
        // i18n-ignore：给模型看的工具错误
        throw new Error(e instanceof CallRefused ? e.message : zh(e));
      });
      const irt = await loadInstanceRuntime(t.ctx.workspaceId);
      const done: { id: string; title: string }[] = [];
      const errors: string[] = [];
      for (const [i, e] of p.entries.slice(0, RECORD_MAX).entries()) {
        const { value } = valuesOf(ty, e);
        try {
          const r = await insertObject(asUser(t.ctx), irt, ty.name, { ...value, [CONTEXT_SOURCE_PROP]: chatSource() });
          done.push({ id: String(r.object._oid), title: String(value[ty.titleProperty] ?? "") });
        } catch (err) {
          errors.push(`第 ${i + 1} 条：${zh(err)}`);
        }
      }
      return kit.textResult({ type: ty.title, recorded: done.length, entries: done.map((d) => d.title), ...(errors.length ? { errors } : {}), note: `记进了「${ty.title}」${done.length} 条（来源：对话录入）。之后解释原因、给建议时会按时间和关联引用它们。` });
    },
  } as unknown as KumiTool<ToolContext>);

  // —— sync_context ——
  tc.approvalPolicy.set("sync_context", () => true);
  kit.markIdempotent(tc, "sync_context", false);
  tc.previews.set("sync_context", async (raw: unknown): Promise<PreviewView> => {
    let plan: SyncPlan;
    try {
      plan = await planSync(tc, (raw ?? {}) as SyncArgs);
    } catch (e) {
      if (e instanceof CallRefused) throw e;
      throw new CallRefused(zh(e));
    }
    const sample = plan.rows.slice(0, 5);
    const rows = sample.flatMap((r, i) =>
      plan.type.properties
        .filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP && r[p.name] !== undefined && r[p.name] !== null && r[p.name] !== "")
        .map((p) => ({ label: `#${i + 1} · ${p.title}`.slice(0, 80), before: null, after: cell(typeof r[p.name] === "string" ? String(r[p.name]).slice(0, 200) : r[p.name]) })),
    );
    return {
      component: "diff",
      data: {
        rows,
        ontologyAction: {
          name: "sync_context",
          title: CONTEXT_TOOL_LABELS.sync_context,
          op: "create",
          typeTitle: plan.type.title,
          object: null,
          linksAdded: [],
          linksRemoved: [],
          warnings: [
            { message: msg("从「{source}」读到 {n} 条，替换上次从这里同步的 {old} 条"), params: { source: plan.label, n: plan.rows.length, old: plan.previous } },
            ...(plan.unmatched.length ? [{ message: msg("这些列对不上字段，不同步：{columns}"), params: { columns: plan.unmatched.slice(0, 10).join("、") } }] : []),
          ],
        },
      },
      impact: [],
      editable: [],
      schema: syncParams as unknown as Record<string, unknown>,
      fields: {},
      warnings: [],
    };
  });
  tools.push({
    name: "sync_context",
    label: CONTEXT_TOOL_LABELS.sync_context,
    description:
      "从已连接的集成同步背景信息（只用读动作）：Google Sheets 的表格（mode: table，第一行是表头，按表头对字段；响应里表格默认在 /values）、Notion 等的一页文档（mode: document，整页文字记成一条，适合战略文档）。" +
      "要用户确认（确认卡写读到几条、替换上次同步的几条）。类型里写了同步来源时只传 type。还没有集成时先在这个对话里接入（integration-creator）。",
    parameters: syncParams,
    executionMode: "sequential",
    async execute(_id: string, p: SyncArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      let plan: SyncPlan;
      try {
        plan = await planSync(t, p);
      } catch (e) {
        // i18n-ignore：给模型看的工具错误
        throw new Error(e instanceof CallRefused ? e.message : zh(e));
      }
      const rt = await runtimeOf(t);
      const irt = await loadInstanceRuntime(t.ctx.workspaceId);
      const old = await sameSourceRows(t, rt, plan.type, plan.label);
      let written = 0;
      const errors: string[] = [];
      for (const [i, r] of plan.rows.entries()) {
        try {
          await insertObject(asUser(t.ctx), irt, plan.type.name, r);
          written++;
        } catch (err) {
          if (errors.length < 10) errors.push(`第 ${i + 1} 条：${zh(err)}`);
        }
      }
      // 新的都写进去了才删旧的：中途出错时旧数据还在
      let removed = 0;
      if (written === plan.rows.length) for (const oid of old) if (await deleteObject(asUser(t.ctx), irt, oid, "sync").catch(() => false)) removed++;
      return kit.textResult({ type: plan.type.title, source: plan.label, written, replaced: removed, ...(plan.unmatched.length ? { unmatchedColumns: plan.unmatched } : {}), ...(plan.truncated ? { truncated: `只同步了前 ${SYNC_MAX_ROWS} 行` } : {}), ...(errors.length ? { errors } : {}), note: "同步是按需的：表格改了以后，说一声「同步一下」就会按同一个来源再同步一次（替换上次的）。" });
    },
  } as unknown as KumiTool<ToolContext>);
  return tools;
}
