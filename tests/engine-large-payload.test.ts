/**
 * 稳定性用例（Task 3B ④ 改前改后同一组）：对话引擎里出现单条超过 64 KB 的载荷时，主线照常。
 * 假模型（tests/helpers/scripted-model.ts）+ 本地 HTTP 工具回约 100 KB 的 JSON（要确认才执行；值里全是引号，
 * harness 把给模型的输出截到约 50 KB 后，存进 actions.result / 事件 / 会话提交时转义一次仍超过 64 KB）：
 *   1. 第一轮：模型调工具 → 等确认 → 确认后执行 → 模型看到结果（开头标记）→ 完成；
 *   2. 第二轮（多轮）：模型请求里的历史带着上一轮的工具结果，回一段约 100 KB 的长回答（结尾标记）；
 *   3. 会话详情、导出、运行详情（actions.result）、运行事件流（tool_finished / message_saved）都能读回完整内容；
 *   4. 丢掉回放缓存后重读会话（恢复 / 回放路径）内容一致。
 * 只看行为，不看存储形态（存储形态的断言在 tests/engine-payload-blobs.test.ts）。TEST_DB 选 sqlite / pg。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("engine-large-payload");
const model = await startScriptedModel();
const app = await startApp();

const MARKER = "END-OF-BIG-RESULT-7f3a";
const REPLY_MARKER = "END-OF-LONG-REPLY-91c2";
const big = { marker: MARKER, rows: Array.from({ length: 1000 }, (_, i) => ({ i, note: '"'.repeat(40) })) };
const longReply = "长回答。".repeat(25_000) + REPLY_MARKER;
const bigText = JSON.stringify(big);
assert.ok(Buffer.byteLength(bigText) > 64 * 1024 && Buffer.byteLength(bigText) < 120_000, `工具结果大小 ${Buffer.byteLength(bigText)}`);
const api = createServer((_req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(bigText));
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
const apiUrl = `http://127.0.0.1:${(api.address() as any).port}/report`;

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await new Promise<void>((r) => api.close(() => r()));
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};

/** 读完一次运行的事件流（运行已结束：服务端发完就关） */
async function runEvents(runId: string): Promise<{ type: string; data: any }[]> {
  const r = await fetch(`${app.base}/api/runs/${runId}/events?after=0`, { headers: { cookie: app.cookie, "x-workspace-id": app.workspace, origin: app.base } });
  assert.equal(r.status, 200);
  const text = await r.text();
  return text
    .split("\n\n")
    .map((f) => f.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l.slice(6)))
    .filter((e) => e && typeof e.type === "string");
}

test("单条超过 64 KB 的工具结果：确认、执行、多轮、读会话 / 导出 / 运行详情 / 事件流 / 冷回放都完整", async () => {
  const provider = await created("provider", "OpenAI 兼容", { protocol: "openai", baseUrl: model.base, model: "big-model", contextWindow: 400_000, maxRetries: 0 }, "k");
  const tool = await created("tool", "大报表", { description: "取整份报表", type: "http", url: apiUrl, method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
  const agent = await created("agent", "报表助手", { prompt: "你是报表助手", providerId: provider.id, model: "big-model", toolIds: [tool.id], maxTokens: 2000, memoryEnabled: false, interactiveUi: false, artifactEnabled: false });
  assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);

  const seen: { turn: number; sawFullResult: boolean; historyHasResult: boolean }[] = [];
  let turn = 1;
  model.setScript("big-model", (i: ScriptInput) => {
    const historyHasResult = i.messages.some((m: any) => m.role === "tool" && String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).includes(MARKER));
    if (turn === 1 && !i.toolResults.length) return { calls: [{ id: "big1", name: (t: string[]) => t.find((n) => n.startsWith("tool_")), args: {} }] };
    seen.push({ turn, sawFullResult: i.toolResults.some((t) => t.content.includes(MARKER)), historyHasResult });
    return { text: turn === 1 ? "报表取到了，共 1000 行。" : longReply };
  });

  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const sid = s.body.id;
  const r1 = await app.request(`/sessions/${sid}/runs`, "POST", { input: "把整份报表取出来" });
  assert.equal(r1.status, 201, r1.text);
  const waiting = await app.waitRun(r1.body.runId, (x) => x.status === "awaiting_approval");
  assert.equal(waiting.actions.length, 1);
  assert.equal((await app.request(`/actions/${waiting.actions[0].id}/decision`, "POST", { approved: true })).status, 200);
  const done1 = await app.waitRun(r1.body.runId);
  assert.equal(done1.status, "completed", done1.error);
  assert.ok(seen.find((x) => x.turn === 1)?.sawFullResult, "模型拿到了工具结果");

  // 第二轮：历史里带着完整的工具结果
  turn = 2;
  const r2 = await app.request(`/sessions/${sid}/runs`, "POST", { input: "最后一行是第几行？" });
  assert.equal(r2.status, 201, r2.text);
  const done2 = await app.waitRun(r2.body.runId);
  assert.equal(done2.status, "completed", done2.error);
  assert.ok(seen.find((x) => x.turn === 2)?.historyHasResult, "第二轮请求的历史里有上一轮的工具结果");

  // 运行详情：actions.result 完整
  const detailRun = await app.request(`/runs/${r1.body.runId}`);
  assert.equal(detailRun.status, 200, detailRun.text);
  const action = detailRun.body.actions[0];
  assert.equal(action.status, "completed");
  assert.ok(JSON.stringify(action.result).includes(MARKER), "运行详情里的工具结果完整");

  // 会话详情与导出：工具结果消息完整
  const hasResult = (messages: any[]) =>
    messages.some((m) => m.role === "toolResult" && JSON.stringify(m).includes(MARKER)) && messages.some((m) => m.role === "assistant" && String(m.content).endsWith(REPLY_MARKER));
  const detail = await app.request(`/sessions/${sid}`);
  assert.equal(detail.status, 200, detail.text);
  assert.ok(hasResult(detail.body.messages), "会话详情里的工具结果完整");
  assert.equal(detail.body.messages.filter((m: any) => m.role === "user").length, 2);
  const exported = await app.request(`/sessions/${sid}/export`);
  assert.equal(exported.status, 200, exported.text);
  assert.ok(hasResult(exported.body.messages), "导出里的工具结果完整");

  // 事件流：工具结束与保存的消息完整
  const events = await runEvents(r1.body.runId);
  assert.ok(events.some((e) => e.type === "run_finished"));
  assert.ok(events.some((e) => e.type === "message_saved" && JSON.stringify(e.data).includes(MARKER)), "事件流里保存的工具结果消息完整");
  const events2 = await runEvents(r2.body.runId);
  assert.ok(events2.some((e) => e.type === "message_saved" && JSON.stringify(e.data).includes(REPLY_MARKER)), "事件流里保存的长回答完整");

  // 冷回放：丢掉进程内的回放缓存再读（恢复 / 换节点读到的就是这条路径）
  const { forgetSessionState } = await import("../server/engine/durable/replay-cache.ts");
  forgetSessionState({ workspaceId: app.workspace, sessionId: sid });
  const again = await app.request(`/sessions/${sid}`);
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(
    again.body.messages.map((m: any) => [m.role, m.content]),
    detail.body.messages.map((m: any) => [m.role, m.content]),
  );
  assert.ok(hasResult(again.body.messages), "冷回放后工具结果完整");
});
