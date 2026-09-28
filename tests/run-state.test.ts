import test from "node:test";
import assert from "node:assert/strict";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { setOutbox, takeOutbox } from "../src/features/conversation/outbox.ts";

let id = 0;
const ev = (type: string, data: any = {}): { type: "event"; event: RunEvent } => ({ type: "event", event: { id: ++id, type, data, createdAt: Date.now() } });
const run = (events: ReturnType<typeof ev>[], s = initialLive([], "r1")) => events.reduce(liveReducer, s);

test("text_delta 累积成 partial；assistant 的 message_saved 落库后清空 partial，并按 id 去重", () => {
  const msg = { id: "m1", role: "assistant", content: "你好", data: {}, runId: "r1", createdAt: 1 };
  const s = run([ev("assistant_started"), ev("text_delta", { delta: "你" }), ev("text_delta", { delta: "好" })]);
  assert.equal(s.partial, "你好");
  const s2 = run([ev("message_saved", msg), ev("message_saved", msg)], s);
  assert.equal(s2.partial, "");
  assert.equal(s2.messages.length, 1);
});

test("工具事件按 callId 记录开始与结束", () => {
  const s = run([ev("tool_started", { callId: "c1", name: "示例营销指标", args: { a: 1 } }), ev("tool_finished", { callId: "c1", name: "示例营销指标", isError: false, result: { ok: 1 } })]);
  assert.equal(s.tools.c1.status, "done");
  assert.deepEqual(s.tools.c1.result, { ok: 1 });
  assert.ok(typeof s.tools.c1.finishedAt === "number");
});

test("审批：按 actionId 去重加入，approval_decided 后移除（重新打开会话时，after=0 的回放能重建待审批列表）", () => {
  const req = { actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: {} };
  const s = run([ev("approval_required", req), ev("approval_required", req)]);
  assert.equal(s.approvals.length, 1);
  const s2 = run([ev("approval_decided", { actionId: "a1", approved: true })], s);
  assert.equal(s2.approvals.length, 0);
});

test("上下文压缩与服务中断会变成提示", () => {
  const s = run([ev("context_compacted", { message: "x" }), ev("interrupted_effects", { interrupted: [{ label: "修改出价" }] })]);
  assert.deepEqual(s.notices.map((n) => n.tone), ["info", "warn"]);
  assert.match(s.notices[1].text, /修改出价/);
});

test("run_finished：失败时记下错误；被停止时是一条提示而不是错误；运行态与审批清空", () => {
  const failed = run([ev("run_started"), ev("approval_required", { actionId: "a", name: "x", agentId: "g", args: {} }), ev("run_finished", { status: "failed", error: "模型服务返回 429" })]);
  assert.equal(failed.running, false);
  assert.equal(failed.error, "模型服务返回 429");
  assert.equal(failed.errorKind, "run");
  assert.equal(failed.approvals.length, 0);
  const cancelled = run([ev("run_started"), ev("run_finished", { status: "cancelled", error: "用户停止了运行" })]);
  assert.equal(cancelled.error, null);
  assert.equal(cancelled.notices.at(-1)?.text, "用户停止了运行");
});

test("游标跟随事件 id；重复或更旧的事件不回退游标", () => {
  const s = liveReducer(liveReducer(initialLive([], "r"), { type: "event", event: { id: 10, type: "turn_started", data: {}, createdAt: 0 } }), { type: "event", event: { id: 3, type: "turn_started", data: {}, createdAt: 0 } });
  assert.equal(s.cursor, 10);
});

test("sent 开始新的一次运行：清掉上次的错误、提示、工具、审批", () => {
  const s = liveReducer({ ...initialLive([], null), error: "旧错误", notices: [{ id: "n", tone: "info", text: "x" }] }, { type: "sent", runId: "r2", input: "再来" });
  assert.deepEqual([s.runId, s.running, s.error, s.notices.length, s.lastInput, s.cursor], ["r2", true, null, 0, "再来", 0]);
});

test("sendFailed：保留输入以便重试，显示错误，不在运行中", () => {
  const s = liveReducer(initialLive([], null), { type: "sendFailed", input: "诊断", message: "请先配置模型 API Key" });
  assert.deepEqual([s.running, s.error, s.errorKind, s.lastInput], [false, "请先配置模型 API Key", "send", "诊断"]);
});

test("streamLost：错误来源是 stream（会话页给\"重新连接\"，不能重发输入）", () => {
  const s = liveReducer({ ...initialLive([], "r"), lastInput: "诊断" }, { type: "streamLost", message: "事件连接中断" });
  assert.deepEqual([s.error, s.errorKind, s.lastInput], ["事件连接中断", "stream", "诊断"]);
});

test("reset：用接口返回的消息覆盖，并按 activeRun 决定是否处于运行中", () => {
  const s = liveReducer(initialLive([], null), { type: "reset", messages: [], runId: "r9" });
  assert.deepEqual([s.runId, s.running], ["r9", true]);
});

test("messages：只替换消息列表，保留错误和提示（运行失败后重新拉取消息，不能把失败原因刷掉）", () => {
  const s = liveReducer({ ...initialLive([], null), error: "模型服务返回 429", notices: [{ id: "n", tone: "info", text: "x" }] }, { type: "messages", messages: [] });
  assert.deepEqual([s.error, s.notices.length], ["模型服务返回 429", 1]);
});

test("outbox：取一次就清空", () => {
  setOutbox("s1", "你好");
  assert.equal(takeOutbox("s1"), "你好");
  assert.equal(takeOutbox("s1"), null);
});
