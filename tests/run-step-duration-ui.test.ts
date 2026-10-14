/**
 * pi-durable R4 前端：运行里每一步显示耗时（模型回答一步、工具调用一步，同一列），以及隐藏条目（kumi.hidden、display:false）不渲染。
 * 事件流 → liveReducer → buildTurns → StepGroup 静态渲染；没有 durationMs（旧运行时）时不出现模型回答行，工具步骤照旧按时间戳算。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialLive, liveReducer, type LiveState, type RunEvent } from "../src/features/conversation/runState.ts";
import { buildTurns } from "../src/features/conversation/model.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { isHiddenMessage, messageDurationMs } from "../src/features/conversation/messageMeta.ts";
import { StepGroup, stepDurationLabel } from "../src/features/conversation/Steps.tsx";
import { Transcript } from "../src/features/conversation/Transcript.tsx";
import en from "../shared/i18n/locales/en/conversation.ts";
import ja from "../shared/i18n/locales/ja/conversation.ts";
import type { Step } from "../src/features/conversation/types.ts";

const label = createLabeler([] as any, new Map());
let eid = 0;
const ev = (type: string, data: any, createdAt: number): RunEvent => ({ id: ++eid, type, data, createdAt });
const play = (events: RunEvent[]): LiveState => {
  let s = liveReducer(initialLive([], null), { type: "sent", runId: "r1", input: "查一下" });
  for (const e of events) s = liveReducer(s, { type: "event", event: e, epoch: s.epoch });
  return s;
};
const turnsOf = (s: LiveState) => buildTurns({ messages: s.messages, running: s.running, partial: s.partial, tools: s.tools, approvals: [], notices: [], error: null, label });
const stepsOf = (s: LiveState): Step[] => turnsOf(s).flatMap((t) => t.items.flatMap((i) => (i.type === "steps" ? i.steps : [])));
// 「模型回答」只在用户展开的运行详情里（UX 审查 #5）：这里按展开渲染；运行中自动展开不显示的情形见 tests/ux-review-conversation.test.ts
const renderSteps = (steps: Step[]) => renderToStaticMarkup(h(StepGroup, { steps, settled: false, defaultExpanded: true }));

const userMsg = { id: "u1", role: "user", content: "查一下", data: { role: "user", content: [{ type: "text", text: "查一下" }] }, runId: "r1", createdAt: 1000 };
const assistantCall = (durationMs?: number) => ({
  id: "a1",
  role: "assistant",
  content: "",
  data: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "web_fetch", arguments: { url: "https://example.com" } }], stopReason: "toolUse", timestamp: 1000 },
  runId: "r1",
  createdAt: 1000,
  ...(durationMs !== undefined ? { durationMs } : {}),
});
const toolResult = (durationMs?: number) => ({
  id: "t1",
  role: "toolResult",
  content: "ok",
  data: { role: "toolResult", toolCallId: "c1", toolName: "web_fetch", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 5000, ...(durationMs !== undefined ? { durationMs } : {}) },
  runId: "r1",
  createdAt: 5000,
});
const hidden = { id: "h1", role: "user", content: "只给模型看的提示", data: { role: "user", kind: "kumi.hidden", content: [{ type: "text", text: "只给模型看的提示" }] }, runId: "r1", createdAt: 999 };
const hiddenCustom = { id: "h2", role: "custom", content: "说明", data: { role: "custom", customType: "kumi.language", display: false, content: "说明" }, runId: "r1", createdAt: 999 };

test("事件流带 durationMs：模型回答一行 + 工具一行，各自显示耗时（工具用 tool_finished.durationMs，不用时间戳相减）", () => {
  const s = play([
    ev("run_started", {}, 1000),
    ev("message_saved", userMsg, 1000),
    ev("message_saved", assistantCall(1200), 2200),
    ev("tool_started", { callId: "c1", name: "web_fetch", args: {} }, 2200),
    ev("tool_finished", { callId: "c1", name: "web_fetch", isError: false, result: { content: [{ type: "text", text: "ok" }] }, durationMs: 850 }, 9000),
  ]);
  assert.equal(s.tools.c1.durationMs, 850);
  const steps = stepsOf(s);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].modelMs, 1200);
  assert.equal(steps[0].durationMs, 850, "运行时给的工具耗时优先，不是 9000-1000");
  const html = renderSteps(steps);
  assert.match(html, /data-step-model/);
  assert.match(html, />思考</);
  assert.doesNotMatch(html, /模型回答/, "「模型回答」是检查标准禁用说法（走查 10b）");
  assert.match(html, /1\.2 秒/);
  assert.match(html, /0\.9 秒/);
  // 只加一列：模型回答行与工具行的耗时用同一个右对齐的列
  assert.equal((html.match(/ml-auto shrink-0 font-sans text-micro tabular-nums/g) ?? []).length, 2);
});

test("会话详情（落库后）：durationMs 在 data 里或顶层都能读到；toolResult 的耗时优先于时间戳", () => {
  assert.equal(messageDurationMs({ data: { durationMs: 42 } }), 42);
  assert.equal(messageDurationMs({ data: {}, durationMs: 7 } as any), 7);
  assert.equal(messageDurationMs({ data: {} }), undefined);
  const turns = buildTurns({ messages: [userMsg, assistantCall(3000), toolResult(1500)] as any, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label });
  const steps = turns.flatMap((t) => t.items.flatMap((i) => (i.type === "steps" ? i.steps : [])));
  assert.equal(steps[0].modelMs, 3000);
  assert.equal(steps[0].durationMs, 1500);
  assert.match(renderSteps(steps), /3\.0 秒[\s\S]*1\.5 秒/);
});

test("旧运行时没有 durationMs：不出现模型回答行，工具耗时照旧按时间戳算，不留空列", () => {
  const live = play([
    ev("message_saved", userMsg, 1000),
    ev("message_saved", assistantCall(), 1000),
    ev("tool_started", { callId: "c1", name: "web_fetch", args: {} }, 1000),
    ev("tool_finished", { callId: "c1", name: "web_fetch", isError: false, result: { content: [{ type: "text", text: "ok" }] } }, 3000),
  ]);
  const steps = stepsOf(live);
  assert.equal(steps[0].modelMs, undefined);
  assert.equal(steps[0].durationMs, 2000);
  const html = renderSteps(steps);
  assert.doesNotMatch(html, /data-step-model/);
  assert.doesNotMatch(html, />思考</);
  assert.equal((html.match(/ml-auto shrink-0 font-sans text-micro tabular-nums/g) ?? []).length, 1);

  const saved = buildTurns({ messages: [userMsg, assistantCall(), toolResult()] as any, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label });
  const s2 = saved.flatMap((t) => t.items.flatMap((i) => (i.type === "steps" ? i.steps : [])));
  assert.equal(s2[0].modelMs, undefined);
  assert.equal(s2[0].durationMs, 4000);
});

test("kumi.hidden 与 display:false 的条目不渲染：实时事件不进消息列表，会话详情里也跳过", () => {
  assert.equal(isHiddenMessage(hidden as any), true);
  assert.equal(isHiddenMessage(hiddenCustom as any), true);
  assert.equal(isHiddenMessage({ role: "custom", data: { customType: "kumi.review_result", display: true } } as any), false);
  assert.equal(isHiddenMessage(userMsg as any), false);

  const s = play([ev("message_saved", hidden, 999), ev("message_saved", hiddenCustom, 999), ev("message_saved", userMsg, 1000)]);
  assert.deepEqual(s.messages.map((m) => m.id), ["u1"]);

  const turns = buildTurns({ messages: [hidden, hiddenCustom, userMsg] as any, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user?.text, "查一下");
  const html = renderToStaticMarkup(h(Transcript as any, {
      turns,
      agent: { id: "a", kind: "agent", name: "Kumi", data: { color: "blue" } },
      canEdit: true,
      running: false,
      busy: false,
      artifacts: { sessionArtifacts: [], byId: new Map(), inText: new Map(), orphans: [] },
      liveStepIds: new Set<string>(),
      approvalView: () => ({ source: null, label: "", timeoutSeconds: 300 }),
      onDecide: async () => {},
      onReconnect: () => {},
      onOpenArtifact: () => {},
      variant: "page",
      onRegenerate: () => {},
    }));
  assert.match(html, /查一下/);
  assert.doesNotMatch(html, /只给模型看的提示/);
  assert.doesNotMatch(html, /说明/);
});

test("三语：思考这一行的文案在 en / ja 字典里都有，且不出现底层服务 / 模型厂商名", () => {
  assert.equal((en as Record<string, string>)["step::思考"], "Thinking");
  assert.equal((ja as Record<string, string>)["step::思考"], "思考");
  for (const v of [(en as Record<string, string>)["step::思考"], (ja as Record<string, string>)["step::思考"]]) assert.doesNotMatch(v, /anthropic|openai|claude|gpt|pi-durable|durable|model/i);
});

test("不到 0.1 秒的步骤不显示时长（走查 10b：步骤行写「0.0 秒」）；思考不到 0.1 秒时整行不出现", () => {
  assert.equal(stepDurationLabel(undefined), "");
  assert.equal(stepDurationLabel(0), "");
  assert.equal(stepDurationLabel(49), "");
  assert.equal(stepDurationLabel(99), "");
  assert.equal(stepDurationLabel(100), "0.1 秒");
  assert.equal(stepDurationLabel(1500), "1.5 秒");
  const s = play([
    ev("message_saved", userMsg, 1000),
    ev("message_saved", assistantCall(30), 1000),
    ev("tool_started", { callId: "c1", name: "web_fetch", args: {} }, 1000),
    ev("tool_finished", { callId: "c1", name: "web_fetch", isError: false, result: { content: [{ type: "text", text: "ok" }] }, durationMs: 20 }, 1020),
  ]);
  const html = renderSteps(stepsOf(s));
  assert.doesNotMatch(html, /0\.0 秒/);
  assert.doesNotMatch(html, /data-step-model/);
});
