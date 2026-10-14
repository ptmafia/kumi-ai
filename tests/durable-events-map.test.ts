/**
 * B5 事件映射（server/engine/durable/events-map.ts，迁移计划 §4 / §5.1）。
 *
 * 做法：用 faux provider + MemoryStorage 真跑 pi-durable（不碰数据库），watchEvents 的每一批交给映射器，得到 Kumi 运行事件；
 * 再与旧 harness 同场景录下的事件序列比对（OLD_*，2026-10-13 在本分支用 runWithHarness + 本地 fixture 录制：
 * 文本回复、MCP 工具自动批准、MCP 工具等审批后批准、provider 401、运行中停止）。
 *
 * 比对口径：只比「由运行时事件流产生」的那部分（run_started / run_finished / run_wait 由 wiring 与 human-wait 发，
 * 不属于映射）；连续的 text_delta 合并成一条（合批粒度本来就不同）；工具名用原名（旧录制里是可读标签）。
 * 字段口径：每类事件 data 的字段与旧运行时完全一致，只允许多出 durationMs。
 */
import test from "node:test";
import assert from "node:assert/strict";

const piAi = await import("@earendil-works/pi-ai");
const durable = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");
const { createDurableEventMapper, toEventRows, sourcesUsedEvent, CONTEXT_COMPACTED_MESSAGE } = await import("../server/engine/durable/events-map");
const { makeRedactor } = await import("../server/redact");
import type { AgentEvent, SnapshotEvent, EntryRecord } from "@earendil-works/pi-durable";
import type { KumiRunEvent, DurableEventMapperOptions } from "../server/engine/durable/events-map";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, fauxThinking, createModels, Type } = piAi;
const { Harness, MemoryStorage, createRegistry, defineExtension, defineTool, hook, ToolTask, watchEvents } = durable;

// ---------- 旧 harness 录制的序列（规范化后） ----------
const OLD_TEXT = ["message_saved:user", "turn_started:1", "assistant_started", "text_delta:这是第一段回复，这是第二段回复。", "message_saved:assistant:stop"];
const OLD_TOOL = [
  "message_saved:user", "turn_started:1", "assistant_started", "text_delta:我查一下。", "message_saved:assistant:toolUse",
  "tool_started:c1", "tool_finished:c1:ok", "message_saved:toolResult",
  "turn_started:2", "assistant_started", "text_delta:这是第一段回复，这是第二段回复。", "message_saved:assistant:stop",
];
const OLD_APPROVAL = [
  "message_saved:user", "turn_started:1", "assistant_started", "text_delta:我查一下。", "message_saved:assistant:toolUse",
  "approval_required", "approval_decided",
  "tool_started:c1", "tool_finished:c1:ok", "message_saved:toolResult",
  "turn_started:2", "assistant_started", "text_delta:这是第一段回复，这是第二段回复。", "message_saved:assistant:stop",
];
const OLD_ERROR = ["message_saved:user", "turn_started:1", "message_saved:assistant:error"];
/** 中断：旧录制的部分文字是「开头」；这里只比结构，文字另断言「delta 拼起来 = 落库的部分回答」 */
const OLD_ABORT = ["message_saved:user", "turn_started:1", "assistant_started", "text_delta:*", "message_saved:assistant:aborted"];
/** 旧运行时每类事件 data 的字段（server/engine/events.ts，录制核对） */
const OLD_FIELDS: Record<string, string[]> = {
  message_saved: ["id", "role", "content", "data", "runId", "createdAt"],
  turn_started: ["turn"],
  assistant_started: [],
  text_delta: ["delta"],
  tool_started: ["callId", "name", "args"],
  tool_finished: ["callId", "name", "isError", "result"],
  reasoning_started: [],
  reasoning_finished: ["ms", "totalMs"],
  queue_updated: ["items"],
  context_compacted: ["reason", "message"],
};
const NEW_FIELDS = new Set(["durationMs"]);

const LANE_TYPES = new Set([...Object.keys(OLD_FIELDS), "approval_required", "approval_decided"]);
function normalize(events: KumiRunEvent[], o: { text?: boolean } = {}): string[] {
  const out: string[] = [];
  let text: string | null = null;
  const flushText = () => {
    if (text !== null) out.push(o.text === false ? "text_delta:*" : `text_delta:${text}`);
    text = null;
  };
  for (const e of events) {
    if (!LANE_TYPES.has(e.type) || e.type.startsWith("reasoning_")) continue;
    const d = e.data as any;
    if (e.type === "text_delta") {
      text = (text ?? "") + d.delta;
      continue;
    }
    flushText();
    if (e.type === "message_saved") out.push(`message_saved:${d.role}${d.role === "assistant" ? ":" + d.data.stopReason : ""}`);
    else if (e.type === "turn_started") out.push(`turn_started:${d.turn}`);
    else if (e.type === "tool_started") out.push(`tool_started:${d.callId}`);
    else if (e.type === "tool_finished") out.push(`tool_finished:${d.callId}:${d.isError ? "error" : "ok"}`);
    else out.push(e.type);
  }
  flushText();
  return out;
}
function assertFields(events: KumiRunEvent[]) {
  for (const e of events) {
    const old = OLD_FIELDS[e.type];
    if (!old) continue;
    const keys = Object.keys(e.data);
    for (const k of old) assert.ok(k in e.data, `${e.type} 缺字段 ${k}：${JSON.stringify(e.data).slice(0, 200)}`);
    for (const k of keys) assert.ok(old.includes(k) || NEW_FIELDS.has(k), `${e.type} 多出了字段 ${k}`);
  }
}
/** 每条回答：前面的 text_delta 拼起来 = 落库的正文 */
function assertDeltasMatchAnswers(events: KumiRunEvent[]) {
  let acc = "";
  for (const e of events) {
    if (e.type === "assistant_started") acc = "";
    if (e.type === "text_delta") acc += (e.data as any).delta;
    if (e.type === "message_saved" && (e.data as any).role === "assistant") {
      const content = (e.data as any).content as string;
      if (content) assert.equal(acc, content, "text_delta 拼起来应等于落库的回答");
      acc = "";
    }
  }
}

// ---------- 真跑 pi-durable ----------
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
type Step = ReturnType<typeof fauxAssistantMessage> | (() => ReturnType<typeof fauxAssistantMessage>);

async function open(o: { responses: Step[]; approval?: (emit: (e: KumiRunEvent) => void) => Promise<void>; tps?: number; mapper?: Partial<DurableEventMapperOptions>; settings?: Record<string, unknown> }) {
  const faux = fauxProvider({ tokensPerSecond: o.tps ?? 200, tokenSize: { min: 2, max: 4 } });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(o.responses as any);
  const mapped: KumiRunEvent[] = [];
  const raw: AgentEvent[] = [];
  const emit = (e: KumiRunEvent) => mapped.push(e);
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "kumi",
      tools: [
        defineTool({
          name: "get_fixed_string",
          description: "返回固定字符串",
          parameters: Type.Object({ q: Type.String() }),
          replay: "unsafe",
          async execute() {
            await new Promise((r) => setTimeout(r, 30));
            return { content: [{ type: "text", text: "fixed-string-ok" }], details: { n: 1 } };
          },
        }),
      ],
      hooks: o.approval ? [hook(ToolTask, { beforeTool: async () => (await o.approval!(emit), undefined) })] : [],
    }),
  );
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: { progress: { partialIntervalMs: 15, outputIntervalMs: 15 }, ...o.settings } }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: faux.models[0].id } } });
  harness.resume();
  const mapper = createDurableEventMapper({ runId: "run_test", ...o.mapper });
  const stream = await watchEvents(harness, root.id, cc);
  mapper.attach(stream.snapshot);
  const listeners: (() => void)[] = [];
  stream.start(async (events) => {
    raw.push(...events);
    mapped.push(...mapper.map(events));
    for (const l of listeners) l();
  });
  /** 等到映射结果 / 原始事件满足条件 */
  const until = (pred: (all: KumiRunEvent[], raw: AgentEvent[]) => boolean) =>
    new Promise<void>((resolve) => {
      if (pred(mapped, raw)) return resolve();
      listeners.push(() => pred(mapped, raw) && resolve());
    });
  const finish = async () => {
    await harness.waitForIdle(cc);
    await new Promise((r) => setTimeout(r, 20));
    await stream.stop();
    mapped.push(...mapper.flush());
    await harness.close(cc);
  };
  return { harness, root, mapper, mapped, raw, until, finish };
}

const answer = (text: string) => () => fauxAssistantMessage([fauxText(text)]);
const callTool = () => () => fauxAssistantMessage([fauxText("我查一下。"), fauxToolCall("get_fixed_string", { q: "a" }, { id: "c1" })], { stopReason: "toolUse" });

test("文本回复：映射出的序列与旧 harness 一致，字段只多 durationMs，assistant 带模型耗时", async () => {
  const s = await open({ responses: [answer("这是第一段回复，这是第二段回复。")], tps: 40 });
  const sub = await s.root.submit({ type: "input", content: "hi" }, cc);
  assert.equal((await sub.wait(cc)).status, "done");
  await s.finish();
  assert.deepEqual(normalize(s.mapped), OLD_TEXT);
  assertFields(s.mapped);
  assertDeltasMatchAnswers(s.mapped);
  const saved = s.mapped.filter((e) => e.type === "message_saved").map((e) => e.data as any);
  assert.equal(saved[0].role, "user");
  assert.equal(saved[0].runId, "run_test");
  assert.equal(typeof saved[0].createdAt, "number");
  assert.equal(saved[1].content, "这是第一段回复，这是第二段回复。");
  assert.equal(typeof saved[1].durationMs, "number", "回答应带模型耗时");
  assert.equal(saved[1].durationMs, saved[1].data.durationMs);
  assert.equal(s.mapper.turns, 1);
});

test("工具调用：序列与旧 harness 一致；tool_finished 带工具耗时与 { content, details }", async () => {
  const s = await open({ responses: [callTool(), answer("这是第一段回复，这是第二段回复。")] });
  const sub = await s.root.submit({ type: "input", content: "hi" }, cc);
  assert.equal((await sub.wait(cc)).status, "done");
  await s.finish();
  assert.deepEqual(normalize(s.mapped), OLD_TOOL);
  assertFields(s.mapped);
  assertDeltasMatchAnswers(s.mapped);
  const started = s.mapped.find((e) => e.type === "tool_started")!.data as any;
  assert.deepEqual(started, { callId: "c1", name: "get_fixed_string", args: { q: "a" } });
  const fin = s.mapped.find((e) => e.type === "tool_finished")!.data as any;
  assert.equal(fin.isError, false);
  assert.deepEqual(fin.result, { content: [{ type: "text", text: "fixed-string-ok" }], details: { n: 1 } });
  assert.ok(typeof fin.durationMs === "number" && fin.durationMs >= 20, "工具耗时应计入（工具睡了 30ms）：" + fin.durationMs);
  const resultMsg = s.mapped.find((e) => e.type === "message_saved" && (e.data as any).role === "toolResult")!.data as any;
  assert.equal(resultMsg.durationMs, fin.durationMs);
  assert.equal(resultMsg.content, "fixed-string-ok");
  // 两轮都带模型耗时
  const answers = s.mapped.filter((e) => e.type === "message_saved" && (e.data as any).role === "assistant");
  assert.ok(answers.every((e) => typeof (e.data as any).durationMs === "number"));
  assert.equal(s.mapper.turns, 2);
});

test("labelFor 与脱敏：工具名换成可读标签；参数、正文、增量里的密钥被遮住", async () => {
  const secret = "sk-test-SECRET-123456789";
  const s = await open({
    responses: [
      () => fauxAssistantMessage([fauxText(`密钥是 ${secret} 。`), fauxToolCall("get_fixed_string", { q: secret }, { id: "c1" })], { stopReason: "toolUse" }),
      answer("好了"),
    ],
    mapper: { labelFor: (n) => (n === "get_fixed_string" ? "固定字符串" : n), redact: makeRedactor([secret]) },
  });
  await (await s.root.submit({ type: "input", content: "hi" }, cc)).wait(cc);
  await s.finish();
  const json = JSON.stringify(s.mapped);
  assert.ok(!json.includes(secret), "映射结果里不应出现密钥原文");
  assert.equal((s.mapped.find((e) => e.type === "tool_started")!.data as any).name, "固定字符串");
  assert.equal((s.mapped.find((e) => e.type === "tool_finished")!.data as any).name, "固定字符串");
});

test("审批等待：等待期间没有工具事件，approval_required / decided 排在 tool_started 之前，其余与旧 harness 一致", async () => {
  const reached = deferred();
  const go = deferred();
  let toolEventsWhileWaiting = -1;
  let mappedRef: KumiRunEvent[] = [];
  const s = await open({
    responses: [callTool(), answer("这是第一段回复，这是第二段回复。")],
    approval: async (emit) => {
      emit({ type: "approval_required", data: { actionId: "act_1" } });
      reached.resolve();
      await go.promise;
      toolEventsWhileWaiting = mappedRef.filter((e) => e.type.startsWith("tool_")).length;
      emit({ type: "approval_decided", data: { actionId: "act_1", approved: true } });
    },
  });
  mappedRef = s.mapped;
  const sub = await s.root.submit({ type: "input", content: "hi" }, cc);
  await reached.promise;
  // 确定性信号：钩子之前的最后一次提交（带 toolUse 的回答条目，与工具槽同一次提交）已投递到映射器。事件流按提交顺序串行投递，
  // 等待期间没有新提交（[D-4]），所以这之后映射结果里还没有 tool_started 就是真的没有
  await s.until((_m, raw) => raw.some((e: any) => e.type === "message_end" && e.entry?.model?.[0]?.role === "assistant" && e.entry.model[0].stopReason === "toolUse"));
  go.resolve();
  assert.equal((await sub.wait(cc)).status, "done");
  await s.finish();
  assert.equal(toolEventsWhileWaiting, 0, "等审批时不应有 tool_started（[D-4]）");
  // approval_required 由钩子同步写入，可能早于上一批 message_saved 的投递；只比映射部分与相对顺序
  const norm = normalize(s.mapped);
  assert.deepEqual(norm.filter((x) => !x.startsWith("approval_")), OLD_APPROVAL.filter((x) => !x.startsWith("approval_")));
  assert.ok(norm.indexOf("approval_decided") < norm.indexOf("tool_started:c1"));
  assert.ok(norm.indexOf("approval_required") < norm.indexOf("approval_decided"));
  assertFields(s.mapped);
});

test("错误：失败的回答没有 assistant_started，落一条 stopReason=error 的消息，与旧 harness 一致", async () => {
  const s = await open({ responses: [() => fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid api key" })] });
  const sub = await s.root.submit({ type: "input", content: "hi" }, cc);
  const settled = await sub.wait(cc);
  assert.equal(settled.status, "unanswered");
  await s.finish();
  assert.deepEqual(normalize(s.mapped), OLD_ERROR);
  assertFields(s.mapped);
  const err = s.mapped.find((e) => e.type === "message_saved" && (e.data as any).role === "assistant")!.data as any;
  assert.equal(err.data.errorMessage, "invalid api key");
  assert.equal(err.content, "");
});

test("中断：输出到一半 abort，已经输出的文字与落库的部分回答一致，序列与旧 harness 一致", async () => {
  const long = "开头" + "这是一段很长的回复。".repeat(40);
  const s = await open({ responses: [answer(long)], tps: 60 });
  const sub = await s.root.submit({ type: "input", content: "hi" }, cc);
  await s.until((all) => all.some((e) => e.type === "text_delta"));
  await s.root.abort(cc);
  const settled = await sub.wait(cc);
  assert.equal(settled.status, "unanswered");
  await s.finish();
  assert.deepEqual(normalize(s.mapped, { text: false }), OLD_ABORT);
  // 合批：原始流里有 message_update，映射出的增量来自部分提交（[D-1]）
  assert.ok(s.raw.some((e) => e.type === "message_update"));
  assertFields(s.mapped);
  assertDeltasMatchAnswers(s.mapped);
  const saved = s.mapped.find((e) => e.type === "message_saved" && (e.data as any).role === "assistant")!.data as any;
  assert.ok(saved.content.startsWith("开头") && saved.content.length < long.length, "落库的是部分回答：" + saved.content.length);
});

test("推理：thinking 块 → reasoning_started，正文开始 → reasoning_finished（ms / totalMs），累计记在 reasoningMs", async () => {
  const s = await open({ responses: [() => fauxAssistantMessage([fauxThinking("想一想再回答，".repeat(8)), fauxText("答案")])], tps: 100 });
  await (await s.root.submit({ type: "input", content: "hi" }, cc)).wait(cc);
  await s.finish();
  const types = s.mapped.map((e) => e.type);
  const i0 = types.indexOf("reasoning_started");
  const i1 = types.indexOf("reasoning_finished");
  assert.ok(i0 > types.indexOf("assistant_started") && i0 < i1 && i1 < types.indexOf("text_delta"), types.join(","));
  assert.equal(types.filter((t) => t === "reasoning_started").length, 1);
  const fin = s.mapped[i1].data as any;
  assert.equal(fin.totalMs, s.mapper.reasoningMs);
  assert.ok(fin.ms > 0, "推理在流式输出里持续了一段时间：" + fin.ms);
  assertFields(s.mapped);
  assertDeltasMatchAnswers(s.mapped);
});

test("插话排队：忙时 followUp 入队 → queue_updated（正文由 queuedText 提供），被取走后列表清空", async () => {
  const texts = new Map<number, string>();
  const s = await open({
    responses: [answer("第一条回答，" + "很长".repeat(30)), answer("第二条回答")],
    tps: 80,
    mapper: { queuedText: (id) => texts.get(id as unknown as number) },
  });
  const first = await s.root.submit({ type: "input", content: "一" }, cc);
  await s.until((_m, raw) => raw.some((e) => e.type === "message_update"));
  const second = await s.root.submit({ type: "input", content: "二", whenBusy: "followUp" }, cc);
  texts.set(second.id as unknown as number, "二");
  await first.wait(cc);
  await second.wait(cc);
  await s.finish();
  const queues = s.mapped.filter((e) => e.type === "queue_updated").map((e) => (e.data as any).items);
  assert.ok(queues.length >= 2, JSON.stringify(queues));
  // 入队那一批可能先于 submit() 返回投递，这时调用方还没登记正文（真实接线里在提交前登记）
  assert.equal(queues[0].length, 1);
  assert.equal(queues[0][0].entryId, String(second.id));
  assert.equal(queues[0][0].kind, "followUp");
  assert.ok(["", "二"].includes(queues[0][0].text));
  assert.deepEqual(queues.at(-1), []);
  assertFields(s.mapped);
  // 两次运行：轮次序号各自从 1 开始
  assert.deepEqual(s.mapped.filter((e) => e.type === "turn_started").map((e) => (e.data as any).turn), [1, 1]);
});

test("压缩：摘要条目 → context_compacted（reason 来自 compaction_start），不落 message_saved", async () => {
  const s = await open({ responses: [answer("第一条回答"), answer("第二条回答"), answer("这是摘要")], settings: { compaction: { keepRecentTokens: 1 } } });
  await (await s.root.submit({ type: "input", content: "hi" }, cc)).wait(cc);
  await (await s.root.submit({ type: "input", content: "再说一次" }, cc)).wait(cc);
  const taskId = await s.root.compact(undefined, cc);
  await s.harness.waitForTask(taskId, cc);
  await s.finish();
  const compacted = s.mapped.filter((e) => e.type === "context_compacted");
  assert.equal(compacted.length, 1, JSON.stringify(s.raw.map((e) => e.type)));
  assert.deepEqual(compacted[0].data, { reason: "manual", message: CONTEXT_COMPACTED_MESSAGE });
  assert.ok(!s.mapped.some((e) => e.type === "message_saved" && (e.data as any).content?.includes("这是摘要")));
  assertFields(s.mapped);
});

// ---------- 合成事件：真跑不容易稳定复现的分支 ----------
const entry = (id: number, kind: string, message?: Record<string, unknown>): EntryRecord =>
  ({ id, conversationId: 1, kind, ...(message ? { model: [message] } : {}) }) as unknown as EntryRecord;
const snapshot = (over: Partial<SnapshotEvent> = {}): SnapshotEvent =>
  ({ type: "snapshot", entries: [], tools: [], compactions: [], inbox: [], agent: {}, usage: {}, ...over }) as unknown as SnapshotEvent;
const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;

test("合批顺序打乱（toolcall_start 排在前一块的 text_delta 前）：文字按块补齐，拼起来等于最终回答", () => {
  const m = createDurableEventMapper({ runId: "r" });
  m.attach(snapshot());
  const partial = { role: "assistant", content: [{ type: "text", text: "我" }], stopReason: "pending", timestamp: 1 };
  const out = [
    ...m.map([ev({ type: "message_start", message: partial })]),
    ...m.map([ev({ type: "message_update", usage: {}, changes: [
      { type: "toolcall_start", contentIndex: 1, block: { type: "toolCall", id: "c1", name: "t", arguments: {} } },
      { type: "text_delta", contentIndex: 0, delta: "查一" },
    ] })]),
    ...m.map([ev({ type: "message_end", entry: entry(5, "pi.assistant", { role: "assistant", content: [{ type: "text", text: "我查一下。" }, { type: "toolCall", id: "c1", name: "t", arguments: {} }], stopReason: "toolUse", timestamp: 1, durationMs: 12 }) })]),
  ];
  assert.deepEqual(normalize(out), ["assistant_started", "text_delta:我查一下。", "message_saved:assistant:toolUse"]);
  assert.equal((out.at(-1)!.data as any).durationMs, 12);
});

test("不可见条目：pi.system、pi.reset、kumi.hidden、旧式 display:false 都不落 message_saved；visibleKinds 可扩展", () => {
  const m = createDurableEventMapper({ runId: "r" });
  m.attach(snapshot());
  const out = m.map([
    ev({ type: "message_end", entry: entry(1, "pi.system", { role: "system", content: "" }) }),
    ev({ type: "message_end", entry: entry(2, "pi.reset", { role: "user", content: "交接" }) }),
    ev({ type: "message_end", entry: entry(3, "kumi.hidden", { role: "user", content: "隐藏提示" }) }),
    ev({ type: "message_end", entry: entry(4, "pi.user", { role: "custom", display: false, content: "x" }) }),
    ev({ type: "message_end", entry: entry(5, "pi.user", { role: "user", content: "看得见", timestamp: 9 }) }),
  ]);
  assert.deepEqual(out.map((e) => [e.type, (e.data as any).id]), [["message_saved", "5"]]);
  const m2 = createDurableEventMapper({ runId: () => "r2", visibleKinds: ["kumi.note"] });
  m2.attach(snapshot());
  const out2 = m2.map([ev({ type: "message_end", entry: entry(6, "kumi.note", { role: "user", content: "笔记", timestamp: 3 }) })]);
  assert.deepEqual(out2[0].data, { id: "6", role: "user", content: "笔记", data: { role: "user", content: "笔记", timestamp: 3 }, runId: "r2", createdAt: 3 });
});

test("工具故障 / 孤儿（tool_execution_end 没有结果条目）：tool_finished isError=true、content 为空", () => {
  const m = createDurableEventMapper({ runId: "r" });
  m.attach(snapshot());
  const out = m.map([
    ev({ type: "tool_execution_start", toolCallId: "c9", toolName: "t", args: { a: 1 } }),
    ev({ type: "tool_execution_end", toolCallId: "c9", toolName: "t" }),
    ev({ type: "task_failed", taskId: 3, kind: "pi.tool", message: "boom" }),
  ]);
  assert.deepEqual(out, [
    { type: "tool_started", data: { callId: "c9", name: "t", args: { a: 1 } } },
    { type: "tool_finished", data: { callId: "c9", name: "t", isError: true, result: { content: [] } } },
  ]);
});

test("attach 基线不产出事件；溢出快照补齐缺失的工具与消息、续上进行中的回答", () => {
  const m = createDurableEventMapper({ runId: "r" });
  const user = entry(1, "pi.user", { role: "user", content: "hi", timestamp: 1 });
  m.attach(snapshot({ entries: [user], generation: { attempt: 1, message: { role: "assistant", content: [{ type: "text", text: "已经" }], stopReason: "pending" } as any } }));
  // 基线之后正常的一批
  const a = [...m.map([ev({ type: "message_update", usage: {}, changes: [{ type: "text_delta", contentIndex: 0, delta: "输出" }] })]), ...m.flush()];
  assert.deepEqual(normalize(a), ["text_delta:输出"]);
  // 溢出：中间若干批丢了，换成一个快照
  const asst = entry(2, "pi.assistant", { role: "assistant", content: [{ type: "text", text: "已经输出完了" }, { type: "toolCall", id: "c1", name: "t", arguments: {} }], stopReason: "toolUse", timestamp: 2 });
  const result = entry(3, "pi.tool-result", { role: "toolResult", toolCallId: "c1", toolName: "t", content: [{ type: "text", text: "ok" }], isError: false, durationMs: 7, timestamp: 3 });
  const b = m.map([ev({ ...snapshot({ entries: [user, asst, result], tools: [{ callId: "c2", name: "t2", status: "running" }] as any }) })]);
  assert.deepEqual(normalize(b), [
    "tool_started:c2",
    "text_delta:完了",
    "message_saved:assistant:toolUse",
    "message_saved:toolResult",
  ]);
  // 不会重复落已经发过的用户消息
  assert.ok(!b.some((e) => e.type === "message_saved" && (e.data as any).id === "1"));
});

test("inbox_update：write 模式不展示、重复列表不重发；toEventRows / sourcesUsedEvent 的形状", () => {
  const m = createDurableEventMapper({ runId: "r", queuedText: (id) => `#${id}` });
  m.attach(snapshot());
  const items = [{ id: 7, mode: "steer" }, { id: 8, mode: "write" }, { id: 9, mode: "followUp" }];
  const a = m.map([ev({ type: "inbox_update", items }), ev({ type: "inbox_update", items })]);
  assert.deepEqual(a, [{ type: "queue_updated", data: { items: [{ entryId: "7", kind: "steer", text: "#7" }, { entryId: "9", kind: "followUp", text: "#9" }] } }]);
  const rows = toEventRows([{ type: "turn_started", data: { turn: 1 } }], { workspaceId: "w", runId: "r", createdAt: 5 });
  assert.deepEqual(rows, [{ workspaceId: "w", runId: "r", type: "turn_started", data: '{"turn":1}', createdAt: 5 }]);
  assert.deepEqual(sourcesUsedEvent([{ kind: "memory", id: "m1", name: "偏好" } as any]), { type: "sources_used", data: { items: [{ kind: "memory", id: "m1", name: "偏好" }] } });
});
