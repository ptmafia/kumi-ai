/**
 * 确认卡允许后的那次请求（fix/reply-language，WP2：批准后的回答切成中文）：工具结果后面、这次请求末尾带一句
 * 「按用户的语言告诉他结果」并附用户自己最近一条话（loop-guard 的 transform_context，只改请求、不入记录）；拒绝的不加。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("reply-language-approval");
const model = await startScriptedModel();
const app = await startApp();
const sink = createServer((req, res) => {
  req.resume();
  req.on("end", () => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, 状态: "已暂停" })));
});
await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  sink.close();
  await teardownTestDb();
});

const { APPROVED_RESULT_NOTE } = await import("../shared/run-guard.ts");
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rla-model", contextWindow: 32000, maxRetries: 0 }, "k");
const pauser = await created("tool", "暂停活动", {
  description: "暂停一个广告活动",
  type: "http",
  url: `http://127.0.0.1:${(sink.address() as { port: number }).port}/pause`,
  method: "POST",
  schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  headers: {},
  approval: true,
  enabled: true,
});
const agent = await created("agent", "投放助手", { prompt: "你是投放助手", providerId: provider.id, model: "rla-model", toolIds: [pauser.id], memoryEnabled: false });

const textOf = (m: any): string => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((b: any) => b?.text ?? "").join("\n") : "");

async function run(input: string, approved: boolean) {
  const from = model.bodies.length;
  model.setScript("rla-model", (i) => (i.toolResults.length ? { text: "ok" } : { calls: [{ id: "call_rla", name: i.tools.find((t) => t.startsWith("tool_"))!, args: { name: "春季拉新 A" } }] }));
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval");
  const action = w.actions.find((a: any) => a.status === "awaiting_approval");
  assert.equal((await app.request(`/actions/${action.id}/decision`, "POST", { approved })).status, 200);
  await app.waitRun(r.body.runId);
  const bodies = model.bodies.slice(from).filter((b: any) => b.model === "rla-model" && b.tools?.length);
  return { last: bodies.at(-1), detail: (await app.request(`/sessions/${s.body.id}`)).body };
}

test("允许后：这次请求末尾有「按用户的语言告诉他结果」与用户原文；会话记录里没有", async () => {
  const { last, detail } = await run("Pausiere die Kampagne 春季拉新 A", true);
  const tail = JSON.stringify(last.messages.slice(-2));
  assert.ok(tail.includes(APPROVED_RESULT_NOTE.slice(0, 60)), tail.slice(-600));
  assert.match(tail, /«Pausiere die Kampagne 春季拉新 A»/);
  assert.doesNotMatch(JSON.stringify(detail.messages), /confirmation card and it has been carried out/);
});

test("拒绝的不加", async () => {
  const { last } = await run("Pause the campaign 春季拉新 A", false);
  assert.ok(!JSON.stringify(last.messages).includes(APPROVED_RESULT_NOTE.slice(0, 60)));
  void textOf;
});
