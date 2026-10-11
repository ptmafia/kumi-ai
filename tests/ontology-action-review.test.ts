// 主管评审（P1 设计 §3.3；计划 N4）：动作的 review.when 为真时不出本人确认卡、不挂起运行，提交评审；通过后服务端以发起人身份重新检查再执行，
// 结果写回会话、通知发起人。三库都跑。
// - 提交：Solo、免确认名单都不会让它直接执行；会话里那一步是 ontology_action 卡片；审计 ontology.action.review；
// - 通过：只调一次平台，入参是提交时定下的（评审人不能改参数）；审计 via = review:<id> 带评审人、integration.call origin 同样；
// - 退回、过期：不执行，批注写回会话；通过时对象已变：不执行，写原因；
// - 评审人解析：成员（邮箱 / 名字）、role:owner、role:core_maintainer、role:scenario_owner，去掉发起人；为空改为本人强制确认（Solo 也要确认）；
// - 用户不能在卡片上再发起一次评审；评审人不能弃权。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "1000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, insertRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("ontology-action-review");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/action-review.ts");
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
const { Memberships, Audit, Users, Notifications, AssetReviews } = await import("../server/db/entities.ts");
const { addResource, sha } = await import("../server/store.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { planAction } = await import("../server/ontology/actions.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { resolveActionReviewers, reviewRoute } = await import("../server/ontology/action-review.ts");
const { sweepReviews } = await import("../server/engine/reviews.ts");
const { addMember } = await import("./helpers/apps.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const me = ownerRow!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
const login = async (userId: string, role: "viewer" | "member" | "editor", name: string) => {
  await addMember(ws, userId, role);
  await repo(Users).update({ id: userId }, { name });
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { cookie: `kumi_session=tok_${userId}` };
};
const boss = await login("u_boss", "editor", "王主管");

const defs = fake.integrations();
const writes = (p: "meta" | "google_ads") =>
  STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
const metaInt = await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes("meta")] }, defs.meta.secret);
for (const p of ["shopify", "ga4"] as const) await addResource(ctx, "integration", defs[p].name, defs[p].data, defs[p].secret);
await addResource(ctx, "integration", defs.google_ads.name, { ...defs.google_ads.data, actions: [...(defs.google_ads.data.actions as unknown[]), ...writes("google_ads")] }, defs.google_ads.secret);

const ACTIONS = ["pause_campaign", "resume_campaign", "adjust_campaign_budget"];
const REVIEW = { when: "params.daily_budget > 1000", note: "调整后的日预算超过 1,000 时先请主管评审", reviewers: ["u_boss@example.com"] };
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
  def.actions = m.map((a, i) => ({ ...a, integration: [...a.integration!, ...g[i].integration!], ...(a.name === "adjust_campaign_budget" ? { review: REVIEW } : {}) }));
});
seedDouble11(fake);
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000" });

const metaOid = (id: string) => objectId(ws, "campaign", `meta|${metaCampaignId(id)}`);
const runtime = () => loadRuntime(ctx, { ids: [coreId], actions: ACTIONS });
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");
const auditsOf = async (action: string) => (await repo(Audit).find({ where: { workspaceId: ws, action }, order: { createdAt: "ASC" } })).map((r) => ({ target: r.target, ...JSON.parse(r.detail) }));

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rv-model", contextWindow: 32000, maxRetries: 0 }, "k");
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("rv-model", (i) => script(i));
// Solo + 免确认名单：评审也绕不过
const agent = await created("agent", "投放助手", { prompt: "你是投放助手", providerId: provider.id, model: "rv-model", memoryEnabled: false, status: "draft", soloMode: true, autoApprove: ["onto_adjust_campaign_budget"], ontology: { ids: [coreId], actions: ACTIONS } });
async function start(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}
const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`, "GET")).body.messages as any[];
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));
const reviewOfSession = async (sessionId: string) => (await repo(AssetReviews).findOneBy({ workspaceId: ws, sessionId }))!;

/** Agent 调一次「调整日预算」，跑完返回会话、评审单 */
async function submit(campaign: string, budget: number, callId: string) {
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: callId, name: "onto_adjust_campaign_budget", args: { object: metaOid(campaign), params: { daily_budget: budget } } }] } : { text: "已提交王主管评审。" });
  const { sessionId, runId } = await start(`把 ${campaign} 的日预算调到 ${budget}`);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.actions.length, 0, "不出本人确认卡（Solo 与免确认名单也不会直接执行）");
  const review = await reviewOfSession(sessionId);
  assert.ok(review, "提交了评审");
  return { sessionId, review, result: resultOf(await messagesOf(sessionId), callId) };
}
const respond = (reviewId: string, responses: unknown) => app.request(`/reviews/${reviewId}/responses`, "PUT", { responses }, boss);
const lastResultMessage = async (sessionId: string) => (await messagesOf(sessionId)).filter((m) => m.role === "custom" || m.role === "user").map((m) => JSON.stringify(m.data ?? m)).join("\n");

test("提交 → 王主管通过 → 服务端以发起人身份执行（只调一次、入参是提交时的）→ 结果写回会话、通知发起人；审计带 via 与评审人", async () => {
  fake.reset();
  const { sessionId, review, result } = await submit("m1", 1500, "c_b1");
  assert.equal(posts().length, 0, "评审通过前不调平台");
  // 会话里这一步是只读的 ontology_action 卡片
  assert.equal(result.details.kind, "card");
  assert.equal(result.details.card.type, "ontology_action");
  assert.equal(result.details.card.title, "调整日预算「双11 Meta m1」");
  // 对象名单独存（N9a-2）：卡片标题在界面上按界面语言重拼
  assert.equal(result.details.card.data.objectTitle, "双11 Meta m1");
  const data = result.details.card.data;
  assert.deepEqual(data.args, { object: metaOid("m1"), params: { daily_budget: 1500 } });
  assert.deepEqual(data.review.reviewers, [{ id: "u_boss", name: "王主管" }]);
  assert.deepEqual(data.preview.editable, []);
  assert.equal(data.preview.data.ontologyAction.integration.platform, "meta");
  const out = jsonOf(textOf(result));
  assert.equal(out.submitted, true);
  assert.deepEqual(out.reviewers, ["王主管"]);
  assert.equal(review.stepId, "c_b1");
  assert.equal(review.continueOnClose, false);
  const sub = (await auditsOf("ontology.action.review")).at(-1)!;
  assert.equal(sub.phase, "submit");
  assert.equal(sub.reviewId, review.id);
  // 会话状态条看得到
  const bar = (await app.request(`/sessions/${sessionId}/reviews`)).body.reviews;
  assert.equal(bar[0].stepId, "c_b1");
  // 评审人不能弃权；回应里夹带的参数不起作用
  assert.equal((await respond(review.id, [{ itemId: "", verdict: "abstain" }])).status, 400);
  const r = await respond(review.id, [{ itemId: "", verdict: "approve", comment: "可以", params: { daily_budget: 99999 } }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, "closed", "第一位评审人给出结论就结束");
  assert.equal(r.body.summary.outcome.status, "done");
  const calls = posts();
  assert.equal(calls.length, 1, "只调一次");
  assert.deepEqual(calls[0].body, { daily_budget: 150000 });
  const a = (await auditsOf("ontology.action")).at(-1)!;
  assert.equal(a.via, `review:${review.id}`);
  assert.equal(a.target, metaOid("m1"));
  assert.deepEqual(a.reviewers, ["王主管"]);
  assert.equal(a.integration.status, 200);
  const ic = (await auditsOf("integration.call")).filter((x) => x.target === metaInt.id).at(-1)!;
  assert.equal(ic.origin, `review:${review.id}`);
  // 写回会话：一行结论 + 执行结果
  const text = await lastResultMessage(sessionId);
  assert.match(text, /评审通过了，已执行：调整日预算「双11 Meta m1」/);
  const n = await repo(Notifications).findOne({ where: { workspaceId: ws, userId: me, kind: "review_closed", assetId: review.id } });
  assert.equal(JSON.parse(n!.data).outcome, "done");
});

test("退回：不执行，批注写回会话；用户不能在这张卡片上再发起一次评审", async () => {
  fake.reset();
  const { sessionId, review } = await submit("m2", 1200, "c_b2");
  // 卡片上再发起评审（通过会执行）：不允许
  const again = await app.request("/reviews", "POST", { sessionId, stepId: "c_b2", reviewers: [{ userId: "u_boss" }] });
  assert.equal(again.status, 400, again.text);
  const r = await respond(review.id, [{ itemId: "", verdict: "reject", comment: "预算先别动" }]);
  assert.equal(r.body.summary.outcome.status, "rejected");
  assert.equal(posts().length, 0);
  const text = await lastResultMessage(sessionId);
  assert.match(text, /评审人退回了，这次没有执行/);
  assert.match(text, /预算先别动/);
});

test("过期按退回：不执行", async () => {
  fake.reset();
  const { review } = await submit("m3", 1300, "c_b3");
  await repo(AssetReviews).update({ id: review.id }, { dueAt: Date.now() - 1000 });
  await sweepReviews();
  const row = await repo(AssetReviews).findOneBy({ id: review.id });
  assert.equal(JSON.parse(row!.summary!).outcome.status, "rejected");
  assert.equal(posts().length, 0);
});

test("通过时对象已经变了（平台上的日预算被改过）：不执行，写原因", async () => {
  fake.reset();
  const { sessionId, review } = await submit("m4", 1400, "c_b4");
  fake.meta.campaigns.find((c) => c.id === metaCampaignId("m4"))!.daily_budget = "70000";
  const r = await respond(review.id, [{ itemId: "", verdict: "approve" }]);
  assert.equal(r.body.summary.outcome.status, "skipped");
  assert.equal(posts().length, 0);
  assert.match(await lastResultMessage(sessionId), /在评审期间变了，这次没有执行/);
});

test("评审人解析：成员（邮箱 / 名字）、三种角色，去掉发起人；为空时改为本人强制确认（Solo、免确认名单也要确认）", async () => {
  const rt = await runtime();
  const a = rt.actions.get("adjust_campaign_budget")!;
  assert.deepEqual(await resolveActionReviewers(ctx, a, ["u_boss@example.com"]), [{ id: "u_boss", name: "王主管" }]);
  assert.deepEqual(await resolveActionReviewers(ctx, a, ["王主管"]), [{ id: "u_boss", name: "王主管" }]);
  // 发起人是所有者：role:owner、role:core_maintainer、role:scenario_owner 都只解析出自己 → 去掉后为空
  assert.deepEqual(await resolveActionReviewers(ctx, a, ["role:owner", "role:core_maintainer", "role:scenario_owner"]), []);
  // 王主管发起：所有者（公共本体的管理者、公共本体的所有者）是评审人
  const bossCtx = { workspaceId: ws, userId: "u_boss", role: "editor" as const };
  assert.deepEqual((await resolveActionReviewers(bossCtx, a, ["role:owner"])).map((x) => x.id), [me]);
  assert.deepEqual((await resolveActionReviewers(bossCtx, a, ["role:core_maintainer"])).map((x) => x.id), [me]);
  assert.deepEqual((await resolveActionReviewers(bossCtx, a, ["role:scenario_owner", "u_boss"])).map((x) => x.id), [me]);
  // 没有别的评审人：本人确认
  const plan = await planAction(ctx, rt, { ...a, review: { ...REVIEW, reviewers: ["role:owner"] } }, { object: metaOid("m5"), params: { daily_budget: 1100 } });
  assert.deepEqual(await reviewRoute(ctx, { ...a, review: { ...REVIEW, reviewers: ["role:owner"] } }, plan), { self: REVIEW.note });
  // 不到门槛：不评审
  const small = await planAction(ctx, rt, a, { object: metaOid("m5"), params: { daily_budget: 550 } });
  assert.equal(small.review, undefined);
  assert.equal(await reviewRoute(ctx, a, small), null);
});

test("发起人就是唯一的评审人：不提交评审，改为本人强制确认——Solo、免确认名单也出确认卡，卡上写「没有别的评审人，改为请你确认」", async () => {
  fake.reset();
  const { AssetGrants } = await import("../server/db/entities.ts");
  await repo(AssetGrants).insert({ assetId: coreId, userId: "u_boss", permission: "edit", grantedBy: me, createdAt: Date.now() });
  await app.request(`/assets/${agent.id}/sharing`, "PUT", { visibility: "edit" });
  script = (i) => (i.toolResults.length === 0 ? { calls: [{ id: "c_self", name: "onto_adjust_campaign_budget", args: { object: metaOid("m6"), params: { daily_budget: 1600 } } }] } : { text: "好" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id }, boss);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "调到 1600" }, boss);
  assert.equal(r.status, 201, r.text);
  const waitAs = async (done: (x: any) => boolean) => {
    for (let n = 0; n < 600; n++) {
      const x = await app.request(`/runs/${r.body.runId}`, "GET", undefined, boss);
      if (done(x.body)) return x.body;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error("运行没有到达预期状态");
  };
  const w = await waitAs((x) => x.status === "awaiting_approval" || x.status !== "running");
  assert.equal(w.status, "awaiting_approval");
  assert.equal(w.actions[0].preview.data.ontologyAction.selfReview, REVIEW.note);
  assert.equal(await repo(AssetReviews).findOneBy({ workspaceId: ws, sessionId: s.body.id }), null, "没有提交评审");
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true }, boss);
  assert.equal((await waitAs((x) => !["running", "awaiting_approval"].includes(x.status))).status, "completed");
  assert.equal(posts().length, 1);
});

test("定义：动作加 review 归「必须评审」；review.when 按表达式检查、角色写错报错；评审的句子三语", async () => {
  const { coreDef, mut } = await import("./helpers/ontology-defs.ts");
  const { diffDefs } = await import("../shared/ontology/diff.ts");
  const { classifyChange } = await import("../shared/ontology/classify.ts");
  const { validateDef } = await import("../shared/ontology/validate.ts");
  const { lintExpr } = await import("../shared/ontology/expr.ts");
  const { reviewSentence, reviewerLabel } = await import("../shared/ontology/action-readable.ts");
  const pub = coreDef();
  const withReview = (r: unknown) => mut(pub, (d) => ((d.actions[0] as any).review = r));
  for (const c of diffDefs(pub, withReview({ when: "true", note: "先请主管评审", reviewers: ["role:core_maintainer"] }))) assert.equal(classifyChange(c, pub, "core"), "review");
  const codes = (r: unknown) => validateDef(withReview(r), { layer: "core", slug: "core", checkExpr: lintExpr as never }).map((i) => `${i.code}@${i.path}`);
  assert.deepEqual(codes({ when: "params.amount > 10000", note: "超过 1 万先请主管评审", reviewers: ["boss@example.com", "role:owner"] }), []);
  assert.ok(codes({ when: "nope >", note: "x", reviewers: ["role:owner"] }).some((c) => c.startsWith("expr@actions.create_initiative.review.when")));
  assert.ok(codes({ when: "true", note: "x", reviewers: ["role:boss"] }).includes("action_reviewer@actions.create_initiative.review.reviewers"));
  assert.equal(reviewSentence("超过 1 万先请主管评审", ["王主管", reviewerLabel("role:owner", "zh")], "zh"), "超过 1 万先请主管评审（评审人：王主管、工作空间所有者）");
  assert.equal(reviewSentence("Over 10k needs review", [reviewerLabel("role:core_maintainer", "en")], "en"), "Over 10k needs review (reviewers: shared ontology managers)");
  assert.equal(reviewSentence("x", [reviewerLabel("role:scenario_owner", "ja")], "ja"), "x（レビュアー：シナリオのオーナー）");
});
