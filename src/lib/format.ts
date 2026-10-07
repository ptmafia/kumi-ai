import { localeTag } from "./i18n";

export const formatTime = (ms: number) =>
  new Date(ms).toLocaleString(localeTag(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function formatDuration(ms: number): string {
  // 先按目标精度四舍五入，再判断落在哪个分支，避免 9960ms 这种值先显示成
  // "10.0s"（按毫秒判断仍 <10000，但四舍五入到一位小数后已经进位到 10）。
  const tenths = Math.round(ms / 100);
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}m${String(s).padStart(2, "0")}s`;
}

export const formatTokens = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

export const formatKB = (bytes: number) => `${Math.max(1, Math.ceil(bytes / 1024))} KB`;

/** 只到日期："9/28"（资产卡片上的日期，spec §11.1）。 */
export const formatDay = (ms: number) => new Date(ms).toLocaleDateString(localeTag(), { month: "numeric", day: "numeric" });
