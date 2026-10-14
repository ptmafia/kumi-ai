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
