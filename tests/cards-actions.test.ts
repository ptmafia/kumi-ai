/**
 * 卡片动作与卡片存档（spec §3.6、§13.2）：
 *   - 点 reply 按钮：下一条用户消息 = 人话一行 + <card_action> 块；模型收到块里的选择；前端剥掉块只显示人话；
 *   - 校验：stepId 不是 show_card、按钮不在卡片上、状态里的 id 不在卡片、单选卡片选了两项、批注超长 → 400；查看者 403；
 *   - 运行中点按钮：排进 nextRun；
 *   - 存为消息资产：正文是卡片的文字版，card 里是卡片本身，资产详情读得回来。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { stripReminder } from "./helpers/scripted-model.ts";

await setupTestDb("cards-actions");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { splitUserContent } = await import("../shared/references.ts");
const { sha } = await import("../server/store");
after(async () => {
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "act-model", contextWindow: 16000, maxRetries: 0 }, "k");
const slowTool = await created("tool", "慢工具", { description: "要确认的工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const agent = await created("agent", "选稿", { prompt: "你帮用户选稿", providerId: provider.id, model: "act-model", toolIds: [slowTool.id], memoryEnabled: false, status: "ready" });

const compareCard = {
  type: "compare",
  title: "三版标题",
  data: {
    items: [
      { id: "A", title: "版本 A", body: "首单立减 50" },
      { id: "B", title: "版本 B", body: "满 300 减 80" },
      { id: "C", title: "版本 C", body: "新客专享" },
    ],
    select: "multi",
    score: "stars",
  },
  actions: [
    { id: "use", label: "用选中的版本", kind: "reply", style: "primary", requires: "selection" },
    { id: "save", label: "存起来", kind: "save" },
  ],
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("act-model", (i) => script(i));

const s = await app.request("/sessions", "POST", { agentId: agent.id });
const sessionId = s.body.id as string;
script = (i) => (i.toolResults.length ? { text: "请选" } : { calls: [{ id: "call_cmp", name: "show_card", args: compareCard }] });
const first = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "给我三版标题" });
assert.equal((await app.waitRun(first.body.runId)).status, "completed");

test("点 reply 按钮：消息里是人话一行 + <card_action> 块；模型看到块，前端剥掉块", async () => {
  script = () => ({ text: "收到，按 B 改" });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", {
    cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["B", "C"], scores: { B: 5 }, comments: { B: "语气再强一点" } } },
    input: "顺便出个英文版",
  });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId);
  const sent = model.bodies.at(-1).messages.filter((m: any) => m.role === "user").at(-1);
  const text = stripReminder(typeof sent.content === "string" ? sent.content : sent.content.map((c: any) => c.text).join(""));
  assert.match(text, /^点了「用选中的版本」；选了「版本 B」「版本 C」；「版本 B」 5 星；「版本 B」批注：语气再强一点\n顺便出个英文版\n\n<card_action>\n/);
  const block = JSON.parse(text.slice(text.indexOf("<card_action>") + 14, text.indexOf("</card_action>")));
  assert.deepEqual(block.selected, [{ id: "B", title: "版本 B" }, { id: "C", title: "版本 C" }]);
  assert.equal(block.stepId, "call_cmp");
  const shown = splitUserContent(text);
  assert.equal(shown.text, "点了「用选中的版本」；选了「版本 B」「版本 C」；「版本 B」 5 星；「版本 B」批注：语气再强一点\n顺便出个英文版");
  assert.equal(shown.cardAction?.action.id, "use");
});

test("英文界面发出的卡片动作用英文写人话那一行", async () => {
  const r = await fetch(app.base + `/api/sessions/${sessionId}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.base, cookie: app.cookie, "x-workspace-id": app.workspace, "x-locale": "en" },
    body: JSON.stringify({ cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["A"] } } }),
  });
  assert.equal(r.status, 201);
  await app.waitRun((await r.json()).runId);
  const sent = model.bodies.at(-1).messages.filter((m: any) => m.role === "user").at(-1);
  const text = stripReminder(typeof sent.content === "string" ? sent.content : sent.content.map((c: any) => c.text).join(""));
  assert.match(text, /^Clicked "用选中的版本"; selected "版本 A"\n/);
});

test("校验：不是卡片、按钮不在卡片上、id 不在卡片、没选就点要求选择的按钮、批注超长 → 400", async () => {
  const post = (cardAction: unknown) => app.request(`/sessions/${sessionId}/runs`, "POST", { cardAction });
  assert.equal((await post({ stepId: "call_nope", actionId: "use", state: { selected: ["A"] } })).status, 400);
  assert.match((await post({ stepId: "call_cmp", actionId: "save", state: {} })).body.error, /这个按钮不在卡片上/);
  assert.match((await post({ stepId: "call_cmp", actionId: "use", state: { selected: ["Z"] } })).body.error, /卡片里没有「Z」/);
  assert.match((await post({ stepId: "call_cmp", actionId: "use", state: {} })).body.error, /请先在卡片上选择/);
  assert.match((await post({ stepId: "call_cmp", actionId: "use", state: { selected: ["A"], comments: { A: "长".repeat(501) } } })).body.error, /每条批注最多 500 字/);
  assert.match((await post({ stepId: "call_cmp", actionId: "use", state: { selected: ["A"], scores: { A: 6 } } })).body.error, /1–5/);
  assert.equal((await app.request(`/sessions/${sessionId}/runs`, "POST", { cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["A"] } }, skill: "x" })).status, 400);
});

test("查看者不能点卡片按钮（403）", async () => {
  const { addMember } = await import("./helpers/apps.ts");
  await addMember(app.workspace, "u_viewer_cards", "viewer");
  await insertRow("auth_sessions", { token: sha("tok_viewer_cards"), userId: "u_viewer_cards", expiresAt: Date.now() + 3600_000 });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["A"] } } }, { cookie: "kumi_session=tok_viewer_cards" });
  assert.ok([403, 404].includes(r.status), r.text);
});

test("运行中点按钮：排进 nextRun，不打断当前运行", async () => {
  script = (i) => (i.toolResults.length ? { text: "完成" } : { calls: [{ id: "call_slow", name: (t: string[]) => t.find((x: string) => x.startsWith("tool_")), args: {} }] });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "查一下时间" });
  await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
  const steer = await app.request(`/runs/${r.body.runId}/steer`, "POST", { cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["C"] } }, mode: "steer" });
  assert.equal(steer.status, 200, steer.text);
  assert.equal(steer.body.mode, "nextRun", "卡片动作固定排进 nextRun");
  const bad = await app.request(`/runs/${r.body.runId}/steer`, "POST", { cardAction: { stepId: "call_cmp", actionId: "use", state: { selected: ["Q"] } } });
  assert.equal(bad.status, 400);
  const run = await app.request("/runs/" + r.body.runId);
  await app.request(`/actions/${run.body.actions[0].id}/decision`, "POST", { approved: false, reason: "不用了" });
  await app.waitRun(r.body.runId);
});

test("存为消息资产：正文是文字版，card 是卡片本身，详情读得回来", async () => {
  const detail = await app.request(`/sessions/${sessionId}`);
  const entry = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_cmp");
  const saved = await app.request("/assets/messages", "POST", { sessionId, entryId: entry.id });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.body.name, "三版标题");
  const a = await app.request(`/assets/${saved.body.id}`);
  assert.equal(a.status, 200, a.text);
  const data = a.body.data ?? a.body.asset?.data;
  assert.match(data.content, /## 三版标题[\s\S]*### 版本 B\n\n满 300 减 80/);
  assert.equal(data.card.card.type, "compare");
  assert.equal(data.card.verification.status, "no_numbers");
  const list = await app.request(`/assets/messages?sessionId=${sessionId}`);
  assert.ok(list.body.some((x: any) => x.entryId === entry.id));
});
