/**
 * 门槛 G08（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：
 * 自动规则的定时任务重启后不漏跑、不重跑——「9:00 规则检查时重启」，当天只提醒 1 次。
 *
 * 「重启」用停机交接模拟（server/index.ts 停机顺序里的 schedulerSettled：中止在途任务、把本实例的认领放回），
 * 再由「新实例」跑定时任务（_tickSchedulerOnce，换一个 instanceId），之后把时钟拨过当天余下的整点逐个 tick。
 * 两个重启时刻：
 *   1. 检查还在取数（平台请求挂着）；
 *   2. 检查算完、写了运行记录，正在做通知之外的响应（交给 Kumi 分析 / 准备动作）、还没发通知。
 * 每种都断言：当天创建者收到的这条规则的提醒正好 1 条；状态 ok 的运行记录正好 1 条。
 * 对照：不重启时当天 1 条。假平台 + 测试时钟。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "20000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("gate-rule-restart");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Notifications, OntoRuleRuns, OntoRules, ScheduledJobs } = await import("../server/db/entities.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");

const ws = "ws_gate_rule_restart";
const { ctx, userId: me } = await seedWorkspace({ workspaceId: ws, userId: "u_grr", name: "Rules" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);

const H = 3_600_000;
// 2026-11-12 09:00 Asia/Shanghai = 01:00Z
const DAY0 = Date.parse("2026-11-12T01:00:00Z");
let clock = DAY0 - H / 2;
sched._setSchedulerClock(() => clock);

const notesOf = async (ruleId: string) =>
  (await repo(Notifications).find({ where: { workspaceId: ws, userId: me, kind: "ontology_rule" } })).filter((n) => JSON.parse(n.data).ruleId === ruleId || n.data.includes(ruleId));
const okRuns = async (ruleId: string, from: number, to: number) => (await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId } })).filter((r) => r.status === "ok" && r.at >= from && r.at < to);
const waitFor = async (ok: () => Promise<boolean>, what: string, ms = 15_000) => {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`等「${what}」超时`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** 当天余下的整点逐个 tick（新实例） */
async function restOfDay(day: number) {
  for (let t = day + 5 * 60_000; t < day + 14 * H; t += H / 2) {
    clock = t;
    await sched._tickSchedulerOnce(t, { instanceId: "inst_after_restart" });
  }
}
/** 一天一条新规则：其余规则停掉，免得互相干扰；活跃的活动当前就符合（确认卡上「现在符合的」为空：第一次检查就提醒） */
async function freshRule(day: number, title: string) {
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ws } })) await repo(OntoRules).update({ id: r.id }, { status: "paused" });
  clock = day - H / 2;
  const rule = await R.createRule(ctx, coreId, { title, when: { where: "status == 'active'", type: "campaign" }, then: [{ notify: ["creator"] }] }, { mode: "api", baseline: [], now: clock });
  assert.equal(Number((await repo(OntoRules).findOneBy({ id: rule.id }))!.nextCheckAt), day, "下一次检查在当天 9:00");
  return rule;
}

test("G08：对照——不重启时，9:00 检查后当天提醒 1 次", async () => {
  const day = DAY0;
  const rule = await freshRule(day, "对照");
  await restOfDay(day);
  assert.equal((await notesOf(rule.id)).length, 1);
  assert.equal((await okRuns(rule.id, day - H, day + 23 * H)).length, 1);
});

test("G08：9:00 检查取数时重启（平台请求挂着）：重启后补跑，当天只提醒 1 次", { todo: "门槛 G08：停机中止的检查被记成一次失败（「服务停机」），下一次检查排到明天 9:00，当天漏跑（0 次提醒）" }, async () => {
  const day = DAY0 + 24 * H;
  const rule = await freshRule(day, "取数时重启");
  fake.delayMs.meta = 1500;
  clock = day;
  const before = fake.callsOf("meta").length;
  const first = sched._tickSchedulerOnce(day);
  await waitFor(async () => fake.callsOf("meta").length > before, "检查开始取数");
  // 重启：停机交接（中止在途、放回认领），等老的那次收尾
  await sched.schedulerSettled(10);
  await first;
  delete fake.delayMs.meta;
  await restOfDay(day);
  assert.equal((await notesOf(rule.id)).length, 1, "当天提醒 1 次");
  assert.equal((await okRuns(rule.id, day - H, day + 23 * H)).length, 1, "当天检查（ok）1 次");
});

test("G08：9:00 检查算完、发提醒之前重启（正在做响应）：重启后当天仍提醒 1 次", { todo: "门槛 G08：检查先写运行记录与下一次检查时间、后发提醒；中间重启，重启后不再检查，当天的提醒丢了" }, async () => {
  const day = DAY0 + 48 * H;
  const rule = await freshRule(day, "响应时重启");
  // 规则还有通知之外的响应（交给 Kumi 分析）：响应挂住，模拟重启发生在这一步
  await repo(OntoRules).update({ id: rule.id }, { then: JSON.stringify([{ notify: ["creator"] }, { agent: "agent_gate", ask: "看看原因" }]) });
  let release!: () => void;
  let entered = false;
  R.setRuleResponder(async () => {
    entered = true;
    await new Promise<void>((r) => (release = r));
  });
  try {
    clock = day;
    const first = sched._tickSchedulerOnce(day);
    await waitFor(async () => entered, "检查进入响应");
    await sched.schedulerSettled(10);
    // 新实例接手：当天余下时间
    await restOfDay(day);
    const notes = (await notesOf(rule.id)).length;
    const runs = (await okRuns(rule.id, day - H, day + 23 * H)).length;
    // 老进程「已经死了」：放开挂住的响应只是为了让测试进程能收尾（断言在这之前做完）
    release();
    await first;
    assert.equal(notes, 1, "当天提醒 1 次");
    assert.equal(runs, 1, "当天检查（ok）1 次");
  } finally {
    R.setRuleResponder(null);
    release?.();
  }
});

test("G08：定时任务行在重启后回到空闲（不卡在 running）", async () => {
  const rows = await repo(ScheduledJobs).find({ where: { workspaceId: ws, kind: "ontology_rules" } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "idle");
});
