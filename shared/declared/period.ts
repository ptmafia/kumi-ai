/**
 * 期间声明的核对（设计 3.1：`period` 的 ISO 区间、`periodKind` 和预设一致）。
 * 解析具体日期用 shared/ontology/time.ts 的同一套（isYmd、rangeDays），不另写日期规则。
 */
import { isYmd, lastNDays, PERIOD_PRESETS, rangeDays, type Period } from "../ontology/time.ts";
import { PERIOD_KINDS, type DeclaredError, type IsoRange, type PeriodKind } from "./types.ts";
import { checkEnum, declaredError } from "./validate.ts";

/** ISO 区间：两端都在、都是合法的 YYYY-MM-DD、from ≤ to、天数（含两端）不超过 maxDays */
export function verifyIsoRange(r: IsoRange, o: { maxDays?: number; field?: string } = {}): DeclaredError | null {
  const field = o.field ?? "period";
  if (!r || typeof r !== "object") return declaredError("missing", field, `Declare ${field} as { from, to } (YYYY-MM-DD).`);
  for (const end of ["from", "to"] as const) {
    const v = (r as Partial<IsoRange>)[end];
    if (v === undefined || v === null || v === "") return declaredError("missing", `${field}.${end}`, `Declare ${field}.${end} (YYYY-MM-DD).`);
    if (!isYmd(v)) return declaredError("iso", `${field}.${end}`, `${field}.${end} must be a real date written YYYY-MM-DD.`);
  }
  if (r.from > r.to) return declaredError("range", field, `${field}.from (${r.from}) is after ${field}.to (${r.to}).`);
  if (o.maxDays !== undefined && rangeDays(r) > o.maxDays) return declaredError("range", field, `${field} covers ${rangeDays(r)} days; at most ${o.maxDays}.`);
  return null;
}

// 日历周 / 月的预设；滚动的是 last_N_days；today / yesterday 两种说法都对
const CALENDAR = new Set(["this_week", "last_week", "this_month", "last_month"]);
const EITHER = new Set(["today", "yesterday"]);

/** periodKind 和期间一致：this/last_week、this/last_month 是 calendar，last_N_days 是 rolling，具体日期两者都行 */
export function verifyPeriodKind(period: Period, kind: PeriodKind, field = "periodKind"): DeclaredError | null {
  const bad = checkEnum(field, kind, PERIOD_KINDS);
  if (bad) return bad;
  if (period && typeof period === "object") return null;
  if (typeof period !== "string" || (!(PERIOD_PRESETS as readonly string[]).includes(period) && lastNDays(period) === null))
    return declaredError("enum", "period", `period must be one of: ${PERIOD_PRESETS.join(", ")}, last_N_days, or { from, to }.`);
  if (EITHER.has(period)) return null;
  const want: PeriodKind = CALENDAR.has(period) ? "calendar" : "rolling";
  return want === kind ? null : declaredError("mismatch", field, `${period} is a ${want} period; set ${field} to "${want}", or use a different period.`);
}
