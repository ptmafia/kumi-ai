// 实时取数的短期缓存、同查询合并与按平台限流（3008 走查 P1-1：同一个问题反复问、诊断一次调 17 次，每次 20–60 秒）。
// - 缓存：同一工作空间、同一调用者、同一查询（规范化后的来源定义 + 设置 + 条件 + 日期范围 + 取数方式 + 集成版本）的完整结果
//   保留 liveCacheTtlMs()（默认 120 秒；日期范围含今天时 liveCacheTodayTtlMs()，默认 60 秒；只到前天及以前的 liveCacheClosedTtlMs()，默认 15 分钟）；不完整（截断 / 有块没取到 / 有来源报错）的不缓存。
//   键里有调用者：负责人、可见范围、凭据都按调用者算，结果不跨用户复用。
// - 同查询合并（single-flight）：同一个键正在取时，后来的调用等同一次取数；某个调用方取消只让它自己退出，全部取消才真正中止取数。
// - 写操作后失效：任何写动作（集成的 effect: write，包括本体动作）调用前后都清掉这个工作空间的缓存，并让正在取的结果不再写入缓存。
//   多节点：经跨节点失效通道（server/cluster/invalidate.ts，通道 live）让所有节点一起清；本节点同步清，时序与单节点一样。
// - 按作用域失效：带 scope 写入的结果（落地页区块数据，server/landing-pages/block-metrics.ts，scope = lp:<页面 id>）还能按作用域单独清（通道 live-scope），
//   用于「刷新」这一页的数据时所有节点一起丢掉这页的缓存，不影响工作空间里别的缓存。
// - 按平台限流：同一工作空间对同一个集成同时在途的调用不超过 livePlatformConcurrency()（默认 6）；平台限流（429 / Meta 限流码）后
//   这个集成进入退避（1、2、4、8 秒），其余调用等退避结束再发，成功一次后清零。推测 / 预取最多占一半名额、排队时排在正常取数后面。
// - 取数的来源（边想边取，feat/ux-prefetch，server/engine/prefetch.ts）：user = 工具 / 接口的正常取数；speculative = 模型还在想时按这句话
//   推测提前发起的取数；prefetch = 回答下面的下一步按钮出现后在后台预取的。来源经 AsyncLocalStorage 传（withLiveOrigin），只用来：
//   记用量（每次平台调用按来源计数）、记复用（正常取数合并进推测的取数 / 命中推测写进的缓存时通知，算命中率与省下的时间）、
//   限流保护（推测 / 预取遇到退避中的集成直接停下，不排队；平台限流、数据量过大时通知 prefetch.ts 停掉这个工作空间的推测）。
//   来源不进缓存键：推测取到的完整结果和正常取数的完全一样，同一个键直接复用；推测的结果不完整时正常取数照常重取（见 live.ts fetchLiveCached）。
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { LiveProgressSink } from "./live-progress.ts";
import { invalidate, onInvalidate } from "../cluster/invalidate.ts";

export type LiveOriginKind = "user" | "speculative" | "prefetch";
/** 这次取数是谁发起的：runId 是发起它的运行（正常取数是工具调用所在的运行；接口、后台任务没有） */
export type LiveOrigin = { kind: LiveOriginKind; runId?: string };
const USER_ORIGIN: LiveOrigin = { kind: "user" };
const originStore = new AsyncLocalStorage<LiveOrigin>();
/** 当前取数的来源（没挂 = 正常取数） */
export const liveOrigin = (): LiveOrigin => originStore.getStore() ?? USER_ORIGIN;
/** 在这个来源下执行（里面发起的取数、平台调用都按它记） */
export const withLiveOrigin = <T>(o: LiveOrigin, fn: () => T): T => originStore.run(o, fn);
/** 推测 / 预取（不是用户在等的正常取数） */
export const isBackgroundOrigin = (o: LiveOrigin = liveOrigin()) => o.kind !== "user";

/** 正常取数用上了推测 / 预取的取数：合并进还在取的那次（join），或命中它写进的缓存（cache）；savedMs = 因此少等的时间 */
export type LiveReuse = { ws: string; by: LiveOrigin; from: LiveOrigin; via: "join" | "cache"; savedMs: number };
/** 平台在喊停：限流（rate）、数据量过大 / 请求太重（heavy） */
export type LivePressure = { ws: string; gateKey: string; why: "rate" | "heavy"; origin: LiveOrigin };
type Listener<T> = (e: T) => void;
const reuseListeners = new Set<Listener<LiveReuse>>();
const pressureListeners = new Set<Listener<LivePressure>>();
const callListeners = new Set<Listener<{ ws: string; origin: LiveOrigin }>>();
const fire = <T>(set: Set<Listener<T>>, e: T) => {
  for (const f of set)
    try {
      f(e);
    } catch {
      /* 旁路通知，出错不影响取数 */
    }
};
export const onLiveReuse = (f: Listener<LiveReuse>) => (reuseListeners.add(f), () => reuseListeners.delete(f));
export const onLivePressure = (f: Listener<LivePressure>) => (pressureListeners.add(f), () => pressureListeners.delete(f));
export const onLiveCall = (f: Listener<{ ws: string; origin: LiveOrigin }>) => (callListeners.add(f), () => callListeners.delete(f));
/** 每发一次平台调用记一次（按来源计用量） */
export function noteLiveCall(ws: string): void {
  const origin = liveOrigin();
  liveCallCounts[origin.kind]++;
  fire(callListeners, { ws, origin });
}
/** 进程内按来源累计的平台调用次数（测试、诊断用；/metrics 里是 kumi_live_calls_total{origin}） */
export const liveCallCounts: Record<LiveOriginKind, number> = { user: 0, speculative: 0, prefetch: 0 };
/** 平台在喊停（限流、数据量过大）：gateKey 是「工作空间|集成」 */
export function notePlatformPressure(gateKey: string, why: LivePressure["why"]): void {
  fire(pressureListeners, { ws: gateKey.split("|")[0], gateKey, why, origin: liveOrigin() });
}
/** fetchLiveCached 用：正常取数用上了推测 / 预取的结果 */
export function noteLiveReuse(e: LiveReuse): void {
  fire(reuseListeners, e);
}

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
/**
 * 已经过去的日子（昨天以前）的结果缓存多久：默认 15 分钟（ONTOLOGY_LIVE_CACHE_CLOSED_TTL_MS），不短于 liveCacheTtlMs()，缓存关掉（0）时也是 0。
 * 3008 真实问数（docs/product-review/sp-speed/）：同一份「上周」数据在一次周报、一段追问里隔两三分钟就要再用，
 * 120 秒一过从头再取（Shopify 一周订单 40–55 秒、Meta 带转化的一周 17–60 秒）。昨天以前的数基本不再变；
 * 取数时刻照实带在结果里（fetchedAt / cacheAgeMs，卡片上写「取于几点」），写操作照旧清掉缓存。
 */
export const liveCacheClosedTtlMs = () => (liveCacheTtlMs() ? Math.max(liveCacheTtlMs(), envMs("ONTOLOGY_LIVE_CACHE_CLOSED_TTL_MS", 15 * 60_000)) : 0);
/** 一段日期（截止 to，today 是这个时区的今天）的结果缓存多久：含今天 / 昨天的短，昨天以前的长，没有日期的照默认 */
export function liveCacheTtlFor(to: string | undefined, today: string): number {
  if (!to) return liveCacheTtlMs();
  if (to >= today) return liveCacheTodayTtlMs();
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  return to >= yesterday ? liveCacheTtlMs() : liveCacheClosedTtlMs();
}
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

type Entry = { ws: string; value: unknown; at: number; expires: number; rows: number; origin?: LiveOrigin; ms?: number; scope?: string };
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
type Flight = { ws: string; promise: Promise<unknown>; ac: AbortController; waiters: number; origin: LiveOrigin; startedAt: number; sinks: Set<LiveProgressSink>; scope?: string };
const inflight = new Map<string, Flight>();

export const liveGeneration = (ws: string) => generation.get(ws) ?? 0;

/** 命中：值与取数时刻（origin / ms：写进缓存的那次取数是谁发起的、取了多久）；过期或没有时 null */
export function cacheGet<T>(key: string, now = Date.now()): { value: T; at: number; origin?: LiveOrigin; ms?: number } | null {
  const e = store.get(key);
  if (!e) return null;
  if (e.expires <= now) {
    drop(key);
    return null;
  }
  // 最近用过的放到最后（淘汰从最前面开始）
  store.delete(key);
  store.set(key, e);
  return { value: e.value as T, at: e.at, ...(e.origin ? { origin: e.origin } : {}), ...(e.ms !== undefined ? { ms: e.ms } : {}) };
}

/**
 * 写入缓存；gen 是取数开始时的写操作代数（变了就不写）；rows 是这份结果的行数（算内存上限用）。
 * scope：这条属于哪个作用域（例如某个落地页的区块数据 lp:<页面 id>），可以按作用域单独失效（invalidateLiveScope）；scopeGen 是取数开始时这个作用域的代数（变了就不写）。
 */
export function cachePut(ws: string, key: string, value: unknown, o: { at: number; ttlMs: number; gen: number; rows?: number; origin?: LiveOrigin; ms?: number; scope?: string; scopeGen?: number }): void {
  const rows = o.rows ?? 0;
  if (o.ttlMs <= 0 || liveGeneration(ws) !== o.gen || rows > LIVE_CACHE_MAX_ROWS) return;
  if (o.scope !== undefined && liveScopeGeneration(ws, o.scope) !== (o.scopeGen ?? 0)) return;
  drop(key);
  store.set(key, { ws, value, at: o.at, expires: o.at + o.ttlMs, rows, ...(o.origin && o.origin.kind !== "user" ? { origin: o.origin } : {}), ...(o.ms !== undefined ? { ms: o.ms } : {}), ...(o.scope !== undefined ? { scope: o.scope } : {}) });
  storedRows += rows;
  while (store.size > MAX_ENTRIES || storedRows > LIVE_CACHE_MAX_ROWS) drop(store.keys().next().value!);
}

/** 本节点清掉一个工作空间（null = 全部工作空间：失效通道断过线时）的缓存与正在合并的取数，正在取的结果不再写入缓存 */
function invalidateLocal(ws: string | null): void {
  const all = new Set<string>(ws === null ? [...generation.keys(), ...[...store.values()].map((e) => e.ws), ...[...inflight.values()].map((f) => f.ws), ...[...calls.values()].map((c) => c.ws)] : [ws]);
  for (const w of all) generation.set(w, liveGeneration(w) + 1);
  for (const [k, e] of [...store]) if (all.has(e.ws)) drop(k);
  for (const [k, f] of inflight) if (all.has(f.ws)) inflight.delete(k);
  for (const [k, c] of calls) if (all.has(c.ws)) calls.delete(k);
}
onInvalidate("live", invalidateLocal);

/** 写操作前后：清掉这个工作空间的缓存与正在合并的取数（之后的调用重新取），正在取的结果不再写入缓存；别的节点经失效通道一起清 */
export function invalidateLiveCache(ws: string): void {
  void invalidate("live", ws);
}

// ---------------------------------------------------------------- 按作用域失效（某个落地页的区块数据：「刷新」时所有节点一起丢掉这页的缓存）

/** 每个「工作空间 + 作用域」的失效代数：取数开始时记下，写入缓存时代数变了就不写 */
const scopeGenerations = new Map<string, number>();
const scopeKey = (ws: string, scope: string) => `${ws}\n${scope}`;
export const liveScopeGeneration = (ws: string, scope: string) => scopeGenerations.get(scopeKey(ws, scope)) ?? 0;

/** 本节点清掉一个作用域（null = 全部作用域：失效通道断过线时）的缓存与正在合并的取数 */
function invalidateScopeLocal(k: string | null): void {
  const hit = (ws: string, scope: string | undefined) => scope !== undefined && (k === null || scopeKey(ws, scope) === k);
  if (k === null) for (const sk of scopeGenerations.keys()) scopeGenerations.set(sk, scopeGenerations.get(sk)! + 1);
  else scopeGenerations.set(k, (scopeGenerations.get(k) ?? 0) + 1);
  for (const [key, e] of [...store]) if (hit(e.ws, e.scope)) drop(key);
  for (const [key, f] of inflight) if (hit(f.ws, f.scope)) inflight.delete(key);
}
onInvalidate("live-scope", invalidateScopeLocal);

/** 某个作用域失效：本节点立即清，别的节点经失效通道清；正在取的结果不再写入缓存 */
export function invalidateLiveScope(ws: string, scope: string): Promise<void> {
  return invalidate("live-scope", scopeKey(ws, scope));
}

/** 全部清掉（测试、基准用） */
export function clearLiveCache(): void {
  store.clear();
  storedRows = 0;
  inflight.clear();
  calls.clear();
  gates.clear();
  for (const k of Object.keys(liveCallCounts) as LiveOriginKind[]) liveCallCounts[k] = 0;
}

const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });

// ---------------------------------------------------------------- 单次平台调用：合并、到时限不中止（r15）

type SharedCall = { ws: string; promise: Promise<unknown>; ac: AbortController; waiters: number; done: boolean };
const calls = new Map<string, SharedCall>();

/** 这个调用还在途、或跑完了留着（sharedCall）：调用方直接等它，不用再占限流名额 */
export const callShared = (key: string) => calls.has(key);

/**
 * 只进引擎的取数（指标）的单次平台调用（真实复测 r15：Meta insights 第一次要 60 秒以上，到时限中止后下一次从头再取，
 * 「上个月转化」60 + 60 + 32 秒、首问合并进推测那次后 60 + 35 秒）：
 * - 同一个调用（键由调用方给：集成、动作、参数、调用者）还在途时直接等它，不再发一次；
 * - 调用方到时限（deadline）先走（照旧按「只取到一部分」返回），调用本身不中止、按 start 自己的时限跑完；
 * - 跑完时没人在等、keep 认可的结果留 keepMs 给下一次同样的调用（写操作后失效，见 invalidateLiveCache）；
 * - 在等的调用方都被取消（signal，不是时限）时才中止。
 * release：发起方占的限流名额，调用真正跑完时释放；合并进已有调用时立即释放。
 */
export function sharedCall<T>(
  ws: string,
  key: string,
  o: { signal?: AbortSignal; deadline: AbortSignal; keepMs: number; keep: (v: T) => boolean; release?: () => void },
  start: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  let c = calls.get(key);
  if (c || o.signal?.aborted) o.release?.();
  if (o.signal?.aborted) return Promise.reject(o.signal.reason ?? abortError());
  if (!c) {
    const call: SharedCall = { ws, promise: Promise.resolve(), ac: new AbortController(), waiters: 0, done: false };
    const finish = (keep: boolean) => {
      call.done = true;
      o.release?.();
      if (calls.get(key) !== call) return;
      if (keep && call.waiters <= 0 && o.keepMs > 0) setTimeout(() => calls.get(key) === call && calls.delete(key), o.keepMs).unref();
      else calls.delete(key);
    };
    call.promise = start(call.ac.signal).then(
      (v) => (finish(o.keep(v)), v),
      (e) => {
        finish(false);
        throw e;
      },
    );
    call.promise.catch(() => {});
    calls.set(key, call);
    c = call;
  }
  const call = c;
  if (call.done) return call.promise as Promise<T>;
  call.waiters++;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const leave = () => {
      settled = true;
      call.waiters--;
      o.signal?.removeEventListener("abort", onCancel);
      o.deadline.removeEventListener("abort", onDeadline);
    };
    const onCancel = () => {
      if (settled) return;
      leave();
      if (call.waiters <= 0 && !call.done) {
        if (calls.get(key) === call) calls.delete(key);
        call.ac.abort(o.signal!.reason);
      }
      reject(o.signal!.reason ?? abortError());
    };
    // 到时限：只是这个调用方先走，调用接着跑
    const onDeadline = () => {
      if (settled) return;
      leave();
      reject(o.deadline.reason ?? abortError());
    };
    o.signal?.addEventListener("abort", onCancel, { once: true });
    o.deadline.addEventListener("abort", onDeadline, { once: true });
    if (o.deadline.aborted) return onDeadline();
    call.promise.then(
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

/** 正在取的这个键：谁发起的、什么时候开始的（没有在取时 null） */
export function flightOf(key: string): { origin: LiveOrigin; startedAt: number } | null {
  const f = inflight.get(key);
  return f ? { origin: f.origin, startedAt: f.startedAt } : null;
}

/**
 * 同一个键正在取时，等同一次取数（run 拿到的 signal 只在所有等待的调用方都取消后才中止）。
 * 每个调用方各自的 signal 取消时只让它自己退出（抛它的 reason）。
 * sink：这个调用方的分步进度（合并进别人发起的取数时也收得到；run 拿到的 progress 推给所有还在等的调用方）。
 * 发起这次取数的来源（推测 / 预取 / 正常）按当前 liveOrigin() 记在这次取数上。
 */
export function singleFlight<T>(ws: string, key: string, signal: AbortSignal | undefined, run: (signal: AbortSignal, progress: LiveProgressSink) => Promise<T>, sink?: LiveProgressSink, o: { scope?: string } = {}): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
  let f = inflight.get(key);
  if (!f) {
    const ac = new AbortController();
    const flight: Flight = { ws, ac, waiters: 0, promise: Promise.resolve(), origin: liveOrigin(), startedAt: Date.now(), sinks: new Set(), ...(o.scope !== undefined ? { scope: o.scope } : {}) };
    const progress: LiveProgressSink = (p) => {
      for (const s of flight.sinks)
        try {
          s(p);
        } catch {
          /* 进度只是旁路通知 */
        }
    };
    flight.promise = run(ac.signal, progress).finally(() => {
      if (inflight.get(key) === flight) inflight.delete(key);
    });
    flight.promise.catch(() => {});
    inflight.set(key, flight);
    f = flight;
  }
  const flight = f;
  flight.waiters++;
  if (sink) flight.sinks.add(sink);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const leave = () => {
      settled = true;
      flight.waiters--;
      if (sink) flight.sinks.delete(sink);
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

/** 排队等名额的调用：bg = 推测 / 预取（排在正常取数后面，最多占一半名额） */
type Waiter = { wake: () => void; bg: boolean };
type Gate = { active: number; bg: number; queue: Waiter[]; until: number; backoff: number };
const gates = new Map<string, Gate>();
const gateOf = (key: string): Gate => {
  let g = gates.get(key);
  if (!g) gates.set(key, (g = { active: 0, bg: 0, queue: [], until: 0, backoff: 0 }));
  return g;
};
/** 推测 / 预取最多同时占几个名额：一半（至少 1 个），其余留给用户在等的正常取数 */
const bgCap = () => Math.max(1, Math.floor(livePlatformConcurrency() / 2));
const canTake = (g: Gate, bg: boolean) => g.active < livePlatformConcurrency() && (!bg || g.bg < bgCap());
/** 有空名额就按顺序交给排队的（正常取数在前；推测 / 预取到了上限就跳过，等下一个空位） */
function pump(g: Gate): void {
  for (let i = 0; i < g.queue.length && g.active < livePlatformConcurrency(); ) {
    const w = g.queue[i];
    if (!canTake(g, w.bg)) {
      i++;
      continue;
    }
    g.queue.splice(i, 1);
    g.active++;
    if (w.bg) g.bg++;
    w.wake();
  }
}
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
  const bg = isBackgroundOrigin();
  // 推测 / 预取：这个集成在退避（刚被限流）就不发、不排队（平台在喊停时不能再加压）
  if (bg && g.until > Date.now()) return null;
  if (canTake(g, bg) && !g.queue.some((w) => !w.bg || bg)) {
    g.active++;
    if (bg) g.bg++;
  } else {
    const ok = await new Promise<boolean>((resolve) => {
      const w: Waiter = {
        bg,
        wake: () => {
          signal?.removeEventListener("abort", cancel);
          resolve(true);
        },
      };
      const cancel = () => {
        const i = g.queue.indexOf(w);
        if (i >= 0) g.queue.splice(i, 1);
        resolve(false);
      };
      // 正常取数排在所有推测 / 预取前面（用户在等的先发）
      const at = bg ? -1 : g.queue.findIndex((x) => x.bg);
      if (at < 0) g.queue.push(w);
      else g.queue.splice(at, 0, w);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    if (!ok) return null;
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    g.active--;
    if (bg) g.bg--;
    pump(g);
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
  notePlatformPressure(key, "rate");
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
