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
const { INSTANCE_ID, INSTANCE_STALE_MS, heartbeatOnce, resolveInstanceId, reclaimStaleRuns } = await import("../server/studio/instance");
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("终审 C2：缺省 INSTANCE_ID 持久化在 DATA_DIR/.instance-id，重启后不变", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-inst-"));
  const a = resolveInstanceId(dir);
  const b = resolveInstanceId(dir);
  assert.equal(a, b);
  assert.ok(a.length >= 8);
  assert.ok(existsSync(join(dir, ".instance-id")));
});

test("终审 C2：活着的实例周期性回收心跳过期的运行（interrupted、释放会话锁、审批过期、会话标 needsResume），新鲜的不动", async () => {
  const stale = await seedRun("reclaim_stale", { instanceId: "dead-instance", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  const fresh = await seedRun("reclaim_fresh", { instanceId: "other-instance", heartbeatAt: now() });
  const r = await reclaimStaleRuns();
  assert.ok(r.reclaimed >= 1);
  assert.equal((await findRow("runs", { id: stale.runId })).status, "interrupted");
  assert.equal((await findRow("sessions", { id: stale.sessionId })).activeRun, null);
  assert.ok((await findRow("sessions", { id: stale.sessionId })).needsResume);
  assert.equal((await findRow("actions", { runId: stale.runId })).status, "expired");
  assert.equal((await findRow("runs", { id: fresh.runId })).status, "running");
  assert.equal((await findRow("sessions", { id: fresh.sessionId })).activeRun, fresh.runId);
});

test("终审 I1：启动收尾只释放被收尾运行占着的会话锁，导航锁与别的实例的锁不动", async () => {
  await insertRow("sessions", { id: "s_navlock", workspaceId, agentId: "agent_x", name: "nav", createdAt: now(), updatedAt: now(), activeRun: "nav:abc" });
  const alive = await seedRun("lock_alive", { instanceId: "other-instance", heartbeatAt: now() });
  const mine = await seedRun("lock_mine", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  await settleInterruptedRunsAtStartup({ budgetMs: 0 });
  assert.equal((await findRow("sessions", { id: "s_navlock" })).activeRun, "nav:abc", "导航锁不该被启动收尾清掉");
  assert.equal((await findRow("sessions", { id: alive.sessionId })).activeRun, alive.runId);
  assert.equal((await findRow("sessions", { id: mine.sessionId })).activeRun, null);
});
