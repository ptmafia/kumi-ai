/**
 * 模型把工具调用标记当文字流了出来（3008 走查 2026-10-14，DeepSeek 类模型）：
 *   - 流式的 text_delta（跨分片）里看不到标记；会话里的回答（前端按 shared/tool-markup.ts 去掉）也看不到；
 *   - 这条回答没有真正的工具调用：运行保护补一轮隐藏提醒，请模型用工具调用重发一次（每次运行最多一次），提示行照「已请 Agent 重发工具调用」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { NOTICE_SWALLOWED, TOOL_REMINDERS } from "../shared/run-guard.ts";
import { buildTurns } from "../src/features/conversation/model.ts";

await setupTestDb("tool-markup-run");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-markup", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b: any) => b.text ?? "").join(""));

test("流出来的调用标记：text_delta 与会话里都看不到；运行保护请模型用工具调用重发一次", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-markup", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const nudged = i.messages.some((m) => textOf(m).includes(TOOL_REMINDERS.markup.en));
    if (!nudged)
      return {
        text: "好，我先查一下记忆。\n",
        chunks: [
          { text: "<function_", delayMs: 5 },
          { text: 'calls>\n<invoke name="search_memory">\n<param', delayMs: 5 },
          { text: 'eter name="query" string="true">投放', delayMs: 5 },
          { text: "</parameter>\n</invoke>\n</function_calls>", delayMs: 5 },
        ],
      };
    if (!i.toolResults.length) return { calls: [{ id: "m1", name: (tools) => (tools.includes("search_memory") ? "search_memory" : "load_skill"), args: { query: "投放" } }] };
    return { text: "查好了。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "看看我之前说过的投放偏好" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  const row = await waitRunRow(runId);
  assert.equal(row.status, "completed", JSON.stringify(row));

  const streamed = (await eventsOfRun(runId, "text_delta")).map((e) => JSON.parse(e.data).delta as string).join("");
  assert.match(streamed, /好，我先查一下记忆。/);
  assert.match(streamed, /查好了。/);
  assert.doesNotMatch(streamed, /function_calls|invoke|parameter|<\//, streamed);

  assert.equal(turns.length, 3, "标记回答 → 提醒后真正调用 → 收尾");
  assert.ok(textOf(turns[1].messages.at(-1)).includes(TOOL_REMINDERS.markup.en), "提醒在最后一条");
  const guard = JSON.parse((await findRow<any>("runs", { id: runId })).guard);
  assert.equal(guard.toolNudged, "markup");
  assert.deepEqual((await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text), [NOTICE_SWALLOWED]);

  // 会话里（前端按历史消息重建）：回答里没有标记，提醒也不显示
  const msgs = (await app.request(`/sessions/${sid}`)).body.messages as any[];
  assert.ok(!JSON.stringify(msgs).includes(TOOL_REMINDERS.markup.en), "提醒不进会话显示");
  const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
  const built = buildTurns({ messages: msgs, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: label as any } as any);
  const shown = built.flatMap((t) => t.items).filter((i: any) => i.type === "text").map((i: any) => i.markdown).join("\n");
  assert.match(shown, /好，我先查一下记忆。/);
  assert.doesNotMatch(shown, /function_calls|invoke|parameter/, shown);
});

test("只剩尾巴的参数残片（Ontology Atlas 会话原文 `app\" string=\"true\">artifact_…`）跨分片流出：text_delta 与会话里都看不到，运行保护同样请模型重发", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-markup", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const nudged = i.messages.some((m) => textOf(m).includes(TOOL_REMINDERS.markup.en));
    if (!nudged)
      return {
        text: "沙箱回收了，我先恢复源码。\n",
        chunks: [
          { text: "\nap", delayMs: 5 },
          { text: 'p" str', delayMs: 5 },
          { text: 'ing="true">artifact_8c347125', delayMs: 5 },
          { text: "ae6341bd9d1c64f173bb78bf", delayMs: 5 },
        ],
      };
    return { text: "好了。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "不显式了" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  const row = await waitRunRow(runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  const streamed = (await eventsOfRun(runId, "text_delta")).map((e) => JSON.parse(e.data).delta as string).join("");
  assert.match(streamed, /沙箱回收了，我先恢复源码。/);
  assert.doesNotMatch(streamed, /string=|artifact_|app"/, streamed);
  assert.equal(turns.length, 2, "残片回答 → 提醒后收尾");
  assert.equal(JSON.parse((await findRow<any>("runs", { id: runId })).guard).toolNudged, "markup");
  const msgs = (await app.request(`/sessions/${sid}`)).body.messages as any[];
  const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
  const built = buildTurns({ messages: msgs, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: label as any } as any);
  const shown = built.flatMap((t) => t.items).filter((i: any) => i.type === "text").map((i: any) => i.markdown).join("\n");
  assert.match(shown, /沙箱回收了/);
  assert.doesNotMatch(shown, /string=|artifact_/, shown);
});
