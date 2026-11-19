// 图表的刻度与路径（自绘 SVG，不引图表库）：线性刻度取整、圆角柱、扇形。纯函数，单测覆盖。

/** 「好看」的刻度：覆盖 [min, max]，大约 count 个间隔，步长取 1 / 2 / 2.5 / 5 × 10^n；integer（次数这类计数）时步长至少 1、不取 2.5 */
export function niceTicks(min: number, max: number, count = 4, integer = false): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    if (min === 0) return [0, 1];
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw && (!integer || Number.isInteger(s))) ?? 10 * mag;
  if (integer) step = Math.max(1, Math.ceil(step));
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

export const linear = (d0: number, d1: number, r0: number, r1: number) => (v: number) => (d1 === d0 ? r0 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

/** 柱子：数据端（远离基线的一端）圆角 r，基线端是直角 */
export function barPath(x: number, y0: number, y1: number, w: number, r = 4): string {
  const up = y1 < y0;
  const h = Math.abs(y1 - y0);
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (h === 0 || w <= 0) return "";
  if (up)
    return `M${x},${y0}V${y1 + rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 + rr}V${y0}Z`;
  return `M${x},${y0}V${y1 - rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 - rr}V${y0}Z`;
}

/** 环形的一段：角度从 12 点钟方向顺时针（弧度） */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  const p = (r: number, a: number) => `${cx + r * Math.sin(a)},${cy - r * Math.cos(a)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)}A${r1},${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0},${r0} 0 ${large} 0 ${p(r0, a0)}Z`;
}

/** 分类轴上每隔几个标一个标签，免得挤在一起 */
export function labelEvery(n: number, plotWidth: number, labelWidth: number): number {
  if (n <= 1 || plotWidth <= 0) return 1;
  return Math.max(1, Math.ceil((n * labelWidth) / plotWidth));
}

/**
 * 横轴标签的文字：时间轴的日期都在同一年时写「10/2」（真实复测 r2：「2026/10/10」这样的标签在 30 天的图上挤成一团），跨年时带年份；
 * 不是 ISO 日期的原样。
 */
export function axisLabels(values: unknown[], type: "category" | "time"): string[] {
  const iso = (v: unknown) => (typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null);
  if (type !== "time") return values.map((v) => (v === null || v === undefined ? "" : String(v)));
  const years = new Set(values.map((v) => iso(v)?.[1]).filter(Boolean));
  return values.map((v) => {
    const m = iso(v);
    if (!m) return v === null || v === undefined ? "" : String(v);
    const md = `${Number(m[2])}/${Number(m[3])}`;
    return years.size > 1 ? `${m[1]}/${md}` : md;
  });
}

/** 按标签实际的长度（约 6.5px / 半角字，全角算两个）加间隔，算每隔几个标一个 */
export function labelEveryFor(labels: string[], plotWidth: number): number {
  const width = (s: string) => [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0xff ? 2 : 1), 0) * 6.5;
  const widest = Math.max(0, ...labels.map(width));
  return labelEvery(labels.length, plotWidth, widest + 12);
}
