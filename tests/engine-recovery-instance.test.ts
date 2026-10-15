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
const { INSTANCE_ID, INSTANCE_STALE_MS, HEARTBEAT_MS, STARTUP_OBSERVE_GRACE_MS, heartbeatOnce, resolveInstanceId, reclaimStaleRuns } = await import("../server/engine/instance");
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { settleInterruptedRunsAtStartup, interruptRuns } = await import("../server/engine/recovery");
const { harnessRuns, harnessCancelReasons } = await import("../server/engine/concurrency");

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

// 本实例号名下的运行：上一代进程的心跳已停（超过一个心跳间隔 + 余量）才立即接管；还新鲜的要先观察（稳定性审查 I4，tests/instance-duplicate-startup.test.ts）
const STOPPED_BEAT = () => now() - HEARTBEAT_MS - STARTUP_OBSERVE_GRACE_MS - 1000;

test("启动收尾：本实例的（上一代心跳已停）、遗留无 instanceId 的、别的实例但心跳过期的运行落为 interrupted；别的实例心跳新鲜的运行不动", async () => {
  const mine = await seedRun("mine", { instanceId: INSTANCE_ID, heartbeatAt: STOPPED_BEAT() });
  const legacy = await seedRun("legacy", {});
  const stale = await seedRun("stale", { instanceId: "other-instance", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  const alive = await seedRun("alive", { instanceId: "other-instance", heartbeatAt: now() });

  await settleInterruptedRunsAtStartup();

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
  harnessRuns.set(mine.runId, new Promise<void>(() => {}));
  await heartbeatOnce();
  harnessRuns.delete(mine.runId);
  assert.ok(Number((await findRow("runs", { id: mine.runId })).heartbeatAt) > before);
  assert.equal(Number((await findRow("runs", { id: other.runId })).heartbeatAt), before);
  const all = (await findRows("runs", { instanceId: INSTANCE_ID })) as any[];
  assert.ok(all.length >= 1);
});

test("终审 C2：缺省 INSTANCE_ID 持久化在 DATA_DIR/.instance-id，重启后不变", () => {
  const dir = mkdtempSync(join(tmpdir(), "kumi-inst-"));
  const a = resolveInstanceId(dir);
  const b = resolveInstanceId(dir);
  assert.equal(a, b);
  assert.ok(a.length >= 8);
  assert.ok(existsSync(join(dir, ".instance-id")));
});

test("终审 C2：活着的实例周期性回收心跳过期的运行（interrupted、释放会话锁、审批过期），新鲜的不动", async () => {
  const stale = await seedRun("reclaim_stale", { instanceId: "dead-instance", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  const fresh = await seedRun("reclaim_fresh", { instanceId: "other-instance", heartbeatAt: now() });
  const r = await reclaimStaleRuns();
  assert.ok(r.reclaimed >= 1);
  assert.equal((await findRow("runs", { id: stale.runId })).status, "interrupted");
  assert.equal((await findRow("sessions", { id: stale.sessionId })).activeRun, null);
  assert.equal((await findRow("actions", { runId: stale.runId })).status, "expired");
  assert.equal((await findRow("runs", { id: fresh.runId })).status, "running");
  assert.equal((await findRow("sessions", { id: fresh.sessionId })).activeRun, fresh.runId);
});

test("终审 I1：启动收尾只释放被收尾运行占着的会话锁，导航锁与别的实例的锁不动", async () => {
  await insertRow("sessions", { id: "s_navlock", workspaceId, agentId: "agent_x", name: "nav", createdAt: now(), updatedAt: now(), activeRun: "nav:abc" });
  const alive = await seedRun("lock_alive", { instanceId: "other-instance", heartbeatAt: now() });
  const mine = await seedRun("lock_mine", { instanceId: INSTANCE_ID, heartbeatAt: STOPPED_BEAT() });
  await settleInterruptedRunsAtStartup();
  assert.equal((await findRow("sessions", { id: "s_navlock" })).activeRun, "nav:abc", "导航锁不该被启动收尾清掉");
  assert.equal((await findRow("sessions", { id: alive.sessionId })).activeRun, alive.runId);
  assert.equal((await findRow("sessions", { id: mine.sessionId })).activeRun, null);
});

test("所有权：心跳只续本进程内存里真在跑的运行；本实例名下但已不在内存的「僵尸」行不续，过期后被回收", async () => {
  const before = now() - INSTANCE_STALE_MS - 5000;
  const zombie = await seedRun("zombie", { instanceId: INSTANCE_ID, heartbeatAt: before });
  await heartbeatOnce();
  assert.equal(Number((await findRow("runs", { id: zombie.runId })).heartbeatAt), before, "不在内存里的运行不续心跳");
  await reclaimStaleRuns();
  assert.equal((await findRow("runs", { id: zombie.runId })).status, "interrupted", "本实例的僵尸运行也会被回收");
  assert.equal((await findRow("sessions", { id: zombie.sessionId })).activeRun, null, "会话锁释放");
});

test("所有权：本进程还在跑、但运行行已被别的实例回收（心跳中断期间被判失联）→ 本地立即中止，不再双写会话", async () => {
  const lost = await seedRun("lost", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  harnessRuns.set(lost.runId, new Promise<void>(() => {}));
  await interruptRuns([lost.runId], "别的实例回收");
  await heartbeatOnce();
  assert.match(String(harnessCancelReasons.get(lost.runId)), /服务切换时这次运行被中断/);
  harnessRuns.delete(lost.runId);
  harnessCancelReasons.delete(lost.runId);
});

test("所有权：本实例自己的心跳最近失败过（数据库中断 / 事件循环卡顿）时不回收别人——别的实例此刻多半也写不进心跳", async () => {
  const { _noteHeartbeatFailureForTests, _resetHeartbeatHealthForTests } = await import("../server/engine/instance");
  const stale = await seedRun("reclaim_after_outage", { instanceId: "peer", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  _noteHeartbeatFailureForTests();
  const r = await reclaimStaleRuns();
  assert.equal(r.reclaimed, 0);
  assert.equal((await findRow("runs", { id: stale.runId })).status, "running");
  _resetHeartbeatHealthForTests();
  await reclaimStaleRuns();
  assert.equal((await findRow("runs", { id: stale.runId })).status, "interrupted");
});

test("回收 / 启动收尾把运行落成 interrupted 时补发 run_finished（前端事件流据此结束，而不是一直显示运行中）", async () => {
  const r = await seedRun("finish_event", { instanceId: "gone", heartbeatAt: now() - INSTANCE_STALE_MS - 1000 });
  await reclaimStaleRuns();
  const ev = (await findRows("events", { runId: r.runId })) as any[];
  const fin = ev.find((e) => e.type === "run_finished");
  assert.ok(fin, "要有 run_finished");
  assert.equal(JSON.parse(fin.data).status, "interrupted");
  await reclaimStaleRuns();
  assert.equal(((await findRows("events", { runId: r.runId })) as any[]).filter((e) => e.type === "run_finished").length, 1, "不重复补发");
});

test("运行硬看门狗：超过时间上限 + 宽限仍没落定的运行（工具不理会中止）被强制落成 interrupted、释放会话锁与并发槽位", async () => {
  const { forceFinishStuckRun } = await import("../server/engine/wiring");
  const stuck = await seedRun("stuck", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  harnessRuns.set(stuck.runId, new Promise<void>(() => {}));
  await forceFinishStuckRun({ workspaceId, userId: "u_rci", role: "owner" }, stuck.runId, stuck.sessionId);
  assert.equal(harnessRuns.has(stuck.runId), false, "并发槽位释放");
  const row = await findRow("runs", { id: stuck.runId });
  assert.equal(row.status, "interrupted");
  assert.match(String(row.error), /时间上限/);
  assert.equal((await findRow("sessions", { id: stuck.sessionId })).activeRun, null);
});

test("运行硬看门狗连带处理卡住的子运行（call_agent）：子运行同样落定、摘出在途表，不再占槽位与续心跳", async () => {
  const { forceFinishStuckRun } = await import("../server/engine/wiring");
  const { cascadeParent } = await import("../server/engine/concurrency");
  const parent = await seedRun("stuck_parent", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  const child = await seedRun("stuck_child", { instanceId: INSTANCE_ID, heartbeatAt: now() });
  harnessRuns.set(parent.runId, new Promise<void>(() => {}));
  harnessRuns.set(child.runId, new Promise<void>(() => {}));
  cascadeParent.set(child.runId, parent.runId);
  await forceFinishStuckRun({ workspaceId, userId: "u_rci", role: "owner" }, parent.runId, parent.sessionId);
  assert.equal(harnessRuns.has(child.runId), false);
  assert.equal((await findRow("runs", { id: child.runId })).status, "interrupted");
  assert.equal(cascadeParent.has(child.runId), false);
});

test("回收时驱动实例刚好续上心跳：这一行不改，审批与会话锁都不动（终审 M9）", async () => {
  const live = await seedRun("just_beat", { instanceId: "peer-live", heartbeatAt: now() });
  const n = await interruptRuns([live.runId], "失联", { staleBefore: now() - INSTANCE_STALE_MS });
  assert.equal(n, 0);
  assert.equal((await findRow("runs", { id: live.runId })).status, "running");
  assert.equal((await findRow("sessions", { id: live.sessionId })).activeRun, live.runId);
  assert.equal((await findRow("actions", { runId: live.runId })).status, "awaiting_approval");
  assert.ok(!(await findRow("sessions", { id: live.sessionId })).needsResume);
});

// 运行时审查第 11 条：同一个 INSTANCE_ID 另有活着的进程（共享数据卷时缺省 id 相同）——它的心跳 / 租约在本进程启动后还在往前走
test("同 id 的另一活跃进程：本进程不认识的运行心跳 / 会话租约在两次检查之间前进 → 告警；停着不动的（上一代遗留）不算", async () => {
  const { detectDuplicateInstance, _resetInstanceConflictForTests } = await import("../server/engine/instance");
  const { insertRow: ins, updateRows } = await import("./helpers/db.ts");
  // 告警只发一次（进程级）：前面用例里留下的本 id 运行可能已经触发过
  _resetInstanceConflictForTests();
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...a: unknown[]) => void warns.push(a.map(String).join(" "));
  try {
    // 上一代进程遗留：心跳不再前进
    await seedRun("dup_old", { instanceId: INSTANCE_ID, heartbeatAt: now() + 5 });
    assert.equal(await detectDuplicateInstance(), false, "第一次只记下");
    assert.equal(await detectDuplicateInstance(), false, "心跳没前进：不算");
    // 另一个活进程在续它的运行心跳
    const { runId } = await seedRun("dup_live", { instanceId: INSTANCE_ID, heartbeatAt: now() + 10 });
    assert.equal(await detectDuplicateInstance(), false);
    await updateRows("runs", { id: runId }, { heartbeatAt: now() + 20_000 });
    assert.equal(await detectDuplicateInstance(), true, "心跳在前进、又不是本进程的运行");
    assert.ok(warns.some((w) => w.includes("INSTANCE_ID")), warns.join("\n"));
    for (const id of ["run_dup_old", runId]) await updateRows("runs", { id }, { status: "interrupted" });
    // 会话租约同理：本进程没持有、租约在前进
    await ins("session_owners", { sessionId: "s_dup_lease", ownerInstance: INSTANCE_ID, epoch: 1, leaseUntil: now() + 60_000, updatedAt: now() });
    assert.equal(await detectDuplicateInstance(), false);
    await updateRows("session_owners", { sessionId: "s_dup_lease" }, { leaseUntil: now() + 120_000 });
    assert.equal(await detectDuplicateInstance(), true, "租约在前进、又不是本进程持有的");
  } finally {
    console.warn = origWarn;
  }
});
