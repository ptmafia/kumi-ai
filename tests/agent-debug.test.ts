import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEBUG_PREFIX } from "../src/app/sessions.ts";
import { EMPTY_DEBUG, debugSessionName, debugStatusOf, handoffDraft, peekEditorHandoff, remainingDraft, setEditorHandoff, takeEditorHandoff, unsavedBarState } from "../src/features/agents/debug.ts";
import { draftFromResource } from "../src/features/agents/model.ts";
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
  // 修复 F7：有历史但找不到上一条输入（例如只有 Agent 的消息），没有可重发的，只给「保存」
  assert.deepEqual(unsavedBarState({ dirty: true, debug: { ...history, lastInput: null } }), { visible: true, note: "调试仍在用旧配置", primary: "保存" });
});

test("remainingDraft（修复 F4）：发出之后输入框还是发出的那段就清空；保存 / 建会话期间又改过，就留下新内容", () => {
  assert.equal(remainingDraft("你好", "你好"), "");
  assert.equal(remainingDraft(" 你好 \n", "你好"), "");
  assert.equal(remainingDraft("你好，再补一句", "你好"), "你好，再补一句");
  assert.equal(remainingDraft("", "你好"), "");
});

test("编辑器交接：新建 Agent 保存后，新挂载的编辑器先读一份（渲染时要用），effect 里取一次就删", () => {
  const h = { send: "你好", debugDraft: "你好" };
  setEditorHandoff("agent_1", h);
  assert.deepEqual(peekEditorHandoff("agent_1"), h, "读不删：StrictMode 下渲染会跑两次");
  assert.deepEqual(takeEditorHandoff("agent_1"), h);
  assert.equal(takeEditorHandoff("agent_1"), null);
  assert.equal(peekEditorHandoff("agent_1"), null);
  assert.equal(takeEditorHandoff("agent_2"), null);
});

test("handoffDraft（终审 Minor 1）：保存期间左栏又改了内容，新实例以它为初始草稿（显示成未保存的更改）；和保存结果一样就用保存结果", () => {
  const saved = { id: "agent_1", kind: "agent", name: "新助手", data: { prompt: "你是助手" }, updatedAt: 1 } as any;
  const base = draftFromResource(saved);
  assert.equal(handoffDraft(base, null), base);
  assert.equal(handoffDraft(base, { saved }), base);
  const typed = { ...base, description: "保存期间补的描述" };
  assert.equal(handoffDraft(base, { saved, formDraft: typed }), typed);
  // 只是写法不同（名称首尾空白）：算没改，用保存结果
  assert.equal(handoffDraft(base, { saved, formDraft: { ...base, name: " 新助手 " } }), base);
});

test("DebugHeader（Review Focus 5）：默认写明用的是已保存的配置；运行中保存过就提示下一条消息起生效；运行中「重新开始」禁用并写明原因，也不给「在会话中打开」", () => {
  const base = { savedDuringRun: false, running: false, canOpen: true, canRestart: true, onOpen() {}, onRestart() {} };
  const idle = renderToStaticMarkup(h(DebugHeader, base));
  assert.match(idle, /使用已保存的配置/);
  assert.match(idle, /在会话中打开/);
  assert.match(idle, /重新开始/);
  assert.doesNotMatch(idle, /disabled=""/); // 注意：按钮的 class 里本来就有 "disabled:" 前缀，只能匹配属性
  assert.doesNotMatch(idle, /运行中不能重新开始/);

  const running = renderToStaticMarkup(h(DebugHeader, { ...base, savedDuringRun: true, running: true, canOpen: false }));
  assert.match(running, /配置已更新，下一条消息起生效/);
  assert.doesNotMatch(running, /使用已保存的配置/);
  assert.doesNotMatch(running, /在会话中打开/);
  // 修复 F1：原因完整显示，不截断（1280 宽、侧栏展开时也放得下，t8 实测）
  assert.match(running, /<span class="[^"]*">运行中不能重新开始<\/span>/);
  assert.doesNotMatch(running, /<span class="[^"]*\btruncate\b[^"]*">运行中不能重新开始/);
  // 这时栏头只剩「重新开始」一个按钮，它是禁用的
  assert.equal((running.match(/<button/g) ?? []).length, 1);
  assert.match(running, /<button[^>]*disabled=""/);
});

test("DebugHeader（修复 F2）：还没有调试会话（包括正在建会话）时不给「重新开始」，和「在会话中打开」一样直接不显示", () => {
  const none = renderToStaticMarkup(
    h(DebugHeader, { savedDuringRun: false, running: false, canOpen: false, canRestart: false, onOpen() {}, onRestart() {} }),
  );
  assert.match(none, /使用已保存的配置/);
  assert.doesNotMatch(none, /重新开始/);
  assert.equal((none.match(/<button/g) ?? []).length, 0);
});
