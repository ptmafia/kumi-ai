/**
 * 运行排队（server/engine/run-queue.ts，稳定性走查 P1-3）：工作空间的并发名额满了时，会话页发的消息不再 429 直接失败，
 * 而是排进队列（runs.status = queued，消息原文随 run_queued 事件落库，刷新不丢），有空位时按先后自动开始。
 * 覆盖：排队与位置、空位出来自动开始并跑完、排队中停止、排队已满的硬上限、多实例认领（同一条只开始一次、别的实例已认领的不再开始）、
 * 跨工作空间不互相堵、同一工作空间先来先开始、重启后排队恢复、发起人已不是成员时落 failed 并释放会话。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

process.env.MAX_RUNS_PER_WORKSPACE = "1";
process.env.MAX_QUEUED_PER_WORKSPACE = "3";
await setupTestDb("run-queue");
after(async () => {
  await teardownTestDb();
});
const { runWithHarness, whenRunSettles, cancelKumiRun, startQueuedRun } = await import("../server/engine/wiring");
const { runWorkspaces, harnessRuns, totalRunCount } = await import("../server/engine/concurrency");
const { pumpRunQueue, startRunQueue, MAX_QUEUED_PER_WORKSPACE, _resetRunQueueForTests } = await import("../server/engine/run-queue");
const { createSession } = await import("../server/engine/sessions");
const { addAgent } = await import("./helpers/apps.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Runs, Sessions, Events, Memberships } = await import("../server/db/entities.ts");
const { eventsFlushed } = await import("../server/runtime");

const a = await seedWorkspace({ workspaceId: "ws_q_a", userId: "u_q_a", name: "A" });
const b = await seedWorkspace({ workspaceId: "ws_q_b", userId: "u_q_b", name: "B" });
const agentA = await addAgent(a.ctx, "A");
const agentB = await addAgent(b.ctx, "B");

/** 模拟这个工作空间有一个运行一直占着名额 */
function block(ws: string): () => void {
  const key = `run_block_${ws}_${Math.random().toString(36).slice(2)}`;
  harnessRuns.set(key, new Promise<void>(() => {}));
  runWorkspaces.set(key, ws);
  return () => {
    harnessRuns.delete(key);
    runWorkspaces.delete(key);
  };
}
const runRow = (id: string) => repo(Runs).findOne({ where: { id } });
async function events(runId: string, type: string) {
  await eventsFlushed(runId);
  return (await repo(Events).find({ where: { runId, type }, order: { id: "ASC" } })).map((e) => JSON.parse(e.data));
}
async function waitFor(cond: () => Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("等待超时");
}
async function settle(runId: string) {
  await waitFor(async () => (await runRow(runId))?.status !== "queued");
  await whenRunSettles(runId);
  await waitFor(async () => !["running", "queued", "awaiting_approval"].includes((await runRow(runId))!.status));
}

test("名额满时排队：返回 queued 与位置、消息原文落库、会话占住；空位出来后按先后自动开始并跑完", async () => {
  const unblock = block("ws_q_a");
  const s1 = await createSession(a.ctx, agentA, "s1");
  const s2 = await createSession(a.ctx, agentA, "s2");
  let r1: Awaited<ReturnType<typeof runWithHarness>>, r2: typeof r1;
  try {
    // 不带 queue 的调用照旧 429（API、评估等调用方的语义不变）
    await assert.rejects(runWithHarness(a.ctx, agentA, s1.id, "不排队"), (e: any) => e.status === 429);
    r1 = await runWithHarness(a.ctx, agentA, s1.id, "第一条消息", { queue: true });
    r2 = await runWithHarness(a.ctx, agentA, s2.id, "第二条消息", { queue: true });
    assert.equal(r1.status, "queued");
    assert.equal(r1.position, 0);
    assert.equal(r2.status, "queued");
    assert.equal(r2.position, 1);
    const row = await runRow(r1.runId);
    assert.equal(row?.status, "queued");
    assert.ok(row?.queued, "开始要用的请求存在运行行上");
    assert.equal((await repo(Sessions).findOneBy({ id: s1.id }))?.activeRun, r1.runId, "排队中的会话被占住（不会再并发发一条）");
    const q = await events(r1.runId, "run_queued");
    assert.equal(q[0].input, "第一条消息", "刷新后能从 run_queued 事件恢复这条消息");
    assert.equal(q[0].position, 0);
    // 还满着：泵一次也不开始
    await pumpRunQueue();
    assert.equal((await runRow(r1.runId))?.status, "queued");
  } finally {
    unblock();
  }
  await pumpRunQueue();
  assert.notEqual((await runRow(r1!.runId))?.status, "queued", "空位出来先开始最早的");
  assert.equal((await runRow(r2!.runId))?.status, "queued", "名额只有 1 个，第二条继续排队");
  const pos = await events(r2!.runId, "run_queued");
  assert.equal(pos.at(-1).position, 0, "前面的开始后，后面的顺位前移");
  await settle(r1!.runId);
  assert.equal((await runRow(r1!.runId))?.status, "completed");
  const saved = await events(r1!.runId, "message_saved");
  assert.ok(saved.some((m) => m.role === "user" && JSON.stringify(m.content).includes("第一条消息")), "开始后用户消息照常提交进会话");
  // 第一条结束释放名额后，第二条自动开始（不用再发）
  await settle(r2!.runId);
  assert.equal((await runRow(r2!.runId))?.status, "completed");
  assert.equal((await runRow(r2!.runId))?.queued ?? null, null, "开始后清掉排队数据");
  assert.equal((await repo(Sessions).findOneBy({ id: s2.id }))?.activeRun, null);
});

test("排队中停止：落 cancelled、释放会话、发 run_finished；后面的顺位前移", async () => {
  const unblock = block("ws_q_a");
  try {
    const s1 = await createSession(a.ctx, agentA, "c1");
    const s2 = await createSession(a.ctx, agentA, "c2");
    const r1 = await runWithHarness(a.ctx, agentA, s1.id, "要停的", { queue: true });
    const r2 = await runWithHarness(a.ctx, agentA, s2.id, "后面的", { queue: true });
    assert.equal(r2.position, 1);
    await cancelKumiRun(a.ctx, r1.runId);
    const row = await runRow(r1.runId);
    assert.equal(row?.status, "cancelled");
    assert.ok(row?.finishedAt);
    assert.equal((await repo(Sessions).findOneBy({ id: s1.id }))?.activeRun, null);
    const fin = await events(r1.runId, "run_finished");
    assert.equal(fin.at(-1).status, "cancelled");
    await pumpRunQueue();
    assert.equal((await events(r2.runId, "run_queued")).at(-1).position, 0);
    await cancelKumiRun(a.ctx, r2.runId);
  } finally {
    unblock();
  }
});

test("排队已满是真正的硬上限：429（code queue_full），不建运行、不占会话", async () => {
  assert.equal(MAX_QUEUED_PER_WORKSPACE, 3);
  const unblock = block("ws_q_a");
  const ids: string[] = [];
  try {
    for (let i = 0; i < 3; i++) {
      const s = await createSession(a.ctx, agentA, `f${i}`);
      ids.push((await runWithHarness(a.ctx, agentA, s.id, `第 ${i} 条`, { queue: true })).runId);
    }
    const s = await createSession(a.ctx, agentA, "full");
    await assert.rejects(runWithHarness(a.ctx, agentA, s.id, "满了", { queue: true }), (e: any) => e.status === 429 && e.code === "queue_full");
    assert.equal((await repo(Sessions).findOneBy({ id: s.id }))?.activeRun, null);
    assert.equal(await repo(Runs).count({ where: { sessionId: s.id } }), 0);
  } finally {
    for (const id of ids) await cancelKumiRun(a.ctx, id);
    unblock();
  }
});

test("多实例：别的实例已经认领的不再开始；同一条并发认领只开始一次、不漏名额", async () => {
  const unblock = block("ws_q_b");
  const s1 = await createSession(b.ctx, agentB, "m1");
  const s2 = await createSession(b.ctx, agentB, "m2");
  const r1 = await runWithHarness(b.ctx, agentB, s1.id, "一", { queue: true });
  const r2 = await runWithHarness(b.ctx, agentB, s2.id, "二", { queue: true });
  unblock();
  // 别的实例抢先认领了 r1（条件更新 queued → running）
  await repo(Runs).update({ id: r1.runId, status: "queued" }, { status: "running", instanceId: "other-instance", heartbeatAt: Date.now() });
  const before = totalRunCount();
  assert.equal(await startQueuedRun(r1.runId, "ws_q_b"), "busy", "认领失败不开始");
  assert.equal(totalRunCount(), before, "认领失败时释放预留的名额");
  // 同时泵三次：r2 只开始一次
  await Promise.all([pumpRunQueue(), pumpRunQueue(), pumpRunQueue()]);
  await settle(r2.runId);
  assert.equal((await events(r2.runId, "run_started")).length, 1, "只开始一次");
  // 收尾模拟的「别的实例」那条
  await repo(Runs).update({ id: r1.runId }, { status: "completed", finishedAt: Date.now() });
  await repo(Sessions).update({ id: s1.id }, { activeRun: null });
});

test("公平：被堵的工作空间不挡别的工作空间；同一工作空间先来先开始", async () => {
  const unblockA = block("ws_q_a");
  const unblockB = block("ws_q_b");
  const sa1 = await createSession(a.ctx, agentA, "a1");
  const sa2 = await createSession(a.ctx, agentA, "a2");
  const sb1 = await createSession(b.ctx, agentB, "b1");
  const a1 = await runWithHarness(a.ctx, agentA, sa1.id, "A 先", { queue: true });
  const b1 = await runWithHarness(b.ctx, agentB, sb1.id, "B", { queue: true });
  const a2 = await runWithHarness(a.ctx, agentA, sa2.id, "A 后", { queue: true });
  unblockB();
  await pumpRunQueue();
  assert.notEqual((await runRow(b1.runId))?.status, "queued", "A 还满着，不挡 B");
  assert.equal((await runRow(a1.runId))?.status, "queued");
  await settle(b1.runId);
  unblockA();
  await pumpRunQueue();
  assert.notEqual((await runRow(a1.runId))?.status, "queued", "A 里先来的先开始");
  assert.equal((await runRow(a2.runId))?.status, "queued", "后来的不插队");
  await settle(a1.runId);
  await settle(a2.runId);
});

test("重启后排队恢复：启动收尾不动排队中的运行，队列启动后接着开始", async () => {
  const unblock = block("ws_q_a");
  const s = await createSession(a.ctx, agentA, "restart");
  const r = await runWithHarness(a.ctx, agentA, s.id, "重启前排的", { queue: true });
  // 模拟进程重启：内存里的排队状态清空，再走一遍启动收尾。名额还占着时核对（先放开名额的话，前面用例留下的排队轮询
  // 可能在核对前就把它开始了，pg 上偶发「running ≠ queued」）
  _resetRunQueueForTests();
  const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery");
  await settleInterruptedRunsAtStartup();
  assert.equal((await runRow(r.runId))?.status, "queued", "启动收尾不把排队中的运行当成中断");
  assert.equal((await repo(Sessions).findOneBy({ id: s.id }))?.activeRun, r.runId);
  unblock();
  const stop = startRunQueue(50);
  try {
    await settle(r.runId);
  } finally {
    stop();
  }
  assert.equal((await runRow(r.runId))?.status, "completed");
  const saved = await events(r.runId, "message_saved");
  assert.ok(saved.some((m) => m.role === "user" && JSON.stringify(m.content).includes("重启前排的")));
});

test("开始时发起人已不是成员：落 failed、释放会话、不跑", async () => {
  const c = await seedWorkspace({ workspaceId: "ws_q_c", userId: "u_q_c", name: "C" });
  const agentC = await addAgent(c.ctx, "C");
  const unblock = block("ws_q_c");
  const s = await createSession(c.ctx, agentC, "gone");
  const r = await runWithHarness(c.ctx, agentC, s.id, "排队时被移出", { queue: true });
  await repo(Memberships).delete({ workspaceId: "ws_q_c", userId: "u_q_c" });
  unblock();
  await pumpRunQueue();
  await waitFor(async () => (await runRow(r.runId))?.status === "failed");
  assert.equal((await repo(Sessions).findOneBy({ id: s.id }))?.activeRun, null);
  assert.equal((await events(r.runId, "run_started")).length, 0);
  assert.equal((await events(r.runId, "run_finished")).at(-1).status, "failed");
});
