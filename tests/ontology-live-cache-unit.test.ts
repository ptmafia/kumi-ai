// 实时取数缓存的纯逻辑（fix/stab-c1）：键规范化、过期、按最近使用淘汰、写操作失效、同查询合并与各自取消、按平台限流与退避。
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  acquirePlatform,
  cacheGet,
  cacheKeyOf,
  cachePut,
  clearLiveCache,
  invalidateLiveCache,
  liveCacheTodayTtlMs,
  liveCacheTtlMs,
  liveGeneration,
  notePlatformOk,
  notePlatformThrottled,
  platformGateState,
  singleFlight,
} from "../server/ontology/live-cache.ts";

const ENV = ["ONTOLOGY_LIVE_CACHE_TTL_MS", "ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS", "ONTOLOGY_LIVE_PLATFORM_CONCURRENCY"];
afterEach(() => {
  clearLiveCache();
  for (const k of ENV) delete process.env[k];
});

test("键：对象键的顺序不同算同一个查询，值不同就不同", () => {
  assert.equal(cacheKeyOf({ a: 1, b: { x: [1, 2], y: "z" } }), cacheKeyOf({ b: { y: "z", x: [1, 2] }, a: 1 }));
  assert.notEqual(cacheKeyOf({ a: 1, b: [1, 2] }), cacheKeyOf({ a: 1, b: [2, 1] }));
  assert.equal(cacheKeyOf({ a: 1, b: undefined }), cacheKeyOf({ a: 1 }));
});

test("时长：默认 120 秒、含今天 60 秒；可配，0 = 不缓存；含今天的不超过总时长", () => {
  assert.equal(liveCacheTtlMs(), 120_000);
  assert.equal(liveCacheTodayTtlMs(), 60_000);
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  assert.equal(liveCacheTtlMs(), 0);
  assert.equal(liveCacheTodayTtlMs(), 0);
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "30000";
  assert.equal(liveCacheTodayTtlMs(), 30_000);
});

test("过期后不命中；写入时代数变了（取数途中有写操作）不写；失效只清这个工作空间", () => {
  const gen = liveGeneration("w1");
  cachePut("w1", "k1", { v: 1 }, { at: 1000, ttlMs: 500, gen });
  assert.deepEqual(cacheGet("k1", 1200)?.value, { v: 1 });
  assert.equal(cacheGet("k1", 1500), null, "到期");
  cachePut("w1", "k2", 2, { at: Date.now(), ttlMs: 60_000, gen });
  cachePut("w2", "k3", 3, { at: Date.now(), ttlMs: 60_000, gen: liveGeneration("w2") });
  invalidateLiveCache("w1");
  assert.equal(cacheGet("k2"), null);
  assert.equal(cacheGet<number>("k3")?.value, 3, "别的工作空间不受影响");
  cachePut("w1", "k4", 4, { at: Date.now(), ttlMs: 60_000, gen });
  assert.equal(cacheGet("k4"), null, "取数开始后发生过写操作：不写入");
});

test("按最近使用淘汰：最多 100 个", () => {
  const gen = liveGeneration("w");
  for (let i = 0; i < 100; i++) cachePut("w", `k${i}`, i, { at: Date.now(), ttlMs: 60_000, gen });
  assert.equal(cacheGet("k0")?.value, 0, "用过一次，挪到最后");
  cachePut("w", "k100", 100, { at: Date.now(), ttlMs: 60_000, gen });
  assert.equal(cacheGet("k1"), null, "最久没用的被淘汰");
  assert.equal(cacheGet("k0")?.value, 0);
});

test("内存上限：合计超过 10 万行时淘汰最久没用的；单个结果超过上限不缓存", () => {
  const gen = liveGeneration("w");
  cachePut("w", "a", 1, { at: Date.now(), ttlMs: 60_000, gen, rows: 60_000 });
  cachePut("w", "b", 2, { at: Date.now(), ttlMs: 60_000, gen, rows: 30_000 });
  assert.equal(cacheGet("a")?.value, 1);
  cachePut("w", "c", 3, { at: Date.now(), ttlMs: 60_000, gen, rows: 30_000 });
  assert.equal(cacheGet("b"), null, "b 最久没用，被淘汰");
  assert.equal(cacheGet("a")?.value, 1);
  assert.equal(cacheGet("c")?.value, 3);
  cachePut("w", "huge", 4, { at: Date.now(), ttlMs: 60_000, gen, rows: 100_001 });
  assert.equal(cacheGet("huge"), null);
  assert.equal(cacheGet("a")?.value, 1, "超大的不挤掉别的");
});

test("同查询合并：并发 5 个只跑一次；一个调用方取消只让它自己退出，其余照常拿到结果", async () => {
  let runs = 0;
  let innerAborted = false;
  const run = async (signal: AbortSignal) => {
    runs++;
    signal.addEventListener("abort", () => (innerAborted = true));
    await new Promise((r) => setTimeout(r, 50));
    return { n: 42 };
  };
  const ac = new AbortController();
  const ps = [singleFlight("w", "k", ac.signal, run), ...Array.from({ length: 4 }, () => singleFlight("w", "k", undefined, run))];
  ac.abort(new Error("我不要了"));
  const out = await Promise.allSettled(ps);
  assert.equal(runs, 1);
  assert.equal(out[0].status, "rejected");
  assert.equal((out[0] as PromiseRejectedResult).reason.message, "我不要了");
  for (const o of out.slice(1)) assert.deepEqual((o as PromiseFulfilledResult<unknown>).value, { n: 42 });
  assert.equal(innerAborted, false, "还有人在等，取数不中止");
});

test("同查询合并：全部调用方取消才中止取数；之后的新调用重新取", async () => {
  let runs = 0;
  let innerAborted = false;
  const run = (signal: AbortSignal) =>
    new Promise<number>((resolve, reject) => {
      runs++;
      const t = setTimeout(() => resolve(runs), 30);
      signal.addEventListener("abort", () => {
        innerAborted = true;
        clearTimeout(t);
        reject(signal.reason);
      });
    });
  const a = new AbortController();
  const b = new AbortController();
  const pa = singleFlight("w", "k", a.signal, run);
  const pb = singleFlight("w", "k", b.signal, run);
  a.abort();
  assert.equal(innerAborted, false);
  b.abort();
  await Promise.allSettled([pa, pb]);
  assert.equal(innerAborted, true);
  assert.equal(await singleFlight("w", "k", undefined, run), 2, "重新取了一次");
});

test("失败的取数：等它的调用方都拿到同一个错误，不留在合并表里", async () => {
  let runs = 0;
  const run = async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 10));
    throw new Error("平台坏了");
  };
  const out = await Promise.allSettled([singleFlight("w", "k", undefined, run), singleFlight("w", "k", undefined, run)]);
  assert.ok(out.every((o) => o.status === "rejected" && o.reason.message === "平台坏了"));
  await assert.rejects(singleFlight("w", "k", undefined, run));
  assert.equal(runs, 2);
});

test("按平台限流：同时在途不超过上限，释放后排队的接上；取消的不占名额", async () => {
  process.env.ONTOLOGY_LIVE_PLATFORM_CONCURRENCY = "2";
  const r1 = await acquirePlatform("ws|i");
  const r2 = await acquirePlatform("ws|i");
  assert.ok(r1 && r2);
  let third = false;
  const p3 = acquirePlatform("ws|i").then((r) => ((third = true), r));
  const ac = new AbortController();
  const p4 = acquirePlatform("ws|i", ac.signal);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(third, false);
  assert.deepEqual(platformGateState("ws|i"), { active: 2, queued: 2, until: 0, backoff: 0 });
  ac.abort();
  assert.equal(await p4, null);
  r1!();
  const r3 = await p3;
  assert.ok(r3);
  assert.equal(platformGateState("ws|i").active, 2);
  r2!();
  r3!();
  assert.equal(platformGateState("ws|i").active, 0);
  assert.equal((await acquirePlatform("other|i")) !== null, true, "别的集成不受影响");
});

test("限流退避：1、2、4、8 秒封顶；退避期间新调用等到结束才发；成功后清零", async () => {
  assert.equal(notePlatformThrottled("ws|m"), 1000);
  assert.equal(notePlatformThrottled("ws|m"), 2000);
  assert.equal(notePlatformThrottled("ws|m"), 4000);
  assert.equal(notePlatformThrottled("ws|m"), 8000);
  assert.equal(notePlatformThrottled("ws|m"), 8000);
  notePlatformOk("ws|m");
  assert.equal(platformGateState("ws|m").backoff, 0);
  notePlatformThrottled("ws|m");
  const t0 = Date.now();
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 150);
  assert.equal(await acquirePlatform("ws|m", ac.signal), null, "等退避时取消：不发");
  assert.ok(Date.now() - t0 >= 140);
  assert.equal(platformGateState("ws|m").active, 0, "取消后名额还回去");
});
