import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEBUG_PREFIX } from "../src/app/sessions.ts";
import { EMPTY_DEBUG, debugSessionName, debugStatusOf, setDebugHandoff, takeDebugHandoff, unsavedBarState } from "../src/features/agents/debug.ts";
import { DebugHeader } from "../src/features/agents/editor/DebugHeader.tsx";

const msg = (role: "user" | "assistant", content: string) => ({ id: content, role, content, createdAt: 1 }) as any;

test("debugSessionName：以「调试 · 」开头（侧栏据此显示调试标签，spec §15.3），截断到 120 字", () => {
  assert.equal(debugSessionName("落地页诊断助手"), "调试 · 落地页诊断助手");
  assert.ok(debugSessionName("x").startsWith(DEBUG_PREFIX));
  assert.equal(debugSessionName("名".repeat(200)).length, 120);
});

test("debugStatusOf：没发过消息是空的；有记录后给出最近一次输入——本页发出的优先，没有就取最后一条用户消息", () => {
  assert.deepEqual(debugStatusOf({ messages: [], running: false, lastInput: null }), EMPTY_DEBUG);
  assert.deepEqual(debugStatusOf({ messages: [], running: true, lastInput: "诊断本周落地页" }), { hasHistory: true, running: true, lastInput: "诊断本周落地页" });
  assert.deepEqual(debugStatusOf({ messages: [msg("user", " 第一条 "), msg("assistant", "回复")], running: false, lastInput: null }), {
    hasHistory: true,
    running: false,
    lastInput: "第一条",
  });
  assert.equal(debugStatusOf({ messages: [msg("user", "旧的")], running: false, lastInput: "新的" }).lastInput, "新的");
});

test("unsavedBarState（Review Focus 5）：没改动不显示；调试区有历史时写明仍在用旧配置并给「保存并重试」；调试运行中只给「保存」", () => {
  assert.equal(unsavedBarState({ dirty: false, debug: EMPTY_DEBUG }).visible, false);
  assert.deepEqual(unsavedBarState({ dirty: true, debug: EMPTY_DEBUG }), { visible: true, note: null, primary: "保存" });
  const history = { hasHistory: true, running: false, lastInput: "诊断本周落地页" };
  assert.deepEqual(unsavedBarState({ dirty: true, debug: history }), { visible: true, note: "调试仍在用旧配置", primary: "保存并重试" });
  assert.deepEqual(unsavedBarState({ dirty: true, debug: { ...history, running: true } }), { visible: true, note: "调试仍在用旧配置", primary: "保存" });
});

test("调试交接：新建 Agent 保存后，新挂载的编辑器取一次就删", () => {
  setDebugHandoff("agent_1", "你好");
  assert.equal(takeDebugHandoff("agent_1"), "你好");
  assert.equal(takeDebugHandoff("agent_1"), null);
  assert.equal(takeDebugHandoff("agent_2"), null);
});

test("DebugHeader（Review Focus 5）：默认写明用的是已保存的配置；运行中保存过就提示下一条消息起生效；运行中「重新开始」禁用并写明原因，也不给「在会话中打开」", () => {
  const base = { savedDuringRun: false, running: false, canOpen: true, canRestart: true, onOpen() {}, onRestart() {} };
  const idle = renderToStaticMarkup(h(DebugHeader, base));
  assert.match(idle, /使用已保存的配置/);
  assert.match(idle, /在会话中打开/);
  assert.match(idle, /重新开始/);
  assert.doesNotMatch(idle, /disabled=""/); // 注意：按钮的 class 里本来就有 "disabled:" 前缀，只能匹配属性
  assert.doesNotMatch(idle, /运行中，停止后才能重新开始/);

  const running = renderToStaticMarkup(h(DebugHeader, { ...base, savedDuringRun: true, running: true, canOpen: false, canRestart: false }));
  assert.match(running, /配置已更新，下一条消息起生效/);
  assert.doesNotMatch(running, /使用已保存的配置/);
  assert.doesNotMatch(running, /在会话中打开/);
  assert.match(running, /运行中，停止后才能重新开始/);
  // 这时栏头只剩「重新开始」一个按钮，它是禁用的
  assert.equal((running.match(/<button/g) ?? []).length, 1);
  assert.match(running, /<button[^>]*disabled=""/);
});
