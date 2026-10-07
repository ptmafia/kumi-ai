import { locale, localeTag, t } from "./i18n";

/**
 * 时间点："10/7 16:24"。不是今年的带上年份（日文设计评审 #23）：日文 "2025/10/07 16:24"，中文 "2025/10/7 16:24"。
 * 放进「更新于 {time}」「{time} 过期」这类句子里也通顺；列表里要相对时间用 formatListTime，title 提示用 formatFullTime。
 */
export function formatTime(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  if (d.getFullYear() === new Date(now).getFullYear())
    return d.toLocaleString(localeTag(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const two = locale() === "ja" ? "2-digit" : "numeric";
  return d.toLocaleString(localeTag(), { year: "numeric", month: two, day: two, hour: "2-digit", minute: "2-digit" });
}

/** 完整时间（给 title 提示这类要精确到哪天星期几的地方）："2026年10月7日(水) 16:24" */
export const formatFullTime = (ms: number) =>
  new Date(ms).toLocaleString(localeTag(), { year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });

/**
 * 列表里的时间：24 小时内用相对时间（"3分钟前"、"3 分前"），更早的同 formatTime。
 * 未来的时间（到期时间）不用相对写法，直接 formatTime。配 title={formatFullTime(ms)} 使用。
 */
export function formatListTime(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < 0 || diff >= 24 * 3600_000) return formatTime(ms, now);
  if (diff < 60_000) return t("刚刚");
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  if (diff < 3600_000) return rtf.format(-Math.floor(diff / 60_000), "minute");
  return rtf.format(-Math.floor(diff / 3600_000), "hour");
}

/** 时长："0.4 秒"、"12 秒"、"1 分 05 秒"（英文 "0.4s"、"1m 05s"） */
export function formatDuration(ms: number): string {
  // 先按目标精度四舍五入，再判断落在哪个分支，避免 9960ms 这种值先显示成
  // "10.0 秒"（按毫秒判断仍 <10000，但四舍五入到一位小数后已经进位到 10）。
  const tenths = Math.round(ms / 100);
  if (tenths < 100) return t("{n} 秒", { n: (tenths / 10).toFixed(1) });
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return t("{n} 秒", { n: totalSeconds });
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return t("{m} 分 {s} 秒", { m, s: String(s).padStart(2, "0") });
}

export const formatTokens = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

export const formatKB = (bytes: number) => `${Math.max(1, Math.ceil(bytes / 1024))} KB`;

/** 只到日期："9/28"（资产卡片上的日期，spec §11.1）；不是今年的带年份。 */
export function formatDay(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  if (d.getFullYear() === new Date(now).getFullYear()) return d.toLocaleDateString(localeTag(), { month: "numeric", day: "numeric" });
  const two = locale() === "ja" ? "2-digit" : "numeric";
  return d.toLocaleDateString(localeTag(), { year: "numeric", month: two, day: two });
}
