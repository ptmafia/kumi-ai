/**
 * 本体的「人话」（计划 §F.1，M1-13 人可读性；P1 计划 §0.2 第 13 条挪到 shared，界面、服务端通知、确认卡共用；node 测试直接加载）：把定义里的结构翻成不懂技术的人也读得懂的句子。
 * 全部是确定性的纯函数：同一份定义永远得到同一句话，不调模型。
 * - 关系：「一个营销活动包含多个广告活动」「按广告活动的平台、活动 ID 自动对应」；连线上的短句「包含多个」；
 * - 指标：公式句「ROAS（平台口径）= 转化价值（平台自报）÷ 花费」、数据来自哪些平台、可以按什么分组；
 * - 验证规则：写了标题用标题；否则先认常见形态（比较、count(link…)、日期先后、非空、取值范围、取值列表），认不出来回退到定义里的说明；违反会怎样另起一句；
 *   写法不完整的（旧形状）降级：constraintProblem 写缺什么，constraintFixPrefill / legacyGuidanceFixPrefill 交给搭建模式修正；
 * - 类型：一句话说明、属于哪一组数据来源（广告平台 / 店铺 / 分析工具 / 团队维护）；
 * - 概览：几句业务摘要、3–5 个「可以问的问题」。
 * 关系名（title）的约定：是动词短语，读作「{起点} {title} {终点}」（包含、属于）。
 *
 * 句子里夹着用户写的名字：返回 Phrase（源文案 + 参数），界面用 <Say> 渲染（名字标成用户内容），纯文本用 say()。
 * 中文、日文里，半角英数和汉字假名相邻时补一个半角空格（copy-style 第 9 条）。
 * - 分群（P1 N1）：segmentSentence「最近 7 天 ROAS（平台口径）高于 3，并且最近 7 天花费超过 10,000 的广告活动」。
 *
 * 语言：界面（src/features/ontology/readable.ts）启动时 setReadableLocale(界面语言)；服务端按请求语言用 inLocale(l, () => …)。
 * 不依赖 src/、server/。
 */
import { keepNumberWithUnit, LOCALE_TAG, msg, translate, type Locale, type Params } from "../i18n/index.ts";
import { tryParseExpr, type Expr } from "./expr.ts";
import { metricTimeless, type MetricTimeLookup } from "./metric-time.ts";
import { PLATFORM_LABELS } from "./labels.ts";
import { sourcePlatform } from "./standard-actions.ts";
import { lastNDays } from "./time.ts";
import { isMetricReuse, metricKey, OWNER_FROM, SEGMENT_DEFAULT_WINDOW, type ConstraintDef, type GuidanceDef, type LinkDef, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyDef, type OwnerRuleDef, type Platform, type PropertyDef, type SegmentDef } from "./types.ts";

// ── 语言 ──

let currentLocale: () => Locale = () => "zh";
let uiText = false;
/** 界面启动时调一次：句子按界面语言出（ui：日文里数字与单位之间换成不换行空格，只在界面里这样做） */
export function setReadableLocale(get: () => Locale, o: { ui?: boolean } = {}): void {
  currentLocale = get;
  uiText = !!o.ui;
}
/** 在指定语言下生成句子（服务端：通知、确认卡、工具结果）。同步执行，结束后恢复 */
export function inLocale<T>(l: Locale, fn: () => T): T {
  const prev = currentLocale;
  currentLocale = () => l;
  try {
    return fn();
  } finally {
    currentLocale = prev;
  }
}
const locale = (): Locale => currentLocale();
const localeTag = (): string => LOCALE_TAG[locale()];
const t = (source: string, params?: Params): string => {
  const l = locale();
  const s = translate(l, source, params);
  return uiText && l === "ja" ? keepNumberWithUnit(s) : s;
};
const joinList = (items: string[]): string => items.join(locale() === "en" ? ", " : "、");

// ── 找定义（指标抽屉也用：src/features/ontology/metricsModel.ts 从这里再导出） ──

/** 度量：先在本体自己里找，再到公共本体里找 */
export const measureOf = (def: OntologyDef, core: OntologyDef | null, name: string | undefined): MeasureDef | null =>
  (name && (def.measures.find((m) => m.name === name) ?? core?.measures.find((m) => m.name === name))) || null;

/** 指标定义：场景里复用（reuse）的指标到公共本体里找 */
export function metricDefOf(def: OntologyDef, core: OntologyDef | null, name: string): { def: MetricDef; reused: boolean } | null {
  const own = def.metrics.find((m) => metricKey(m) === name);
  if (own && !isMetricReuse(own)) return { def: own, reused: false };
  const c = core?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined;
  return c ? { def: c, reused: true } : null;
}

/** 维度的叫法：度量所在类型的属性用属性标题；对象类型用类型标题；「类型.属性」写「类型 · 属性」；date 是「日期」 */
export function dimensionLabel(def: OntologyDef, core: OntologyDef | null, m: MetricDef, dim: string): string {
  if (dim === "date") return t("日期");
  const base = measureOf(def, core, m.measure ?? m.numerator ?? m.denominator);
  const baseType = base ? typeDefOf(def, core, base.on) : null;
  const prop = baseType?.properties.find((p) => p.name === dim);
  // 查不到叫法时不输出原始标识（UX 审查 #11）：写「分组」
  const unknown = () => t("dimension::分组");
  if (prop) return prop.title || unknown();
  // 完整的维度名先当类型名查：类型名本身可能带点（「shop.region」），不能先拆
  const whole = typeDefOf(def, core, dim);
  if (whole) return whole.title || unknown();
  const [head, tail] = dim.includes(".") ? [dim.slice(0, dim.lastIndexOf(".")), dim.slice(dim.lastIndexOf(".") + 1)] : [dim, ""];
  const ty = typeDefOf(def, core, head);
  const link = def.links.find((l) => l.name === head) ?? core?.links.find((l) => l.name === head);
  const headTitle = ty?.title || link?.title;
  if (!headTitle) return unknown();
  if (!tail) return headTitle;
  const target = ty ?? (link ? typeDefOf(def, core, link.to) : null);
  const tailTitle = target?.properties.find((p) => p.name === tail)?.title;
  return tailTitle ? `${headTitle} · ${tailTitle}` : headTitle;
}

// ── 句子：源文案 + 参数 ──

/** 参数：字符串、数字是用户内容（名字、数字，原样显示）；嵌套的 Phrase 是我们写的半句话（跟着显示语言一起翻） */
export type PhraseArg = string | number | Phrase;
export type Phrase = { source: string; params: Record<string, PhraseArg> };
export const P = (source: string, params: Record<string, PhraseArg> = {}): Phrase => ({ source, params });
const isPhrase = (v: unknown): v is Phrase => !!v && typeof v === "object" && typeof (v as Phrase).source === "string";

const CJK = /[぀-ヿ㐀-鿿豈-﫿]/;
const LATIN = /[A-Za-z0-9]/;

/** 一句话拆成段：译好的模板文字与参数（参数 user=true）；中日文里半角英数与汉字假名相邻时补空格 */
/** 句中的名字在英文里首字母小写（「when a campaign matches」）：结构里用这个源文案包住名字，显示时按语言处理 */
export const LOWER_FIRST_EN = "{text}\u0001lower";
/** 直接相连的两段（结构里拼接用，不翻译） */
export const CONCAT = "{a}{b}";
function flatParts(p: Phrase): { text: string; user: boolean }[] {
  if (p.source === LOWER_FIRST_EN) {
    const v = p.params.text;
    if (isPhrase(v)) return flatParts(v);
    const s = String(v ?? "");
    return [{ text: locale() === "en" ? s.charAt(0).toLowerCase() + s.slice(1) : s, user: true }];
  }
  const marks: Record<string, string> = {};
  for (const k of Object.keys(p.params)) marks[k] = `\u0000${k}\u0000`;
  const raw = t(p.source, marks).split("\u0000");
  return raw.flatMap((s, i) => {
    if (i % 2 === 0) return [{ text: s, user: false }];
    const v = p.params[s];
    return isPhrase(v) ? flatParts(v) : [{ text: String(v ?? ""), user: true }];
  });
}
export function phraseParts(p: Phrase): { text: string; user: boolean }[] {
  const parts = flatParts(p).filter((x) => x.text !== "");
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
const sayArg = (a: PhraseArg): string => (isPhrase(a) ? say(a) : String(a));

/**
 * 落库 / 跨端传的结构化文案（N9a-2）：确认卡等服务端生成、存进事件的句子不按运行语言拼好，存成 { message, params }，
 * 界面按当前界面语言翻（切换语言后跟着变）。params 里字符串、数字是用户内容（原样），嵌套的 { message, params } 是我们写的半句话。
 */
export type TextMsg = { message: string; params?: Record<string, string | number | TextMsg> };
export function toMsg(p: Phrase): TextMsg {
  const keys = Object.keys(p.params);
  if (!keys.length) return { message: p.source };
  return { message: p.source, params: Object.fromEntries(keys.map((k) => [k, isPhrase(p.params[k]) ? toMsg(p.params[k] as Phrase) : (p.params[k] as string | number)])) };
}
export function fromMsg(m: TextMsg): Phrase {
  const params: Record<string, PhraseArg> = {};
  for (const [k, v] of Object.entries(m.params ?? {})) params[k] = v && typeof v === "object" ? fromMsg(v) : v;
  return P(m.message, params);
}
/** 结构化文案的纯文本（lang 不给时用当前语言：界面里就是界面语言） */
export const msgSay = (m: TextMsg, lang?: Locale): string => (lang ? inLocale(lang, () => say(fromMsg(m))) : say(fromMsg(m)));
/** 一串用户内容 / 半句话连起来（「、」，英文「, 」），保持结构 */
export const joinArgs = (items: PhraseArg[]): PhraseArg => (items.length ? items.slice(1).reduce<PhraseArg>((a, b) => P(msg("list::{a}、{b}"), { a, b }), items[0]) : "");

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
    // 关系名的文字和界面的对不上（英文界面里的中文、中文界面里的谚文）：不拼进模板，按基数写不带关系名的句子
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
 * 关系名（动词短语）能不能拼进这个语言的句子：没写时用「对应」；关系名里有界面文字系统以外的字母时返回 null——
 * 用户写的动词不拼进别的文字的模板（不出「包含 many」「每个订单포함多个商品」），改用按基数的说法（has many / 包含多个）。
 * 按 Unicode 文字系统判断（审计 #125）：英文界面只收拉丁字母，中文界面收汉字与拉丁字母，日文界面再加假名；谚文、泰文、西里尔等都换。
 */
const LINK_VERB_SCRIPTS: Record<Locale, RegExp> = {
  // Script_Extensions：长音符「ー」、「々」这类几种文字共用的字也算
  en: /\p{scx=Latin}/u,
  zh: /[\p{scx=Han}\p{scx=Latin}]/u,
  ja: /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Latin}]/u,
};
export function linkVerb(l: Pick<LinkDef, "title">, lang: Locale = locale()): string | null {
  const v = l.title?.trim();
  if (!v) return t("对应");
  const fits = LINK_VERB_SCRIPTS[lang] ?? LINK_VERB_SCRIPTS.en;
  for (const ch of v) if (/\p{L}/u.test(ch) && !fits.test(ch)) return null;
  return v;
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

const PLATFORM_GROUP: Record<Platform, DataGroup> = { meta: "ads", google_ads: "ads", shopify: "store", ga4: "analytics", ptengine: "analytics", hubspot: "other", unknown: "other" };

/** 用到时才翻译（语言由界面启动时设定，模块加载时还不知道） */
export const DATA_GROUP_LABEL: Record<DataGroup, string> = {
  get team() {
    return t("data-group::团队维护");
  },
  get ads() {
    return t("data-group::来自广告平台");
  },
  get store() {
    return t("data-group::来自店铺");
  },
  get analytics() {
    return t("data-group::来自分析工具");
  },
  get other() {
    return t("data-group::来自其他系统");
  },
};

/** 来源的显示名：标准平台用平台名（Meta、Google Ads），认不出来用集成标识 */
export const sourceName = (s: { integration: string; pack?: { platform: Platform } }) => PLATFORM_LABELS[sourcePlatform(s)] || s.integration;

/** 类型的来源平台（显示名，去重、按出现顺序） */
export const typePlatforms = (ty: Pick<ObjectTypeDef, "sources">) => [...new Set((ty.sources ?? []).map(sourceName))];

/** 类型属于哪一组数据：团队维护 → 团队维护；来源按第一个来源的平台归组 */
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

/** 指标的数据从哪来：「数据来自 Meta、Google Ads」；团队维护的「数据由团队在 Kumi 里维护」；两种都有时写在一起 */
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

// ── 验证规则 ──

/** 属性节点（裸名或 this.x）→ 属性定义 */
function propOf(e: Expr, ty: Pick<ObjectTypeDef, "properties"> | null): PropertyDef | null {
  const name = e.k === "prop" ? e.name : e.k === "ref" && e.root === "this" ? e.name : null;
  if (!name) return null;
  return ty?.properties.find((p) => p.name === name) ?? { name, title: name, type: "text" };
}
const isDateProp = (p: PropertyDef | null) => p?.type === "date" || p?.type === "datetime";
const litArg = (e: Expr, p: PropertyDef | null): PhraseArg | null => {
  if (e.k === "un" && e.op === "-" && e.x.k === "lit" && typeof e.x.v === "number") return fmtNum(-e.x.v);
  if (e.k !== "lit" || e.v === null) return null;
  if (typeof e.v === "number") return fmtNum(e.v);
  if (typeof e.v === "boolean") return e.v ? P(msg("是")) : P(msg("否"));
  return p?.options?.find((o) => o.value === e.v)?.label || String(e.v);
};
const litText = (e: Expr, p: PropertyDef | null): string | null => {
  const a = litArg(e, p);
  return a === null ? null : sayArg(a);
};
const isNull = (e: Expr) => e.k === "lit" && e.v === null;
const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" };

/** 一个比较（属性 与 值 / 属性）写成条件短句：用于度量过滤（「下单次数至少为 2」） */
function condPhrase(e: Expr, ty: ObjectTypeDef | null): Phrase | null {
  if (e.k === "bin" && (e.op === "&&" || e.op === "||")) {
    const a = condPhrase(e.l, ty);
    const b = condPhrase(e.r, ty);
    if (!a || !b) return null;
    return e.op === "&&" ? P(msg("{a}并且{b}"), { a, b }) : P(msg("{a}或者{b}"), { a, b });
  }
  const bare = propOf(e, ty);
  if (bare && bare.type === "boolean") return P(msg("{prop}为是"), { prop: bare.title || bare.name });
  if (e.k === "un" && e.op === "!") {
    const p = propOf(e.x, ty);
    if (p) return P(msg("{prop}为否"), { prop: p.title || p.name });
  }
  if (e.k === "in") {
    const p = propOf(e.x, ty);
    const vals = e.list.map((x) => litArg(x, p));
    if (p && vals.every((v): v is PhraseArg => v !== null)) return P(msg("{prop}是 {values} 之一"), { prop: p.title || p.name, values: joinArgs(vals) });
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
  if (isNull(r)) return op === "==" ? P(msg("{prop}没填"), { prop }) : op === "!=" ? P(msg("{prop}已填"), { prop }) : null;
  const q = propOf(r, ty);
  const value = q ? q.title || q.name : litArg(r, p);
  if (value === null) return null;
  const date = isDateProp(p) && (!!q || r.k === "lit");
  const table: Record<string, string> = date
    ? { "==": msg("{prop}是 {value}"), "!=": msg("{prop}不是 {value}"), ">": msg("{prop}晚于{value}"), ">=": msg("{prop}不早于{value}"), "<": msg("{prop}早于{value}"), "<=": msg("{prop}不晚于{value}") }
    : { "==": msg("{prop}是 {value}"), "!=": msg("{prop}不是 {value}"), ">": msg("{prop}大于 {value}"), ">=": msg("{prop}至少为 {value}"), "<": msg("{prop}小于 {value}"), "<=": msg("{prop}不超过 {value}") };
  return P(table[op], { prop, value });
}
const condText = (e: Expr, ty: ObjectTypeDef | null): string | null => {
  const p = condPhrase(e, ty);
  return p ? say(p) : null;
};

type Rule = { text: string; scoped: boolean };

/**
 * 「必须满足」的写法（验证规则）：把条件换成规定的口吻。scoped = 句子里已经带了类型（「一个营销活动最多…」），否则调用方在前面加「{类型}的」。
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
  /** 写法不完整（旧形状、模型写错的）：缺什么；规范的验证规则是 null */
  problem: ConstraintProblem | null;
};

export const CONSEQUENCE: Record<ConstraintDef["severity"], string> = {
  get error() {
    return t("保存时会被拦下");
  },
  get warn() {
    return t("会提醒，但允许保存");
  },
};

// ── 写法不完整的验证规则 ──
// 定义是从库里原样读出来的 JSON：写入前结构检查（structure-check）上线前，模型写进过 { condition, type: "exclusion" }、{ type: "note" }、
// 缺 on 的验证规则，发布、回滚都能把它们带回来。界面不能假设字段都在，缺了就降级成「这条验证规则写法不完整：缺少…」，并交给搭建模式修正。

const CONSTRAINT_FIELDS = ["on", "check", "severity", "message"] as const;
export type ConstraintField = (typeof CONSTRAINT_FIELDS)[number];
const CONSTRAINT_FIELD_LABEL: Record<ConstraintField, string> = {
  on: msg("作用的类型"),
  check: msg("检查条件"),
  severity: msg("违反时怎么处理（拦下或提醒）"),
  message: msg("违反时的提示"),
};
export type ConstraintProblem = { missing: ConstraintField[]; /** 「这条验证规则写法不完整：缺少作用的类型」 */ text: string };

const filledText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isSeverity = (v: unknown): v is ConstraintDef["severity"] => v === "error" || v === "warn";
/** 不规范的验证规则可能带的旧字段（title、condition、type…），只读来做回退 */
type LooseConstraint = Partial<Record<keyof ConstraintDef, unknown>>;

/** 验证规则给人看的名字：标题（title，走查 9 起可选）优先，再用标识；都没有时「（未命名验证规则）」（和确认卡同一个说法） */
export function constraintLabel(c: unknown): string {
  const o = (c && typeof c === "object" ? c : {}) as LooseConstraint;
  return ([o.title, o.name].find(filledText) ?? t("（未命名验证规则）")).trim();
}

/** 验证规则缺哪些必填字段（与 schema 的 constraintSchema 同一套：on / check / severity / message）；规范的返回 null */
export function constraintProblem(c: unknown): ConstraintProblem | null {
  const o = (c && typeof c === "object" ? c : {}) as LooseConstraint;
  const missing = CONSTRAINT_FIELDS.filter((k) => (k === "severity" ? !isSeverity(o.severity) : !filledText(o[k])));
  if (!missing.length) return null;
  return { missing, text: t("这条验证规则写法不完整：缺少{fields}", { fields: joinList(missing.map((k) => t(CONSTRAINT_FIELD_LABEL[k]))) }) };
}

/** 交给搭建模式修正一条写法不完整的验证规则（预填到助手输入框） */
export function constraintFixPrefill(ontologyName: string, ontologyId: string, c: Pick<ConstraintDef, "name" | "title">): string {
  return t("修正本体「{name}」（{id}）里写法不完整的验证规则「{constraint}」：{problem}。验证规则只能写保存数据时必须成立的条件；如果本意是统计时排除某些数据，改成度量的筛选条件，并删掉这条验证规则。", {
    name: ontologyName,
    id: ontologyId,
    // 标题和标识都写上：标题给人看，标识让搭建模式找得到是哪一条
    constraint: filledText(c.name) && constraintLabel(c) !== c.name.trim() ? t("{name}（{id}）", { name: constraintLabel(c), id: c.name.trim() }) : constraintLabel(c),
    problem: constraintProblem(c)?.text ?? "",
  });
}

/** 交给搭建模式处理一条旧写法转来的 AI 指令（guidance.legacy，shared/ontology/upgrade.ts：读取时补不全的旧验证规则先当 AI 指令保留） */
export function legacyGuidanceFixPrefill(ontologyName: string, ontologyId: string, g: Pick<GuidanceDef, "name" | "text">): string {
  return t("处理本体「{name}」（{id}）里旧写法的规则「{text}」（AI 指令 {guidance}）：如果本意是统计时排除某些数据，改成度量的筛选条件并删掉这条 AI 指令；如果只是给 Agent 的口径提示，保留成普通 AI 指令（去掉旧写法标记）；不需要就删掉。", {
    name: ontologyName,
    id: ontologyId,
    text: g.text,
    guidance: g.name,
  });
}

/**
 * 验证规则写成一句话：先认常见形态，认不出来回退到说明（description），再回退到违反时的提示（message）。
 * 属性上的规则前面带类型：「营销活动的结束日期如果填了，不能早于开始日期」；数量规则本身带类型：「一个营销活动最多包含 50 个广告活动」。
 * 写了标题（title）的句子用标题，翻出来的规则放在 rule 里由界面写在下面；写法不完整的（缺作用的类型或检查条件）不翻表达式，
 * 依次回退到标题、说明、提示、标识；problem 写明缺什么。
 */
export function constraintText(c: Pick<ConstraintDef, "on" | "check" | "severity" | "message" | "description" | "title">, def: OntologyDef, core: OntologyDef | null): ConstraintText {
  const problem = constraintProblem(c);
  const loose = c as LooseConstraint;
  const consequence = isSeverity(c.severity) ? CONSEQUENCE[c.severity] : t("违反时怎么处理还没写清楚");
  const title = filledText(loose.title) ? loose.title.trim() : null;
  const fallback = ([loose.title, loose.description, loose.message, loose.name].find(filledText) ?? t("（未命名验证规则）")).trim();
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

/** 概览摘要里最多列这么多个类型名，其余写「还有 N 类」（用户会有 40+ 个类型，稳定性 I12：45 个类型时摘要是文字墙） */
export const SUMMARY_NAMES = 8;

/** 摘要覆盖的类型（场景自己的 + 引用的公共类型，不含已停用的）与去重后的标题 */
function summaryTypes(def: OntologyDef, core: OntologyDef | null) {
  const types = [...def.types.filter((x) => !x.retired), ...(def.uses ?? []).map((n) => core?.types.find((x) => x.name === n)).filter((x): x is ObjectTypeDef => !!x && !x.retired)];
  // 同一个标题只写一次（场景引用的公共类型和场景自己的类型同名时，走查 10：「门店、门店活动、门店、门店活动」）
  return { types, titles: [...new Set(types.map((x) => x.title || x.name))] };
}

/** 摘要第一句没列出来的类型个数（界面据此给「显示全部」） */
export function summaryHiddenTypes(def: OntologyDef, core: OntologyDef | null = null): number {
  return Math.max(0, summaryTypes(def, core).titles.length - SUMMARY_NAMES);
}

/**
 * 几句业务摘要（确定性模板）：覆盖哪些业务对象、数据从哪来（按来源分组）、团队维护哪些、有哪些指标。
 * 「这套本体覆盖 8 类业务对象：…」「广告数据来自 Meta、Google Ads；店铺数据来自 Shopify；网站访问数据来自 GA4，都是实时查询。」
 * 「营销活动由团队在 Kumi 里维护。」「定义了 9 个指标，例如 ROAS（平台口径）、ROAS、新客复购率。」
 * 类型多时（超过 SUMMARY_NAMES）只列前几个 +「还有 N 类」；全部是团队维护的不再把同一串名字列第二遍。full = 列全（界面「显示全部」）。
 */
/** synced：已同步到 Kumi 的类型显示名（S 按需同步）：有时不再说「不保存副本」 */
export function ontologySummary(def: OntologyDef, core: OntologyDef | null = null, o: { full?: boolean; synced?: string[] } = {}): Phrase[] {
  const { types, titles } = summaryTypes(def, core);
  const out: Phrase[] = [];
  if (!types.length) return out;
  const cut = !o.full && titles.length > SUMMARY_NAMES;
  out.push(
    cut
      ? P(msg("这套本体覆盖 {n} 类业务对象：{types}，还有 {more} 类。"), { n: titles.length, types: joinList(titles.slice(0, SUMMARY_NAMES)), more: titles.length - SUMMARY_NAMES })
      : P(msg("这套本体覆盖 {n} 类业务对象：{types}。"), { n: titles.length, types: joinList(titles) }),
  );
  const sources: string[] = [];
  for (const g of DATA_GROUPS) {
    if (g === "team") continue;
    const ps = [...new Set(types.filter((x) => dataGroupOf(x) === g).flatMap(typePlatforms))];
    if (ps.length) sources.push(say(P(GROUP_SOURCE[g], { platforms: joinList(ps) })));
  }
  // 英文里这半句在句首（「Ad data comes from …」），首字母大写（P1 营销人员通读）
  const joined = sources.join(locale() === "en" ? "; " : "；"); // i18n-ignore
  const lead = locale() === "en" ? joined.charAt(0).toUpperCase() + joined.slice(1) : joined;
  if (sources.length && o.synced?.length) out.push(P(msg("{sources}；{types}已同步到 Kumi，其余实时查询。"), { sources: lead, types: joinList(o.synced) }));
  else if (sources.length) out.push(P(msg("{sources}，都是实时查询，不保存副本。"), { sources: lead }));
  const team = [...new Set(types.filter((x) => x.origin === "native").map((x) => x.title || x.name))];
  if (team.length && team.length === titles.length && titles.length > 1) out.push(P(msg("这些业务对象都由团队在 Kumi 里维护。")));
  else if (team.length && !o.full && team.length > SUMMARY_NAMES) out.push(P(msg("{types}等 {n} 类由团队在 Kumi 里维护。"), { types: joinList(team.slice(0, SUMMARY_NAMES)), n: team.length }));
  else if (team.length) out.push(P(msg("{types}由团队在 Kumi 里维护。"), { types: joinList(team) }));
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
 * 有平台维度的比率指标「最近 7 天各平台的 ROAS（平台口径）是多少？」；有团队维护类型维度的「各营销活动的花费分别是多少？」；
 * 百分比指标「上个月的新客复购率是多少？」；按周的自有口径指标「最近 4 周每周的订单数怎么变化？」；对照口径「A 和 B 差多少？」。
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
  // 只认字符串（草稿暂时不合法时说明可能是别的类型，不抛错）
  const blank = (s: unknown) => typeof s !== "string" || !s.trim();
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

// ── 分群（P1 N1） ──

/** 句子函数要用的定义：本体自己的定义 + 场景时的公共本体定义 */
export type ReadableCatalog = { def: OntologyDef; core: OntologyDef | null };

/** 句中的期间（英文首字母小写：单独的键，结构化落库时也跟着显示语言走） */
const PERIOD_INLINE: Record<string, string> = {
  today: msg("period-inline::今天"),
  yesterday: msg("period-inline::昨天"),
  last_7_days: msg("period-inline::最近 7 天"),
  last_14_days: msg("period-inline::最近 14 天"),
  last_30_days: msg("period-inline::最近 30 天"),
  last_90_days: msg("period-inline::最近 90 天"),
  this_week: msg("period-inline::本周"),
  last_week: msg("period-inline::上周"),
  this_month: msg("period-inline::本月"),
  last_month: msg("period-inline::上月"),
};
/** 最近 N 天（last_N_days，走查 12 N5） */
const PERIOD_LAST_N = msg("period-inline::最近 {n} 天");
/** 期间的叫法（预设名、last_N_days 之外的原样：已经写好的期间文字） */
const periodArg = (p: string): PhraseArg => {
  if (PERIOD_INLINE[p]) return P(PERIOD_INLINE[p]);
  const n = lastNDays(p);
  return n !== null ? P(PERIOD_LAST_N, { n }) : p;
};

const METRIC_CMP: Record<string, string> = {
  ">": msg("segment::{period}{metric}高于 {value}"),
  ">=": msg("segment::{period}{metric}不低于{value}"),
  "<": msg("segment::{period}{metric}低于 {value}"),
  "<=": msg("segment::{period}{metric}不高于{value}"),
  "==": msg("segment::{period}{metric}等于 {value}"),
  "!=": msg("segment::{period}{metric}不等于 {value}"),
};
/** 沿关系汇总的叫法（「积分流水的订单金额合计」） */
const AGG_OF: Record<string, string> = {
  sum: msg("segment::{peer}的{prop}合计"),
  min: msg("segment::{peer}的{prop}最小值"),
  max: msg("segment::{peer}的{prop}最大值"),
};
const IN_ROW: Record<string, string> = {
  "<": msg("segment::{metric}连续 {n} 天低于 {value}"),
  "<=": msg("segment::{metric}连续 {n} 天不高于{value}"),
  ">": msg("segment::{metric}连续 {n} 天高于 {value}"),
  ">=": msg("segment::{metric}连续 {n} 天不低于{value}"),
};

/** 条件里的一段 → 短句；认不出返回 null（整句回退） */
/** 指标 / 度量 / 类型按名字查（本体与公共本体）：metric-time.ts 判断指标的数按不按期间算 */
function timeLookup(def: OntologyDef, core: OntologyDef | null): MetricTimeLookup {
  const all = [def, ...(core ? [core] : [])];
  return {
    metric: (n) => metricDefOf(def, core, n)?.def,
    measure: (n) => all.flatMap((d) => d.measures).find((x) => x.name === n),
    type: (n) => all.flatMap((d) => d.types).find((x) => x.name === n),
  };
}

function segmentCond(e: Expr, seg: Pick<SegmentDef, "on" | "window">, cat: ReadableCatalog): Phrase | null {
  const { def, core } = cat;
  const ty = typeDefOf(def, core, seg.on);
  const metricTitle = (n: Expr | undefined) => (n?.k === "lit" && typeof n.v === "string" ? metricDefOf(def, core, n.v)?.def.title || n.v : null);
  if (e.k === "bin" && (e.op === "&&" || e.op === "||")) {
    const a = segmentCond(e.l, seg, cat);
    const b = segmentCond(e.r, seg, cat);
    if (!a || !b) return null;
    return e.op === "&&" ? P(msg("segment::{a}，并且{b}"), { a, b }) : P(msg("segment::{a}，或者{b}"), { a, b });
  }
  // 负责人：owner == me() / owner == null
  if (e.k === "bin" && e.op === "==" && ((e.l.k === "prop" && e.l.name === "owner") || (e.r.k === "prop" && e.r.name === "owner")) && (!ty?.properties.some((p) => p.name === "owner") || ty.owner?.property === "owner")) {
    const other = e.l.k === "prop" && e.l.name === "owner" ? e.r : e.l;
    if (other.k === "call" && other.fn === "me") return P(msg("segment::由我负责"));
    if (isNull(other)) return P(msg("segment::还没有负责人"));
    return null;
  }
  // exists(link.r) / !exists(link.r)
  const ex = e.k === "agg" && e.fn === "exists" && !e.cond ? { agg: e, neg: false } : e.k === "un" && e.op === "!" && e.x.k === "agg" && e.x.fn === "exists" && !e.x.cond ? { agg: e.x, neg: true } : null;
  if (ex) {
    const l = def.links.find((x) => x.name === ex.agg.link || x.name.endsWith(`.${ex.agg.link}`)) ?? core?.links.find((x) => x.name === ex.agg.link);
    if (!l) return null;
    const out = l.from === seg.on || l.from.endsWith(`.${seg.on}`);
    const peer = typeDefOf(def, core, out ? l.to : l.from)?.title || (out ? l.to : l.from);
    const src = out ? (ex.neg ? msg("segment::还没有任何{peer}") : msg("segment::至少有一个{peer}")) : ex.neg ? msg("segment::还没归到任何{peer}") : msg("segment::已经归到{peer}");
    return P(src, { peer });
  }
  if (e.k === "bin" && ["<", "<=", ">", ">=", "==", "!="].includes(e.op)) {
    let l = e.l;
    let r = e.r;
    let op = e.op as string;
    // sum / count / min / max(link.r, 属性) 比较 值：沿关系汇总，不限时间（走查 11 严重 4：卡上写「上个月」，条件其实是全部时间）
    if (r.k === "agg" && l.k !== "agg") {
      [l, r] = [r, l];
      op = FLIP[op];
    }
    if (l.k === "agg" && l.fn !== "exists" && !l.cond) {
      const agg = l;
      const lk = def.links.find((x) => x.name === agg.link || x.name.endsWith(`.${agg.link}`)) ?? core?.links.find((x) => x.name === agg.link);
      if (!lk) return null;
      const out = lk.from === seg.on || lk.from.endsWith(`.${seg.on}`);
      const peerDef = typeDefOf(def, core, out ? lk.to : lk.from);
      const peer = peerDef?.title || (out ? lk.to : lk.from);
      const prop = agg.prop ? peerDef?.properties.find((p) => p.name === agg.prop) : undefined;
      if (agg.prop && !prop) return null;
      const metric = agg.fn === "count" ? P(msg("segment::{peer}数量"), { peer }) : P(AGG_OF[agg.fn], { peer, prop: prop!.title || prop!.name });
      const value = litArg(r, null);
      if (value === null) return null;
      return P(METRIC_CMP[op], { period: P(msg("segment::累计")), metric, value });
    }
    const special = (x: Expr) => x.k === "call" && (x.fn === "metric" || x.fn === "daysInRow" || x.fn === "daysBetween" || x.fn === "stock");
    if (!special(l) && special(r)) {
      [l, r] = [r, l];
      op = FLIP[op];
    }
    // daysInRow('m', '<', 1.5) >= 3
    if (l.k === "call" && l.fn === "daysInRow" && r.k === "lit" && typeof r.v === "number" && (op === ">=" || op === ">")) {
      const metric = metricTitle(l.args[0]);
      const inner = l.args[1]?.k === "lit" ? String((l.args[1] as { v: unknown }).v) : "";
      const value = litArg(l.args[2], null);
      if (!metric || !IN_ROW[inner] || value === null) return null;
      return P(IN_ROW[inner], { metric, n: fmtNum(op === ">" ? r.v + 1 : r.v), value });
    }
    // stock() 比较 值：主推商品现在的可售库存
    if (l.k === "call" && l.fn === "stock") {
      const value = litArg(r, null);
      if (value === null) return null;
      // 商品自己的 stock()：这件商品现在的可售库存（规则只盯点名的那件商品）
      return P(METRIC_CMP[op], { period: "", metric: P(seg.on === "product" || seg.on.endsWith(".product") ? msg("segment::这件商品现在的可售库存") : msg("segment::主推商品现在的可售库存")), value });
    }
    // metric('m'[, 'period']) 比较 值 / 属性 / 系数 × 属性
    if (l.k === "call" && l.fn === "metric") {
      const metric = metricTitle(l.args[0]);
      const p = l.args[1]?.k === "lit" ? String((l.args[1] as { v: unknown }).v) : seg.window && seg.window !== "cumulative" ? seg.window : SEGMENT_DEFAULT_WINDOW;
      const value = valueArg(r, ty);
      if (!metric || value === null) return null;
      // 没有日期维度的指标（落地页区块「这一版上线以来」、此刻的库存）：数不按期间算，句子里不写「最近 7 天」
      const md = l.args[0]?.k === "lit" && typeof l.args[0].v === "string" ? metricDefOf(def, core, l.args[0].v)?.def : null;
      const timeless = !!md && metricTimeless(md, timeLookup(def, core));
      return P(METRIC_CMP[op], { period: timeless ? "" : periodArg(p), metric, value });
    }
    // daysBetween(prop, today()) <= n：「创建时间在最近 7 天内」
    if (l.k === "call" && l.fn === "daysBetween" && l.args[1]?.k === "call" && l.args[1].fn === "today" && r.k === "lit" && typeof r.v === "number" && (op === "<=" || op === "<")) {
      const p = propOf(l.args[0], ty);
      if (!p) return null;
      return P(msg("segment::{prop}在最近 {n} 天内"), { prop: p.title || p.name, n: fmtNum(op === "<" ? r.v - 1 : r.v) });
    }
  }
  return condPhrase(e, ty);
}

/** 比较右边的值：数字、属性、「系数 × 属性」（写成「预算的 80%」） */
function valueArg(e: Expr, ty: ObjectTypeDef | null): PhraseArg | null {
  if (e.k === "bin" && e.op === "*") {
    const [k, x] = e.l.k === "lit" ? [e.l, e.r] : [e.r, e.l];
    const p = propOf(x, ty);
    if (k.k === "lit" && typeof k.v === "number" && p) return P(msg("segment::{prop}的 {pct}%"), { prop: p.title || p.name, pct: fmtNum(Math.round(k.v * 10000) / 100) });
    return null;
  }
  const p = e.k === "prop" || e.k === "ref" ? propOf(e, ty) : null;
  if (p) return p.title || p.name;
  return litArg(e, null);
}

/**
 * 分群的一句话：「最近 7 天 ROAS（平台口径）高于 3，并且最近 7 天花费高于 10,000 的广告活动」。
 * 一律从实际条件生成：认不出的写法写成「按条件「…」圈出的{type}」，不用说明（description）代替——
 * 走查 11 严重 4：说明写「上个月」，实际条件是全部时间，卡上照着说明写了「上个月」。lang 不给时用当前语言。
 */
export function segmentSentence(seg: Pick<SegmentDef, "on" | "where" | "window" | "description">, cat: ReadableCatalog, lang?: Locale): string {
  const run = () => say(segmentPhrase(seg, cat));
  return lang ? inLocale(lang, run) : run();
}

/** 同一句话的结构（不绑语言）：确认卡等落库的地方存它（toMsg），显示时按界面语言翻 */
export function segmentPhrase(seg: Pick<SegmentDef, "on" | "where" | "window" | "description">, cat: ReadableCatalog): Phrase {
  const type = typeDefOf(cat.def, cat.core, seg.on)?.title || seg.on;
  const parsed = tryParseExpr(seg.where);
  const cond = "expr" in parsed ? segmentCond(parsed.expr, seg, cat) : null;
  if (cond) return P(msg("segment::{cond}的{type}"), { cond, type });
  const where = seg.where?.trim();
  return where ? P(msg("segment::按条件「{where}」圈出的{type}"), { where: where.slice(0, 200), type }) : P(msg("segment::按条件圈出的{type}"), { type });
}

/** 确认卡上能改的阈值：和数字比较的 metric() / 属性 / daysInRow 的值与天数（pos、len 是条件里那段数字的位置） */
export type SegmentKnob = { label: string; value: number; pos: number; len: number };

const NUM_AT = /^-?\s*(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/;

export function segmentKnobs(seg: Pick<SegmentDef, "on" | "where">, cat: ReadableCatalog, lang?: Locale): SegmentKnob[] {
  const run = () => segmentKnobsPhrase(seg, cat).map((k) => ({ ...k, label: sayArg(k.label) }));
  return lang ? inLocale(lang, run) : run();
}

/** 同上，标签是结构（指标、属性标题是用户内容；「连续天数」跟着显示语言） */
export function segmentKnobsPhrase(seg: Pick<SegmentDef, "on" | "where">, cat: ReadableCatalog): (Omit<SegmentKnob, "label"> & { label: Phrase })[] {
  const run = () => {
    const parsed = tryParseExpr(seg.where);
    if (!("expr" in parsed)) return [];
    const ty = typeDefOf(cat.def, cat.core, seg.on);
    const out: (Omit<SegmentKnob, "label"> & { label: Phrase })[] = [];
    const num = (e: Expr, label: string | Phrase) => {
      if (e.k !== "lit" || typeof e.v !== "number") return;
      const m = NUM_AT.exec(seg.where.slice(e.pos));
      if (m) out.push({ label: typeof label === "string" ? P("{text}", { text: label }) : label, value: e.v, pos: e.pos, len: m[0].length });
    };
    const metricTitle = (n: Expr | undefined) => (n?.k === "lit" && typeof n.v === "string" ? metricDefOf(cat.def, cat.core, n.v)?.def.title || n.v : "");
    const walk = (e: Expr): void => {
      if (e.k === "bin" && (e.op === "&&" || e.op === "||")) {
        walk(e.l);
        return walk(e.r);
      }
      if (e.k === "un") return walk(e.x);
      if (e.k !== "bin") return;
      const side = (x: Expr, other: Expr) => {
        if (x.k === "call" && x.fn === "metric") num(other, metricTitle(x.args[0]));
        else if (x.k === "call" && x.fn === "stock") num(other, P(seg.on === "product" || seg.on.endsWith(".product") ? msg("segment::这件商品现在的可售库存") : msg("segment::主推商品现在的可售库存")));
        else if (x.k === "call" && x.fn === "daysInRow") {
          num(x.args[2], metricTitle(x.args[0]));
          num(other, P(msg("segment::连续天数")));
        } else {
          const p = x.k === "prop" || x.k === "ref" ? propOf(x, ty) : null;
          if (p) num(other, p.title || p.name);
        }
      };
      side(e.l, e.r);
      side(e.r, e.l);
    };
    walk(parsed.expr);
    return out.sort((a, b) => a.pos - b.pos);
  };
  return run();
}

/** 把条件里一处阈值换成新数字 */
export const setSegmentNumber = (where: string, k: Pick<SegmentKnob, "pos" | "len">, value: number): string => where.slice(0, k.pos) + String(value) + where.slice(k.pos + k.len);

/** 条件里有不写期间的 metric()（期间按分群的 window，确认卡上可以改） */
export const segmentUsesWindow = (where: string): boolean => /metric\(\s*['"][^'"]+['"]\s*\)/.test(where);

/** 卡上改了阈值后的条件：按原条件里的位置从后往前换（每个数字都换成 values 里的值） */
export function writeKnobs(original: string, knobs: Pick<SegmentKnob, "pos" | "len">[], values: number[]): string {
  let out = original;
  knobs
    .map((k, i) => ({ k, v: values[i] }))
    .sort((a, b) => b.k.pos - a.k.pos)
    .forEach(({ k, v }) => (out = setSegmentNumber(out, k, Number.isFinite(v) ? v : 0)));
  return out;
}

/** 从现在的条件里读回每个阈值（只改过这些数字时）；对不上时返回 null */
export function readKnobs(original: string, knobs: Pick<SegmentKnob, "pos" | "len" | "value">[], current: string): number[] | null {
  if (current === original) return knobs.map((k) => k.value);
  const out: number[] = [];
  let shift = 0;
  let prevEnd = 0;
  for (const k of [...knobs].sort((a, b) => a.pos - b.pos)) {
    if (original.slice(prevEnd, k.pos) !== current.slice(prevEnd + shift, k.pos + shift)) return null;
    const m = NUM_AT.exec(current.slice(k.pos + shift));
    if (!m) return null;
    out.push(Number(m[0].replace(/\s+/g, "")));
    shift += m[0].length - k.len;
    prevEnd = k.pos + k.len;
  }
  return original.slice(prevEnd) === current.slice(prevEnd + shift) ? out : null;
}

// ── 负责人（P1 N2）：规则与「负责人怎么定」写成句子 ──

const OWNER_RULE: Record<"prefix" | "regex" | "both" | "where" | "is" | "suffix" | "contains", [string, string]> = {
  is: [msg("owner::{prop}是{values}的{type} → 负责人 {user}"), msg("owner::{prop}是{values}的 {n} 个{type} → 负责人 {user}")],
  suffix: [msg("owner::{prop}以「{suffix}」结尾的{type} → 负责人 {user}"), msg("owner::{prop}以「{suffix}」结尾的 {n} 个{type} → 负责人 {user}")],
  contains: [msg("owner::{prop}包含「{text}」的{type} → 负责人 {user}"), msg("owner::{prop}包含「{text}」的 {n} 个{type} → 负责人 {user}")],
  prefix: [msg("owner::{prop}以「{prefix}」开头的{type} → 负责人 {user}"), msg("owner::{prop}以「{prefix}」开头的 {n} 个{type} → 负责人 {user}")],
  regex: [msg("owner::{prop}符合「{regex}」的{type} → 负责人 {user}"), msg("owner::{prop}符合「{regex}」的 {n} 个{type} → 负责人 {user}")],
  both: [msg("owner::{prop}以「{prefix}」开头、并且符合「{regex}」的{type} → 负责人 {user}"), msg("owner::{prop}以「{prefix}」开头、并且符合「{regex}」的 {n} 个{type} → 负责人 {user}")],
  where: [msg("owner::满足条件的{type} → 负责人 {user}"), msg("owner::满足条件的 {n} 个{type} → 负责人 {user}")],
};

/**
 * 一条负责人规则：「名称以「JP_」开头的 12 个广告活动 → 负责人 Yuki」（count 不给时不写数量）。
 * type、prop、user 是业务名（类型标题、属性标题、成员名字）。
 */
export function ownerRuleSentence(rule: Pick<OwnerRuleDef, "match">, o: { type: string; prop: string; user: PhraseArg; count?: number }): Phrase {
  const m = rule.match;
  const params: Record<string, PhraseArg> = { type: o.type, prop: o.prop, user: o.user };
  if (o.count !== undefined) params.n = fmtNum(o.count);
  const n = o.count === undefined ? 0 : 1;
  // 简单的正则写成业务话（走查 12 G6：负责人卡上露「^王丽$」）
  const words = !m.prefix && m.regex ? regexWords(m.regex) : null;
  if (words?.kind === "is") return P(OWNER_RULE.is[n], { ...params, values: words.values.map((v): PhraseArg => P(msg("owner::「{v}」"), { v })).reduce((a, b) => P(msg("owner::{a}或{b}"), { a, b })) });
  if (words?.kind === "prefix") return P(OWNER_RULE.prefix[n], { ...params, prefix: words.text });
  if (words?.kind === "suffix") return P(OWNER_RULE.suffix[n], { ...params, suffix: words.text });
  if (words?.kind === "contains") return P(OWNER_RULE.contains[n], { ...params, text: words.text });
  const kind = m.prefix && m.regex ? "both" : m.prefix ? "prefix" : m.regex ? "regex" : "where";
  if (m.prefix) params.prefix = m.prefix;
  if (m.regex) params.regex = m.regex;
  return P(OWNER_RULE[kind][n], params);
}

/** 正则里一段纯文字（转义的符号还原；有别的特殊符号就不是纯文字） */
function regexLiteral(src: string): string | null {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      const nx = src[i + 1];
      if (nx === undefined || /[A-Za-z0-9]/.test(nx)) return null;
      out += nx;
      i++;
    } else if ("^$.|?*+()[]{}".includes(c)) return null;
    else out += c;
  }
  return out || null;
}

/**
 * 简单的正则读成业务话：^A$ → 是 A；^(A|B)$ → 是 A 或 B；^A → 以 A 开头；A$ → 以 A 结尾；A → 包含 A。别的写法返回 null（照原样写「符合」）
 */
export function regexWords(re: string): { kind: "is"; values: string[] } | { kind: "prefix" | "suffix" | "contains"; text: string } | null {
  const start = re.startsWith("^");
  const end = re.endsWith("$") && !re.endsWith("\\$");
  const body = re.slice(start ? 1 : 0, end ? -1 : undefined);
  if (start && end) {
    const alt = /^\((?:\?:)?(.*)\)$/.exec(body);
    const parts = alt ? alt[1].split("|") : [body];
    const values = parts.map(regexLiteral);
    return values.every((v): v is string => !!v) ? { kind: "is", values } : null;
  }
  const lit = regexLiteral(body);
  if (!lit) return null;
  return start ? { kind: "prefix", text: lit } : end ? { kind: "suffix", text: lit } : { kind: "contains", text: lit };
}

/** owner.from 指向的关系与对端类型（只走一跳）；认不出返回 null */
export function ownerFromPeer(ty: Pick<ObjectTypeDef, "name" | "owner">, cat: ReadableCatalog): { link: LinkDef; peer: ObjectTypeDef | null; out: boolean } | null {
  const name = ty.owner?.from ? OWNER_FROM.exec(ty.owner.from)?.[1] : undefined;
  if (!name) return null;
  const l = cat.def.links.find((x) => x.name === name || x.name.endsWith(`.${name}`)) ?? cat.core?.links.find((x) => x.name === name);
  if (!l) return null;
  const out = l.from === ty.name || l.from.endsWith(`.${ty.name}`) || ty.name.endsWith(`.${l.from}`);
  return { link: l, peer: typeDefOf(cat.def, cat.core, out ? l.to : l.from), out };
}

/**
 * 类型的负责人怎么定，按取值顺序（单个对象手动指定的不在这里）：
 * 「看「负责人」这一项」→「（没填时）跟着所属营销活动的负责人」→「（还没有负责人时：）名称以 JP_ 开头的广告活动 → 负责人 Yuki」。
 * 类型没配负责人时返回空数组。userName：成员 id → 名字。
 */
export function ownerSentences(ty: ObjectTypeDef, cat: ReadableCatalog, userName: (id: string) => PhraseArg): Phrase[] {
  const o = ty.owner;
  if (!o) return [];
  const out: Phrase[] = [];
  if (o.property) out.push(P(msg("owner::看「{prop}」这一项"), { prop: ty.properties.find((p) => p.name === o.property)?.title || o.property }));
  if (o.byName) {
    const prop = ty.properties.find((p) => p.name === o.byName)?.title || o.byName;
    out.push(P(out.length ? msg("owner::没填时按「{prop}」的姓名或邮箱对应成员") : msg("owner::按「{prop}」的姓名或邮箱对应成员"), { prop }));
  }
  if (o.from) {
    const r = ownerFromPeer(ty, cat);
    const peer = r?.peer?.title || r?.peer?.name || o.from;
    out.push(P(out.length ? msg("owner::没填时跟着所属{peer}的负责人") : msg("owner::跟着所属{peer}的负责人"), { peer }));
  }
  for (const r of o.rules ?? []) {
    const rule = ownerRuleSentence(r, { type: ty.title || ty.name, prop: ty.properties.find((p) => p.name === r.match.property)?.title || r.match.property, user: userName(r.user) });
    out.push(out.length ? P(msg("owner::还没有负责人时：{rule}"), { rule }) : rule);
  }
  return out;
}

/** 已经离开工作空间的成员：「Yuki（已离开）」（结构，跟着显示语言） */
export const ownerLeft = (name: string): Phrase => P(msg("{name}（已离开）"), { name });
/** 没有负责人（结构） */
export const NO_OWNER: Phrase = P(msg("没有负责人"));

// ── 自动规则（P1 N7）用到的分群小句：条件本身（不带类型）、整体指标的比较、数字格式 ──

/** 分群条件那一段的结构（不绑语言）；认不出返回 null */
export function segmentConditionPhrase(seg: Pick<SegmentDef, "on" | "where" | "window">, cat: ReadableCatalog): Phrase | null {
  const parsed = tryParseExpr(seg.where);
  return "expr" in parsed ? segmentCond(parsed.expr, seg, cat) : null;
}

/** 指标和一个数比较的结构（不绑语言） */
export const metricConditionPhrase = (o: { metric: string; period: string; op: string; value: number }): Phrase =>
  P(METRIC_CMP[o.op] ?? METRIC_CMP[">"], { period: periodArg(o.period), metric: o.metric, value: fmtNum(o.value) });

/** 分群条件那一段（「ROAS（平台口径）连续 3 天低于 1.5」）；认不出返回 null。lang 不给时用当前语言 */
export function segmentCondition(seg: Pick<SegmentDef, "on" | "where" | "window">, cat: ReadableCatalog, lang?: Locale): string | null {
  const run = () => {
    const parsed = tryParseExpr(seg.where);
    const c = "expr" in parsed ? segmentCond(parsed.expr, seg, cat) : null;
    return c ? say(c) : null;
  };
  return lang ? inLocale(lang, run) : run();
}

/** 指标和一个数比较（「今天花费高于 1,000」）；period 是预设名或已经写好的期间文字 */
export function metricCondition(o: { metric: string; period: string; op: string; value: number }, lang?: Locale): string {
  const run = () => say(P(METRIC_CMP[o.op] ?? METRIC_CMP[">"], { period: periodArg(o.period), metric: o.metric, value: fmtNum(o.value) }));
  return lang ? inLocale(lang, run) : run();
}

/** 句子里的数字（按语言加千分位） */
export const readableNumber = (n: number, lang?: Locale): string => (lang ? inLocale(lang, () => fmtNum(n)) : fmtNum(n));
