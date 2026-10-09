/**
 * 评估运行的每条用例时限（2026-10-09 用户裁定）：与 Agent 自己的运行时间上限（默认 6 小时）分开——
 *   - 评估集任务里每条用例的 Agent 运行默认 30 分钟，只算 Agent 干活的时间；最大轮数仍用 Agent 自己的；
 *   - 工作空间所有者在评估设置里改（PUT /evals/settings 的 caseTimeoutMinutes，1–120 分钟的整数），存在工作空间设置里；
 *   - 到时限的用例记为「超时」，不让整个评估任务失败，汇总里单独计数；评估运行不进运行保护的收尾轮。
 * 脚本化模型：「慢」的用例首字前等 8 秒，时限设成 3 秒（直接写工作空间设置，接口只收整数分钟）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow, findRows, stopInflightRuns, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder } from "./helpers/scripted-model.ts";

await setupTestDb("evals-case-timeout");
const model = await startScriptedModel();
const app = await startApp();
const evals = await import("../server/evals/service");
const { fakeCompleter } = await import("../server/evals/deepeval");
evals._setCompleterForTests(async () => fakeCompleter);
const stop = evals.startEvalRunner();
after(async () => {
  stop();
  evals._setCompleterForTests(undefined);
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
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "ect", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "慢吞吞", { prompt: "p", providerId: provider.id, model: "ect", memoryEnabled: false, status: "draft" });
model.setScript("ect", (i) => (stripReminder(i.lastUser).includes("慢") ? { text: "慢慢想好了", delayMs: 8000 } : { text: "马上好" }));

test("评估设置：每条用例时限默认 30 分钟；所有者可改（1–120 分钟的整数），不带这个字段时保留原值；超范围 400", async () => {
  assert.equal((await app.request("/evals/status")).body.caseTimeoutMinutes, 30);
  for (const bad of [0, 121, 1.5, "30"]) {
    const r = await app.request("/evals/settings", "PUT", { providerId: provider.id, caseTimeoutMinutes: bad });
    assert.equal(r.status, 400, `${bad} 应当被拒绝：${r.text}`);
  }
  const ok = await app.request("/evals/settings", "PUT", { providerId: provider.id, caseTimeoutMinutes: 45 });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.caseTimeoutMinutes, 45);
  const kept = await app.request("/evals/settings", "PUT", { providerId: provider.id, model: "judge-x" });
  assert.equal(kept.body.caseTimeoutMinutes, 45, "只改评判模型时时限不变");
  assert.equal((await app.request("/evals/settings", "PUT", { providerId: provider.id, caseTimeoutMinutes: 120 })).body.caseTimeoutMinutes, 120);
  assert.equal((await app.request("/evals/settings", "PUT", { providerId: provider.id, caseTimeoutMinutes: 1 })).body.caseTimeoutMinutes, 1);
  const audit = await findRows<any>("audit", { action: "eval.settings" });
  assert.equal(JSON.parse(audit.at(-1).detail).caseTimeoutMinutes, 1);
});

test("超过每条用例时限的用例记为「超时」，不让评估任务失败，汇总单独计数；评估运行不进收尾轮", async () => {
  // 接口只收整数分钟；测试直接写工作空间设置成 3 秒
  const ws = await findRow<any>("workspaces", { id: app.workspace });
  const s = JSON.parse(ws.settings || "{}");
  await updateRows("workspaces", { id: app.workspace }, { settings: JSON.stringify({ ...s, eval: { ...s.eval, caseTimeoutMinutes: 0.05 } }) });
  const set = await app.request("/evals/sets", "POST", { name: "时限", cases: [{ input: "快一点回答" }, { input: "慢慢想" }] });
  assert.equal(set.status, 201, set.text);
  const before = model.bodies.length;
  const run = await app.request("/evals/runs", "POST", { kind: "dataset", agentId: agent.id, setId: set.body.id, metrics: [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }] });
  assert.equal(run.status, 201, run.text);
  await evals._drainEvals(60_000);
  const view = (await app.request(`/evals/runs/${run.body.id}`)).body;
  assert.equal(view.status, "completed", "超时不让整个评估任务失败");
  const slow = view.results.find((r: any) => r.input === "慢慢想");
  const fast = view.results.find((r: any) => r.input === "快一点回答");
  assert.equal(fast.status, "done");
  assert.equal(slow.status, "error");
  assert.equal(slow.error, evals.CASE_TIMEOUT_ERROR);
  assert.equal(view.summary.timeouts, 1);
  assert.equal(view.summary.errors, 1);
  // 用例的 Agent 运行按「已达到运行时间上限」停下（评估运行照原上限停，不进收尾轮）
  const runs = await findRows<any>("runs", { agentId: agent.id });
  const stopped = runs.filter((r) => r.status === "cancelled");
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].error, "已达到运行时间上限");
  assert.equal(stopped[0].guard ?? null, null);
  assert.equal(model.bodies.slice(before).some((b) => b.tool_choice === "none"), false, "没有收尾轮");
  assert.ok(Number(stopped[0].finishedAt) - Number(stopped[0].createdAt) < 7000, "按用例时限（3 秒）停，不是 Agent 的 6 小时");
});
