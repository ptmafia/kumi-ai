// 跨节点共享的限流（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13 原则 ③）：计数放数据库（rate_windows，sqlite 与 pg 都支持），
// N 个节点合计受同一个上限约束，不再是「每个节点各算各的，N 个节点放大 N 倍」。
//   - 固定窗口：键第一次出现时开一个 windowMs 的窗口，窗口内每次 +1，超过 limit 就拒绝（与原来进程内的 ExpiringMap 计数同一口径）；
//     窗口过期后下一次调用重新开窗。一条 INSERT … ON CONFLICT DO UPDATE … RETURNING 完成「开窗或 +1」，并发安全。
//   - 被拒绝的那次也计入（n 继续涨）：判断只看 n ≤ limit，结果与「拒绝不计」一样，省一次条件更新。
//   - giveBack：占了名额但没真正用上（例如运行没起来）时退回一次。
//   - 过期行：每个节点最多每分钟顺手删一次已过期的（按 resetAt 的索引），不另起定时器、不依赖哪个角色的后台循环。
import { getDataSource } from "../db/data-source.ts";
import { log } from "../log";

export type RateResult = { ok: boolean; /** 拒绝时多少秒后窗口重置（至少 1） */ retryAfter: number };

const SWEEP_EVERY_MS = 60_000;
let lastSweep = 0;
let clock: () => number = () => Date.now();

/** 测试时钟（不传恢复真实时钟） */
export function _setRateClockForTests(fn: (() => number) | undefined): void {
  clock = fn ?? (() => Date.now());
}

const isPg = () => getDataSource().options.type === "postgres";
/** 键最长 255（列宽）：超长的截断后带上哈希不必要——调用方的键由 IP / id 拼成，远短于上限 */
const clip = (key: string) => key.slice(0, 255);

/** 计一次：窗口内没超过 limit 返回 ok；超过返回 retryAfter（秒） */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<RateResult> {
  const now = clock();
  const reset = now + windowMs;
  const ds = getDataSource();
  const sql = isPg()
    ? `INSERT INTO "rate_windows" ("id", "n", "resetAt") VALUES ($1, 1, $2)
       ON CONFLICT ("id") DO UPDATE SET
         "n" = CASE WHEN "rate_windows"."resetAt" <= $3 THEN 1 ELSE "rate_windows"."n" + 1 END,
         "resetAt" = CASE WHEN "rate_windows"."resetAt" <= $3 THEN $2 ELSE "rate_windows"."resetAt" END
       RETURNING "n", "resetAt"`
    : `INSERT INTO "rate_windows" ("id", "n", "resetAt") VALUES (?, 1, ?)
       ON CONFLICT ("id") DO UPDATE SET
         "n" = CASE WHEN "rate_windows"."resetAt" <= ? THEN 1 ELSE "rate_windows"."n" + 1 END,
         "resetAt" = CASE WHEN "rate_windows"."resetAt" <= ? THEN ? ELSE "rate_windows"."resetAt" END
       RETURNING "n", "resetAt"`;
  const rows = (await ds.query(sql, isPg() ? [clip(key), reset, now] : [clip(key), reset, now, now, reset])) as { n: number | string; resetAt: number | string }[];
  const row = rows[0];
  const n = Number(row?.n ?? 1);
  const resetAt = Number(row?.resetAt ?? reset);
  if (now - lastSweep >= SWEEP_EVERY_MS) {
    lastSweep = now;
    void ds.query(isPg() ? `DELETE FROM "rate_windows" WHERE "resetAt" < $1` : `DELETE FROM "rate_windows" WHERE "resetAt" < ?`, [now]).catch((e) => log.warn("清理过期的限流计数失败", { err: e }));
  }
  return n <= limit ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)) };
}

/** 退回一次（窗口还在、计数大于 0 时） */
export async function giveBack(key: string): Promise<void> {
  await getDataSource().query(isPg() ? `UPDATE "rate_windows" SET "n" = "n" - 1 WHERE "id" = $1 AND "n" > 0` : `UPDATE "rate_windows" SET "n" = "n" - 1 WHERE "id" = ? AND "n" > 0`, [clip(key)]);
}

/** 测试用：清掉某个前缀的计数（不传 = 全部） */
export async function _resetRateLimitsForTests(prefix = ""): Promise<void> {
  const ds = getDataSource();
  if (!prefix) await ds.query(`DELETE FROM "rate_windows"`);
  else await ds.query(isPg() ? `DELETE FROM "rate_windows" WHERE substr("id", 1, $2) = $1` : `DELETE FROM "rate_windows" WHERE substr("id", 1, ?) = ?`, isPg() ? [prefix, prefix.length] : [prefix.length, prefix]);
}
