// 自动规则的运行身份（安全修复）：本体编辑者改了别人规则的条件 / 响应（update_rule 同一条路径 updateRule）后，检查与响应不能再借原创建者的身份——
// 运行身份换成改的人（审计、通知原创建者），之后命中按他算（me() 是他）；只改标题、检查时间不换；立刻检查只有运行身份本人或工作空间所有者（先接管）；
// 接管也通知原创建者；调高动作次数上限算改了要做的事。假平台 + 测试时钟，sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { In } from "typeorm";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-rules-run-as");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Audit, Memberships, Notifications, OntoRules, OntoRuleStates } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");

const ws = "ws_rules_run_as";
const { ctx, userId: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_ra_owner", name: "RunAs" });
const addMember = async (userId: string, role: string) => {
  await seedUser(userId);
  await repo(Memberships).insert({ workspaceId: ws, userId, role });
  return { workspaceId: ws, userId, role: role as "editor" };
};
const A = await addMember("u_ra_a", "editor");
const B = await addMember("u_ra_b", "editor");
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (d) => {
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push({ name: "owner", title: "负责人", type: "user" });
  ini.owner = { property: "owner" };
});
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: ofA } = await insertObject(ctx, rt, "marketing_initiative", { code: "a1", name: "A 的活动", start_date: "2026-11-01", budget: 5000, owner: A.userId });
const { object: ofB } = await insertObject(ctx, rt, "marketing_initiative", { code: "b1", name: "B 的活动", start_date: "2026-11-01", budget: 5000, owner: B.userId });

const H = 3_600_000;
const T = Date.parse("2026-11-12T01:00:00Z");
let clock = T - H;
sched._setSchedulerClock(() => clock);
const checkNow = async (at: number, ruleId: string) => {
  clock = at;
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ws } })) await repo(OntoRules).update({ id: r.id }, r.id === ruleId ? { nextCheckAt: at } : { status: "paused" });
  return R.checkDueRules({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, at);
};
const notices = async (userId: string) => (await repo(Notifications).find({ where: { workspaceId: ws, userId, kind: "run_as_changed" }, order: { createdAt: "ASC" } })).map((n) => ({ ...JSON.parse(n.data), actorId: n.actorId, assetId: n.assetId }));
const createdByOf = async (id: string) => (await repo(OntoRules).findOneByOrFail({ id })).createdBy;
/** 「我负责的活动」：命中按运行身份（me()）算 */
const MINE = { type: "marketing_initiative", where: "owner == me()" };
const mineRule = (title = "我负责的活动") => R.createRule(A, coreId, { title, when: MINE, then: [{ notify: ["creator"] }] }, { mode: "tool", now: clock });

test("复现：编辑者改了别人规则的响应（把自己加进收件人）——修复后以编辑者身份检查，命中按他算；审计、通知原创建者", async () => {
  clock = T - H;
  const rule = await mineRule();
  // 与 update_rule 的调用一样：条件、检查时间、响应都传
  const r = await R.updateRule(B, rule.id, { title: rule.title, when: rule.when, check: rule.check, then: [{ notify: ["creator", B.userId] }] }, { now: clock });
  assert.equal(r.createdBy, B.userId, "运行身份换成改的人");
  const au = await repo(Audit).findOneBy({ workspaceId: ws, action: "ontology.rule.run_as", target: rule.id });
  assert.ok(au);
  assert.deepEqual(JSON.parse(au!.detail).fields, ["then"]);
  const n = (await notices(A.userId)).filter((x) => x.ruleId === rule.id);
  assert.equal(n.length, 1, "通知原创建者");
  assert.equal(n[0].actorId, B.userId);
  assert.equal(n[0].assetId, coreId);
  // 第一次检查（重新记基线）：命中按 B 算——B 负责的，不是 A 负责的
  await checkNow(T, rule.id);
  const states = (await repo(OntoRuleStates).find({ where: { workspaceId: ws, ruleId: rule.id } })).map((s) => s.objectId);
  assert.deepEqual(states, [ofB._oid]);
  assert.equal(states.includes(ofA._oid), false, "读不到原创建者身份下的命中");
  await R.deleteRule(A, rule.id);
});

test("只改标题、检查时间，或传回原样的条件 / 响应：不换运行身份、不通知", async () => {
  clock = T - H;
  const rule = await mineRule("标题 1");
  const before = (await notices(A.userId)).length;
  await R.updateRule(B, rule.id, { title: "标题 2", when: { ...rule.when }, check: "daily@10:00", then: rule.then.map((t) => ({ ...t })) }, { now: clock });
  // 键的顺序不同不算改
  await R.updateRule(B, rule.id, { when: { where: MINE.where, type: MINE.type } as never }, { now: clock });
  assert.equal(await createdByOf(rule.id), A.userId);
  assert.equal((await notices(A.userId)).length, before);
  assert.equal(await repo(Audit).countBy({ workspaceId: ws, action: "ontology.rule.run_as", target: rule.id }), 0);
  // 调低上限不换；调高（让动作 / 分析多跑）换
  await R.updateRule(A, rule.id, { limits: { agentRunsPerDay: 1 } }, { now: clock });
  await R.updateRule(B, rule.id, { limits: { agentRunsPerDay: 0 } }, { now: clock });
  assert.equal(await createdByOf(rule.id), A.userId);
  await R.updateRule(B, rule.id, { limits: { agentRunsPerDay: 3 } }, { now: clock });
  assert.equal(await createdByOf(rule.id), B.userId);
  await R.deleteRule(A, rule.id);
});

test("改条件（阈值、读哪些数据）也换：本体抽屉里改数字走同一个 updateRule", async () => {
  clock = T - H;
  const rule = await mineRule("条件");
  await R.updateRule(B, rule.id, { when: { type: "marketing_initiative", where: "budget >= 1" } }, { now: clock });
  assert.equal(await createdByOf(rule.id), B.userId);
  await R.deleteRule(B, rule.id);
});

test("立刻检查：不是运行身份的编辑者 403；工作空间所有者先确认接管（409 run_as_required），接管后以所有者身份检查并通知原创建者", async () => {
  clock = T - H;
  const rule = await mineRule("立刻检查");
  await assert.rejects(R.checkRuleNow(B, rule.id, { now: clock }), (e: any) => e.status === 403 && e.code === "not_runner");
  await assert.rejects(R.checkRuleNow(B, rule.id, { now: clock, takeover: true }), (e: any) => e.status === 403);
  await assert.rejects(R.checkRuleNow(ctx, rule.id, { now: clock }), (e: any) => e.status === 409 && e.code === "run_as_required");
  assert.equal(await createdByOf(rule.id), A.userId);
  const r = await R.checkRuleNow(ctx, rule.id, { now: clock, takeover: true });
  assert.equal(r.createdBy, owner);
  assert.equal(r.nextCheckAt, clock);
  assert.ok((await notices(A.userId)).some((x) => x.ruleId === rule.id && x.actorId === owner && x.via === "run"));
  // 运行身份本人：直接检查
  await R.checkRuleNow(ctx, rule.id, { now: clock });
  await R.deleteRule(ctx, rule.id);
});

test("接管（本体编辑者）：换成自己的身份运行，通知原创建者", async () => {
  clock = T - H;
  const rule = await mineRule("接管");
  const r = await R.takeoverRule(B, rule.id, { now: clock });
  assert.equal(r.createdBy, B.userId);
  assert.ok((await notices(A.userId)).some((x) => x.ruleId === rule.id && x.via === "takeover"));
  await R.deleteRule(B, rule.id);
});

test("改的人权限不够：查看者改不了别人的规则", async () => {
  clock = T - H;
  const V = await addMember("u_ra_v", "viewer");
  const rule = await mineRule("查看者");
  await assert.rejects(R.updateRule(V, rule.id, { then: [{ notify: ["creator", V.userId] }] }, { now: clock }), (e: any) => e.status === 403);
  assert.equal(await createdByOf(rule.id), A.userId);
  await R.deleteRule(A, rule.id);
});

test("每天检查变化 / 处理改进建议的身份：最近一次（人）发布本体的人，不是本体所有者；系统自动发布的往前找；他只能查看了就不跑", async () => {
  const { publisherCtx } = await import("../server/ontology/defs.ts");
  const { OntoVersions } = await import("../server/db/entities.ts");
  assert.equal((await publisherCtx(ws, coreId))?.userId, owner, "测试里是所有者发布的");
  const top = (await repo(OntoVersions).find({ where: { workspaceId: ws, ontologyId: coreId }, order: { v: "DESC" }, take: 1 }))[0];
  const row = (v: number, publishedBy: string) => ({ ...top, id: `ov_runas_${v}`, v, publishedBy, publishedAt: clock });
  await repo(OntoVersions).insert([row(top.v + 1, B.userId), row(top.v + 2, "system")]);
  try {
    assert.equal((await publisherCtx(ws, coreId))?.userId, B.userId, "编辑者改了来源并发布：之后按他的身份跑");
    await repo(Memberships).update({ workspaceId: ws, userId: B.userId }, { role: "viewer" });
    assert.equal(await publisherCtx(ws, coreId), null, "只能查看了：不跑，也不换成所有者");
  } finally {
    await repo(Memberships).update({ workspaceId: ws, userId: B.userId }, { role: "editor" });
    await repo(OntoVersions).delete({ id: In([`ov_runas_${top.v + 1}`, `ov_runas_${top.v + 2}`]) });
  }
});
