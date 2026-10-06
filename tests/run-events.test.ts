/**
 * SSE 读取循环（I6）：不依赖 React 的 readRunEvents，用假的 fetch 驱动。
 * 断线重试策略是基线 §1 的硬约束：连续失败最多 4 次、间隔 800ms、带 after=<游标> 续传；
 * 某次尝试只要收到过事件就把失败计数清零；流正常结束却没等到 run_finished 算断线，不自动重连。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readRunEvents, runEventEffect } from "../src/features/conversation/runEvents.ts";
import type { RunEvent } from "../src/features/conversation/runState.ts";

const enc = new TextEncoder();
const ev = (id: number, type = "text_delta", data: any = { delta: "x" }, createdAt = 1000): RunEvent => ({ id, type, data, createdAt });
const frame = (e: RunEvent) => `id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`;

/** 一次成功的连接：按块吐出事件，最后正常关闭（close）或中途断开（error）。每个元素是一块，块里可以有多个事件。 */
function stream(chunks: RunEvent[][], end: "close" | "error" = "close") {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++].map(frame).join("")));
      else if (end === "error") c.error(new Error("network lost"));
      else c.close();
    },
  });
  return () => Promise.resolve(new Response(body, { status: 200 }));
}
const fail = () => () => Promise.reject(new TypeError("Failed to fetch"));

function harness(plan: Array<() => Promise<Response>>, extra: { onEvent?: (e: RunEvent) => void; after?: number } = {}) {
  const urls: string[] = [];
  const headers: unknown[] = [];
  const sleeps: number[] = [];
  const events: number[] = [];
  const controller = new AbortController();
  const run = readRunEvents({
    fetch: (url, init) => {
      urls.push(url);
      headers.push(init.headers);
      const next = plan.shift();
      return next ? next() : Promise.reject(new Error("计划外的请求"));
    },
    runId: "r1",
    after: extra.after,
    headers: { "x-workspace-id": "w1" },
    signal: controller.signal,
    sleep: async (ms) => void sleeps.push(ms),
    onEvent: (e) => {
      events.push(e.id);
      extra.onEvent?.(e);
    },
  });
  return { run, urls, headers, sleeps, events, controller };
}

test("readRunEvents：连续失败 4 次后返回 lost（retries），每次间隔 800ms", async () => {
  const h = harness([fail(), fail(), fail(), fail()]);
  assert.deepEqual(await h.run, { outcome: "lost", reason: "retries" });
  assert.equal(h.urls.length, 4);
  assert.deepEqual(h.sleeps, [800, 800, 800]);
  assert.deepEqual(h.urls, Array(4).fill("/api/runs/r1/events?after=0"));
  assert.deepEqual(h.headers[0], { "x-workspace-id": "w1" });
});

test("readRunEvents：某次尝试收到过事件就把失败计数清零，之后要再连续失败 4 次才算断线", async () => {
  const h = harness([fail(), fail(), stream([[ev(1), ev(2)]], "error"), fail(), fail(), fail(), fail()]);
  assert.deepEqual(await h.run, { outcome: "lost", reason: "retries" });
  assert.equal(h.urls.length, 7, "不清零的话第 4 次请求之后就放弃了");
  assert.deepEqual(h.events, [1, 2]);
});

test("readRunEvents：流正常结束但没收到 run_finished → lost（closed），不自动重连", async () => {
  const h = harness([stream([[ev(1)]], "close")]);
  assert.deepEqual(await h.run, { outcome: "lost", reason: "closed" });
  assert.equal(h.urls.length, 1);
});

test("readRunEvents：收到 run_finished 后流结束 → finished；中途断开再续上时，之前见过的 run_finished 仍然算数", async () => {
  const a = harness([stream([[ev(1), ev(2, "run_finished", { status: "completed" })]])]);
  assert.deepEqual(await a.run, { outcome: "finished" });
  const b = harness([stream([[ev(1, "run_finished", { status: "completed" })]], "error"), stream([])]);
  assert.deepEqual(await b.run, { outcome: "finished" });
  assert.equal(b.urls.length, 2);
});

test("readRunEvents：重试时 after 用的是最新的游标（起点可以由调用方给）", async () => {
  const h = harness([stream([[ev(3), ev(5)]], "error"), fail(), stream([[ev(6, "run_finished", {})]])], { after: 2 });
  assert.deepEqual(await h.run, { outcome: "finished" });
  assert.deepEqual(h.urls, ["/api/runs/r1/events?after=2", "/api/runs/r1/events?after=5", "/api/runs/r1/events?after=5"]);
});

test("readRunEvents：非 2xx 响应也算一次失败", async () => {
  const h = harness([() => Promise.resolve(new Response(JSON.stringify({ error: "x" }), { status: 502 })), fail(), fail(), fail()]);
  assert.deepEqual(await h.run, { outcome: "lost", reason: "retries" });
  assert.equal(h.urls.length, 4);
});

test("readRunEvents：abort 之后不再调用 onEvent（同一块里剩下的事件、后面的块都不派发）", async () => {
  let h: ReturnType<typeof harness>;
  h = harness([stream([[ev(1), ev(2)], [ev(3)]])], { onEvent: (e) => e.id === 1 && h.controller.abort() });
  assert.deepEqual(await h.run, { outcome: "aborted" });
  assert.deepEqual(h.events, [1]);
});

test("readRunEvents：等待重试期间被 abort → aborted，不再发请求", async () => {
  const urls: string[] = [];
  const controller = new AbortController();
  const r = await readRunEvents({
    fetch: (url) => {
      urls.push(url);
      return Promise.reject(new TypeError("Failed to fetch"));
    },
    runId: "r1",
    signal: controller.signal,
    sleep: async () => controller.abort(),
    onEvent: () => assert.fail("不该有事件"),
  });
  assert.deepEqual(r, { outcome: "aborted" });
  assert.equal(urls.length, 1);
});

test("readRunEvents：onEvent 自己抛异常不能被当成网络错误去重连", async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    const h = harness([stream([[ev(1), ev(2, "run_finished", {})]])], {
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

test("runEventEffect：回放期间只有新鲜事件（订阅开始前 5 秒以内）才触发 toast / refresh；run_finished 一律触发", () => {
  const since = 100_000;
  assert.deepEqual(runEventEffect(ev(1, "memory_saved", { name: "偏好" }, since - 5000), since), { type: "memorySaved", name: "偏好" });
  assert.equal(runEventEffect(ev(1, "memory_saved", { name: "偏好" }, since - 5001), since), null);
  assert.deepEqual(runEventEffect(ev(2, "artifact_created", { id: "a" }, since + 10), since), { type: "artifactCreated" });
  assert.equal(runEventEffect(ev(2, "artifact_created", { id: "a" }, 1), since), null);
  assert.deepEqual(runEventEffect(ev(3, "run_finished", { status: "completed" }, 1), since), { type: "finished" });
  assert.equal(runEventEffect(ev(4, "text_delta", { delta: "x" }, since), since), null);
});

test("skill_created（Agent 自建技能）新鲜时触发 skillCreated：刷新资源列表并提示技能名", () => {
  const since = 10_000;
  assert.deepEqual(runEventEffect(ev(5, "skill_created", { name: "sales-summary", replaced: false }, since + 1), since), { type: "skillCreated", name: "sales-summary", replaced: false });
  assert.equal(runEventEffect(ev(5, "skill_created", { name: "x" }, 1), since), null);
});
