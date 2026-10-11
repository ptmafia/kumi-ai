/**
 * 本体的「人话」（计划 §F.1，M1-13 人可读性；node 测试直接加载）：把定义里的结构翻成不懂技术的人也读得懂的句子。
 * 全部是确定性的纯函数：同一份定义永远得到同一句话，不调模型。
 * - 关系：「一个营销活动包含多个广告活动」「按广告活动的平台、活动 ID 自动对应」；连线上的短句「包含多个」；
 * - 指标：公式句「ROAS（平台口径）= 转化价值（平台自报）÷ 花费」、数据来自哪些平台、可以按什么分组；
 * - 约束：先认常见形态（比较、count(link…)、日期先后、非空、取值范围、取值列表），认不出来回退到定义里的说明；违反会怎样另起一句；
 * - 类型：一句话说明、属于哪一组数据来源（广告平台 / 店铺 / 分析工具 / 团队维护）；
 * - 概览：几句业务摘要、3–5 个「可以问的问题」。
 * 关系名（title）的约定：是动词短语，读作「{起点} {title} {终点}」（包含、属于）。
 *
 * 句子里夹着用户写的名字：返回 Phrase（源文案 + 参数），界面用 <Say> 渲染（名字标成用户内容），纯文本用 say()。
 * 中文、日文里，半角英数和汉字假名相邻时补一个半角空格（copy-style 第 9 条）。
 */
import { joinList, locale, localeTag, t, type Locale } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { tryParseExpr, type Expr } from "../../../shared/ontology/expr.ts";
import { PLATFORM_LABELS } from "../../../shared/ontology/labels.ts";
import { sourcePlatform } from "../../../shared/ontology/standard-actions.ts";
import { isMetricReuse, type ConstraintDef, type GuidanceDef, type LinkDef, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyDef, type Platform, type PropertyDef } from "../../../shared/ontology/types.ts";
import { dimensionLabel, measureOf } from "./metricsModel";

// ── 句子：源文案 + 参数 ──

export type Phrase = { source: string; params: Record<string, string | number> };
const P = (source: string, params: Record<string, string | number> = {}): Phrase => ({ source, params });

const CJK = /[぀-ヿ㐀-鿿豈-﫿]/;
const LATIN = /[A-Za-z0-9]/;

/** 一句话拆成段：译好的模板文字与参数（参数 user=true）；中日文里半角英数与汉字假名相邻时补空格 */
export function phraseParts(p: Phrase): { text: string; user: boolean }[] {
  const marks: Record<string, string> = {};
  for (const k of Object.keys(p.params)) marks[k] = `\u0000${k}\u0000`;
  const raw = t(p.source, marks).split("\u0000");
  const parts = raw.map((s, i) => (i % 2 === 1 ? { text: String(p.params[s] ?? ""), user: true } : { text: s, user: false })).filter((x) => x.text !== "");
  if (locale() === "en") return parts;
  for (let i = 1; i < parts.length; i++) {
    const a = parts[i - 1].text;
    const b = parts[i].text;
    const x = a.at(-1) ?? "";
    const y = b[0] ?? "";
    if ((CJK.test(x) && LATIN.test(y)) || (LATIN.test(x) && CJK.test(y))) {
      if (parts[i].user) parts[i - 1] = { ...parts[i - 1], text: a + " " };
      else parts[i] = { ...parts[i], text: " " + b };
    }
  }
  return parts;
}

/** 一句话的纯文本 */
export const say = (p: Phrase): string => phraseParts(p).map((x) => x.text).join("");

/** 用户写的名字，取不到时用标识 */
type Titles = { type: (name: string) => string };
const titleOfType = (def: OntologyDef, core: OntologyDef | null) => (name: string) => def.types.find((x) => x.name === name)?.title || core?.types.find((x) => x.name === name)?.title || name;
const typeDefOf = (def: OntologyDef, core: OntologyDef | null, name: string): ObjectTypeDef | null => def.types.find((x) => x.name === name) ?? core?.types.find((x) => x.name === name) ?? null;

const fmtNum = (n: number) => new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 6 }).format(n);

// ── 关系 ──

const isEvent = (ty: { kind?: ObjectTypeDef["kind"] } | null | undefined) => ty?.kind === "event";

/**
 * 关系写成一句话（关系名是动词短语）：
 * 一对多「一个营销活动包含多个广告活动」；多对一 / 一对一「每条每日广告花费属于一个广告活动」；多对多「一个 A 可以 {title} 多个 B」。
 * 事件类（每日花费、订单）用「条」，其余用「个」。没写关系名时用「对应」。
 */
export function linkSentence(l: Pick<LinkDef, "title" | "cardinality">, from: { title: string; kind?: ObjectTypeDef["kind"] }, to: { title: string; kind?: ObjectTypeDef["kind"] }, lang: Locale = locale()): Phrase {
  const verb = linkVerb(l, lang);
  if (verb === null) {
    // 英文里关系名是中日文：不拼进英文模板，按基数写不带关系名的句子
    const p = { from: from.title, to: to.title };
    switch (l.cardinality) {
      case "one_to_many":
        return P(msg("link::每个{from}有多个{to}"), p);
      case "many_to_many":
        return P(msg("link::一个{from}可以关联多个{to}，反过来也一样"), p);
      case "one_to_one":
        return P(msg("link::每个{from}对应一个{to}"), p);
      default:
        return P(msg("link::每个{from}属于一个{to}"), p);
    }
  }
  const params = { from: from.title, verb, to: to.title };
  const fe = isEvent(from);
  const te = isEvent(to);
  switch (l.cardinality) {
    case "one_to_many":
      return fe ? (te ? P(msg("一条{from}{verb}多条{to}"), params) : P(msg("一条{from}{verb}多个{to}"), params)) : te ? P(msg("一个{from}{verb}多条{to}"), params) : P(msg("一个{from}{verb}多个{to}"), params);
    case "many_to_many":
      return fe ? P(msg("一条{from}可以{verb}多个{to}，反过来也一样"), params) : P(msg("一个{from}可以{verb}多个{to}，反过来也一样"), params);
    default:
      return fe ? (te ? P(msg("每条{from}{verb}一条{to}"), params) : P(msg("每条{from}{verb}一个{to}"), params)) : te ? P(msg("每个{from}{verb}一条{to}"), params) : P(msg("每个{from}{verb}一个{to}"), params);
  }
}

/**
 * 关系名（动词短语）能不能拼进这个语言的句子：没写时用「对应」；英文界面里关系名含中日文时返回 null——
 * 用户写的中文动词不拼进英文模板（不出「包含 many」），改用按基数的英文说法（has many / belongs to one）。
 */
export function linkVerb(l: Pick<LinkDef, "title">, lang: Locale = locale()): string | null {
  const v = l.title?.trim();
  if (!v) return t("对应");
  return lang === "en" && CJK.test(v) ? null : v;
}

/** 连线上的短句：「包含多个」「属于一个」；英文里关系名是中文时「has many」「belongs to one」 */
export function linkShort(l: Pick<LinkDef, "title" | "cardinality">, lang: Locale = locale()): Phrase {
  const verb = linkVerb(l, lang);
  if (verb === null) {
    switch (l.cardinality) {
      case "one_to_many":
        return P(msg("link::有多个"));
      case "many_to_many":
        return P(msg("link::关联多个"));
      case "one_to_one":
        return P(msg("link::对应一个"));
      default:
        return P(msg("link::属于一个"));
    }
  }
  return l.cardinality === "one_to_many" || l.cardinality === "many_to_many" ? P(msg("{verb}多个"), { verb }) : P(msg("{verb}一个"), { verb });
}

/** 两端的类型（标题与类别），找不到时用标识 */
export function linkEnds(l: Pick<LinkDef, "from" | "to">, def: OntologyDef, core: OntologyDef | null, typeTitle?: (name: string) => string) {
  const end = (name: string) => {
    const ty = typeDefOf(def, core, name);
    return { title: ty?.title || typeTitle?.(name) || name, kind: ty?.kind };
  };
  return { from: end(l.from), to: end(l.to) };
}

/** 关系怎么来的：按外键「按广告活动的平台、活动 ID 自动对应」；人工「在 Kumi 里手动关联」；ID 映射「按标识规则匹配（还没启用）」 */
export function linkBasisSentence(l: Pick<LinkDef, "basis" | "foreignKey" | "to">, def: OntologyDef, core: OntologyDef | null): Phrase {
  if (l.basis === "manual") return P(msg("在 Kumi 里手动关联：打开一个对象，用「添加关联」连起来"));
  if (l.basis === "id_rule") return P(msg("按标识规则匹配（规则已保存，还没启用）"));
  const to = typeDefOf(def, core, l.to);
  const keys = (l.foreignKey?.to ?? []).map((k) => to?.properties.find((p) => p.name === k)?.title || k);
  return keys.length ? P(msg("按{type}的{keys}自动对应，不用手动维护"), { type: to?.title || l.to, keys: joinList(keys) }) : P(msg("按两边的编号自动对应，不用手动维护"));
}

// ── 数据来源 ──

export const DATA_GROUPS = ["team", "ads", "store", "analytics", "other"] as const;
export type DataGroup = (typeof DATA_GROUPS)[number];

const PLATFORM_GROUP: Record<Platform, DataGroup> = { meta: "ads", google_ads: "ads", shopify: "store", ga4: "analytics", hubspot: "other", unknown: "other" };

export const DATA_GROUP_LABEL: Record<DataGroup, string> = {
  team: t("data-group::团队维护"),
  ads: t("data-group::来自广告平台"),
  store: t("data-group::来自店铺"),
  analytics: t("data-group::来自分析工具"),
  other: t("data-group::来自其他系统"),
};

/** 来源的显示名：标准平台用平台名（Meta、Google Ads），认不出来用集成标识 */
export const sourceName = (s: { integration: string; pack?: { platform: Platform } }) => PLATFORM_LABELS[sourcePlatform(s)] || s.integration;

/** 类型的来源平台（显示名，去重、按出现顺序） */
export const typePlatforms = (ty: Pick<ObjectTypeDef, "sources">) => [...new Set((ty.sources ?? []).map(sourceName))];

/** 类型属于哪一组数据：人工维护 → 团队维护；来源按第一个来源的平台归组 */
export function dataGroupOf(ty: Pick<ObjectTypeDef, "origin" | "sources">): DataGroup {
  if (ty.origin === "native") return "team";
  const first = ty.sources?.[0];
  return first ? PLATFORM_GROUP[sourcePlatform(first)] : "other";
}

/** 类型的一句话：作者写了说明就用说明，否则「每日广告花费来自 Meta、Google Ads，每次实时查询」「营销活动由团队在 Kumi 里维护」 */
export function typeSentence(ty: Pick<ObjectTypeDef, "title" | "name" | "origin" | "sources" | "description">): Phrase {
  if (ty.description?.trim()) return P("{text}", { text: ty.description.trim() });
  const title = ty.title || ty.name;
  if (ty.origin === "native") return P(msg("{type}由团队在 Kumi 里维护"), { type: title });
  const ps = typePlatforms(ty);
  return ps.length ? P(msg("{type}来自 {platforms}，每次实时查询"), { type: title, platforms: joinList(ps) }) : P(msg("{type}来自外部系统，还没有配置来源"), { type: title });
}

// ── 指标 ──

/** 度量的一句话：「每日广告花费的花费合计」「订单的数量，不含测试订单」 */
export function measureSentence(ms: MeasureDef, def: OntologyDef, core: OntologyDef | null): string {
  const ty = typeDefOf(def, core, ms.on);
  const type = ty?.title || ms.on;
  const prop = ms.property ? ty?.properties.find((p) => p.name === ms.property)?.title || ms.property : "";
  const base: Phrase =
    ms.agg === "count"
      ? P(msg("{type}的数量"), { type })
      : ms.agg === "count_distinct"
        ? P(msg("{type}里不同{prop}的个数"), { type, prop })
        : ms.agg === "avg"
          ? P(msg("{type}的{prop}平均值"), { type, prop })
          : ms.agg === "min"
            ? P(msg("{type}的{prop}最小值"), { type, prop })
            : ms.agg === "max"
              ? P(msg("{type}的{prop}最大值"), { type, prop })
              : P(msg("{type}的{prop}合计"), { type, prop });
  const filter = ms.filter ? filterClause(ms.filter, ty) : null;
  return filter ? say(P(msg("{base}，{filter}"), { base: say(base), filter })) : say(base);
}

/** 度量过滤写成一句：布尔属性为假「不含测试订单」；其余「只算下单次数至少为 2 的」；认不出来「只算满足条件的」 */
function filterClause(src: string, ty: ObjectTypeDef | null): string {
  const parsed = tryParseExpr(src);
  if (!("expr" in parsed)) return t("只算满足条件的");
  const e = parsed.expr;
  const negBool = (x: Expr): string | null => {
    const prop = propOf(x, ty);
    if (prop && prop.type === "boolean") return prop.title || prop.name;
    return null;
  };
  if (e.k === "un" && e.op === "!") {
    const p = negBool(e.x);
    if (p) return say(P(msg("不含{prop}"), { prop: p }));
  }
  if (e.k === "bin" && e.op === "==" && e.r.k === "lit" && e.r.v === false) {
    const p = negBool(e.l);
    if (p) return say(P(msg("不含{prop}"), { prop: p }));
  }
  const cond = condText(e, ty);
  return cond ? say(P(msg("只算{cond}的"), { cond })) : t("只算满足条件的");
}

/** 指标的公式句：「ROAS（平台口径）= 转化价值（平台自报）÷ 花费」；简单指标「花费 = 每日广告花费的花费合计」；派生指标把指标名换成标题 */
export function metricFormula(m: MetricDef, def: OntologyDef, core: OntologyDef | null): Phrase {
  const title = m.title || m.name;
  if (m.type === "ratio") {
    const num = measureOf(def, core, m.numerator);
    const den = measureOf(def, core, m.denominator);
    const parts = { title, numerator: num?.title || m.numerator || "?", denominator: den?.title || m.denominator || "?" };
    // 乘数（每千次 × 1000）写进公式句，确认卡、指标页一眼看得出（真实模型走查 10 严重 1）
    if (m.multiplier) return P(msg("{title} = {numerator} ÷ {denominator} × {multiplier}"), { ...parts, multiplier: m.multiplier.toLocaleString("en-US") });
    return P(msg("{title} = {numerator} ÷ {denominator}"), parts);
  }
  if (m.type === "derived") {
    const metrics = [...def.metrics, ...(core?.metrics ?? [])].filter((x) => !isMetricReuse(x)) as MetricDef[];
    const expr = (m.expr ?? "")
      .replace(/[A-Za-z_][A-Za-z0-9_.]*/g, (n) => metrics.find((x) => x.name === n)?.title || n)
      .replace(/\s*\/\s*/g, " ÷ ")
      .replace(/\s*\*\s*/g, " × ")
      .replace(/\s+-\s+/g, " − ");
    return P(msg("{title} = {expr}"), { title, expr });
  }
  const ms = measureOf(def, core, m.measure);
  return P(msg("{title} = {expr}"), { title, expr: ms ? measureSentence(ms, def, core) : m.measure || "?" });
}

/** 指标用到的度量（分子、分母或唯一的度量） */
const metricMeasureNames = (m: MetricDef) => (m.type === "ratio" ? [m.numerator, m.denominator] : m.type === "simple" ? [m.measure] : []).filter((x): x is string => !!x);

/** 指标用到的对象类型（按度量所在的类型；派生指标按它引用的指标） */
export function metricTypes(m: MetricDef, def: OntologyDef, core: OntologyDef | null, seen = new Set<string>()): string[] {
  if (seen.has(m.name)) return [];
  seen.add(m.name);
  if (m.type === "derived") {
    const metrics = [...def.metrics, ...(core?.metrics ?? [])].filter((x) => !isMetricReuse(x)) as MetricDef[];
    const refs = (m.expr ?? "").match(/[A-Za-z_][A-Za-z0-9_.]*/g) ?? [];
    return [...new Set(refs.flatMap((n) => metrics.filter((x) => x.name === n).flatMap((x) => metricTypes(x, def, core, seen))))];
  }
  return [...new Set(metricMeasureNames(m).map((n) => measureOf(def, core, n)?.on).filter((x): x is string => !!x))];
}

/** 指标的数据从哪来：「数据来自 Meta、Google Ads」；人工维护的「数据由团队在 Kumi 里维护」；两种都有时写在一起 */
export function metricSources(m: MetricDef, def: OntologyDef, core: OntologyDef | null): Phrase {
  const types = metricTypes(m, def, core).map((n) => typeDefOf(def, core, n)).filter((x): x is ObjectTypeDef => !!x);
  const platforms = [...new Set(types.flatMap((ty) => (ty.origin === "source" ? typePlatforms(ty) : [])))];
  const team = types.some((ty) => ty.origin === "native");
  if (platforms.length && team) return P(msg("数据来自 {platforms}，以及团队在 Kumi 里维护的数据"), { platforms: joinList(platforms) });
  if (platforms.length) return P(msg("数据来自 {platforms}"), { platforms: joinList(platforms) });
  if (team) return P(msg("数据由团队在 Kumi 里维护"));
  return P(msg("还没有数据来源"));
}

/** 可以按什么分组：「可以按平台、广告活动、营销活动、日期分组」；没有维度时「不能分组，只看合计」 */
export function metricGroupBy(m: MetricDef, def: OntologyDef, core: OntologyDef | null): Phrase {
  const dims = (m.dimensions ?? []).map((d) => dimensionLabel(def, core, m, d));
  return dims.length ? P(msg("可以按{dims}分组"), { dims: joinList(dims) }) : P(msg("不能分组，只看合计"));
}

// ── 约束 ──

/** 属性节点（裸名或 this.x）→ 属性定义 */
function propOf(e: Expr, ty: Pick<ObjectTypeDef, "properties"> | null): PropertyDef | null {
  const name = e.k === "prop" ? e.name : e.k === "ref" && e.root === "this" ? e.name : null;
  if (!name) return null;
  return ty?.properties.find((p) => p.name === name) ?? { name, title: name, type: "text" };
}
const isDateProp = (p: PropertyDef | null) => p?.type === "date" || p?.type === "datetime";
const litText = (e: Expr, p: PropertyDef | null): string | null => {
  if (e.k === "un" && e.op === "-" && e.x.k === "lit" && typeof e.x.v === "number") return fmtNum(-e.x.v);
  if (e.k !== "lit" || e.v === null) return null;
  if (typeof e.v === "number") return fmtNum(e.v);
  if (typeof e.v === "boolean") return e.v ? t("是") : t("否");
  return p?.options?.find((o) => o.value === e.v)?.label || String(e.v);
};
const isNull = (e: Expr) => e.k === "lit" && e.v === null;
const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" };

/** 一个比较（属性 与 值 / 属性）写成条件短句：用于度量过滤（「下单次数至少为 2」） */
function condText(e: Expr, ty: ObjectTypeDef | null): string | null {
  if (e.k === "bin" && (e.op === "&&" || e.op === "||")) {
    const a = condText(e.l, ty);
    const b = condText(e.r, ty);
    if (!a || !b) return null;
    return say(e.op === "&&" ? P(msg("{a}并且{b}"), { a, b }) : P(msg("{a}或者{b}"), { a, b }));
  }
  const bare = propOf(e, ty);
  if (bare && bare.type === "boolean") return say(P(msg("{prop}为是"), { prop: bare.title || bare.name }));
  if (e.k === "un" && e.op === "!") {
    const p = propOf(e.x, ty);
    if (p) return say(P(msg("{prop}为否"), { prop: p.title || p.name }));
  }
  if (e.k === "in") {
    const p = propOf(e.x, ty);
    const vals = e.list.map((x) => litText(x, p));
    if (p && vals.every((v): v is string => v !== null)) return say(P(msg("{prop}是 {values} 之一"), { prop: p.title || p.name, values: joinList(vals) }));
    return null;
  }
  if (e.k !== "bin" || !(e.op in FLIP)) return null;
  let l = e.l;
  let r = e.r;
  let op = e.op as string;
  if (!propOf(l, ty) && propOf(r, ty)) {
    [l, r] = [r, l];
    op = FLIP[op];
  }
  const p = propOf(l, ty);
  if (!p) return null;
  const prop = p.title || p.name;
  if (isNull(r)) return op === "==" ? say(P(msg("{prop}没填"), { prop })) : op === "!=" ? say(P(msg("{prop}已填"), { prop })) : null;
  const q = propOf(r, ty);
  const value = q ? q.title || q.name : litText(r, p);
  if (value === null) return null;
  const date = isDateProp(p) && (!!q || r.k === "lit");
  const table: Record<string, string> = date
    ? { "==": msg("{prop}是 {value}"), "!=": msg("{prop}不是 {value}"), ">": msg("{prop}晚于{value}"), ">=": msg("{prop}不早于{value}"), "<": msg("{prop}早于{value}"), "<=": msg("{prop}不晚于{value}") }
    : { "==": msg("{prop}是 {value}"), "!=": msg("{prop}不是 {value}"), ">": msg("{prop}大于 {value}"), ">=": msg("{prop}至少为 {value}"), "<": msg("{prop}小于 {value}"), "<=": msg("{prop}不超过 {value}") };
  return say(P(table[op], { prop, value }));
}

type Rule = { text: string; scoped: boolean };

/**
 * 「必须满足」的写法（约束）：把条件换成规定的口吻。scoped = 句子里已经带了类型（「一个营销活动最多…」），否则调用方在前面加「{类型}的」。
 * optional：外层是「a 为空，或者 a 满足条件」，只有比较能这样写（「结束日期如果填了，不能早于开始日期」）。
 */
function ruleText(e: Expr, on: { title: string; type: ObjectTypeDef | null }, links: (name: string) => { verb: string; peer: string } | null, optional?: string): Rule | null {
  const ty = on.type;
  const plain = (text: string): Rule => ({ text, scoped: false });
  // count(link.r) 与数字比较：「一个营销活动最多包含 50 个广告活动」
  if (!optional && e.k === "bin" && ["<", "<=", ">", ">=", "=="].includes(e.op)) {
    let l = e.l;
    let r = e.r;
    let op = e.op as string;
    if (r.k === "agg" && l.k === "lit") {
      [l, r] = [r, l];
      op = FLIP[op];
    }
    if (l.k === "agg" && l.fn === "count" && !l.cond && r.k === "lit" && typeof r.v === "number") {
      const link = links(l.link);
      if (link) {
        const n = op === "<" ? r.v - 1 : op === ">" ? r.v + 1 : r.v;
        const params = { type: on.title, verb: link.verb, n: fmtNum(n), peer: link.peer };
        if (op === "<" || op === "<=") return { text: say(P(msg("一个{type}最多{verb} {n} 个{peer}"), params)), scoped: true };
        if (op === ">" || op === ">=") return { text: say(P(msg("一个{type}至少{verb} {n} 个{peer}"), params)), scoped: true };
        return { text: say(P(msg("一个{type}正好{verb} {n} 个{peer}"), params)), scoped: true };
      }
    }
  }
  if (!optional && e.k === "agg" && e.fn === "exists" && !e.cond) {
    const link = links(e.link);
    if (link) return { text: say(P(msg("每个{type}至少要{verb}一个{peer}"), { type: on.title, verb: link.verb, peer: link.peer })), scoped: true };
  }
  // 「a 为空，或者 a 满足条件」：「结束日期如果填了，不能早于开始日期」
  if (!optional && e.k === "bin" && e.op === "||") {
    const opt = (x: Expr, y: Expr) => {
      if (x.k !== "bin" || x.op !== "==" || !isNull(x.r)) return null;
      const p = propOf(x.l, ty);
      return p ? ruleText(y, on, links, p.name) : null;
    };
    const hit = opt(e.l, e.r) ?? opt(e.r, e.l);
    if (hit) return hit;
  }
  // 取值范围：「预算要在 0 到 100,000 之间」
  if (!optional && e.k === "bin" && e.op === "&&" && e.l.k === "bin" && e.r.k === "bin") {
    const lo = e.l.op === ">=" ? e.l : e.r.op === ">=" ? e.r : null;
    const hi = e.l.op === "<=" ? e.l : e.r.op === "<=" ? e.r : null;
    if (lo && hi && lo !== hi) {
      const p = propOf(lo.l, ty);
      const q = propOf(hi.l, ty);
      const a = litText(lo.r, p);
      const b = litText(hi.r, q);
      if (p && q && p.name === q.name && a !== null && b !== null) return plain(say(P(msg("{prop}要在 {min} 到 {max} 之间"), { prop: p.title || p.name, min: a, max: b })));
    }
  }
  if (!optional && e.k === "bin" && e.op === "&&") {
    const a = ruleText(e.l, on, links);
    const b = ruleText(e.r, on, links);
    return a && b && !a.scoped && !b.scoped ? plain(say(P(msg("{a}，并且{b}"), { a: a.text, b: b.text }))) : null;
  }
  // 非空：「名称必须填写」
  if (!optional && e.k === "bin" && e.op === "!=" && isNull(e.r)) {
    const p = propOf(e.l, ty);
    if (p) return plain(say(P(msg("{prop}必须填写"), { prop: p.title || p.name })));
  }
  if (!optional && e.k === "bin" && e.op === ">" && e.l.k === "call" && e.l.fn === "len" && e.r.k === "lit" && e.r.v === 0) {
    const p = propOf(e.l.args[0], ty);
    if (p) return plain(say(P(msg("{prop}必须填写"), { prop: p.title || p.name })));
  }
  if (!optional && e.k === "in") {
    const p = propOf(e.x, ty);
    const vals = e.list.map((x) => litText(x, p));
    if (p && vals.every((v): v is string => v !== null)) return plain(say(P(msg("{prop}只能是 {values} 之一"), { prop: p.title || p.name, values: joinList(vals) })));
  }
  // 比较：「结束日期不能早于开始日期」「预算不能小于 0」
  if (e.k === "bin" && e.op in FLIP && e.op !== "==") {
    let l = e.l;
    let r = e.r;
    let op = e.op as string;
    if (!propOf(l, ty) && propOf(r, ty)) {
      [l, r] = [r, l];
      op = FLIP[op];
    }
    const p = propOf(l, ty);
    if (!p || isNull(r) || (optional && p.name !== optional)) return null;
    const prop = p.title || p.name;
    const q = propOf(r, ty);
    const value = q ? q.title || q.name : litText(r, p);
    if (value === null) return null;
    const date = isDateProp(p);
    const table: Record<string, string> = optional
      ? date
        ? { ">": msg("{prop}如果填了，要晚于{value}"), ">=": msg("{prop}如果填了，不能早于{value}"), "<": msg("{prop}如果填了，要早于{value}"), "<=": msg("{prop}如果填了，不能晚于{value}"), "!=": msg("{prop}如果填了，不能是 {value}") }
        : { ">": msg("{prop}如果填了，要大于 {value}"), ">=": msg("{prop}如果填了，不能小于 {value}"), "<": msg("{prop}如果填了，要小于 {value}"), "<=": msg("{prop}如果填了，不能超过 {value}"), "!=": msg("{prop}如果填了，不能是 {value}") }
      : date
        ? { ">": msg("{prop}要晚于{value}"), ">=": msg("{prop}不能早于{value}"), "<": msg("{prop}要早于{value}"), "<=": msg("{prop}不能晚于{value}"), "!=": msg("{prop}不能是 {value}") }
        : { ">": msg("{prop}要大于 {value}"), ">=": msg("{prop}不能小于 {value}"), "<": msg("{prop}要小于 {value}"), "<=": msg("{prop}不能超过 {value}"), "!=": msg("{prop}不能是 {value}") };
    return plain(say(P(table[op], { prop, value })));
  }
  if (!optional && e.k === "bin" && e.op === "==") {
    const p = propOf(e.l, ty);
    const v = p ? litText(e.r, p) : null;
    if (p && v !== null) return plain(say(P(msg("{prop}只能是 {value}"), { prop: p.title || p.name, value: v })));
  }
  return null;
}

export type ConstraintText = {
  /** 规则本身（一句话）：写了标题（title）用标题，否则用从表达式翻出来的规则，再回退到说明 / 提示语 / 标识 */
  sentence: string;
  /** 句子是从表达式翻出来的（false = 标题或回退到说明 / 提示语） */
  fromExpr: boolean;
  /** 从表达式翻出来的规则（翻不出来、写法不完整时 null）；句子用了标题时界面把它写在下面 */
  rule: string | null;
  /** 违反会怎样：「保存时会被拦下」「会提醒，但允许保存」 */
  consequence: string;
  /** 写法不完整（旧形状、模型写错的）：缺什么；规范的约束是 null */
  problem: ConstraintProblem | null;
};

export const CONSEQUENCE: Record<ConstraintDef["severity"], string> = { error: t("保存时会被拦下"), warn: t("会提醒，但允许保存") };

// ── 写法不完整的约束 ──
// 定义是从库里原样读出来的 JSON：写入前结构检查（structure-check）上线前，模型写进过 { condition, type: "exclusion" }、{ type: "note" }、
// 缺 on 的约束，发布、回滚都能把它们带回来。界面不能假设字段都在，缺了就降级成「这条约束写法不完整：缺少…」，并交给构建助手修正。

const CONSTRAINT_FIELDS = ["on", "check", "severity", "message"] as const;
export type ConstraintField = (typeof CONSTRAINT_FIELDS)[number];
const CONSTRAINT_FIELD_LABEL: Record<ConstraintField, string> = {
  on: msg("作用的类型"),
  check: msg("检查条件"),
  severity: msg("违反时怎么处理（拦下或提醒）"),
  message: msg("违反时的提示"),
};
export type ConstraintProblem = { missing: ConstraintField[]; /** 「这条约束写法不完整：缺少作用的类型」 */ text: string };

const filledText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isSeverity = (v: unknown): v is ConstraintDef["severity"] => v === "error" || v === "warn";
/** 不规范的约束可能带的旧字段（title、condition、type…），只读来做回退 */
type LooseConstraint = Partial<Record<keyof ConstraintDef, unknown>>;

/** 约束给人看的名字：标题（title，走查 9 起可选）优先，再用标识；都没有时「（未命名约束）」（和确认卡同一个说法） */
export function constraintLabel(c: unknown): string {
  const o = (c && typeof c === "object" ? c : {}) as LooseConstraint;
  return ([o.title, o.name].find(filledText) ?? t("（未命名约束）")).trim();
}

/** 约束缺哪些必填字段（与 schema 的 constraintSchema 同一套：on / check / severity / message）；规范的返回 null */
export function constraintProblem(c: unknown): ConstraintProblem | null {
  const o = (c && typeof c === "object" ? c : {}) as LooseConstraint;
  const missing = CONSTRAINT_FIELDS.filter((k) => (k === "severity" ? !isSeverity(o.severity) : !filledText(o[k])));
  if (!missing.length) return null;
  return { missing, text: t("这条约束写法不完整：缺少{fields}", { fields: joinList(missing.map((k) => t(CONSTRAINT_FIELD_LABEL[k]))) }) };
}

/** 交给构建助手修正一条写法不完整的约束（预填到助手输入框） */
export function constraintFixPrefill(ontologyName: string, ontologyId: string, c: Pick<ConstraintDef, "name" | "title">): string {
  return t("修正本体「{name}」（{id}）里写法不完整的约束「{constraint}」：{problem}。约束只能写保存数据时必须成立的条件；如果本意是统计时排除某些数据，改成度量的筛选条件，并删掉这条约束。", {
    name: ontologyName,
    id: ontologyId,
    // 标题和标识都写上：标题给人看，标识让构建助手找得到是哪一条
    constraint: filledText(c.name) && constraintLabel(c) !== c.name.trim() ? t("{name}（{id}）", { name: constraintLabel(c), id: c.name.trim() }) : constraintLabel(c),
    problem: constraintProblem(c)?.text ?? "",
  });
}

/** 交给构建助手处理一条旧写法转来的说明（guidance.legacy，shared/ontology/upgrade.ts：读取时补不全的旧约束先当说明保留） */
export function legacyGuidanceFixPrefill(ontologyName: string, ontologyId: string, g: Pick<GuidanceDef, "name" | "text">): string {
  return t("处理本体「{name}」（{id}）里旧写法的规则「{text}」（说明 {guidance}）：如果本意是统计时排除某些数据，改成度量的筛选条件并删掉这条说明；如果只是给 Agent 的口径提示，保留成普通说明（去掉旧写法标记）；不需要就删掉。", {
    name: ontologyName,
    id: ontologyId,
    text: g.text,
    guidance: g.name,
  });
}

/**
 * 约束写成一句话：先认常见形态，认不出来回退到说明（description），再回退到违反时的提示（message）。
 * 属性上的规则前面带类型：「营销活动的结束日期如果填了，不能早于开始日期」；数量规则本身带类型：「一个营销活动最多包含 50 个广告活动」。
 * 写了标题（title）的句子用标题，翻出来的规则放在 rule 里由界面写在下面；写法不完整的（缺作用的类型或检查条件）不翻表达式，
 * 依次回退到标题、说明、提示、标识；problem 写明缺什么。
 */
export function constraintText(c: Pick<ConstraintDef, "on" | "check" | "severity" | "message" | "description" | "title">, def: OntologyDef, core: OntologyDef | null): ConstraintText {
  const problem = constraintProblem(c);
  const loose = c as LooseConstraint;
  const consequence = isSeverity(c.severity) ? CONSEQUENCE[c.severity] : t("违反时怎么处理还没写清楚");
  const title = filledText(loose.title) ? loose.title.trim() : null;
  const fallback = ([loose.title, loose.description, loose.message, loose.name].find(filledText) ?? t("（未命名约束）")).trim();
  if (!filledText(c.on) || !filledText(c.check)) return { sentence: fallback, fromExpr: false, rule: null, consequence, problem };
  const ty = typeDefOf(def, core, c.on);
  const typeTitle = ty?.title || c.on;
  const links = (name: string) => {
    const l = def.links.find((x) => x.name === name || x.name.endsWith(`.${name}`)) ?? core?.links.find((x) => x.name === name);
    if (!l) return null;
    const out = l.from === c.on || l.from.endsWith(`.${c.on}`);
    const peer = typeDefOf(def, core, out ? l.to : l.from);
    return { verb: (out ? l.title : l.inverseTitle)?.trim() || t("对应"), peer: peer?.title || (out ? l.to : l.from) };
  };
  const parsed = tryParseExpr(c.check);
  let sentence: string | null = null;
  if ("expr" in parsed) {
    const rule = ruleText(parsed.expr, { title: typeTitle, type: ty }, links);
    if (rule) sentence = rule.scoped ? rule.text : say(P(msg("{type}的{rule}"), { type: typeTitle, rule: rule.text }));
  }
  if (title) return { sentence: title, fromExpr: false, rule: sentence, consequence, problem };
  if (sentence) return { sentence, fromExpr: true, rule: sentence, consequence, problem };
  return { sentence: fallback, fromExpr: false, rule: null, consequence, problem };
}

/** 违反时：「保存时会被拦下，提示「一个营销活动最多包含 50 个广告活动」」；提示语和规则一样（或没写提示）时只写后果；没写处理方式时写「还没写清楚」 */
export function constraintConsequence(c: Pick<ConstraintDef, "severity" | "message">, sentence: string): Phrase {
  if (!isSeverity(c.severity)) return P(msg("违反时：还没写清楚"));
  const message = filledText(c.message) ? c.message : "";
  const same = !message || message.replace(/[。.\s]/g, "") === sentence.replace(/[。.\s]/g, "") || sentence.endsWith(message);
  return same ? P(c.severity === "error" ? msg("违反时：保存时会被拦下") : msg("违反时：会提醒，但允许保存")) : P(c.severity === "error" ? msg("违反时：保存时会被拦下，提示「{message}」") : msg("违反时：会提醒，但允许保存，提示「{message}」"), { message });
}

// ── 概览：业务摘要与可以问的问题 ──

const GROUP_SOURCE: Record<Exclude<DataGroup, "team">, string> = {
  ads: msg("广告数据来自 {platforms}"),
  store: msg("店铺数据来自 {platforms}"),
  analytics: msg("网站访问数据来自 {platforms}"),
  other: msg("其他数据来自 {platforms}"),
};

/**
 * 几句业务摘要（确定性模板）：覆盖哪些业务对象、数据从哪来（按来源分组）、团队维护哪些、有哪些指标。
 * 「这套本体覆盖 8 类业务对象：…」「广告数据来自 Meta、Google Ads；店铺数据来自 Shopify；网站访问数据来自 GA4，都是实时查询。」
 * 「营销活动由团队在 Kumi 里维护。」「定义了 9 个指标，例如 ROAS（平台口径）、ROAS、新客复购率。」
 */
export function ontologySummary(def: OntologyDef, core: OntologyDef | null = null): Phrase[] {
  const types = [...def.types.filter((x) => !x.retired), ...(def.uses ?? []).map((n) => core?.types.find((x) => x.name === n)).filter((x): x is ObjectTypeDef => !!x && !x.retired)];
  const out: Phrase[] = [];
  if (!types.length) return out;
  // 同一个标题只写一次（场景引用的核心类型和场景自己的类型同名时，走查 10：「门店、门店活动、门店、门店活动」）
  const titles = [...new Set(types.map((x) => x.title || x.name))];
  out.push(P(msg("这套本体覆盖 {n} 类业务对象：{types}。"), { n: titles.length, types: joinList(titles) }));
  const sources: string[] = [];
  for (const g of DATA_GROUPS) {
    if (g === "team") continue;
    const ps = [...new Set(types.filter((x) => dataGroupOf(x) === g).flatMap(typePlatforms))];
    if (ps.length) sources.push(say(P(GROUP_SOURCE[g], { platforms: joinList(ps) })));
  }
  if (sources.length) out.push(P(msg("{sources}，都是实时查询，不保存副本。"), { sources: sources.join(locale() === "en" ? "; " : "；") })); // i18n-ignore
  const team = types.filter((x) => x.origin === "native").map((x) => x.title || x.name);
  if (team.length) out.push(P(msg("{types}由团队在 Kumi 里维护。"), { types: joinList(team) }));
  const metrics = def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
  const reused = def.metrics.length - metrics.length;
  const all = [...metrics, ...((def.metrics.filter(isMetricReuse) as { reuse: string }[]).map((r) => core?.metrics.find((m) => !isMetricReuse(m) && m.name === r.reuse)).filter(Boolean) as MetricDef[])];
  if (all.length) {
    const rank = (m: MetricDef) => (m.type === "ratio" || m.type === "derived" ? 0 : 1);
    const examples = [...all].sort((a, b) => rank(a) - rank(b)).slice(0, 3).map((m) => m.title || m.name);
    out.push(P(msg("定义了 {n} 个指标，例如 {examples}。"), { n: metrics.length + reused, examples: joinList(examples) }));
  }
  return out;
}

/**
 * 3–5 个「可以问的问题」：能回答的基准问题优先（最多 5 个，不到 3 个时按定义补齐）；没有就按指标和维度生成，跳过暂不可算的指标，每个问题用不同的指标：
 * 有平台维度的比率指标「最近 7 天各平台的 ROAS（平台口径）是多少？」；有人工维护类型维度的「各营销活动的花费分别是多少？」；
 * 百分比指标「上个月的新客复购率是多少？」；按周的我方口径指标「最近 4 周每周的订单数怎么变化？」；对照口径「A 和 B 差多少？」。
 */
export function sampleQuestions(def: OntologyDef, o: { benchmarks?: string[]; available?: (name: string) => boolean; core?: OntologyDef | null } = {}): string[] {
  const bench = [...new Set((o.benchmarks ?? []).map((x) => x.trim()).filter(Boolean))];
  if (bench.length >= 3) return bench.slice(0, 5);
  // 基准问题不到 3 个：排在前面，再按定义补到 3 个（计划 M2-6）
  if (bench.length) return [...bench, ...sampleQuestions(def, { ...o, benchmarks: [] }).filter((x) => !bench.includes(x))].slice(0, Math.max(3, bench.length));
  const core = o.core ?? null;
  const metrics = (def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).filter((m) => (o.available ? o.available(m.name) : !m.attribution));
  const used = new Set<string>();
  const out: string[] = [];
  const pick = (ok: (m: MetricDef) => boolean, make: (m: MetricDef) => string) => {
    const m = metrics.find((x) => !used.has(x.name) && ok(x));
    if (!m) return;
    used.add(m.name);
    out.push(make(m));
  };
  const title = (m: MetricDef) => m.title || m.name;
  const nativeDim = (m: MetricDef) => (m.dimensions ?? []).find((d) => typeDefOf(def, core, d)?.origin === "native");
  pick(
    (m) => m.type === "ratio" && (m.dimensions ?? []).includes("platform"),
    (m) => say(P(msg("最近 7 天各平台的{metric}是多少？"), { metric: title(m) })),
  );
  pick(
    (m) => !!nativeDim(m),
    (m) => say(P(msg("各{type}的{metric}分别是多少？"), { type: dimensionLabel(def, core, m, nativeDim(m)!), metric: title(m) })),
  );
  pick(
    (m) => m.format === "percent",
    (m) => say(P(msg("上个月的{metric}是多少？"), { metric: title(m) })),
  );
  pick(
    (m) => m.perspective === "ours" && (m.grains ?? []).includes("week") && (m.dimensions ?? []).includes("date"),
    (m) => say(P(msg("最近 4 周每周的{metric}怎么变化？"), { metric: title(m) })),
  );
  const cp = metrics.find((m) => m.counterpart && metrics.some((x) => x.name === m.counterpart));
  if (cp && out.length < 5) out.push(say(P(msg("{a}和{b}差多少？"), { a: title(cp), b: title(metrics.find((x) => x.name === cp.counterpart)!) })));
  if (out.length < 3)
    pick(
      () => true,
      (m) => say(P(msg("上周的{metric}是多少？"), { metric: title(m) })),
    );
  return out.slice(0, 5);
}

export { titleOfType };
export type { Titles };

// ── 补说明（发布检查里「去补说明」） ──

export type DescribeKind = "types" | "links" | "metrics" | "constraints";
export type DescribeItem = { kind: DescribeKind; name: string; title: string; hint: string };

/** 还没有业务说明的条目（与 lint 的 lint_no_description 同一套判断）；hint 是自动生成的那句话，填的时候参考 */
export function missingDescriptions(def: OntologyDef, core: OntologyDef | null = null): DescribeItem[] {
  const blank = (s: string | undefined) => !s?.trim();
  const all = { ...def, types: [...def.types, ...(core?.types ?? [])] };
  return [
    ...def.types.filter((x) => !x.retired && blank(x.description)).map((x) => ({ kind: "types" as const, name: x.name, title: x.title || x.name, hint: say(typeSentence(x)) })),
    ...def.links
      .filter((l) => blank(l.description))
      .map((l) => {
        const e = linkEnds(l, all, core);
        return { kind: "links" as const, name: l.name, title: `${e.from.title} → ${e.to.title}`, hint: say(linkSentence(l, e.from, e.to)) };
      }),
    ...(def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).filter((m) => blank(m.description)).map((m) => ({ kind: "metrics" as const, name: m.name, title: m.title || m.name, hint: say(metricFormula(m, def, core)) })),
    ...def.constraints.filter((c) => blank(c.description)).map((c) => ({ kind: "constraints" as const, name: c.name, title: c.title?.trim() || c.message || c.name, hint: constraintText(c, def, core).sentence })),
  ];
}

/** 把填好的说明写回定义（键是「kind/name」，空的不写） */
export function applyDescriptions(def: OntologyDef, values: Record<string, string>): OntologyDef {
  const v = (kind: DescribeKind, name: string) => values[`${kind}/${name}`]?.trim();
  return {
    ...def,
    types: def.types.map((x) => (v("types", x.name) ? { ...x, description: v("types", x.name) } : x)),
    links: def.links.map((x) => (v("links", x.name) ? { ...x, description: v("links", x.name) } : x)),
    metrics: def.metrics.map((x) => (!isMetricReuse(x) && v("metrics", x.name) ? { ...x, description: v("metrics", x.name)! } : x)),
    constraints: def.constraints.map((x) => (v("constraints", x.name) ? { ...x, description: v("constraints", x.name) } : x)),
  };
}
