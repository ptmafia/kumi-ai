/**
 * 选择题选项、确认卡依据里的数字有没有出处（真实模型走查 9，严重 3）：模型自编、算错的数字进了选择题（B 第 5 步「¥1,187,000」
 * preview_metric 没算过），评审人靠的「预览 9 月 = 32%」也不对。做法和 show_card 的出处核对一样：数字要能在本会话的试算结果
 * （preview_metric，以及 compute_metric、周报核对）里找到，按显示的精度比。
 *
 * 只核「像算出来的数」：带币种符号或币种代码、百分比、带小数、或者 ≥ 1000 的数；日期、时间、年份、「第 3 步」「8 条」这种小整数不核。
 * 百分比也认「两个算出来的数相除」（「8 ÷ 25 = 32%」「比周报少 4.6%」）；金额、件数不认加减出来的数（B 的错数正是两个数相减）。
 * 纯函数，前后端共用。
 */

export type ShownNumber = {
  /** 原文（「¥1,187,000」「32%」「113.5 万」） */
  text: string;
  /** 按单位换算后的值（万 → × 10000；百分比是百分数本身，32% → 32） */
  value: number;
  /** 按显示精度允许的误差（同一单位） */
  tolerance: number;
  percent: boolean;
};

const SCALE: Record<string, number> = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8, k: 1e3, K: 1e3, M: 1e6, m: 1e6 };
const NUMBER = /([¥$€£￥]|(?:CNY|USD|JPY|EUR|RMB|HKD)\s?)?\s*(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(%|％|万|萬|亿|億|k|K|M\b)?/g;
/** 先去掉不核的：编号（M1014、Q3，走查 11 一般 4：会员号被当成没出处的数）、日期、时间、时区偏移、年份、版本号 */
const SKIP = [/\b(?!(?:CNY|USD|JPY|EUR|RMB|HKD)\d)[A-Za-z]+[-_]?\d+\b/g, /\d{4}[-/年.]\d{1,2}(?:[-/月.]\d{1,2}日?)?/g, /\d{1,2}[/月]\d{1,2}日?/g, /\d{1,2}:\d{2}(?::\d{2})?/g, /(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?\d{2})?/gi, /\bv\d+(?:\.\d+)*/gi, /(?:19|20)\d{2}\s*(?:年|年度|FY)/g, /第\s*\d+\s*[步题项行]/g];

/** 一段话里要核对的数字 */
export function shownNumbers(text: string): ShownNumber[] {
  let t = String(text ?? "");
  for (const re of SKIP) t = t.replace(re, " ");
  const out: ShownNumber[] = [];
  for (const m of t.matchAll(NUMBER)) {
    const [whole, cur, raw, unit] = m;
    const n = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
    const percent = unit === "%" || unit === "％";
    const scale = unit && SCALE[unit] ? SCALE[unit] : 1;
    const money = !!cur;
    const year = !money && !percent && !decimals && scale === 1 && n >= 1900 && n <= 2100;
    if (!(money || percent || decimals > 0 || scale > 1 || Math.abs(n) >= 1000) || year) continue;
    out.push({ text: whole.trim(), value: n * scale, tolerance: Math.max(0.5 * 10 ** -decimals * scale, 1e-9), percent });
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

/** 这个数能不能在算出来的数里找到（按显示精度；百分比还认 × 100、两个数相除、相对变化） */
export function isBacked(n: ShownNumber, values: number[]): boolean {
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

// ---------------------------------------------------------------- 阈值、条数

/**
 * 用户可调的阈值 / 参数（「投入产出比低于 1.5 的活动」「订单金额超过 1000 的会员」「满 200 减 30」）不是算出来的数，
 * 不要求能在试算结果里找到（真实模型走查 12 N11：选项里的 1.5 被当成试算数退回 5 次，助手停下等用户）。去掉后再核其余的数。
 */
// i18n-ignore：用来匹配的词表，不是界面文案
const NUM = String.raw`[¥$€£￥]?\s*-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[¥$€£￥]?\s*-?\d+(?:\.\d+)?`;
// i18n-ignore：用来匹配的词表
const THRESHOLD_BEFORE = new RegExp(String.raw`(不低于|不少于|不高于|不超过|不小于|不大于|不足|高于|低于|超过|大于|小于|多于|少于|至少|至多|最少|最多|达到|门槛|阈值|满|>=|<=|≥|≤|>|<|＞|＜|above|below|over|under|at least|at most|more than|less than)\s*(?:${NUM})\s*(?:%|％|万|萬|亿|億|元|块|倍|k|K)?`, "gi");
// i18n-ignore：用来匹配的词表
const THRESHOLD_AFTER = new RegExp(String.raw`(?:${NUM})\s*(?:%|％|万|萬|亿|億|元|块|倍)?\s*(及以上|及以下|以上|以下|以内|起|封顶|或以上|或以下|or more|or less|以上の|以下の)`, "gi");

export function stripThresholds(text: string): string {
  return String(text ?? "").replace(THRESHOLD_BEFORE, " ").replace(THRESHOLD_AFTER, " ");
}

/**
 * 一段话里的条数（「20 场活动」「8 家门店」「40 条流水」「20 位会员」）：小整数平时不核，但写在第 1 步定范围的选项里时
 * 多半是模型自己数的附件行数（真实模型走查 12 N12：「16 场活动」实际 20 场）。返回原文与值。
 */
// i18n-ignore：用来匹配的词表
const COUNT_UNIT = /(\d{1,3}(?:,\d{3})*|\d+)\s*(场|条|行|家|位|名|笔|篇|人)(?![均次])/g;
export function shownCounts(text: string): ShownNumber[] {
  let t = String(text ?? "");
  for (const re of SKIP) t = t.replace(re, " ");
  const out: ShownNumber[] = [];
  for (const m of t.matchAll(COUNT_UNIT)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 1) out.push({ text: m[0].trim(), value: n, tolerance: 1e-9, percent: false });
  }
  return out;
}

/** 几段话里找不到出处的条数（原文，去重） */
export function unbackedCounts(texts: (string | undefined)[], values: number[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const n of shownCounts(t ?? "")) if (!isBacked(n, values) && !out.includes(n.text)) out.push(n.text);
  return out;
}
