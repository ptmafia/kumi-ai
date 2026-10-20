// 集成动作（P1 设计 §3.1；计划 N3）：本体动作经集成改广告平台（假平台）。三库都跑。
// - Agent：免确认名单里也要确认（强制），确认卡是集成预览 + 本体动作说明；确认后调一次写动作、审计 integration / via；
// - 按平台选绑定、渲染入参（Google 的 resourceName）、金额换成平台单位（Meta 分、Google micros）；
// - 前置条件拦下（不调平台）；approval.when 强制确认；
// - 超时：结果不明，只调了一次；10 分钟内再计划提醒；平台 5xx 也算结果不明；
// - 缺写动作 → add_actions（write）；平台 403 → 明确失败 + 去连接，下次计划提醒；没集成 → build_integration；
// - 记录模式不调集成。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
// 集成调用的时限只在「超时」那条用例里调短（INTEGRATION_TIMEOUT_MS 按调用现读）：全局 1 秒在全量并发负载下会让别的用例的
// 正常调用也超时、记成结果不明（遗留 e：「本体集成动作也记 integration.call」单跑通过、全量偶发失败）
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";
import { nextsInResult } from "../shared/ontology/step-next.ts";

await setupTestDb("ontology-integration-actions");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const { Memberships, Audit } = await import("../server/db/entities.ts");
const { addResource, updateResource, resource } = await import("../server/store.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { planAction, executeAction } = await import("../server/ontology/actions.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

// 集成：标准读动作（假平台给的）+ 标准写动作（按约定建，写操作）
const defs = fake.integrations();
// Meta 改状态带集成自己的预览声明（references/meta.md 的写法）：确认卡沿用它
const PREVIEW = { component: "diff", fields: {}, impact: [{ label: "新状态", value: "/status", format: "text" }] };
const writes = (p: "meta" | "google_ads") =>
  STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write", ...(a.name === "update_campaign_status" ? { preview: PREVIEW } : {}) }));
const metaData = { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] };
const metaInt = await addResource(ctx, "integration", defs.meta.name, metaData, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);

const ACTIONS = ["pause_campaign", "resume_campaign", "adjust_campaign_budget"];
const coreId = await publishDtcCore(ctx, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push(
    { name: "account_id", title: "所属账户编号", type: "identifier" },
    { name: "daily_budget", title: "日预算", type: "currency" },
    { name: "budget_id", title: "预算编号", type: "identifier" },
  );
  const [meta, google] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  // 数据包的三个动作：两个平台的绑定合在一起
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  def.actions = m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!] }));
});
seedDouble11(fake);
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });
for (const [i, c] of fake.google.campaigns.entries()) Object.assign(c, { customer: { id: FAKE_IDS.googleCustomer }, campaignBudget: { id: `77${i + 1}`, amountMicros: "300000000" } });

const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);
const googleOid = (id: string) => objectId(ws, "campaign", `google_ads|${googleCampaignId(id)}`);
const runtime = () => loadRuntime(ctx, { ids: [coreId], actions: ACTIONS });
const act = async (name: string) => (await runtime()).actions.get(name)!;
const posts = (p: "meta" | "google_ads") => fake.callsOf(p).filter((c) => c.method === "POST" && !/googleAds:search/.test(c.path));
const audits = async () => (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.action" }, order: { createdAt: "ASC" } })).map((r) => ({ target: r.target, ...JSON.parse(r.detail) }));

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "int-model", contextWindow: 32000, maxRetries: 0 }, "k");
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("int-model", (i) => script(i));
async function start(agentId: string, input: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status === "awaiting_approval" || !["running"].includes(r.status));
const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`, "GET")).body.messages as any[];
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));

test("Agent 暂停 Meta 活动：免确认名单、Solo 也要确认；确认卡是集成预览 + 本体说明；确认后只调一次写动作，审计带 integration 与 via", async () => {
  fake.reset();
  const agent = await created("agent", "投放助手", { prompt: "你是投放助手", providerId: provider.id, model: "int-model", memoryEnabled: false, status: "draft", soloMode: true, autoApprove: ["onto_pause_campaign"], ontology: { ids: [coreId], actions: ACTIONS } });
  const oid = metaOid("m1");
  let defs: any[] = [];
  script = (i) => {
    defs = i.toolDefs;
    return i.toolResults.length === 0 ? { calls: [{ id: "c_p", name: "onto_pause_campaign", args: { object: oid } }] } : { text: "已暂停。" };
  };
  const { sessionId, runId } = await start(agent.id, "把 m1 停了");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", "集成动作每次都要人确认：Solo、免确认名单都不放行");
  // 改在投广告的说明写在动作工具上（任何语言都一样，审计 #77）：用实时数据、不问场景、由系统弹确认卡
  const { LIVE_WRITE_NOTE } = await import("../server/ontology/action-tools.ts");
  const pause = defs.find((t: any) => (t.function?.name ?? t.name) === "onto_pause_campaign");
  assert.ok(String(pause?.function?.description ?? pause?.description).includes(LIVE_WRITE_NOTE), JSON.stringify(pause).slice(0, 300));
  const p = w.actions[0].preview;
  assert.equal(w.actions[0].name, "本体动作 · 暂停广告活动");
  assert.deepEqual(p.data.ontologyAction.integration, { platform: "meta", name: "Meta Ads", standard: "meta.update_campaign_status" });
  assert.equal(p.data.ontologyAction.object.title, "双11 Meta m1");
  assert.deepEqual(p.data.ontologyAction.preconditions, ["status != 'paused'"]);
  assert.deepEqual(p.data.ontologyAction.props.map((x: any) => x.title), ["状态"]);
  assert.deepEqual(p.data.rows, [{ label: "状态", before: "active", after: "paused" }]);
  // 集成自己的预览：影响面按渲染好的入参；本体的前后对比补进空的 diff；可改的只有本体动作的参数
  assert.deepEqual(p.impact, [{ label: "新状态", value: "PAUSED", format: "text" }]);
  assert.deepEqual(p.editable, []);
  assert.equal(posts("meta").length, 0, "确认前不调写动作");
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const out = jsonOf(textOf(resultOf(await messagesOf(sessionId), "c_p")));
  assert.equal(out.ok, true);
  assert.equal(out.integration.status, 200);
  const calls = posts("meta");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, `/meta/v21.0/${metaCampaignId("m1")}`);
  assert.deepEqual(calls[0].body, { status: "PAUSED" });
  assert.equal(fake.meta.campaigns.find((c) => c.id === metaCampaignId("m1"))!.status, "PAUSED");
  const a = (await audits()).at(-1)!;
  assert.equal(a.target, oid);
  assert.equal(a.action, "pause_campaign");
  assert.equal(a.via, "agent");
  assert.equal(a.ok, true);
  assert.equal(a.integration.id, metaInt.id);
  assert.equal(a.integration.action, "update_campaign_status");
  assert.equal(a.integration.status, 200);
  assert.equal(typeof a.integration.ms, "number");
  // 暂停后再暂停：前置条件拦下，不调平台
  fake.reset();
  const again = await planAction(ctx, await runtime(), await act("pause_campaign"), { object: oid });
  assert.match(again.errors.map((e) => e.message).join(), /不满足前置条件/);
  assert.equal(posts("meta").length, 0);
});

test("按平台选绑定：Google 活动走 mutate，resourceName 用账户与活动编号；调预算换成 micros，Meta 换成分；超过 20% 强制确认", async () => {
  fake.reset();
  const rt = await runtime();
  const pause = await planAction(ctx, rt, rt.actions.get("pause_campaign")!, { object: googleOid("g1") });
  assert.deepEqual(pause.errors, []);
  assert.equal(pause.integrationRef!.standard, "google_ads.mutate_campaign_status");
  assert.deepEqual(pause.integrationRef!.input, {
    customer_id: FAKE_IDS.googleCustomer,
    operations: [{ update: { resourceName: `customers/${FAKE_IDS.googleCustomer}/campaigns/${googleCampaignId("g1")}`, status: "PAUSED" }, updateMask: "status" }],
  });
  const budget = rt.actions.get("adjust_campaign_budget")!;
  const g = await planAction(ctx, rt, budget, { object: googleOid("g2"), params: { daily_budget: 320 } });
  assert.deepEqual(g.errors, []);
  assert.equal(g.forcedNote, undefined, "300 → 320 没超过 20%");
  assert.equal((g.integrationRef!.input as any).operations[0].update.amountMicros, "320000000");
  assert.equal((g.integrationRef!.input as any).operations[0].update.resourceName, `customers/${FAKE_IDS.googleCustomer}/campaignBudgets/772`);
  assert.deepEqual(g.changes, [{ property: "daily_budget", title: "日预算", before: 300, after: 320, param: "daily_budget" }]);
  const out = await executeAction(ctx, rt, budget, g, { object: googleOid("g2"), params: { daily_budget: 320 } }, { actionId: "t_g2" });
  assert.equal(out.ok, true);
  assert.equal(fake.google.campaigns[1].campaignBudget!.amountMicros, "320000000");
  const m = await planAction(ctx, rt, budget, { object: metaOid("m2"), params: { daily_budget: 800 } });
  assert.equal(m.integrationRef!.standard, "meta.update_campaign_budget");
  assert.deepEqual(m.integrationRef!.input, { campaign_id: metaCampaignId("m2"), daily_budget: 80000 });
  assert.equal(m.forcedNote, "调整超过 20% 时先请你确认", "500 → 800 超过 20%");
});

test("超时：结果不明，只调了一次、不重试；10 分钟内再计划提醒先核对；平台 5xx 也算结果不明", async () => {
  fake.reset();
  const rt = await runtime();
  const pause = rt.actions.get("pause_campaign")!;
  const args = { object: metaOid("m3") };
  const plan = await planAction(ctx, rt, pause, args);
  assert.deepEqual(plan.errors, []);
  fake.delayMs.meta = 1500;
  process.env.INTEGRATION_TIMEOUT_MS = "1000";
  let out: Awaited<ReturnType<typeof executeAction>>;
  try {
    out = await executeAction(ctx, rt, pause, plan, args, { actionId: "t_unknown", via: "automation:r1" });
  } finally {
    delete process.env.INTEGRATION_TIMEOUT_MS;
    fake.delayMs.meta = 0;
  }
  assert.equal(out.ok, false);
  assert.equal(out.unknown, true);
  assert.equal(posts("meta").length, 1, "只调了一次");
  const a = (await audits()).at(-1)!;
  assert.equal(a.integration.unknown, true);
  assert.equal(a.integration.status, null);
  assert.equal(a.via, "automation:r1");
  const again = await planAction(ctx, rt, pause, args);
  const w = again.warnings.find((x) => x.code === "recent_unknown");
  assert.ok(w, JSON.stringify(again.warnings));
  assert.equal(w!.params!.platform, "Meta");
  // 确认卡上的提醒是结构化的（源文案 + 参数，前端按界面语言翻译），不是服务端拼好的中文
  const { actionPreview } = await import("../server/ontology/action-preview.ts");
  const shown = (actionPreview(pause, again, {}).data.ontologyAction as any).warnings;
  assert.deepEqual(shown, [{ message: w!.message, params: { title: "双11 Meta m3", platform: "Meta" } }]);
  // 平台 5xx
  fake.reset();
  const g = await planAction(ctx, rt, pause, { object: googleOid("g3") });
  fake.fail.google_ads = { status: 503, times: 1 };
  const o2 = await executeAction(ctx, rt, pause, g, { object: googleOid("g3") }, { actionId: "t_5xx" });
  assert.equal(o2.unknown, true);
  assert.equal(fake.callsOf("google_ads").filter((c) => /campaigns:mutate/.test(c.path)).length, 1);
});

test("平台 403：明确失败、下一步去连接；下次计划提醒可能缺权限（不拦）", async () => {
  fake.reset();
  const rt = await runtime();
  const pause = rt.actions.get("pause_campaign")!;
  const args = { object: metaOid("m4") };
  const plan = await planAction(ctx, rt, pause, args);
  fake.fail.meta = { status: 403, times: 1 };
  await assert.rejects(executeAction(ctx, rt, pause, plan, args, { actionId: "t_403" }), (e: any) => e.code === "write_scope_missing" && e.details?.next?.kind === "connect");
  assert.equal(posts("meta").length, 1);
  const again = await planAction(ctx, rt, pause, args);
  assert.deepEqual(again.errors, []);
  assert.ok(again.warnings.some((x) => x.code === "write_scope_missing" && x.next?.kind === "connect"));
});

test("缺写动作：能读不能改，下一步让集成构建助手补上写动作；Agent 拿到的原因带结构化的下一步、没有确认卡", async () => {
  fake.reset();
  const cur = await resource(ctx, metaInt.id, "integration");
  await updateResource(ctx, metaInt.id, cur.name, { ...cur.data, actions: (cur.data.actions as any[]).filter((a) => a.effect !== "write") });
  try {
    const rt = await runtime();
    const plan = await planAction(ctx, rt, rt.actions.get("pause_campaign")!, { object: metaOid("m5") });
    assert.equal(plan.errors[0].code, "write_action_missing");
    assert.deepEqual(plan.errors[0].next, { kind: "add_actions", integrationId: metaInt.id, integration: "meta-ads", name: "Meta Ads", platform: "meta", actions: ["update_campaign_status"], write: true, actionTitle: "暂停广告活动" });
    const agent = await created("agent", "投放助手 2", { prompt: "x", providerId: provider.id, model: "int-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: ACTIONS } });
    script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_m", name: "onto_pause_campaign", args: { object: metaOid("m5") } }] } : { text: "缺写动作" });
    const { sessionId, runId } = await start(agent.id, "停 m5");
    const done = await app.waitRun(runId);
    assert.equal(done.status, "completed", done.error);
    assert.equal(done.actions.length, 0, "没有确认卡");
    const r = resultOf(await messagesOf(sessionId), "c_m");
    assert.equal(r.isError, true);
    assert.match(textOf(r), /能读，不能改/);
    assert.deepEqual(nextsInResult(textOf(r)).map((n) => n.kind), ["add_actions"]);
    assert.equal(posts("meta").length, 0);
    // fix/pause-readonly（r15 第 3、4 项）：下一步带动作的显示名（回答下面「X 现在只能读，还不能暂停广告活动」）；
    // 给模型的原因不再让它自己写「去补」的下一步（回答下面有「开启写权限」按钮），也不要说已经准备好
    assert.equal((nextsInResult(textOf(r))[0] as { actionTitle?: string }).actionTitle, "暂停广告活动");
    assert.doesNotMatch(textOf(r), /同一个对话里就能补/);
    assert.match(textOf(r), /开启写权限/);
    // 批量（首页「准备暂停」、对话里 objects 一次调）：以前跳过原因里没有结构化的下一步，按钮出不来
    script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_b", name: "onto_pause_campaign", args: { objects: [metaOid("m5"), metaOid("m6")] } }] } : { text: "缺写动作" });
    const b = await start(agent.id, "停 m5 和 m6");
    const bd = await app.waitRun(b.runId);
    assert.equal(bd.status, "completed", bd.error);
    assert.equal(bd.actions.length, 0, "批量也没有确认卡");
    const br = resultOf(await messagesOf(b.sessionId), "c_b");
    assert.equal(br.isError, true);
    assert.deepEqual(
      nextsInResult(textOf(br)).map((n) => ({ kind: n.kind, write: (n as { write?: boolean }).write, actionTitle: (n as { actionTitle?: string }).actionTitle })),
      [{ kind: "add_actions", write: true, actionTitle: "暂停广告活动" }],
    );
    assert.equal(posts("meta").length, 0);
  } finally {
    await updateResource(ctx, metaInt.id, cur.name, cur.data);
  }
});

test("记录模式：只计划、不调集成", async () => {
  fake.reset();
  const rt = await runtime();
  const pause = rt.actions.get("pause_campaign")!;
  const args = { object: metaOid("m6") };
  const plan = await planAction(ctx, rt, pause, args);
  const n = (await audits()).length;
  const out = await executeAction(ctx, rt, pause, plan, args, { actionId: "t_rec", record: true });
  assert.equal(out.recorded, true);
  assert.equal(out.plan, plan);
  assert.equal(posts("meta").length, 0);
  assert.equal((await audits()).length, n);
});

test("本体集成动作也记 integration.call（与 Agent / 应用调写动作同一份格式）：成功、平台拒绝都记，来源 via = ontology 带本体动作名与发起方式，参数经脱敏器", async () => {
  fake.reset();
  const rt = await runtime();
  const pause = rt.actions.get("pause_campaign")!;
  // 按这条用例自己调的活动筛（不按条数切片）：前面用例的运行在全量负载下可能晚一点才落审计
  const calls = async (campaign: string) =>
    (await repo(Audit).find({ where: { workspaceId: ws, action: "integration.call", target: metaInt.id }, order: { createdAt: "ASC" } })).map((r) => JSON.parse(r.detail)).filter((d) => d.input?.campaign_id === metaCampaignId(campaign));
  assert.equal((await calls("m7")).length, 0);
  const args = { object: metaOid("m7") };
  const plan = await planAction(ctx, rt, pause, args);
  await executeAction(ctx, rt, pause, plan, args, { actionId: "t_ic", via: "review:rv1" });
  const ok = await calls("m7");
  assert.equal(ok.length, 1);
  assert.equal(ok[0].action, "update_campaign_status");
  assert.equal(ok[0].ok, true);
  assert.equal(ok[0].status, 200);
  assert.equal(ok[0].via, "ontology");
  assert.equal(ok[0].ontologyAction, "pause_campaign");
  assert.equal(ok[0].origin, "review:rv1");
  assert.deepEqual(ok[0].input, { campaign_id: metaCampaignId("m7"), status: "PAUSED" });
  // 平台拒绝（403）：同样记一条，ok = false
  fake.reset();
  const p2 = await planAction(ctx, rt, pause, { object: metaOid("m8") });
  fake.fail.meta = { status: 403, times: 1 };
  await assert.rejects(executeAction(ctx, rt, pause, p2, { object: metaOid("m8") }, { actionId: "t_ic2" }));
  const bad = await calls("m8");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].ok, false);
  assert.equal(bad[0].status, 403);
  assert.equal(bad[0].origin, "agent");
});
