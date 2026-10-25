// 对话式上手端到端（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md）：用假 Meta 走完所有者那条线（A）、
// 被邀请的成员那条线（B）、查看者只走 1、2、4；第一次进来才建「开始使用 Kumi」，用过 Kumi 的人不出现；
// 跳过 / 续做；中途打字照常回答、步骤留着；「负责什么」存成个人记忆的 role；埋点时间。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("onboarding-flow");
await import("../server/assets/hooks");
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
const { Onboarding, OntoRules } = await import("../server/db/entities.ts");
const { WRITE_STEPS, ONBOARDING_NOTE_TYPE } = await import("../shared/onboarding.ts");

// 最近 15 天每天两个活动都有花费（上周、前一周都有数）；「秋季清仓 F」ROAS 最低
const ymd = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c_good", name: "春季上新", status: "ACTIVE" }, { id: "c_bad", name: "秋季清仓 F", status: "ACTIVE" });
for (let d = -15; d <= -1; d++)
  fake.meta.insights.push(
    { campaign_id: "c_good", campaign_name: "春季上新", date_start: ymd(d), date_stop: ymd(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "400" }] },
    { campaign_id: "c_bad", campaign_name: "秋季清仓 F", date_start: ymd(d), date_stop: ymd(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "50" }] },
  );

const p = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-ob", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
model.setScript("kumi-ob", (i) => (/你是 Kumi/.test(i.system) ? { text: "这是回答。" } : { text: "标题" }));

type As = { cookie?: string; headers?: Record<string, string> } | undefined;
const notes = async (sid: string, as?: As) => {
  const d = (await app.request(`/sessions/${sid}`, "GET", undefined, as)).body;
  return (d.messages as any[]).filter((m) => m.data?.customType === ONBOARDING_NOTE_TYPE).map((m) => m.data.details);
};
const view = async (as?: As) => (await app.request("/onboarding", "GET", undefined, as)).body;
const act = async (body: unknown, as?: As) => app.request("/onboarding/act", "POST", body, as);
const until = async (fn: () => Promise<boolean>, what: string) => {
  for (let n = 0; n < 400; n++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail("没等到：" + what);
};
const waitRunAs = async (runId: string, as: As, done = (r: any) => !["running", "awaiting_approval", "queued"].includes(r.status)) => {
  for (let n = 0; n < 600; n++) {
    const r = (await app.request("/runs/" + runId, "GET", undefined, as)).body;
    if (done(r)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.fail("运行没结束");
};

let ownerSession = "";

test("A ① 第一次进来：建「开始使用 Kumi」并问负责什么；再打开不再建", async () => {
  const r = await app.request("/onboarding/start", "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.created, true);
  ownerSession = r.body.sessionId;
  const again = await app.request("/onboarding/start", "POST", {});
  assert.deepEqual(again.body, { sessionId: ownerSession, created: false });
  const s = (await app.request(`/sessions/${ownerSession}`)).body.session;
  assert.equal(s.name, "开始使用 Kumi");
  const ns = await notes(ownerSession);
  assert.equal(ns.length, 1);
  assert.equal(ns[0].step, "role");
  assert.deepEqual(ns[0].roles, ["ads", "ecommerce", "content", "lead"]);
  assert.match(ns[0].text, /你平时主要负责什么/);
  assert.equal((await view()).state.current, "role");
  assert.equal((await view()).state.track, "owner");
});

test("A ① 选「广告投放」：存成个人记忆（类别角色、结构 role），长出界面（孵化，tests/hatch-flow.test.ts）；换个平台后 Kumi 接着问数据在哪里（一键授权的三个平台）", async () => {
  const r = await act({ step: "role", choice: "pick", role: "ads" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state.current, "hatch");
  assert.equal(r.body.state.role, "ads");
  assert.equal((await notes(ownerSession)).at(-1).step, "hatch");
  const h = await act({ step: "hatch", choice: "accept", name: "工作空间", then: "choose" });
  assert.equal(h.status, 200, h.text);
  assert.equal(h.body.state.current, "connect");
  const ns = await notes(ownerSession);
  assert.equal(ns.at(-1).step, "connect");
  assert.equal(ns.at(-1).reply, "换个平台");
  assert.deepEqual(ns.at(-1).platforms, ["meta", "shopify", "ptengine"]);
  assert.match(ns.at(-1).text, /投放的话/);
  const mem = (await app.request("/me/memory")).body.items as any[];
  const role = mem.find((m) => m.structure?.role);
  assert.ok(role, JSON.stringify(mem));
  assert.equal(role.category, "role");
  assert.equal(role.structure.role, "ads");
  assert.equal(role.content, "负责广告投放");
  // 重复点（另一个标签页）：只认当前这一步，不再写
  const dup = await act({ step: "role", choice: "pick", role: "ecommerce" });
  assert.equal(dup.body.state.current, "connect");
  assert.equal((await notes(ownerSession)).length, 3);
});

test("A ② 接 Meta（内置只读模板）：建好草稿集成、进入接入；填好令牌自动发布 → 第一个答案（上周花费 / ROAS / 最拖后腿的活动）与「今天」提醒", async () => {
  const r = await act({ step: "connect", choice: "platform", platform: "meta" });
  assert.equal(r.status, 200, r.text);
  const integ = r.body.connect;
  assert.ok(integ?.integrationId, r.text);
  assert.equal(r.body.state.await.kind, "connect");
  const full = (await app.request(`/resources/${integ.integrationId}`)).body;
  assert.equal(full.data.status, "draft");
  await app.request(`/resources/${integ.integrationId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } });
  const cred = await app.request(`/integrations/${integ.integrationId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) });
  assert.equal(cred.status, 200, cred.text);
  assert.equal(cred.body.autoPublished, true, JSON.stringify(cred.body));
  await until(async () => (await view()).state.current === "today", "接好后到「今天」这一步");
  const ns = await notes(ownerSession);
  const answer = ns.find((n) => n.step === "answer");
  assert.ok(answer, JSON.stringify(ns.map((n) => n.step)));
  assert.equal(answer.connected, "Meta");
  assert.equal(answer.answer.kind, "result", JSON.stringify(answer.answer));
  const labels = answer.answer.kpis.map((k: any) => k.label);
  assert.deepEqual(labels.slice(0, 2), ["花费", "ROAS（平台口径）"]);
  assert.equal(answer.answer.kpis[0].value, 1400, "上周 7 天 × 2 个活动 × 100");
  assert.equal(answer.answer.kpis[2].text, "秋季清仓 F");
  assert.match(answer.text, /最拖后腿的是「秋季清仓 F」/);
  assert.ok(answer.answer.questions.length >= 2);
  const today = ns.at(-1);
  assert.equal(today.step, "today");
  // 在上手会话里接平台：会话不改名，接好后退出接入模式
  await until(async () => !(await app.request(`/sessions/${ownerSession}`)).body.session.build, "接好后退出接入模式，也不留「搭建过」的标记");
  assert.equal((await app.request(`/sessions/${ownerSession}`)).body.session.name, "开始使用 Kumi");
  assert.equal(today.rule.time, "09:00");
  assert.match(today.text, /首页「今天」/);
  assert.match(today.text, /等你处理/);
  await until(async () => !!(await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession })).firstAnswerAt, "记下第一个真实答案的时间");
});

test("中途直接打字：照常回答，上手停在原来那一步；「接着做」把这一步再问一次", async () => {
  const r = await app.request(`/sessions/${ownerSession}/runs`, "POST", { input: "顺便问下，Kumi 能做什么？" });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId);
  assert.equal((await view()).state.current, "today");
  const before = (await notes(ownerSession)).length;
  const res = await app.request("/onboarding/resume", "POST", {});
  assert.equal(res.body.state.current, "today");
  const ns = await notes(ownerSession);
  assert.equal(ns.length, before + 1);
  assert.equal(ns.at(-1).step, "today");
});

test("A ④ 好，每天早上 9:00：替用户说那句话 → 服务端直接出建规则的确认卡（不经模型）→ 确认后建好，接着问要不要叫上同事", async () => {
  const r = await act({ step: "today", choice: "accept", time: "09:00" });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.send, /每天 09:00 检查一次：广告活动的 ROAS（平台口径）跌破 1\.5，就提醒我/);
  const seen = model.bodies.length;
  const run = await app.request(`/sessions/${ownerSession}/runs`, "POST", { input: r.body.send });
  assert.equal(run.status, 201, run.text);
  const waiting = await waitRunAs(run.body.runId, undefined, (x) => x.status === "awaiting_approval" || !["running", "queued"].includes(x.status));
  assert.equal(waiting.status, "awaiting_approval", JSON.stringify(waiting).slice(0, 600));
  const action = waiting.actions.find((a: any) => a.status === "awaiting_approval");
  // 服务端代答的建规则调用（call_ko…，server/onboarding/run-plan.ts），条件按角色定好
  assert.match(action.toolCallId, /^call_ko/);
  assert.equal(action.name, "建自动规则");
  assert.equal(action.args.when.metric.name, "platform_roas");
  assert.equal(action.args.check, "daily@09:00");
  const d = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true });
  assert.equal(d.status, 200, d.text);
  await app.waitRun(run.body.runId);
  await until(async () => (await view()).state.current === "invite", "建好规则后到「叫上同事」");
  assert.equal(await repo(OntoRules).count({ where: { workspaceId: app.workspace } }), 1);
  // 确认后的收尾是固定的一句（不经模型）
  const msgs = (await app.request(`/sessions/${ownerSession}`)).body.messages as any[];
  const last = msgs.filter((m) => m.role === "assistant" && m.runId === run.body.runId).at(-1);
  assert.match(String(last.content), /建好了：每天 09:00 检查/);
  const hit = model.bodies.slice(seen).filter((b: any) => /你是 Kumi/.test(JSON.stringify(b.messages?.[0] ?? "")));
  assert.equal(hit.length, 0, "这一轮没有请求模型回答");
  const ns = await notes(ownerSession);
  assert.equal(ns.at(-1).step, "invite");
});

test("A ⑤ 发出邀请：走完，收一句；之后再打开首页不再出现", async () => {
  const r = await act({ step: "invite", choice: "done" });
  assert.equal(r.body.state.current, null);
  const ns = await notes(ownerSession);
  assert.equal(ns.at(-1).step, "closing");
  assert.equal(ns.at(-1).reply, "邀请同事");
  const row = await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession });
  assert.ok(row.finishedAt);
  assert.equal((await app.request("/onboarding/start", "POST", {})).body.created, false);
});

test("B 被邀请的成员：欢迎写明谁接好了哪些数据 → 选角色 → 团队口径（最多 3 条）+ 试一个（3 个问题）→ 点一个得到答案 → 需要你的时候", async () => {
  const m = await app.addMember("member");
  const r = await app.request("/onboarding/start", "POST", {}, m);
  assert.equal(r.body.created, true, r.text);
  const sid = r.body.sessionId;
  let ns = await notes(sid, m);
  assert.match(ns[0].text, /owner 已经接好了 Meta，你直接问就行/);
  assert.deepEqual(ns[0].roles, ["ads", "ecommerce", "content"], "被邀请的人不列「管团队」");
  const pick = await act({ step: "role", choice: "pick", role: "ads" }, m);
  assert.equal(pick.body.state.current, "try");
  ns = await notes(sid, m);
  const rules = ns.find((n) => n.step === "rules");
  assert.ok(rules.rules.length >= 1 && rules.rules.length <= 3, JSON.stringify(rules));
  assert.match(rules.rules[0], /平台口径/);
  const tryNote = ns.at(-1);
  assert.equal(tryNote.step, "try");
  assert.equal(tryNote.questions.length, 3);
  const ask = await act({ step: "try", choice: "ask", text: tryNote.questions[0] }, m);
  assert.equal(ask.body.send, tryNote.questions[0]);
  // 不是这一步给的问题：拒绝
  assert.equal((await act({ step: "try", choice: "ask", text: "随便一句" }, m)).status, 400);
  const run = await app.request(`/sessions/${sid}/runs`, "POST", { input: ask.body.send }, m);
  assert.equal(run.status, 201, run.text);
  await waitRunAs(run.body.runId, m);
  await until(async () => (await view(m)).state.current === null, "试一个之后走完");
  ns = await notes(sid, m);
  assert.equal(ns.at(-1).step, "needs");
  assert.match(ns.at(-1).text, /等你处理/);
  for (const n of ns) assert.ok(!WRITE_STEPS.includes(n.step), n.step);
  const row = await repo(Onboarding).findOneByOrFail({ sessionId: sid });
  assert.ok(row.firstQuestionAt, "记下第一次提问");
  // 成员接不了数据
  assert.equal((await act({ step: "connect", choice: "platform", platform: "meta" }, m)).body.state.current, null);
});

test("查看者：只走欢迎、团队口径、需要你的时候；没有写操作步骤，也不出「试一个」", async () => {
  const v = await app.addMember("viewer");
  const r = await app.request("/onboarding/start", "POST", {}, v);
  assert.equal(r.body.created, true, r.text);
  const skip = await act({ step: "role", choice: "skip" }, v);
  assert.equal(skip.body.state.current, null);
  const ns = await notes(r.body.sessionId, v);
  assert.deepEqual(ns.map((n) => n.step), ["role", "rules", "needs"]);
  assert.equal(ns[1].reply, "直接开始");
  assert.match(ns[0].text, /你是查看者/);
  // 侧栏「等你处理」只算确认与提问；评审请求走铃铛通知（查看者首页没有「今天」）
  assert.match(ns[2].text, /铃铛/);
  assert.doesNotMatch(ns[2].text, /等你处理/);
});

test("跳过与续做：所有者跳过接数据 → 不出答案，「今天」只讲清楚；看过示例数据后能回到接数据", async () => {
  const w = await app.request("/workspaces", "POST", { name: "跳过的空间" });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  const r = await app.request("/onboarding/start", "POST", {}, as);
  assert.equal(r.body.created, true, r.text);
  const sid = r.body.sessionId;
  await act({ step: "role", choice: "skip" }, as);
  // 「直接开始」也孵化（h 流）：通用模板的确认卡，选「先选数据来源」停在接数据
  await act({ step: "hatch", choice: "accept", name: "跳过的空间", then: "choose" }, as);
  const sample = await act({ step: "connect", choice: "sample" }, as);
  assert.equal(sample.body.state.current, "invite", "示例数据：答案用示例、「今天」只讲清楚，直接到邀请");
  let ns = await notes(sid, as);
  const answer = ns.find((n) => n.step === "answer");
  assert.equal(answer.answer.sample, true);
  assert.equal(answer.reply, "先用示例数据看看");
  assert.ok(ns.some((n) => n.step === "today" && !n.rule));
  assert.equal((await repo(Onboarding).findOneByOrFail({ sessionId: sid })).firstAnswerAt, null, "示例数据不算第一个真实答案");
  // 接上我的数据：回到接数据
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  ns = await notes(sid, as);
  assert.equal(ns.at(-1).step, "connect");
  assert.equal(ns.at(-1).reply, "接上我的数据");
  // 以后再接 → 不出答案
  const later = await act({ step: "connect", choice: "skip" }, as);
  assert.equal(later.body.state.current, "invite");
  ns = await notes(sid, as);
  assert.equal(ns.filter((n) => n.step === "answer").length, 1, "跳过接数据：不再出答案");
  const end = await act({ step: "invite", choice: "skip" }, as);
  assert.equal(end.body.state.current, null);
  assert.equal((await notes(sid, as)).at(-1).reply, "以后再说");
});

test("已经用过 Kumi 的人（自己发起过会话）：不出现上手", async () => {
  const e = await app.addMember("editor");
  const s = await app.request("/sessions", "POST", {}, e);
  assert.equal(s.status, 201, s.text);
  const r = await app.request("/onboarding/start", "POST", {}, e);
  assert.deepEqual(r.body, { sessionId: null, created: false });
  assert.deepEqual(await view(e), { sessionId: null, state: null });
});

test("埋点：所有者第一个真实答案的比例与时长、成员第一天提问的比例", async () => {
  const { onboardingStats } = await import("../server/onboarding/service.ts");
  const s = await onboardingStats();
  assert.equal(s.owners.started, 2);
  assert.equal(s.owners.firstAnswer, 1);
  assert.equal(s.owners.firstAnswerRate, 0.5);
  assert.ok(s.owners.medianMsToFirstAnswer !== null && s.owners.medianMsToFirstAnswer >= 0);
  assert.equal(s.members.started, 2);
  assert.equal(s.members.askedFirstDay, 1);
});

test("「今天」按角色优先：投放的人同等重要时先放异常与规则提醒", async () => {
  const { pickToday, emptyTodayPrefs } = await import("../shared/today.ts");
  const item = (key: string, kind: any, score: number) => ({ key, kind, score, tone: "info", data: {} }) as any;
  const items = [item("s", "stock", 70), item("a", "anomaly", 62), item("p", "pending", 60), item("g", "goal", 76)];
  const plain = pickToday(items, emptyTodayPrefs(), "2026-10-24").map((x) => x.key);
  const ads = pickToday(items, emptyTodayPrefs(), "2026-10-24", 3, ["anomaly", "rule"]).map((x) => x.key);
  assert.deepEqual(plain, ["g", "s", "a"]);
  assert.deepEqual(ads, ["g", "a", "s"]);
  assert.equal(pickToday(items, emptyTodayPrefs(), "2026-10-24", 3, ["anomaly"])[0].score, 76, "返回的分数不变");
});
