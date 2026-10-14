// 折线 / 柱状图的双纵轴（复测 P1-4：「最近 7 天每天的花费和 ROAS」花费上万、ROAS 2 左右画在同一根纵轴上，ROAS 贴着 0 成一条平线）。
// 通用规则：可见系列的量级（各自绝对值的最大值）相差 10 倍以上时，按量级排序后在最大的那道缝处分成两组——量级大的一组用左轴，
// 小的一组用右轴，各自算刻度。堆叠柱（要加在一起）、环形、只有一个系列时不分。纯函数。

/** 量级相差多少倍才分轴 */
export const SPLIT_RATIO = 10;

type Row = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 一个系列的量级：绝对值的最大值（全是空 / 0 时为 0） */
export function magnitude(rows: Row[], key: string): number {
  let m = 0;
  for (const r of rows) {
    const v = num(r[key]);
    if (v !== null) m = Math.max(m, Math.abs(v));
  }
  return m;
}

/** 要不要分左右轴；分时返回右轴上的系列 key（左轴是其余的）。不分返回 null */
export function rightAxisKeys(kind: string, rows: Row[], keys: string[]): Set<string> | null {
  if ((kind !== "line" && kind !== "bar") || keys.length < 2) return null;
  const mags = keys.map((k) => ({ k, m: magnitude(rows, k) })).filter((x) => x.m > 0);
  if (mags.length < 2) return null;
  mags.sort((a, b) => b.m - a.m);
  let cut = -1;
  let best = 1;
  for (let i = 0; i < mags.length - 1; i++) {
    const ratio = mags[i].m / mags[i + 1].m;
    if (ratio > best) {
      best = ratio;
      cut = i;
    }
  }
  if (best < SPLIT_RATIO) return null;
  return new Set(mags.slice(cut + 1).map((x) => x.k));
}

/** 一组系列的取值范围（含 0，柱子从 0 画起；折线也从 0 起，和单轴一致） */
export function extentOf(rows: Row[], keys: string[]): { min: number; max: number } {
  let lo = 0;
  let hi = 0;
  for (const r of rows)
    for (const k of keys) {
      const v = num(r[k]);
      if (v !== null) {
        hi = Math.max(hi, v);
        lo = Math.min(lo, v);
      }
    }
  return { min: lo, max: hi };
}
