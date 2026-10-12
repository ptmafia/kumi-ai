/**
 * 走查 12 N14：tokens 口径。Anthropic 的 input_tokens 不含缓存命中 / 缓存写入，长会话里绝大部分输入是缓存命中：
 * 以前会话页页头按 runs.inputTokens + outputTokens 加（几十），回复下面按 usage.totalTokens（28.7k），「用量」页又是另一种加法。
 * 现在统一：runs / usage_events 的 inputTokens = 没命中缓存的输入，缓存两列单列；合计 tokens = totalTokens()
 * = 输入 + 缓存命中 + 缓存写入 + 输出，会话页页头、每条回复、「用量」页三处一致。
 * 用 tests/helpers/scripted-model.ts 的假 Anthropic 上游，usage 带缓存命中与缓存写入。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("billing-usage-tokens");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { totalTokens } = await import("../shared/billing/credits.ts");
const { sessionStats } = await import("../src/features/conversation/stats.ts");
const { usageReport } = await import("../server/billing/usage.ts");
const { authorize } = await import("../server/store.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};

test("Anthropic 上游带缓存命中：runs / usage_events 分列记；会话页页头、回复下面、「用量」页的合计 tokens 相同", async () => {
  const MODEL = "claude-scripted";
  // 和走查里 X1 那次一样：没命中缓存的输入只有 14，缓存命中 28,000，缓存写入 600
  model.setScript(MODEL, () => ({ text: "会员复购率是 31%。", usage: 14, cacheRead: 28_000, cacheWrite: 600 }));
  const provider = await created("provider", "Claude（自带 Key）", { protocol: "anthropic", baseUrl: model.anthropicBase, model: MODEL, contextWindow: 200_000, maxRetries: 0 }, "k");
  const agent = await created("agent", "会员分析", { prompt: "你是助手", providerId: provider.id, model: MODEL, toolIds: [], memoryEnabled: false, status: "draft" });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "复购率多少" });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);

  const run = await findRow<any>("runs", { id: r.body.runId });
  assert.equal(Number(run.inputTokens), 14, "inputTokens 是没命中缓存的输入");
  assert.equal(Number(run.cacheReadTokens), 28_000);
  assert.equal(Number(run.cacheWriteTokens), 600);
  const events = await findRows<any>("usage_events", { runId: r.body.runId });
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].inputTokens, events[0].cacheReadTokens, events[0].cacheWriteTokens].map(Number), [14, 28_000, 600]);
  const output = Number(events[0].outputTokens);
  assert.ok(output > 0);
  const expected = 14 + 28_000 + 600 + output;

  // 回复下面那个数：pi-ai 的 usage.totalTokens
  const detail = await app.request(`/sessions/${s.body.id}`);
  assert.equal(detail.status, 200, detail.text);
  const reply = (detail.body.messages as any[]).filter((m) => m.role === "assistant").at(-1);
  assert.equal(reply?.data?.usage?.totalTokens, expected, JSON.stringify(reply?.data?.usage));
  // 会话页页头（runs 求和）
  const runs = detail.body.runs as any[];
  assert.equal(totalTokens(runs.find((x) => x.id === r.body.runId)), expected);
  assert.equal(sessionStats(runs, []).tokens, expected, "页头 tokens 含缓存，与回复下面一致");
  // 「用量」页（按来源的「会话」一行；起会话标题那次另记在「会话标题」）
  const owner = (await app.request("/bootstrap")).body.user as { id: string };
  const ctx = await authorize(owner.id, app.workspace);
  const usage = await usageReport(ctx, { range: "period", by: "source", locale: "zh" });
  const row = usage.rows.find((x) => x.key === "conversation")!;
  assert.equal(totalTokens(row), expected, "用量页的 tokens 与会话页一致");
  assert.deepEqual([row.byok, row.calls, row.credits], [true, 1, 0]);
  // 按 Agent：这个 Agent 一行 = 会话 + 起标题，自带 Key 不扣积分
  const byAgent = (await usageReport(ctx, { range: "period", by: "agent", locale: "zh" })).rows.find((x) => x.key === agent.id)!;
  const title = usage.rows.find((x) => x.key === "title");
  assert.equal(totalTokens(byAgent), expected + (title ? totalTokens(title) : 0));
  assert.equal(byAgent.byok, true);
});

test("totalTokens：四列相加，缺的列按 0，字符串（pg / mysql）也能加", () => {
  assert.equal(totalTokens({ inputTokens: 14, cacheReadTokens: 28_000, cacheWriteTokens: 600, outputTokens: 120 }), 28_734);
  assert.equal(totalTokens({ inputTokens: 5, outputTokens: 3 }), 8);
  assert.equal(totalTokens({ inputTokens: "10" as unknown as number, cacheReadTokens: null, outputTokens: "2" as unknown as number }), 12);
});
