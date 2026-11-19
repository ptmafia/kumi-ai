/**
 * 分析页的筛选（统计、答卷列表、导出共用；契约 shared/forms/api.ts「分析」）：
 * 状态里存用户的选择（时间预设、下拉值、按答案、检索词），filterQuery 换成查询参数——
 * 日期是查看者本地的 YYYY-MM-DD，带 tz（相对 UTC 的分钟数），服务端按这个时区切「哪一天」。
 */
import type { ResponseStatusFilter } from "../../../../shared/forms/api.ts";

export type RangePreset = "7d" | "30d" | "90d" | "all" | "custom";

export interface Filters {
  preset: RangePreset;
  /** preset = custom 时用 */
  from: string;
  to: string;
  status: ResponseStatusFilter;
  /** 空 = 全部 */
  locale: string;
  source: string;
  /** 按答案筛选（多条同时满足） */
  answers: Array<{ key: string; value: string }>;
  /** 答案里的文字检索 */
  q: string;
}

export const DEFAULT_FILTERS: Filters = { preset: "30d", from: "", to: "", status: "complete", locale: "", source: "", answers: [], q: "" };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const daysAgo = (now: Date, n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);

export function rangeOf(f: Pick<Filters, "preset" | "from" | "to">, now: Date = new Date()): { from: string; to: string } | null {
  switch (f.preset) {
    case "7d":
      return { from: ymd(daysAgo(now, 6)), to: ymd(now) };
    case "30d":
      return { from: ymd(daysAgo(now, 29)), to: ymd(now) };
    case "90d":
      return { from: ymd(daysAgo(now, 89)), to: ymd(now) };
    case "all":
      return null;
    case "custom": {
      const from = f.from || ymd(daysAgo(now, 29));
      const to = f.to || ymd(now);
      return from <= to ? { from, to } : { from: to, to: from };
    }
  }
}

/** 筛选 → 查询参数（不带开头的 ?） */
export function filterQuery(f: Filters, now: Date = new Date()): string {
  const q = new URLSearchParams();
  const r = rangeOf(f, now);
  if (r) {
    q.set("from", r.from);
    q.set("to", r.to);
  }
  q.set("tz", String(-now.getTimezoneOffset()));
  q.set("status", f.status);
  if (f.locale) q.set("locale", f.locale);
  if (f.source) q.set("source", f.source);
  if (f.answers.length) q.set("filters", JSON.stringify(f.answers));
  if (f.q.trim()) q.set("q", f.q.trim());
  return q.toString();
}

/** 除时间外改过筛选（空状态用「没有符合条件的答卷」） */
export const isNarrowed = (f: Filters) => f.status !== "complete" || !!f.locale || !!f.source || f.answers.length > 0 || !!f.q.trim();
