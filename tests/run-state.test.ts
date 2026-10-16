import test from "node:test";
import assert from "node:assert/strict";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { setOutbox, takeOutbox } from "../src/features/conversation/outbox.ts";

let id = 0;
const ev = (type: string, data: any = {}, epoch = 0): { type: "event"; event: RunEvent; epoch: number } => ({ type: "event", event: { id: ++id, type, data, createdAt: Date.now() }, epoch });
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

test("确认卡超时（approval_decided expired）：卡片留在原位、标成已过期（不能再点、不显示成通过），运行结束后照样留着（重放也一样），下一次运行开始才收起；超时时间按卡片出现的时间算", () => {
  const req = { actionId: "a9", name: "保存本体变更", tool: "save_ontology", agentId: "ag", args: {}, timeoutSeconds: 1800 };
  const s = run([ev("run_started"), ev("approval_required", req)]);
  assert.equal(typeof s.approvals[0].createdAt, "number");
  const s2 = run([ev("approval_decided", { actionId: "a9", approved: false, expired: true, reason: "审批超时未处理" })], s);
  assert.equal(s2.approvals.length, 1);
  assert.equal(s2.approvals[0].expired, true);
  const s3 = run([ev("run_finished", { status: "completed" })], s2);
  assert.equal(s3.approvals.length, 1, "运行结束后过期提示还在");
  const s4 = run([ev("run_started")], s3);
  assert.equal(s4.approvals.length, 0);
  // 运行终止（cancelled）不是过期：照旧移除
  const s5 = run([ev("approval_decided", { actionId: "a9", approved: false, cancelled: true })], s);
  assert.equal(s5.approvals.length, 0);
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

test("F8：run_finished interrupted（服务升级把运行停了）→ 记下中断提示，不是错误，也不能「重试」；下一次发送清掉", () => {
  const s = run([ev("run_started"), ev("run_finished", { status: "interrupted", error: "服务升级，运行已中断" })]);
  assert.equal(s.running, false);
  assert.equal(s.error, null);
  assert.equal(s.errorKind, null);
  assert.equal(s.interrupted, "服务升级中断了这次运行");
  assert.equal(liveReducer(s, { type: "sending", input: "继续" }).interrupted, null);
  assert.equal(liveReducer(s, { type: "sent", runId: "r2", input: "继续" }).interrupted, null);
});

test("游标跟随事件 id；重复或更旧的事件不回退游标", () => {
  const s = liveReducer(liveReducer(initialLive([], "r"), { type: "event", event: { id: 10, type: "turn_started", data: {}, createdAt: 0 }, epoch: 0 }), { type: "event", event: { id: 3, type: "turn_started", data: {}, createdAt: 0 }, epoch: 0 });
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

test("F1：streamStatus 记下是否正在重新连接（安静提示，不是错误）；run_finished、reset、sent 都清掉它", () => {
  const r = liveReducer(initialLive([], "r"), { type: "streamStatus", reconnecting: true });
  assert.deepEqual([r.reconnecting, r.error], [true, null]);
  assert.equal(liveReducer(r, { type: "streamStatus", reconnecting: false }).reconnecting, false);
  assert.equal(run([ev("run_finished", { status: "completed" })], r).reconnecting, false);
  assert.equal(liveReducer(r, { type: "reset", messages: [], runId: "r" }).reconnecting, false);
  assert.equal(liveReducer(r, { type: "sent", runId: "r2", input: "x" }).reconnecting, false);
});

test("F1：replay——reset（打开页面时运行已在跑）从头回放；本页面 sent 发起的不是回放", () => {
  assert.equal(liveReducer(initialLive([], null), { type: "reset", messages: [], runId: "r9" }).replay, true);
  assert.equal(liveReducer(initialLive([], null), { type: "sent", runId: "r9", input: "x" }).replay, false);
});

test("reset：用接口返回的消息覆盖，并按 activeRun 决定是否处于运行中", () => {
  const s = liveReducer(initialLive([], null), { type: "reset", messages: [], runId: "r9" });
  assert.deepEqual([s.runId, s.running], ["r9", true]);
});

test("messages：只替换消息列表，保留错误和提示（运行失败后重新拉取消息，不能把失败原因刷掉）", () => {
  const s = liveReducer({ ...initialLive([], null), error: "模型服务返回 429", notices: [{ id: "n", tone: "info", text: "x" }] }, { type: "messages", messages: [] });
  assert.deepEqual([s.error, s.notices.length], ["模型服务返回 429", 1]);
});

test("F1：reset 与 sent 都会让订阅代次 epoch 自增", () => {
  const s0 = initialLive([], null);
  const s1 = liveReducer(s0, { type: "reset", messages: [], runId: "r1" });
  assert.equal(s1.epoch, s0.epoch + 1);
  const s2 = liveReducer(s1, { type: "sent", runId: "r2", input: "再来" });
  assert.equal(s2.epoch, s1.epoch + 1);
});

test("F1：带着过期 epoch 的事件被丢弃，不推进游标也不改动状态", () => {
  const s0 = initialLive([], "r1");
  const s1 = liveReducer(s0, { type: "reset", messages: [], runId: "r1" }); // epoch 变为 1
  const stale = { type: "event" as const, event: { id: 99, type: "text_delta", data: { delta: "旧订阅" }, createdAt: 0 }, epoch: 0 };
  const s2 = liveReducer(s1, stale);
  assert.equal(s2.partial, "");
  assert.equal(s2.cursor, s1.cursor);
});

test("F7：interrupted_effects 提示按事件 id 去重，重复派发同一个事件只保留一条", () => {
  const e = { id: 42, type: "interrupted_effects", data: { interrupted: [{ label: "修改出价" }] }, createdAt: 0 };
  const once = liveReducer(initialLive([], "r"), { type: "event", event: e, epoch: 0 });
  const twice = liveReducer(once, { type: "event", event: e, epoch: 0 });
  assert.equal(twice.notices.length, 1);
});

test("F9：dismissApproval 只移除对应的审批项，不改动游标", () => {
  const req = { actionId: "a1", name: "x", agentId: "g", args: {} };
  const withApproval = liveReducer(initialLive([], "r"), { type: "event", event: { id: 5, type: "approval_required", data: req, createdAt: 0 }, epoch: 0 });
  const s = liveReducer(withApproval, { type: "dismissApproval", actionId: "a1" });
  assert.equal(s.approvals.length, 0);
  assert.equal(s.cursor, withApproval.cursor);
});

test("F10：sending 把 pendingUser 记为待发送输入", () => {
  const s = liveReducer(initialLive([], null), { type: "sending", input: "你好" });
  assert.equal(s.pendingUser, "你好");
});

test("F10：收到用户自己的 message_saved 后 pendingUser 清空", () => {
  const s0 = liveReducer(initialLive([], null), { type: "sending", input: "你好" });
  const msg = { id: "u1", role: "user", content: "你好", data: {}, runId: "r1", createdAt: 1 };
  const s = liveReducer(s0, { type: "event", event: { id: 1, type: "message_saved", data: msg, createdAt: 0 }, epoch: 0 });
  assert.equal(s.pendingUser, null);
});

test("F10：sendFailed 保留 pendingUser，失败时用户仍能看到自己发的内容", () => {
  const s0 = liveReducer(initialLive([], null), { type: "sending", input: "诊断" });
  const s = liveReducer(s0, { type: "sendFailed", input: "诊断", message: "请先配置模型 API Key" });
  assert.equal(s.pendingUser, "诊断");
});

test("补充：reset 后回放一条已经在消息列表里的 message_saved，不重复追加", () => {
  const existing = { id: "m1", role: "assistant", content: "你好", data: {}, runId: "r1", createdAt: 1 };
  const s0 = liveReducer(initialLive([], null), { type: "reset", messages: [existing], runId: "r1" });
  const s = liveReducer(s0, { type: "event", event: { id: 1, type: "message_saved", data: existing, createdAt: 0 }, epoch: s0.epoch });
  assert.equal(s.messages.length, 1);
});

test("补充：reset 后回放进行中的流式输出，partial 只累积回放到的 delta", () => {
  const existing = { id: "m0", role: "user", content: "你好", data: {}, runId: "r1", createdAt: 1 };
  const s0 = liveReducer(initialLive([], null), { type: "reset", messages: [existing], runId: "r1" });
  const epoch = s0.epoch;
  const s = [
    { type: "event" as const, event: { id: 1, type: "assistant_started", data: {}, createdAt: 0 }, epoch },
    { type: "event" as const, event: { id: 2, type: "text_delta", data: { delta: "你" }, createdAt: 0 }, epoch },
    { type: "event" as const, event: { id: 3, type: "text_delta", data: { delta: "好" }, createdAt: 0 }, epoch },
  ].reduce(liveReducer, s0);
  assert.equal(s.partial, "你好");
  assert.equal(s.messages.length, 1);
});

test("sending：清掉上一次的错误与提示，否则发送期间它们会被挪到 pending 轮里再显示一次", () => {
  const before = { ...initialLive([], null), error: "X", errorKind: "run" as const, notices: [{ id: "n", tone: "info" as const, text: "已停止运行" }] };
  const s = liveReducer(before, { type: "sending", input: "再来一次" });
  assert.equal(s.error, null);
  assert.equal(s.errorKind, null);
  assert.deepEqual(s.notices, []);
  assert.equal(s.pendingUser, "再来一次");
});

test("messages：重新拉取的消息里最后一条用户消息就是 pendingUser 时，清掉 pendingUser（两边 trim 后比较）", () => {
  const s0 = liveReducer(initialLive([], null), { type: "sending", input: "再来一次 " });
  const user = { id: "u1", role: "user", content: " 再来一次", data: {}, runId: "r1", createdAt: 1 };
  const reply = { id: "m1", role: "assistant", content: "好的", data: {}, runId: "r1", createdAt: 2 };
  assert.equal(liveReducer(s0, { type: "messages", messages: [user, reply] }).pendingUser, null);
  // 最后一条用户消息不是这段输入（例如更早的一轮恰好同文本）：保留
  const other = { ...user, id: "u2", content: "别的", createdAt: 3 };
  assert.equal(liveReducer(s0, { type: "messages", messages: [user, reply, other] }).pendingUser, "再来一次 ");
  assert.equal(liveReducer(s0, { type: "messages", messages: [] }).pendingUser, "再来一次 ");
});

test("outbox：取一次就清空", () => {
  setOutbox("s1", "你好");
  assert.equal(takeOutbox("s1"), "你好");
  assert.equal(takeOutbox("s1"), null);
});

test("queue_updated 覆盖排队列表；run_finished 清空（运行结束后队列已被消费或作废）", () => {
  const items = [
    { entryId: "e1", kind: "nextRun", text: "下一轮再问" },
    { entryId: "e2", kind: "followUp", text: "收尾后追问" },
  ];
  const s = run([ev("queue_updated", { items })]);
  assert.deepEqual(s.queue, items);
  const s2 = run([ev("queue_updated", { items: [items[1]] })], s);
  assert.deepEqual(s2.queue.map((q) => q.entryId), ["e2"]);
  const s3 = run([ev("run_finished", { status: "completed" })], s2);
  assert.deepEqual(s3.queue, []);
});

test("sent（新一轮运行开始）会清空上一轮遗留的排队列表", () => {
  const s = run([ev("queue_updated", { items: [{ entryId: "e1", kind: "steer", text: "x" }] })]);
  const s2 = liveReducer(s, { type: "sent", runId: "r2", input: "下一句" });
  assert.deepEqual(s2.queue, []);
});

test("Phase 9：run_notice 事件变成一条提示（默认 warn，可指定 info），按事件 id 去重", () => {
  const s = run([ev("run_notice", { text: "沙箱不可用，本次运行无法使用 bash 工具" }), ev("run_notice", { text: "已切到备用模型", tone: "info" })]);
  assert.deepEqual(s.notices.map((n) => n.tone), ["warn", "info"]);
  assert.match(s.notices[0].text, /沙箱不可用/);
});

test("附件：sending 带上附件时乐观显示在 pending 用户消息里；message_saved 后清空", async () => {
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  const files = [{ id: "up_0123456789abcdef0123", name: "shot.png", mimeType: "image/png", size: 2048 }];
  const s0 = liveReducer(initialLive([], null), { type: "sending", input: "看图", attachments: files });
  assert.deepEqual(s0.pendingAttachments, files);
  const turns = buildTurns({ messages: [], running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: (n: string) => ({ kind: "tool", kindLabel: "", name: n }) as any, pendingUser: s0.pendingUser, pendingAttachments: s0.pendingAttachments });
  assert.deepEqual(turns.at(-1)?.user?.files, files);
  const msg = { id: "u1", role: "user", content: "看图", data: {}, runId: "r1", createdAt: 1 };
  const s1 = liveReducer(s0, { type: "event", event: { id: 1, type: "message_saved", data: msg, createdAt: 0 }, epoch: 0 });
  assert.equal(s1.pendingAttachments, null);
});

test("附件：run_phase 事件记下当前阶段（等沙箱时显示阶段提示），phase 为空时清掉；运行结束清掉", () => {
  const s0 = liveReducer(initialLive([], "r1"), { type: "event", event: { id: 1, type: "run_phase", data: { phase: "sandbox" }, createdAt: 0 }, epoch: 0 });
  assert.equal(s0.phase, "sandbox");
  const s1 = liveReducer(s0, { type: "event", event: { id: 2, type: "run_phase", data: { phase: null }, createdAt: 0 }, epoch: 0 });
  assert.equal(s1.phase, null);
  const s2 = liveReducer(s0, { type: "event", event: { id: 3, type: "run_finished", data: { status: "completed" }, createdAt: 0 }, epoch: 0 });
  assert.equal(s2.phase, null);
});

test("附件：用户消息带附件清单块时，重新拉取的消息也算这条输入已落库", () => {
  const s0 = liveReducer(initialLive([], null), { type: "sending", input: "看图" });
  const content = '看图\n\n<attachments>\n<file id="up_0123456789abcdef0123" name="a.png" type="image/png" size="3">\n（3 B）\n</file>\n</attachments>';
  const s1 = liveReducer(s0, { type: "messages", messages: [{ id: "u1", role: "user", content, data: {}, createdAt: 1 } as any] });
  assert.equal(s1.pendingUser, null);
});

test("取消排队：dismissQueued 当场去掉这一项；三种结果都去掉，not_found / already_consumed 各给一句说明，cancelled 不提示", async () => {
  const { cancelQueuedOutcome } = await import("../src/features/conversation/runState.ts");
  const items = [
    { entryId: "58", kind: "steer", text: "顺便加急" },
    { entryId: "59", kind: "followUp", text: "再看看" },
  ];
  const s = run([ev("queue_updated", { items })]);
  const s2 = liveReducer(s, { type: "dismissQueued", entryId: "58" });
  assert.deepEqual(s2.queue.map((q) => q.entryId), ["59"]);
  assert.equal(liveReducer(s2, { type: "dismissQueued", entryId: "58" }), s2, "已经不在列表里：状态不变");
  assert.deepEqual(cancelQueuedOutcome("cancelled"), { dismiss: true });
  assert.deepEqual(cancelQueuedOutcome("not_found"), { dismiss: true, notice: "这条已经不在队列里了" });
  assert.deepEqual(cancelQueuedOutcome("already_consumed"), { dismiss: true, notice: "这条插话已经被读到，来不及取消了" });
});
