// 背景信息的 Kumi 工具（feat/ctx-inventory）：用户在对话里说「以后把 X 也记进来」就能新加一类，三种录入方式都在同一个对话里完成，
// 回答「为什么」、给建议时按「时间 + 关联 + 来源」检索并引用。
// - define_context_type（要确认，确认卡是本体变更清单）：新加一类背景信息（内置示例模板或自定义字段），建在公共本体里；
//   只新增、没有个人信息的直接生效；带着「毛利 ROAS」这类新指标时，能发布的人确认即生效，否则进草稿待评审。
// - record_context（要确认，确认卡列出要记的每一条）：在对话里录入几条；来源记「对话录入」。
// - sync_context（要确认）：从已连接的集成读一次（Google Sheets 的表格：第一行是表头；Notion 等的一页文档：整页文字记成一条），
//   替换上次从同一来源同步的条目；只用读动作。
// - edit_context（要确认，确认卡写清每一条改前 / 改后，以及要删的条目）：改写、删除已有的条目（按 find_context / record_context 给的 id）。
// - find_context（只读）：按期间、对象找相关条目（关键词只排序），附带主推商品库存、目标的实际值与达成率、策略；同一类、同一时间段、
//   同一关联的条目提示「可能重复」。
// 出卡前按类型定义校验（可选值、类型、必填），不合法直接退回给模型、不出卡；单选写了显示名（「不低于」）也认。
// 上传表格走已有的 preview_import / import_objects（背景信息就是团队维护的类型；没映射「来源」列时记上文件名）。
import { type KumiTool, type ChordContext } from "../../engine/agent-types.ts";
import { agentCfgOf } from "../../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resources, type Context } from "../../store";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types.ts";
import { CONTEXT_ENTRIES_MAX, CONTEXT_FEEDS, CONTEXT_SOURCE_PROP, isContextType, textLang, type ContextFeed, type ContextSpec } from "../../../shared/ontology/context.ts";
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
import { deleteObject, getObject, insertObject, queryObjects, updateObject } from "../objects.ts";
import { normalizeProp } from "../normalize.ts";
import { loadRuntime, type OntologyRuntime } from "../runtime.ts";
import type { OntologyToolKit } from "../tools.ts";
import type { ToolContext } from "../../engine/tools.ts";
import { contextTemplateOf, contextTypeFromTemplate, CONTEXT_TEMPLATES, contextSourceProp } from "./templates.ts";
import { contextPeriod, findContext, rowsOf, type GoalProgress } from "./retrieve.ts";
import { similarTo, SIMILAR_TEXT } from "./similar.ts";
import { txOf } from "../packs/build.ts";

export const CONTEXT_TOOL_LABELS = {
  define_context_type: "新加一类背景信息",
  record_context: "记进背景信息",
  edit_context: "改背景信息",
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
export async function runtimeOf(tc: ToolContext): Promise<OntologyRuntime> {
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
const emptyVal = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && !v.length);

/** 单选 / 多选的可选值（给模型看）：值（显示名） */
export function optionsText(p: Pick<PropertyDef, "options">): string {
  return (p.options ?? []).map((o) => (o.label && o.label !== o.value ? `${o.value}（${o.label}）` : o.value)).join(" / ");
}

/** 一类背景信息的字段（给模型看：属性名、显示名、类型、必填、可选值）；「来源」自动记，不列 */
export function fieldGuide(t: Pick<ObjectTypeDef, "properties">): { name: string; title: string; type: string; required?: true; options?: string }[] {
  return t.properties
    .filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP)
    .map((p) => ({ name: p.name, title: p.title, type: p.type, ...(p.required ? { required: true as const } : {}), ...(p.options?.length ? { options: optionsText(p) } : {}) }));
}
const fieldsText = (t: Pick<ObjectTypeDef, "properties">) => fieldGuide(t).map((f) => `${f.title}（${f.name}${f.required ? "，必填" : ""}${f.options ? `，可选：${f.options}` : ""}）`).join("、");

/** 单选 / 多选：写了显示名（「不低于」）、大小写不同时换成值 */
function selectValue(p: PropertyDef, v: unknown): unknown {
  if (!p.options?.length || (p.type !== "single_select" && p.type !== "multi_select")) return v;
  const one = (x: unknown) => {
    if (typeof x !== "string") return x;
    const k = x.trim().toLowerCase();
    const o = p.options!.find((o) => o.value.toLowerCase() === k) ?? p.options!.find((o) => (o.label ?? "").trim().toLowerCase() === k);
    return o ? o.value : x;
  };
  return Array.isArray(v) ? v.map(one) : one(v);
}

/** 卡片上显示的值：单选写显示名 */
function shown(p: PropertyDef | undefined, v: unknown): string | number | null {
  if (p?.options?.length && typeof v === "string") return p.options.find((o) => o.value === v)?.label || v;
  return cell(v);
}

/**
 * 出卡前按类型定义检查一条（演示走查：「方向」填了「越高越好」，点了允许才退回，连出 3 张卡）：对不上的键、类型、可选值、必填。
 * insert 检查必填都有；patch 只看写了的字段（必填的不能清空）。返回规范后的值（单选换成值）和问题。
 */
export function checkEntry(t: ObjectTypeDef, entry: Record<string, unknown>, mode: "insert" | "patch"): { value: Record<string, unknown>; unknown: string[]; problems: string[] } {
  const { value, unknown } = valuesOf(t, entry);
  delete value[CONTEXT_SOURCE_PROP];
  const problems: string[] = [];
  for (const [k, raw] of Object.entries(value)) {
    const p = t.properties.find((x) => x.name === k)!;
    const v = selectValue(p, raw);
    value[k] = v;
    if (emptyVal(v)) {
      if (mode === "patch" && p.required) problems.push(`「${p.title}」是必填的，不能清空`);
      continue;
    }
    try {
      normalizeProp(p, v);
    } catch (e) {
      problems.push(`${zh(e)}${p.options?.length ? `（可选：${optionsText(p)}）` : ""}`);
    }
  }
  if (mode === "insert") for (const p of t.properties.filter((x) => !x.retired && x.required && x.name !== CONTEXT_SOURCE_PROP)) if (emptyVal(value[p.name])) problems.push(`缺「${p.title}」`);
  return { value, unknown, problems };
}

/** 一条条目的文字（判断语言用：标题与文字字段） */
function entryText(t: ObjectTypeDef, r: Record<string, unknown>): string {
  return t.properties.filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP && (p.type === "text" || p.type === "long_text")).map((p) => String(r[p.name] ?? "")).join(" ");
}
const LANG_TEXT = { zh: "中文", ja: "日文", en: "英文" } as const;
const LANG_MSG = { zh: msg("中文"), ja: msg("日文"), en: msg("英文") } as const;

/** 一条已有条目的简述（确认卡上「要删的」写它；最多 200 字） */
function entryBrief(t: ObjectTypeDef, r: Record<string, unknown>): string {
  return t.properties
    .filter((p) => !p.retired && p.name !== CONTEXT_SOURCE_PROP && !emptyVal(r[p.name]))
    .map((p) => `${p.title}：${String(shown(p, r[p.name]) ?? "")}`)
    .join("；")
    .slice(0, 200);
}

/** 「对话录入 · 10/15」：来源写清怎么来的 */
export function chatSource(): string {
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
/** 内置模板一览（给模型看：id = 显示名，常见叫法） */
const TEMPLATE_GUIDE = CONTEXT_TEMPLATES.map((t) => `${t.id} =「${translate("zh", t.title)}」（${t.synonyms.slice(0, 4).join("、")}）`).join("；");
const defineParams = Type.Object({
  template: Type.Optional(Type.String({ description: `内置模板（用户的说法接近其中一个就用它，不要自己写同一类）：${TEMPLATE_GUIDE}。用模板时其余参数都可以不写` })),
  custom: Type.Optional(Type.Boolean({ description: "自己写的一类和某个内置模板名字相近、但确实是另一类东西时写 true（例如「竞品价格」不是「竞品动态」）；默认会先退回、建议用模板" })),
  name: Type.Optional(Type.String({ description: "类型名（小写英文、下划线，例如 competitor_price）；用模板时不写" })),
  title: Type.Optional(Type.String({ description: "显示名，例如「竞品价格」" })),
  description: Type.Optional(Type.String({ description: "一句话说明这类信息是什么" })),
  usage: Type.Optional(Type.String({ description: "Kumi 什么时候用它（例如「解释转化为什么变了时，看那几天竞品有没有调价」）" })),
  kind: Type.Optional(Type.Union([Type.Literal("fact"), Type.Literal("strategy"), Type.Literal("goal"), Type.Literal("mapping")], { description: "fact 事实与事件（默认）/ strategy 策略原则 / goal 目标 / mapping 对照表" })),
  role: Type.Optional(Type.Literal("featured", { description: "featured: records which products are the featured / hero ones (any language, e.g. 이달의 주력); omit otherwise" })),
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
export type DefineArgs = Static<typeof defineParams>;

/**
 * 自己写的一类和哪个内置模板对上：strong = 类型名就是模板的名字 / id，或显示名就是模板的显示名 / 常见叫法；
 * 否则显示名、类型名里含模板的常见叫法（两个字以上）算接近。都没有返回 null
 */
export function templateFor(a: { name?: string; title?: string }): { tpl: (typeof CONTEXT_TEMPLATES)[number]; strong: boolean } | null {
  const n = String(a.name ?? "").trim().toLowerCase();
  const title = String(a.title ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const names = (t: (typeof CONTEXT_TEMPLATES)[number]) => [...(["zh", "en", "ja"] as const).map((l) => translate(l, t.title)), ...t.synonyms].map((x) => x.toLowerCase().replace(/\s+/g, ""));
  for (const t of CONTEXT_TEMPLATES) if ((n && (n === t.name || n === t.id)) || (title && names(t).includes(title))) return { tpl: t, strong: true };
  for (const t of CONTEXT_TEMPLATES) {
    const words = names(t).filter((w) => w.length >= 2);
    if (words.some((w) => (title && title.includes(w)) || (n && /^[a-z]/.test(w) && n.includes(w.replace(/[^a-z0-9]/g, "_"))))) return { tpl: t, strong: false };
  }
  return null;
}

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
    // 用户的说法接近内置模板（「策略原则」「毛利率」）：建议用模板（演示走查：自己建了 strategy、unit_economics，「毛利 ROAS」没加上）
    const tpl = templateFor(a);
    if (tpl && (tpl.strong || a.custom !== true)) {
      const tt = translate(locale, tpl.tpl.title);
      throw new CallRefused(
        tpl.strong
          ? `没出确认卡：「${a.title || a.name}」就是内置模板「${tt}」：改用 template: "${tpl.tpl.id}"（其余参数不用写${tpl.tpl.id === "unit_economics" ? "；用户说了平均毛利率就带 defaultMargin，会同时加「毛利 ROAS」" : ""}）。`
          : `没出确认卡：「${a.title || a.name}」和内置模板「${tt}」（${tpl.tpl.id}）很接近：是同一类就改用 template: "${tpl.tpl.id}"；确实是另一类东西，再调时带 custom: true。`,
      );
    }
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
      ...(a.role === "featured" ? { role: "featured" as const } : {}),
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
  entries: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: RECORD_MAX, description: "要记的条目：属性名（或显示名）→ 值；日期写 YYYY-MM-DD；单选只能写可选值（值或显示名）；不写「来源」" }),
  keepBoth: Type.Optional(Type.Boolean({ description: "已有类似条目、用户说两条都留时才写 true（默认会先退回，让你问用户要不要替换）" })),
});
type RecordArgs = Static<typeof recordParams>;

// ---------------------------------------------------------------- edit_context

const editParams = Type.Object({
  changes: Type.Array(
    Type.Object({
      id: Type.String({ description: "条目的 id：find_context 结果 entries 里的 id，或 record_context 结果里的 id" }),
      title: Type.Optional(Type.String({ description: "这一条的标题（只用来显示；确认卡上写的是这个 id 对应条目的真实标题）" })),
      set: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "改写：属性名（或显示名）→ 新值；写 null 清空（必填的不能清空）；单选只能写可选值" })),
      delete: Type.Optional(Type.Boolean({ description: "true = 删掉这一条" })),
    }),
    { minItems: 1, maxItems: RECORD_MAX },
  ),
});
type EditArgs = Static<typeof editParams>;
/** edit_context 的参数 schema（测试看 title 只用来显示、不必填） */
export const EDIT_CONTEXT_PARAMS = editParams;
type EditItem = { oid: string; type: ObjectTypeDef & { ontologyId: string }; title: string; before: Record<string, unknown>; patch: Record<string, unknown> | null };

/** 改 / 删之前核对：条目在、是背景信息、能编辑、改的值合法、确实有变化；有问题就退回（不出卡） */
async function planEdit(tc: ToolContext, a: EditArgs): Promise<EditItem[]> {
  const changes = Array.isArray(a.changes) ? a.changes.slice(0, RECORD_MAX) : [];
  if (!changes.length) throw new CallRefused("changes 是空的：至少写一条（id + set 或 delete: true）。");
  const rt = await runtimeOf(tc).catch((e) => {
    throw new CallRefused(zh(e));
  });
  const irt = await loadInstanceRuntime(tc.ctx.workspaceId);
  const items: EditItem[] = [];
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const [i, c] of changes.entries()) {
    const n = `第 ${i + 1} 条`;
    const oid = String(c?.id ?? "").trim();
    if (!oid || seen.has(oid)) {
      bad.push(oid ? `${n}和前面的 id 重复` : `${n}没写 id`);
      continue;
    }
    seen.add(oid);
    const rec = await getObject(asUser(tc.ctx), irt, oid).catch(() => null);
    const t = rec ? [...rt.types.values()].find((x) => x.name === rec._type && isContextType(x)) : undefined;
    if (!rec || !t) {
      bad.push(`${n}：找不到背景信息条目「${oid.slice(0, 60)}」（先用 find_context 查到它的 id）`);
      continue;
    }
    await assertEditable(tc, t);
    // 只核对 id（WP12 #115）：模型写的标题可能被翻译成用户的语言，不拿它比对；确认卡写这个 id 对应条目的真实标题（和 lang），选错了用户看得到
    const title = String(rec[t.titleProperty] ?? "").slice(0, 80) || t.title;
    if (c.delete === true) {
      if (c.set && Object.keys(c.set).length) bad.push(`${n}：同一条不能既改又删，选一个`);
      else items.push({ oid, type: t, title, before: rec, patch: null });
      continue;
    }
    if (t.context?.kind === "signal") {
      bad.push(`${n}：「${title}」是自动采集的外部事件，只能删（delete: true），不能改`);
      continue;
    }
    if (!c.set || !Object.keys(c.set).length) {
      bad.push(`${n}：要改就写 set（字段 → 新值），要删就写 delete: true`);
      continue;
    }
    const { value, unknown, problems } = checkEntry(t, c.set, "patch");
    if (unknown.length) bad.push(`${n}的 ${unknown.join("、")} 对不上「${t.title}」的字段（${fieldsText(t)}）`);
    problems.forEach((p) => bad.push(`${n}：${p}`));
    const patch = Object.fromEntries(Object.entries(value).filter(([k, v]) => JSON.stringify(emptyVal(v) ? null : v) !== JSON.stringify(emptyVal(rec[k]) ? null : rec[k])));
    if (!unknown.length && !problems.length && !Object.keys(patch).length) bad.push(`${n}：「${title}」和现在一样，没有要改的`);
    else items.push({ oid, type: t, title, before: rec, patch });
  }
  if (bad.length) throw new CallRefused(`没出确认卡：${bad.join("；")}。按原因改好再调。`);
  return items;
}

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

export async function integrationOf(ctx: Context, ref: string): Promise<Resource<IntegrationConfig>> {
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
  ids: Type.Optional(Type.Array(Type.String({ maxLength: 80 }), { maxItems: 20, description: "条目 id（之前 find_context / record_context 结果里的）：这几条总会返回，不受期间和对象限制。要找的是之前见过的条目时用它，比关键词准" })),
  keywords: Type.Optional(Type.Array(Type.String({ maxLength: 60 }), { maxItems: 20, description: "其他关键词：品牌、品类、热点词。用英文或条目原文的写法（条目是什么语言录的就用那种语言），可以几种写法一起给；只用来排序，对不上的条目照样返回" })),
  about: Type.Optional(Type.String({ description: "用户的原话：只用来排序，不会过滤掉条目" })),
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

/**
 * 新加一类背景信息并尽量直接生效（define_context_type 确认后、学一下第一次写某一类时共用）：只新增的类型自动应用；
 * 带新指标时能发布的人确认即评审通过，否则进草稿待评审（pendingNote 写原因）。
 */
export async function defineContextType(t: ToolContext, p: DefineArgs): Promise<{ type: ObjectTypeDef; published: boolean; pendingNote: string }> {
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
  return { type, published, pendingNote };
}

/** 查到的条目里有学一下学来的：记成出处「学到的」（同一条只记一次） */
async function noteLearned(t: ToolContext, oids: string[]): Promise<void> {
  const { learnedByOids } = await import("../../learn/service.ts");
  const hits = await learnedByOids(t.ctx.workspaceId, oids);
  if (!hits.size) return;
  const { noteSources } = await import("../../engine/sources.ts");
  const seen = new Set<string>();
  const refs = [...hits.values()]
    .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .map((r) => ({ kind: "learned" as const, id: r.id, name: r.title.slice(0, 60), learn: { kind: r.kind, source: r.sourceName, ...(r.sourceAssetId ? { assetId: r.sourceAssetId } : {}), quote: r.quote.slice(0, 200), ...(r.paragraph != null ? { paragraph: Number(r.paragraph) } : {}), at: Number(r.createdAt) } }));
  noteSources(t, refs);
}

/** 这次运行看得到的本体里按内置模板建的那一类背景信息（学一下按模板找「策略与原则」等）；没有为 null */
export function contextTypeByTemplate(rt: OntologyRuntime, templateId: string): (ObjectTypeDef & { ontologyId: string }) | null {
  const tpl = contextTemplateOf(templateId);
  const all = [...rt.types.values()].filter((t) => isContextType(t));
  return all.find((t) => t.context?.template === templateId) ?? (tpl ? (all.find((t) => t.name === tpl.name) ?? null) : null);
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
      "和外部事件（天气、节假日、新闻 / X 热点、地区事件，带出处链接）。按期间（团队条目往前多看 14 天）、提到的对象（广告活动会展开成它的主推商品和品类）、地区（region）找相关条目，关键词和用户原话只用来排先后（不会过滤掉条目）；" +
      "附带这些活动主推商品现在的库存、进行中目标的实际值 / 达成率 / 差距、要遵守的策略，以及期间里的大促时段；weather: true 时附这个地区每天的天气（实时查）。" +
      "用户问「为什么」（ROAS / 转化 / 花费为什么变了，「上周东京为什么转化低」）、「该怎么调」「离目标还差多少」时，先用 compute_metric 算出数，再用同一段期间调它。回答里引用条目时照 cite 写（含来源、日期、出处链接）；外部事件只说「可能有关」；没有相关条目就说没有记录，不推测、不编。" +
      "结果里每条带 id（改写、删除用 edit_context）；types 里写了单选字段的可选值；possibleDuplicates 是可能重复的条目。",
    parameters: findParams,
    executionMode: "sequential",
    async execute(_id: string, p: FindArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      const rt = await runtimeOf(t);
      const period = contextPeriod(rt, p.period as never);
      const r = await findContext(asUser(t.ctx), rt, { ...(period ? { period } : {}), ...(p.objects?.length ? { objects: p.objects } : {}), ...(p.ids?.length ? { ids: p.ids } : {}), ...(p.keywords?.length ? { keywords: p.keywords } : {}), ...(p.about ? { about: p.about } : {}), ...(p.types?.length ? { types: p.types } : {}), ...(p.region?.trim() ? { region: p.region.trim() } : {}), ...(p.kinds?.length ? { kinds: p.kinds } : {}) }, { signal: context?.abortSignal });
      const strategies = r.entries.filter((e) => e.kind === "strategy");
      // 学一下学来的条目：回答上方「用到：」记一条「学到的」（设计 docs/superpowers/specs/2026-10-26-l-design.md §5）
      await noteLearned(t, r.entries.filter((e) => !e.external).map((e) => e.id)).catch(() => {});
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
        entries: r.entries.map((e) => ({ id: e.id, type: e.typeTitle, kind: e.kind, title: e.title, ...(e.lang ? { lang: e.lang } : {}), fields: e.fields, ...(e.time ? { time: e.time } : {}), ...(e.relates ? { relates: e.relates } : {}), ...(e.source.url ? { source: { name: e.source.label, url: e.source.url } } : {}), ...(e.external ? { external: true } : {}), why: e.why, cite: e.cite })),
        ...extras,
        ...(external ? { untrusted: UNTRUSTED_NOTE } : {}),
        ...(r.goals.length ? { goals: r.goals.map(goalLine) } : {}),
        ...(r.stockNotes.length ? { stock: r.stockNotes, stockThreshold: r.stock?.threshold } : {}),
        // 单选字段的可选值（record_context / edit_context 只能写这些值，演示走查：「方向」填了「越高越好」）
        types: r.types.map((x) => {
          const def = rt.types.get(x.name);
          const options = def && x.kind !== "signal" ? Object.fromEntries(fieldGuide(def).filter((f) => f.options).map((f) => [f.title, f.options!])) : {};
          // entries = 这一类全部条数，returned = 这次返回的；没返回的写清原因（演示复测：写着 2 条只返回 1 条，模型断定没有另一条）
          const why = [
            ...(x.outside?.n ? [`${x.outside.n} 条不在这个时间段：${x.outside.samples.join("、")}${x.outside.n > x.outside.samples.length ? " 等" : ""}`] : []),
            ...(x.unrelated ? [`${x.unrelated} 条和问到的对象无关`] : []),
            ...(x.overLimit ? [`${x.overLimit} 条超出一次最多 ${CONTEXT_ENTRIES_MAX} 条，没列出`] : []),
          ];
          const rest = x.count - x.returned;
          const notReturned = rest > 0 ? (why.length ? why.join("；") : `${rest} 条不在这个时间段 / 地区，或和问到的对象无关`) : "";
          return { type: x.title, kind: x.kind, entries: x.count, returned: x.returned, ...(notReturned ? { notReturned } : {}), usage: x.usage, ...(Object.keys(options).length ? { options } : {}) };
        }),
        ...(r.duplicates.length ? { possibleDuplicates: r.duplicates.map((d) => ({ type: d.typeTitle, why: d.why, entries: d.entries })) } : {}),
        ...(r.errors.length ? { errors: r.errors } : {}),
        answerNotes: [
          "引用背景信息时照 cite 原样写（「…」（类别，日期；来源：…）），不改日期、不补没写的细节；没有命中的类别就说「没有这段时间的记录」。",
          "解释原因时把「数据显示」（compute_metric 算出的）和「可能的原因」（这里的条目、库存）分开写；条目只说明同时发生了什么，不要说成已经证实的因果。",
          ...(r.stockNotes.length ? ["The featured product is out of stock / low on stock: point this out in your answer (still spending with nothing in stock) and suggest restocking or pausing the related campaign first (if the user asked to pause, call the pause action: its confirmation card is the user's confirmation)."] : []),
          ...(r.goals.length ? ["目标对比照 goals 里的实际值、达成率和差距写，不要自己重算。"] : []),
          ...(r.duplicates.length
            ? ["The entries in possibleDuplicates may be duplicates (same type, same period, same link, or the Chinese and Japanese versions of one entry): in your answer cite only one of them for the same thing, don't treat them as two; and tell the user and ask whether to delete the extra ones (after the user agrees, delete them with edit_context; the confirmation card lists the entries to delete)."]
            : []),
          "types 里 entries 是这一类的全部条数、returned 是这次返回的条数，notReturned 写了没返回的是哪些、为什么：没返回不等于没有（例如「这段时间之外还有一条 10/20 起的档期」），要说有没有某一条时先看它，需要的话换期间或不带期间再查。",
          "只引用这里的条目、工具结果和用户在对话里说过的话；没有依据的事（门店在哪、之前定过什么规矩、哪几条天气）不要说。",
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
      "新加一类背景信息（用户说「以后把 X 也记进来」「这类信息也要考虑」时用）。先看内置模板，用户的说法接近其中一个就用 template（不要自己写同名的一类；「毛利 ROAS」只有用 unit_economics 模板并带 defaultMargin 才会加）：" +
      TEMPLATE_GUIDE +
      "。别的（竞品价格、KOL 合作、门店活动、客服投诉热点……）自己写 name、title、description、usage（Kumi 什么时候用它）、fields、时间字段（timeFrom / timeTo）、关联（relates：哪个字段写的是商品 / 广告活动）、录入方式（feeds）、谁维护（maintainer）。" +
      "要用户确认（确认卡是本体变更清单），建在公共本体里、确认后马上能记。字段一律不放个人信息（手机号、邮箱、顾客姓名）。建好后告诉用户三种录入方式：在对话里说、上传表格、从 Google Sheets 同步。",
    parameters: defineParams,
    executionMode: "sequential",
    async execute(id: string, p: DefineArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      const { type, published, pendingNote } = await defineContextType(t, p);
      void id;
      return kit.textResult({
        // 字段带必填与单选的可选值：之后 record_context 只能写这些值
        type: { name: type.name, title: type.title, kind: type.context!.kind, usage: type.context!.usage, fields: fieldGuide(type) },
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
    const checked = entries.map((e, i) => {
      const r = checkEntry(t, e, "insert");
      if (r.unknown.length) bad.push(`第 ${i + 1} 条的 ${r.unknown.join("、")}`);
      r.problems.forEach((x) => bad.push(`第 ${i + 1} 条${x.startsWith("缺") ? "" : "："}${x}`));
      for (const p of t.properties.filter((x) => !x.retired && x.name !== CONTEXT_SOURCE_PROP))
        if (!emptyVal(r.value[p.name])) rows.push({ label: `${entries.length > 1 ? `#${i + 1} · ` : ""}${p.title}`.slice(0, 80), before: null, after: shown(p, r.value[p.name]) });
      return r.value;
    });
    if (bad.length) throw new CallRefused(`没出确认卡：${bad.join("；")}。「${t.title}」的字段是 ${fieldsText(t)}；按字段改好再调。`);
    // 已有类似条目（同一时间段、同一关联……）：先问用户要不要替换，不悄悄并存（演示走查：中日两版并存，被重复引用）
    if (a.keepBoth !== true) {
      const { rows: existing } = await rowsOf(asUser(tc.ctx), rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const dup: string[] = [];
      checked.forEach((v, i) => {
        for (const s of similarTo(t, existing, v)) dup.push(`第 ${i + 1} 条和已有的「${String(s.row[t.titleProperty] ?? "").slice(0, 60)}」（id ${String(s.row._oid)}；${SIMILAR_TEXT[s.reason]}）`);
      });
      if (dup.length)
        throw new CallRefused(
          `没出确认卡：已有类似条目——${dup.slice(0, 5).join("；")}。先问用户「已有类似条目，要替换吗」：要替换就用 edit_context 改那一条（或删掉它再记）；用户说两条都留，再调 record_context 并带 keepBoth: true。`,
        );
    }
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
      "要用户确认（确认卡列出每一条要记的字段）。键写属性名或显示名，日期写 YYYY-MM-DD，单选只能写可选值（可选值见 find_context 结果 types 里的 fields，或退回说明里的「可选：…」），不写「来源」（自动记成对话录入）。" +
      "出卡前按字段定义检查，不合法、或已有类似条目（同一时间段、同一关联）时不出卡、退回原因。一次最多 20 条，更多的请用户上传表格。改写、删除已有的条目用 edit_context，不要再记一条。没有合适的一类时先 define_context_type。",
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
        const { value } = checkEntry(ty, e, "insert");
        try {
          const r = await insertObject(asUser(t.ctx), irt, ty.name, { ...value, [CONTEXT_SOURCE_PROP]: chatSource() });
          done.push({ id: String(r.object._oid), title: String(value[ty.titleProperty] ?? "") });
        } catch (err) {
          errors.push(`第 ${i + 1} 条：${zh(err)}`);
        }
      }
      return kit.textResult({ type: ty.title, recorded: done.length, entries: done, ...(errors.length ? { errors } : {}), note: `记进了「${ty.title}」${done.length} 条（来源：对话录入）。之后解释原因、给建议时会按时间和关联引用它们；要改、要删用 edit_context（带上面的 id）。` });
    },
  } as unknown as KumiTool<ToolContext>);

  // —— edit_context ——
  tc.approvalPolicy.set("edit_context", () => true);
  kit.markIdempotent(tc, "edit_context", false);
  tc.previews.set("edit_context", async (raw: unknown): Promise<PreviewView> => {
    const items = await planEdit(tc, (raw ?? {}) as EditArgs).catch((e) => {
      throw e instanceof CallRefused ? e : new CallRefused(zh(e));
    });
    const multi = items.length > 1;
    const rows: { label: string; before: string | number | null; after: string | number | null }[] = [];
    for (const [i, it] of items.entries()) {
      const head = `${multi ? `#${i + 1} · ` : ""}「${it.title}」`;
      if (!it.patch) {
        // 要删的条目：改前写这条的内容，改后空着
        // 标出语言：中日两版的标题不一样也容易看错，卡上写明删的是哪一版
        const lang = textLang(entryText(it.type, it.before));
        rows.push({ label: `${head}${lang && lang !== "mixed" ? `（${translate(localeOf(tc), LANG_MSG[lang])}）` : ""} · ${translate(localeOf(tc), msg("删除"))}`.slice(0, 80), before: entryBrief(it.type, it.before), after: null });
        continue;
      }
      for (const [k, v] of Object.entries(it.patch)) {
        const p = it.type.properties.find((x) => x.name === k);
        rows.push({ label: `${head} · ${p?.title ?? k}`.slice(0, 80), before: shown(p, it.before[k]), after: emptyVal(v) ? null : shown(p, v) });
      }
    }
    const deletes = items.filter((x) => !x.patch);
    const types = [...new Set(items.map((x) => x.type.title))];
    return {
      component: "diff",
      data: {
        rows: rows.slice(0, 60),
        ontologyAction: {
          name: "edit_context",
          title: CONTEXT_TOOL_LABELS.edit_context,
          op: deletes.length === items.length ? "delete" : "update",
          typeTitle: types.join("、"),
          object: items.length === 1 ? { _oid: items[0].oid, title: items[0].title } : null,
          linksAdded: [],
          linksRemoved: [],
          warnings: deletes.length && items.length > 1 ? [{ message: msg("会删除 {n} 条：{titles}"), params: { n: deletes.length, titles: deletes.map((d) => `「${d.title}」`).join("、") } }] : [],
        },
      },
      impact: [],
      editable: [],
      schema: editParams as unknown as Record<string, unknown>,
      fields: {},
      warnings: [],
    };
  });
  tools.push({
    name: "edit_context",
    label: CONTEXT_TOOL_LABELS.edit_context,
    description:
      "改写或删除已有的背景信息条目（用户说「把本月主推改成…」「那条记错了，删掉」「这两条重复了，留中文那条」时用）：changes 每一项写条目的 id（find_context 结果 entries 里的 id、record_context 结果里的 id），" +
      "改写写 set（字段 → 新值，null 清空），删除写 delete: true；一次最多 20 条。要用户确认：确认卡写清每一条改前、改后，以及要删的条目。出卡前按字段定义检查（可选值、类型、必填），不合法不出卡、退回原因。" +
      "不知道 id 时先用 find_context 查；确认卡写的是 id 对应条目的真实标题，所以 id 一定要选对。删除前先核对：find_context 结果里这条的 title、lang（zh 中文 / ja 日文；mixed 是片假名商品名加汉字、分不出来，要看 fields 里的文字）和 fields 确实是用户要删的那一条（例如「删日文版」就选 lang 是 ja 的）。不要为了「改」再用 record_context 记一条新的。",
    parameters: editParams,
    executionMode: "sequential",
    async execute(_id: string, p: EditArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (await isEvalSession(t)) fail(403, "评估运行：写操作不执行。不要重试，直接说明你本来要做什么。");
      let items: EditItem[];
      try {
        items = await planEdit(t, p);
      } catch (e) {
        // i18n-ignore：给模型看的工具错误
        throw new Error(e instanceof CallRefused ? e.message : zh(e));
      }
      const irt = await loadInstanceRuntime(t.ctx.workspaceId);
      const updated: string[] = [];
      const deleted: string[] = [];
      const errors: string[] = [];
      for (const [i, it] of items.entries()) {
        try {
          if (!it.patch) {
            if (await deleteObject(asUser(t.ctx), irt, it.oid, "user")) deleted.push(it.title);
            else errors.push(`第 ${i + 1} 条：「${it.title}」已经被删了`);
          } else {
            const patch = Object.fromEntries(Object.entries(it.patch).map(([k, v]) => [k, emptyVal(v) ? null : v]));
            await updateObject(asUser(t.ctx), irt, it.oid, patch);
            updated.push(it.title);
          }
        } catch (err) {
          errors.push(`第 ${i + 1} 条：${zh(err)}`);
        }
      }
      return kit.textResult({ updated, deleted, ...(errors.length ? { errors } : {}), note: `改了 ${updated.length} 条、删了 ${deleted.length} 条。照这里的结果告诉用户，不要说成别的。` });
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
