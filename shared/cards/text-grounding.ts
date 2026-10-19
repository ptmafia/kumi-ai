// 正文数字的出处（真实复测 r5 q4b：模型把 query_objects 的款式明细自己加总，「黑红 1,370 件」写进正文，实际是 1,329）：
// 最终回答里出现的业务数字和这一轮（含之前几轮）的工具结果对照，明显不在任何结果里、也不是由结果简单换算得到的，挑出来。
// 宁可漏报，不要误报：只看「像业务数」的数（带小数、≥ 100、百分比、万 / 千），跳过日期、时间、年份、版本、编号（JP-22.5、v13）；
// 按显示精度四舍五入、写成约数的差 ≤ 0.5%、×100（百分比）、算出来的数（headline）里两个数的和 / 差 / 比 / 变化率都算对得上。
// 误报率（真实复测 r1–r7 的全部 156 段回答）：标出 5 个不同的数，都是真错（r5 q4b 自己加总的 1,370 / 376 / 122，r3 q1 往期对话里的 3,540.44，r7 q7 的差额 694.77）。
// 纯函数：服务端运行保护（一次重写）与界面（回答下面的提醒行）共用。
import { collectNumbers } from "./values.ts";
import { TEXT_NUMBER_SOURCE, writtenReadings } from "../locale-numbers.ts";
import { clauses, labelMismatch, rowsOfCard, rowsOfResult, type LabelledRow, type LabelMismatch } from "./label-pairing.ts";

/** label：数在结果里有，但配错了这句话说的标签（星期几 / 日期 / 对象；真实复测 r9，shared/cards/label-pairing.ts） */
export type UngroundedNumber = { raw: string; value: number; sentence: string; label?: LabelMismatch };
/** 标签配对用：带标签的行（结果与卡片）与不分行的数（合计、分子分母、用户说的数、别的工具结果里的数） */
export type LabelPool = { rows: readonly LabelledRow[]; free: readonly number[] };

/** value / decimals 是主读法；alts 是各地写法下的其他读法（「1.234」= 1.234 或 1234），任何一种对得上都算有出处 */
type Quantity = { raw: string; value: number; percent: boolean; decimals: number; approx: boolean; alts?: { value: number; decimals: number }[] };

/** 正文切成句（换行、句号、分号；列表项各算一句） */
const sentences = (text: string) => text.split(/\n+|(?<=[。！？!?；;])/u).map((s) => s.trim()).filter(Boolean);

/** 时间、日期、编号这类不是业务数的写法，先抹掉 */
function scrub(s: string): string {
  return (
    s
      // Markdown 记号、链接地址
      .replace(/\]\([^)]*\)/g, "]")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/`[^`]*`/g, " ")
      // 日期与时间：2026-10-05、2026/10/05、10/5、10月5日、16:28、9/28–10/4
      .replace(/\d{4}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?/g, " ")
      .replace(/\d{1,2}月\d{1,2}[日号]?/g, " ")
      .replace(/\b\d{1,2}[/:]\d{1,2}(?:[/:]\d{1,2})?\b/g, " ")
      // 带字母、连字符、下划线的编号与版本（JP-22.5、EU-35.5、v13、boots-reginapro-black、#/rows/3）
      // 先整段取出由字母、数字和 _ . # / - 组成的串，带数字的才抹掉：一次扫过去（不写成「…*\d…*」——长串上会回溯到卡死，
      // 出处池要扫工具结果里很长的命令输出、路径）
      .replace(/[A-Za-z_#/][A-Za-z0-9_.#/-]*/g, (tok) => (/\d/.test(tok) ? " " : tok))
      .replace(/\d+[A-Za-z_][A-Za-z0-9_-]*/g, " ")
      // 抹掉的地方连成一大片空白：收成一个空格
      .replace(/\s{2,}/g, " ")
  );
}

// 时间、序数、频次单位：「30 天」「第 2 周」「3 次」——不是业务数
const TIME_UNIT = /^\s*(天|日|周|週|月|年|号|點|点|时|時|小时|分钟|分|秒|岁|次|倍|位|名|行|列|页|条记录|个月|days?|weeks?|months?|years?|hours?|minutes?|times?)/i;

export function quantities(text: string): Quantity[] {
  const t = scrub(text);
  const out: Quantity[] = [];
  // 数的写法按各地习惯认（1,234.56 / 1.234,56 / 1 234,56 / 12,5 %，shared/locale-numbers.ts）
  const re = new RegExp(String.raw`(?<![\d.,])(-?${TEXT_NUMBER_SOURCE})(\s*(?:万|千|[kK](?![a-zA-Z])|%|％))?`, "g");
  for (let m: RegExpExecArray | null; (m = re.exec(t)); ) {
    const [raw, num, unitRaw] = m;
    const unit = unitRaw?.trim();
    const after = t.slice(m.index + raw.length, m.index + raw.length + 6);
    if (!unit && TIME_UNIT.test(after)) continue;
    // 「第 3」「Top 10」「No.2」这类序号
    const before = t.slice(Math.max(0, m.index - 4), m.index);
    if (/(第|前|后|Top|top|TOP|No\.?)\s*$/.test(before)) continue;
    const rs = writtenReadings(num);
    if (!rs.length) continue;
    const mult = unit === "万" ? 10_000 : unit === "千" || unit === "k" || unit === "K" ? 1000 : 1;
    const value = rs[0].value * mult;
    const decimals = rs[0].decimals;
    const alts = rs.slice(1).map((r) => ({ value: r.value * mult, decimals: r.decimals }));
    const percent = unit === "%" || unit === "％";
    // 像业务数的才看：带小数、百分比、万 / 千、或 ≥ 100；四位数的年份（1900–2100，不带千分位）不算
    const big = Math.abs(value) >= 100;
    if (!decimals && !percent && !unit && !big) continue;
    if (!decimals && !unit && !/[,.\s'’]/.test(num) && value >= 1900 && value <= 2100) continue;
    // 「约 560」「近 3 万」「1,200 左右」：按约数比
    const approx = /(约|大约|大概|近|将近|超过|逾|~|～|≈)\s*$/.test(before) || /^\s*(左右|上下|多|余)/.test(after);
    out.push({ raw: raw.trim(), value, percent, decimals, approx, ...(alts.length ? { alts } : {}) });
  }
  return out;
}

/** 按正文写的精度对得上：四舍五入后相等（差不超过末位的一半）；写成约数的相对差 ≤ 0.5%（「约 560」对 561.2）。几种读法任何一种对上都算 */
function matches(q: Quantity, n: number): boolean {
  if (!Number.isFinite(n)) return false;
  return matchesOne(q, n) || !!q.alts?.some((a) => matchesOne({ ...q, ...a }, n));
}

function matchesOne(q: Quantity, n: number): boolean {
  // 末位的大小：写的小数位 × 单位（「1.3 万」末位是 1,000，「29 万」是 10,000）
  const unit = q.raw.includes("万") ? 10_000 : q.raw.includes("千") || /k$/i.test(q.raw) ? 1000 : 1;
  // 整百、整千的数（「约 2,600」「1,300 件左右」）按它自己的精度比：末尾几个 0 就是取整到哪一位
  const zeros = q.decimals ? 0 : (/(0+)$/.exec(q.raw.replace(/[^\d]/g, ""))?.[1].length ?? 0);
  const step = unit * 10 ** -q.decimals * (zeros >= 2 ? 10 ** zeros : 1);
  // 出处里也写成「120 万」时，取到的数是 120：按单位前的那个数比
  if (unit > 1 && Math.abs(n - q.value / unit) <= (10 ** -q.decimals / 2) * 1.0001) return true;
  const cands = q.percent ? [n, n * 100] : [n, Math.abs(n)];
  return cands.some((c) => {
    if (Math.abs(c - q.value) <= (step / 2) * 1.0001) return true;
    if (!q.approx) return false;
    const scale = Math.max(Math.abs(c), Math.abs(q.value));
    return scale > 0 && Math.abs(c - q.value) / scale <= 0.005;
  });
}

/** 两个结果数简单换算得到的：和、差、比、变化率（%） */
function derived(q: Quantity, pool: readonly number[]): boolean {
  const ps = pool.filter((x) => Number.isFinite(x) && x !== 0).slice(0, 600);
  for (let i = 0; i < ps.length; i++)
    for (let j = 0; j < ps.length; j++) {
      if (i === j) continue;
      const a = ps[i];
      const b = ps[j];
      if (matches(q, a - b) || (i < j && matches(q, a + b)) || matches(q, a / b) || (q.percent && matches(q, ((a - b) / b) * 100))) return true;
    }
  return false;
}

/**
 * 正文里明显没有出处的数：不在 pool（这一轮及之前的工具结果、用户说的话里的数）里，也不是由 headline（算出来的值、合计、分子分母、
 * 用户说的数——不含查询的明细行）里两个数简单换算得到。写明是往期对话里的数的句子不算。pool 为空（没取过数）时不判断。
 */
export function ungroundedNumbers(text: string, pool: readonly number[], headline: readonly number[] = pool, labels?: LabelPool): UngroundedNumber[] {
  if (!pool.length) return [];
  const uniq = [...new Set(pool.filter((x) => Number.isFinite(x)))];
  // 换算用的数：headline；出处池本身不大（≤ 80 个数）时全部都算——几个取到的数相除、相减是正常的简单换算（转化价值 ÷ 花费）。
  // 池子大（几百个款式明细）时两两组合几乎能凑出任何数，只用 headline，不然自己加总的错数也会被「凑」过去（真实复测 r5 q4b）
  const heads = uniq.length <= 80 ? uniq : [...new Set(headline.filter((x) => Number.isFinite(x)))];
  const out: UngroundedNumber[] = [];
  for (const sentence of sentences(text)) {
    // 写明是之前对话里的数（「10/15 那次对话里查到的」）：按出处说清楚了，不算
    if (/(那次|之前的?|以前的?|上次|往期)(对话|聊天|会话|查询)/.test(sentence)) continue;
    // 同一个写法在一句里出现几次（「周二 2.37 对 1.97，…，周四 2.00 对 1.97」）：按第几次出现找它所在的分句
    const nth = new Map<string, number>();
    for (const q of quantities(sentence)) {
      const k = nth.get(q.raw) ?? 0;
      nth.set(q.raw, k + 1);
      if (uniq.some((n) => matches(q, n))) {
        // 结果里有这个数：再看它和这句话提到的标签是不是同一行（「周五 … 1.97」而 1.97 是周二的数）
        if (!labels?.rows.length || q.percent) continue;
        const holders = clauses(sentence).filter((c) => c.includes(q.raw));
        const clause = holders[Math.min(k, holders.length - 1)] ?? sentence;
        const label = labelMismatch(q, sentence, clause, labels.rows, labels.free, (n) => matches(q, n));
        if (label && !out.some((x) => x.raw === q.raw)) out.push({ raw: q.raw, value: q.value, sentence, label });
        continue;
      }
      if (derived(q, heads)) continue;
      if (!out.some((x) => x.raw === q.raw)) out.push({ raw: q.raw, value: q.value, sentence });
    }
  }
  return out;
}

/** compute_metric 结果里的 headline 数：每行与合计的值、分子分母、上一期与变化 */
export function headlineNumbers(v: unknown, out: number[] = []): number[] {
  const take = (x: unknown) => typeof x === "number" && Number.isFinite(x) && out.push(x);
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
  if (!obj(v)) return out;
  const one = (r: unknown) => {
    if (!obj(r)) return;
    for (const k of ["value", "numerator", "denominator", "previous", "change", "diff"]) take(r[k]);
  };
  one(v.total);
  if (obj(v.topTotal)) one(v.topTotal);
  if (obj(v.completeTotal)) one(v.completeTotal);
  if (Array.isArray(v.rows)) for (const r of v.rows) one(r);
  if (Array.isArray(v.totals)) for (const r of v.totals) one(r);
  return out;
}

/**
 * 出处里的文字也先抹掉日期、时间、编号再收数：说明文字里的「取数时间 10/16 20:09」拆成 10、16、20、9 进了出处池，
 * 池子小的时候「1,341 + 9 = 1,350」这种巧合就能把错数「换算」过去（结果随取数的分钟变）。结构化的数字照收
 */
function scrubDeep(v: unknown, depth = 0): unknown {
  if (depth > 40) return v;
  if (typeof v === "string") return scrub(cap(v));
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, scrubDeep(x, depth + 1)]));
  return v;
}

/** 一条要收进出处池的内容：用户说的话，或一个工具结果（模型自己写进卡片的数不算出处：出卡片、任务标题不收） */
export type PoolEntry = { role: "user" | "tool"; tool?: string; text?: string; value?: unknown; details?: unknown };
const NOT_SOURCES = new Set(["show_card", "set_task_title"]);

/** 出处池：所有数（直接对照用）、headline 数（换算用：算出来的值、合计、分子分母，用户说的数）、有几个工具结果收了进来（0 = 没取过数，不判断） */
export function numberPool(entries: readonly PoolEntry[]): NumberPool {
  const pool: number[] = [];
  const heads: number[] = [];
  const rows: LabelledRow[] = [];
  const free: number[] = [];
  let tools = 0;
  // 很大的工具结果（几 MB 的命令输出）：每条最多收这么多数——不用「...展开」往数组里塞（几十万个数会把调用栈撑爆、运行卡住）
  const take = (from: number[], into: number[]) => {
    for (let i = 0; i < from.length && i < POOL_PER_ENTRY; i++) into.push(from[i]);
  };
  for (const e of entries) {
    if (e.role === "user") {
      const got = collectNumbers(scrub(cap(e.text ?? "")));
      take(got, pool);
      take(got, heads);
      take(got, free);
      continue;
    }
    // 卡片的行只用来放行标签配对（卡片同一行有这个数就算对得上），不进出处池
    if (e.tool === "show_card") {
      for (const r of rowsOfCard(e.details).slice(0, POOL_ROWS)) rows.push(r);
      continue;
    }
    if (e.tool && NOT_SOURCES.has(e.tool)) continue;
    tools++;
    let v = e.value;
    if (v === undefined && typeof e.text === "string") {
      const t = e.text.replace(/^\[step:[^\]]+\]\s*/, "");
      const j = t.indexOf("{");
      try {
        // 结果后面可能还接着运行保护补的一句（「（提醒：用户在用中文…）」）：只取到最后一个「}」为止，不然整段解析失败、各行的数收不进来
        v = j >= 0 ? JSON.parse(t.slice(j, t.lastIndexOf("}") + 1)) : t;
      } catch {
        v = t;
      }
    }
    const all = collectNumbers(scrubDeep(v));
    take(all, pool);
    take(headlineNumbers(v), heads);
    // 带标签的行；不分行的数 = 这个结果里的数去掉各行的值（按个数去：别处碰巧也有同一个数时留着，宁可不判）
    const rs = rowsOfResult(v).slice(0, POOL_ROWS);
    for (const r of rs) rows.push(r);
    const left = new Map<number, number>();
    for (const r of rs) for (const x of r.values) left.set(x, (left.get(x) ?? 0) + 1);
    for (let i = 0; i < all.length && i < POOL_PER_ENTRY; i++) {
      const c = left.get(all[i]);
      if (c) left.set(all[i], c - 1);
      else free.push(all[i]);
    }
    if (e.details !== undefined) take(collectNumbers(scrubDeep(e.details)), pool);
  }
  return { pool, heads, tools, rows, free };
}

export type NumberPool = { pool: number[]; heads: number[]; tools: number; rows?: LabelledRow[]; free?: number[] };

/** 每条出处最多收多少个数、每段文字最多看多长（真实业务结果远小于此；超大的命令输出只看开头） */
const POOL_PER_ENTRY = 20_000;
/** 每条出处最多收多少行带标签的行 */
const POOL_ROWS = 2_000;
const TEXT_MAX = 400_000;
const cap = (s: string) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) : s);
