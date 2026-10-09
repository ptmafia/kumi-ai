/**
 * 提问卡前端（spec §3.3.2）：等回答时的表单与按钮（吸底）、查看者只读、回答后收起成「你的回答」；
 * 会话里 ask_user 的步骤变成独立的提问项、待回答的问题按 toolCallId 挂上，子 Agent 转发来的放在最后一轮；
 * 运行状态条把提问算进「N 项等你处理」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuestionCard, answerText } from "../src/features/cards/QuestionCard.tsx";
import { buildTurns } from "../src/features/conversation/model.ts";
import { liveReducer, initialLive } from "../src/features/conversation/runState.ts";
import { RunStatusBar, runStatusCounts } from "../src/features/conversation/RunStatus.tsx";

const form = {
  type: "object" as const,
  properties: {
    goal: { type: "string" as const, title: "目标", oneOf: [{ const: "acquire", title: "拉新" }, { const: "convert", title: "转化" }] },
    budget: { type: "number" as const, title: "预算", "x-kumi-unit": "currency:CNY", default: 50000 },
    rush: { type: "boolean" as const, title: "加急" },
  },
  required: ["goal"],
};
const q = { actionId: "act_q", title: "这次活动更看重什么？", description: "决定预算怎么分", form, allowSkip: true };

test("等回答：表单、预填、「跳过，让 Agent 自己判断」与「提交」在吸底的按钮栏里", () => {
  const html = renderToStaticMarkup(h(QuestionCard, { question: q, canAnswer: true, onAnswer: async () => ({ ok: true }) }));
  assert.match(html, /需要你回答/);
  assert.match(html, /data-question="act_q"/);
  assert.match(html, /决定预算怎么分/);
  assert.match(html, /value="50000"/);
  assert.match(html, /sticky bottom-0[\s\S]*跳过，让 Agent 自己判断[\s\S]*提交/);
  const noSkip = renderToStaticMarkup(h(QuestionCard, { question: { ...q, allowSkip: false, submitLabel: "就这样" }, canAnswer: true, onAnswer: async () => ({ ok: true }) }));
  assert.doesNotMatch(noSkip, /跳过/);
  assert.match(noSkip, />就这样</);
});

test("查看者只读：没有按钮，写明不能回答", () => {
  const html = renderToStaticMarkup(h(QuestionCard, { question: q, canAnswer: false }));
  assert.doesNotMatch(html, />提交</);
  assert.match(html, /查看者无法回答问题。/);
});

test("回答后收起成一行：选项用标题、金额按币种、开关写是 / 否；跳过与超时各有说法", () => {
  const html = renderToStaticMarkup(h(QuestionCard, { question: { ...q, actionId: undefined }, result: { status: "answered", values: { goal: "convert", budget: 80000, rush: true } }, canAnswer: true }));
  assert.match(html, /你的回答：目标：转化；预算：.*80,000.*；加急：是/);
  assert.match(renderToStaticMarkup(h(QuestionCard, { question: q, result: { status: "skipped" }, canAnswer: true })), /已跳过，Agent 按自己的判断继续/);
  assert.match(renderToStaticMarkup(h(QuestionCard, { question: q, result: { status: "expired" }, canAnswer: true })), /没人回答，Agent 按自己的判断继续/);
  assert.equal(answerText(form, { goal: "acquire" }), "目标：拉新");
});

test("会话：ask_user 步骤是独立的提问项，待回答的问题按 toolCallId 挂上；子 Agent 转发来的放在最后一轮", () => {
  const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
  const messages = [
    { id: "u1", role: "user", content: "做活动", data: { content: "做活动" }, runId: "r", createdAt: 1 },
    { id: "a1", role: "assistant", content: "", data: { content: [{ type: "toolCall", id: "call_ask", name: "ask_user", arguments: { title: q.title, form } }] }, runId: "r", createdAt: 2 },
  ];
  const turns = buildTurns({
    messages: messages as any,
    running: true,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    label: label as any,
    questions: [
      { ...q, toolCallId: "call_ask", name: q.title, agentId: "a" },
      { ...q, actionId: "act_sub", toolCallId: "call_other", name: "调研员 · 问题", agentId: "b", source: "调研员" },
    ],
  });
  const items = turns[0].items as any[];
  assert.deepEqual(items.map((i) => i.type), ["question", "question"]);
  assert.equal(items[0].step.id, "call_ask");
  assert.equal(items[0].pending.actionId, "act_q");
  assert.equal(items[1].pending.source, "调研员");
  assert.equal(items[1].step, undefined);
});

test("运行状态：input_required / input_answered 增减待回答；状态条写「N 项等你处理」", () => {
  let s = initialLive([], "run_1");
  s = { ...s, running: true };
  s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id: 1, type: "input_required", data: { ...q, toolCallId: "c", name: q.title, agentId: "a" }, createdAt: 1 } } as any);
  assert.equal(s.questions.length, 1);
  s = liveReducer(s, { type: "event", epoch: s.epoch, event: { id: 2, type: "input_answered", data: { actionId: "act_q" }, createdAt: 2 } } as any);
  assert.equal(s.questions.length, 0);
  const html = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: runStatusCounts([], 2), startedAt: null, scrollRoot: null }));
  assert.match(html, /2 项等你处理/);
});
