// 自动化统一列表里的「按条件」（本体自动规则，server/automations/routes.ts）：呈现与操作调规则自己的服务函数，语义与 /api/ontology/rules 一致。
// - 列表：看得到本体、并且是自己建的 / 提醒自己的 / 自己能编辑本体时才列；句子、本体名、下一次检查、最近一次；
// - 立刻检查一次：只把这条规则的下一次检查挪到现在，由定时任务照常检查（同一套边沿、额度、通知）；暂停的不检查；
// - 暂停 / 恢复 / 删除：与规则接口同一个服务函数（同样的权限与审计）。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("automations-conditions");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
await import("../server/automations/service.ts");
const fake = await startFakePlatforms();
after(async () => {
  sched._setSchedulerClock(undefined);
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Audit, Memberships, Notifications, OntoRules } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const A = await import("../server/automations/routes.ts");

const ws = "ws_auto_cond";
const { ctx, userId: me } = await seedWorkspace({ workspaceId: ws, userId: "u_ac", name: "Auto" });
const member = async (userId: string, role: string) => {
  await seedUser(userId);
  await repo(Memberships).insert({ workspaceId: ws, userId, role });
  return { workspaceId: ws, userId, role: role as "editor" };
};
const editor = await member("u_ac_ed", "editor");
const viewer = await member("u_ac_view", "viewer");
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (d) => {
  d.segments = [{ name: "big_budget", title: "大预算营销活动", on: "marketing_initiative", where: "budget >= 4000" }];
});
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });

const T = Date.parse("2026-11-12T01:00:00Z");
let clock = T;
sched._setSchedulerClock(() => clock);

/** 直接调路由处理函数（不起 HTTP）：返回 send 的内容与状态码 */
async function call(who: typeof ctx, method: string, path: string): Promise<{ status: number; body: any }> {
  const parts = path.split("/").filter(Boolean);
  let out: { status: number; body: any } = { status: 0, body: null };
  try {
    const ok = await A.handleAutomationsApi({} as never, {} as never, who, parts, method, "zh", { send: (_res, data, status = 200) => (out = { status, body: data }), json: async () => ({}) });
    if (!ok) out = { status: 404, body: null };
  } catch (e: any) {
    out = { status: e.status ?? 500, body: { error: e.message, code: e.code } };
  }
  return out;
}

test("列表：自己建的按条件规则带句子、本体名、下一次检查；编辑者看得到别人的；无关的查看者看不到", async () => {
  clock = T;
  const rule = await R.createRule(ctx, coreId, { title: "大预算提醒", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  const mine = await A.listAutomations(ctx, "zh");
  const item = mine.items.find((x) => x.id === rule.id)!;
  assert.equal(item.trigger, "condition");
  assert.equal(item.ontologyId, coreId);
  assert.ok(item.ontologyName);
  assert.match(item.description, /大预算营销活动/);
  // 描述去掉「每天 09:00 检查：」整段，不在时间的冒号处截断成「00 检查：…」（走查 P2-6）；三种语言都是
  assert.doesNotMatch(item.description, /^00|检查/, item.description);
  for (const locale of ["en", "ja"] as const) {
    const d = (await A.listAutomations(ctx, locale)).items.find((x) => x.id === rule.id)!.description;
    assert.doesNotMatch(d, /^00|09:00|Checked|チェック/, `${locale}: ${d}`);
  }
  assert.equal(item.status, "active");
  assert.equal(item.nextAt, rule.nextCheckAt);
  assert.equal(item.canManage, true);
  assert.equal(item.mine, true);
  assert.equal(mine.counts.all, 1);
  assert.equal(mine.counts.active, 1);
  assert.equal(await A.automationsTotal(ctx), 1);
  const ed = await A.listAutomations(editor, "zh");
  assert.equal(ed.items.find((x) => x.id === rule.id)?.canManage, true);
  assert.equal(ed.items.find((x) => x.id === rule.id)?.mine, false);
  assert.equal((await A.listAutomations(viewer, "zh")).items.length, 0);
  assert.equal(await A.automationsTotal(viewer), 0);
  await R.deleteRule(ctx, rule.id);
});

test("立刻检查一次：挪到现在、由定时任务照常检查——新进入的对象提醒创建者；详情带运行记录", async () => {
  clock = T;
  const rule = await R.createRule(ctx, coreId, { title: "大预算提醒", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  await insertObject(ctx, rt, "marketing_initiative", { code: "c1", name: "春季拉新", start_date: "2026-11-01", budget: 5000 });
  clock = T + 60_000;
  const r = await call(ctx, "POST", `/automations/${rule.id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Number((await repo(OntoRules).findOne({ where: { id: rule.id } }))!.nextCheckAt), clock);
  assert.equal(Number((await sched.getJob(ws, R.RULES_JOB, coreId))!.nextRunAt), clock);
  await sched._tickSchedulerOnce(clock);
  const n = (await repo(Notifications).find({ where: { workspaceId: ws, userId: me, kind: "ontology_rule" } })).map((x) => JSON.parse(x.data));
  assert.equal(n.length, 1);
  assert.equal(n[0].ruleId, rule.id);
  assert.deepEqual(n[0].items.map((x: any) => x.title), ["春季拉新"]);
  // 下一次回到计划的时间
  assert.equal(Number((await repo(OntoRules).findOne({ where: { id: rule.id } }))!.nextCheckAt), R.nextCheckAt(rule.check, "Asia/Shanghai", clock));
  const d = await call(ctx, "GET", `/automations/${rule.id}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.trigger, "condition");
  assert.equal(d.body.ruleRuns[0].count, 1);
  assert.equal(d.body.last.count, 1);
  assert.ok((await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.rule.check", target: rule.id } })));
  await R.deleteRule(ctx, rule.id);
});

test("暂停 / 恢复 / 删除与规则接口同一套：同样的状态、审计与权限（查看者不能管别人的）；暂停时不能立刻检查", async () => {
  clock = T;
  const rule = await R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  assert.equal((await call(viewer, "POST", `/automations/${rule.id}/pause`)).status, 403, "查看者不能管别人的规则（与规则接口一致）");
  const ed2 = await member("u_ac_member", "member");
  void ed2;
  let r = await call(ctx, "POST", `/automations/${rule.id}/pause`);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "paused");
  assert.equal((await repo(OntoRules).findOne({ where: { id: rule.id } }))!.status, "paused");
  assert.ok(await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.rule.pause", target: rule.id } }));
  r = await call(ctx, "POST", `/automations/${rule.id}/run`);
  assert.equal(r.status, 409);
  r = await call(ctx, "POST", `/automations/${rule.id}/resume`);
  assert.equal(r.body.status, "active");
  assert.ok(await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.rule.resume", target: rule.id } }));
  // 编辑者也能管（与规则抽屉一致）
  r = await call(editor, "POST", `/automations/${rule.id}/pause`);
  assert.equal(r.status, 200);
  r = await call(ctx, "DELETE", `/automations/${rule.id}`);
  assert.equal(r.status, 200);
  assert.equal(await repo(OntoRules).countBy({ id: rule.id }), 0);
  assert.ok(await repo(Audit).findOne({ where: { workspaceId: ws, action: "ontology.rule.delete", target: rule.id } }));
  assert.equal(await sched.getJob(ws, R.RULES_JOB, coreId), null, "本体下没有规则了，检查任务一起删");
});

test("存量的坏标题（7504743a 之前自动起的「00 检查：当出现…」）：迁移 1758000064500 修好，列表的标题与描述都不再带「00 检查：」", async () => {
  clock = T;
  const rule = await R.createRule(ctx, coreId, { title: "临时", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  await repo(OntoRules).update({ id: rule.id }, { title: "00 检查：当出现活动费用大于 50,000 的门店活动时，通知我" });
  const before = (await A.listAutomations(ctx, "zh")).items.find((x) => x.id === rule.id)!;
  assert.match(before.title, /^00 检查：/, "复现：存量标题是坏的");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { RuleTitleRepair1758000064500 } = await import("../server/db/migrations/1758000064500-RuleTitleRepair.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new RuleTitleRepair1758000064500().up(q);
    await new RuleTitleRepair1758000064500().up(q);
  } finally {
    await q.release();
  }
  assert.equal((await repo(OntoRules).findOneByOrFail({ id: rule.id })).title, "当出现活动费用大于 50,000 的门店活动时，通知我");
  const after = (await A.listAutomations(ctx, "zh")).items.find((x) => x.id === rule.id)!;
  assert.doesNotMatch(after.title + " " + after.description, /(^|\s)00 检查|检查：/, after.title + " | " + after.description);
  // 正常标题（含时间、含「检查」字样但不是坏形状）不动
  await repo(OntoRules).update({ id: rule.id }, { title: "每天 09:00 检查一下大预算" });
  const q2 = getDataSource().createQueryRunner();
  try {
    await new RuleTitleRepair1758000064500().up(q2);
  } finally {
    await q2.release();
  }
  assert.equal((await repo(OntoRules).findOneByOrFail({ id: rule.id })).title, "每天 09:00 检查一下大预算");
});
