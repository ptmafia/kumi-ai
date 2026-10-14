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

// 运行保护要求重发卡片（show_card 结果：数字没有出处 / 指标口径不一致）时，重发前紧邻的过程话（「我把卡片里的数字改成引用结果，重新发一次」）
// 不显示：卡片会替换旧的，这句话对用户没有信息，还会顶掉第一句结论（门槛 H01-2 sonnet：评判 0.3）。只藏「全部分句都是过程话」的那段文字，
// 带结论、带数字说明的照常显示；卡片照旧。
test("过程话判定：重发 / 稍等 / 我先… 这类分句全是过程话才算；夹着结论的不算（三语）", async () => {
  const { isProcessNarration } = await import("../shared/run-guard.ts");
  for (const t of ["我把卡片里的数字改成引用取数结果，重新发一次。", "上一张卡片里的数字是我手填的，没有引用取数结果。我换成引用结果的版本重发。", "稍等，我重新出一下卡片。", "Let me resend the card with the referenced values.", "カードの数字を差し替えて再送します。"]) assert.equal(isProcessNarration(t), true, t);
  for (const t of ["618 整体是赚的，我重新发一下卡片。", "整体 ROAS（平台口径）2.34，我把卡片改成引用结果。", "618 整体是赚的：ROAS（平台口径）2.34，花费 226,800 元。", "", "Overall it was profitable; let me resend the card."]) assert.equal(isProcessNarration(t), false, t);
});

test("运行保护要求重发卡片：重发前那句过程话不显示（会话详情 + 运行中 message_hidden textOnly），卡片与之后的结论照旧", async () => {
  let turn = 0;
  const card = { type: "table", title: "618 各平台", data: { columns: [{ key: "p", label: "平台", type: "text" }, { key: "roas", label: "ROAS", type: "number" }], rows: [{ p: "Meta", roas: 2.26 }] } };
  script = () => {
    turn++;
    if (turn === 1) return { text: "", calls: [{ id: "call_c1", name: "show_card", args: card }] };
    if (turn === 2) return { text: "我把卡片里的数字改成引用取数结果，重新发一次。", calls: [{ id: "call_c2", name: "show_card", args: card }] };
    return { text: "618 整体是赚的。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "618 投得怎么样" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 3);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const assistants = detail.body.messages.filter((m: any) => m.role === "assistant");
  assert.deepEqual(assistants.map(textOf).filter(Boolean), ["618 整体是赚的。"]);
  assert.equal(assistants.filter((m: any) => (m.data?.content ?? []).some((b: any) => b.type === "toolCall" && b.name === "show_card")).length, 2, "两次出卡片的调用都还在");
  const saved = (await eventsOfRun(r.body.runId, "message_saved")).map((e: any) => JSON.parse(e.data));
  const narr = saved.find((m: any) => m.role === "assistant" && /重新发一次/.test(textOf(m)));
  assert.ok(narr);
  const hidden = (await eventsOfRun(r.body.runId, "message_hidden")).map((e: any) => JSON.parse(e.data));
  assert.deepEqual(hidden, [{ id: narr.id, textOnly: true }]);
});

test("重发卡片那条带结论（不全是过程话）、或卡片没被要求重发：文字照常显示", async () => {
  let turn = 0;
  const bad = { type: "table", title: "618 各平台", data: { columns: [{ key: "p", label: "平台", type: "text" }, { key: "roas", label: "ROAS", type: "number" }], rows: [{ p: "Meta", roas: 2.26 }] } };
  const plain = { type: "checklist", title: "要点", data: { items: [{ id: "a", text: "要点一" }] } };
  script = () => {
    turn++;
    if (turn === 1) return { text: "", calls: [{ id: "call_d1", name: "show_card", args: bad }] };
    if (turn === 2) return { text: "618 整体是赚的，我重新发一下卡片。", calls: [{ id: "call_d2", name: "show_card", args: bad }] };
    return { text: "就这些。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "618 投得怎么样" });
  await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.deepEqual(detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf).filter(Boolean), ["618 整体是赚的，我重新发一下卡片。", "就这些。"]);
  assert.deepEqual(await eventsOfRun(r.body.runId, "message_hidden"), []);
  // 前一张卡片没要求重发（没有要核对的数字）：再出一张卡片前的过程话不归这条规则管
  turn = 0;
  script = () => {
    turn++;
    if (turn === 1) return { text: "", calls: [{ id: "call_e1", name: "show_card", args: plain }] };
    if (turn === 2) return { text: "稍等，我再出一张卡片。", calls: [{ id: "call_e2", name: "show_card", args: { ...plain, title: "要点二" } }] };
    return { text: "就这些。" };
  };
  const s2 = await app.request("/sessions", "POST", { agentId: agent.id });
  const r2 = await app.request(`/sessions/${s2.body.id}/runs`, "POST", { input: "列要点" });
  await app.waitRun(r2.body.runId);
  assert.deepEqual(await eventsOfRun(r2.body.runId, "message_hidden"), []);
});

test("show_card 要求重发时写明：这一次只调用 show_card、不写正文", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../server/engine/cards/show-card.ts", import.meta.url), "utf8");
  assert.equal((src.match(/直接重发，不用跟用户解释/g) ?? []).length, 0, "旧说法换掉");
  assert.ok((src.match(/只重发卡片、不写正文/g) ?? []).length >= 3, "三处重发要求都写明");
});

// 门槛重跑 ds H01-1#3：被要求重写后，模型先写一遍结论并出卡片，卡片之后又把整段结论原样写一遍——两段同样的结论都显示，评判扣分。
// 同一段回答里（最后一次取数之后、夹着出卡片）后一条的开头一句与前一条相同：前一条的文字不再显示（带调用的只去掉文字，卡片照旧）。
test("同一段回答里结论写了两遍（先写结论出卡片、卡片后又原样写一遍）：前一遍不显示，卡片照旧；开头不同的两段照常显示", async () => {
  let turn = 0;
  const card = { type: "checklist", title: "要点", data: { items: [{ id: "a", text: "要点一" }] } };
  const head = "双 11 整体是赚的：ROAS（平台口径）2.26，花费 29.16 万元。";
  script = () => {
    turn++;
    if (turn === 1) return { text: `${head}\n\n分平台看，Meta 好于 Google。`, calls: [{ id: "call_dup1", name: "show_card", args: card }] };
    return { text: `${head}\n\n分平台：Meta 2.45、Google 1.87。要不要再往下看？` };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "双 11 怎么样" });
  await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const assistants = detail.body.messages.filter((m: any) => m.role === "assistant");
  assert.deepEqual(assistants.map(textOf).filter(Boolean), [`${head}\n\n分平台：Meta 2.45、Google 1.87。要不要再往下看？`], "结论只显示一遍（后一遍）");
  assert.ok(assistants.some((m: any) => (m.data?.content ?? []).some((b: any) => b.type === "toolCall" && b.name === "show_card")), "卡片照旧");
  const saved = (await eventsOfRun(r.body.runId, "message_saved")).map((e: any) => JSON.parse(e.data));
  const first = saved.find((m: any) => m.role === "assistant" && /Meta 好于 Google/.test(textOf(m)));
  const hidden = (await eventsOfRun(r.body.runId, "message_hidden")).map((e: any) => JSON.parse(e.data));
  assert.deepEqual(hidden, [{ id: first.id, textOnly: true }], "运行中当场去掉前一遍的文字");

  // 开头不同：两段都显示
  turn = 0;
  script = () => {
    turn++;
    if (turn === 1) return { text: "双 11 整体是赚的，ROAS 2.26。", calls: [{ id: "call_dup2", name: "show_card", args: card }] };
    return { text: "补充一点：Meta 好于 Google。" };
  };
  const s2 = await app.request("/sessions", "POST", { agentId: agent.id });
  const r2 = await app.request(`/sessions/${s2.body.id}/runs`, "POST", { input: "双 11 怎么样" });
  await app.waitRun(r2.body.runId);
  const d2 = await app.request(`/sessions/${s2.body.id}`);
  assert.deepEqual(d2.body.messages.filter((m: any) => m.role === "assistant").map(textOf).filter(Boolean), ["双 11 整体是赚的，ROAS 2.26。", "补充一点：Meta 好于 Google。"]);
  assert.deepEqual(await eventsOfRun(r2.body.runId, "message_hidden"), []);
});
