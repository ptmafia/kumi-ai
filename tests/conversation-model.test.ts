import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createLabeler,
  buildMcpNameMap,
  splitForwardedName,
} from "../src/features/conversation/labels.ts";
import { INTERRUPTED_TEXT, argsSummary, buildTurns, interruptedText, lastSettledRun, summarizeSteps, stepArtifactIds } from "../src/features/conversation/model.ts";
import type { ChatMessage } from "../shared/types";

const resources: any[] = [
  { id: "tool_aaaaaaaaaaaa_xyz123456789", kind: "tool", name: "示例营销指标", data: {} },
  { id: "mcp_resource_12345678", kind: "mcp", name: "ads", data: { tools: [{ name: "update_bid" }] } },
];
const mcpKey = "mcp_" + "12345678" + "_" + createHash("sha256").update("update_bid").digest("hex").slice(0, 8);

let seq = 0;
const msg = (role: string, data: any, content = ""): ChatMessage => ({
  id: `m${++seq}`,
  role,
  content,
  data: { role, ...data },
  runId: "",
  createdAt: data.timestamp ?? 0,
});
const user = (text: string, ts: number) => msg("user", { content: [{ type: "text", text }], timestamp: ts }, text);
const call = (id: string, name: string, args: any, ts: number) =>
  msg("assistant", { content: [{ type: "toolCall", id, name, arguments: args }], stopReason: "toolUse", usage: { totalTokens: 0 }, timestamp: ts });
const result = (id: string, name: string, text: string, ts: number, isError = false) =>
  msg("toolResult", { toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: ts });
const reply = (text: string, ts: number, tokens = 0) =>
  msg("assistant", { content: [{ type: "text", text }], stopReason: "stop", usage: { totalTokens: tokens }, timestamp: ts }, text);

const label = createLabeler(resources as any, new Map([[mcpKey, "ads / update_bid"]]));
const empty = { running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label };

test("labels：内置工具、业务工具、MCP、未知名", () => {
  // 技能不露标识（一致性审查附录 A-9）：有资源时用 SKILL.md 标题，没有时把标识变得可读
  assert.deepEqual(label("load_skill", { name: "landing-page-diagnosis" }), { kind: "skill", kindLabel: "技能", name: "Landing page diagnosis" });
  assert.equal(createLabeler([{ id: "s1", kind: "skill", name: "landing-page-diagnosis", data: { title: "落地页诊断" } } as any])("load_skill", { name: "landing-page-diagnosis" }).name, "落地页诊断");
  assert.deepEqual(label("tool_" + "xyz123456789", {}), { kind: "tool", kindLabel: "工具", name: "示例营销指标" });
  assert.deepEqual(label(mcpKey, {}), { kind: "mcp", kindLabel: "MCP", name: "ads / update_bid" });
  assert.deepEqual(label("call_agent", { name: "投放执行员", input: "x" }), { kind: "subagent", kindLabel: "子 Agent", name: "投放执行员" });
  assert.deepEqual(label("create_artifact", { title: "报告" }), { kind: "artifact", kindLabel: "资产", name: "报告" });
  assert.deepEqual(label("weird_tool", {}), { kind: "tool", kindLabel: "工具", name: "weird_tool" });
});

test("labels：系统集成的动作按 int_<集成 id 后 8 位>_<动作名> 还原成「集成名 · 动作标题」；不认识的 int_ 显示内部名", () => {
  const l = createLabeler([{ id: "integration_0123456789abcdef", kind: "integration", name: "Sheets", data: { actions: [{ name: "append_row", title: "追加一行" }, { name: "list" }] } }] as any);
  const sheets = { id: "integration_0123456789abcdef", name: "Sheets" };
  assert.deepEqual(l("int_89abcdef_append_row", {}), { kind: "tool", kindLabel: "系统集成", name: "Sheets · 追加一行", integration: sheets });
  assert.deepEqual(l("int_89abcdef_list", {}), { kind: "tool", kindLabel: "系统集成", name: "Sheets · list", integration: sheets });
  assert.deepEqual(l("int_00000000_x", {}), { kind: "tool", kindLabel: "系统集成", name: "int_00000000_x" });
});

test("buildMcpNameMap 用 SHA-256 前 8 位按后端的规则还原 MCP 工具名", async () => {
  const map = await buildMcpNameMap(resources as any);
  assert.equal(map.get(mcpKey), "ads · update bid");
});

test("splitForwardedName 拆出子 Agent 前缀", () => {
  assert.deepEqual(splitForwardedName("投放执行员 · ads / update_bid"), { agent: "投放执行员", name: "ads / update_bid" });
  assert.equal(splitForwardedName("示例营销指标"), null);
});

test("argsSummary：取前两个参数，跳过 content、draftId、more 这类大字段", () => {
  assert.equal(argsSummary("tool_x", { range: "7d", breakdown: "device", extra: 1 }), "range: 7d, breakdown: device");
  assert.equal(argsSummary("tool_x", { title: "报告", content: "<html>…", more: true }), "title: 报告");
  assert.equal(argsSummary("create_artifact", { title: "报告", content: "<html>…" }), "", "内置工具的步骤名已经是人话，不跟原始参数（UX 审查 #5）");
  assert.equal(argsSummary("call_agent", { name: "A", input: "将移动端出价下调 10%" }), "“将移动端出价下调 10%”");
  // 本体构建类工具：步骤名已经是人话，不跟原始参数（日文界面曾露出「changes: [{"op":…」）
  assert.equal(argsSummary("save_ontology", { changes: [{ op: "add", kind: "type" }] }), "");
  assert.equal(argsSummary("propose_ontology_changes", { changes: [{ op: "add" }] }), "");
  assert.equal(argsSummary("propose_type_from_data", { title: "达人", file: "up_1" }), "");
  assert.equal(argsSummary("run_ontology_checks", { ontology: "core" }), "");
  assert.equal(argsSummary("save_benchmark_questions", { questions: [{ input: "x" }] }), "");
});

test("buildTurns：一轮 = 一条用户消息 + 之后的回复；工具调用与结果配对成步骤并算耗时", () => {
  const messages = [
    user("诊断一下", 1000),
    call("c1", "load_skill", { name: "landing-page-diagnosis" }, 1100),
    result("c1", "load_skill", "{}", 1300),
    call("c2", "tool_xyz123456789", { period: "7d" }, 1400),
    result("c2", "tool_xyz123456789", '{"cvr":0.02}', 2200),
    reply("访问增加了 20%", 2300, 120),
  ];
  const turns = buildTurns({ ...empty, messages });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user?.text, "诊断一下");
  const [steps, text] = turns[0].items;
  assert.equal(steps.type, "steps");
  if (steps.type !== "steps") return;
  assert.deepEqual(steps.steps.map((s) => [s.kind, s.name, s.status, s.durationMs]), [
    ["skill", "Landing page diagnosis", "done", 200],
    ["tool", "示例营销指标", "done", 800],
  ]);
  assert.equal(steps.steps[1].result, '{"cvr":0.02}');
  assert.deepEqual(text, { type: "text", id: text.id, markdown: "访问增加了 20%", streaming: false, tokens: 120, createdAt: 2300 });
});

test("buildTurns：失败的工具标为 error；运行已结束但没有结果的标为 stopped", () => {
  const messages = [user("a", 1), call("c1", "tool_xyz123456789", {}, 2), result("c1", "tool_xyz123456789", "boom", 3, true), call("c2", "load_skill", { name: "s" }, 4)];
  const turns = buildTurns({ ...empty, messages });
  const steps = turns[0].items.filter((i) => i.type === "steps").flatMap((i: any) => i.steps);
  assert.deepEqual(steps.map((s: any) => s.status), ["error", "stopped"]);
});

test("buildTurns：运行中，没有结果的步骤是 running；与待审批项参数一致的步骤是 awaiting，审批卡插在步骤后面", () => {
  const messages = [user("调出价", 1), call("c1", "mcp_12345678_x", {}, 2), call("c2", "tool_xyz123456789", { bid: -10 }, 3)];
  const approvals = [{ actionId: "a1", name: "示例营销指标", tool: "tool_xyz123456789", agentId: "ag", args: { bid: -10 } }];
  const turns = buildTurns({ ...empty, messages, running: true, approvals });
  const items = turns[0].items;
  const steps = items.filter((i) => i.type === "steps").flatMap((i: any) => i.steps);
  assert.deepEqual(steps.map((s: any) => s.status), ["running", "awaiting"]);
  assert.equal(items[items.length - 1].type, "approvals");
  assert.equal(turns[0].running, true);
});

test("buildTurns：子 Agent 转发来的工具事件缩进挂在对应的 call_agent 步骤下", () => {
  const messages = [user("委派", 1), call("c1", "call_agent", { name: "投放执行员", input: "下调出价" }, 2)];
  const tools = {
    c1: { callId: "c1", name: "调用子 Agent", args: {}, status: "running", startedAt: 2 },
    k1: { callId: "k1", name: "投放执行员 · ads / get_campaigns", args: {}, status: "done", startedAt: 3, finishedAt: 5 },
  } as any;
  const turns = buildTurns({ ...empty, messages, running: true, tools });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.kind, "subagent");
  assert.deepEqual(step.children.map((c: any) => [c.name, c.status, c.kind]), [["ads / get_campaigns", "done", "mcp"]]);
});

test("buildTurns：流式文本放在最后一轮末尾，标 streaming，不做资产识别", () => {
  const partial = "```html\n<!doctype html><html><body>半截";
  const turns = buildTurns({ ...empty, messages: [user("做个页面", 1)], running: true, partial });
  const last = turns[0].items.at(-1) as any;
  assert.equal(last.type, "text");
  assert.equal(last.streaming, true);
});

test("buildTurns：运行错误追加在最后一轮；notice 追加在最后一轮", () => {
  const notices = [{ id: "n1", tone: "info" as const, text: "较早的对话已压缩为摘要" }];
  const turns = buildTurns({ ...empty, messages: [user("a", 1)], notices, error: "模型服务返回 429" });
  assert.deepEqual(turns[0].items.map((i) => i.type), ["notice", "error"]);
});

test("buildTurns：没有消息但有错误时，单独生成一轮来显示错误", () => {
  const turns = buildTurns({ ...empty, messages: [], error: "发送失败" });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, null);
  assert.equal(turns[0].items[0].type, "error");
});

test("buildTurns：create_artifact 成功后，从结果 JSON 里解析出资源 id", () => {
  const messages = [user("存成资产", 1), call("c1", "create_artifact", { title: "报告", content: "<html>" }, 2), result("c1", "create_artifact", '{\n  "created": true,\n  "id": "artifact_9",\n  "name": "报告"\n}', 3)];
  const turns = buildTurns({ ...empty, messages });
  assert.equal((turns[0].items[0] as any).steps[0].artifactId, "artifact_9");
  assert.deepEqual([...stepArtifactIds(turns)], ["artifact_9"]);
});

test("F1 buildTurns：同一轮里两次调用同一个子 Agent，转发来的子步骤按时间区间归属到各自的调用下", () => {
  const messages = [
    user("委派两次", 1),
    call("c1", "call_agent", { name: "投放执行员", input: "第一次" }, 2),
    call("c2", "call_agent", { name: "投放执行员", input: "第二次" }, 30),
  ];
  const tools = {
    c1: { callId: "c1", name: "调用子 Agent", args: {}, status: "done", startedAt: 2, finishedAt: 20 },
    c2: { callId: "c2", name: "调用子 Agent", args: {}, status: "running", startedAt: 30 },
    k1: { callId: "k1", name: "投放执行员 · ads / get_campaigns", args: {}, status: "done", startedAt: 10, finishedAt: 15 },
    k2: { callId: "k2", name: "投放执行员 · ads / update_bid", args: {}, status: "running", startedAt: 35 },
  } as any;
  const turns = buildTurns({ ...empty, messages, running: true, tools });
  const [c1step, c2step] = (turns[0].items[0] as any).steps;
  assert.deepEqual(c1step.children.map((c: any) => c.name), ["ads / get_campaigns"]);
  assert.deepEqual(c2step.children.map((c: any) => c.name), ["ads / update_bid"]);
});

test("F1 buildTurns：子 Agent 名称本身含「 · 」时仍能正确挂靠转发来的步骤", () => {
  const messages = [user("委派", 1), call("c1", "call_agent", { name: "增长 · 投放", input: "x" }, 2)];
  const tools = {
    c1: { callId: "c1", name: "调用子 Agent", args: {}, status: "running", startedAt: 2 },
    k1: { callId: "k1", name: "增长 · 投放 · ads / x", args: {}, status: "done", startedAt: 3, finishedAt: 5 },
  } as any;
  const turns = buildTurns({ ...empty, messages, running: true, tools });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.name, "增长 · 投放");
  assert.deepEqual(step.children.map((c: any) => c.name), ["ads / x"]);
});

test("F2 buildTurns：awaiting 匹配——参数被后端规范化时退回按工具名找第一个", () => {
  const messages = [user("调出价", 1), call("c1", "tool_xyz123456789", { bid: "-10", note: null }, 2)];
  const approvals = [{ actionId: "a1", name: "示例营销指标", tool: "tool_xyz123456789", agentId: "ag", args: { bid: -10 } }];
  const turns = buildTurns({ ...empty, messages, running: true, approvals });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.status, "awaiting");
});

test("F2 buildTurns：awaiting 匹配——子 Agent 审批按名称前缀挂到对应的 call_agent 步骤", () => {
  const messages = [user("委派", 1), call("c1", "call_agent", { name: "投放执行员", input: "下调出价" }, 2)];
  const approvals = [{ actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: {} }];
  const turns = buildTurns({ ...empty, messages, running: true, approvals });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.kind, "subagent");
  assert.equal(step.status, "awaiting");
});

test("F3 buildTurns：同一条消息里多个调用的耗时按前一个调用的结果时间计算，不层层累加", () => {
  const messages = [
    user("a", 1),
    msg("assistant", {
      content: [
        { type: "toolCall", id: "a", name: "tool_xyz123456789", arguments: {} },
        { type: "toolCall", id: "b", name: "tool_xyz123456789", arguments: {} },
        { type: "toolCall", id: "c", name: "tool_xyz123456789", arguments: {} },
      ],
      stopReason: "toolUse",
      usage: { totalTokens: 0 },
      timestamp: 1000,
    }),
    result("a", "tool_xyz123456789", "1", 4000),
    result("b", "tool_xyz123456789", "1", 5000),
    result("c", "tool_xyz123456789", "1", 6000),
  ];
  const turns = buildTurns({ ...empty, messages });
  const steps = (turns[0].items[0] as any).steps;
  assert.deepEqual(steps.map((s: any) => s.durationMs), [3000, 1000, 1000]);
  assert.equal(summarizeSteps(steps).durationMs, 5000);
});

test("F5 buildTurns：实时结果是 AgentToolResult 结构时按 content 提取文本，不整体 JSON 化", () => {
  const messages = [user("查一下", 1), call("c1", "tool_xyz123456789", {}, 2)];
  const tools = {
    c1: {
      callId: "c1",
      name: "示例营销指标",
      args: {},
      status: "done",
      startedAt: 2,
      finishedAt: 5,
      result: { content: [{ type: "text", text: '{"cvr":0.02}' }], details: {} },
    },
  } as any;
  const turns = buildTurns({ ...empty, messages, running: true, tools });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.result, '{"cvr":0.02}');
});

test("F6 buildTurns：被取消的调用（补写的 cancelled toolResult）状态为 stopped，不计入失败", () => {
  const messages = [
    user("a", 1),
    call("c1", "tool_xyz123456789", {}, 2),
    result("c1", "tool_xyz123456789", "Tool execution was cancelled before completion.", 3, true),
  ];
  const turns = buildTurns({ ...empty, messages });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.status, "stopped");
  assert.equal(summarizeSteps([step]).failed, 0);
});

test("F7 buildTurns：实时 error 与已落库的 assistant 错误相同时不重复显示", () => {
  const messages = [
    user("a", 1),
    msg("assistant", { content: [], stopReason: "error", errorMessage: "模型服务返回 429", usage: { totalTokens: 0 }, timestamp: 2 }),
  ];
  const turns = buildTurns({ ...empty, messages, error: "模型服务返回 429" });
  const errors = turns[0].items.filter((i) => i.type === "error");
  assert.equal(errors.length, 1);
});

test("F8 buildTurns：文本在 toolCall 之前时仍能拿到这条消息的 tokens", () => {
  const messages = [
    user("查一下", 1),
    msg("assistant", {
      content: [{ type: "text", text: "我先查一下" }, { type: "toolCall", id: "c1", name: "tool_xyz123456789", arguments: {} }],
      stopReason: "toolUse",
      usage: { totalTokens: 850 },
      timestamp: 2,
    }),
  ];
  const turns = buildTurns({ ...empty, messages });
  const textItem = turns[0].items.find((i) => i.type === "text") as any;
  assert.equal(textItem.tokens, 850);
});

test("F9 buildTurns：pendingUser 时追加一轮 pending 用户消息，上一轮不再被当成运行中", () => {
  const messages = [user("a", 1), call("c1", "tool_xyz123456789", {}, 2)];
  const turns = buildTurns({ ...empty, messages, running: true, pendingUser: "再来一次" });
  assert.equal(turns.length, 2);
  const prevSteps = (turns[0].items[0] as any).steps;
  assert.equal(prevSteps[0].status, "stopped");
  assert.equal(turns[0].running, false);
  assert.equal(turns[1].user?.text, "再来一次");
  assert.equal(turns[1].running, true);
});

// I5：历史运行的失败与超时原因。detail.runs[].status / .error 的实际取值见 server/engine/wiring.ts：
// failed 带 harness 层的错误；cancelled 的 error 是"用户停止了运行"或"已达到运行时间上限"。
const errorsOf = (turns: any[]) => turns.at(-1).items.filter((i: any) => i.type === "error");
const noticesOf = (turns: any[]) => turns.at(-1).items.filter((i: any) => i.type === "notice");

test("I5 buildTurns：最后一次运行 failed 且带 error、最后一轮没有错误项 → 补一个 kind:run 的错误项", () => {
  const messages = [user("第一问", 1), reply("好的", 2), user("第二问", 3), call("c1", "tool_xyz123456789", {}, 4)];
  const turns = buildTurns({ ...empty, messages, lastRun: { status: "failed", error: "模型服务返回 500" } });
  assert.equal(turns.length, 2);
  assert.deepEqual(errorsOf(turns).map((i: any) => [i.message, i.kind]), [["模型服务返回 500", "run"]]);
  assert.equal(errorsOf([turns[0]]).length, 0, "只挂在最后一轮");
});

test("I5 buildTurns：最后一轮已经有错误项（assistant 的 stopReason:error 或实时错误）时不再补", () => {
  const failedReply = msg("assistant", { content: [], stopReason: "error", errorMessage: "401 Unauthorized", usage: { totalTokens: 0 }, timestamp: 2 });
  const a = buildTurns({ ...empty, messages: [user("q", 1), failedReply], lastRun: { status: "failed", error: "运行失败：401" } });
  assert.deepEqual(errorsOf(a).map((i: any) => i.message), ["401 Unauthorized"]);
  const b = buildTurns({ ...empty, messages: [user("q", 1)], error: "实时错误", errorKind: "run", lastRun: { status: "failed", error: "实时错误" } });
  assert.deepEqual(errorsOf(b).map((i: any) => i.message), ["实时错误"]);
});

test("I5 buildTurns：cancelled 且带 error（达到运行时间上限、用户停止）→ 补一条提示；error 为空时什么都不补", () => {
  const messages = [user("q", 1), call("c1", "tool_xyz123456789", {}, 2)];
  const timeout = buildTurns({ ...empty, messages, lastRun: { status: "cancelled", error: "已达到运行时间上限" } });
  assert.deepEqual(noticesOf(timeout).map((i: any) => i.text), ["已达到运行时间上限"]);
  assert.equal(errorsOf(timeout).length, 0);
  const silent = buildTurns({ ...empty, messages, lastRun: { status: "cancelled", error: null } });
  assert.equal(noticesOf(silent).length, 0);
  // 实时 run_finished 已经加过同一条提示（runState 的 cancelled 分支）→ 不重复
  const dup = buildTurns({ ...empty, messages, notices: [{ id: "notice-9", tone: "info", text: "用户停止了运行" }], lastRun: { status: "cancelled", error: "用户停止了运行" } });
  assert.deepEqual(noticesOf(dup).map((i: any) => i.text), ["用户停止了运行"]);
});

test("I5 buildTurns：completed、运行中、或已经发出下一条（pendingUser）时不补", () => {
  const messages = [user("q", 1), reply("a", 2)];
  assert.equal(errorsOf(buildTurns({ ...empty, messages, lastRun: { status: "completed", error: null } })).length, 0);
  assert.equal(errorsOf(buildTurns({ ...empty, messages, running: true, lastRun: { status: "failed", error: "x" } })).length, 0);
  const pending = buildTurns({ ...empty, messages, pendingUser: "再来", lastRun: { status: "failed", error: "x" } });
  assert.equal(pending.flatMap((t) => t.items).filter((i) => i.type === "error").length, 0);
});

test("lastSettledRun：最后一次运行已结束，并且就是页面当前这一代的运行时才返回", () => {
  const runs = [{ id: "r1", status: "failed" }, { id: "r2", status: "cancelled" }] as any;
  assert.equal(lastSettledRun(runs, null)?.id, "r2");
  assert.equal(lastSettledRun(runs, "r2")?.id, "r2");
  assert.equal(lastSettledRun(runs, "r3"), undefined, "刚结束的新运行还没重新拉取到——不能把上一次运行的结果挂到新一轮上");
  assert.equal(lastSettledRun([{ id: "r1", status: "running" }] as any, null), undefined);
  assert.equal(lastSettledRun([{ id: "r1", status: "awaiting_approval" }] as any, null), undefined);
  assert.equal(lastSettledRun([], null), undefined);
});

test("M8 buildTurns：实时工具结果与历史 toolResult 用同一套取文本规则", () => {
  const content = [{ type: "text", text: " 第一段 " }, { type: "image", data: "", mimeType: "image/png" }, null, { type: "text", text: "第二段" }];
  const history = buildTurns({
    ...empty,
    messages: [user("q", 1), call("c1", "tool_xyz123456789", {}, 2), msg("toolResult", { toolCallId: "c1", toolName: "tool_xyz123456789", content, isError: false, timestamp: 3 })],
  });
  const live = buildTurns({
    ...empty,
    messages: [user("q", 1), call("c1", "tool_xyz123456789", {}, 2)],
    tools: { c1: { callId: "c1", name: "示例营销指标", args: {}, status: "done", result: { content }, startedAt: 2, finishedAt: 3 } },
  });
  const resultOf = (t: any[]) => (t[0].items[0] as any).steps[0].result;
  assert.equal(resultOf(history), "第一段 \n\n第二段");
  assert.equal(resultOf(live), resultOf(history));
});

test("summarizeSteps：数量、前两项名称、总耗时、失败数", () => {
  const s = (name: string, durationMs: number | undefined, status = "done") => ({ kindLabel: "工具", name, durationMs, status }) as any;
  assert.deepEqual(summarizeSteps([s("A", 200), s("B", 800), s("C", 100, "error")]), { count: 3, names: "工具 A、工具 B", durationMs: 1100, failed: 1, recovered: 0, reused: 0 });
  assert.equal(summarizeSteps([s("A", undefined)]).durationMs, null);
});

const interruptedOf = (turns: any[]) => turns.at(-1).items.filter((i: any) => i.type === "interrupted");

test("I5 / F8 buildTurns：服务重启后标为 interrupted 的运行带着原因 → 刷新后补一条「被中断」项（可继续），不是错误", () => {
  const messages = [user("q", 1), call("c1", "tool_xyz123456789", {}, 2)];
  const text = "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。";
  const turns = buildTurns({ ...empty, messages, lastRun: { status: "interrupted", error: text } });
  assert.deepEqual(interruptedOf(turns).map((i: any) => i.text), [text]);
  assert.equal(noticesOf(turns).length, 0);
  assert.equal(errorsOf(turns).length, 0);
});

test("F8 buildTurns：服务升级中断（错误里有「服务升级」或没有原因）统一写「服务升级中断了这次运行」；实时与 runs 表两路只出一条", () => {
  const messages = [user("q", 1), reply("做到一半", 2)];
  const a = buildTurns({ ...empty, messages, lastRun: { status: "interrupted", error: "服务升级，运行已中断" } });
  assert.deepEqual(interruptedOf(a).map((i: any) => i.text), [INTERRUPTED_TEXT.notice]);
  assert.equal(INTERRUPTED_TEXT.notice, "服务升级中断了这次运行");
  const b = buildTurns({ ...empty, messages, interrupted: interruptedText("服务升级"), lastRun: { status: "interrupted", error: "服务升级" } });
  assert.equal(interruptedOf(b).length, 1);
  const c = buildTurns({ ...empty, messages, interrupted: interruptedText(null) });
  assert.deepEqual(interruptedOf(c).map((i: any) => i.text), [INTERRUPTED_TEXT.notice]);
  assert.equal(buildTurns({ ...empty, messages, running: true, lastRun: { status: "interrupted", error: "x" } }).at(-1)!.items.some((i: any) => i.type === "interrupted"), false, "运行中不补");
});

test("buildTurns：刷新后子 Agent 的步骤由 subRuns 重建，按 parentToolCallId 挂到 call_agent 步骤下；运行中已有转发子步骤时不重复", () => {
  const label = (toolName: string) => ({ kind: toolName === "call_agent" ? ("subagent" as const) : ("tool" as const), kindLabel: toolName === "call_agent" ? "子 Agent" : "工具", name: toolName === "call_agent" ? "调用子 Agent" : toolName });
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", content: "去问问子 Agent", data: { role: "user", content: "去问问子 Agent" }, runId: "r1", createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { role: "assistant", timestamp: 2, content: [{ type: "toolCall", id: "call_1", name: "call_agent", arguments: { name: "子", input: "算一下" } }] }, runId: "r1", createdAt: 2 },
    { id: "t1", role: "toolResult", content: "", data: { role: "toolResult", toolCallId: "call_1", toolName: "call_agent", timestamp: 9, content: [{ type: "text", text: "{\"output\":\"42\"}" }] }, runId: "r1", createdAt: 9 },
    { id: "a2", role: "assistant", content: "答案 42", data: { role: "assistant", timestamp: 10, content: [{ type: "text", text: "答案 42" }] }, runId: "r1", createdAt: 10 },
  ];
  const subRuns = [
    {
      runId: "r2", lane: "sub:r2", parentRunId: "r1", parentToolCallId: "call_1", agentId: "child", agentName: "子", status: "completed",
      messages: [
        { id: "su1", role: "user", content: "算一下", data: { role: "user", content: "算一下" }, runId: "r2", createdAt: 3 },
        { id: "sa1", role: "assistant", content: "", data: { role: "assistant", timestamp: 4, content: [{ type: "toolCall", id: "call_c1", name: "tool_calc", arguments: { expr: "6*7" } }] }, runId: "r2", createdAt: 4 },
        { id: "st1", role: "toolResult", content: "42", data: { role: "toolResult", toolCallId: "call_c1", toolName: "tool_calc", timestamp: 5, content: [{ type: "text", text: "42" }] }, runId: "r2", createdAt: 5 },
        { id: "sa2", role: "assistant", content: "42", data: { role: "assistant", timestamp: 6, content: [{ type: "text", text: "42" }] }, runId: "r2", createdAt: 6 },
      ] as ChatMessage[],
    },
  ];
  const turns = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, subRuns } as any);
  const steps = turns[0].items.find((i) => i.type === "steps")!;
  assert.equal(steps.type, "steps");
  const callStep = (steps as any).steps.find((s: any) => s.toolName === "call_agent");
  assert.ok(callStep, "应有 call_agent 步骤");
  assert.equal(callStep.children.length, 1, "子 Agent 的一次工具调用应挂为 children");
  assert.equal(callStep.children[0].toolName, "tool_calc");
  assert.equal(callStep.children[0].status, "done");
  assert.equal(callStep.children[0].result, "42");
  // 运行中已经有转发来的子步骤时，不再从 subRuns 重复挂
  const live = buildTurns({
    messages, running: false, partial: "", tools: { call_x: { callId: "call_x", name: "子 · tool_calc", args: {}, status: "done", startedAt: 4, finishedAt: 5, result: "42" } }, approvals: [], notices: [], error: null, label, subRuns,
  } as any);
  const liveCall = (live[0].items.find((i) => i.type === "steps") as any).steps.find((s: any) => s.toolName === "call_agent");
  assert.equal(liveCall.children.length, 1);
});

test("buildTurns：用户消息上的 siblings 与 label 原样带进 Turn.user", () => {
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", content: "第一问", data: { role: "user", content: "第一问" }, runId: "r1", createdAt: 1, siblings: { index: 1, total: 2, targets: ["a", "b"] }, label: "起点" },
  ];
  const turns = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "工具", name: n }) } as any);
  assert.deepEqual(turns[0].user?.siblings, { index: 1, total: 2, targets: ["a", "b"] });
  assert.equal(turns[0].user?.label, "起点");
});

test("I6：显式调用技能落库的用户消息（<skill …> 全文）在转录里显示为 /名字 补充要求", () => {
  const invocation = '<skill name="campaign-analysis" location="skills/campaign-analysis/SKILL.md">\nReferences are relative to skills/campaign-analysis.\n\n正文指令\n</skill>\n\n只看最近 7 天';
  const messages: ChatMessage[] = [{ id: "u1", role: "user", content: invocation, data: { role: "user", content: invocation }, runId: "r1", createdAt: 1 }];
  const turns = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "工具", name: n }) } as any);
  assert.equal(turns[0].user?.text, "/campaign-analysis 只看最近 7 天");
  assert.equal(turns[0].user?.skill, "campaign-analysis", "标出调用的技能，气泡里显示成标签");
  const bare = invocation.split("\n\n只看最近 7 天")[0];
  const turns2 = buildTurns({ messages: [{ ...messages[0], content: bare, data: { role: "user", content: bare } }], running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "工具", name: n }) } as any);
  assert.equal(turns2[0].user?.text, "/campaign-analysis");
});

test("buildTurns：用户消息里的 image 内容块变成 Turn.user.images（index + mimeType），文本仍取 text 块", () => {
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", content: "看图", data: { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", mimeType: "image/png", size: 68, index: 1 }] }, runId: "r1", createdAt: 1 },
  ];
  const turns = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "工具", name: n }) } as any);
  assert.equal(turns[0].user?.text, "看图");
  assert.deepEqual(turns[0].user?.images, [{ index: 1, mimeType: "image/png" }]);
});

test("buildTurns：用户消息里的 <attachments> 块从展示文本里剥掉，变成 Turn.user.files", () => {
  const text = '读一下\n\n<attachments>\n<file id="up_0123456789abcdef0123" name="说明.pdf" type="application/pdf" size="2048" path="/home/user/uploads/说明.pdf">\n（2.0 KB，已放进沙箱）\n</file>\n</attachments>';
  const messages: ChatMessage[] = [{ id: "u1", role: "user", content: text, data: { role: "user", content: [{ type: "text", text }] }, runId: "r1", createdAt: 1 }];
  const turns = buildTurns({ messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "工具", name: n }) } as any);
  assert.equal(turns[0].user?.text, "读一下");
  assert.deepEqual(turns[0].user?.files, [{ id: "up_0123456789abcdef0123", name: "说明.pdf", mimeType: "application/pdf", size: 2048 }]);
});

test("buildTurns：save_asset 成功后同样解析出资源 id（会话里挂资产卡片）", () => {
  const messages = [user("保存项目", 1), call("c1", "save_asset", { path: "/home/user/projects/app" }, 2), result("c1", "save_asset", '{"created":true,"id":"artifact_7","name":"app.zip","format":"file"}', 3)];
  const turns = buildTurns({ ...empty, messages });
  assert.equal((turns[0].items[0] as any).steps[0].artifactId, "artifact_7");
});

test("buildTurns：preview_app 成功后解析出预览地址与标题（会话里挂预览卡片）", () => {
  const messages = [user("预览一下", 1), call("c1", "preview_app", { port: 8000 }, 2), result("c1", "preview_app", '{"preview":true,"url":"https://8000-x.preview.kumi.example/","port":8000,"title":"待办应用"}', 3)];
  const turns = buildTurns({ ...empty, messages });
  const step = (turns[0].items[0] as any).steps[0];
  assert.deepEqual(step.preview, { url: "https://8000-x.preview.kumi.example/", title: "待办应用" });
});

test("buildTurns：publish_app 成功后解析出应用资产 id（会话里挂已发布应用卡）", () => {
  const messages = [user("发布", 1), call("c1", "publish_app", { path: "/x/dist", name: "shop" }, 2), result("c1", "publish_app", '{"published":true,"created":true,"id":"artifact_app1","url":"https://a-1-shop.apps.acme.com/"}', 3)];
  const turns = buildTurns({ ...empty, messages });
  assert.equal((turns[0].items[0] as any).steps[0].artifactId, "artifact_app1");
});

test("buildTurns：重新发布（created:false、published:true）也挂应用卡，并带上版本号；save_asset 替换（created:false）不挂", () => {
  const messages = [
    user("再发布一次", 1),
    call("c1", "publish_app", { path: "/x/dist", appId: "artifact_app1" }, 2),
    result("c1", "publish_app", '{"published":true,"created":false,"id":"artifact_app1","version":4}', 3),
    call("c2", "save_asset", { path: "/x" }, 4),
    result("c2", "save_asset", '{"created":false,"id":"artifact_7"}', 5),
  ];
  const steps = (buildTurns({ ...empty, messages })[0].items[0] as any).steps;
  assert.equal(steps[0].artifactId, "artifact_app1");
  assert.equal(steps[0].artifactVersion, 4);
  assert.equal(steps[1].artifactId, undefined);
});

test("buildTurns：save_integration / test_integration 的结果挂集成卡片（名称、状态、是否已连接）；失败与 get_integration 不挂", () => {
  const messages = [
    user("连 Google Sheets", 1),
    call("c1", "save_integration", { name: "Google Sheets", slug: "gsheets" }, 2),
    result("c1", "save_integration", JSON.stringify({ saved: true, created: true, id: "integration_1", name: "Google Sheets", slug: "gsheets", status: "draft", version: 1, connected: false, connectUrl: "#/connections/integrations?id=integration_1" }), 3),
    call("c2", "test_integration", { id: "integration_1", action: "read_values" }, 4),
    result("c2", "test_integration", JSON.stringify({ needsConnection: true, integration: { id: "integration_1", name: "Google Sheets", slug: "gsheets", status: "draft" }, connectUrl: "#/connections/integrations?id=integration_1" }), 5),
    call("c3", "test_integration", { id: "integration_1", action: "read_values" }, 6),
    result("c3", "test_integration", JSON.stringify({ tested: true, integration: { id: "integration_1", name: "Google Sheets", slug: "gsheets", status: "ready" }, ok: true, status: 200, sample: {} }), 7),
    call("c4", "get_integration", { id: "gsheets" }, 8),
    result("c4", "get_integration", JSON.stringify({ id: "integration_1", name: "Google Sheets", definition: {} }), 9),
    call("c5", "save_integration", { name: "坏的" }, 10),
    result("c5", "save_integration", "集成定义里不能放密钥", 11, true),
  ];
  const steps = (buildTurns({ ...empty, messages })[0].items[0] as any).steps;
  assert.deepEqual(steps[0].integration, { id: "integration_1", name: "Google Sheets", status: "draft", connected: false });
  assert.deepEqual(steps[1].integration, { id: "integration_1", name: "Google Sheets", status: "draft", connected: false });
  assert.deepEqual(steps[2].integration, { id: "integration_1", name: "Google Sheets", status: "ready", connected: true });
  assert.equal(steps[3].integration, undefined);
  assert.equal(steps[4].integration, undefined);
  assert.equal(steps[0].name, "保存「Google Sheets」");
  assert.equal(steps[0].kindLabel, "系统集成");
  assert.equal(steps[1].name, "试调用「read_values」");
});

test("buildTurns（运行保护）：details.kumiReused → 步骤记下复用的是第几步；收尾轮被拦下的调用算「未完成」不算失败", () => {
  const msgs = [
    user("算", 1),
    call("c1", "tool_xyz123456789", { a: 1 }, 2),
    result("c1", "tool_xyz123456789", "{\"result\":1}", 3),
    call("c2", "tool_xyz123456789", { a: 1 }, 4),
    { ...result("c2", "tool_xyz123456789", "这次调用与第 1 步完全相同……", 5), data: { ...result("c2", "tool_xyz123456789", "x", 5).data, details: { kumiReused: { step: 1 } } } } as ChatMessage,
    call("c3", "tool_xyz123456789", { a: 2 }, 6),
    result("c3", "tool_xyz123456789", "已达到运行上限，工具不再执行。请根据已有结果写出总结，不要再调用工具。", 7, true),
  ];
  const turns = buildTurns({ ...empty, messages: msgs } as any);
  const steps = turns[0].items.flatMap((i: any) => (i.type === "steps" ? i.steps : []));
  assert.equal(steps.find((s: any) => s.id === "c1").reused, undefined);
  assert.equal(steps.find((s: any) => s.id === "c2").reused, 1);
  assert.equal(steps.find((s: any) => s.id === "c3").status, "stopped");
  assert.equal(summarizeSteps(steps).reused, 1);
  assert.equal(summarizeSteps(steps).failed, 0);
});
