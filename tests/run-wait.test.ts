/**
 * 运行用时不算等你的时间（第四轮真实模型走查后裁定，docs/ui-patterns.md「运行中与等待」）：
 *   - human-wait 按运行记「在等人」的区间：重叠的等待只算一次；子运行的等待也记在顶层运行上；
 *   - 等待开始 / 结束各向顶层运行发一条 run_wait { waitedMs, waitingSince }（前端重放这条事件，刷新后计时一致）；
 *   - 等待结束时写 runs.waitedMs；会话详情的 runs[] 带 waitedMs（前端「用时」= 结束 − 开始 − waitedMs）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRow } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("run-wait");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { openWait, runWaitState, waitPublished } = await import("../server/engine/human-wait.ts");
const { cascadeParent } = await import("../server/engine/run-tree.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Events } = await import("../server/db/entities.ts");
after(async () => {
  for (const rid of [...harnessRuns.keys()]) abortRunCascade(rid);
  await Promise.allSettled([...harnessRuns.values()]);
  await app.close();
  await model.close();
  await teardownTestDb();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("钟：重叠的两个等待只算一次；子运行的等待记在顶层上；正在等时给出开始等的时刻", async () => {
  cascadeParent.set("child_w", "root_w");
  try {
    const a = openWait({ actionId: "w_a", runId: "child_w", onRelease: () => "x" });
    const t0 = Date.now();
    assert.ok(runWaitState("root_w").waitingSince! >= t0 - 5, "顶层也在等");
    await sleep(120);
    const b = openWait({ actionId: "w_b", runId: "root_w", onRelease: () => "x" });
    await sleep(120);
    a.settle("ok");
    assert.notEqual(runWaitState("root_w").waitingSince, null, "还有一个在等");
    assert.ok(runWaitState("child_w").waitedMs >= 200, "子运行自己的钟停了");
    await sleep(120);
    b.settle("ok");
    const root = runWaitState("root_w");
    assert.equal(root.waitingSince, null);
    assert.ok(root.waitedMs >= 340 && root.waitedMs < 600, `重叠只算一次：${root.waitedMs}`);
    // 重复落定、撤销登记都不会再算一遍
    a.settle("again");
    b.unregister();
    assert.equal(runWaitState("root_w").waitedMs, root.waitedMs);
  } finally {
    cascadeParent.delete("child_w");
  }
});

// 真实运行：ask_user 等 ~600ms 才回答
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "wait-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "策划", { prompt: "你帮用户做活动策划", providerId: provider.id, model: "wait-model", memoryEnabled: false, status: "draft" });
const ask = { title: "预算多少？", form: { type: "object", properties: { budget: { type: "number", title: "预算" } }, required: ["budget"] } };
model.setScript("wait-model", (i: ScriptInput) => (i.toolResults.length ? { text: "好的，按这个预算来。" } : { calls: [{ id: "call_ask", name: "ask_user", args: ask }] }));

test("ask_user 等了 600ms：run_wait 先给开始等的时刻、再给累计；runs.waitedMs 落库；会话详情的 runs[] 带 waitedMs", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "帮我做个活动" });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  const run = await app.waitRun(runId, (x) => x.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  await sleep(600);
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { values: { budget: 50000 } })).status, 200);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  await waitPublished(runId);

  const waits = (await repo(Events).find({ where: { runId, type: "run_wait" }, order: { id: "ASC" } })).map((e) => JSON.parse(e.data));
  assert.equal(waits.length, 2, JSON.stringify(waits));
  assert.equal(typeof waits[0].waitingSince, "number");
  assert.equal(waits[0].waitedMs, 0);
  assert.equal(waits[1].waitingSince, null);
  assert.ok(waits[1].waitedMs >= 550, `累计：${waits[1].waitedMs}`);

  const row = await findRow("runs", { id: runId });
  assert.equal(Number(row.waitedMs), waits[1].waitedMs);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const info = detail.body.runs.find((x: any) => x.id === runId);
  assert.equal(info.waitedMs, waits[1].waitedMs);
  assert.ok(info.finishedAt - info.createdAt - info.waitedMs < info.finishedAt - info.createdAt, "用时扣掉等你的时间");
});
