/**
 * 「N 个…在 X 以上 / 以下」这类计数说法的核对（门槛 H01-2：两个模型都把 618 的 10 个活动数错——「6 个在 2 以上、4 个不到 2」
 * 「7 个在 2 以上」，实际 ROAS ≥ 2 的是 5 个）。纯函数：
 *   - countClaims：回答里的计数说法（个数 + 阈值 + 方向）；只认同时写了个数和阈值的，「2 个基本白干」「1 万以上的活动」都不算；
 *   - countMismatch：与这次运行的分组结果（compute_metric 的 rows）对不上的说法，以及按结果数出的个数（运行保护补一轮重写用）；
 *   - questionThresholds / valueRanking：compute_metric 的分组结果附按值从高到低的名单，问题里带阈值时附阈值上下的个数。
 * 边界宽松：「在 2 以上」按 ≥ 或 > 数出来对上任一个都算对，「低于 1」按 < 或 ≤ 同理——只抓数错的，不抓措辞。
 */
/** 分组维度的值（server/ontology/metrics.ts 的 GroupValue） */
type GroupValue = string | null | { title: string };

export type CountDir = "above" | "below";
export type CountClaim = { count: number; threshold: number; dir: CountDir; text: string };
/** 一次分组结果的值（compute_metric 的 rows 里有值的那些） */
export type GroupValues = { title: string; values: number[] };
export type CountFact = { title: string; n: number; threshold: number; atOrAbove: number; below: number };

// i18n-ignore：按回答 / 问题的文字认
const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(万|亿|%|％)?`;
const ZH_SUFFIX = "(及以上|以上|之上|以下|之下)";
const ZH_PREFIX = "(不低于|高于|超过|大于|达到|低于|不到|不足|小于|没过|未达到?|[<>≤≥]=?)";
const ZH_GAP = "[^，。；！？,;!?\\n\\d]{0,14}?";
const EN_DIR = "(at or above|at least|greater than|more than|above|over|below|under|less than)";
const JA_SUFFIX = "(以上|以下|未満|超)";

const CLAIMS: { re: RegExp; count: number; num: number; unit: number; dir: number[] }[] = [
  // 「6 个活动在 2 以上」「有 5 个活动 ROAS 在 2.0 以上」
  { re: new RegExp(String.raw`(\d+)\s*个${ZH_GAP}${NUM}\s*${ZH_SUFFIX}`, "gu"), count: 1, num: 2, unit: 3, dir: [4] },
  // 「4 个不到 2」「3 个 ROAS 低于 1」
  { re: new RegExp(String.raw`(\d+)\s*个${ZH_GAP}${ZH_PREFIX}\s*${NUM}`, "gu"), count: 1, num: 3, unit: 4, dir: [2] },
  // 「ROAS 低于 1 的有 2 个」「2 以上的活动有 5 个」
  { re: new RegExp(String.raw`(?:${ZH_PREFIX}\s*)?${NUM}\s*${ZH_SUFFIX}?的[^，。；！？,;!?\n\d]{0,10}?(?:有|共|是)\s*(\d+)\s*个`, "gu"), count: 5, num: 2, unit: 3, dir: [1, 4] },
  // 「5 of the 10 campaigns are above 2」「2 campaigns came in below 1」
  {
    re: new RegExp(String.raw`\b(\d+)\s+(?:of\s+(?:the\s+)?(?:\d+\s+)?)?(?:[a-z]+\s+){0,4}?${EN_DIR}\s+(?:a\s+)?(?:roas\s+(?:of\s+)?)?${NUM}`, "giu"),
    count: 1,
    num: 3,
    unit: 4,
    dir: [2],
  },
  // 「10 件中 5 件が 2 以上」
  { re: new RegExp(String.raw`(\d+)\s*(?:件|個|本|つ|社)[^、。，,\n\d]{0,8}?${NUM}\s*${JA_SUFFIX}`, "gu"), count: 1, num: 2, unit: 3, dir: [4] },
];

const BELOW = /^(以下|之下|低于|不到|不足|小于|没过|未达到?|<|<=|≤|below|under|less than|未満)$/i;
const dirOf = (w: string): CountDir => (BELOW.test(w.trim()) ? "below" : "above");

/** 「1.5」「1,000」「1 万」→ 数；百分比返回 null（占比不按值核对） */
function numberOf(raw: string, unit: string | undefined): number | null {
  if (unit === "%" || unit === "％") return null;
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  return unit === "万" ? n * 1e4 : unit === "亿" ? n * 1e8 : n;
}

/** 回答里的计数说法（按出现顺序；同一段文字只认一次） */
export function countClaims(text: string): CountClaim[] {
  const t = String(text ?? "").normalize("NFKC");
  const hits: (CountClaim & { at: number; end: number })[] = [];
  for (const c of CLAIMS) {
    for (const m of t.matchAll(c.re)) {
      const word = c.dir.map((i) => m[i]).find(Boolean);
      if (!word) continue;
      const threshold = numberOf(m[c.num]!, m[c.unit]);
      const count = Number(m[c.count]);
      if (threshold === null || !Number.isInteger(count)) continue;
      hits.push({ count, threshold, dir: dirOf(word), text: m[0], at: m.index!, end: m.index! + m[0].length });
    }
  }
  hits.sort((a, b) => a.at - b.at);
  const out: CountClaim[] = [];
  let end = -1;
  for (const h of hits) {
    if (h.at < end) continue;
    end = h.end;
    out.push({ count: h.count, threshold: h.threshold, dir: h.dir, text: h.text });
  }
  return out;
}

const countIf = (values: number[], f: (v: number) => boolean) => values.filter(f).length;

/** 这组值里这个说法对不对（边界两种都认） */
export function claimHolds(c: CountClaim, values: number[]): boolean {
  return c.dir === "above"
    ? countIf(values, (v) => v >= c.threshold) === c.count || countIf(values, (v) => v > c.threshold) === c.count
    : countIf(values, (v) => v < c.threshold) === c.count || countIf(values, (v) => v <= c.threshold) === c.count;
}

/**
 * 回答里的计数说法有对不上的：返回对不上的说法与按结果数出的个数（最近一次够大的分组结果，≥ 阈值 / < 阈值各几个）；都对或没法核对返回 null。
 * 没法核对 = 这次没有分组结果，或说的个数比每一次分组结果的行数都多（说的不是这些结果）。
 */
export function countMismatch(text: string, groups: GroupValues[]): { wrong: CountClaim[]; facts: CountFact[] } | null {
  if (!groups.length) return null;
  const claims = countClaims(text);
  const wrong = claims.filter((c) => {
    const fit = groups.filter((g) => g.values.length >= c.count);
    return fit.length > 0 && !fit.some((g) => claimHolds(c, g.values));
  });
  if (!wrong.length) return null;
  const facts: CountFact[] = [];
  for (const c of wrong) {
    const g = [...groups].reverse().find((x) => x.values.length >= c.count)!;
    if (facts.some((f) => f.title === g.title && f.threshold === c.threshold && f.n === g.values.length)) continue;
    facts.push({ title: g.title, n: g.values.length, threshold: c.threshold, atOrAbove: countIf(g.values, (v) => v >= c.threshold), below: countIf(g.values, (v) => v < c.threshold) });
  }
  return { wrong, facts };
}

const Q_THRESHOLDS: { re: RegExp; num: number; unit: number }[] = [
  { re: new RegExp(String.raw`${ZH_PREFIX}\s*${NUM}`, "gu"), num: 2, unit: 3 },
  { re: new RegExp(String.raw`${NUM}\s*${ZH_SUFFIX}`, "gu"), num: 1, unit: 2 },
  { re: new RegExp(String.raw`\b${EN_DIR}\s+(?:a\s+)?(?:roas\s+(?:of\s+)?)?${NUM}`, "giu"), num: 2, unit: 3 },
  { re: new RegExp(String.raw`${NUM}\s*${JA_SUFFIX}`, "gu"), num: 1, unit: 2 },
];

/** 问题里写的阈值（「ROAS 2 以上」「低于 1.5」「超过 1000」「above 2」）：按出现顺序、去重 */
export function questionThresholds(text: string): number[] {
  const t = String(text ?? "").normalize("NFKC");
  const hits: { at: number; n: number }[] = [];
  for (const q of Q_THRESHOLDS) {
    for (const m of t.matchAll(q.re)) {
      const n = numberOf(m[q.num]!, m[q.unit]);
      if (n !== null) hits.push({ at: m.index!, n });
    }
  }
  return [...new Set(hits.sort((a, b) => a.at - b.at).map((h) => h.n))];
}

/** 分组的显示名：每个维度的标题用「 · 」连起来 */
export function groupLabel(group: Record<string, GroupValue> | undefined | null): string {
  return Object.values(group ?? {})
    .map((v) => (typeof v === "string" ? v : (v?.title ?? "")))
    .filter(Boolean)
    .join(" · ");
}

/** 名单最多列这么多行（40+ 个对象时不把结果撑得太大；阈值上下的个数仍按全部行数） */
export const RANKING_LIMIT = 50;

/** 分组结果按值从高到低的名单（有值的行 ≥ 2 才排）与阈值上下的个数（≥ 阈值 / < 阈值） */
export function valueRanking(
  rows: { group: Record<string, GroupValue>; value: number | null }[],
  thresholds: number[],
): { byValue: { group: string; value: number }[]; thresholdCounts?: { threshold: number; atOrAbove: number; below: number }[] } | null {
  const valued = rows.filter((r): r is { group: Record<string, GroupValue>; value: number } => typeof r.value === "number" && Number.isFinite(r.value));
  if (valued.length < 2) return null;
  const sorted = [...valued].sort((a, b) => b.value - a.value);
  const values = sorted.map((r) => r.value);
  return {
    byValue: sorted.slice(0, RANKING_LIMIT).map((r) => ({ group: groupLabel(r.group), value: r.value })),
    ...(thresholds.length ? { thresholdCounts: thresholds.map((t) => ({ threshold: t, atOrAbove: countIf(values, (v) => v >= t), below: countIf(values, (v) => v < t) })) } : {}),
  };
}
