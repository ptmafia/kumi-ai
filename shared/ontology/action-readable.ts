/**
 * 动作的句子（P1 设计 §3.2；计划 N3）：前置条件、强制确认、集成动作写成人话。确定性纯函数，前后端共用，不依赖 src/、server/。
 * - preconditionSentence：「只在状态不是已暂停时才能执行」（认得的形态：属性和值比较、没填 / 已填、取值列表、并且 / 或者；认不出来返回 null，调用方不显示）
 * - approvalSentence：「调整超过 20% 时先请你确认（自动运行也不跳过）」——note 是本体作者写的
 * - integrationActionSentence：「会改 Meta 广告里的设置」
 * - automatableSentence：「可在自动规则里自动执行」
 * - reviewSentence：「调整后的日预算超过 ¥10,000 时，先请主管评审（评审人：王主管）」（P1 N4）
 * 句式与 readable.ts 的条件短句同一套源文案（「{prop}是 {value}」…），已有三语翻译。
 */
import { LOCALE_TAG, msg, translate, type Locale } from "../i18n/index.ts";
import { tryParseExpr, type Expr } from "./expr.ts";
import { PLATFORM_LABELS } from "./labels.ts";
import type { Platform, PropertyDef } from "./types.ts";

/** 句子里用到的属性：名字 → 标题、类型、选项（确认卡上只带这些，不带整份定义） */
export type PropLite = Pick<PropertyDef, "name" | "title" | "type"> & { options?: { value: string; label?: string }[] };

const SEP: Record<Locale, string> = { zh: "、", ja: "、", en: ", " };
/** 中文、日文里半角英数和汉字假名相邻时补一个半角空格（copy-style 第 9 条） */
const spaced = (s: string, lang: Locale) =>
  lang === "en" ? s : s.replace(/([A-Za-z0-9%])([぀-ヿ㐀-鿿])/g, "$1 $2").replace(/([぀-ヿ㐀-鿿])([A-Za-z0-9])/g, "$1 $2");
/** 「」两边不留空格（模板里给英文与数字留的空格对加了「」的词多余） */
const unspaceQuotes = (s: string) => s.replace(/ +(?=「)/g, "").replace(/(?<=」) +/g, "");
const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" };

function propOf(e: Expr, props: PropLite[]): PropLite | null {
  const name = e.k === "prop" ? e.name : e.k === "ref" && (e.root === "this" || e.root === "object") ? e.name : null;
  if (!name) return null;
  return props.find((p) => p.name === name) ?? { name, title: name, type: "text" };
}

function lit(e: Expr, p: PropLite | null, lang: Locale): string | null {
  if (e.k === "un" && e.op === "-" && e.x.k === "lit" && typeof e.x.v === "number") return new Intl.NumberFormat(LOCALE_TAG[lang]).format(-e.x.v);
  if (e.k !== "lit" || e.v === null) return null;
  if (typeof e.v === "number") return new Intl.NumberFormat(LOCALE_TAG[lang]).format(e.v);
  if (typeof e.v === "boolean") return translate(lang, e.v ? msg("是") : msg("否"));
  return p?.options?.find((o) => o.value === e.v)?.label || statusValueLabel(p, String(e.v), lang) || String(e.v);
}

/**
 * 状态类属性的平台原值（界面扫描 M8：「只在状态不是 paused 时才能执行」）：属性没写选项标签、值是广告平台常见的状态词时写成人话。
 * 只认状态类属性（标识里有 status / state，或标题里有「状态」），别的属性里同样的词不动。
 */
const STATUS_VALUE_LABEL: Record<string, ReturnType<typeof msg>> = {
  active: msg("投放中"),
  enabled: msg("投放中"),
  paused: msg("已暂停"),
  archived: msg("已归档"),
  deleted: msg("已删除"),
  removed: msg("已删除"),
};
function statusValueLabel(p: PropLite | null, v: string, lang: Locale): string | null {
  if (!p || !(/(^|_)(status|state)$/i.test(p.name) || /状态|状態|status/i.test(p.title ?? ""))) return null;
  const m = STATUS_VALUE_LABEL[v.toLowerCase()];
  if (!m) return null;
  // 中文、日文里加「」：和句子里的其他字区分开（「只在状态不是「已暂停」时才能执行」），前后不留模板里给英文数字留的空格
  return lang === "en" ? translate(lang, m) : `「${translate(lang, m)}」`;
}

/** 同一个属性的若干个「== 值」用「或者」连起来：当成取值列表 */
function sameEqList(e: Expr, props: PropLite[], lang: Locale): { p: PropLite; values: string[] } | null {
  if (e.k === "bin" && e.op === "||") {
    const a = sameEqList(e.l, props, lang);
    const b = sameEqList(e.r, props, lang);
    return a && b && a.p.name === b.p.name ? { p: a.p, values: [...a.values, ...b.values] } : null;
  }
  if (e.k === "bin" && e.op === "==") {
    const p = propOf(e.l, props);
    const v = p ? lit(e.r, p, lang) : null;
    return p && v !== null ? { p, values: [v] } : null;
  }
  return null;
}

/** 一个条件写成短句；认不出来返回 null */
export function conditionText(e: Expr, props: PropLite[], lang: Locale): string | null {
  const tr = (s: string, p: Record<string, string | number>) => translate(lang, s, p);
  const list = sameEqList(e, props, lang);
  // 不同的原值可能是同一个说法（active / enabled 都是「投放中」）：去重，只剩一个时就是「是 …」
  const values = list ? [...new Set(list.values)] : [];
  if (list && values.length > 1) return tr(msg("{prop}是 {values} 之一"), { prop: list.p.title || list.p.name, values: values.join(SEP[lang]) });
  if (list && list.values.length > 1) return tr(msg("{prop}是 {value}"), { prop: list.p.title || list.p.name, value: values[0] });
  if (e.k === "bin" && (e.op === "&&" || e.op === "||")) {
    const a = conditionText(e.l, props, lang);
    const b = conditionText(e.r, props, lang);
    if (!a || !b) return null;
    return tr(e.op === "&&" ? msg("{a}并且{b}") : msg("{a}或者{b}"), { a, b });
  }
  if (e.k === "in") {
    const p = propOf(e.x, props);
    const vals = e.list.map((x) => lit(x, p, lang));
    if (p && vals.every((v): v is string => v !== null)) return tr(msg("{prop}是 {values} 之一"), { prop: p.title || p.name, values: vals.join(SEP[lang]) });
    return null;
  }
  if (e.k !== "bin" || !(e.op in FLIP)) return null;
  let l = e.l;
  let r = e.r;
  let op = e.op as string;
  if (!propOf(l, props) && propOf(r, props)) {
    [l, r] = [r, l];
    op = FLIP[op];
  }
  const p = propOf(l, props);
  if (!p) return null;
  const prop = p.title || p.name;
  if (r.k === "lit" && r.v === null) return op === "==" ? tr(msg("{prop}没填"), { prop }) : op === "!=" ? tr(msg("{prop}已填"), { prop }) : null;
  const q = propOf(r, props);
  const value = q ? q.title || q.name : lit(r, p, lang);
  if (value === null) return null;
  const table: Record<string, string> = { "==": msg("{prop}是 {value}"), "!=": msg("{prop}不是 {value}"), ">": msg("{prop}大于 {value}"), ">=": msg("{prop}至少为 {value}"), "<": msg("{prop}小于 {value}"), "<=": msg("{prop}不超过 {value}") };
  return tr(table[op], { prop, value });
}

/** 前置条件：「只在状态不是 paused 时才能执行」；认不出来返回 null */
export function preconditionSentence(src: string, props: PropLite[], lang: Locale): string | null {
  const parsed = tryParseExpr(src);
  if (!("expr" in parsed)) return null;
  const c = conditionText(parsed.expr, props, lang);
  return c ? unspaceQuotes(spaced(translate(lang, msg("只在{condition}时才能执行"), { condition: c }), lang)) : null;
}

/** 强制确认：「调整超过 20% 时先请你确认（自动运行也不跳过）」 */
export const approvalSentence = (note: string, lang: Locale) => translate(lang, msg("{note}（自动运行也不跳过）"), { note });

/** 集成动作：「会改 Meta 广告里的设置」（平台按绑定的标准写动作，去重） */
export function integrationActionSentence(standards: string[], lang: Locale): string {
  const platforms = [...new Set(standards.map((s) => s.split(".")[0]))].map((p) => PLATFORM_LABELS[p as Platform] || p);
  return translate(lang, msg("会改 {platforms} 里的设置"), { platforms: platforms.join(SEP[lang]) });
}

/** 评审人的称呼：三种角色写成人话，成员按调用方给的名字（没有名字时原样，通常是邮箱） */
export function reviewerLabel(ref: string, lang: Locale, names?: ReadonlyMap<string, string>): string {
  if (ref === "role:owner") return translate(lang, msg("工作空间所有者"));
  if (ref === "role:core_maintainer") return translate(lang, msg("公共本体的管理者"));
  if (ref === "role:scenario_owner") return translate(lang, msg("场景所有者"));
  return names?.get(ref) ?? ref;
}

/** 主管评审：「调整后的日预算超过 ¥10,000 时，先请主管评审（评审人：王主管）」——note 是本体作者写的 */
export function reviewSentence(note: string, reviewers: string[], lang: Locale): string {
  return reviewers.length ? translate(lang, msg("{note}（评审人：{who}）"), { note, who: reviewers.join(SEP[lang]) }) : note;
}

/** 允许自动规则自动执行 */
export const automatableSentence = (lang: Locale) => translate(lang, msg("可在自动规则里自动执行"));
