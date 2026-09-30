/**
 * Phase 10 实例标识：启动收尾只处理本实例的运行，或心跳超过 INSTANCE_STALE_MS 的运行；
 * 另一个活着的实例正在驱动的运行不能被误判为 interrupted。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("recovery-instance");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { INSTANCE_ID, INSTANCE_STALE_MS, heartbeatOnce } = await import("../server/studio/instance");
const { settleInterruptedRunsAtStartup } = await import("../server/studio/recovery");

const workspaceId = "ws_recovery_instance";
await seedWorkspace({ workspaceId, userId: "u_rci", name: "Recovery Instance" });

async function seedRun(tag: string, extra: Record<string, unknown>) {
  const sessionId = "s_" + tag;
  const runId = "run_" + tag;
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_x", name: tag, createdAt: now(), updatedAt: now(), activeRun: runId });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now(), ...extra });
  await insertRow("actions", { id: "act_" + tag, workspaceId, runId, toolCallId: "tc", name: "t", args: "{}", status: "awaiting_approval", result: null, createdAt: now(), updatedAt: now() });
  return { sessionId, runId };
}

test("INSTANCE_ID 非空且进程内稳定；INSTANCE_STALE_MS 有默认值", () => {
  assert.ok(INSTANCE_ID.length > 0);
  assert.ok(INSTANCE_STALE_MS >= 1000);
});

test("启动收尾：本实例的、遗留无 instanceId 的、别的实例但心跳过期的运行落为 interrupted；别的实例心跳新鲜的运行不动", async () => {
  const mine = await seedRun("mine", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  const legacy = await seedRun("legacy", {});
  const stale = await seedRun("stale", { instanceId: "other-instance", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  const alive = await seedRun("alive", { instanceId: "other-instance", heartbeatAt: now() });

  await settleInterruptedRunsAtStartup({ budgetMs: 0 });

  for (const r of [mine, legacy, stale]) {
    const run = await findRow("runs", { id: r.runId });
    assert.equal(run.status, "interrupted", r.runId);
    assert.equal((await findRow("sessions", { id: r.sessionId })).activeRun, null, r.sessionId);
    assert.equal((await findRow("actions", { runId: r.runId })).status, "expired", r.runId);
  }
  const aliveRun = await findRow("runs", { id: alive.runId });
  assert.equal(aliveRun.status, "running", "别的实例正在驱动的运行不能被收尾");
  assert.equal((await findRow("sessions", { id: alive.sessionId })).activeRun, alive.runId);
  assert.equal((await findRow("actions", { runId: alive.runId })).status, "awaiting_approval");
  assert.ok(!(await findRow("sessions", { id: alive.sessionId })).needsResume, "别的实例的会话不标 needsResume");
});

test("heartbeatOnce 只刷新本实例在途运行的 heartbeatAt", async () => {
  const before = now() - 100_000;
  const mine = await seedRun("hb_mine", { instanceId: INSTANCE_ID, heartbeatAt: before });
  const other = await seedRun("hb_other", { instanceId: "other-instance", heartbeatAt: before });
  await heartbeatOnce();
  assert.ok(Number((await findRow("runs", { id: mine.runId })).heartbeatAt) > before);
  assert.equal(Number((await findRow("runs", { id: other.runId })).heartbeatAt), before);
  const all = (await findRows("runs", { instanceId: INSTANCE_ID })) as any[];
  assert.ok(all.length >= 1);
});
