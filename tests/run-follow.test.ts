/** followRunEvents（会话 SSE 与 agents.chat 共用）：长时间跟随不能在 AbortSignal 上累积监听器（审查 I4）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("run-follow");
after(teardownTestDb);
const { now } = await import("../server/store");
const { followRunEvents } = await import("../server/engine/run-follow");
const { ctx } = await seedWorkspace({ workspaceId: "ws_follow", userId: "u_follow", name: "F" });

test("运行一直在途：轮询很多轮后 signal 上的 abort 监听器不超过 1 个；中止后立即结束", async () => {
  await insertRow("sessions", { id: "s_f", workspaceId: "ws_follow", agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_f", workspaceId: "ws_follow", sessionId: "s_f", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const ac = new AbortController();
  const done = followRunEvents(ctx, "run_f", () => {}, { signal: ac.signal, intervalMs: 2 });
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(getEventListeners(ac.signal, "abort").length <= 1, `监听器累积到 ${getEventListeners(ac.signal, "abort").length} 个`);
  ac.abort();
  await done;
});

test("跨实例写事件：小 id 比大 id 晚提交（另一个实例写的审批决定），跟随者在回看窗口内补发，不丢", async () => {
  await insertRow("sessions", { id: "s_gap", workspaceId: "ws_follow", agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_gap", workspaceId: "ws_follow", sessionId: "s_gap", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const ev = (id: number, type: string) => insertRow("events", { id, workspaceId: "ws_follow", runId: "run_gap", type, data: "{}", createdAt: now() });
  await ev(900100, "a");
  await ev(900102, "c");
  const got: number[] = [];
  const ac = new AbortController();
  const done = followRunEvents(ctx, "run_gap", (e) => got.push(e.id), { signal: ac.signal, intervalMs: 5 });
  // 条件等待（不是固定睡眠）：负载高时轮询会变慢，睡 80ms / 120ms 不保证跟随者已经读到
  const until = async (cond: () => boolean, what: string) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > 10_000) throw new Error("等待超时：" + what + "，已收到 " + JSON.stringify(got));
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await until(() => got.length >= 2, "跟随者读到 a、c"); // 已越过 900102
  await ev(900101, "b"); // 晚提交的小 id
  await until(() => got.length >= 3, "跟随者补发 b");
  ac.abort();
  await done;
  // pg 的测试辅助会忽略显式 id（自增），以库里这个运行的实际事件 id 为准；sqlite 上确实构造出了「晚提交的小 id」
  const { findRows } = await import("./helpers/db.ts");
  const ids = ((await findRows("events", { runId: "run_gap" })) as any[]).map((e) => Number(e.id)).sort((x, y) => x - y);
  assert.equal(ids.length, 3);
  assert.deepEqual([...got].sort((x, y) => x - y), ids);
  assert.equal(new Set(got).size, got.length, "不重复发");
});

test("空闲时轮询退避：没有新事件时查询频率降下来（不再每 180ms 打一次库）", async () => {
  await insertRow("sessions", { id: "s_idle", workspaceId: "ws_follow", agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_idle", workspaceId: "ws_follow", sessionId: "s_idle", status: "awaiting_approval", mode: "live", snapshot: "{}", createdAt: now() });
  const { _followStatsForTests } = await import("../server/engine/run-follow");
  const before = _followStatsForTests().polls;
  const ac = new AbortController();
  const done = followRunEvents(ctx, "run_idle", () => {}, { signal: ac.signal, intervalMs: 10, maxIntervalMs: 200 });
  await new Promise((r) => setTimeout(r, 1000));
  ac.abort();
  await done;
  const polls = _followStatsForTests().polls - before;
  assert.ok(polls < 30, `1 秒里轮询了 ${polls} 次（固定 10ms 间隔会是 ~100 次）`);
});
