// 通用定时任务（本体 P1 计划 N5，server/engine/scheduler.ts）：scheduled_jobs 一行一个任务，条件更新认领 + 心跳 + 过期回收，
// 多实例安全；处理函数返回下一次时间；失败 3 次推迟 1 小时；排空中不认领；测试时钟；每日额度计数。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("scheduler");
after(teardownTestDb);
const { repo } = await import("../server/db/data-source.ts");
const { ScheduledJobs } = await import("../server/db/entities.ts");
const lifecycle = await import("../server/lifecycle.ts");
const s = await import("../server/engine/scheduler.ts");

const ws = "ws_scheduler";
await seedWorkspace({ workspaceId: ws, userId: "u_sched" });
const T0 = Date.parse("2026-10-11T00:00:00Z");
let clock = T0;
s._setSchedulerClock(() => clock);
const rowOf = (kind: string, key: string) => repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind, key } });

test("ensureJob 幂等（唯一键）；已有时 nextRunAt 取较早的；removeJob 删掉", async () => {
  await s.ensureJob(ws, "t_idem", "a", T0 + 60_000, { x: 1 });
  await s.ensureJob(ws, "t_idem", "a", T0 + 120_000);
  assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "t_idem" }), 1);
  assert.equal(Number((await rowOf("t_idem", "a"))!.nextRunAt), T0 + 60_000);
  await s.ensureJob(ws, "t_idem", "a", T0 + 30_000);
  const r = (await rowOf("t_idem", "a"))!;
  assert.equal(Number(r.nextRunAt), T0 + 30_000);
  assert.deepEqual(JSON.parse(r.payload), { x: 1 });
  assert.equal(r.status, "idle");
  await s.removeJob(ws, "t_idem", "a");
  assert.equal(await rowOf("t_idem", "a"), null);
});

test("到点才认领；处理函数返回下一次时间，成功后 attempts 归零、记 lastRunAt；返回 null 删掉任务", async () => {
  const seen: { key: string; now: number; ws: string; system: boolean }[] = [];
  s.registerJobKind("t_basic", {
    timeoutMs: 10_000,
    async handler(ctx, job, o) {
      seen.push({ key: job.key, now: o.now, ws: ctx.workspaceId, system: !!ctx.system });
      return { nextRunAt: job.key === "once" ? null : o.now + 3_600_000 };
    },
  });
  clock = T0;
  await s.ensureJob(ws, "t_basic", "later", T0 + 60_000);
  await s.ensureJob(ws, "t_basic", "once", T0);
  await s._tickSchedulerOnce();
  assert.deepEqual(seen.map((x) => x.key), ["once"]);
  assert.equal(seen[0].ws, ws);
  assert.equal(seen[0].system, true);
  assert.equal(await rowOf("t_basic", "once"), null);
  clock = T0 + 60_000;
  await s._tickSchedulerOnce();
  assert.deepEqual(seen.map((x) => x.key), ["once", "later"]);
  const r = (await rowOf("t_basic", "later"))!;
  assert.equal(r.status, "idle");
  assert.equal(r.instanceId, null);
  assert.equal(r.attempts, 0);
  assert.equal(Number(r.lastRunAt), T0 + 60_000);
  assert.equal(Number(r.nextRunAt), T0 + 60_000 + 3_600_000);
  await s.removeJob(ws, "t_basic", "later");
});

test("两个实例同时 tick：只有一个认领到", async () => {
  let calls = 0;
  s.registerJobKind("t_race", {
    timeoutMs: 10_000,
    async handler(_ctx, _job, o) {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return { nextRunAt: o.now + 3_600_000 };
    },
  });
  clock = T0;
  await s.ensureJob(ws, "t_race", "k", T0);
  await Promise.all([s._tickSchedulerOnce(undefined, { instanceId: "inst_a" }), s._tickSchedulerOnce(undefined, { instanceId: "inst_b" })]);
  assert.equal(calls, 1);
  await s.removeJob(ws, "t_race", "k");
});

test("处理出错：记 lastError、过一会儿再试；连续 3 次出错推迟 1 小时并归零", async () => {
  let calls = 0;
  s.registerJobKind("t_fail", {
    timeoutMs: 10_000,
    async handler() {
      calls++;
      throw new Error("boom");
    },
  });
  clock = T0;
  await s.ensureJob(ws, "t_fail", "k", T0);
  await s._tickSchedulerOnce();
  let r = (await rowOf("t_fail", "k"))!;
  assert.equal(r.status, "idle");
  assert.equal(r.attempts, 1);
  assert.match(String(r.lastError), /boom/);
  assert.ok(Number(r.nextRunAt) > T0 && Number(r.nextRunAt) <= T0 + 5 * 60_000);
  clock = Number(r.nextRunAt);
  await s._tickSchedulerOnce();
  clock = Number((await rowOf("t_fail", "k"))!.nextRunAt);
  await s._tickSchedulerOnce();
  r = (await rowOf("t_fail", "k"))!;
  assert.equal(calls, 3);
  assert.equal(r.attempts, 0);
  assert.equal(Number(r.nextRunAt), clock + 3_600_000);
  await s.removeJob(ws, "t_fail", "k");
});

test("超时：中止信号、算一次出错", async () => {
  let aborted = false;
  s.registerJobKind("t_slow", {
    timeoutMs: 50,
    handler: (_ctx, _job, o) =>
      new Promise((resolve) => {
        o.signal.addEventListener("abort", () => {
          aborted = true;
          resolve({ nextRunAt: o.now + 1 });
        });
      }),
  });
  clock = T0;
  await s.ensureJob(ws, "t_slow", "k", T0);
  await s._tickSchedulerOnce();
  const r = (await rowOf("t_slow", "k"))!;
  assert.equal(aborted, true);
  assert.equal(r.attempts, 1);
  assert.match(String(r.lastError), /超时|timed out/i);
  await s.removeJob(ws, "t_slow", "k");
});

test("心跳过期的 running 回收：attempts < 3 放回并重跑；到 3 次记 lastError 推迟 1 小时", async () => {
  let calls = 0;
  s.registerJobKind("t_stale", {
    timeoutMs: 10_000,
    async handler(_ctx, _job, o) {
      calls++;
      return { nextRunAt: o.now + 86_400_000 };
    },
  });
  clock = T0 + 3_600_000;
  await s.ensureJob(ws, "t_stale", "a", T0);
  await s.ensureJob(ws, "t_stale", "b", T0);
  await repo(ScheduledJobs).update({ workspaceId: ws, kind: "t_stale", key: "a" }, { status: "running", instanceId: "dead", heartbeatAt: T0, attempts: 1 });
  await repo(ScheduledJobs).update({ workspaceId: ws, kind: "t_stale", key: "b" }, { status: "running", instanceId: "dead", heartbeatAt: T0, attempts: 3 });
  await s._tickSchedulerOnce();
  assert.equal(calls, 1);
  const a = (await rowOf("t_stale", "a"))!;
  assert.equal(a.status, "idle");
  assert.equal(Number(a.nextRunAt), clock + 86_400_000);
  const b = (await rowOf("t_stale", "b"))!;
  assert.equal(b.status, "idle");
  assert.equal(b.attempts, 0);
  assert.ok(b.lastError);
  assert.equal(Number(b.nextRunAt), clock + 3_600_000);
  await s.removeJob(ws, "t_stale", "a");
  await s.removeJob(ws, "t_stale", "b");
});

test("排空中不认领新的", async () => {
  let calls = 0;
  s.registerJobKind("t_drain", {
    timeoutMs: 10_000,
    async handler(_ctx, _job, o) {
      calls++;
      return { nextRunAt: o.now + 1000 };
    },
  });
  clock = T0;
  await s.ensureJob(ws, "t_drain", "k", T0);
  lifecycle.beginDrain();
  try {
    await s._tickSchedulerOnce();
    assert.equal(calls, 0);
  } finally {
    lifecycle._resetForTests();
  }
  await s._tickSchedulerOnce();
  assert.equal(calls, 1);
  await s.removeJob(ws, "t_drain", "k");
});

test("没登记的任务类型不认领（别的实例可能登记了）", async () => {
  clock = T0;
  await s.ensureJob(ws, "t_unknown_kind", "k", T0);
  await s._tickSchedulerOnce();
  const r = (await rowOf("t_unknown_kind", "k"))!;
  assert.equal(r.status, "idle");
  assert.equal(r.attempts, 0);
  await s.removeJob(ws, "t_unknown_kind", "k");
});

test("每日额度：用到上限后拒绝；按天（UTC）重新计数；可以退回；过期的计数会被清掉", async () => {
  clock = T0 + 3_600_000;
  const ok = [];
  for (let i = 0; i < 4; i++) ok.push(await s.consumeDailyQuota(ws, "agent", 3));
  assert.deepEqual(ok, [true, true, true, false]);
  assert.equal(await s.dailyQuotaUsed(ws, "agent"), 3);
  await s.releaseDailyQuota(ws, "agent");
  assert.equal(await s.dailyQuotaUsed(ws, "agent"), 2);
  assert.equal(await s.consumeDailyQuota(ws, "agent", 3), true);
  clock = T0 + 86_400_000 + 60_000;
  assert.equal(await s.dailyQuotaUsed(ws, "agent"), 0);
  assert.equal(await s.consumeDailyQuota(ws, "agent", 3), true);
  // 计数行不会被当成任务认领；两天后的 tick 清掉旧计数
  clock = T0 + 4 * 86_400_000;
  await s._tickSchedulerOnce();
  assert.equal(await repo(ScheduledJobs).countBy({ workspaceId: ws, kind: "quota" }), 0);
});
