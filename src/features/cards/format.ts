// 卡片里的数字、货币、百分比、日期按界面语言格式化（spec §11）：币种来自数据（currency:USD），不按界面语言换币种。
// 百分比的约定：值是比例（0.025 → 2.5%），$calc 的 ratio / pct_change / share 算出来就是比例；
// 绝对值大于 1.5 的按「已经是百分数」处理（模型直接写了 12.3）。
import { locale, localeTag } from "@/lib/i18n";
import { durationUnitOf, formatDuration } from "../../../shared/cards/duration.ts";

const currencyOf = (unit?: string) => (unit?.startsWith("currency:") ? unit.slice(9).toUpperCase() : null);

/** digits：固定的小数位（一列数字统一用，见 columnDigits）；不给时按大小定 */
export function formatNumber(v: number | null | undefined, unit?: string, o: { compact?: boolean; digits?: number } = {}): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  // 时长（毫秒 / 秒，或解析时按字段语义补的 duration:ms）：写成「1 分 43 秒」，不写「102,871 毫秒」
  const dur = durationUnitOf(unit);
  if (dur) {
    const text = formatDuration(v, dur, locale());
    if (text) return text;
  }
  const tag = localeTag();
  const fixed = o.digits !== undefined && !o.compact ? { minimumFractionDigits: o.digits, maximumFractionDigits: o.digits } : null;
  if (unit === "percent") {
    const ratio = Math.abs(v) > 1.5 ? v / 100 : v;
    return new Intl.NumberFormat(tag, { style: "percent", ...(fixed ?? { maximumFractionDigits: Math.abs(ratio) < 0.1 ? 2 : 1 }) }).format(ratio);
  }
  const cur = currencyOf(unit);
  if (cur) {
    try {
      return new Intl.NumberFormat(tag, { style: "currency", currency: cur, ...(fixed ?? { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }), ...(o.compact ? { notation: "compact" } : {}) }).format(v);
    } catch {
      /* 认不出的币种：退回数字 + 代码 */
      return `${new Intl.NumberFormat(tag, fixed ?? { maximumFractionDigits: 2 }).format(v)} ${cur}`;
    }
  }
  const n = new Intl.NumberFormat(tag, { ...(fixed ?? { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 }), ...(o.compact ? { notation: "compact" } : {}) }).format(v);
  return unit ? `${n} ${unit}` : n;
}

/** 小数点后要几位才不丢精度（最多 2 位） */
const decimalsOf = (x: number) => {
  const s = String(Math.round(x * 100) / 100);
  return s.includes(".") ? Math.min(2, s.length - s.indexOf(".") - 1) : 0;
};

/**
 * 一列数字统一的小数位（真实模型走查 9：12.5 / 51.65、2.35% / 25.2% 混在一列里）：
 * 百分比——都是整数百分比 0 位，有不到 1% 的 2 位，其余 1 位；金额——都是整数或都上千 0 位，否则 2 位；数字——按这列最多要的位数（最多 2 位）。
 * 没有数字时 undefined（按单个数字的规则）。
 */
export function columnDigits(values: unknown[], type: string, unit?: string): number | undefined {
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return undefined;
  if (type === "percent" || unit === "percent") {
    const pct = nums.map((v) => (Math.abs(v) > 1.5 ? v : v * 100));
    if (pct.every((p) => Math.abs(p - Math.round(p)) < 1e-9)) return 0;
    return pct.some((p) => p !== 0 && Math.abs(p) < 1) ? 2 : 1;
  }
  if (type === "currency" || currencyOf(unit)) {
    // 都是整数才取整；有一个带分的就整列两位（真实复测 r9 q7：上千的取整、392.51 带两位，同一列一半有小数一半没有，和正文的 10,953.06 也对不上）
    if (nums.every((v) => Number.isInteger(v))) return 0;
    // 不到 1 元的单价（每千次阅读成本 ¥0.104）：两位会丢掉和正文对不上的那一位，按需要最多 3 位（走查 10）
    if (nums.some((v) => v !== 0 && Math.abs(v) < 1)) return Math.max(2, ...nums.map((v) => Math.min(3, (String(Math.round(v * 1000) / 1000).split(".")[1] ?? "").length)));
    return 2;
  }
  return Math.max(...nums.map(decimalsOf));
}

/**
 * 一张表里各数字列的小数位：先按列算，再让类型和单位相同的几列取最多的那个（「上周」「本周」两列对比，一列取整、一列两位读起来像两种数）。
 * 不带单位的整数列（名次、次数、件数）不跟着别的数字列拉成小数（乔布斯评审 P0-7：名次和 ROAS 都是无单位的 number，名次显示成「1.00 2.00」）。
 */
export function tableDigits(columns: readonly { key: string; type: string; unit?: string }[], rows: readonly Record<string, unknown>[], numeric: (type: string) => boolean): Map<string, number | undefined> {
  const own = new Map(columns.filter((c) => numeric(c.type)).map((c) => [c.key, columnDigits(rows.map((r) => r[c.key]), c.type, c.unit)] as const));
  const group = (c: { type: string; unit?: string }) => `${c.type}|${c.unit ?? ""}`;
  const counting = (c: { key: string; type: string; unit?: string }) => c.type === "number" && !c.unit && own.get(c.key) === 0;
  const most = new Map<string, number>();
  for (const c of columns) {
    const d = own.get(c.key);
    if (d !== undefined && !counting(c)) most.set(group(c), Math.max(most.get(group(c)) ?? 0, d));
  }
  return new Map([...own].map(([k, d]) => {
    const c = columns.find((x) => x.key === k)!;
    return [k, d === undefined ? undefined : counting(c) ? 0 : (most.get(group(c)) ?? d)];
  }));
}

/** 变化率（(a − b) / b）的显示：+12.3% / −4.0% */
export function formatChange(ratio: number): string {
  return new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(ratio);
}

/** 日期 / 日期时间字符串：认得的 ISO 写法按界面语言显示，认不出原样返回 */
export function formatDateText(s: string | undefined | null, withTime = false): string {
  if (!s) return "";
  const iso = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s.trim());
  if (!iso) return s;
  const d = new Date(s.trim().length === 10 ? s.trim() + "T00:00:00" : s.trim());
  if (Number.isNaN(d.getTime())) return s;
  const time = withTime || /[T ]\d/.test(s);
  return d.toLocaleString(localeTag(), time ? { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" } : { year: "numeric", month: "numeric", day: "numeric" });
}

/** 表格单元格按列类型显示 */
export function formatCell(v: unknown, type: string, unit?: string, digits?: number): string {
  if (v === null || v === undefined || v === "") return "—";
  if (type === "number" || type === "currency" || type === "percent")
    return typeof v === "number" ? formatNumber(v, type === "percent" ? "percent" : unit, { digits }) : String(v);
  if (type === "date") return formatDateText(String(v));
  return String(v);
}

/** 主机名（外链图片、链接的提示） */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * 文字里没取整的长小数（「2.67549760208」，模型从结果里照抄的）取两位：小数点后 5 位以上、前后不是版本号那样的点号串。
 * 卡片的说明、副标题用（真实复测 r2 q3b）。
 */
export function tidyLongDecimals(text: string): string {
  return text.replace(/(?<![\d.])(-?\d+)\.(\d{5,})(?![\d.])/g, (_, i: string, d: string) => {
    const v = Number(`${i}.${d}`);
    return Number.isFinite(v) ? (Math.round(v * 100) / 100).toFixed(2) : `${i}.${d}`;
  });
}
