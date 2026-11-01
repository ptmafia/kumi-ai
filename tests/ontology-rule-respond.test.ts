// 自动规则的响应（本体 P1 计划 N6，设计 §4.4、§4.5）：通知之外的三档——请 Agent 分析、准备好动作等人确认、满足四个条件时自动执行；
// 每一档都有上限、都能撤回。脚本化模型 + 假平台 + 测试时钟，三库都跑。
// - 请 Agent 分析：automation 会话（创建者名下、确认方式固定「始终询问」：Solo、免确认名单都不放行）；首条消息由服务端生成、对象名在引用块里；
//   轮数 / 超时取 min(Agent, 20 / 10 分钟)；每条规则每天 3 次、每个工作空间每天 ONTOLOGY_RULE_AGENT_RUNS_PER_DAY 次，超了只通知；
// - 准备动作：挂起的确认（detached）不占运行；点「允许执行」由服务端以点按钮的人重新计划并执行，结果写回会话；拒绝不执行；24 小时过期；
// - 自动执行：四个条件缺一不可（逐个置假），超额度的降级为准备动作；approval.when 为真不自动执行，review.when 为真提交评审；撤回走确认卡；
// - 概览之外的「能读，不能改」只看正在用的集成动作（actionsInUse）。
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

await setupTestDb("ontology-rule-respond");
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
let clock = Date.parse("2026-11-12T01:00:00Z");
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
/** 建好就结束试运行（测真正的自动执行；试运行本身见文件末尾的测试） */
const liveRule = async (draft: Parameters<typeof R.createRule>[2]) => {
  const r = await makeRule(draft);
  if (r.then.some((t: any) => t.trial)) await R.startRuleAuto(ctx, r.id, { now: clock });
  return r;
};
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

test("能读，不能改只看正在用的集成动作：没有 Agent 选中、没有规则用到时 actionsInUse 为空；规则用到暂停后有它", async () => {
  assert.deepEqual((await app.request("/ontology/core")).body.actionsInUse, []);
  const rule = await makeRule({ when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  assert.deepEqual((await app.request("/ontology/core")).body.actionsInUse, ["pause_campaign"]);
  await R.deleteRule(ctx, rule.id);
  assert.deepEqual((await app.request("/ontology/core")).body.actionsInUse, []);
});

test("请 Agent 分析：automation 会话（创建者名下、始终询问）；首条消息由服务端生成、对象名在引用块里；Solo 与免确认名单都不放行；轮数与超时取上限", async () => {
  reseed();
  const analyst = await created("agent", "投放分析", { prompt: "你是投放分析", providerId: provider.id, model: "rr-model", memoryEnabled: false, status: "draft", soloMode: true, autoApprove: ["onto_pause_campaign"], maxTurns: 50, timeoutSeconds: 3600, ontology: { ids: [coreId], actions: ACTIONS } });
  const rule = await makeRule({ title: "ROAS 走低", when: WHERE, then: [{ agent: analyst.id, ask: "看看原因，给出建议" }] });
  let first: ScriptInput | null = null;
  script = (i) => {
    if (i.toolResults.length === 0) {
      first = i;
      return { calls: [{ id: "c_an1", name: "onto_pause_campaign", args: { object: metaOid("m1") } }] };
    }
    return { text: "已经请你确认" };
  };
  const r = await fire(rule.id, ["m1", "m2"]);
  assert.ok(r.sessionId, "建了会话");
  const s = (await repo(Sessions).findOneBy({ id: r.sessionId! }))!;
  assert.equal(s.kind, "automation");
  assert.equal(s.createdBy, me);
  assert.equal(s.approvalMode, "ask");
  assert.match(s.name, /^自动规则 · ROAS 走低 · 11-12$/);
  const run = (await repo(Runs).find({ where: { workspaceId: ws, sessionId: s.id } }))[0];
  const w = await app.waitRun(run.id, (x) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", "Agent 提的写操作停在确认卡上（Solo、免确认名单都不放行）");
  assert.equal(posts().length, 0);
  const u = first!.lastUser;
  assert.match(u, /一条自动规则触发了/);
  // 规则名不进给模型的要求（运行身份的安全修复：名字谁能改都不换身份）
  assert.doesNotMatch(u, /ROAS 走低/);
  assert.match(u, /> - 双11 Meta m1/);
  assert.match(u, /> - 双11 Meta m2/);
  assert.match(u, /看看原因，给出建议/);
  const snap = JSON.parse(run.snapshot);
  assert.equal(snap.data.maxTurns, 20);
  assert.equal(snap.data.timeoutSeconds, 600);
  // 运行记录：这次请了谁分析
  const rec = await runOf(r.runId);
  assert.equal(rec.sessionId, s.id);
  assert.deepEqual(rec.actions.find((x) => x.analysis)?.analysis, { runId: run.id, agentId: analyst.id });
  await decide(w.actions[0].id, { approved: false });
  await app.waitRun(run.id);
});

test("请 Agent 分析的额度：每条规则每天 3 次，第 4 次只通知并写原因；工作空间每天的上限同样；Agent 没绑这个本体时只通知、不占额度", async () => {
  script = () => ({ text: "看过了" });
  const quiet = await created("agent", "安静分析", { prompt: "x", providerId: provider.id, model: "rr-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
  const rule = await makeRule({ when: WHERE, then: [{ agent: quiet.id, ask: "看看" }] });
  for (let i = 0; i < 3; i++) {
    const r = await fire(rule.id, ["m1"]);
    assert.ok(r.sessionId);
    const run = (await repo(Runs).find({ where: { workspaceId: ws, sessionId: r.sessionId! } }))[0];
    await app.waitRun(run.id);
  }
  const fourth = await fire(rule.id, ["m1"]);
  assert.equal(fourth.sessionId ?? null, null);
  assert.deepEqual(fourth.notes?.map((n) => n.message), ["今天的自动分析次数用完了"]);
  // 工作空间：已经用了的次数就是上限
  const used = await sched.dailyQuotaUsed(ws, "rule_agent", clock);
  process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY = String(used);
  try {
    const other = await makeRule({ when: WHERE, then: [{ agent: quiet.id, ask: "看看" }] });
    const r = await fire(other.id, ["m2"]);
    assert.equal(r.sessionId ?? null, null);
    assert.deepEqual(r.notes?.map((n) => n.message), ["今天的自动分析次数用完了"]);
  } finally {
    delete process.env.ONTOLOGY_RULE_AGENT_RUNS_PER_DAY;
  }
  // 第二天额度恢复
  clock += DAY;
  const next = await fire(rule.id, ["m1"]);
  assert.ok(next.sessionId);
  await app.waitRun((await repo(Runs).find({ where: { workspaceId: ws, sessionId: next.sessionId! } }))[0].id);
  // 没绑定这个本体的 Agent：只通知，写原因，不占额度
  const loose = await created("agent", "没绑本体", { prompt: "x", providerId: provider.id, model: "rr-model", memoryEnabled: false, status: "draft" });
  const r3 = await makeRule({ when: WHERE, then: [{ agent: loose.id, ask: "看看" }] });
  const before = await sched.dailyQuotaUsed(ws, "rule_agent", clock);
  const out = await fire(r3.id, ["m1"]);
  assert.equal(out.sessionId ?? null, null);
  assert.match(out.notes![0].message, /没有绑定这个本体/);
  assert.equal(await sched.dailyQuotaUsed(ws, "rule_agent", clock), before);
});

test("准备动作：挂起的确认不占运行；会话里能看到确认卡（24 小时有效）；允许执行 → 服务端执行一次、结果写回会话；拒绝 → 不执行", async () => {
  reseed();
  const rule = await makeRule({ title: "建议暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const r = await fire(rule.id, ["m3", "m4"]);
  assert.ok(r.sessionId);
  assert.equal(posts().length, 0, "准备好、不执行");
  assert.deepEqual(r.entries.map((e) => [e.oid, e.status]), [[metaOid("m3"), "prepared"], [metaOid("m4"), "prepared"]]);
  const s = (await repo(Sessions).findOneBy({ id: r.sessionId! }))!;
  assert.equal(s.kind, "automation");
  assert.equal(s.activeRun, null, "挂起的确认不占一个运行");
  const rows = await detachedOf(s.id);
  assert.equal(rows.length, 2);
  for (const a of rows) {
    assert.equal(a.status, "awaiting_approval");
    assert.equal(a.detached, 1);
    assert.equal(Number(a.expiresAt), clock + DAY);
    assert.equal(JSON.parse(a.preview!).data.ontologyAction.name, "pause_campaign");
  }
  const run = (await repo(Runs).findOneBy({ id: rows[0].runId }))!;
  assert.equal(run.status, "completed");
  // 会话详情带回挂起的确认（确认卡复用动作确认卡）
  const detail = (await app.request(`/sessions/${s.id}`)).body;
  assert.equal(detail.prepared.length, 2);
  assert.equal(detail.prepared[0].actionId, rows[0].id);
  assert.equal(detail.prepared[0].tool, "onto_pause_campaign");
  assert.equal(detail.prepared[0].expiresAt, clock + DAY);
  assert.equal(detail.prepared[0].preview.data.ontologyAction.object.title, "双11 Meta m3");
  assert.match((await notesIn(s.id)).join("\n"), /准备了 2 个动作，等你确认/);
  {
    const { msgSay } = await import("../shared/ontology/readable.ts");
    const msgs = await notesMsgIn(s.id);
    assert.ok(msgs.length > 0 && msgs.every((m: any) => m && typeof m.message === "string"), JSON.stringify(msgs));
    assert.equal(msgSay(msgs[0], "zh"), (await notesIn(s.id))[0]);
    const en = msgs.map((m: any) => msgSay(m, "en")).join("\n").replace(/ROAS 连续走低|建议暂停|暂停广告活动|双11 Meta m\d+/g, "");
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/, en);
  }
  // 允许执行
  const ok = await decide(rows[0].id, { approved: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.executed, true);
  assert.equal(posts().length, 1);
  assert.deepEqual(posts()[0].body, { status: "PAUSED" });
  assert.equal((await repo(Actions).findOneBy({ id: rows[0].id }))!.status, "completed");
  const a = (await auditsOf("ontology.action")).at(-1)!;
  assert.equal(a.via, `automation:${rule.id}`);
  assert.equal(a.target, metaOid("m3"));
  assert.match((await notesIn(s.id)).join("\n"), /已执行：暂停广告活动「双11 Meta m3」/);
  assert.equal((await runOf(r.runId)).actions.find((e) => e.oid === metaOid("m3")).status, "done");
  // 拒绝
  const no = await decide(rows[1].id, { approved: false, reason: "先不动" });
  assert.equal(no.status, 200, no.text);
  assert.equal(posts().length, 1);
  assert.equal((await repo(Actions).findOneBy({ id: rows[1].id }))!.status, "rejected");
  assert.match((await notesIn(s.id)).join("\n"), /没有执行：暂停广告活动「双11 Meta m4」/);
  assert.equal((await runOf(r.runId)).actions.find((e) => e.oid === metaOid("m4")).status, "rejected");
  // 处理过的不能再处理
  assert.equal((await decide(rows[1].id, { approved: true })).status, 409);
  assert.equal((await app.request(`/sessions/${s.id}`)).body.prepared.length, 0);
});

test("准备动作 24 小时过期：过期后点允许执行 409、不执行；保留期把过期的标成 expired", async () => {
  reseed();
  const rule = await makeRule({ when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const r = await fire(rule.id, ["m5", "m6"]);
  const [a5, a6] = await detachedOf(r.sessionId!);
  clock += DAY + 1;
  const late = await decide(a5.id, { approved: true });
  assert.equal(late.status, 409, late.text);
  assert.match(late.body.error, /已过期，没有执行/);
  assert.equal(posts().length, 0);
  assert.equal((await repo(Actions).findOneBy({ id: a5.id }))!.status, "expired");
  assert.equal(await RR.expirePreparedActions(clock), 1);
  assert.equal((await repo(Actions).findOneBy({ id: a6.id }))!.status, "expired");
  assert.deepEqual((await runOf(r.runId)).actions.map((e) => e.status), ["expired", "expired"]);
  assert.equal((await app.request(`/sessions/${r.sessionId}`)).body.prepared.length, 0);
  assert.match((await notesIn(r.sessionId!)).join("\n"), /已过期，没有执行/);
});

test("准备动作可以修改后执行：改的参数照样重新检查", async () => {
  reseed();
  const rule = await makeRule({ when: WHERE, then: [{ action: "adjust_campaign_budget", mode: "prepare", params: { daily_budget: 520 } }] });
  const r = await fire(rule.id, ["m7"]);
  const [a] = await detachedOf(r.sessionId!);
  assert.deepEqual(JSON.parse(a.args), { object: metaOid("m7"), params: { daily_budget: 520 } });
  const ok = await decide(a.id, { approved: true, args: { object: metaOid("m7"), params: { daily_budget: 540 } } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(posts().at(-1)!.body, { daily_budget: 54000 });
});

test("自动执行：四个条件缺一不可（逐个置假）；超额度的降级为准备动作；approval.when 为真不自动执行；review.when 为真提交评审", async () => {
  type Case = { name: string; then: any; ids: string[]; limits?: any; creator?: string; setup?: () => void | Promise<void>; expect: string[]; note?: RegExp };
  const cases: Case[] = [
    { name: "都满足：自动执行", then: { action: "pause_campaign", mode: "auto" }, ids: ["m1"], expect: ["done"] },
    { name: "规则没勾自动执行（准备动作）", then: { action: "pause_campaign", mode: "prepare" }, ids: ["m1"], expect: ["prepared"] },
    {
      name: "动作没标可自动执行",
      then: { action: "resume_campaign", mode: "auto" },
      ids: ["m2"],
      setup: () => void (fake.meta.campaigns.find((c) => c.id === metaCampaignId("m2"))!.status = "PAUSED"),
      expect: ["prepared"],
      note: /没有标「可在自动规则里自动执行」/,
    },
    { name: "创建者没有编辑权限", then: { action: "pause_campaign", mode: "auto" }, ids: ["m1"], creator: "u_member", expect: ["prepared"], note: /编辑权限/ },
    { name: "每次最多 1 个：第 2 个降级", then: { action: "pause_campaign", mode: "auto" }, ids: ["m1", "m3"], limits: { actionsPerRun: 1 }, expect: ["done", "prepared"], note: /额度/ },
    { name: "调幅超过 20%（approval.when 为真）", then: { action: "adjust_campaign_budget", mode: "auto", params: { daily_budget: 800 } }, ids: ["m4"], expect: ["prepared"], note: /调整超过 20% 时先请你确认/ },
    { name: "调幅在 20% 内：自动执行", then: { action: "adjust_campaign_budget", mode: "auto", params: { daily_budget: 550 } }, ids: ["m4"], expect: ["done"] },
    { name: "review.when 为真：提交评审", then: { action: "adjust_campaign_budget", mode: "auto", params: { daily_budget: 6000 } }, ids: ["m5"], expect: ["review"] },
  ];
  for (const c of cases) {
    reseed();
    await c.setup?.();
    const rule = await liveRule({ when: WHERE, then: [c.then.mode === "auto" && c.then.action === "resume_campaign" ? { ...c.then, mode: "prepare" } : c.then], limits: c.limits });
    // 「没标可自动执行」建规则时就拦下了（not_automatable）；这里模拟定义改过之后：直接改行
    if (c.then.action === "resume_campaign") await repo(OntoRules).update({ id: rule.id }, { then: JSON.stringify([c.then]) });
    if (c.creator) await repo(OntoRules).update({ id: rule.id }, { createdBy: c.creator });
    const r = await fire(rule.id, c.ids);
    assert.deepEqual(r.entries.map((e) => e.status), c.expect, c.name);
    assert.equal(posts().length, c.expect.filter((x) => x === "done").length, `${c.name}：平台调用次数`);
    if (c.note) assert.match(r.entries.map((e) => e.note?.message ?? "").join("\n") + JSON.stringify(r.entries.map((e) => e.note?.params ?? {})), c.note, c.name);
    if (c.expect.includes("done")) {
      const a = (await auditsOf("ontology.action")).at(-1)!;
      assert.equal(a.via, `automation:${rule.id}`, c.name);
    }
    if (c.expect.includes("review")) assert.equal(r.reviewIds?.length, 1, c.name);
  }
  // 每天最多 actionsPerDay 次：同一天第二次检查降级
  reseed();
  const daily = await liveRule({ when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }], limits: { actionsPerDay: 1 } });
  assert.deepEqual((await fire(daily.id, ["m6"])).entries.map((e) => e.status), ["done"]);
  assert.deepEqual((await fire(daily.id, ["m7"])).entries.map((e) => e.status), ["prepared"]);
});

test("撤回一次自动执行：为反向动作准备一张确认卡（不直接执行）；确认后才恢复；审计 ontology.action.undo", async () => {
  reseed();
  const rule = await liveRule({ title: "自动暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] });
  const r = await fire(rule.id, ["m8"]);
  assert.deepEqual(r.entries.map((e) => e.status), ["done"]);
  assert.equal(posts().length, 1);
  assert.match((await notesIn(r.sessionId!)).join("\n"), /已自动执行：暂停广告活动「双11 Meta m8」/);
  const u = await app.request(`/ontology/rules/${rule.id}/undo`, "POST", { runId: r.runId, objectId: metaOid("m8") });
  assert.equal(u.status, 200, u.text);
  assert.equal(u.body.sessionId, r.sessionId);
  assert.equal(posts().length, 1, "撤回也要确认");
  const row = (await repo(Actions).findOneBy({ id: u.body.actionId }))!;
  assert.equal(row.detached, 1);
  assert.equal(JSON.parse(row.preview!).data.ontologyAction.name, "resume_campaign");
  assert.equal((await auditsOf("ontology.action.undo")).at(-1)!.target, rule.id);
  const ok = await decide(row.id, { approved: true });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(posts().at(-1)!.body, { status: "ACTIVE" });
  // 同一次不能再撤回；没有执行过的对象不能撤回
  assert.equal((await app.request(`/ontology/rules/${rule.id}/undo`, "POST", { runId: r.runId, objectId: metaOid("m8") })).status, 409);
  assert.equal((await app.request(`/ontology/rules/${rule.id}/undo`, "POST", { runId: r.runId, objectId: metaOid("m1") })).status, 404);
});

test("检查触发后：创建者的通知带会话链接与这次做了什么；运行记录带会话与动作", async () => {
  reseed();
  await repo(Notifications).delete({ workspaceId: ws });
  const rule = await makeRule({ title: "只看 m1", when: { where: "name == '双11 Meta m1'", type: "campaign" }, then: [{ notify: ["creator"] }, { action: "pause_campaign", mode: "prepare" }] });
  for (const x of await repo(OntoRules).find({ where: { workspaceId: ws } })) await repo(OntoRules).update({ id: x.id }, x.id === rule.id ? { nextCheckAt: clock } : { status: "paused" });
  const out = await R.checkDueRules(sys, coreId, clock);
  assert.equal(out.fired, 1);
  const n = (await repo(Notifications).find({ where: { workspaceId: ws, userId: me, kind: "ontology_rule" } }))[0];
  const data = JSON.parse(n.data);
  assert.ok(data.sessionId);
  assert.deepEqual(data.response, { prepared: 1, action: "暂停广告活动" });
  const run = (await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId: rule.id } }))[0];
  assert.equal(run.sessionId, data.sessionId);
  assert.equal(JSON.parse(run.actions)[0].status, "prepared");
  // 过期后通知写「已过期，没有执行」
  clock += DAY + 1;
  await RR.expirePreparedActions(clock);
  assert.equal(JSON.parse((await repo(Notifications).findOneBy({ id: n.id }))!.data).response.expired, true);
});

test("带自动执行的规则到期前 7 天提醒创建者续期（只提醒一次）", async () => {
  await repo(Notifications).delete({ workspaceId: ws });
  const rule = await makeRule({ title: "快到期", when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] });
  await repo(OntoRules).update({ id: rule.id }, { expiresAt: clock + 6 * DAY });
  await RR.remindExpiringRules(sys, coreId, clock);
  await RR.remindExpiringRules(sys, coreId, clock + H);
  const ns = (await repo(Notifications).find({ where: { workspaceId: ws, userId: me, kind: "ontology_rule_paused" } })).map((x) => JSON.parse(x.data)).filter((d) => d.ruleId === rule.id);
  assert.equal(ns.length, 1);
  assert.equal(ns[0].reason, "expiring");
});

test("单一主助手 S1-4：不依赖绑定——交给 Kumi 分析不要求绑定本体；准备动作的会话没指定 Agent 时归 Kumi（不再建本体构建助手）", async () => {
  reseed();
  clock += DAY;
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  const kumi = await kumiAgentId(ctx);
  script = () => ({ text: "看过了" });
  const rule = await makeRule({ title: "交给 Kumi", when: WHERE, then: [{ agent: kumi, ask: "看看原因" }] });
  const r = await fire(rule.id, ["m1"]);
  assert.ok(r.sessionId, JSON.stringify(r.notes));
  assert.equal((await repo(Sessions).findOneBy({ id: r.sessionId! }))!.agentId, kumi);
  assert.equal((await runOf(r.runId)).actions.find((x) => x.analysis)?.analysis.agentId, kumi);
  for (const run of await repo(Runs).find({ where: { workspaceId: ws, sessionId: r.sessionId! } })) await app.waitRun(run.id);
  const prep = await makeRule({ title: "只准备", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const p = await fire(prep.id, ["m2"]);
  assert.ok(p.sessionId);
  assert.equal((await repo(Sessions).findOneBy({ id: p.sessionId! }))!.agentId, kumi);
  const { Workspaces } = await import("../server/db/entities.ts");
  assert.equal(JSON.parse((await repo(Workspaces).findOneBy({ id: ws }))!.settings || "{}").ontologyBuilder, undefined, "没有建本体构建助手");
});

test("动作写成工具名（onto_pause_campaign）：建规则时认成本体动作、存动作名；确认卡与规则说明里写显示名，不露内部标识；没有的动作直接退回", async () => {
  const { ruleSentence } = await import("../shared/ontology/rules.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const rule = await makeRule({ when: WHERE, then: [{ action: "onto_pause_campaign", mode: "prepare" }] });
  assert.deepEqual(rule.then, [{ action: "pause_campaign", mode: "prepare" }]);
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const title = rt.actions.get("pause_campaign")!.title;
  assert.ok(title && !/pause_campaign/.test(title));
  const cat = { def: rt.core!.def, core: null };
  for (const action of ["pause_campaign", "onto_pause_campaign"]) {
    const s = ruleSentence({ when: WHERE as never, then: [{ action, mode: "prepare" }] }, cat, "zh");
    assert.ok(s.includes(`「${title}」`), s);
    assert.doesNotMatch(s, /onto_|pause_campaign/);
  }
  // 本体里没有的动作：句子里也不露标识
  assert.doesNotMatch(ruleSentence({ when: WHERE as never, then: [{ action: "onto_no_such_action", mode: "prepare" }] }, cat, "zh"), /onto_|no_such/);
  const e = await makeRule({ when: WHERE, then: [{ action: "onto_no_such_action", mode: "prepare" }] }).catch((x) => x);
  assert.equal(e.code, "unknown_action", String(e));
  assert.doesNotMatch(String(e.message), /onto_/);
  await R.setRuleStatus(ctx, rule.id, "paused");
});

// ---------------------------------------------------------------- 试运行与续会话（设计 docs/superpowers/specs/2026-11-01-rule-trial-and-session-design.md）

test("自动执行先试运行：本来会自动执行的准备好等确认、不动平台；只有人在 Kumi 里点「开始自动执行」才真执行；改了动作或参数重新试运行", async () => {
  reseed();
  const rule = await makeRule({ title: "试运行暂停", when: WHERE, then: [{ action: "pause_campaign", mode: "auto" }] });
  assert.equal((rule.then[0] as any).trial, true, "新建的自动执行先试运行");
  // 调用方（模型、接口）传 trial: false 也不算数：试运行由服务端决定
  const forced = await makeRule({ when: WHERE, then: [{ action: "pause_campaign", mode: "auto", trial: false } as any] });
  assert.equal((forced.then[0] as any).trial, true);
  await R.deleteRule(ctx, forced.id);

  const r = await fire(rule.id, ["m1", "m2"]);
  assert.deepEqual(r.entries.map((e) => e.status), ["prepared", "prepared"]);
  assert.ok(r.entries.every((e) => e.trial === true), "运行记录标了「本来会自动执行」");
  assert.equal(posts().length, 0, "试运行不动平台");
  assert.match((await notesIn(r.sessionId!)).join("\n"), /试运行：本来会自动执行 2 个，先准备好等你确认/);
  assert.equal((await detachedOf(r.sessionId!)).length, 2, "两张确认卡等人");

  // 抽屉：试运行中、本来会自动执行 2 次；句子里写明试运行；运行记录的动作带 trial
  const overview = await app.request(`/ontology/${coreId}/rules`);
  assert.equal(overview.status, 200, overview.text);
  const item = (overview.body.rules as any[]).find((x) => x.id === rule.id);
  assert.deepEqual(item.trial, { wouldAuto: 2 });
  assert.match(item.sentence, /试运行中：先准备好等你确认/);
  assert.equal(item.limits.actionsPerRun, 5);
  const runs = await app.request(`/ontology/rules/${rule.id}/runs`);
  assert.equal(runs.body.runs[0].actions[0].trial, true);

  // API Key / 外部 AI 客户端不能结束试运行
  await assert.rejects(R.startRuleAuto({ ...ctx, apiKeyId: "key_x" }, rule.id), /登录/);
  // 人在 Kumi 里点「开始自动执行」
  const go = await app.request(`/ontology/rules/${rule.id}/start-auto`, "POST", {});
  assert.equal(go.status, 200, go.text);
  assert.equal((await app.request(`/ontology/rules/${rule.id}/start-auto`, "POST", {})).status, 409, "已经在自动执行");
  assert.equal((await auditsOf("ontology.rule.start_auto")).at(-1)!.target, rule.id);
  const after = (await app.request(`/ontology/${coreId}/rules`)).body.rules.find((x: any) => x.id === rule.id);
  assert.equal(after.trial, null);
  reseed();
  const r2 = await fire(rule.id, ["m3"], clock + DAY);
  assert.deepEqual(r2.entries.map((e) => e.status), ["done"]);
  assert.equal(posts().length, 1);

  // 只改标题不重新试运行；换了动作 / 参数重新试运行（人信任的是改之前的那件事）
  let u = await R.updateRule(ctx, rule.id, { title: "改个名" });
  assert.equal((u.then[0] as any).trial, undefined);
  u = await R.updateRule(ctx, rule.id, { then: [{ action: "adjust_campaign_budget", mode: "auto", params: { daily_budget: 550 } }] });
  assert.equal((u.then[0] as any).trial, true);
  // 抽屉打开后规则被改过：带着旧的 updatedAt 开始 → 409，要先刷新
  const stale = await app.request(`/ontology/rules/${rule.id}/start-auto`, "POST", { updatedAt: 1 });
  assert.equal(stale.status, 409, stale.text);
  // 改了参数后重新试运行，之前那组参数的「本来会自动执行」不再算
  assert.deepEqual((await app.request(`/ontology/${coreId}/rules`)).body.rules.find((x: any) => x.id === rule.id).trial, { wouldAuto: 0 });
  // 别人（本体编辑者）点开始自动执行：之后以他的身份运行（谁打开开关谁负责），并重新记基线（不把换人后才看得到的当成新进入）
  await repo(OntoRules).update({ id: rule.id }, { lastCheckAt: clock });
  const fresh = await R.getRule(sys, rule.id);
  await R.startRuleAuto({ workspaceId: ws, userId: "u_boss", role: "editor" }, rule.id, { now: clock + 2 * DAY, expectedUpdatedAt: fresh.updatedAt });
  const live = await R.getRule(sys, rule.id);
  assert.equal(live.createdBy, "u_boss");
  assert.equal(live.lastCheckAt, null, "换了运行身份重新记基线");
  assert.equal(live.expiresAt, clock + 2 * DAY + 90 * DAY, "开始自动执行时顺带续期 90 天");
  // 查看者不能开始
  await assert.rejects(R.startRuleAuto({ workspaceId: ws, userId: "u_member", role: "viewer" }, rule.id), /编辑权限/);
  await R.deleteRule(ctx, rule.id);
});

test("试运行的判断：参数键的顺序、{} 与不写都不算改了要做的事；规则比较「改没改要做的事」不看 trial", async () => {
  const { withRuleTrial } = await import("../shared/ontology/rules.ts");
  const prev = [{ action: "adjust_campaign_budget", mode: "auto" as const, params: { daily_budget: 550, note: "x" } }];
  assert.equal((withRuleTrial([{ action: "adjust_campaign_budget", mode: "auto", params: { note: "x", daily_budget: 550 } }], prev)[0] as any).trial, undefined, "键顺序不同仍是同一件事");
  assert.equal((withRuleTrial([{ action: "pause_campaign", mode: "auto", params: {} }], [{ action: "pause_campaign", mode: "auto" }])[0] as any).trial, undefined, "{} 与不写相同");
  assert.equal((withRuleTrial([{ action: "adjust_campaign_budget", mode: "auto", params: { daily_budget: 800, note: "x" } }], prev)[0] as any).trial, true, "改了参数重新试运行");
  const base = { when: WHERE as any, limits: { agentRunsPerDay: 3, actionsPerRun: 5, actionsPerDay: 10 } };
  assert.deepEqual(R.ruleExecChanges({ ...base, then: [{ action: "pause_campaign", mode: "auto", trial: true }] }, { ...base, then: [{ action: "pause_campaign", mode: "auto" }] }), [], "trial 不算改了要做的事");
});

test("过期只改那几次运行的通知：同一会话里后来新准备的不被写成「已过期」", async () => {
  reseed();
  const rule = await makeRule({ title: "过期只改自己的", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const a = await fire(rule.id, ["m1"]);
  const b = await fire(rule.id, ["m2"], clock + 20 * H);
  assert.equal(b.sessionId, a.sessionId);
  const mk = (runId: string) => ({ id: `ntf_${randomUUID().replaceAll("-", "")}`, workspaceId: ws, userId: me, kind: "ontology_rule", actorId: "system", assetId: coreId, data: JSON.stringify({ ruleId: rule.id, runId, sessionId: a.sessionId, title: rule.title, count: 1, items: [] }), createdAt: Date.now(), readAt: null });
  const na = mk(a.runId);
  const nb = mk(b.runId);
  await repo(Notifications).insert([na, nb]);
  // 第一次的 24 小时过了、第二次的还没过
  await RR.expirePreparedActions(clock + 25 * H);
  assert.equal((await repo(Actions).findOneBy({ id: a.entries[0].actionId }))!.status, "expired");
  assert.equal((await repo(Actions).findOneBy({ id: b.entries[0].actionId }))!.status, "awaiting_approval");
  const data = async (id: string) => JSON.parse((await repo(Notifications).findOneBy({ id }))!.data);
  assert.equal((await data(na.id)).response?.expired, true);
  assert.equal((await data(nb.id)).response?.expired, undefined, "后来新准备的还能确认，不写已过期");
  await R.deleteRule(ctx, rule.id);
});

test("同一条规则 7 天内再触发续进上次的会话；超过 7 天、会话归档了或正在运行时新开", async () => {
  reseed();
  const rule = await makeRule({ title: "续会话", when: WHERE, then: [{ action: "pause_campaign", mode: "prepare" }] });
  const a = await fire(rule.id, ["m1"]);
  const b = await fire(rule.id, ["m2"], clock + DAY);
  assert.ok(a.sessionId);
  assert.equal(b.sessionId, a.sessionId, "第二天的命中续在同一会话");
  assert.equal((await detachedOf(a.sessionId!)).length, 2);
  const c = await fire(rule.id, ["m3"], clock + 9 * DAY);
  assert.notEqual(c.sessionId, b.sessionId, "超过 7 天新开");
  // 7 天按这个会话第一次被用的时间算：天天命中也每周换一个会话
  const c1 = await fire(rule.id, ["m6"], clock + 9 * DAY + 10 * 60_000);
  assert.equal(c1.sessionId, c.sessionId);
  await repo(OntoRuleRuns).update({ id: c.runId }, { at: clock + DAY });
  const c2 = await fire(rule.id, ["m7"], clock + 9 * DAY + 20 * 60_000);
  assert.notEqual(c2.sessionId, c.sessionId, "会话第一次用是 8 天前，即使刚才还续过也新开");
  await repo(OntoRuleRuns).update({ id: c.runId }, { at: clock + 9 * DAY });
  await repo(Sessions).update({ id: c.sessionId! }, { archived: true });
  const d = await fire(rule.id, ["m4"], clock + 9 * DAY + H);
  assert.notEqual(d.sessionId, c.sessionId, "归档了不续");
  await repo(Sessions).update({ id: d.sessionId! }, { activeRun: "run_busy" });
  const e = await fire(rule.id, ["m5"], clock + 9 * DAY + 2 * H);
  assert.notEqual(e.sessionId, d.sessionId, "正在运行不续");
  await repo(Sessions).update({ id: d.sessionId! }, { activeRun: null });
  await R.deleteRule(ctx, rule.id);
});

test("续进同一会话时，请 Agent 分析的首条消息说明之前在这里说过的要求继续算数", async () => {
  reseed();
  const analyst = await created("agent", "续会话分析", { prompt: "你是投放分析", providerId: provider.id, model: "rr-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: ACTIONS } });
  const rule = await makeRule({ title: "续分析", when: WHERE, then: [{ agent: analyst.id, ask: "看看原因" }] });
  const prompts: string[] = [];
  script = (i) => {
    if (i.toolResults.length === 0) prompts.push(i.lastUser);
    return { text: "看过了" };
  };
  const runOfAnalysis = (r: { entries: any[] }) => r.entries.find((x) => x.analysis)!.analysis.runId as string;
  const a = await fire(rule.id, ["m1"]);
  await app.waitRun(runOfAnalysis(a));
  const b = await fire(rule.id, ["m2"], clock + DAY);
  await app.waitRun(runOfAnalysis(b));
  assert.equal(b.sessionId, a.sessionId);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /之前在这个会话里触发过/);
  assert.match(prompts[1], /之前在这个会话里触发过/);
  assert.match(prompts[1], /> - 双11 Meta m2/);
  await R.deleteRule(ctx, rule.id);
});
