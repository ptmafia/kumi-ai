// 计费 B12：本体 P1 的自动规则与写回广告平台按套餐（计划 B12）。三库都跑。
// - 自动规则条数（rules）只拦新建：建规则、复制规则、确认卡「允许执行」都 402 plan_required；
// - 请 Agent 分析（ruleAgent）：建规则时套餐不含 → 402；降级后已有的规则照常检查与通知、跳过分析并写原因；
// - 每天请 Agent 分析 / 检查几次按套餐（ruleAgentRunsPerDay / ruleChecksPerDay），「内部」套餐 = 环境变量现值；
// - 写回广告平台（writeActions）：自动执行降级为准备动作并写原因；点「允许执行」402、确认还在，升级后再点执行；
// - 用量来源：自动规则会话记 rule，变更前后对比发起的评估会话记 compare（sourceRef = 评估任务）。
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

await setupTestDb("billing-ontology-rules");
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
const { Actions, BillingSubscriptions, EvalResults, EvalRuns, Memberships, OntoRuleRuns, OntoRules, Sessions } = await import("../server/db/entities.ts");
const { addResource, authorize, resource } = await import("../server/store.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const RR = await import("../server/ontology/rule-respond.ts");
const S = await import("../server/billing/subscriptions.ts");
const M = await import("../server/billing/meter.ts");
const { createSession } = await import("../server/engine/sessions.ts");
const { msgSay } = await import("../shared/ontology/readable.ts");
import type { PlanId } from "../shared/billing/types.ts";

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };

const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") =>
  STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);

const ACTIONS = ["pause_campaign", "resume_campaign", "adjust_campaign_budget"];
const coreId = await publishDtcCore(ctx, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" });
  const [meta] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  def.actions = m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!], ...(a.name === "pause_campaign" ? { automatable: true } : {}) }));
});
const reseed = () => {
  fake.reset();
  seedDouble11(fake);
  for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
};
reseed();
const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

let clock = Date.parse("2026-11-12T01:00:00Z");
sched._setSchedulerClock(() => clock);

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "br-model", contextWindow: 32000, maxRetries: 0 }, "k");
let script: (i: ScriptInput) => any = () => ({ text: "看过了" });
model.setScript("br-model", (i) => script(i));
const analyst = await created("agent", "投放分析", { prompt: "你是投放分析", providerId: provider.id, model: "br-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: ACTIONS } });

/** 换套餐（直接改订阅行，清权益缓存） */
async function setPlan(plan: PlanId, overrides?: object) {
  const r = await repo(BillingSubscriptions).update({ workspaceId: ws }, { plan, overrides: overrides ? JSON.stringify(overrides) : null });
  assert.equal(r.affected, 1, "测试工作空间有一行订阅");
  S.invalidateEntitlements(ws);
}
const is402 = (feature: string) => (e: any) => {
  assert.equal(e.status, 402, `${e.status} ${e.code}: ${e.message}`);
  assert.equal(e.code, "plan_required");
  assert.equal(e.details?.feature, feature);
  return true;
};
const makeRule = (draft: Parameters<typeof R.createRule>[2]) => R.createRule(ctx, coreId, draft, { mode: "api", baseline: [], now: clock });
const WHERE = { where: "status == 'active'", type: "campaign" };
const clearRules = async () => {
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ws } })) await R.deleteRule(ctx, r.id);
};
async function fire(ruleId: string, ids: string[]) {
  const rule = await R.getRule(sys, ruleId);
  const runId = `rrun_${randomUUID().replaceAll("-", "")}`;
  await repo(OntoRuleRuns).insert({ id: runId, workspaceId: ws, ruleId, at: clock, status: "ok", hits: ids.length, fired: JSON.stringify({ objects: [], count: ids.length, debounced: 0, recipients: {}, notes: [] }), actions: "[]", sessionId: null, reviewIds: null, error: null, cost: null });
  const fired = ids.map((id) => ({ oid: metaOid(id), title: `双11 Meta ${id}` }));
  const resp = await RR.respondToRule(await authorize(rule.createdBy, ws), rule, fired, { id: runId, at: clock });
  return { runId, ...resp, entries: (resp.actions ?? []) as any[] };
}
const noteTexts = (notes: { message: string; params?: any }[] | undefined) => (notes ?? []).map((n) => msgSay(n as any, "zh"));

test("自动规则条数按套餐只拦新建：免费版第 4 条 402（建、复制都一样）；删掉一条就能再建；升级后不限", async () => {
  await clearRules();
  await setPlan("free");
  const rules = [];
  for (let i = 0; i < 3; i++) rules.push(await makeRule({ title: `提醒 ${i}`, when: WHERE, then: [{ notify: ["creator"] }] }));
  await assert.rejects(makeRule({ title: "第 4 条", when: WHERE, then: [{ notify: ["creator"] }] }), is402("rules"));
  const copy = await app.request(`/ontology/rules/${rules[0].id}/copy`, "POST", {});
  assert.equal(copy.status, 402, copy.text);
  assert.equal(copy.body.code, "plan_required");
  assert.match(copy.body.error, /最多 3 条自动规则/);
  assert.equal(await R.ruleCount(ws), 3, "已有的照常保留");
  await R.deleteRule(ctx, rules[2].id);
  await makeRule({ title: "删掉一条后再建", when: WHERE, then: [{ notify: ["creator"] }] });
  await setPlan("internal");
  await makeRule({ title: "内部套餐不限", when: WHERE, then: [{ notify: ["creator"] }] });
  await clearRules();
});

test("请 Agent 分析按套餐：免费版建规则 402；确认卡「允许执行」前的检查同样 402（建规则、改规则新加分析）；内部套餐放行", async () => {
  await clearRules();
  await setPlan("free");
  await assert.rejects(makeRule({ when: WHERE, then: [{ notify: ["creator"] }, { agent: analyst.id, ask: "看看原因" }] }), is402("ruleAgent"));
  const row = (name: string): any => ({ id: "act_x", workspaceId: ws, runId: "run_x", toolCallId: "c", name, args: "{}", status: "awaiting_approval", preview: null });
  await assert.rejects(RR.planGuard(ctx, row("create_rule"), { when: WHERE, then: [{ ask: "看看原因" }] }), is402("ruleAgent"));
  await RR.planGuard(ctx, row("create_rule"), { when: WHERE, then: [{ notify: ["creator"] }] });
  // 改规则：原来没有分析、新加了 → 402；原来就有的（降级前建的）照常能改
  const plain = await makeRule({ when: WHERE, then: [{ notify: ["creator"] }] });
  await assert.rejects(RR.planGuard(ctx, row("update_rule"), { id: plain.id, then: [{ agent: analyst.id, ask: "x" }] }), is402("ruleAgent"));
  await assert.rejects(R.updateRule(ctx, plain.id, { then: [{ notify: ["creator"] }, { agent: analyst.id, ask: "x" }] }), is402("ruleAgent"));
  await setPlan("internal");
  const withAgent = await makeRule({ when: WHERE, then: [{ notify: ["creator"] }, { agent: analyst.id, ask: "看看原因" }] });
  await setPlan("free");
  await RR.planGuard(ctx, row("update_rule"), { id: withAgent.id, then: [{ agent: analyst.id, ask: "换个问法" }] });
  await R.updateRule(ctx, withAgent.id, { title: "降级后改标题" });
  // 写回平台的确认卡（预览里有 integration）：writeActions
  const integrationRow = { ...row("onto_pause_campaign"), preview: JSON.stringify({ component: "diff", data: { ontologyAction: { name: "pause_campaign", integration: { platform: "meta" } } } }) };
  await assert.rejects(RR.planGuard(ctx, integrationRow, {}), is402("writeActions"));
  // 建「自动执行」写回平台的规则（B11）：确认卡点「允许执行」就 402；准备动作照常
  const ruleRow = { ...row("create_rule"), preview: JSON.stringify({ data: { ontologyId: coreId } }) };
  await assert.rejects(RR.planGuard(ctx, ruleRow, { when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] }), is402("writeActions"));
  await RR.planGuard(ctx, ruleRow, { when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await setPlan("internal");
  await RR.planGuard(ctx, integrationRow, {});
  await RR.planGuard(ctx, ruleRow, { when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] });
  await clearRules();
});

test("降级后已有的「请 Agent 分析」规则：照常响应，跳过分析、不建会话，原因写进这次响应的说明（检查把它带进通知）", async () => {
  await clearRules();
  await setPlan("internal");
  const rule = await makeRule({ title: "ROAS 走低", when: WHERE, then: [{ notify: ["creator"] }, { agent: analyst.id, ask: "看看原因" }] });
  await setPlan("free");
  const r = await fire(rule.id, ["m1"]);
  assert.ok(!r.sessionId, "没有建自动规则会话");
  assert.ok(!r.entries.some((e) => e.analysis));
  assert.ok(noteTexts(r.notes).some((t) => /当前套餐不含自动规则请 Agent 分析/.test(t)), JSON.stringify(r.notes));
  await setPlan("internal");
  await clearRules();
});

test("每天请 Agent 分析、检查几次按套餐；「内部」套餐与不限 = 环境变量现值", async () => {
  const env = R.ruleEnv();
  await setPlan("internal");
  assert.equal(await R.ruleQuota(ws, "agentRunsPerDay"), env.agentRunsPerDay);
  assert.equal(await R.ruleQuota(ws, "checksPerDay"), env.checksPerDay);
  await setPlan("free");
  assert.equal(await R.ruleQuota(ws, "agentRunsPerDay"), 0);
  assert.equal(await R.ruleQuota(ws, "checksPerDay"), 100);
  await setPlan("pro");
  assert.equal(await R.ruleQuota(ws, "agentRunsPerDay"), 50);
  assert.equal(await R.ruleQuota(ws, "checksPerDay"), 1500);
  await setPlan("enterprise", { ruleAgentRunsPerDay: null });
  assert.equal(await R.ruleQuota(ws, "agentRunsPerDay"), env.agentRunsPerDay, "覆盖成不限 = 环境变量现值");
  // 工作空间每天 1 次：第一条规则占了，第二条拿不到（每条规则自己的 3 次还有）
  clock += 2 * 86_400_000;
  await setPlan("starter", { ruleAgentRunsPerDay: 1 });
  const lim = { actionsPerRun: 5, actionsPerDay: 20, agentRunsPerDay: 3 };
  assert.deepEqual(await R.takeAgentRun({ id: "rule_q1", workspaceId: ws, limits: lim }, clock), { ok: true });
  const second = await R.takeAgentRun({ id: "rule_q2", workspaceId: ws, limits: lim }, clock);
  assert.equal(second.ok, false);
  assert.match((second as any).reason.message, /今天的自动分析次数用完了/);
  await setPlan("internal");
});

test("确认卡上的费用上限按套餐读，和执行时 takeAgentRun 用的是同一个数：免费 / 入门 / 专业 / 内部各不相同", async () => {
  const { rulePreview } = await import("../server/ontology/rule-preview.ts");
  const { quotaLine, costLine } = await import("../src/features/cards/bodies/ontologyRuleModel.ts");
  const draft = { title: "活动在投提醒", when: WHERE, then: [{ notify: ["creator"] }] } as Parameters<typeof R.createRule>[2] & { title: string };
  const checked = await R.checkRuleDraft(ctx, coreId, draft);
  const card = async () => {
    const view = await rulePreview(ctx, { op: "create", ontologyId: coreId, ontologyName: "公共本体", draft, createdBy: me, level: checked.level, tz: checked.tz, rt: checked.rt, locale: "zh", agentName: () => "投放分析", agentOption: { id: analyst.id, name: "投放分析" }, sessionId: `ses_${randomUUID()}`, sentenceOnly: true });
    return view.data as any;
  };
  const seen: Record<string, unknown> = {};
  for (const [plan, overrides] of [["free"], ["starter"], ["pro"], ["starter", { ruleAgentRunsPerDay: 2 }], ["internal"]] as [PlanId, object?][]) {
    await setPlan(plan, overrides);
    const d = await card();
    const ws = await R.ruleQuota(app.workspace, "agentRunsPerDay");
    assert.equal(d.quota.workspace, ws, `${plan}：卡上工作空间每天的次数 = 执行时的额度`);
    assert.equal(d.quota.perRule, Math.min(3, ws), `${plan}：每条规则不超过工作空间的`);
    assert.equal(d.agent.perDay, d.quota.perRule);
    seen[`${plan}${overrides ? "*" : ""}`] = d.quota;
  }
  assert.deepEqual(seen.free, { perRule: 0, workspace: 0 });
  assert.deepEqual(seen.starter, { perRule: 3, workspace: 20 });
  assert.deepEqual(seen.pro, { perRule: 3, workspace: 50 });
  assert.deepEqual(seen["starter*"], { perRule: 2, workspace: 2 });
  assert.deepEqual(seen.internal, { perRule: 3, workspace: R.ruleEnv().agentRunsPerDay });
  // 卡上的句子：免费版写「当前套餐不含」，不写「最多 0 次」；其余写各自的数字
  assert.equal(quotaLine(seen.free as any), "没有请 Agent 分析，不花模型费用；当前套餐不含自动规则请 Agent 分析");
  assert.equal(costLine({ id: analyst.id, name: "投放分析", on: true, perDay: 0, ask: "" }, seen.free as any), "请「投放分析」分析：当前套餐不含自动规则请 Agent 分析，升级套餐后可用");
  assert.equal(quotaLine(seen.pro as any), "没有请 Agent 分析，不花模型费用；要是打开，这条规则每天最多分析 3 次（整个工作空间每天合计最多 50 次）");
  assert.notEqual(quotaLine(seen.starter as any), quotaLine(seen.pro as any));
  await setPlan("internal");
});

test("写回广告平台按套餐：免费版建自动执行规则即拦；降级前建好的自动执行降级为准备动作并写原因；点「允许执行」402、确认还在、没调平台；升级后再点就执行", async () => {
  await clearRules();
  reseed();
  // 免费版建「自动执行写回平台」的规则：建的时候就拦（B11），准备动作照常能建
  await setPlan("free");
  await assert.rejects(makeRule({ title: "自动暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] }), is402("writeActions"));
  const prep = await makeRule({ title: "准备暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  await assert.rejects(R.updateRule(ctx, prep.id, { then: [{ action: "pause_campaign", mode: "auto" }] }), is402("writeActions"), "改成自动执行也拦");
  await clearRules();
  // 降级前建好的自动执行规则：照常检查，降级为准备动作并写原因
  await setPlan("internal");
  const rule = await makeRule({ title: "自动暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] });
  await setPlan("free");
  const r = await fire(rule.id, ["m1"]);
  assert.equal(posts().length, 0);
  assert.deepEqual(r.entries.map((e) => e.status), ["prepared"]);
  assert.match(msgSay(r.entries[0].note, "zh"), /当前套餐不能经集成改广告平台里的设置/);
  const prepared = (await repo(Actions).find({ where: { workspaceId: ws, detached: 1, status: "awaiting_approval" } }))[0];
  assert.ok(prepared);
  const no = await app.request(`/actions/${prepared.id}/decision`, "POST", { approved: true });
  assert.equal(no.status, 402, no.text);
  assert.equal(no.body.code, "plan_required");
  assert.equal(no.body.details?.feature, "writeActions");
  assert.equal((await repo(Actions).findOneBy({ id: prepared.id }))!.status, "awaiting_approval", "确认还在，升级后可以再点");
  assert.equal(posts().length, 0);
  await setPlan("internal");
  const ok = await app.request(`/actions/${prepared.id}/decision`, "POST", { approved: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.executed, true);
  assert.equal(posts().length, 1);
  await clearRules();
});

test("用量来源：自动规则会话记 rule；变更前后对比发起的评估会话记 compare（sourceRef = 评估任务），普通评估仍是 eval", async () => {
  assert.equal(M.sourceOfRun("automation"), "rule");
  assert.equal(M.sourceOfRun("automation", JSON.stringify({ kind: "ontology", active: true })), "rule", "搭建中的会话被规则请来分析也算自动规则");
  const agent = await resource(ctx, analyst.id, "agent");
  const auto = await createSession(ctx, analyst.id, "自动规则 · 测试", { kind: "automation" });
  const m1 = await M.runMeterFor(ctx, agent as any, auto.id);
  assert.equal(m1?.source, "rule");
  assert.equal(m1?.userId, me);
  const evalSession = async (config: object) => {
    const s = await createSession(ctx, analyst.id, "评估 · 测试", { kind: "eval" });
    const runId = `evrun_${randomUUID().replaceAll("-", "")}`;
    const t = Date.now();
    await repo(EvalRuns).insert({ id: runId, workspaceId: ws, kind: "dataset", agentId: analyst.id, setId: null, day: null, config: JSON.stringify(config), status: "running", total: 1, done: 0, passed: 0, failed: 0, summary: "{}", createdBy: me, createdAt: t, finishedAt: null, error: null });
    await repo(EvalResults).insert({ id: `evres_${randomUUID().replaceAll("-", "")}`, evalRunId: runId, workspaceId: ws, agentId: analyst.id, caseId: "c1", sourceRunId: null, sessionId: s.id, input: "q", actualOutput: "", expectedOutput: "", data: "{}", scores: "[]", passed: null, status: "running", error: null, attempts: 0, heartbeatAt: null, instanceId: null, uiStats: null, createdAt: t, finishedAt: null });
    return { sessionId: s.id, runId };
  };
  const cmp = await evalSession({ metrics: [], meterSource: "compare" });
  const m2 = await M.runMeterFor(ctx, agent as any, cmp.sessionId);
  assert.equal(m2?.source, "compare");
  assert.equal(m2?.sourceRef, cmp.runId);
  const plain = await evalSession({ metrics: [] });
  const m3 = await M.runMeterFor(ctx, agent as any, plain.sessionId);
  assert.equal(m3?.source, "eval");
  assert.equal(m3?.sourceRef, plain.runId);
  assert.equal(M.meterSourceOfEvalRun('{"meterSource":"compare"}'), "compare");
  assert.equal(M.meterSourceOfEvalRun("not json"), null);
  assert.ok((await repo(Sessions).findOneBy({ id: auto.id }))!.kind === "automation");
});
