/**
 * 执行环境打不开时「提醒只在需要时」（server/engine/wiring.ts 的 tc.onSandboxMissing）：
 * 开了沙箱工具的普通 Agent 在运行开始时就打开沙箱；以前打不开就在会话里无条件提示「执行环境暂时打不开…」——
 * 只回答文字、根本用不到沙箱的问题也提示。现在只在模型真的调用了沙箱工具、因此没做成时提示一次。
 * 给模型的工具错误文字不变。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.CF_SANDBOX_URL = "http://127.0.0.1:9/";
process.env.CF_SANDBOX_TOKEN = "t";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("sandbox-notice-on-use");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
  delete process.env.CF_SANDBOX_URL;
  delete process.env.CF_SANDBOX_TOKEN;
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "sbx-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "文件助手", { prompt: "你是文件助手", providerId: provider.id, model: "sbx-model", memoryEnabled: false, status: "draft", sandboxTools: true });

const notices = async (runId: string) => (await eventsOfRun(runId, "run_notice")).map((e: any) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data).text as string);
async function run(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId, (x) => !["running", "awaiting_approval"].includes(x.status));
  const detail = await app.request(`/sessions/${s.body.id}`);
  return { runId: r.body.runId as string, run: done, messages: detail.body.messages as any[] };
}

test("沙箱打不开、问题用不到它：不提示", async () => {
  model.setScript("sbx-model", () => ({ text: "上周 Meta 最高。" }));
  const { runId, run: r } = await run("上周哪个渠道最好？");
  assert.equal(r.status, "completed");
  assert.deepEqual(await notices(runId), []);
});

test("沙箱打不开、模型调用了 bash：提示一次（调两次也只一次），给模型的错误文字不变", async () => {
  model.setScript("sbx-model", (i) => {
    if (i.toolResults.length < 2) return { calls: [{ id: "b" + i.toolResults.length, name: "bash", args: { command: "ls" } }] };
    return { text: "执行环境用不了。" };
  });
  const { runId, run: r, messages } = await run("列一下文件");
  assert.equal(r.status, "completed", JSON.stringify(r));
  const ns = await notices(runId);
  assert.equal(ns.length, 1, JSON.stringify(ns));
  assert.match(ns[0], /执行环境暂时打不开/);
  assert.doesNotMatch(ns[0], /127\.0\.0\.1|ECONNREFUSED|fetch failed|HTTP/);
  const result = messages.find((m) => m.role === "toolResult" && m.data.toolCallId === "b0")?.data;
  assert.equal(result?.isError, true);
  assert.match(JSON.stringify(result.content), /执行环境暂时打不开，这一步没有执行。本次运行无法使用 bash 工具。/);
});
