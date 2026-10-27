/**
 * 「等你处理」· 自动规则准备好的动作（server/decisions/sources/rule-action.ts）：同一次检查的同一种动作合成一件；推荐与理由；
 * 允许 → 假平台上真的暂停；恢复原样 → 反向动作按执行前的值做回去；拒绝不执行；过期的不列；别人看不到。夹具同 tests/ontology-rule-respond.test.ts。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "2000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("decisions-rule-action");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Actions, Audit, Memberships, Notifications, OntoRuleRuns, OntoRules, Runs, Sessions } = await import("../server/db/entities.ts");
const { addResource, authorize } = await import("../server/store.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { addMember } = await import("./helpers/apps.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const RR = await import("../server/ontology/rule-respond.ts");
const { RULE_NOTE_TYPE } = await import("../shared/ontology/rules.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };
await addMember(ws, "u_boss", "editor");
await addMember(ws, "u_member", "member");

const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") =>
  STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);

const ACTIONS = ["pause_campaign", "resume_campaign", "adjust_campaign_budget"];
const coreId = await publishDtcCore(ctx, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" }, { name: "budget_id", title: "预算编号", type: "identifier" });
  const [meta, google] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  // 暂停、调预算经评审标了「可自动执行」；恢复没标。调预算：超过 20% 先请本人确认（模板自带），超过 5,000 先请王主管评审
  def.actions = m.map((a, i) => ({
    ...a,
    integration: [...a.integration!, ...g[i].integration!],
    ...(a.name === "pause_campaign" ? { automatable: true } : {}),
    ...(a.name === "adjust_campaign_budget" ? { automatable: true, review: { when: "params.daily_budget > 5000", note: "日预算超过 5,000 先请主管评审", reviewers: ["u_boss"] } } : {}),
  }));
});
const reseed = () => {
  fake.reset();
  seedDouble11(fake);
  for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
};
reseed();

const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");
const auditsOf = async (action: string) => (await repo(Audit).find({ where: { workspaceId: ws, action }, order: { createdAt: "ASC" } })).map((r) => ({ target: r.target, ...JSON.parse(r.detail) }));

const H = 3_600_000;
const DAY = 24 * H;
let clock = Date.now();
sched._setSchedulerClock(() => clock);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rr-model", contextWindow: 32000, maxRetries: 0 }, "k");
let script: (i: ScriptInput) => any = () => ({ text: "看过了" });
model.setScript("rr-model", (i) => script(i));

/** 建一条规则（确认卡上「现在符合的」为空：下一次检查就触发） */
const makeRule = (draft: Parameters<typeof R.createRule>[2], c: { workspaceId: string; userId: string; role: any } = ctx) => R.createRule(c, coreId, draft, { mode: "api", baseline: [], now: clock });
const WHERE = { where: "status == 'active'", type: "campaign" };
/** 一次检查触发了这些对象：写一行运行记录，交给响应 */
async function fire(ruleId: string, ids: string[], at = clock) {
  const rule = await R.getRule(sys, ruleId);
  const runId = `rrun_${randomUUID().replaceAll("-", "")}`;
  await repo(OntoRuleRuns).insert({ id: runId, workspaceId: ws, ruleId, at, status: "ok", hits: ids.length, fired: JSON.stringify({ objects: [], count: ids.length, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: null });
  const fired = ids.map((id) => ({ oid: metaOid(id), title: `双11 Meta ${id}` }));
  const resp = await RR.respondToRule(await authorize(rule.createdBy, ws), rule, fired, { id: runId, at });
  return { runId, ...resp, entries: (resp.actions ?? []) as any[] };
}
const runOf = async (runId: string) => {
  const r = (await repo(OntoRuleRuns).findOneBy({ id: runId }))!;
  return { ...r, actions: JSON.parse(r.actions) as any[] };
};
const detachedOf = async (sessionId: string) => {
  const runs = (await repo(Runs).find({ where: { workspaceId: ws, sessionId } })).map((r) => r.id);
  return (await repo(Actions).find({ where: { workspaceId: ws, detached: 1 }, order: { createdAt: "ASC" } })).filter((a) => runs.includes(a.runId));
};
const notesIn = async (sessionId: string) =>
  ((await app.request(`/sessions/${sessionId}`)).body.messages as any[]).filter((m) => m.role === "custom" && m.data?.customType === RULE_NOTE_TYPE).map((m) => m.content as string);
/** 说明的结构（N9a-2）：每条都带 details.text，按 zh / en 显示；英文里没有框架文字的汉字（名字是夹具里的中文，先去掉） */
const notesMsgIn = async (sessionId: string) =>
  ((await app.request(`/sessions/${sessionId}`)).body.messages as any[]).filter((m) => m.role === "custom" && m.data?.customType === RULE_NOTE_TYPE).map((m) => m.data.details?.text);
const decide = (actionId: string, body: unknown) => app.request(`/actions/${actionId}/decision`, "POST", body);


const S = await import("../server/decisions/service.ts");
const { decisionText } = await import("../shared/decisions.ts");
const zh = (x: unknown) => decisionText("zh", x as never);
const owner = { workspaceId: ws, userId: me, role: "owner" as const };

test("准备好的暂停：合成一件、写清理由；成员看不到；允许 → 平台上暂停；恢复原样 → 平台上恢复", async () => {
  reseed();
  const rule = await makeRule({ title: "跳出率升高", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const r = await fire(rule.id, ["m3", "m4"]);
  assert.ok(r.sessionId);
  const desk = await S.listDecisions(owner, { now: clock + 1 });
  const it = desk.items.find((x) => x.kind === "rule_action")!;
  assert.ok(it, JSON.stringify(desk.items.map((x) => x.id)));
  assert.equal(zh(it.title), "自动规则「跳出率升高」命中 2 个，准备好了暂停广告活动");
  assert.equal(zh(it.recommendation!.text), "暂停广告活动：「双11 Meta m3」「双11 Meta m4」");
  assert.equal(zh(it.blocker), "自动规则「跳出率升高」准备好的");
  assert.match(zh(it.recommendation!.reason), /自动规则「跳出率升高」这次命中了 2 个/);
  assert.equal(it.expiresAt, clock + DAY);
  assert.deepEqual(it.actions.map((a) => [a.id, a.undo, zh(a.label)]), [["approve", "delay", "暂停广告活动这 2 个"], ["reject", "none", "不暂停广告活动"], ["defer", "none", "明天再说"]]);
  assert.ok(!(await S.listDecisions({ workspaceId: ws, userId: "u_member", role: "member" }, { now: clock + 1 })).items.some((x) => x.kind === "rule_action"));
  const done = await S.decide(owner, it.id, "approve", undefined, { now: clock + 2 });
  assert.equal(zh(done.done), "已暂停广告活动：「双11 Meta m3」「双11 Meta m4」");
  assert.deepEqual(posts().map((p) => p.body), [{ status: "PAUSED" }, { status: "PAUSED" }]);
  assert.ok(!(await S.listDecisions(owner, { now: clock + 3 })).items.some((x) => x.id === it.id));
  assert.equal(zh(done.revertLabel), "恢复广告活动");
  assert.equal(done.revertDelay, true);
  const back = await S.revertDecision(owner, done.id, { now: clock + 4 });
  assert.equal(zh(back.result?.text), "已恢复广告活动：「双11 Meta m3」「双11 Meta m4」");
  assert.deepEqual(posts().slice(2).map((p) => p.body), [{ status: "ACTIVE" }, { status: "ACTIVE" }]);
});

test("拒绝：不执行；过期的不列", async () => {
  reseed();
  const rule = await makeRule({ title: "再试一次", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await fire(rule.id, ["m5"]);
  const it = (await S.listDecisions(owner, { now: clock + 1 })).items.find((x) => x.kind === "rule_action" && zh(x.blocker).includes("再试一次"))!;
  const no = await S.decide(owner, it.id, "reject", undefined, { now: clock + 2 });
  assert.match(zh(no.done), /没有暂停广告活动，这 1 个照旧/);
  assert.equal(posts().length, 0);
  const rule2 = await makeRule({ title: "会过期", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await fire(rule2.id, ["m6"]);
  assert.ok((await S.listDecisions(owner, { now: clock + 1 })).items.some((x) => zh(x.blocker).includes("会过期")));
  assert.ok(!(await S.listDecisions(owner, { now: clock + DAY + 1 })).items.some((x) => zh(x.blocker).includes("会过期")));
});

test("落地页检测里这些活动昨天还在花钱：写「还在花钱」，排在最前", async () => {
  reseed();
  const rule = await makeRule({ title: "花钱的", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await fire(rule.id, ["m7"]);
  const { HomeToday } = await import("../server/db/entities.ts");
  const obj = { oid: metaOid("m7"), title: "双11 Meta m7", utm: "m7", spend: 5300, clicks: 100, visits: 80, bounceRate: 0.78, baseBounceRate: 0.5, per100: 80, basePer100: 90 };
  const items = [{ key: "site:x", kind: "site", score: 80, tone: "bad", data: { kind: "site", ontologyId: coreId, signal: "bounce", day: "2026-10-25", count: 1, objects: [obj], currency: "CNY", platforms: ["Meta"], at: clock } }];
  await repo(HomeToday).delete({ workspaceId: ws, userId: me });
  await repo(HomeToday).insert({ workspaceId: ws, userId: me, items: JSON.stringify(items), prefs: "{}", partial: 0, computedAt: clock, fullAt: clock, seenAt: clock, createdAt: clock });
  const d = await S.listDecisions(owner, { now: clock + 1 });
  const it = d.items.find((x) => zh(x.blocker).includes("花钱的"))!;
  assert.equal(zh(it.hot), "还在花钱：昨天 ¥5,300");
  assert.equal(zh(it.title), "1 个广告活动落地页接不住");
  assert.equal(zh(it.recommendation!.reason), "跳出率（前 7 天 → 昨天）：双11 Meta m7 50% → 78%；昨天合计还花了 ¥5,300");
  assert.equal(decisionText("en", it.recommendation!.reason), "Bounce rate (previous 7 days → yesterday): 双11 Meta m7 50% → 78%. They still spent ¥5,300 in total yesterday", "英文里没有中文标点");
  assert.match(zh(it.recommendation!.source), /广告落地页 · 10\/25 与前 7 天比/);
  assert.equal(d.items[0].id, it.id);
});


test("恢复原样做到一半：已恢复的不再做一遍，再撤回只做没恢复的", async () => {
  reseed();
  const rule = await makeRule({ title: "半途", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await fire(rule.id, ["m1", "m2"]);
  const it = (await S.listDecisions(owner, { now: clock + 1 })).items.find((x) => x.kind === "rule_action" && zh(x.title).includes("半途"))!;
  const done = await S.decide(owner, it.id, "approve", undefined, { now: clock + 2 });
  const before = posts().length;
  // 先单独恢复第一个（模拟上次撤回做到一半）
  const ids = (await repo(Actions).find({ where: { workspaceId: ws, detached: 1, status: "completed" } })).filter((a) => JSON.parse(a.result!).rule?.ruleId === rule.id).map((a) => a.id);
  await RR.restorePrepared(owner, ids[0]);
  assert.equal(posts().length, before + 1);
  const back = await S.revertDecision(owner, done.id, { now: clock + 3 });
  assert.equal(posts().length, before + 2, "第一个不再恢复一遍");
  assert.match(zh(back.result?.text), /已恢复广告活动/);
});

test("恢复原样也守评审规矩：反向动作要评审时提交评审，不直接写平台", async () => {
  reseed();
  for (const c of fake.meta.campaigns) c.daily_budget = "600000";
  const rule = await makeRule({ title: "降预算", when: WHERE, then: [{ action: "adjust_campaign_budget", mode: "prepare", params: { daily_budget: 800 } }] });
  await fire(rule.id, ["m8"]);
  const it = (await S.listDecisions(owner, { now: clock + 1 })).items.find((x) => x.kind === "rule_action" && zh(x.title).includes("降预算"))!;
  const done = await S.decide(owner, it.id, "approve", undefined, { now: clock + 2 });
  const writes = posts().length;
  const back = await S.revertDecision(owner, done.id, { now: clock + 3 });
  assert.match(zh(back.result?.text), /恢复要先评审：已提交 1 个/);
  assert.equal(posts().length, writes, "没有直接改回 6000");
  // 复核 I1：恢复只是提交了评审、还没真的恢复：不给「重新做」（点了也只会报错）
  assert.equal(back.redoLabel, undefined);
  await assert.rejects(S.redoDecision(owner, done.id, { now: clock + 4 }), (e: any) => e.status === 409);
});

test("p2 又要暂停：恢复原样之后「重新暂停广告活动」→ 平台上再暂停一次；之后还能再恢复原样", async () => {
  reseed();
  const rule = await makeRule({ title: "又要暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await fire(rule.id, ["m5", "m6"]);
  const it = (await S.listDecisions(owner, { now: clock + 1 })).items.find((x) => x.kind === "rule_action" && zh(x.title).includes("又要暂停"))!;
  const done = await S.decide(owner, it.id, "approve", undefined, { now: clock + 2 });
  assert.equal(done.redoLabel, undefined);
  const back = await S.revertDecision(owner, done.id, { now: clock + 3 });
  assert.equal(zh(back.redoLabel), "重新暂停广告活动");
  assert.equal(back.redoDelay, true);
  const n = posts().length;
  const again = await S.redoDecision(owner, done.id, { now: clock + 4 });
  assert.equal(zh(again.done), "已重新暂停广告活动：「双11 Meta m5」「双11 Meta m6」");
  assert.deepEqual(posts().slice(n).map((p) => p.body), [{ status: "PAUSED" }, { status: "PAUSED" }]);
  assert.equal(zh(again.revertLabel), "恢复广告活动");
  assert.ok((await auditsOf("ontology.action.redo")).length >= 2, "记审计");
  const back2 = await S.revertDecision(owner, done.id, { now: clock + 5 });
  assert.match(zh(back2.result?.text), /已恢复广告活动/);
  assert.deepEqual(posts().slice(n + 2).map((p) => p.body), [{ status: "ACTIVE" }, { status: "ACTIVE" }], "第二次恢复照样做回去");
  // 成员不能替所有者重新做（回执只认拍板的人）
  await assert.rejects(S.redoDecision({ workspaceId: ws, userId: "u_member", role: "member" }, done.id, { now: clock + 6 }), /找不到这次处理记录/);
});
