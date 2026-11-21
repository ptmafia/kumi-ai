// 跨节点共享的限流（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13 原则 ③）：计数放数据库（rate_windows，sqlite 与 pg 都支持），
// N 个节点合计受同一个上限约束，不再是「每个节点各算各的，N 个节点放大 N 倍」。
//   - 固定窗口：键第一次出现时开一个 windowMs 的窗口，窗口内每次 +1，超过 limit 就拒绝（与原来进程内的 ExpiringMap 计数同一口径）；
//     窗口过期后下一次调用重新开窗。一条 INSERT … ON CONFLICT DO UPDATE … RETURNING 完成「开窗或 +1」，并发安全。
//   - 被拒绝的那次也计入（n 继续涨）：判断只看 n ≤ limit，结果与「拒绝不计」一样，省一次条件更新。
//   - giveBack：占了名额但没真正用上（例如运行没起来）时退回一次。
//   - 过期行：每个节点最多每分钟顺手删一次已过期的（按 resetAt 的索引），不另起定时器、不依赖哪个角色的后台循环。
//   - 被刷时不打库：某个键在本进程被拒过一次，到它的窗口结束前再来直接拒（blocked，进程内、有上限），不碰数据库。
//   - 失败锁定类（登录失败次数等）：peekRate 只读看一眼、失败时 rateLimit 计一次、成功时 clearRate 删掉这个键。
import { createHash } from "node:crypto";
import { getDataSource } from "../db/data-source.ts";
import { log } from "../log";
import { ExpiringMap } from "../rate-window.ts";

export type RateResult = { ok: boolean; /** 拒绝时多少秒后窗口重置（至少 1） */ retryAfter: number };

const SWEEP_EVERY_MS = 60_000;
let lastSweep = 0;
let clock: () => number = () => Date.now();

/** 测试时钟（不传恢复真实时钟） */
export function _setRateClockForTests(fn: (() => number) | undefined): void {
  clock = fn ?? (() => Date.now());
}

/** 本进程被拒过的键 → 窗口结束时刻 */
const blocked = new ExpiringMap<{ until: number }>((v) => v.until, { clock: () => clock() });

const isPg = () => getDataSource().options.type === "postgres";
/** 键：pg 的文本里不能有 NUL（换成 U+2400）；超过列宽 255 的截断后带上整键的哈希（不同的键不会撞在一起） */
const clip = (key: string) => {
  const k = key.replace(/\u0000/g, "\u2400");
  return k.length <= 255 ? k : `${k.slice(0, 190)}#${createHash("sha256").update(k).digest("hex")}`;
};

/** 开窗或 +1，返回窗口里的计数与重置时刻（不看本节点的「被拒过」缓存） */
async function bump(key: string, windowMs: number): Promise<{ n: number; resetAt: number }> {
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
  if (now - lastSweep >= SWEEP_EVERY_MS) {
    lastSweep = now;
    void ds.query(isPg() ? `DELETE FROM "rate_windows" WHERE "resetAt" < $1` : `DELETE FROM "rate_windows" WHERE "resetAt" < ?`, [now]).catch((e) => log.warn("清理过期的限流计数失败", { err: e }));
  }
  return { n: Number(row?.n ?? 1), resetAt: Number(row?.resetAt ?? reset) };
}

/** 计一次：窗口内没超过 limit 返回 ok；超过返回 retryAfter（秒） */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<RateResult> {
  const now = clock();
  const b = blocked.get(key);
  if (b) return { ok: false, retryAfter: Math.max(1, Math.ceil((b.until - now) / 1000)) };
  const { n, resetAt } = await bump(key, windowMs);
  if (n <= limit) return { ok: true, retryAfter: 0 };
  blocked.set(key, { until: resetAt });
  return { ok: false, retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)) };
}

/** 只读看一眼：窗口内已经计了几次（没有 / 已过期 = 0）与多少秒后重置。不计数 */
export async function peekRate(key: string): Promise<{ n: number; retryAfter: number }> {
  const now = clock();
  const rows = (await getDataSource().query(isPg() ? `SELECT "n", "resetAt" FROM "rate_windows" WHERE "id" = $1` : `SELECT "n", "resetAt" FROM "rate_windows" WHERE "id" = ?`, [clip(key)])) as { n: number | string; resetAt: number | string }[];
  const r = rows[0];
  if (!r || Number(r.resetAt) <= now) return { n: 0, retryAfter: 0 };
  return { n: Number(r.n), retryAfter: Math.max(1, Math.ceil((Number(r.resetAt) - now) / 1000)) };
}

/** 删掉一个键（失败锁定类：成功后清零） */
export async function clearRate(key: string): Promise<void> {
  blocked.delete(key);
  await getDataSource().query(isPg() ? `DELETE FROM "rate_windows" WHERE "id" = $1` : `DELETE FROM "rate_windows" WHERE "id" = ?`, [clip(key)]);
}

/** 退回一次（窗口还在、计数大于 0 时） */
/**
 * 占一个名额（在途请求数这类「用完要还」的计数）：+1 后没超过 limit 就占上；超了当场退回自己加的那一次、返回 false。
 * 不用本节点的「被拒过」缓存（那样被拒时没有加一，调用方无从判断该不该还）。用完调 giveBack 还。
 */
export async function tryAcquire(key: string, limit: number, windowMs: number): Promise<boolean> {
  const { n } = await bump(key, windowMs);
  if (n <= limit) return true;
  await giveBack(key);
  return false;
}

export async function giveBack(key: string): Promise<void> {
  blocked.delete(key);
  await getDataSource().query(isPg() ? `UPDATE "rate_windows" SET "n" = "n" - 1 WHERE "id" = $1 AND "n" > 0` : `UPDATE "rate_windows" SET "n" = "n" - 1 WHERE "id" = ? AND "n" > 0`, [clip(key)]);
}

/** 测试用：清掉某个前缀的计数（不传 = 全部） */
export async function _resetRateLimitsForTests(prefix = ""): Promise<void> {
  blocked.deleteIf((k) => k.startsWith(prefix));
  const ds = getDataSource();
  if (!prefix) await ds.query(`DELETE FROM "rate_windows"`);
  else await ds.query(isPg() ? `DELETE FROM "rate_windows" WHERE substr("id", 1, $2) = $1` : `DELETE FROM "rate_windows" WHERE substr("id", 1, ?) = ?`, isPg() ? [prefix, prefix.length] : [prefix.length, prefix]);
}
