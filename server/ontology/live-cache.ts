// 实时取数的短期缓存、同查询合并与按平台限流（3008 走查 P1-1：同一个问题反复问、诊断一次调 17 次，每次 20–60 秒）。
// - 缓存：同一工作空间、同一调用者、同一查询（规范化后的来源定义 + 设置 + 条件 + 日期范围 + 取数方式 + 集成版本）的完整结果
//   保留 liveCacheTtlMs()（默认 120 秒；日期范围含今天时 liveCacheTodayTtlMs()，默认 60 秒）；不完整（截断 / 有块没取到 / 有来源报错）的不缓存。
//   键里有调用者：负责人、可见范围、凭据都按调用者算，结果不跨用户复用。
// - 同查询合并（single-flight）：同一个键正在取时，后来的调用等同一次取数；某个调用方取消只让它自己退出，全部取消才真正中止取数。
// - 写操作后失效：任何写动作（集成的 effect: write，包括本体动作）调用前后都清掉这个工作空间的缓存，并让正在取的结果不再写入缓存。
// - 按平台限流：同一工作空间对同一个集成同时在途的调用不超过 livePlatformConcurrency()（默认 6）；平台限流（429 / Meta 限流码）后
//   这个集成进入退避（1、2、4、8 秒），其余调用等退避结束再发，成功一次后清零。
import { createHash } from "node:crypto";

function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** 实时结果缓存多久（毫秒）：默认 120 秒，ONTOLOGY_LIVE_CACHE_TTL_MS 可调，0 = 不缓存 */
export const liveCacheTtlMs = () => envMs("ONTOLOGY_LIVE_CACHE_TTL_MS", 120_000);
/** 日期范围含今天时缓存多久：默认 60 秒（ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS），不超过 liveCacheTtlMs() */
export const liveCacheTodayTtlMs = () => Math.min(liveCacheTtlMs(), envMs("ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS", 60_000));
/** 同一工作空间对同一个集成最多同时几个调用：默认 6，ONTOLOGY_LIVE_PLATFORM_CONCURRENCY 可调（1–32） */
export const livePlatformConcurrency = () => Math.min(32, Math.max(1, Math.floor(envMs("ONTOLOGY_LIVE_PLATFORM_CONCURRENCY", 6) || 6)));

/** 最多缓存这么多个结果、合计这么多行（按最近使用淘汰；单个结果超过行数上限不缓存） */
const MAX_ENTRIES = 100;
export const LIVE_CACHE_MAX_ROWS = 100_000;

/** 对象键排序后的 JSON（键的顺序不同算同一个查询） */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

export const cacheKeyOf = (parts: unknown) => createHash("sha256").update(stableJson(parts)).digest("base64url");

type Entry = { ws: string; value: unknown; at: number; expires: number; rows: number };
const store = new Map<string, Entry>();
let storedRows = 0;
const drop = (key: string) => {
  const e = store.get(key);
  if (!e) return;
  storedRows -= e.rows;
  store.delete(key);
};
/** 每个工作空间的写操作代数：取数开始时记下，写入缓存时代数变了就不写（取数途中发生过写操作） */
const generation = new Map<string, number>();
type Flight = { ws: string; promise: Promise<unknown>; ac: AbortController; waiters: number };
const inflight = new Map<string, Flight>();

export const liveGeneration = (ws: string) => generation.get(ws) ?? 0;

/** 命中：值与取数时刻；过期或没有时 null */
export function cacheGet<T>(key: string, now = Date.now()): { value: T; at: number } | null {
  const e = store.get(key);
  if (!e) return null;
  if (e.expires <= now) {
    drop(key);
    return null;
  }
  // 最近用过的放到最后（淘汰从最前面开始）
  store.delete(key);
  store.set(key, e);
  return { value: e.value as T, at: e.at };
}

/** 写入缓存；gen 是取数开始时的写操作代数（变了就不写）；rows 是这份结果的行数（算内存上限用） */
export function cachePut(ws: string, key: string, value: unknown, o: { at: number; ttlMs: number; gen: number; rows?: number }): void {
  const rows = o.rows ?? 0;
  if (o.ttlMs <= 0 || liveGeneration(ws) !== o.gen || rows > LIVE_CACHE_MAX_ROWS) return;
  drop(key);
  store.set(key, { ws, value, at: o.at, expires: o.at + o.ttlMs, rows });
  storedRows += rows;
  while (store.size > MAX_ENTRIES || storedRows > LIVE_CACHE_MAX_ROWS) drop(store.keys().next().value!);
}

/** 写操作前后：清掉这个工作空间的缓存与正在合并的取数（之后的调用重新取），正在取的结果不再写入缓存 */
export function invalidateLiveCache(ws: string): void {
  generation.set(ws, liveGeneration(ws) + 1);
  for (const [k, e] of [...store]) if (e.ws === ws) drop(k);
  for (const [k, f] of inflight) if (f.ws === ws) inflight.delete(k);
}

/** 全部清掉（测试、基准用） */
export function clearLiveCache(): void {
  store.clear();
  storedRows = 0;
  inflight.clear();
  gates.clear();
}

const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });

/**
 * 同一个键正在取时，等同一次取数（run 拿到的 signal 只在所有等待的调用方都取消后才中止）。
 * 每个调用方各自的 signal 取消时只让它自己退出（抛它的 reason）。
 */
export function singleFlight<T>(ws: string, key: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
  let f = inflight.get(key);
  if (!f) {
    const ac = new AbortController();
    const flight: Flight = { ws, ac, waiters: 0, promise: Promise.resolve() };
    flight.promise = run(ac.signal).finally(() => {
      if (inflight.get(key) === flight) inflight.delete(key);
    });
    flight.promise.catch(() => {});
    inflight.set(key, flight);
    f = flight;
  }
  const flight = f;
  flight.waiters++;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const leave = () => {
      settled = true;
      flight.waiters--;
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      leave();
      if (flight.waiters <= 0) {
        if (inflight.get(key) === flight) inflight.delete(key);
        flight.ac.abort(signal!.reason);
      }
      reject(signal!.reason ?? abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    flight.promise.then(
      (v) => {
        if (settled) return;
        leave();
        resolve(v as T);
      },
      (e) => {
        if (settled) return;
        leave();
        reject(e);
      },
    );
  });
}

// ---------------------------------------------------------------- 按平台限流

type Gate = { active: number; queue: (() => void)[]; until: number; backoff: number };
const gates = new Map<string, Gate>();
const gateOf = (key: string): Gate => {
  let g = gates.get(key);
  if (!g) gates.set(key, (g = { active: 0, queue: [], until: 0, backoff: 0 }));
  return g;
};
/** 退避的起点与上限（毫秒） */
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 8000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * 占一个名额（同一工作空间、同一个集成），并等退避结束；signal 取消或到时限时返回 null（没占到）。
 * 返回的函数用完调用一次，释放名额。
 */
export async function acquirePlatform(key: string, signal?: AbortSignal): Promise<(() => void) | null> {
  const g = gateOf(key);
  if (signal?.aborted) return null;
  if (g.active >= livePlatformConcurrency()) {
    const ok = await new Promise<boolean>((resolve) => {
      const wake = () => {
        signal?.removeEventListener("abort", cancel);
        resolve(true);
      };
      const cancel = () => {
        const i = g.queue.indexOf(wake);
        if (i >= 0) g.queue.splice(i, 1);
        resolve(false);
      };
      g.queue.push(wake);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    if (!ok) return null;
  } else g.active++;
  // 名额交接时 active 不变（release 里直接交给排队的下一个）
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const next = g.queue.shift();
    if (next) next();
    else g.active--;
  };
  const wait = g.until - Date.now();
  if (wait > 0) await sleep(wait, signal);
  if (signal?.aborted) {
    release();
    return null;
  }
  return release;
}

/** 平台限流了：这个集成进入退避（翻倍，最多 8 秒）；返回这次要等多久 */
export function notePlatformThrottled(key: string): number {
  const g = gateOf(key);
  g.backoff = Math.min(BACKOFF_MAX, g.backoff ? g.backoff * 2 : BACKOFF_MIN);
  g.until = Math.max(g.until, Date.now() + g.backoff);
  return g.backoff;
}

/** 调用成功：清掉退避 */
export function notePlatformOk(key: string): void {
  const g = gates.get(key);
  if (g && g.backoff) {
    g.backoff = 0;
    g.until = 0;
  }
}

/** 测试用：当前在途与排队数、退避到什么时候 */
export function platformGateState(key: string): { active: number; queued: number; until: number; backoff: number } {
  const g = gateOf(key);
  return { active: g.active, queued: g.queue.length, until: g.until, backoff: g.backoff };
}
