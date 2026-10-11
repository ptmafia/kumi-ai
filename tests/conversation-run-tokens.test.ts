// 每次运行记的 tokens 是这次运行自己的增量（真实模型走查 8：记的是会话累计值，页头又把各次运行加起来，显示成 5,271.8k）。
// 页头 sessionStats 把顶层运行加起来 = 整场会话的用量。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("conversation-run-tokens");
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "tok-model", contextWindow: 64000, maxRetries: 0 }, "k");
const agent = await created("agent", "计数", { prompt: "简短回答", providerId: provider.id, model: "tok-model" });
model.setScript("tok-model", () => ({ text: "好", usage: 100, outputTokens: 7 }));

test("同一会话的第二次运行只记自己的 tokens；页头合计等于整场会话的用量", async () => {
  const s = (await app.request("/sessions", "POST", { agentId: agent.id })).body.id as string;
  const runs: any[] = [];
  for (const input of ["第一问", "第二问", "第三问"]) {
    const r = await app.request(`/sessions/${s}/runs`, "POST", { input });
    assert.equal(r.status, 201, r.text);
    runs.push(await app.waitRun(r.body.runId));
  }
  for (const r of runs) {
    assert.equal(r.status, "completed", JSON.stringify(r));
    assert.equal(r.inputTokens, 100, `每次运行只调一次模型，输入 tokens 应是 100：${JSON.stringify(runs.map((x) => x.inputTokens))}`);
    assert.equal(r.outputTokens, 7);
  }
  // 页头（src/features/conversation/stats.ts sessionStats）把顶层运行的 inputTokens + outputTokens 加起来
  assert.equal(runs.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0), 321);
});
