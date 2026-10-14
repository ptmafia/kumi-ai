/**
 * 临时子任务的界面（docs/ui-patterns.md「工作卡片 · 同时做几件事」）：
 *   - runState：subagent_started / subagent_finished 带 subtask 时记进 LiveState.subtasks（call_agent 的不带，不动）；
 *   - buildTurns：「同时做 3 件事」一步下面每件一行（标题、状态、用时），运行中按实时事件与转发的工具步骤、刷新后按工具结果的
 *     details 与 subRuns 的转录；排队中的写「排队中」；某件有确认卡在等时那一行和这一步都是「等待你确认」；
 *   - WorkCard：在做时「同时做 3 件事」默认展开看到每件；做完后展开有降级说明、每件的目标、没做成的原因、用量。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildTurns, type BuildInput } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { initialLive, liveReducer } from "../src/features/conversation/runState.ts";
import { workLayout } from "../src/features/conversation/workLayout.ts";
import { WorkCard } from "../src/features/conversation/WorkCard.tsx";
import { subtaskDegradedText } from "../src/features/conversation/subtaskSteps.ts";
import { ApprovalCard, approvalOrigin } from "../src/features/conversation/ApprovalCard.tsx";
import type { SubtaskDetails } from "../shared/subtasks.ts";

const label = createLabeler([] as any, new Map());
let seq = 0;
const at = () => 1000 + ++seq * 1000;
const TASKS = [
  { title: "Meta 上周表现", goal: "分析 Meta 上周表现", tools: ["compute_metric"] },
  { title: "Google 上周表现", goal: "分析 Google 上周表现", tools: ["compute_metric"] },
  { title: "Shopify 上周表现", goal: "分析 Shopify 上周表现", tools: ["compute_metric"] },
];
const user = (text: string): any => ({ id: `u${++seq}`, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: at() });
const call = (): any => ({
  id: `a${++seq}`,
  role: "assistant",
  content: "",
  data: { role: "assistant", content: [{ type: "toolCall", id: "c_sub", name: "run_subtasks", arguments: { tasks: TASKS } }], stopReason: "toolUse", timestamp: at() },
  runId: "r1",
  createdAt: at(),
});
const result = (details: SubtaskDetails): any => ({
  id: "t-c_sub",
  role: "toolResult",
  content: "{}",
  data: { role: "toolResult", toolCallId: "c_sub", toolName: "run_subtasks", content: [{ type: "text", text: "{}" }], isError: false, details, timestamp: at(), durationMs: 9000 },
  runId: "r1",
  createdAt: at(),
});
const answer = (text: string): any => ({ id: `a${++seq}`, role: "assistant", content: text, data: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: at() }, runId: "r1", createdAt: at() });
const build = (messages: any[], o: Partial<BuildInput> = {}) => buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, ...o });
const stepOf = (turn: any) => turn.items.flatMap((i: any) => (i.type === "steps" ? i.steps : [])).find((s: any) => s.toolName === "run_subtasks");

test("runState：带 subtask 的开始 / 结束事件记进 subtasks；call_agent 的不带，不动", () => {
  let s = initialLive([], "r1");
  const ev = (id: number, type: string, data: any) => liveReducer(s, { type: "event", epoch: s.epoch, event: { id, type, data, createdAt: 5000 + id } });
  s = ev(1, "subagent_started", { agent: "Meta 上周表现", runId: "run_a", subtask: { callId: "c_sub", index: 0, title: "Meta 上周表现", total: 3, parallel: 2 } });
  s = ev(2, "subagent_started", { agent: "小助手", runId: "run_x" });
  assert.deepEqual(Object.keys(s.subtasks), ["run_a"]);
  assert.equal(s.subtasks.run_a.status, "running");
  assert.equal(s.subtasks.run_a.startedAt, 5001);
  s = ev(3, "subagent_finished", { agent: "Meta 上周表现", runId: "run_a", status: "completed", subtask: { callId: "c_sub", index: 0, title: "Meta 上周表现", total: 3, parallel: 2, durationMs: 4200 } });
  assert.deepEqual([s.subtasks.run_a.status, s.subtasks.run_a.durationMs, s.subtasks.run_a.parallel], ["completed", 4200, 2]);
  // 新的一次发送清空
  s = liveReducer(s, { type: "sent", runId: "r2", input: "x" });
  assert.deepEqual(s.subtasks, {});
});

test("运行中：每件一行——在做的挂转发来的步骤、做完的写用时、还没开始的「排队中」；有确认卡在等的那件与这一步都是「等待你确认」", () => {
  const messages = [user("分别分析 Meta、Google、Shopify 上周表现再出总复盘"), call()];
  const tools = {
    f1: { callId: "f1", name: "Meta 上周表现 · compute_metric", args: { metric: "roas" }, status: "done" as const, startedAt: 10, finishedAt: 20, result: { content: [{ type: "text", text: "{}" }] } },
    f2: { callId: "f2", name: "Meta 上周表现 · tool_pause", args: {}, status: "running" as const, startedAt: 30 },
  };
  const subtasks = {
    run_a: { runId: "run_a", callId: "c_sub", index: 0, title: "Meta 上周表现", total: 3, parallel: 2, status: "running" as const, startedAt: 1 },
    run_b: { runId: "run_b", callId: "c_sub", index: 1, title: "Google 上周表现", total: 3, parallel: 2, status: "completed" as const, startedAt: 1, durationMs: 4200 },
  };
  const approvals = [{ actionId: "act1", name: "Meta 上周表现 · 暂停广告", tool: "tool_pause", args: {} }] as any;
  const [turn] = build(messages, { running: true, tools, subtasks, approvals });
  const step = stepOf(turn);
  assert.equal(step.name, "同时做 3 件事");
  assert.equal(step.status, "awaiting");
  assert.deepEqual(step.children.map((c: any) => [c.name, c.status, !!c.queued]), [["Meta 上周表现", "awaiting", false], ["Google 上周表现", "done", false], ["Shopify 上周表现", "running", true]]);
  assert.equal(step.children[1].durationMs, 4200);
  assert.deepEqual(step.children[0].children.map((c: any) => [c.toolName, c.status]), [["compute_metric", "done"], ["tool_pause", "awaiting"]]);
  // 工作卡片：这一步是一行，状态「等待确认」
  const card = workLayout(turn).card!;
  assert.equal(card.state, "waiting");
  const html = renderToStaticMarkup(h(WorkCard, { card, task: { doing: "正在分析三个平台" } }));
  assert.match(html, /data-work-subtasks="3"/);
  assert.match(html, /同时做 3 件事/);
  // 在做的时候默认展开：每件一行
  assert.match(html, /data-work-subtask="Meta 上周表现"/);
  assert.match(html, /data-work-subtask="Shopify 上周表现"[\s\S]*?排队中/);
  assert.match(html, /等待你确认/);
});

test("刷新后：按工具结果的 details 与 subRuns 重建每件的状态、用时与步骤；没做成的写原因；降级说明", () => {
  const details: SubtaskDetails = {
    parallel: 1,
    degraded: "serial",
    budget: { tokens: 1_200_000, used: 3000 },
    subtasks: [
      { index: 0, title: "Meta 上周表现", goal: "分析 Meta 上周表现", status: "completed", runId: "run_a", durationMs: 3000, tools: ["compute_metric"], usage: { inputTokens: 900, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, credits: 0 } },
      { index: 1, title: "Google 上周表现", goal: "分析 Google 上周表现", status: "failed", runId: "run_b", durationMs: 1000, tools: ["compute_metric"], error: "模型出错" },
      { index: 2, title: "Shopify 上周表现", goal: "分析 Shopify 上周表现", status: "skipped", tools: ["compute_metric"], error: "这一批子任务的用量到了上限，这件没有开始" },
    ],
  };
  const subMsgs = (goal: string) => [
    { id: `s${++seq}`, role: "user", content: goal, data: { role: "user", content: [{ type: "text", text: goal }] }, createdAt: at() },
    { id: `s${++seq}`, role: "assistant", content: "", data: { role: "assistant", content: [{ type: "toolCall", id: `m${seq}`, name: "compute_metric", arguments: { metric: "roas" } }], stopReason: "toolUse", timestamp: at() }, createdAt: at() },
    { id: `s${++seq}`, role: "toolResult", content: "{}", data: { role: "toolResult", toolCallId: `m${seq - 1}`, toolName: "compute_metric", content: [{ type: "text", text: "{}" }], isError: false, timestamp: at() }, createdAt: at() },
  ];
  const subRuns = [
    { runId: "run_a", lane: "conv:2", parentRunId: "r1", parentToolCallId: "c_sub", agentId: "k", agentName: "Meta 上周表现", status: "completed", error: null, messages: subMsgs("分析 Meta 上周表现") as any, startedAt: 1, finishedAt: 3001 },
    { runId: "run_b", lane: "conv:3", parentRunId: "r1", parentToolCallId: "c_sub", agentId: "k", agentName: "Google 上周表现", status: "failed", error: "x", messages: [] as any, startedAt: 1, finishedAt: 1001 },
  ];
  const [turn] = build([user("分别分析三个平台"), call(), result(details), answer("总复盘：Meta 不错，Google 没取到。")], { subRuns });
  const step = stepOf(turn);
  assert.deepEqual(step.children.map((c: any) => [c.name, c.status, c.durationMs]), [["Meta 上周表现", "done", 3000], ["Google 上周表现", "error", 1000], ["Shopify 上周表现", "stopped", undefined]]);
  assert.equal(step.children[0].children.length, 1, "Meta 的步骤来自子运行的转录");
  assert.equal(step.children[0].children[0].toolName, "compute_metric");
  assert.equal(step.children[1].result, "没做成");
  assert.equal(step.children[2].result, "用量到了上限，没有开始");
  assert.match(subtaskDegradedText(details)!, /按顺序做了/);
  assert.match(subtaskDegradedText({ ...details, degraded: "busy" })!, /没有开始/);
  assert.equal(subtaskDegradedText({ ...details, degraded: undefined }), null);
  // 卡片收起时是一行，做完后「同时做 3 件事」不默认展开
  const card = workLayout(turn).card!;
  assert.equal(card.state, "done");
  const html = renderToStaticMarkup(h(WorkCard, { card, defaultExpanded: true }));
  assert.match(html, /同时做 3 件事/);
  assert.doesNotMatch(html, /data-work-subtask="Meta/);
});

test("确认卡：来自子任务的写明「来自子任务 · <标题>」，标题里去掉前缀；call_agent 的照旧「来自子 Agent」", () => {
  const a = { actionId: "act1", name: "Meta 上周表现 · 暂停广告", tool: "tool_pause", agentId: "kumi", subtask: "Meta 上周表现", args: { platform: "meta" } } as any;
  const o = approvalOrigin(a, "kumi", () => "Kumi");
  assert.deepEqual(o, { source: "Meta 上周表现", label: "暂停广告" });
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: a, source: o.source, label: o.label, timeoutSeconds: 1800, canEdit: true, onDecide: () => undefined } as any));
  assert.match(html, /来自子任务 · Meta 上周表现/);
  assert.doesNotMatch(html, /来自子 Agent/);
  // 自己的调用（agentId 相同、没有 subtask）：名字原样
  assert.deepEqual(approvalOrigin({ ...a, subtask: undefined, name: "MCP · 查询" }, "kumi", () => "Kumi"), { source: null, label: "MCP · 查询" });
});

test("设置：「并行子任务」默认 4、夹到 1–8，草稿与保存来回不丢", async () => {
  const { kumiPermissionsOf } = await import("../shared/assistant.ts");
  const { permissionsDraftOf, permissionsPayload } = await import("../src/features/settings/assistant/model.ts");
  assert.equal(kumiPermissionsOf(undefined).limits.parallelSubtasks, 4);
  assert.equal(kumiPermissionsOf({ limits: { parallelSubtasks: 99 } }).limits.parallelSubtasks, 8);
  assert.equal(kumiPermissionsOf({ limits: { parallelSubtasks: 0 } }).limits.parallelSubtasks, 1);
  assert.equal(kumiPermissionsOf({ limits: { parallelSubtasks: "3" } }).limits.parallelSubtasks, 4, "不是数字按默认");
  const d = permissionsDraftOf({ limits: { parallelSubtasks: 2 } });
  assert.equal(d.limits.parallelSubtasks, 2);
  assert.equal(permissionsPayload({ ...d, limits: { ...d.limits, parallelSubtasks: 6 } }).limits.parallelSubtasks, 6);
});
