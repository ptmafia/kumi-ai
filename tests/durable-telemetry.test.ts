/**
 * pi-durable 迁移收尾批 E2（durable 轨道，本文件自己打开 KUMI_RUNTIME=durable）：自建运行追踪。
 *   - 一次运行：kumi.run 根 → kumi.model.request（每次请求）/ kumi.tool（每次调用）→ kumi.approval.wait（等人确认）；
 *     起止用 pi 1.1.0 自带的数据（回答的 timestamp + durationMs、工具任务的 startedAt / endedAt、工具结果的 durationMs），
 *     层级与耗时一致（子 span 落在父 span 的时间范围里，确认等待算在工具调用里）；属性里没有 API Key；
 *   - 运行追踪接口（GET /runs/:id/spans，会话页「运行追踪」读它）返回的数据与上面一致；
 *   - call_agent：子运行的根 kumi.subagent 挂在父运行那次 call_agent 的 span 下，子运行的模型请求 / 工具挂在它下面，父运行的追踪里看得到整棵树；
 *   - 上下文压缩：kumi.compaction（起止取压缩任务记录）。
 */
process.env.KUMI_RUNTIME = "durable";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow, findRows } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("durable-telemetry");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const SECRET = "sk-telemetry-secret-0123456789abcdef";
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = (modelName: string, extra: Record<string, unknown> = {}) =>
  created("provider", "Scripted " + modelName, { protocol: "openai", baseUrl: model.base, model: modelName, contextWindow: 16000, maxRetries: 0, ...extra }, SECRET);
const agent = (name: string, providerId: string, modelName: string, extra: Record<string, unknown> = {}) =>
  created("agent", name, { prompt: `你是${name}`, description: `${name}的说明`, providerId, model: modelName, memoryEnabled: false, status: "draft", ...extra });
const timeTool = (approval = false) =>
  created("tool", approval ? "要确认的时间" : "当前时间", { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval, enabled: true });

async function startRun(agentId: string, input: string, sessionId?: string) {
  const sid = sessionId ?? (await app.request("/sessions", "POST", { agentId })).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}

type Span = { id: string; parentId: string | null; name: string; attributes: Record<string, any>; startedAt: number; endedAt: number; status: string; error: string | null };

/** span 在运行收尾后异步写入：等到 want 满足 */
async function spansOf(runId: string, want: (s: Span[]) => boolean): Promise<Span[]> {
  let last: Span[] = [];
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25))) {
    const r = await app.request(`/runs/${runId}/spans`);
    assert.equal(r.status, 200, r.text);
    last = r.body.spans;
    if (want(last)) return last;
  }
  assert.fail("追踪没有写全：" + JSON.stringify(last.map((s) => [s.name, s.parentId])));
}

const within = (child: Span, parent: Span, slack = 5) => {
  assert.ok(child.startedAt >= parent.startedAt - slack, `${child.name} 开始 ${child.startedAt} 早于 ${parent.name} ${parent.startedAt}`);
  assert.ok(child.endedAt <= parent.endedAt + slack, `${child.name} 结束 ${child.endedAt} 晚于 ${parent.name} ${parent.endedAt}`);
};

test("一次运行：根 → 模型请求 / 工具调用 → 确认等待；层级与耗时用 1.1.0 自带的数据，接口读出一致，属性里没有 API Key", async () => {
  model.setScript("tel-main", (i) =>
    i.toolResults.length
      ? { text: "现在是下午", usage: 12, outputTokens: 4, delayMs: 60 }
      : { calls: [{ id: "c_time", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: {} }], usage: 10, outputTokens: 2, delayMs: 40 },
  );
  const p = await provider("tel-main");
  const tool = await timeTool(true);
  const a = await agent("计时员", p.id, "tel-main", { toolIds: [tool.id] });
  const { runId } = await startRun(a.id, "几点了");
  await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = (await findRows<any>("actions", { runId }))[0];
  assert.ok(act, "有确认卡");
  const WAIT = 300;
  await new Promise((r) => setTimeout(r, WAIT));
  const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(d.status, 200, d.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);

  const spans = await spansOf(runId, (s) => s.some((x) => x.name === "kumi.run") && s.filter((x) => x.name === "kumi.model.request").length >= 2 && s.some((x) => x.name === "kumi.tool"));
  const root = spans.find((s) => s.name === "kumi.run")!;
  assert.equal(root.parentId, null);
  assert.equal(root.status, "ok");
  assert.equal(root.attributes.runId, runId);
  const run = await findRow<any>("runs", { id: runId });
  assert.equal(root.startedAt, Number(run.createdAt), "根的开始时间 = 运行行的 createdAt");

  // 模型请求：两次，都挂在根下；耗时 = 回答上的 durationMs（脚本模型首字前各等了 40 / 60 毫秒）
  const reqs = spans.filter((s) => s.name === "kumi.model.request");
  assert.equal(reqs.length, 2);
  for (const r of reqs) {
    assert.equal(r.parentId, root.id);
    assert.equal(typeof r.attributes.durationMs, "number");
    assert.equal(r.endedAt - r.startedAt, Math.round(r.startedAt + r.attributes.durationMs) - r.startedAt);
    assert.ok(r.attributes.durationMs >= 35, "请求耗时含首字前的等待：" + r.attributes.durationMs);
    assert.equal(r.attributes.model, "tel-main");
    within(r, root);
  }
  assert.deepEqual(reqs.map((r) => [r.attributes.inputTokens, r.attributes.outputTokens]), [[10, 2], [12, 4]]);

  // 工具调用：挂在根下，起止 = 工具任务的 startedAt / endedAt（含确认等待），执行耗时 = 工具结果的 durationMs
  const toolSpans = spans.filter((s) => s.name === "kumi.tool");
  assert.equal(toolSpans.length, 1);
  const t = toolSpans[0];
  assert.equal(t.parentId, root.id);
  assert.equal(t.attributes.toolCallId, "c_time");
  assert.equal(typeof t.attributes.durationMs, "number");
  assert.ok(t.endedAt - t.startedAt >= WAIT, "工具调用的时长包含确认等待：" + (t.endedAt - t.startedAt));
  assert.ok(t.attributes.durationMs < t.endedAt - t.startedAt, "执行耗时不含确认等待");
  within(t, root);
  assert.ok(t.startedAt >= reqs[0].endedAt - 5 && t.endedAt <= reqs[1].startedAt + 5, "工具在两次请求之间");

  // 确认等待：挂在工具 span 下，时长至少是等人的那段
  const wait = spans.find((s) => s.name === "kumi.approval.wait")!;
  assert.ok(wait, "有确认等待 span");
  assert.equal(wait.parentId, t.id);
  assert.equal(wait.attributes.decision, "approved");
  assert.ok(wait.endedAt - wait.startedAt >= WAIT - 20, "等待时长：" + (wait.endedAt - wait.startedAt));
  within(wait, t);

  // 脱敏：所有属性 / 错误里都没有 API Key
  assert.ok(!JSON.stringify(spans).includes(SECRET), "追踪里不该出现 API Key");
  // 库里同样（readSpans 与表一致）
  assert.equal((await findRows("spans", { runId })).length, spans.length);
});

test("拒绝确认：确认等待记 rejected，工具调用记为失败", async () => {
  model.setScript("tel-reject", (i) => (i.toolResults.length ? { text: "好的，不查了" } : { calls: [{ id: "c_no", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: {} }] }));
  const p = await provider("tel-reject");
  const tool = await timeTool(true);
  const a = await agent("被拒的", p.id, "tel-reject", { toolIds: [tool.id] });
  const { runId } = await startRun(a.id, "几点了");
  await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = (await findRows<any>("actions", { runId }))[0];
  assert.equal((await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "不用了" })).status, 200);
  assert.equal((await app.waitRun(runId)).status, "completed");
  const spans = await spansOf(runId, (s) => s.some((x) => x.name === "kumi.run") && s.some((x) => x.name === "kumi.approval.wait") && s.some((x) => x.name === "kumi.tool"));
  const wait = spans.find((s) => s.name === "kumi.approval.wait")!;
  assert.equal(wait.attributes.decision, "rejected");
  const t = spans.find((s) => s.name === "kumi.tool")!;
  assert.equal(wait.parentId, t.id);
  assert.equal(t.status, "error");
  assert.ok(t.error, "失败原因");
});

test("call_agent：子运行的根 kumi.subagent 挂在 call_agent 的 span 下，子运行的请求 / 工具挂在它下面；父运行的追踪里有整棵树", async () => {
  model.setScript("tel-parent", (i) =>
    i.toolResults.length ? { text: "父总结:" + i.toolResults[0].content } : { calls: [{ id: "c_delegate", name: "call_agent", args: { name: "报时员", input: "看看几点" } }] },
  );
  model.setScript("tel-child", (i) => (i.toolResults.length ? { text: "子回复:下午" } : { calls: [{ id: "c_child_time", name: (tools) => tools.find((t) => t.startsWith("tool_")), args: {} }] }));
  const pp = await provider("tel-parent");
  const cp = await provider("tel-child");
  const tool = await timeTool(false);
  const child = await agent("报时员", cp.id, "tel-child", { toolIds: [tool.id] });
  const parent = await agent("调度", pp.id, "tel-parent", { subAgentIds: [child.id] });
  const { runId } = await startRun(parent.id, "几点了");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const [childRow] = await findRows<any>("runs", { parentRunId: runId });
  assert.ok(childRow);

  const spans = await spansOf(runId, (s) => s.some((x) => x.name === "kumi.run") && s.some((x) => x.name === "kumi.subagent") && s.filter((x) => x.name === "kumi.tool").length >= 2);
  const root = spans.find((s) => s.name === "kumi.run")!;
  const delegate = spans.find((s) => s.name === "kumi.tool" && s.attributes.toolCallId === "c_delegate")!;
  assert.equal(delegate.parentId, root.id);
  const sub = spans.find((s) => s.name === "kumi.subagent")!;
  assert.equal(sub.parentId, delegate.id, "子运行挂在 call_agent 调用下");
  assert.equal(sub.attributes.runId, childRow.id);
  assert.equal(sub.attributes.agentName, "报时员");
  assert.equal(sub.startedAt, Number(childRow.createdAt));
  within(sub, delegate, 50);
  // 子运行的模型请求与工具挂在 kumi.subagent 下
  const childReqs = spans.filter((s) => s.name === "kumi.model.request" && s.parentId === sub.id);
  assert.equal(childReqs.length, 2, JSON.stringify(spans.map((s) => [s.name, s.parentId === sub.id])));
  assert.ok(childReqs.every((r) => r.attributes.model === "tel-child"));
  const childTool = spans.find((s) => s.name === "kumi.tool" && s.attributes.toolCallId === "c_child_time")!;
  assert.equal(childTool.parentId, sub.id);
  for (const s of [...childReqs, childTool]) within(s, sub, 50);
  // 父运行自己的请求挂在根下
  assert.equal(spans.filter((s) => s.name === "kumi.model.request" && s.parentId === root.id).length, 2);
  // 子运行单独看也能看到自己的（以 kumi.subagent 为根）
  const own = (await app.request(`/runs/${childRow.id}/spans`)).body.spans as Span[];
  assert.ok(own.some((s) => s.id === sub.id) && !own.some((s) => s.name === "kumi.run"));
});

test("工具内部的子 span（show_card 的数字核对）挂在这次调用的 span 下", async () => {
  model.setScript("tel-card", (i) =>
    i.toolResults.length ? { text: "好" } : { calls: [{ id: "c_card", name: "show_card", args: { type: "checklist", title: "清单", data: { items: [{ id: "a", text: "第一项" }] } } }] },
  );
  const p = await provider("tel-card");
  const a = await agent("出卡的", p.id, "tel-card");
  const { runId } = await startRun(a.id, "出张卡");
  assert.equal((await app.waitRun(runId)).status, "completed");
  const spans = await spansOf(runId, (s) => s.some((x) => x.name === "kumi.run") && s.some((x) => x.name === "kumi.card.verify") && s.some((x) => x.name === "kumi.tool"));
  const t = spans.find((s) => s.name === "kumi.tool" && s.attributes.toolCallId === "c_card")!;
  const verify = spans.find((s) => s.name === "kumi.card.verify")!;
  assert.equal(verify.parentId, t.id);
  assert.equal(verify.attributes.type, "checklist");
  within(verify, t);
});

test("上下文压缩：kumi.compaction 挂在运行的根下，起止取压缩任务记录", async () => {
  // 窗口很小、每次都报很多输入 tokens：第二次运行前触发压缩（摘要请求也由脚本模型回答）
  model.setScript("tel-compact", (i) => (/summar|摘要|总结|checkpoint/i.test(i.system + JSON.stringify(i.messages).slice(0, 4000)) && !i.tools.length ? { text: "这是摘要", usage: 50 } : { text: "回答" + "很长的内容。".repeat(40), usage: 4000, outputTokens: 150 }));
  const p = await provider("tel-compact", { contextWindow: 4096 });
  const a = await agent("压缩员", p.id, "tel-compact", { maxTokens: 256 });
  let sessionId: string | undefined;
  let found: Span | undefined;
  let lastRun = "";
  for (let i = 0; i < 6 && !found; i++) {
    const r = await startRun(a.id, `第 ${i} 轮：` + "请继续扩充对话内容以撑大上下文。".repeat(100), sessionId);
    sessionId = r.sessionId;
    lastRun = r.runId;
    const done = await app.waitRun(r.runId);
    assert.equal(done.status, "completed", done.error);
    const spans = await spansOf(r.runId, (s) => s.some((x) => x.name === "kumi.run"));
    await new Promise((res) => setTimeout(res, 100));
    const again = (await app.request(`/runs/${r.runId}/spans`)).body.spans as Span[];
    found = again.find((s) => s.name === "kumi.compaction");
    if (found) {
      const root = spans.find((s) => s.name === "kumi.run")!;
      assert.equal(found.parentId, root.id);
      assert.ok(found.endedAt >= found.startedAt);
      assert.ok(["threshold", "overflow", "manual"].includes(found.attributes.reason), JSON.stringify(found.attributes));
      assert.ok(found.attributes.entries > 0);
    }
  }
  assert.ok(found, "几轮之后应当压缩过一次：" + lastRun);
});
