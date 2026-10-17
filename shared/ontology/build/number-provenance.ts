/**
 * 选择题选项、确认卡依据里的数字有没有出处（真实模型走查 9，严重 3）：模型自编、算错的数字进了选择题（B 第 5 步「¥1,187,000」
 * preview_metric 没算过），评审人靠的「预览 9 月 = 32%」也不对。做法和 show_card 的出处核对一样：数字要能在本会话的试算结果
 * （preview_metric，以及 compute_metric、周报核对）里找到，按显示的精度比。
 *
 * 只核「像算出来的数」：带币种符号或币种代码、百分比、带小数、或者 ≥ 1000 的数；日期、时间、年份、「第 3 步」「8 条」这种小整数不核。
 * 百分比也认「两个算出来的数相除」（「8 ÷ 25 = 32%」「比周报少 4.6%」）；金额、件数不认加减出来的数（B 的错数正是两个数相减）。
 * 数的写法按各地习惯认（1,234.56 / 1.234,56 / 1 234,56 / 32,5 %，shared/locale-numbers.ts）：「1.234」这种两种读法都通的，任何一种有出处都算有。
 * 纯函数，前后端共用。
 */
import { TEXT_NUMBER_SOURCE, writtenReadings } from "../../locale-numbers.ts";

export type ShownNumber = {
  /** 原文（「¥1,187,000」「32%」「113.5 万」） */
  text: string;
  /** 按单位换算后的值（万 → × 10000；百分比是百分数本身，32% → 32） */
  value: number;
  /** 按显示精度允许的误差（同一单位） */
  tolerance: number;
  percent: boolean;
  /** 各地写法下的其他读法（「1.234」= 1.234 或 1234）：value / tolerance 同上 */
  alts?: { value: number; tolerance: number }[];
};

const SCALE: Record<string, number> = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8, k: 1e3, K: 1e3, M: 1e6, m: 1e6 };
const NUMBER = new RegExp(String.raw`([¥$€£￥₩₫฿]|R\$|Rp\s?|(?:CNY|USD|JPY|EUR|RMB|HKD|KRW|BRL|IDR|VND)\s?)?\s*(?<![\d.,])(-?${TEXT_NUMBER_SOURCE})\s*(%|％|万|萬|亿|億|k|K|M\b)?`, "g");
/** 先去掉不核的：编号（M1014、Q3，走查 11 一般 4：会员号被当成没出处的数）、日期、时间、时区偏移、年份、版本号 */
const SKIP = [/\b(?!(?:CNY|USD|JPY|EUR|RMB|HKD)\d)[A-Za-z]+[-_]?\d+\b/g, /\d{4}[-/年.]\d{1,2}(?:[-/月.]\d{1,2}日?)?/g, /\d{1,2}[/月]\d{1,2}日?/g, /\d{1,2}:\d{2}(?::\d{2})?/g, /(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?\d{2})?/gi, /\bv\d+(?:\.\d+)*/gi, /(?:19|20)\d{2}\s*(?:年|年度|FY)/g];

/** 一段话里要核对的数字 */
export function shownNumbers(text: string): ShownNumber[] {
  let t = String(text ?? "");
  for (const re of SKIP) t = t.replace(re, " ");
  const out: ShownNumber[] = [];
  for (const m of t.matchAll(NUMBER)) {
    const [whole, cur, raw, unit] = m;
    const rs = writtenReadings(raw);
    if (!rs.length) continue;
    const n = rs[0].value;
    const decimals = rs[0].decimals;
    const percent = unit === "%" || unit === "％";
    const scale = unit && SCALE[unit] ? SCALE[unit] : 1;
    const money = !!cur;
    const year = !money && !percent && !decimals && scale === 1 && n >= 1900 && n <= 2100;
    if (!(money || percent || decimals > 0 || scale > 1 || Math.abs(n) >= 1000) || year) continue;
    const alts = rs.slice(1).map((r) => ({ value: r.value * scale, tolerance: Math.max(0.5 * 10 ** -r.decimals * scale, 1e-9) }));
    out.push({ text: whole.trim(), value: n * scale, tolerance: Math.max(0.5 * 10 ** -decimals * scale, 1e-9), percent, ...(alts.length ? { alts } : {}) });
  }
  return out;
}

/** 结果里所有的数（递归；跳过明显不是数值的键：时间戳、版本号、行数） */
export function collectNumbers(v: unknown, out: number[] = [], depth = 0): number[] {
  if (depth > 8 || out.length > 5000) return out;
  if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  else if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) out.push(Number(v));
  else if (Array.isArray(v)) for (const x of v) collectNumbers(x, out, depth + 1);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!/^(at|updatedAt|createdAt|fetchedAt|asOf|v|version)$/.test(k)) collectNumbers(x, out, depth + 1);
  return out;
}

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol + Math.abs(b) * 1e-9;

/** 这个数能不能在算出来的数里找到（按显示精度；百分比还认 × 100、两个数相除、相对变化）；几种读法任何一种找得到都算 */
export function isBacked(n: ShownNumber, values: number[]): boolean {
  return backedOne(n, values) || !!n.alts?.some((a) => backedOne({ ...n, ...a }, values));
}

function backedOne(n: ShownNumber, values: number[]): boolean {
  for (const v of values) {
    if (close(n.value, v, n.tolerance)) return true;
    if (n.percent && close(n.value, v * 100, n.tolerance)) return true;
    if (!n.percent && n.value < 0 && close(-n.value, v, n.tolerance)) return true;
  }
  if (!n.percent) return false;
  const vs = [...new Set(values.filter((x) => x !== 0))].slice(0, 400);
  for (const a of vs)
    for (const b of vs) {
      if (a === b) continue;
      if (close(n.value, (a / b) * 100, n.tolerance)) return true;
      if (close(Math.abs(n.value), Math.abs(((a - b) / b) * 100), n.tolerance)) return true;
    }
  return false;
}

/** 几段话里找不到出处的数字（原文，去重） */
export function unbackedNumbers(texts: (string | undefined)[], values: number[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const n of shownNumbers(t ?? "")) if (!isBacked(n, values) && !out.includes(n.text)) out.push(n.text);
  return out;
}

// ---------------------------------------------------------------- 选项声明：阈值、试算引用、条数（语言无关设计 3.1，WP10）

/**
 * 选项上声明的、用户可调的阈值（「ROAS 低于 1.5 的活动」= x-kumi-threshold { cmp: "lt", value: 1.5 }）：是参数、不是试算结果，
 * 不要求出处（真实模型走查 12 N11：1.5 被当成试算数退回 5 次）。按声明认，不按「低于 / 미만 / below」这类字眼认（审计 #16）。
 */
export function declaredThresholds(o: { "x-kumi-threshold"?: unknown }): number[] {
  const t = o["x-kumi-threshold"];
  return (Array.isArray(t) ? t : t === undefined ? [] : [t]).flatMap((x) => (x && typeof x === "object" && typeof (x as { value?: unknown }).value === "number" ? [(x as { value: number }).value] : []));
}

/** 去掉等于声明阈值的数（按显示精度比；百分比阈值写 1.5 或 0.015 都认） */
const notThreshold = (n: ShownNumber, thresholds: number[]) => !thresholds.length || !isBacked(n, thresholds);

/** 一段话里要核对、又不是声明阈值的数 */
export function checkedNumbers(text: string, thresholds: number[] = []): ShownNumber[] {
  return shownNumbers(text).filter((n) => notThreshold(n, thresholds));
}

/** 一段话里写到的所有数（含小整数：「16개」「20 场」），按各地写法的第一种读法 */
export function writtenNumbers(text: string): number[] {
  let t = String(text ?? "");
  for (const re of SKIP) t = t.replace(re, " ");
  const out: number[] = [];
  for (const m of t.matchAll(new RegExp(`(?<![\\d.,])(${TEXT_NUMBER_SOURCE})`, "g"))) {
    for (const r of writtenReadings(m[1])) out.push(r.value);
  }
  return out;
}

/** 一次工具调用的结果（toolCallId → 工具名与解析后的值） */
export type ToolResultFact = { tool: string; value: unknown };
/**
 * 核对选项里的数要用到的本会话事实：
 * values 是试算类工具（preview_metric、compute_metric……）算出来的数；fileValues 是读文件类工具的数；results 按调用 id 查（previewRef、x-kumi-count.ref）。
 */
export type OptionFacts = { values: number[]; fileValues: number[]; results: Map<string, ToolResultFact>; fileTools: string[] };

export type OptionNumberIssue =
  | { kind: "unbacked"; option: string; numbers: string[] }
  | { kind: "ref_unresolved"; option: string; field: "x-kumi-binds.previewRef" | "x-kumi-count.ref"; ref: string }
  | { kind: "uncomputable_recommended"; option: string; ref: string }
  | { kind: "count_not_in_result"; option: string; ref: string; value: number }
  | { kind: "count_not_in_text"; option: string; value: number };

type DeclaredOption = { const?: unknown; title?: unknown; description?: unknown; "x-kumi-recommended"?: unknown; "x-kumi-binds"?: unknown; "x-kumi-threshold"?: unknown; "x-kumi-count"?: unknown };

/** 读文件的结果里能当「条数」的数：所有数，加上每一列不同取值的个数（「8 家门店」） */
function countsIn(v: unknown): number[] {
  const out = collectNumbers(v);
  const vc = v && typeof v === "object" ? (v as { valueCounts?: unknown }).valueCounts : undefined;
  if (vc && typeof vc === "object") for (const c of Object.values(vc as Record<string, unknown>)) if (c && typeof c === "object") out.push(Object.keys(c).length);
  return out;
}

/**
 * 一个选项里的数字核对（纯函数）。kind：metric 口径题（数要出自试算）、scope 定范围题（数要出自读文件或试算）。
 * - x-kumi-binds.previewRef 要能在本会话找到那次 preview_metric；那次算不出来（unavailable）时，这个选项不能是推荐项（审计 #69）；
 * - 说明里的数（金额、百分比、带小数或上千的数）要在本会话的结果里有出处；声明的阈值不核（#16）；
 * - x-kumi-count：ref 要是读文件那次调用、条数要在那次结果里（totalRows、某列不同取值个数），说明里也要写这个数（#28）。
 */
export function optionNumberIssues(o: DeclaredOption, kind: "metric" | "scope", facts: OptionFacts): OptionNumberIssue[] {
  const name = String(o.title ?? o.const ?? "");
  const out: OptionNumberIssue[] = [];
  const binds = o["x-kumi-binds"] && typeof o["x-kumi-binds"] === "object" ? (o["x-kumi-binds"] as { previewRef?: unknown }) : null;
  let own: number[] = [];
  if (binds && typeof binds.previewRef === "string") {
    const r = facts.results.get(binds.previewRef);
    if (!r || r.tool !== "preview_metric") out.push({ kind: "ref_unresolved", option: name, field: "x-kumi-binds.previewRef", ref: binds.previewRef });
    else if (r.value && typeof r.value === "object" && (r.value as { unavailable?: unknown }).unavailable !== undefined) {
      if (o["x-kumi-recommended"] === true) out.push({ kind: "uncomputable_recommended", option: name, ref: binds.previewRef });
    } else own = collectNumbers(r.value);
  }
  const count = o["x-kumi-count"] && typeof o["x-kumi-count"] === "object" ? (o["x-kumi-count"] as { ref?: unknown; value?: unknown }) : null;
  const text = typeof o.description === "string" ? o.description : "";
  if (count && typeof count.ref === "string" && typeof count.value === "number") {
    const r = facts.results.get(count.ref);
    if (!r || !facts.fileTools.includes(r.tool)) out.push({ kind: "ref_unresolved", option: name, field: "x-kumi-count.ref", ref: count.ref });
    else if (!countsIn(r.value).includes(count.value)) out.push({ kind: "count_not_in_result", option: name, ref: count.ref, value: count.value });
    else if (!writtenNumbers(`${String(o.title ?? "")} ${text}`).includes(count.value)) out.push({ kind: "count_not_in_text", option: name, value: count.value });
  }
  const values = [...own, ...facts.values, ...(kind === "scope" ? facts.fileValues : [])];
  const bad = [...new Set(checkedNumbers(text, declaredThresholds(o)).filter((n) => !isBacked(n, values)).map((n) => n.text))];
  if (bad.length) out.push({ kind: "unbacked", option: name, numbers: bad });
  return out;
}
