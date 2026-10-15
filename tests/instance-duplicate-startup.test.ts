/**
 * 稳定性审查 I4：同一个 INSTANCE_ID 误配给两个进程时，新进程启动不能把另一个活进程正在跑的运行抢过来。
 *   - 心跳在本进程启动后还在更新的：不接管，立即告警并计入 kumi_instance_id_conflicts_total；
 *   - 心跳新鲜但看不出死活的：异步观察一个心跳周期，前进了就不接管（告警），没动才接管；
 *   - 上一代优雅停机交接了（会话租约已释放）或心跳早停了：照旧立即接管；
 *   - 会话租约：同实例号、但在本进程启动之后才续上的租约（另一个活进程的）不能直接拿走。
 */
process.env.HEARTBEAT_MS = "1000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("instance-dup-startup");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const inst: any = await import("../server/engine/instance");
const own: any = await import("../server/engine/durable/ownership");
const { counterValue } = await import("../server/metrics");
const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery");
const { INSTANCE_ID } = inst;

const workspaceId = "ws_dup_startup";
await seedWorkspace({ workspaceId, userId: "u_dup", name: "Dup" });

async function seedRun(tag: string, heartbeatAt: number, lease?: { leaseUntil: number }) {
  const sessionId = "s_dup_" + tag;
  const runId = "run_dup_" + tag;
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_x", name: tag, createdAt: now(), updatedAt: now(), activeRun: runId });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now(), instanceId: INSTANCE_ID, heartbeatAt });
  if (lease) await insertRow("session_owners", { sessionId, ownerInstance: INSTANCE_ID, epoch: 1, leaseUntil: lease.leaseUntil, updatedAt: now() });
  return { sessionId, runId };
}

/** 模拟「本进程刚启动」：启动时刻挪到给定时间 */
const restart = (t: number) => inst._setProcessStartedAtForTests?.(t);

test("心跳在本进程启动之后还在更新的运行：不接管，立即告警并计数", async () => {
  restart(now() - 5000);
  inst._resetInstanceConflictForTests?.();
  const before = counterValue("instance_id_conflicts_total");
  const r = await seedRun("live_after_start", now(), { leaseUntil: now() + 60_000 });
  const s = await settleInterruptedRunsAtStartup();
  await s.observed;
  const row = await findRow("runs", { id: r.runId });
  assert.equal(row.status, "running", "另一个活进程的运行不能被接管 / 中断");
  assert.equal(row.instanceId, INSTANCE_ID);
  assert.equal((await findRow("sessions", { id: r.sessionId })).activeRun, r.runId);
  assert.ok(counterValue("instance_id_conflicts_total") > before, "计入 kumi_instance_id_conflicts_total");
  await updateRows("runs", { id: r.runId }, { status: "completed" });
});

test("心跳新鲜、看不出死活：观察一个心跳周期，期间心跳在前进 → 不接管并告警；不阻塞启动收尾", async () => {
  restart(now() + 60_000);
  inst._resetInstanceConflictForTests?.();
  const before = counterValue("instance_id_conflicts_total");
  const r = await seedRun("beating", now() - 200, { leaseUntil: now() + 30_000 });
  // 另一个进程每 300ms 续一次心跳
  const beat = setInterval(() => void updateRows("runs", { id: r.runId }, { heartbeatAt: now() }), 300);
  try {
    const t0 = Date.now();
    const s = await settleInterruptedRunsAtStartup();
    assert.ok(Date.now() - t0 < 1500, "启动收尾本身不等观察");
    assert.equal(s.observing, 1);
    assert.equal(s.resumed + s.interrupted, 0);
    assert.equal(inst.startupObservationPending(), true);
    const o = await s.observed;
    assert.equal(o.conflicts, 1);
    assert.equal(o.resumed + o.interrupted, 0);
  } finally {
    clearInterval(beat);
  }
  assert.equal((await findRow("runs", { id: r.runId })).status, "running");
  assert.ok(counterValue("instance_id_conflicts_total") > before);
  assert.equal(inst.instanceIdConflictSeen(), true);
  await updateRows("runs", { id: r.runId }, { status: "completed" });
});

test("观察期内运行被别人落定（另一个活进程把它跑完了）：同样算同实例号冲突，告警并计数（稳定性 C4 复测：运行比观察期短时漏报）", async () => {
  restart(now() + 60_000);
  inst._resetInstanceConflictForTests?.();
  const before = counterValue("instance_id_conflicts_total");
  const r = await seedRun("finished_meanwhile", now() - 200, { leaseUntil: now() + 30_000 });
  const s = await settleInterruptedRunsAtStartup();
  assert.equal(s.observing, 1);
  // 另一个进程在观察期内把运行跑完了（上一代真死了的话不可能有人落定它）
  setTimeout(() => void updateRows("runs", { id: r.runId }, { status: "completed", heartbeatAt: now() }), 300);
  const o = await s.observed;
  assert.equal(o.conflicts, 1);
  assert.equal(o.resumed + o.interrupted, 0);
  assert.equal((await findRow("runs", { id: r.runId })).status, "completed", "不动别人落定的结果");
  assert.ok(counterValue("instance_id_conflicts_total") > before);
  assert.equal(inst.instanceIdConflictSeen(), true);
});

test("心跳新鲜但观察期内没动（上一代刚被 kill -9）：观察期满后接管", async () => {
  restart(now() + 60_000);
  inst._resetInstanceConflictForTests?.();
  const r = await seedRun("killed", now() - 200, { leaseUntil: now() + 30_000 });
  const s = await settleInterruptedRunsAtStartup();
  assert.equal(s.observing, 1);
  const t0 = Date.now();
  const o = await s.observed;
  assert.ok(Date.now() - t0 < 4000, "最多等一个心跳间隔 + 余量");
  assert.equal(o.interrupted, 1, "没有 durable 存储的接不上，落 interrupted（有的会 resume）");
  assert.equal((await findRow("runs", { id: r.runId })).status, "interrupted");
  assert.equal(inst.instanceIdConflictSeen(), false);
});

test("上一代优雅停机交接（会话租约已释放）或心跳早已停：立即接管，不观察", async () => {
  restart(now() + 60_000);
  const handed = await seedRun("handed_off", now() - 200, { leaseUntil: 0 });
  const stopped = await seedRun("stopped_beating", now() - 5000, { leaseUntil: now() + 30_000 });
  const s = await settleInterruptedRunsAtStartup();
  assert.equal(s.observing, 0);
  assert.equal((await findRow("runs", { id: handed.runId })).status, "interrupted");
  assert.equal((await findRow("runs", { id: stopped.runId })).status, "interrupted");
});

test("会话租约：同实例号、本进程启动后才续上的租约（另一个活进程的）拿不到；启动前续的（上一代留下的）照旧接过来", async () => {
  own._setLeaseProcessStartedAtForTests?.(now() - 10_000);
  inst._resetInstanceConflictForTests?.();
  const before = counterValue("instance_id_conflicts_total");
  await insertRow("session_owners", { sessionId: "s_lease_live", ownerInstance: "dup-inst", epoch: 3, leaseUntil: now() + 60_000, updatedAt: now() });
  const r1 = await own.acquireSession("s_lease_live", { instance: "dup-inst", leaseMs: 60_000 });
  assert.equal(r1.ok, false, "不能抢另一个活进程的会话");
  assert.ok(counterValue("instance_id_conflicts_total") > before);
  await insertRow("session_owners", { sessionId: "s_lease_old", ownerInstance: "dup-inst", epoch: 3, leaseUntil: now() - 20_000 + 60_000, updatedAt: now() });
  const r2 = await own.acquireSession("s_lease_old", { instance: "dup-inst", leaseMs: 60_000 });
  assert.equal(r2.ok, true, "上一代进程留下的租约直接接过来，不用等过期");
  assert.equal(r2.lease.epoch, 4);
  // 本进程自己拿的，再拿一次照旧可以
  const r3 = await own.acquireSession("s_lease_old", { instance: "dup-inst", leaseMs: 60_000 });
  assert.equal(r3.ok, true);
});
