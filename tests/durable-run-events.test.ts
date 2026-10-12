/**
 * pi-durable 迁移运行批 R4（durable 轨道，本文件自己打开 KUMI_RUNTIME=durable）：一次带工具的运行经 HTTP 发起，
 *   - events 表里 tool_finished 带 durationMs 与任务的 startedAt / endedAt，assistant 的 message_saved 带 durationMs；
 *   - 会话详情读出的 assistant 消息带 durationMs；隐藏提示不出现；
 *   - runs 行落了 tokens、turns、toolCalls。
 */
process.env.KUMI_RUNTIME = "durable";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("durable-run-events");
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

test("durable：tool_finished 带 durationMs 与任务 startedAt / endedAt；assistant 消息带模型耗时；会话详情同样带", async () => {
  model.setScript("ev-model", (i) =>
    i.toolResults.length ? { text: "现在是下午", delayMs: 30 } : { calls: [{ id: "c_time", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: {} }], delayMs: 30 },
  );
  const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ev-model", contextWindow: 16000, maxRetries: 0 }, "k");
  const tool = await created("tool", "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
  const agent = await created("agent", "耗时", { prompt: "p", providerId: provider.id, model: "ev-model", toolIds: [tool.id], memoryEnabled: false, status: "draft" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "几点了" });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);

  const finished = (await eventsOfRun(r.body.runId, "tool_finished")).map((e) => JSON.parse(e.data));
  assert.equal(finished.length, 1);
  assert.equal(typeof finished[0].durationMs, "number");
  assert.equal(typeof finished[0].startedAt, "number", JSON.stringify(finished[0]));
  assert.ok(finished[0].endedAt >= finished[0].startedAt);
  const saved = (await eventsOfRun(r.body.runId, "message_saved")).map((e) => JSON.parse(e.data));
  const answers = saved.filter((m) => m.role === "assistant");
  assert.equal(answers.length, 2);
  assert.ok(answers.every((m) => typeof m.durationMs === "number" && m.durationMs >= 0), JSON.stringify(answers.map((m) => m.durationMs)));

  const detail = await app.request(`/sessions/${s.body.id}`);
  const msgs = detail.body.messages as any[];
  assert.ok(msgs.filter((m) => m.role === "assistant").every((m) => typeof (m.durationMs ?? m.data?.durationMs) === "number"));
  assert.ok(!JSON.stringify(msgs).includes("kumi.hidden"));

  const run = await findRow<any>("runs", { id: r.body.runId });
  assert.ok(run.inputTokens > 0 && run.outputTokens > 0, JSON.stringify(run));
  assert.equal(run.toolCalls, 1);
  assert.equal(run.turns, 2);
});
