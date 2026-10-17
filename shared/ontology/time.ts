/**
 * 日期范围、期间预设与按时区分桶（计划 M1-6）：live 查询的 {{range.from}} / {{range.to}}、rangeChunkDays 切块、
 * 指标的 period / compare / grain 都用这里。日期一律是 YYYY-MM-DD（含两端），按指标的时区（IANA）理解。
 * 平台按天报的日期（Meta date_start、GA4 date）原样当当地日期；带时刻的时间（Shopify createdAt）用 Intl 换成时区里的日期（处理 DST）。
 */
import { msg } from "../i18n/index.ts";
import { dateInZone, ExprError } from "./expr.ts";
import type { Grain } from "./types.ts";

export type DateRange = { from: string; to: string };

export const PERIOD_PRESETS = ["today", "yesterday", "last_7_days", "last_14_days", "last_30_days", "last_90_days", "this_week", "last_week", "this_month", "last_month"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
/** 最近 N 天（不含今天），N 是 1 到 MAX_PERIOD_DAYS（走查 12 N5：自动规则写 last_3_days） */
export type LastNDays = `last_${number}_days`;
export type Period = DateRange | PeriodPreset | LastNDays;

const LAST_N_DAYS = /^last_(\d{1,3})_days$/;
/** last_N_days 的 N（不是这种写法、或 N 超出 1–MAX_PERIOD_DAYS 时 null） */
export function lastNDays(p: unknown): number | null {
  const m = typeof p === "string" ? LAST_N_DAYS.exec(p) : null;
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_PERIOD_DAYS ? n : null;
}
/** 认得的期间名：预设或 last_N_days */
export const isPeriodName = (p: unknown): p is PeriodPreset | LastNDays => (typeof p === "string" && (PERIOD_PRESETS as readonly string[]).includes(p)) || lastNDays(p) !== null;
/** 退回、报错里列的期间写法 */
export const PERIOD_NAMES_HINT = `${PERIOD_PRESETS.join(", ")}, last_N_days`;

/** 一次查询最多覆盖这么多天 */
export const MAX_PERIOD_DAYS = 400;

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** YYYY-MM-DD → UTC 零点的天序号；不合法返回 null */
function dayNo(s: string): number | null {
  const m = YMD.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return t / DAY_MS;
}
const ymdOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export const isYmd = (s: unknown): s is string => typeof s === "string" && dayNo(s) !== null;

export function addDays(ymd: string, n: number): string {
  const d = dayNo(ymd);
  if (d === null) throw new ExprError(msg("「{value}」不是能识别的日期"), { value: String(ymd).slice(0, 40) });
  return ymdOf(d + n);
}

/** 范围里有几天（含两端） */
export const rangeDays = (r: DateRange) => (dayNo(r.to)! - dayNo(r.from)!) + 1;

export const inRange = (date: string, r: DateRange) => date >= r.from && date <= r.to;

/** 按 days 天切块：每块最多 days 天，最后一块到结束日 */
export function chunkRange(r: DateRange, days: number): DateRange[] {
  const out: DateRange[] = [];
  const step = Math.max(1, Math.floor(days));
  for (let from = r.from; from <= r.to; from = addDays(from, step)) {
    const end = addDays(from, step - 1);
    out.push({ from, to: end < r.to ? end : r.to });
  }
  return out;
}

/**
 * 紧挨着之前的一期。正好是一个整月（上个月、9/1–9/30）时对上一个整月（乔布斯评审 P1-8：「上个月」9 月对比的是 8/2–8/31，
 * 不是 8 月）；其余同样长度往前推（11/1–11/11 对 10/21–10/31）。
 */
export function previousPeriod(r: DateRange): DateRange {
  const n = rangeDays(r);
  if (n >= 28 && r.from.endsWith("-01") && r.to.slice(0, 7) === r.from.slice(0, 7) && addDays(r.to, 1).endsWith("-01")) {
    const prevEnd = addDays(r.from, -1);
    return { from: `${prevEnd.slice(0, 7)}-01`, to: prevEnd };
  }
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

/** 一周从哪天开始（本体设置 weekStart；默认周一） */
export type WeekStart = "monday" | "sunday";
/** 这周的第一天（按 weekStart） */
function weekStartOf(ymd: string, ws: WeekStart = "monday"): string {
  const d = dayNo(ymd)!;
  const js = new Date(d * DAY_MS).getUTCDay(); // 周日 = 0
  const back = ws === "sunday" ? js : (js + 6) % 7;
  return ymdOf(d - back);
}

/**
 * 用户话里的「上周 / 本周」（复测 P1-5：「上周 ROAS 最差的 3 个活动」被按最近 7 天算）：返回对应的预设；
 * 「最近 7 天 / 过去一周 / 近 7 天」这类滚动说法不算。认不出返回 null。
 */
// i18n-ignore：按用户的话认（三语）
export function weekWordOf(text: string): "last_week" | "this_week" | null {
  const t = String(text ?? "");
  if (/(上一?(个)?(周|星期|礼拜)|上週|\blast week\b|\bprevious week\b|先週)/i.test(t)) return "last_week";
  if (/(本周|这周|這週|本星期|这个星期|这礼拜|\bthis week\b|今週)/i.test(t)) return "this_week";
  return null;
}

/**
 * 用户这句话里说到的相对期间（最近 N 天、上周、本周、本月；中英日），按出现的先后。模型传了具体日期时，用来认出它是按用户的哪种说法换算的
 *（真实复测 r8 q3b：用户说「最近 30 天」，模型传了 9/17–10/16，「我替你做的选择」里没列出来）
 */
export function relativePhrasesOf(text: string): string[] {
  const t = String(text ?? "").normalize("NFKC");
  const out: { at: number; p: string }[] = [];
  for (const m of t.matchAll(/(?:最近|过去|過去|近|直近)\s*(\d{1,3})\s*(?:天|日)|\b(?:last|past|previous)\s+(\d{1,3})\s+days?\b/gi)) out.push({ at: m.index ?? 0, p: `last_${m[1] ?? m[2]}_days` });
  // 上上周、上上个月先认（「上上周」里也有「上周」，认过的那段从文字里抹掉，免得再认成上周）
  let rest = t;
  const add = (re: RegExp, p: string, ...more: string[]) => {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of rest.matchAll(g)) {
      for (const x of [p, ...more]) out.push({ at: m.index ?? 0, p: x });
      rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice((m.index ?? 0) + m[0].length);
    }
  };
  add(/上上(个|一)?(周|星期|礼拜)|上上週|前一?周之前|\bweek before last\b|\btwo weeks ago\b|\b2 weeks ago\b|先々週|先先週|2週(間)?前/i, "week_before_last");
  add(/上上(个)?月|\bmonth before last\b|\btwo months ago\b|\b2 months ago\b|先々月|先先月|2[かヶか]月前/i, "month_before_last");
  // 「前两周 / 最近两周 / 两周」：可能是两个自然周（上上周 + 上周），也可能是滚动的 14 天，两种都试
  add(/(?<![第每\d])(前|最近|过去|過去|近|上)?(两|2)\s*(个)?(周|星期|礼拜|週)(間)?(?!前)|\b(last|past|previous)\s+(two|2)\s+weeks\b|直近\s*2\s*週間?/i, "last_2_weeks", "last_14_days");
  add(/上一?(个)?(周|星期|礼拜)|上週|\blast week\b|\bprevious week\b|先週/i, "last_week");
  add(/本周|这周|這週|本星期|这个星期|这礼拜|\bthis week\b|今週/i, "this_week");
  add(/上(个)?月|\blast month\b|\bprevious month\b|先月/i, "last_month");
  add(/本月|这个月|這個月|\bthis month\b|今月/i, "this_month");
  return [...new Set(out.sort((a, b) => a.at - b.at).map((x) => x.p))];
}

/** 用户说法 → 日期范围：预设之外还有上上周、上上个月、两个自然周（上上周 + 上周）；认不出返回 null */
export function relativeRangeOf(p: string, tz: string, now = Date.now(), o: { weekStart?: WeekStart } = {}): DateRange | null {
  try {
    if (p === "week_before_last" || p === "last_2_weeks") {
      const lw = resolvePeriod("last_week", tz, now, o);
      const from = addDays(lw.from, -7);
      return p === "week_before_last" ? { from, to: addDays(lw.to, -7) } : { from, to: lw.to };
    }
    if (p === "month_before_last") {
      const lm = resolvePeriod("last_month", tz, now, o);
      const end = addDays(lm.from, -1);
      return { from: end.slice(0, 8) + "01", to: end };
    }
    return resolvePeriod(p as Period, tz, now, o);
  } catch {
    return null;
  }
}

/**
 * 期间 → 具体日期范围。预设按 tz 的「今天」算：last_N_days 不含今天；this_week / this_month 到今天为止。
 * 不合法（日期写错、开始晚于结束、超过 MAX_PERIOD_DAYS 天、不认识的预设）抛 ExprError（调用方转 400）。
 */
export function resolvePeriod(p: Period, tz: string, now = Date.now(), o: { weekStart?: WeekStart } = {}): DateRange {
  if (typeof p === "string") {
    const today = dateInZone(now, tz);
    const last = (n: number) => ({ from: addDays(today, -n), to: addDays(today, -1) });
    switch (p) {
      case "today":
        return { from: today, to: today };
      case "yesterday":
        return last(1);
      case "last_7_days":
        return last(7);
      case "last_14_days":
        return last(14);
      case "last_30_days":
        return last(30);
      case "last_90_days":
        return last(90);
      case "this_week":
        return { from: weekStartOf(today, o.weekStart), to: today };
      case "last_week": {
        const from = addDays(weekStartOf(today, o.weekStart), -7);
        return { from, to: addDays(from, 6) };
      }
      case "this_month":
        return { from: today.slice(0, 8) + "01", to: today };
      case "last_month": {
        const end = addDays(today.slice(0, 8) + "01", -1);
        return { from: end.slice(0, 8) + "01", to: end };
      }
      default: {
        const n = lastNDays(p);
        if (n !== null) return last(n);
        throw new ExprError(msg("不认识的期间「{period}」（可以用：{presets}，或 { from, to }）"), { period: String(p).slice(0, 40), presets: PERIOD_NAMES_HINT });
      }
    }
  }
  if (!p || typeof p !== "object" || !isYmd(p.from) || !isYmd(p.to))
    throw new ExprError(msg("期间要写成 { from, to }（YYYY-MM-DD 日期），或预设：{presets}"), { presets: PERIOD_NAMES_HINT });
  if (p.from > p.to) throw new ExprError(msg("开始日期 {from} 晚于结束日期 {to}"), { from: p.from, to: p.to });
  if (rangeDays(p) > MAX_PERIOD_DAYS) throw new ExprError(msg("一次最多查 {n} 天"), { n: MAX_PERIOD_DAYS });
  return { from: p.from, to: p.to };
}

const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** 一个日期 / 时间值在 tz 里是哪一天：YYYY-MM-DD 原样；带时刻的按时区换算；认不出返回 null */
export function localDate(v: unknown, tz: string): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return dateInZone(v, tz);
  if (typeof v !== "string") return null;
  if (dayNo(v) !== null) return v;
  if (!DATETIME.test(v)) return null;
  const ms = Date.parse(v.replace(" ", "T"));
  return Number.isFinite(ms) ? dateInZone(ms, tz) : null;
}

/** 时间桶：day = 日期，week = 那周的周一，month = YYYY-MM */
export function bucketOf(date: string, grain: Grain): string {
  if (grain === "month") return date.slice(0, 7);
  if (grain === "week") return weekStartOf(date, "monday");
  return date;
}
