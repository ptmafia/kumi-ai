/**
 * ask_user（spec §3.3、§13.2）：提问 → 回答 → 模型拿到值；跳过；超时按假设继续；取消运行解除等待；崩溃重放不重复问；
 * 子 Agent 的提问转发到顶层；会话没有编辑权限的人回答 403；回答不合规 400 带逐字段错误；重复回答 409；
 * 可用性：Solo、API Key 运行没有 ask_user，系统提示词带「按合理假设继续」；评估运行是记录模式；关了交互卡片没有。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, updateRows, findRow, findRows, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ask-user");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { repo } = await import("../server/db/data-source.ts");
const { Events, AssetAgents, Assets } = await import("../server/db/entities.ts");
const { sha } = await import("../server/store");
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ask-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agentOf = (name: string, over: Record<string, unknown> = {}) => created("agent", name, { prompt: "你帮用户做活动策划", providerId: provider.id, model: "ask-model", memoryEnabled: false, status: "draft", ...over });
const agent = await agentOf("策划");

const form = {
  type: "object",
  properties: {
    goal: { type: "string", title: "目标", oneOf: [{ const: "acquire", title: "拉新" }, { const: "convert", title: "转化" }], "x-kumi-widget": "choice" },
    budget: { type: "number", title: "预算", minimum: 1000, "x-kumi-unit": "currency:CNY", default: 50000 },
    channels: { type: "array", title: "渠道", items: { enum: ["meta", "google", "email"] }, minItems: 1 },
  },
  required: ["goal", "budget"],
};
const ask = { title: "这次活动更看重什么？", description: "决定预算怎么分", form };
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("ask-model", (i) => script(i));
const asking = (id = "call_ask") => (i: ScriptInput) => (i.toolResults.length ? { text: "收到：" + i.toolResults.at(-1)!.content } : { calls: [{ id, name: "ask_user", args: ask }] });

async function start(agentId = agent.id, input = "帮我做个双十一活动") {
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}
const pendingQuestion = async (runId: string) => {
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.ok(act, "有一条 kind=question 的记录");
  return act;
};
const lastToolText = () => {
  const m = model.bodies.at(-1).messages.filter((x: any) => x.role === "tool").at(-1);
  return typeof m.content === "string" ? m.content : m.content.map((c: any) => c.text).join("");
};

test("提问 → 回答：模型拿到值；details 记下回答；事件、审计都在", async () => {
  script = asking();
  const { runId, sessionId } = await start();
  const act = await pendingQuestion(runId);
  assert.equal(act.status, "awaiting_input");
  assert.equal(act.args.title, "这次活动更看重什么？");
  const ev = (await repo(Events).find({ where: { runId, type: "input_required" } })).map((e) => JSON.parse(e.data));
  assert.equal(ev[0].actionId, act.id);
  assert.deepEqual(ev[0].form.required, ["goal", "budget"]);

  const bad = await app.request(`/actions/${act.id}/answer`, "POST", { values: { goal: "nope", budget: 10 } });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.goal && bad.body.fields.budget, JSON.stringify(bad.body));

  const ok = await app.request(`/actions/${act.id}/answer`, "POST", { values: { goal: "convert", budget: "80,000", channels: ["meta", "email"] } });
  assert.equal(ok.status, 200, ok.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.match(lastToolText(), /\{"answered":true,"values":\{"goal":"convert","budget":80000,"channels":\["meta","email"\]\}\}/);
  const again = await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true });
  assert.equal(again.status, 409);
  const detail = await app.request(`/sessions/${sessionId}`);
  const tr = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_ask");
  assert.equal(tr.data.details.kind, "question");
  assert.equal(tr.data.details.status, "answered");
  assert.deepEqual(tr.data.details.values, { goal: "convert", budget: 80000, channels: ["meta", "email"] });
  assert.equal((await findRow("actions", { id: act.id })).status, "answered");
  assert.equal((await findRows("audit", { action: "question.answer" })).length, 1);
  assert.equal((await repo(Events).find({ where: { runId, type: "input_answered" } })).length, 1);
});

test("跳过：不是工具错误，模型拿到 reason=skipped 与按假设继续的说明", async () => {
  script = asking();
  const { runId } = await start();
  const act = await pendingQuestion(runId);
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true })).status, 200);
  await app.waitRun(runId);
  assert.match(lastToolText(), /"answered":false,"reason":"skipped"/);
  assert.match(lastToolText(), /按最合理的假设继续/);
});

test("超时：落 expired，模型按假设继续（不是拒绝）", async () => {
  const quick = await agentOf("快超时");
  const row = await repo(Assets).findOneBy({ id: quick.id });
  const detail = await repo(AssetAgents).findOneBy({ id: row!.locatorId! });
  await repo(AssetAgents).update({ id: detail!.id }, { config: JSON.stringify({ ...JSON.parse(detail!.config), approvalTimeoutSeconds: 0.3 }) });
  script = asking();
  const { runId } = await start(quick.id);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  assert.equal(done.actions[0].status, "expired");
  assert.match(lastToolText(), /"reason":"timeout"/);
});

test("取消运行解除等待：问题落 expired，运行结束", async () => {
  script = asking();
  const { runId } = await start();
  const act = await pendingQuestion(runId);
  assert.equal((await app.request(`/runs/${runId}/cancel`, "POST")).status, 200);
  const done = await app.waitRun(runId);
  assert.notEqual(done.status, "awaiting_approval");
  assert.equal((await findRow("actions", { id: act.id })).status, "expired");
});

test("查看者不能回答（403）", async () => {
  script = asking();
  const { runId } = await start();
  const act = await pendingQuestion(runId);
  const { addMember } = await import("./helpers/apps.ts");
  await addMember(app.workspace, "u_viewer_ask", "viewer");
  await insertRow("auth_sessions", { token: sha("tok_viewer_ask"), userId: "u_viewer_ask", expiresAt: Date.now() + 3600_000 });
  const r = await app.request(`/actions/${act.id}/answer`, "POST", { values: { goal: "acquire", budget: 2000 } }, { cookie: "kumi_session=tok_viewer_ask" });
  assert.ok([403, 404].includes(r.status), r.text);
  await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true });
  await app.waitRun(runId);
});

test("另一个实例写下的回答：本进程在轮询里拿到（不靠进程内唤醒）", async () => {
  script = asking();
  const { runId } = await start();
  const act = await pendingQuestion(runId);
  await updateRows("actions", { id: act.id }, { status: "answered", answer: JSON.stringify({ goal: "acquire", budget: 3000 }), decidedBy: "u_elsewhere", updatedAt: Date.now() });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed");
  assert.match(lastToolText(), /"goal":"acquire","budget":3000/);
});

test("崩溃重放：已经回答过的问题直接返回答案，不重复问", async () => {
  const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
  const { computeActionId } = await import("../server/engine/approval.ts");
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const runId = "run_ask_replay";
  await insertRow("runs", { id: runId, workspaceId: app.workspace, sessionId: s.body.id, status: "running", mode: "live", snapshot: "{}", createdAt: Date.now() });
  const id = computeActionId(runId, "call_r", "ask_user", ask);
  await insertRow("actions", { id, workspaceId: app.workspace, runId, toolCallId: "call_r", name: ask.title, args: "{}", status: "answered", answer: JSON.stringify({ goal: "convert", budget: 9999 }), result: null, kind: "question", decidedBy: "u", createdAt: Date.now(), updatedAt: Date.now() });
  const userId = (await app.request("/bootstrap")).body.user.id;
  const tc: any = { ctx: { workspaceId: app.workspace, userId, role: "owner" }, agentId: agent.id, runId, sessionId: s.body.id, labels: new Map() };
  const out = await askUserTool().execute("call_r", ask as any, () => {}, tc, {} as any, {} as any);
  assert.equal((out.content[0] as any).text, JSON.stringify({ answered: true, values: { goal: "convert", budget: 9999 } }));
  assert.equal((await repo(Events).find({ where: { runId, type: "input_required" } })).length, 0, "没有再问一次");
});

test("子 Agent 的提问转发到顶层运行（名字加子 Agent 前缀），在顶层回答", async () => {
  const child = await agentOf("调研员");
  const parent = await agentOf("总策划", { subAgentIds: [child.id] });
  script = (i) => {
    if (i.lastUser.includes("[sub]")) return i.toolResults.length ? { text: "子 Agent 收到回答" } : { calls: [{ id: "call_sub_ask", name: "ask_user", args: ask }] };
    return i.toolResults.length ? { text: "完成" } : { calls: [{ id: "call_delegate", name: "call_agent", args: { name: "调研员", input: "[sub] 去问问用户" } }] };
  };
  const { runId } = await start(parent.id);
  let ev: any;
  for (let n = 0; n < 200 && !ev; n++) {
    ev = (await repo(Events).find({ where: { runId, type: "input_required" } })).map((e) => JSON.parse(e.data))[0];
    if (!ev) await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(ev, "顶层运行收到了 input_required");
  assert.equal(ev.name, "调研员 · 这次活动更看重什么？");
  assert.equal((await app.request(`/actions/${ev.actionId}/answer`, "POST", { values: { goal: "acquire", budget: 5000 } })).status, 200);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
});

test("可用性：Solo 与 API Key 运行没有 ask_user，系统提示词写明按假设继续；评估运行是记录模式；关了交互卡片没有", async () => {
  const solo = await agentOf("独立跑", { soloMode: true });
  script = () => ({ text: "好" });
  await app.waitRun((await start(solo.id)).runId);
  const soloBody = model.bodies.at(-1);
  assert.ok(!soloBody.tools?.some((t: any) => t.function.name === "ask_user"));
  assert.match(soloBody.messages[0].content, /做出合理假设/);
  const off = await agentOf("不用卡片", { interactiveUi: false });
  await app.waitRun((await start(off.id)).runId);
  assert.ok(!model.bodies.at(-1).tools?.some((t: any) => t.function.name === "ask_user"));
  await app.waitRun((await start()).runId);
  assert.ok(model.bodies.at(-1).tools.some((t: any) => t.function.name === "ask_user"));

  const { uiAvailability, NO_ONE_TO_ANSWER_PROMPT } = await import("../server/engine/interactive.ts");
  const { Sessions } = await import("../server/db/entities.ts");
  const s = (await app.request("/sessions", "POST", { agentId: agent.id })).body;
  const ctx = { workspaceId: app.workspace, userId: "u", role: "owner" as const };
  const tc = { ctx, sessionId: s.id, agentId: agent.id };
  assert.deepEqual(await uiAvailability({ ...tc, ctx: { ...ctx, apiKeyId: "k" } }, { interactiveUi: true }), { showCard: false, askUser: "off", noOneToAnswer: true });
  await repo(Sessions).update({ id: s.id }, { kind: "eval" });
  assert.equal((await uiAvailability(tc, { interactiveUi: true })).askUser, "record");
  await repo(Sessions).update({ id: s.id }, { kind: "conversation", approvalMode: "solo" });
  assert.deepEqual(await uiAvailability(tc, { interactiveUi: true }), { showCard: true, askUser: "off", noOneToAnswer: true });
  await repo(Sessions).update({ id: s.id }, { approvalMode: "ask" });
  assert.equal((await uiAvailability(tc, { interactiveUi: true, soloMode: true })).askUser, "on", "会话的确认方式优先于 Agent 的 Solo");
  assert.match(NO_ONE_TO_ANSWER_PROMPT, /我做的假设/);

  // 评估运行：工具存在，调用立即返回 reason=eval，不等人
  await repo(Sessions).update({ id: s.id }, { kind: "eval", approvalMode: null });
  script = asking("call_eval_ask");
  const r = await app.request(`/sessions/${s.id}/runs`, "POST", { input: "评估用例" });
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed");
  assert.match(lastToolText(), /"reason":"eval"/);
  assert.equal(done.actions.length, 0, "记录模式不写待回答的记录");
});

test("API Key 发起的运行：系统提示词有「没有人能回答问题」一段", async () => {
  const key = await app.request("/api-keys", "POST", { name: "ext", role: "editor" });
  assert.ok([200, 201].includes(key.status), key.text);
  script = () => ({ text: "好" });
  const r = await fetch(app.base + `/api/agents/${agent.id}/runs`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.body.key}` }, body: JSON.stringify({ input: "外部调用" }) });
  const text = await r.text();
  assert.equal(r.status, 201, text);
  const { runId } = JSON.parse(text);
  await app.waitRun(runId);
  const body = model.bodies.at(-1);
  assert.match(body.messages[0].content, /没有人能回答问题/);
  assert.ok(!body.tools?.some((t: any) => t.function.name === "ask_user" || t.function.name === "show_card"));
});

test("等提问卡时在输入框里说了新要求（复测 P1-2）：卡片收掉、记成「在输入框里回复了」，模型拿到这句话并读到这条插话，不用先点跳过", async () => {
  // 第一次请求提问；拿到工具结果后，再看到插话就按插话回答
  script = (i) => (i.toolResults.length ? { text: "收到：" + i.toolResults.at(-1)!.content + " | 最后一条用户消息：" + i.lastUser } : { calls: [{ id: "call_ask_reply", name: "ask_user", args: ask }] });
  const { runId, sessionId } = await start();
  const act = await pendingQuestion(runId);
  const steer = await app.request(`/runs/${runId}/steer`, "POST", { input: "不要改之前那个场景，新开一个", mode: "steer" });
  assert.equal(steer.status, 200, steer.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const row = await findRow("actions", { id: act.id });
  assert.equal(row.status, "skipped");
  assert.deepEqual(JSON.parse(row.answer), { $reply: "不要改之前那个场景，新开一个" });
  const sent = model.bodies.map((b: any) => JSON.stringify(b.messages)).join("\n");
  assert.match(sent, /"reason\\":\\"replied\\"/, "工具结果写明用户在输入框里回复了");
  assert.match(sent, /不要改之前那个场景，新开一个/, "模型读到了这条插话");
  const detail = await app.request(`/sessions/${sessionId}`);
  const tr = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_ask_reply");
  assert.equal(tr.data.details.replied, true, "卡片显示「你在输入框里回复了」");
  assert.equal((await repo(Events).find({ where: { runId, type: "input_answered" } })).length, 1);
});
