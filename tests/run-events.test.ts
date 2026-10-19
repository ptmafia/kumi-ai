/**
 * SSE 读取循环（I6 → F1 加固）：不依赖 React 的 readRunEvents，用假的 fetch 驱动。
 * 生产要求滚动发布零中断：断线指数退避 + 抖动（500ms 起、30s 封顶），页面可见时无限重试；
 * 正常关闭却没等到 run_finished 也从游标续传；读超时看门狗（注释行 `: ping` 也算有数据）；
 * 服务端排空时发的 {type:"reconnect"} 立即续连；只有 401 / 403 / 404 才停。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BACKOFF_MAX_MS, MAX_EMPTY_CLOSES, backoffDelay, isFresh, readRunEvents, runEventEffect } from "../src/features/conversation/runEvents.ts";
import type { RunEvent } from "../src/features/conversation/runState.ts";

const enc = new TextEncoder();
const ev = (id: number, type = "text_delta", data: any = { delta: "x" }, createdAt = 1000): RunEvent => ({ id, type, data, createdAt });
const frame = (e: RunEvent | { type: string }) => ("id" in e ? `id: ${e.id}\n` : "") + `data: ${JSON.stringify(e)}\n\n`;

/** 一次成功的连接：按块吐出事件，最后正常关闭（close）、中途断开（error）或一直挂着（hang）。块可以是事件数组或原始文本。 */
function stream(chunks: Array<Array<RunEvent | { type: string }> | string>, end: "close" | "error" | "hang" = "close") {
  let i = 0;
  return (_url: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (i < chunks.length) {
          const ch = chunks[i++];
          c.enqueue(enc.encode(typeof ch === "string" ? ch : ch.map(frame).join("")));
        } else if (end === "error") c.error(new Error("network lost"));
        else if (end === "close") c.close();
        else return new Promise<void>(() => {}); // hang：再也不来数据
      },
    });
    init.signal?.addEventListener("abort", () => body.cancel().catch(() => {}));
    return Promise.resolve(new Response(body, { status: 200 }));
  };
}
const fail = () => () => Promise.reject(new TypeError("Failed to fetch"));
const status = (s: number) => () => Promise.resolve(new Response(JSON.stringify({ error: "x" }), { status: s }));
const finished = (id: number) => ev(id, "run_finished", { status: "completed" });

type Plan = Array<(url: string, init: RequestInit) => Promise<Response>>;
function harness(plan: Plan, extra: Partial<Parameters<typeof readRunEvents>[0]> = {}) {
  const urls: string[] = [];
  const headers: unknown[] = [];
  const sleeps: number[] = [];
  const events: number[] = [];
  const statuses: string[] = [];
  const controller = new AbortController();
  const run = readRunEvents({
    fetch: (url, init) => {
      urls.push(url);
      headers.push(init.headers);
      const next = plan.shift();
      if (next) return next(url, init);
      // 计划外的请求：停下读取，让用例按断言失败。只拒绝的话会被当成网络错误无限重试，sleep 又立即返回 → 死循环到 OOM
      controller.abort();
      return Promise.reject(new Error("计划外的请求"));
    },
    runId: "r1",
    headers: { "x-workspace-id": "w1" },
    signal: controller.signal,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 1,
    isHidden: () => false,
    wake: () => () => {},
    onStatus: (s) => statuses.push(s),
    ...extra,
    onEvent: (e) => {
      events.push(e.id);
      extra.onEvent?.(e);
    },
  });
  return { run, urls, headers, sleeps, events, statuses, controller };
}

test("backoffDelay：500ms 起指数增长，30s 封顶，带抖动（落在 [d/2, d]）", () => {
  assert.equal(backoffDelay(0, () => 1), 500);
  assert.equal(backoffDelay(1, () => 1), 1000);
  assert.equal(backoffDelay(3, () => 1), 4000);
  assert.equal(backoffDelay(20, () => 1), BACKOFF_MAX_MS);
  assert.equal(BACKOFF_MAX_MS, 30_000);
  assert.equal(backoffDelay(0, () => 0), 250);
  assert.equal(backoffDelay(20, () => 0), 15_000);
});

test("readRunEvents：页面可见时不限次数重试（连续失败 12 次仍在重试），间隔按退避增长，带游标与工作空间头", async () => {
  const h = harness([...Array.from({ length: 12 }, fail), stream([[finished(1)]])]);
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.equal(h.urls.length, 13);
  assert.deepEqual(h.sleeps.slice(0, 4), [500, 1000, 2000, 4000]);
  assert.equal(Math.max(...h.sleeps), BACKOFF_MAX_MS);
  assert.deepEqual(h.urls[0], "/api/runs/r1/events?after=0");
  assert.deepEqual(h.headers[0], { "x-workspace-id": "w1" });
  assert.equal(h.statuses[0], "reconnecting");
  assert.equal(h.statuses.at(-1), "connected");
});

test("readRunEvents：页面在后台时按封顶间隔重试", async () => {
  const h = harness([fail(), fail(), stream([[finished(1)]])], { isHidden: () => true });
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.sleeps, [BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
});

test("readRunEvents：收到过事件就把退避清零", async () => {
  const h = harness([fail(), fail(), stream([[ev(1), ev(2)]], "error"), fail(), stream([[finished(3)]])]);
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.sleeps, [500, 1000, 500, 1000]);
  assert.deepEqual(h.urls.at(-1), "/api/runs/r1/events?after=2");
});

test("readRunEvents：401 / 403 / 404 是终态，不重试；5xx 与 429 照常重试", async () => {
  for (const [s, reason] of [
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "notFound"],
  ] as const) {
    const h = harness([status(s)]);
    assert.deepEqual(await h.run, { outcome: "lost", reason });
    assert.equal(h.urls.length, 1);
  }
  const h = harness([status(502), status(503), status(429), status(500), stream([[finished(1)]])]);
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.equal(h.urls.length, 5);
});

test("readRunEvents：流正常结束却没等到 run_finished → 从游标续传（服务端排空 / 代理断开）", async () => {
  const h = harness([stream([[ev(1)]], "close"), stream([[ev(2), finished(3)]])]);
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.urls, ["/api/runs/r1/events?after=0", "/api/runs/r1/events?after=1"]);
  assert.deepEqual(h.events, [1, 2, 3]);
});

test("readRunEvents：连续多次正常关闭且一个事件都没有（运行其实已经结束、终态事件缺失）→ lost（ended），交给调用方重新同步", async () => {
  const h = harness(Array.from({ length: MAX_EMPTY_CLOSES }, () => stream([], "close")));
  assert.deepEqual(await h.run, { outcome: "lost", reason: "ended" });
  assert.equal(h.urls.length, MAX_EMPTY_CLOSES);
});

test("readRunEvents：服务端发 {type:\"reconnect\"}（排空）→ 不派发、不等待，立即从游标续连", async () => {
  const h = harness([stream([[ev(4), { type: "reconnect" }]], "hang"), stream([[finished(5)]])], { after: 3 });
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.urls, ["/api/runs/r1/events?after=3", "/api/runs/r1/events?after=4"]);
  assert.deepEqual(h.events, [4, 5]);
  assert.deepEqual(h.sleeps, []);
});

test("readRunEvents：看门狗——太久一个字节都没收到就断开重连", async () => {
  const h = harness([stream([[ev(1)]], "hang"), stream([[finished(2)]])], { watchdogMs: 30 });
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.urls, ["/api/runs/r1/events?after=0", "/api/runs/r1/events?after=1"]);
});

test("readRunEvents：注释行 `: ping` 也算收到数据，重置看门狗", async () => {
  const pings = Array.from({ length: 40 }, () => ": ping\n\n");
  let i = 0;
  const slow = (_url: string, _init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 10));
        if (i < pings.length) c.enqueue(enc.encode(pings[i++]));
        else {
          c.enqueue(enc.encode(frame(finished(1))));
          c.close();
        }
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  // 看门狗留足余量（300ms 对 10ms 的 ping 间隔）：全量并行跑时定时器会被拖慢，30ms 的余量不够
  const h = harness([slow], { watchdogMs: 300 });
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.equal(h.urls.length, 1, "40 × 10ms 的 ping 共 400ms，超过看门狗 300ms，但每次 ping 都重置了它");
});

test("测试脚手架：计划外的请求让读取停下（aborted），不会在立即返回的 sleep 上空转到内存耗尽", async () => {
  // 全量并行跑时 CPU 很忙，10ms 的定时器可能拖到超过看门狗：看门狗断开重连，第二次请求不在计划里。
  // 计划外的请求若只是普通网络错误，readRunEvents 会无限重试，而 harness 的 sleep 立即返回 → 微任务死循环、数组无限增长 → OOM。
  const late = (_url: string, _init: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          async pull(c) {
            await new Promise((r) => setTimeout(r, 60)); // 被拖慢的 ping，晚于 30ms 看门狗
            c.enqueue(enc.encode(": ping\n\n"));
          },
        }),
        { status: 200 },
      ),
    );
  const h = harness([late], { watchdogMs: 30 });
  assert.deepEqual(await h.run, { outcome: "aborted" });
  assert.equal(h.urls.length, 2);
});

test("readRunEvents：等待重试时网络恢复 / 页面重新可见（wake）→ 立即重试，不等退避结束", async () => {
  let trigger: () => void = () => {};
  const h = harness([fail(), stream([[finished(1)]])], {
    sleep: () => new Promise<void>(() => {}), // 退避永远不结束
    wake: (t) => {
      trigger = t;
      return () => {};
    },
  });
  await new Promise((r) => setTimeout(r, 5));
  trigger();
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.equal(h.urls.length, 2);
});

test("readRunEvents：收到 run_finished 后流结束 → finished；见过 run_finished 之后再断开也是 finished，不再重连", async () => {
  const a = harness([stream([[ev(1), finished(2)]])]);
  assert.deepEqual(await a.run, { outcome: "finished" });
  const b = harness([stream([[finished(1)]], "error")]);
  assert.deepEqual(await b.run, { outcome: "finished" });
  assert.equal(b.urls.length, 1);
});

test("readRunEvents：abort 之后不再调用 onEvent（同一块里剩下的事件、后面的块都不派发）", async () => {
  let h: ReturnType<typeof harness>;
  h = harness([stream([[ev(1), ev(2)], [ev(3)]])], { onEvent: (e) => e.id === 1 && h.controller.abort() });
  assert.deepEqual(await h.run, { outcome: "aborted" });
  assert.deepEqual(h.events, [1]);
});

test("readRunEvents：等待重试期间被 abort → aborted，不再发请求", async () => {
  const controller = new AbortController();
  const urls: string[] = [];
  const r = await readRunEvents({
    fetch: (url) => {
      urls.push(url);
      return Promise.reject(new TypeError("Failed to fetch"));
    },
    runId: "r1",
    signal: controller.signal,
    sleep: () => new Promise<void>(() => {}),
    isHidden: () => false,
    wake: () => {
      setTimeout(() => controller.abort(), 5);
      return () => {};
    },
    onEvent: () => assert.fail("不该有事件"),
  });
  assert.deepEqual(r, { outcome: "aborted" });
  assert.equal(urls.length, 1);
});

test("readRunEvents：onEvent 自己抛异常不能被当成网络错误去重连", async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    const h = harness([stream([[ev(1), finished(2)]])], {
      onEvent: (e) => {
        if (e.id === 1) throw new Error("回调出错");
      },
    });
    assert.deepEqual(await h.run, { outcome: "finished" });
    assert.equal(h.urls.length, 1);
    assert.deepEqual(h.events, [1, 2]);
  } finally {
    console.error = errors;
  }
});

test("readRunEvents：连接建立时把服务端时间（Date 头）交给 onOpen，用来判断回放事件是否新鲜", async () => {
  const opened: (number | null)[] = [];
  const dated = () => Promise.resolve(new Response(enc.encode(frame(finished(1))), { status: 200, headers: { date: "Wed, 07 Oct 2026 10:00:00 GMT" } }));
  const h = harness([dated], { onOpen: (serverNow) => opened.push(serverNow) });
  await h.run;
  assert.deepEqual(opened, [Date.parse("Wed, 07 Oct 2026 10:00:00 GMT")]);
});

test("isFresh：游标之前的一律不新鲜；回放订阅（replaySince）再按服务端时间判断，与客户端时钟无关", () => {
  assert.equal(isFresh(ev(5, "x", {}, 1), { afterId: 5, replaySince: null }), false);
  assert.equal(isFresh(ev(6, "x", {}, 1), { afterId: 5, replaySince: null }), true, "本页面发起的运行：游标之后都新鲜");
  const since = 100_000;
  assert.equal(isFresh(ev(1, "x", {}, since - 5000), { afterId: 0, replaySince: since }), true);
  assert.equal(isFresh(ev(1, "x", {}, since - 5001), { afterId: 0, replaySince: since }), false);
});

test("runEventEffect：只有新鲜事件才触发 toast / refresh；run_finished 一律触发", () => {
  const b = { afterId: 0, replaySince: 100_000 };
  assert.deepEqual(runEventEffect(ev(1, "memory_saved", { name: "偏好" }, 99_000), b), { type: "memorySaved", name: "偏好" });
  assert.equal(runEventEffect(ev(1, "memory_saved", { name: "偏好" }, 1), b), null);
  assert.deepEqual(runEventEffect(ev(2, "artifact_created", { id: "a" }, 100_010), b), { type: "artifactCreated" });
  assert.equal(runEventEffect(ev(2, "artifact_created", { id: "a" }, 100_010), { afterId: 2, replaySince: null }), null);
  assert.deepEqual(runEventEffect(ev(3, "run_finished", { status: "completed" }, 1), { afterId: 9, replaySince: null }), { type: "finished" });
  assert.equal(runEventEffect(ev(4, "text_delta", { delta: "x" }, 100_000), b), null);
});

test("skill_created（Agent 自建技能）新鲜时触发 skillCreated：刷新资源列表并提示技能名", () => {
  const b = { afterId: 0, replaySince: 10_000 };
  assert.deepEqual(runEventEffect(ev(5, "skill_created", { name: "sales-summary", replaced: false }, 10_001), b), { type: "skillCreated", name: "sales-summary", replaced: false });
  assert.equal(runEventEffect(ev(5, "skill_created", { name: "x" }, 1), b), null);
});
