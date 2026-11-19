/**
 * 概览计数在数据库里数（server/forms/analytics.ts formStats 的无内存筛选分支）：不读答案，不受读取上限影响。
 * sqlite 与 pg 同一套写法：按天分组用整数除法（updatedAt 是毫秒整数，偏移量由程序算好后内联为整数字面量）。
 */
import type { FormStats, ResponseFilter, ResponseStatusFilter } from "../../shared/forms/api.ts";
import type { LoadedForm } from "./service.ts";
import { baseQuery, type Counts, type Range } from "./analytics.ts";

const DAY = 86_400_000;
const num = (v: unknown) => Number(v) || 0;

export async function countInDb(f: LoadedForm, filter: ResponseFilter, range: Range | null, qState: ResponseStatusFilter, window: { from: string; to: string; tz: number }): Promise<Counts> {
  const q = (status: ResponseStatusFilter = "all") => baseQuery(f, filter, status, range);

  const byStep = (
    await q()
      .select("r.status", "status")
      .addSelect("r.step", "step")
      .addSelect("COUNT(*)", "n")
      .groupBy("r.status")
      .addGroupBy("r.step")
      .getRawMany<{ status: string; step: unknown; n: unknown }>()
  ).map((x) => ({ status: x.status, step: num(x.step), n: num(x.n) }));

  // 完成答卷的时长：平均、中位数（排序后取中间一两个）
  const dur = await q("complete").andWhere(`r."durationMs" > 0`).select("COUNT(*)", "c").addSelect(`AVG(r."durationMs")`, "a").getRawOne<{ c: unknown; a: unknown }>();
  const c = num(dur?.c);
  let medianDurationMs: number | null = null;
  if (c > 0) {
    const mid = await q("complete")
      .andWhere(`r."durationMs" > 0`)
      .select(`r."durationMs"`, "v")
      .orderBy(`r."durationMs"`, "ASC")
      .limit(c % 2 ? 1 : 2)
      .offset(Math.floor((c - 1) / 2))
      .getRawMany<{ v: unknown }>();
    medianDurationMs = mid.length === 2 ? (num(mid[0]!.v) + num(mid[1]!.v)) / 2 : mid.length ? num(mid[0]!.v) : null;
  }

  // 每天完成数（窗口内，按 tz 的本地日）
  const off = Math.trunc(window.tz) * 60_000;
  const winFrom = Date.parse(`${window.from}T00:00:00Z`) - off;
  const winTo = Date.parse(`${window.to}T00:00:00Z`) + DAY - off;
  const dayExpr = `(r."updatedAt" + ${off}) / ${DAY}`;
  const perDayRows = await q("complete")
    .andWhere(`r."updatedAt" >= :wf AND r."updatedAt" < :wt`, { wf: winFrom, wt: winTo })
    .select(dayExpr, "d")
    .addSelect("COUNT(*)", "n")
    .groupBy(dayExpr)
    .getRawMany<{ d: unknown; n: unknown }>();
  const perDay = new Map<string, number>();
  for (const x of perDayRows) perDay.set(new Date(Math.floor(num(x.d)) * DAY).toISOString().slice(0, 10), num(x.n));

  // 分布（按逐题统计的状态）
  const breakdown: FormStats["breakdown"] = { locales: {}, sources: {}, devices: {} };
  const dims = await q(qState)
    .select("r.locale", "locale")
    .addSelect("r.source", "source")
    .addSelect("r.device", "device")
    .addSelect("COUNT(*)", "n")
    .groupBy("r.locale")
    .addGroupBy("r.source")
    .addGroupBy("r.device")
    .getRawMany<{ locale: string | null; source: string; device: string; n: unknown }>();
  for (const x of dims) {
    const n = num(x.n);
    const l = x.locale || "unknown";
    breakdown.locales[l] = (breakdown.locales[l] ?? 0) + n;
    breakdown.sources[x.source] = (breakdown.sources[x.source] ?? 0) + n;
    breakdown.devices[x.device || "unknown"] = (breakdown.devices[x.device || "unknown"] ?? 0) + n;
  }
  return { byStep, avgDurationMs: c && dur?.a != null ? Math.round(num(dur.a)) : null, medianDurationMs, perDay, breakdown };
}
