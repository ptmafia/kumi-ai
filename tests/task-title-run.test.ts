/**
 * 工作卡片的服务端部分（shared/final-answer.ts、server/engine/task-title.ts）：
 *   - set_task_title 每次运行都有；和第一个动作放在同一次回复里调用不多一轮；参数存在会话里，界面能还原出任务标题，它不算步骤；
 *   - 回答只取最后一次取数之后的文字：子 Agent 交回父 Agent 的结果、记忆整理的输入、读会话资产的文字都不带过程话；
 *   - Kumi 的提示词有过程话规则（一句、业务话、不写库名 / 命令 / 内部机制）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { workLayout } from "../src/features/conversation/workLayout.ts";

await setupTestDb("task-title-run");
const model = await startScriptedModel();
const app = await startApp();
const C = await import("../server/memory/consolidate.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
after(async () => {
  C._setMemoryCompleterForTests(undefined);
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
const provider = (m: string) => created("provider", "Scripted " + m, { protocol: "openai", baseUrl: model.base, model: m, contextWindow: 16000, maxRetries: 0 }, "k");
const timeTool = () => created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
const toolName = (tools: string[]) => tools.find((t) => t.startsWith("tool_"));
const textOf = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? "").join("") : "");

async function run(agentId: string, input: string) {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  await runHooksSettled();
  return { sessionId: s.body.id as string, runId: r.body.runId as string };
}

/** 过程话 + 任务标题与第一个动作同一次回复 + 最终回答 */
const processScript = (i: any) =>
  i.toolResults.length
    ? { text: "现在是下午三点。" }
    : {
        text: "我先查一下现在的时间。",
        calls: [
          { id: "c_title", name: "set_task_title", args: { doing: "正在查时间", done: "查好了时间" } },
          { id: "c_time", name: toolName, args: {} },
        ],
      };

test("set_task_title：每次运行都有；和第一个动作同一次回复不多一轮；会话里还原出标题，它不是步骤；过程话进卡片、回答在正文", async () => {
  model.setScript("tt-model", processScript);
  const p = await provider("tt-model");
  const tool = await timeTool();
  const agent = await created("agent", "报时", { prompt: "p", providerId: p.id, model: "tt-model", toolIds: [tool.id], memoryEnabled: false, status: "draft" });
  const { sessionId, runId } = await run(agent.id, "几点了");
  const tools = ([...model.bodies].reverse().find((b) => b.model === "tt-model")?.tools ?? []).map((t: any) => t.function?.name);
  assert.ok(tools.includes("set_task_title"), JSON.stringify(tools));
  const row = await findRow<any>("runs", { id: runId });
  assert.equal(Number(row.turns), 2, "任务标题与第一个动作同一次回复，不多一轮");

  const detail = await app.request(`/sessions/${sessionId}`);
  const [turn] = buildTurns({ messages: detail.body.messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as any, new Map()) });
  assert.deepEqual(turn.task, { doing: "正在查时间", done: "查好了时间" });
  const l = workLayout(turn);
  assert.deepEqual(l.card!.rows.map((r) => [r.text, r.steps.length]), [["我先查一下现在的时间。", 1]]);
  assert.equal(l.answerMarkdown, "现在是下午三点。");

  // 读这段会话（会话资产）只列最终回答，不列过程话
  const { conversationText } = await import("../server/engine/workspace-assets.ts");
  const me = (await app.request("/bootstrap")).body.user.id as string;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" as const };
  const text = await conversationText(ctx as any, { id: sessionId, name: "报时", updatedAt: Date.now() } as any);
  assert.match(text, /现在是下午三点/);
  assert.doesNotMatch(text, /我先查一下/);
});

test("记忆整理的输入只有最终回答，不带过程话", async () => {
  model.setScript("tt-mem", processScript);
  const p = await provider("tt-mem");
  const tool = await timeTool();
  const agent = await created("agent", "报时 2", { prompt: "p", providerId: p.id, model: "tt-mem", toolIds: [tool.id], memoryEnabled: false, status: "draft" });
  const { sessionId } = await run(agent.id, "几点了，我习惯用 24 小时制");
  let input = "";
  C._setMemoryCompleterForTests(async () => async (req) => {
    input = req.user;
    return { text: JSON.stringify({ summary: "问时间。", keywords: ["时间"], memories: [] }) };
  });
  const ctx = { workspaceId: app.workspace, userId: "system", role: "owner" as const, system: true };
  const out = await C.consolidateSession(ctx, sessionId, Date.now() + 31 * 60_000, new AbortController().signal);
  assert.equal(out.status, "done", JSON.stringify(out));
  assert.match(input, /24 小时制/);
  assert.match(input, /现在是下午三点/);
  assert.doesNotMatch(input, /我先查一下/);
});

test("子 Agent 交回的结果是它的最终回答，不带它的过程话", async () => {
  model.setScript("tt-parent", (i) => (i.toolResults.length ? { text: "父总结:" + i.toolResults[0].content } : { calls: [{ id: "c_delegate", name: "call_agent", args: { name: "小报时", input: "看看几点" } }] }));
  model.setScript("tt-child", processScript);
  const pp = await provider("tt-parent");
  const cp = await provider("tt-child");
  const tool = await timeTool();
  const child = await created("agent", "小报时", { prompt: "你是小报时", description: "报时", providerId: cp.id, model: "tt-child", toolIds: [tool.id], memoryEnabled: false, status: "draft" });
  const parent = await created("agent", "调度", { prompt: "你是调度", providerId: pp.id, model: "tt-parent", subAgentIds: [child.id], memoryEnabled: false, status: "draft" });
  await run(parent.id, "几点了");
  const last = [...model.bodies].reverse().find((b) => b.model === "tt-parent");
  const result = last.messages.filter((m: any) => m.role === "tool").map((m: any) => textOf(m.content)).join("\n");
  assert.match(result, /现在是下午三点/);
  assert.doesNotMatch(result, /我先查一下/);
});

test("Kumi 提示词：过程话一句、业务话、不写库名 / 命令 / 内部机制；要几步时调用 set_task_title", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  assert.match(KUMI_PROMPT, /过程话最多一句/);
  assert.match(KUMI_PROMPT, /不写库名、包名、命令、文件路径/);
  assert.match(KUMI_PROMPT, /set_task_title/);
});
