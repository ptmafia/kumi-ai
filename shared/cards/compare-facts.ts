// 两期逐日（或逐个对象）对比的事实（feat/trust-period-facts，真实复测 r7–r12 q7 / q8）：正文「周三、周四、周五都低于上周」其实本周五更高、
// 「只有周五高于上上周同日」后面又写「周二上周高」——句子里可能一个数都没有，数字配对管不到。
// 先给事实：表格卡片有两列引用同一个指标、不同期间的两次计算时，服务端按确定的规则逐行比（±5% 以内算持平），写进 show_card 的结果，让模型照着写；
// 再拦写法明确的错句：句子里列了星期几（或写了「唯一 / 只有 / 都 / 每天」）又写了「高于 / 低于 / 持平」，和事实对不上就走重写。
// 「持平」只拦差距大于 10% 的。认不出这句话在比哪两期、主语是哪一期时不判（宁可漏报）。纯函数。
import { isObject, isRef, splitRef } from "./values.ts";
import { mentionedKeys } from "./label-pairing.ts";

export type FactRow = { label: string; keys: string[]; a: number; b: number; rel: number };
export type PairFacts = {
  /** 两列的列名（a 是表里靠前的那列） */
  aLabel: string;
  bLabel: string;
  /** 列名里的期间说法（「上周」「上上周」「本周」）：认句子在比哪一期用 */
  aWord: string | null;
  bWord: string | null;
  rows: FactRow[];
  higher: string[];
  lower: string[];
  flat: string[];
  /** 差得最多的一行（按差的绝对值） */
  maxGap?: { label: string; diff: number };
};

/** 持平的界：相对差 ≤ 5% 算持平；拦「持平」的说法只在相对差 > 10% 时 */
export const FLAT = 0.05;
export const FLAT_CLAIM = 0.1;

// i18n-ignore：按列名认期间（中英日）
const PERIOD_WORDS: [RegExp, string][] = [
  [/上上周|上上週|week before last|先々週/i, "上上周"],
  [/上周|上週|last week|先週/i, "上周"],
  [/本周|这周|這週|this week|今週/i, "本周"],
  [/上上个月|上上月|先々月/i, "上上个月"],
  [/上个月|上月|last month|先月/i, "上个月"],
  [/本月|这个月|this month|今月/i, "本月"],
  [/昨天|昨日|yesterday/i, "昨天"],
  [/今天|今日|today/i, "今天"],
];
const periodWord = (label: string) => PERIOD_WORDS.find(([re]) => re.test(label))?.[1] ?? null;

type Lookup = (stepId: string) => { ok: boolean; value: unknown } | undefined;
const metricOf = (v: unknown) => (isObject(v) && isObject(v.metric) && typeof v.metric.name === "string" ? v.metric.name : undefined);
const periodOf = (v: unknown) => (isObject(v) && isObject(v.period) ? `${v.period.from}~${v.period.to}` : undefined);

/** 一列（逐格写的）引用的是哪一次计算：每格都直接引用同一次（$calc 不算）时返回它 */
function columnStep(rows: unknown[], key: string): string | null {
  let id: string | null = null;
  let n = 0;
  for (const r of rows) {
    const c = isObject(r) ? r[key] : undefined;
    if (c === null || c === undefined || c === "" || typeof c === "string") continue;
    if (!isRef(c)) return null;
    // 汇总行（「整周」引用合计，常是另一次计算）不算这一列引用的那次
    if (!/^\/rows\/\d+/.test(splitRef(c.$ref).pointer)) continue;
    const s = splitRef(c.$ref).stepId;
    if (id && s !== id) return null;
    id = s;
    n++;
  }
  return n ? id : null;
}

/**
 * 逐行对比的事实：spec 是模型写的卡片（看每列引用哪次计算），card 是解析后的卡片（每格的数）。两列引用同一个指标、不同期间的计算
 * （r12 q8 的表另有花费两列：按指标认，取 ROAS 那一对）；行名取第一个文字列。认不出时 null
 */
export function pairFacts(spec: { type: string; data: unknown }, card: { type: string; data: unknown }, lookup: Lookup): PairFacts | null {
  if (spec.type !== "table" || card.type !== "table" || !isObject(spec.data) || !isObject(card.data)) return null;
  const cols = Array.isArray(spec.data.columns) ? spec.data.columns.filter(isObject) : [];
  const rawRows = Array.isArray(spec.data.rows) ? spec.data.rows : [];
  const rows = Array.isArray(card.data.rows) ? (card.data.rows as Record<string, unknown>[]) : [];
  if (!rawRows.length || rawRows.length !== rows.length) return null;
  const labelCol = cols.find((c) => c.type === "text" || c.type === undefined);
  if (!labelCol) return null;
  const numeric = cols.filter((c) => c.type === "number" || c.type === "currency" || c.type === "percent");
  const steps = numeric.map((c) => {
    const id = columnStep(rawRows, String(c.key));
    const s = id ? lookup(id) : undefined;
    return { c, id, metric: s?.ok ? metricOf(s.value) : undefined, period: s?.ok ? periodOf(s.value) : undefined };
  });
  let pair: [(typeof steps)[number], (typeof steps)[number]] | null = null;
  for (let i = 0; i < steps.length && !pair; i++)
    for (let j = i + 1; j < steps.length; j++) {
      const x = steps[i];
      const y = steps[j];
      if (x.metric && x.metric === y.metric && x.period && y.period && x.period !== y.period) {
        pair = [x, y];
        break;
      }
    }
  if (!pair) return null;
  const [A, B] = pair;
  const out: FactRow[] = [];
  rows.forEach((r, i) => {
    // 只比逐行的（引用结果行的）；汇总行不算
    const raw = isObject(rawRows[i]) ? (rawRows[i] as Record<string, unknown>)[String(A.c.key)] : undefined;
    if (!isRef(raw) || !/^\/rows\/\d+/.test(splitRef(raw.$ref).pointer)) return;
    const a = r[String(A.c.key)];
    const b = r[String(B.c.key)];
    const label = String(r[String(labelCol.key)] ?? "").trim();
    if (typeof a !== "number" || typeof b !== "number" || !label || b === 0) return;
    out.push({ label, keys: [...mentionedKeys(label, { allowRanges: true })], a, b, rel: (a - b) / Math.abs(b) });
  });
  if (out.length < 2) return null;
  const higher = out.filter((x) => x.rel > FLAT).map((x) => x.label);
  const lower = out.filter((x) => x.rel < -FLAT).map((x) => x.label);
  const flat = out.filter((x) => Math.abs(x.rel) <= FLAT).map((x) => x.label);
  const gap = [...out].sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b))[0];
  return { aLabel: String(A.c.label ?? A.c.key), bLabel: String(B.c.label ?? B.c.key), aWord: periodWord(String(A.c.label ?? "")), bWord: periodWord(String(B.c.label ?? "")), rows: out, higher, lower, flat, ...(gap ? { maxGap: { label: gap.label, diff: Math.round((gap.a - gap.b) * 100) / 100 } } : {}) };
}

const list = (xs: string[]) => (xs.length ? xs.join("、") : "没有");

/** 写进 show_card 结果的一段（给模型看） */
export function factsText(f: PairFacts): string {
  // i18n-ignore：给模型看的说明
  return `逐行对比（「${f.aLabel}」对「${f.bLabel}」，相差 5% 以内算持平）：高于的有 ${list(f.higher)}；低于的有 ${list(f.lower)}；持平的有 ${list(f.flat)}${f.higher.length === 1 ? `；只有 ${f.higher[0]} 高` : ""}${f.lower.length === 1 ? `；只有 ${f.lower[0]} 低` : ""}${f.maxGap ? `；差得最多的是 ${f.maxGap.label}（${f.maxGap.diff > 0 ? "+" : ""}${f.maxGap.diff}）` : ""}。正文写哪几天高、低、持平、「只有 / 都」时照这个写`;
}

export type ClaimProblem = { sentence: string; claim: string; fact: string };

// i18n-ignore：按回答文字认比较的说法
const HIGHER = /高于|多于|超过|更高|比.{0,6}高|上升|涨/;
const LOWER = /低于|少于|不如|更低|比.{0,6}低|走低|下滑|收量|回落|跌/;
const FLATW = /持平|差不多|基本一样|接近|相当|没什么差别/;
const QUANT = /唯一|只有|仅有|都|全部|每天|天天|一路/;
const RANGE = /(周|星期|週)([一二三四五六日天])\s*(?:到|至|~|～|–|-)\s*(?:周|星期|週)?([一二三四五六日天])/;
const WD: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

/**
 * 正文里写法明确的高低 / 持平说法和事实对不上：句子里列了星期几或写了「唯一 / 只有 / 都 / 每天」，又写了「高于 / 低于 / 持平」，
 * 比较对象（「低于上周」里的「上周」）是两列之一时，主语就是另一列；「只有 X 高于」要求高于的正好是 X；「X、Y 都低于」要求每个都低于；
 * 「持平」只在相对差 > 10% 时算错。比较对象认不出、句子里有门槛数（「高于 2.5」）、说的是合计时不判
 */
export function claimProblems(text: string, facts: readonly PairFacts[]): ClaimProblem[] {
  const out: ClaimProblem[] = [];
  const sentences = text.split(/\n+|(?<=[。！？!?；;])/u).map((s) => s.trim()).filter(Boolean);
  for (const f of facts) {
    if (!f.aWord || !f.bWord) continue;
    for (const s0 of sentences) {
      // 按「，」切成小句：一个小句一个说法（「周一、周二差不多；周三起收量，周三、周四、周五都低于上周」）
      for (const s of s0.split(/[，,：:]/)) {
        const dir = HIGHER.test(s) ? "higher" : LOWER.test(s) ? "lower" : FLATW.test(s) ? "flat" : null;
        if (!dir) continue;
        const m = (dir === "higher" ? HIGHER : dir === "lower" ? LOWER : FLATW).exec(s)!;
        const after = s.slice(m.index);
        const before = s.slice(0, m.index);
        // 门槛数（「高于 2.5」「低于 1 万」）：不是两期对比
        if (/^\S{0,4}\s*-?\d/.test(after.slice(m[0].length))) continue;
        // 比较对象：说法后面（「持平」也可以写在前面：「跟上周基本持平」）写了哪一期；长的说法先认（「上上周」里也有「上周」）
        const words: ["a" | "b", string][] = ([["a", f.aWord], ["b", f.bWord]] as ["a" | "b", string][]).sort((x, y) => y[1].length - x[1].length);
        const target = (str: string) => {
          let rest = str;
          for (const [side, w] of words) {
            if (rest.includes(w)) return side;
            rest = rest.split(w).join(" ");
          }
          return null;
        };
        const against = target(after) ?? (dir === "flat" ? target(before.replace(/^.*?(跟|和|与|同)/, "")) : null);
        if (!against) continue;
        // 主语是另一列；说法换成「a 对 b」的方向
        const flip = against === "a";
        const want = dir === "flat" ? "flat" : (dir === "higher") !== flip ? "higher" : "lower";
        // 说到的行：小句里列的星期几（含「周三到周五」这样的范围）
        const keys = new Set<string>();
        const r = RANGE.exec(before);
        if (r) for (let d = WD[r[2]], k = 0; k < 7; d = (d + 1) % 7, k++) {
          keys.add(`wd:${d}`);
          if (d === WD[r[3]]) break;
        }
        for (const k of mentionedKeys(before)) if (k.startsWith("wd:")) keys.add(k);
        const only = /唯一|只有|仅有/.test(s);
        const all = /都|全部|每天|天天|一路/.test(s);
        if (!keys.size && !QUANT.test(s)) continue;
        const rowsOf = (ks: Set<string>) => f.rows.filter((x) => x.keys.some((k) => ks.has(k)));
        const named = rowsOf(keys);
        if (keys.size && !named.length) continue;
        const sideOf = (x: FactRow) => (x.rel > FLAT ? "higher" : x.rel < -FLAT ? "lower" : "flat");
        // 给人看的说法按主语那一期说
        const said = (side: string) => (flip ? ({ higher: "lower", lower: "higher", flat: "flat" } as Record<string, string>)[side] : side);
        const word = (side: string) => (side === "higher" ? "更高" : side === "lower" ? "更低" : "持平");
        const name = (x: FactRow) => x.label;
        let bad: string | null = null;
        if (want === "flat") {
          // 相差按比较对象那一期算（「跟上周持平」= 相对上周差多少）
          const relTo = (x: FactRow) => (against === "a" ? (x.a - x.b) / Math.abs(x.a) : x.rel);
          const far = named.filter((x) => Math.abs(relTo(x)) > FLAT_CLAIM);
          if (far.length) bad = far.map((x) => `${name(x)} 相差 ${Math.round(Math.abs(relTo(x)) * 100)}%，不算持平`).join("；");
        } else if (only && named.length) {
          const really = f.rows.filter((x) => sideOf(x) === want);
          if (really.some((x) => !named.includes(x)) || named.some((x) => sideOf(x) !== want)) bad = `${word(said(want))}的是 ${list(really.map(name))}`;
        } else if (named.length && (all || keys.size)) {
          const wrong = named.filter((x) => sideOf(x) !== want);
          if (wrong.length) bad = wrong.map((x) => `${name(x)} 实际${word(said(sideOf(x)))}`).join("、");
        }
        if (bad) out.push({ sentence: s0, claim: s.trim().replace(/[。；;！!？?]+$/, ""), fact: bad });
      }
    }
  }
  return out;
}
