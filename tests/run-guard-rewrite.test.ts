/**
 * 运行保护补一轮之后，界面上不出现两段一样的回答（门槛 H01-3：结论那段重复了一遍）：
 *   - 要求「重写整段回答」的提醒（绝对化用语 copyRule、多口径数字没跟对口径 grounding）：重写后的回答替换被重写的那一条——
 *     会话详情里不再有被替换的回答，运行中发 message_hidden { id } 让界面当场去掉它；
 *   - 只请模型补调用的提醒（说要出卡片却没调 intent、调用没送达 swallowed）：提醒里写明前面的文字用户已经看到了，不要重复。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { TOOL_REMINDERS } from "../shared/run-guard.ts";

await setupTestDb("run-guard-rewrite");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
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
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("rw-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rw-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "文案助手", { prompt: "你是一名营销文案助手。", providerId: provider.id, model: "rw-model", memoryEnabled: false });
assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);

const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));

test("绝对化用语补一轮重写：会话里只留重写后的回答，运行中发 message_hidden 去掉被重写的那条", async () => {
  let turn = 0;
  script = () => (++turn === 1 ? { text: "双 11 返场，全网最低价等你来。" } : { text: "双 11 返场，老客专享价等你来。" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "写一条推送" });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId);
  assert.equal(turn, 2, "补了一轮");
  const detail = await app.request(`/sessions/${s.body.id}`);
  const answers = detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf);
  assert.deepEqual(answers, ["双 11 返场，老客专享价等你来。"]);
  const saved = (await eventsOfRun(r.body.runId, "message_saved")).map((e: any) => JSON.parse(e.data));
  const first = saved.find((m: any) => m.role === "assistant" && /全网最低/.test(textOf(m)));
  assert.ok(first, "被重写的回答运行中照常发过 message_saved");
  const hidden = (await eventsOfRun(r.body.runId, "message_hidden")).map((e: any) => JSON.parse(e.data));
  assert.deepEqual(hidden, [{ id: first.id }]);
});

test("没有补提醒的回答照常保留（不误删）", async () => {
  script = () => ({ text: "双 11 返场，老客专享价等你来。" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "写一条推送" });
  await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.deepEqual(detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf), ["双 11 返场，老客专享价等你来。"]);
  assert.deepEqual(await eventsOfRun(r.body.runId, "message_hidden"), []);
});

test("只补调用的提醒（intent / swallowed）写明前面的文字用户已经看到、不要重复（三语）", () => {
  for (const kind of ["intent", "swallowed"] as const) {
    assert.match(TOOL_REMINDERS[kind].zh, /已经看到/, kind);
    assert.match(TOOL_REMINDERS[kind].zh, /不要(再)?重复/, kind);
    assert.match(TOOL_REMINDERS[kind].en, /already (seen|saw)/i, kind);
    assert.match(TOOL_REMINDERS[kind].ja, /繰り返さない/, kind);
  }
});

test("界面：收到 message_hidden 就从消息列表里去掉那条（运行中当场生效）", async () => {
  const { initialLive, liveReducer } = await import("../src/features/conversation/runState.ts");
  let s = initialLive([], null);
  s = liveReducer(s, { type: "sent", runId: "run_1", input: "写一条推送" });
  const ev = (id: number, type: string, data: unknown) => liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type, data, createdAt: id } as any });
  s = ev(1, "message_saved", { id: "11", role: "assistant", content: "全网最低价" });
  s = ev(2, "message_saved", { id: "12", role: "assistant", content: "老客专享价" });
  s = ev(3, "message_hidden", { id: "11" });
  assert.deepEqual(s.messages.map((m) => m.id), ["12"]);
});

test("show_card 的说明：结论只写一遍——调用卡片之前写过结论，卡片之后不再重复（门槛 H01-3）", async () => {
  const { showCardTool } = await import("../server/engine/cards/show-card.ts");
  assert.match(showCardTool().description, /结论只写一遍/);
  assert.match(showCardTool().description, /卡片之后不要再重复/);
});

test("回答分在卡片前后两段（先写结论、出卡片、再补一段）时被要求重写：整段回答的文字都换成重写后的，卡片照旧保留（门槛复跑 ds H01-3）", async () => {
  let turn = 0;
  const card = { type: "checklist", title: "要点", data: { items: [{ id: "a", text: "要点一" }] } };
  script = () => {
    turn++;
    if (turn === 1) return { text: "结论 A：整体是赚的。", calls: [{ id: "call_card1", name: "show_card", args: card }] };
    if (turn === 2) return { text: "下一步：全网最低价冲一波。" };
    return { text: "结论 B：整体是赚的，下一步加预算。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "整体怎么样" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 3);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const assistants = detail.body.messages.filter((m: any) => m.role === "assistant");
  assert.deepEqual(assistants.map(textOf).filter(Boolean), ["结论 B：整体是赚的，下一步加预算。"], "只剩重写后的文字");
  assert.ok(assistants.some((m: any) => (m.data?.content ?? []).some((b: any) => b.type === "toolCall" && b.name === "show_card")), "出卡片的那条还在（卡片照旧显示）");
  assert.ok(detail.body.messages.some((m: any) => m.role === "toolResult"), "卡片结果还在");
  const hidden = (await eventsOfRun(r.body.runId, "message_hidden")).map((e: any) => JSON.parse(e.data));
  assert.equal(hidden.length, 2);
  assert.deepEqual(hidden.map((h: any) => !!h.textOnly), [true, false], "带调用的那条只去掉文字");
});

test("界面：message_hidden 带 textOnly 时只去掉那条的文字，调用（卡片）保留", async () => {
  const { initialLive, liveReducer } = await import("../src/features/conversation/runState.ts");
  let s = initialLive([], null);
  s = liveReducer(s, { type: "sent", runId: "run_1", input: "整体怎么样" });
  const ev = (id: number, type: string, data: unknown) => liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type, data, createdAt: id } as any });
  s = ev(1, "message_saved", { id: "11", role: "assistant", content: "结论 A", data: { role: "assistant", content: [{ type: "text", text: "结论 A" }, { type: "toolCall", id: "c1", name: "show_card", arguments: {} }] } });
  s = ev(2, "message_hidden", { id: "11", textOnly: true });
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].content, "");
  assert.deepEqual((s.messages[0] as any).data.content.map((b: any) => b.type), ["toolCall"]);
});
