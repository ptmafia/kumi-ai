// 自动规则的检查（本体 P1 计划 N5，设计 §4.3、§4.5、§4.6）：边沿触发、24 小时防抖、离开再进入、leave 规则、同查询合并只算一次、
// 创建者不同不合并、按负责人拆分、看不到本体的收件人改给创建者、muted / snoozes、连续 3 次失败暂停、429 跳过不计失败、
// 每天检查次数上限、同一次检查不连锁、hourly 只许「今天」整体指标、到期、发布后分群被删就暂停、成员离开暂停。假平台 + 测试时钟，三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { SegmentDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-rules-check");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Notifications, OntoOwners, OntoRuleRuns, OntoRules } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject, updateObject } = await import("../server/ontology/objects.ts");
const { getOntology, saveDraft } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { ApiError } = await import("../server/store.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");

const ws = "ws_rules_check";
const { ctx, userId: me } = await seedWorkspace({ workspaceId: ws, userId: "u_rc", name: "Rules" });
const addMember = async (userId: string, role: string) => {
  await seedUser(userId);
  await repo(Memberships).insert({ workspaceId: ws, userId, role });
  return { workspaceId: ws, userId, role: role as "editor" };
};
const editor = await addMember("u_rc_ed", "editor");
const viewer = await addMember("u_rc_view", "viewer");
await addFakeIntegrations(ctx, fake);
const SEGMENTS: SegmentDef[] = [
  { name: "big_budget", title: "大预算营销活动", on: "marketing_initiative", where: "budget >= 4000" },
  { name: "ungrouped", title: "未归组的活动", on: "campaign", where: "!exists(link.initiative_campaigns)" },
];
const coreId = await publishDtcCore(ctx, (d) => {
  d.segments = SEGMENTS;
  // 营销活动配负责人（N2）：看「负责人」这一项，手动指定优先
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push({ name: "owner", title: "负责人", type: "user" });
  ini.owner = { property: "owner" };
});
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", budget: 5000 });
const { object: x12 } = await insertObject(ctx, rt, "marketing_initiative", { code: "x12", name: "双 12", start_date: "2026-12-01", budget: 3000 });
const setBudget = async (oid: string, budget: number) => {
  const cur = await repo((await import("../server/db/entities.ts")).OntoObjects).findOne({ where: { id: oid } });
  await updateObject(ctx, rt, oid, { budget }, { expectedVersion: Number(cur!.version) });
};

// 2026-11-12 09:00 Asia/Shanghai = 01:00Z
const H = 3_600_000;
const DAY = 24 * H;
const T = Date.parse("2026-11-12T01:00:00Z");
let clock = T - H;
sched._setSchedulerClock(() => clock);
/** 把规则调成现在到点，再检查一次 */
const checkNow = async (at: number, ruleIds?: string[]) => {
  clock = at;
  const rows = await repo(OntoRules).find({ where: { workspaceId: ws } });
  for (const r of rows) if (!ruleIds || ruleIds.includes(r.id)) await repo(OntoRules).update({ id: r.id }, { nextCheckAt: at });
  return R.checkDueRules({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, at);
};
const notesOf = async (userId: string, kind = "ontology_rule") => (await repo(Notifications).find({ where: { workspaceId: ws, userId, kind }, order: { createdAt: "ASC" } })).map((n) => ({ id: n.id, data: JSON.parse(n.data) }));
const runsOf = async (ruleId: string) => (await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId }, order: { at: "ASC", id: "ASC" } })).map((r) => ({ ...r, fired: JSON.parse(r.fired), error: r.error ? JSON.parse(r.error) : null }));
const pauseOthers = async (keep: string[]) => {
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ws } })) if (!keep.includes(r.id)) await repo(OntoRules).update({ id: r.id }, { status: "paused" });
};
const clearNotices = () => repo(Notifications).delete({ workspaceId: ws });

test("nextCheckAt：daily 按本体时区；hourly 下一个整点", () => {
  assert.equal(R.nextCheckAt("daily@09:00", "Asia/Shanghai", T - H), T);
  assert.equal(R.nextCheckAt("daily@09:00", "Asia/Shanghai", T), T + DAY);
  assert.equal(R.nextCheckAt("daily@09:00", "UTC", Date.parse("2026-11-12T08:00:00Z")), Date.parse("2026-11-12T09:00:00Z"));
  // 夏令时：纽约 2026-11-01 结束夏令时，之后 9:00 = 14:00Z
  assert.equal(R.nextCheckAt("daily@09:00", "America/New_York", Date.parse("2026-11-02T00:00:00Z")), Date.parse("2026-11-02T14:00:00Z"));
  assert.equal(R.nextCheckAt("hourly", "UTC", T + 60_000), T + H);
});

test("建规则：hourly 只许「今天」的整体指标；查看者只能建只提醒自己的；不存在的分群 400", async () => {
  clock = T - H;
  await assert.rejects(R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "enter" }, check: "hourly", then: [{ notify: ["creator"] }] }), (e: unknown) => e instanceof ApiError && e.code === "bad_rule_check");
  await assert.rejects(R.createRule(ctx, coreId, { when: { metric: { name: "spend", period: "yesterday", op: ">", value: 1 } }, check: "hourly", then: [{ notify: ["creator"] }] }), (e: unknown) => e instanceof ApiError && e.code === "bad_rule_check");
  await assert.rejects(R.createRule(ctx, coreId, { when: { metric: { name: "spend", period: "today", op: ">", value: 1, of: "campaign" } }, check: "hourly", then: [{ notify: ["creator"] }] }), (e: unknown) => e instanceof ApiError && e.code === "bad_rule_check");
  const hourly = await R.createRule(ctx, coreId, { when: { metric: { name: "spend", period: "today", op: ">", value: 1 } }, check: "hourly", then: [{ notify: ["creator"] }] });
  assert.equal(hourly.nextCheckAt, T);
  await assert.rejects(R.createRule(ctx, coreId, { when: { segment: "nope", on: "enter" }, then: [{ notify: ["creator"] }] }), (e: unknown) => e instanceof ApiError && e.code === "unknown_segment");
  const mine = await R.createRule(viewer, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  assert.equal(mine.createdBy, viewer.userId);
  await assert.rejects(R.createRule(viewer, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["owner"] }] }), (e: unknown) => e instanceof ApiError && e.status === 403);
  // 建规则顺手建了检查任务；全删了任务也删掉
  assert.ok(await sched.getJob(ws, R.RULES_JOB, coreId));
  for (const r of [hourly, mine]) await R.deleteRule(ctx, r.id);
  assert.equal(await sched.getJob(ws, R.RULES_JOB, coreId), null);
});

test("边沿触发：第一次只记基线；进入时提醒一次、一直在里面不重复；离开再进入在 24 小时内防抖、之后算新的一次", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { title: "大预算", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  await clearNotices();
  // 09:00 第一次：双 11 已经在里面 → 只记基线
  let r = await checkNow(T, [rule.id]);
  assert.equal(r.fired, 0);
  let runs = await runsOf(rule.id);
  assert.equal(runs[0].fired.baseline, true);
  assert.equal((await notesOf(me)).length, 0);
  // 双 12 预算加到 4500 → 进入，提醒一次
  await setBudget(x12._oid, 4500);
  r = await checkNow(T + DAY, [rule.id]);
  assert.equal(r.fired, 1);
  const n = await notesOf(me);
  assert.equal(n.length, 1);
  assert.equal(n[0].data.ruleId, rule.id);
  assert.equal(n[0].data.count, 1);
  assert.deepEqual(n[0].data.items, [{ oid: x12._oid, title: "双 12" }]);
  assert.equal(n[0].data.typeTitle, "营销活动");
  // 一直在里面：不重复
  r = await checkNow(T + DAY + 2 * H, [rule.id]);
  assert.equal(r.fired, 0);
  // 离开、2 小时后又进入：24 小时内 → 防抖
  await setBudget(x12._oid, 3000);
  await checkNow(T + DAY + 4 * H, [rule.id]);
  await setBudget(x12._oid, 4600);
  r = await checkNow(T + DAY + 6 * H, [rule.id]);
  assert.equal(r.fired, 0);
  runs = await runsOf(rule.id);
  assert.equal(runs.at(-1)!.fired.debounced, 1);
  // 再离开、过了 24 小时再进入 → 新的一次
  await setBudget(x12._oid, 3000);
  await checkNow(T + DAY + 8 * H, [rule.id]);
  await setBudget(x12._oid, 4700);
  r = await checkNow(T + 2 * DAY + 2 * H, [rule.id]);
  assert.equal(r.fired, 1);
  await setBudget(x12._oid, 3000);
  await R.deleteRule(ctx, rule.id);
});

test("leave 规则：离开时提醒", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "leave" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  await clearNotices();
  await checkNow(T, [rule.id]);
  await setBudget(d11._oid, 1000);
  const r = await checkNow(T + DAY, [rule.id]);
  assert.equal(r.fired, 1);
  assert.deepEqual((await notesOf(me))[0].data.items.map((x: { oid: string }) => x.oid), [d11._oid]);
  assert.equal((await notesOf(me))[0].data.event, "leave");
  await setBudget(d11._oid, 5000);
  await R.deleteRule(ctx, rule.id);
});

test("收件人按负责人拆开；没负责人的给创建者；看不到本体的人改给创建者并写进运行记录；muted / snoozes 跳过；同一规则 1 小时内合并", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { title: "负责人", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["owner", "u_ghost"] }] }, { mode: "tool", baseline: [] });
  await pauseOthers([rule.id]);
  await clearNotices();
  await repo(OntoOwners).insert({ id: "oo_1", workspaceId: ws, ontologyId: coreId, objectId: d11._oid, userId: editor.userId, by: me, at: T });
  const { object: n1 } = await insertObject(ctx, rt, "marketing_initiative", { code: "n1", name: "新品 1", start_date: "2026-12-01", budget: 9000 });
  // 按属性取负责人：n0 的负责人是编辑者
  const { object: n0 } = await insertObject(ctx, rt, "marketing_initiative", { code: "n0", name: "新品 0", start_date: "2026-12-01", budget: 9000, owner: editor.userId });
  const r = await checkNow(T, [rule.id]);
  assert.equal(r.fired, 3);
  const mineN = await notesOf(me);
  const edN = await notesOf(editor.userId);
  assert.equal(edN.length, 1);
  assert.deepEqual(new Set(edN[0].data.items.map((x: { oid: string }) => x.oid)), new Set([d11._oid, n0._oid]));
  // 创建者：没负责人的 n1 + 看不到本体的 u_ghost 改发来的全部（去重）
  assert.equal(mineN.length, 1);
  assert.deepEqual(new Set(mineN[0].data.items.map((x: { oid: string }) => x.oid)), new Set([d11._oid, n0._oid, n1._oid]));
  const run = (await runsOf(rule.id)).at(-1)!;
  assert.ok(run.fired.notes.some((x: { message: string }) => x.message.includes("改发给了创建者")));
  assert.equal(run.fired.recipients[editor.userId], 2);
  // 1 小时内同一规则同一收件人：合并
  const { object: n2 } = await insertObject(ctx, rt, "marketing_initiative", { code: "n2", name: "新品 2", start_date: "2026-12-01", budget: 9000 });
  await checkNow(T + 30 * 60_000, [rule.id]);
  const merged = await notesOf(me);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].data.count, 4);
  assert.ok(merged[0].data.items.some((x: { oid: string }) => x.oid === n2._oid));
  // 编辑者「不再提醒我」、创建者静默自己 7 天：都不收
  await R.setRuleFollow(editor, rule.id, { mute: true });
  await R.snoozeRule(ctx, rule.id, 7, { self: true, now: T });
  await clearNotices();
  const { object: n3 } = await insertObject(ctx, rt, "marketing_initiative", { code: "n3", name: "新品 3", start_date: "2026-12-01", budget: 9000 });
  await repo(OntoOwners).insert({ id: "oo_2", workspaceId: ws, ontologyId: coreId, objectId: n3._oid, userId: editor.userId, by: me, at: T });
  const r2 = await checkNow(T + 3 * H, [rule.id]);
  assert.equal(r2.fired, 1);
  assert.equal((await notesOf(me)).length + (await notesOf(editor.userId)).length, 0);
  await R.deleteRule(ctx, rule.id);
});

test("同一查询、同一创建者只算一次（实时分群：假平台调用数不翻倍）；创建者不同就分开算", async () => {
  clock = T - H;
  const a = await R.createRule(ctx, coreId, { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([a.id]);
  fake.reset();
  await checkNow(T, [a.id]);
  const one = fake.calls.length;
  assert.ok(one > 0);
  const b = await R.createRule(ctx, coreId, { title: "同查询", when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([a.id, b.id]);
  fake.reset();
  await checkNow(T + DAY, [a.id, b.id]);
  assert.equal(fake.calls.length, one);
  const c = await R.createRule(editor, coreId, { when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([a.id, b.id, c.id]);
  fake.reset();
  await checkNow(T + 2 * DAY, [a.id, b.id, c.id]);
  assert.equal(fake.calls.length, one * 2);
  for (const r of [a, b, c]) await R.deleteRule(ctx, r.id);
});

test("整体指标：昨天花费超过阈值 → 「对象」是 metric:spend", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { when: { metric: { name: "spend", period: "yesterday", op: ">", value: 1 } }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  await pauseOthers([rule.id]);
  await clearNotices();
  const r = await checkNow(T, [rule.id]);
  assert.equal(r.fired, 1);
  const n = (await notesOf(me))[0].data;
  assert.equal(n.items[0].oid, "metric:spend");
  assert.equal(n.items[0].title, "花费");
  const run = (await runsOf(rule.id)).at(-1)!;
  assert.ok(Object.values(run.fired.objects[0].values)[0] as number > 1);
  await R.deleteRule(ctx, rule.id);
});

test("平台限流（429）：跳过、不重试、不计失败；没授权（401）连续 3 次 → 暂停并通知创建者下一步", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { title: "失败", when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  await clearNotices();
  fake.reset();
  fake.fail.meta = { status: 429 };
  fake.fail.google_ads = { status: 429 };
  await checkNow(T, [rule.id]);
  let row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
  assert.equal(row.failures, 0);
  assert.equal(row.status, "active");
  assert.equal((await runsOf(rule.id)).at(-1)!.status, "skipped");
  fake.fail.meta = { status: 401 };
  fake.fail.google_ads = { status: 401 };
  for (let i = 1; i <= 3; i++) {
    await checkNow(T + i * DAY, [rule.id]);
    row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
    assert.equal(row.status, i < 3 ? "active" : "paused");
  }
  const runs = await runsOf(rule.id);
  assert.deepEqual(runs.slice(-3).map((r) => r.status), ["failed", "failed", "paused"]);
  const reason = JSON.parse(row.pausedReason!);
  assert.equal(reason.code, "failed");
  const paused = await notesOf(me, "ontology_rule_paused");
  assert.equal(paused.length, 1);
  assert.equal(paused[0].data.reason, "failed");
  assert.equal(paused[0].data.ruleId, rule.id);
  fake.reset();
  // 恢复：清掉失败次数
  const resumed = await R.setRuleStatus(ctx, rule.id, "active", { now: T + 4 * DAY });
  assert.equal(resumed.failures, 0);
  assert.equal(resumed.pausedReason, null);
  await R.deleteRule(ctx, rule.id);
});

test("每个工作空间每天的检查次数用完：往后排 1 小时，运行记录写明", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  const prev = process.env.ONTOLOGY_RULE_CHECKS_PER_DAY;
  process.env.ONTOLOGY_RULE_CHECKS_PER_DAY = "0";
  try {
    const at = T + 10 * DAY;
    await checkNow(at, [rule.id]);
    const row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
    assert.equal(Number(row.nextCheckAt), at + H);
    const run = (await runsOf(rule.id)).at(-1)!;
    assert.equal(run.status, "skipped");
    assert.ok(run.fired.notes[0].message.includes("检查次数用完"));
  } finally {
    if (prev === undefined) delete process.env.ONTOLOGY_RULE_CHECKS_PER_DAY;
    else process.env.ONTOLOGY_RULE_CHECKS_PER_DAY = prev;
  }
  await R.deleteRule(ctx, rule.id);
});

test("暂停期间到点不检查，运行记录写一条「已暂停」；下一次排到下一个检查时间；恢复后照常检查（计划 M.2 第 7 段）", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { title: "暂停中", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  await R.setRuleStatus(ctx, rule.id, "paused", { now: T - H });
  const at = T + 20 * DAY;
  const before = (await runsOf(rule.id)).length;
  const r = await checkNow(at, [rule.id]);
  assert.equal(r.checked, 0, "不检查");
  const runs = await runsOf(rule.id);
  assert.equal(runs.length, before + 1);
  const run = runs.at(-1)!;
  assert.equal(run.status, "paused");
  assert.equal(run.hits, 0);
  assert.equal(run.fired.notes[0].message, "规则已暂停，这次没有检查");
  const row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
  assert.equal(Number(row.nextCheckAt), at + DAY, "下一次是明天同一时间");
  assert.ok(r.nextAt !== null && r.nextAt <= at + DAY, "到点会醒来写记录");
  // 同一时间再跑一次（例如重启）：不重复写
  await R.checkDueRules({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, at);
  assert.equal((await runsOf(rule.id)).length, before + 1);
  // 恢复后照常检查
  await R.setRuleStatus(ctx, rule.id, "active", { now: at + DAY });
  const resumed = await checkNow(at + DAY, [rule.id]);
  assert.equal(resumed.checked, 1);
  assert.notEqual((await runsOf(rule.id)).at(-1)!.status, "paused");
  await R.deleteRule(ctx, rule.id);
});

test("同一次检查不连锁：响应写回的对象不触发别的规则，下一次检查照常", async () => {
  clock = T - H;
  const b = await R.createRule(ctx, coreId, { title: "B", when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([b.id]);
  await checkNow(T + 20 * DAY, [b.id]); // B 记基线
  clock = T + 20 * DAY + H;
  const a = await R.createRule(ctx, coreId, { title: "A", when: { segment: "ungrouped", on: "enter" }, then: [{ notify: ["creator"] }, { agent: "agt_x", ask: "看看" }] }, { mode: "tool", baseline: [] });
  let calls = 0;
  R.setRuleResponder(async (_ctx, rule) => {
    calls++;
    if (rule.id === a.id) await setBudget(x12._oid, 8000);
    return { notes: [{ message: "测试响应" }] };
  });
  try {
    await clearNotices();
    const r = await checkNow(T + 21 * DAY, [a.id, b.id]);
    assert.equal(calls, 1);
    assert.equal((await notesOf(me)).filter((n) => n.data.ruleId === b.id).length, 0);
    assert.ok(r.fired >= 1);
    const r2 = await checkNow(T + 22 * DAY, [b.id]);
    assert.equal(r2.fired, 1, JSON.stringify((await runsOf(b.id)).map((x) => [x.status, x.hits, x.fired, x.error])));
  } finally {
    R.setRuleResponder(null);
    await setBudget(x12._oid, 3000);
  }
  for (const r of [a, b]) await R.deleteRule(ctx, r.id);
});

test("到期：expiresAt 到了 → expired 并通知创建者；续期后恢复", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await pauseOthers([rule.id]);
  await clearNotices();
  await repo(OntoRules).update({ id: rule.id }, { expiresAt: T });
  await checkNow(T, [rule.id]);
  assert.equal((await repo(OntoRules).findOne({ where: { id: rule.id } }))!.status, "expired");
  assert.equal((await notesOf(me, "ontology_rule_paused"))[0].data.reason, "expired");
  const renewed = await R.renewRule(ctx, rule.id, { now: T + H });
  assert.equal(renewed.status, "active");
  await R.deleteRule(ctx, rule.id);
});

test("额度：每条规则每天 3 次 Agent 分析、每个工作空间每天 ONTOLOGY_RULE_AGENT_RUNS_PER_DAY 次", async () => {
  const at = T + 30 * DAY;
  const rule = { id: "rule_q1", workspaceId: ws, limits: { agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 } };
  const got = [];
  for (let i = 0; i < 4; i++) got.push((await R.takeAgentRun(rule, at)).ok);
  assert.deepEqual(got, [true, true, true, false]);
  const prev = process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY;
  process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY = "4";
  try {
    assert.equal((await R.takeAgentRun({ ...rule, id: "rule_q2" }, at)).ok, true);
    const r = await R.takeAgentRun({ ...rule, id: "rule_q3" }, at);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.reason.message, "今天的自动分析次数用完了");
    // 工作空间用完时不占规则自己的额度
    process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY = "20";
    assert.equal((await R.takeAgentRun({ ...rule, id: "rule_q3" }, at)).ok, true);
  } finally {
    if (prev === undefined) delete process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY;
    else process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY = prev;
  }
});

test("成员离开：他建的规则暂停、通知本体负责人可以接管；接管后恢复", async () => {
  clock = T - H;
  const leaver = await addMember("u_rc_leave", "editor");
  const rule = await R.createRule(leaver, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await clearNotices();
  await repo(Memberships).delete({ workspaceId: ws, userId: leaver.userId });
  // 成员移除流程调 owners.onMemberRemoved，规则这一半由 rules.ts 登记的钩子做
  await (await import("../server/ontology/owners.ts")).onMemberRemoved(ctx, leaver.userId);
  const row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
  assert.equal(row.status, "paused");
  const n = await notesOf(me, "ontology_rule_paused");
  assert.equal(n[0].data.reason, "member_left");
  const t = await R.takeoverRule(editor, rule.id, { now: T });
  assert.equal(t.createdBy, editor.userId);
  assert.equal(t.status, "active");
  await R.deleteRule(ctx, rule.id);
});

test("发布后用到的分群被删：规则暂停并写原因；每日任务建好", async () => {
  clock = T - H;
  const rule = await R.createRule(ctx, coreId, { when: { segment: "big_budget", on: "enter" }, then: [{ notify: ["creator"] }] });
  await clearNotices();
  const cur = await getOntology(ctx, "core");
  const draft = structuredClone(cur.data.published);
  draft.segments = draft.segments.filter((s: SegmentDef) => s.name !== "big_budget");
  await saveDraft(ctx, "core", { definition: draft, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  const row = (await repo(OntoRules).findOne({ where: { id: rule.id } }))!;
  assert.equal(row.status, "paused");
  assert.equal(JSON.parse(row.pausedReason!).code, "unavailable");
  assert.equal((await notesOf(me, "ontology_rule_paused"))[0].data.reason, "unavailable");
  assert.ok(await sched.getJob(ws, R.DAILY_JOB, coreId));
});

test("每日任务：按登记顺序跑步骤，一步出错不影响下一步；下一次是本体时区的 08:30", async () => {
  const seen: string[] = [];
  R.registerDailyStep("t_a", async () => {
    seen.push("a");
    throw new Error("x");
  });
  R.registerDailyStep("t_b", async (_ctx, id) => {
    seen.push("b:" + id);
  });
  const r = await R.runDailySteps({ workspaceId: ws, userId: "system", role: "owner", system: true }, coreId, T);
  assert.deepEqual(seen, ["a", "b:" + coreId]);
  assert.ok(r.failed.includes("t_a"));
  assert.ok(r.ran.includes("t_b"));
  assert.equal(r.nextAt, Date.parse("2026-11-13T00:30:00Z"));
});
