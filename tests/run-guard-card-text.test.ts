// 运行保护的三种新核对（2026-10-14 走查 P0-2、P1-1、P0-3 第一条回复是英文）：
//   - leak：正文露出实现细节（工具名、字段名、core……）→ 补一轮重写，只留重写后的回答；
//   - cardText：正文给了卡片上缺数的对象的数 → 补一轮重写；
//   - 中文用户收到一句英文的「调用前说明」→ 这句话不显示（调用照旧）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { TOOL_REMINDERS } from "../shared/run-guard.ts";

await setupTestDb("run-guard-card-text");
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
model.setScript("ct-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ct-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放助手", { prompt: "你是投放助手。", providerId: provider.id, model: "ct-model", memoryEnabled: false });
assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);

const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));
const lastUser = (i: ScriptInput) => {
  const u = [...(i.messages as any[])].reverse().find((m) => m.role === "user");
  return typeof u?.content === "string" ? u.content : (u?.content ?? []).map((b: any) => b.text ?? "").join("");
};

test("正文露出工具名、core：补一轮重写，会话里只留重写后的回答", async () => {
  let turn = 0;
  let reminded = "";
  script = (i) => {
    turn++;
    if (turn === 2) reminded = lastUser(i);
    return turn === 1 ? { text: "我刚用 compute_metric 在公共本体 core v11 上算了：ROAS（平台口径）2.3。" } : { text: "上周整体 ROAS（平台口径）2.3（公共本体）。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周 ROAS 怎么样" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 2, "补了一轮");
  assert.ok(reminded.includes(TOOL_REMINDERS.leak.en), "提醒是中性英文的实现细节提醒（fix/reply-language）");
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.deepEqual(detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf).filter(Boolean), ["上周整体 ROAS（平台口径）2.3（公共本体）。"]);
});

test("卡片上这一行没取到数（没有出处），正文却给了这一行的数：补一轮重写", async () => {
  let turn = 0;
  const card = { type: "table", title: "上周 ROAS 最差的 3 个活动", data: { columns: [{ key: "c", label: "广告活动", type: "text" }, { key: "roas", label: "ROAS", type: "number" }], rows: [{ c: "春季上新", roas: 0.71 }] } };
  script = () => {
    turn++;
    if (turn === 1) return { text: "", calls: [{ id: "call_ct1", name: "show_card", args: card }] };
    if (turn === 2) return { text: "最差的是春季上新：ROAS 0.71，花了 $195.93。" };
    return { text: "最差的是春季上新，这次没取到它的数。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周 ROAS 最差的 3 个活动是哪些？" });
  await app.waitRun(r.body.runId);
  assert.equal(turn, 3, "补了一轮重写");
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.deepEqual(detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf).filter(Boolean), ["最差的是春季上新，这次没取到它的数。"]);
});

test("调用工具前那句说明换了语言：不再按猜测的用户语言藏起来（回复语言交给模型，fix/reply-language），调用和之后的回答照旧", async () => {
  let turn = 0;
  const card = { type: "checklist", title: "要点", data: { items: [{ id: "a", text: "要点一" }] } };
  script = () => (++turn === 1 ? { text: "I'll start by getting into ontology-building mode for this new scenario.", calls: [{ id: "call_lang1", name: "show_card", args: card }] } : { text: "要点已经列在上面。" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "我想复盘 Meta 广告投放效果" });
  await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const texts = detail.body.messages.filter((m: any) => m.role === "assistant").map(textOf).filter(Boolean);
  assert.deepEqual(texts, ["I'll start by getting into ontology-building mode for this new scenario.", "要点已经列在上面。"]);
  assert.equal((await eventsOfRun(r.body.runId, "message_hidden")).length, 0);
});
