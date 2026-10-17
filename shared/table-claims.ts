/**
 * 回答里的「合计 / 总计 / 平均」数字与表格统计的核对（稳定性审查 I2：CSV 13 行金额合计应为 25467，模型心算成 24646）。
 * 与计数核对（shared/ontology/count-claims.ts）同一套做法：纯函数找出对不上的说法，运行保护补一轮重写，提醒里给出按工具结果的数。
 *   - tableFacts：读表工具（read_attachment / read_reference）结果里的全表数值列统计（server/engine/tabular.ts columnStats）；
 *   - totalClaimMismatch：回答里紧跟「合计 / 平均…」的那个数，必须是这次读到的某个统计数（或别的工具算出的数，pool）。
 * 只抓写错的，不抓措辞：按回答写的位数比（「2.55 万」「约 25,000」按写出来的精度），「一共 13 行」这类个数不核对；
 * 「小红书合计 8,000」这类说一部分（合计词前面同一分句里出现了表里的分类值）的不核对。
 */
import { TEXT_NUMBER_SOURCE, writtenReadings } from "./locale-numbers.ts";

export type TableStat = { count: number; sum: number; avg: number; min: number; max: number };
/** 一次读表结果里的一列：source 是文件 / 资产名，categories 是表里分类列的取值（判断「说的是一部分」用） */
export type TableFact = { source: string; column: string; totalRows: number; stat: TableStat; categories: string[] };
export type TotalClaim = { text: string; value: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 读表工具的结果 → 各数值列的事实；没有 columnStats 返回 [] */
export function tableFacts(result: unknown): TableFact[] {
  if (!isObj(result) || !isObj(result.columnStats)) return [];
  const source = typeof result.name === "string" ? result.name : "";
  const totalRows = finite(result.totalRows) ? result.totalRows : 0;
  const categories = isObj(result.valueCounts) ? Object.values(result.valueCounts).flatMap((c) => (isObj(c) ? Object.keys(c) : [])) : [];
  const out: TableFact[] = [];
  for (const [column, s] of Object.entries(result.columnStats)) {
    if (!isObj(s) || ![s.count, s.sum, s.avg, s.min, s.max].every(finite)) continue;
    out.push({ source, column, totalRows, stat: { count: s.count as number, sum: s.sum as number, avg: s.avg as number, min: s.min as number, max: s.max as number }, categories });
  }
  return out;
}

// i18n-ignore：按回答文字认合计 / 平均
const WORD = /合计|合計|总计|總計|共计|总额|總額|总和|总共|一共|加起来|平均值?|均值|総額|合わせて|in total|\btotal\b|\bsum\b|\baverage\b|\bmean\b/giu;
// i18n-ignore：同上（约数）
const APPROX = /约|大约|大概|左右|近|将近|approximately|about|around|roughly|~|≈|約|およそ/i;
// i18n-ignore：同上（数后面跟的是个数单位：「一共 13 行」）
const COUNT_UNIT = /^\s*(?:行|个|條|条|天|项|項|件|人|次|列|家|rows?\b|items?\b|days?\b|records?\b|entries\b)/i;
const CLAUSE_END = /[，,。；;！？!?\n]/;
/** 合计词后面的数（中间最多隔 10 个字）：币种可选，数的写法按各地习惯认（shared/locale-numbers.ts） */
const CLAIM_NUMBER = new RegExp(String.raw`^([^\d\n。；;，,！？!?]{0,10}?)(?:[$¥￥€£₩]|US\$|R\$|USD|CNY|RMB|EUR)?\s*(-?${TEXT_NUMBER_SOURCE})\s*(万|千|[kK](?![a-zA-Z])|%|％)?`, "u");
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s「」『』"'`*_]/g, "");

/** 写出来的数与候选值在写出来的精度上相等（「2.55 万」按 2 位小数的万比；约数按写出的有效数字比） */
function sameAsWritten(written: { value: number; digits: string; mult: number; approx: boolean }, c: number): boolean {
  const dec = /\.(\d+)/.exec(written.digits)?.[1].length ?? 0;
  const scaled = c / written.mult;
  if (Math.abs(Number(scaled.toFixed(dec)) - written.value / written.mult) < 1e-9) return true;
  if (!written.approx || dec) return false;
  // 约数：「约 25,000」按末尾的 0 之前的有效数字比
  const int = written.digits.replace(/[^\d]/g, "");
  const zeros = int.length - int.replace(/0+$/, "").length;
  if (!zeros) return false;
  const p = 10 ** zeros;
  return Math.round(scaled / p) * p === written.value / written.mult;
}

/**
 * 回答里的合计 / 平均说法对不上这次读表的统计：返回对不上的说法；都对得上或没法核对（这次没读到数值列统计）返回 null。
 * 核对哪些句子：合计词所在分句写了某个数值列的列名，或这次只读到一个数值列；合计词前面同一分句出现了表里的分类值（说的是一部分）不核对。
 * pool：这次运行别的工具算出的数（compute_metric、query_table 的统计），写的是它们也算对。
 */
export function totalClaimMismatch(text: string, facts: readonly TableFact[], pool: readonly number[] = []): { wrong: TotalClaim[] } | null {
  if (!facts.length) return null;
  const t = String(text ?? "").normalize("NFKC").replace(/\*+/g, "");
  const columns = [...new Set(facts.map((f) => f.column))];
  const categories = [...new Set(facts.flatMap((f) => f.categories))].map(norm).filter((c) => c.length >= 2);
  const known = [...pool, ...facts.flatMap((f) => [f.stat.sum, f.stat.avg, f.stat.min, f.stat.max, f.stat.count, f.totalRows])];
  const wrong: TotalClaim[] = [];
  for (const m of t.matchAll(WORD)) {
    const at = m.index!;
    let start = at;
    while (start > 0 && !CLAUSE_END.test(t[start - 1])) start--;
    const prefix = norm(t.slice(start, at));
    if (categories.some((c) => prefix.includes(c))) continue;
    const after = t.slice(at + m[0].length, at + m[0].length + 40);
    const q = CLAIM_NUMBER.exec(after);
    if (!q) continue;
    const [whole, gap, digits, unit] = q;
    if (unit === "%" || unit === "％" || COUNT_UNIT.test(after.slice(whole.length))) continue;
    if (/^\d{4}[-/.]\d{1,2}/.test(after.slice(gap.length).trim())) continue;
    // 只核对说的是数值列的：分句里写了列名，或这次只有一个数值列
    let end = at + m[0].length + whole.length;
    while (end < t.length && !CLAUSE_END.test(t[end])) end++;
    const clause = norm(t.slice(start, end));
    if (!(columns.some((c) => clause.includes(norm(c))) || columns.length === 1)) continue;
    const mult = unit === "万" ? 1e4 : unit === "千" || unit === "k" || unit === "K" ? 1e3 : 1;
    // 数的写法按各地习惯认（「25.467,00」= 25467，「1.234」= 1.234 或 1234）：任何一种读法对上都算对
    const rs = writtenReadings(digits);
    if (!rs.length) continue;
    const value = rs[0].value * mult;
    const approx = APPROX.test(gap) || APPROX.test(t.slice(Math.max(start, at - 4), at));
    const writtens = rs.map((r) => ({ value: r.value * mult, digits: r.value.toFixed(r.decimals), mult, approx }));
    if (known.some((k) => writtens.some((w) => sameAsWritten(w, k)))) continue;
    wrong.push({ text: t.slice(at, end).trim(), value });
  }
  return wrong.length ? { wrong } : null;
}
