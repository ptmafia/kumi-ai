import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEBUG_PREFIX } from "../src/app/sessions.ts";
import { EMPTY_DEBUG, debugSessionName, debugStatusOf, peekEditorHandoff, remainingDraft, setEditorHandoff, takeEditorHandoff, unsavedBarState } from "../src/features/agents/debug.ts";
import { DebugHeader } from "../src/features/agents/editor/DebugHeader.tsx";

const msg = (role: "user" | "assistant", content: string) => ({ id: content, role, content, createdAt: 1 }) as any;

test("debugSessionName：以「试用 · 」开头（会话列表据此显示试用标签，spec §15.3），截断到 120 字", () => {
  assert.equal(debugSessionName("落地页诊断助手"), "试用 · 落地页诊断助手");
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
  assert.deepEqual(unsavedBarState({ dirty: true, debug: history }), { visible: true, note: "试用仍在用旧配置", primary: "保存并重试" });
  assert.deepEqual(unsavedBarState({ dirty: true, debug: { ...history, running: true } }), { visible: true, note: "试用仍在用旧配置", primary: "保存" });
  // 修复 F7：有历史但找不到上一条输入（例如只有 Agent 的消息），没有可重发的，只给「保存」
  assert.deepEqual(unsavedBarState({ dirty: true, debug: { ...history, lastInput: null } }), { visible: true, note: "试用仍在用旧配置", primary: "保存" });
});

test("remainingDraft（修复 F4）：发出之后输入框还是发出的那段就清空；保存 / 建会话期间又改过，就留下新内容", () => {
  assert.equal(remainingDraft("你好", "你好"), "");
  assert.equal(remainingDraft(" 你好 \n", "你好"), "");
  assert.equal(remainingDraft("你好，再补一句", "你好"), "你好，再补一句");
  assert.equal(remainingDraft("", "你好"), "");
});

test("编辑器交接：新建页「创建并试用」后，编辑器先读一份（渲染时要用），effect 里取一次就删", () => {
  const h = { saved: { id: "agent_1" } as any, focusTrial: true };
  setEditorHandoff("agent_1", h);
  assert.deepEqual(peekEditorHandoff("agent_1"), h, "读不删：StrictMode 下渲染会跑两次");
  assert.deepEqual(takeEditorHandoff("agent_1"), h);
  assert.equal(takeEditorHandoff("agent_1"), null);
  assert.equal(peekEditorHandoff("agent_1"), null);
  assert.equal(takeEditorHandoff("agent_2"), null);
});

test("DebugHeader（Review Focus 5）：默认写明用的是已保存的配置；运行中保存过就提示下一条消息起生效；运行中「重新开始」禁用并写明原因，也不给「在会话中打开」", () => {
  const base = { savedDuringRun: false, running: false, canOpen: true, canRestart: true, onOpen() {}, onRestart() {} };
  const idle = renderToStaticMarkup(h(DebugHeader, base));
  assert.match(idle, /使用已保存的配置/);
  assert.match(idle, /<button[^>]*aria-label="在会话中打开"/); // 只放图标，保留无障碍名称
  assert.match(idle, /重新开始/);
  assert.doesNotMatch(idle, /disabled=""/); // 注意：按钮的 class 里本来就有 "disabled:" 前缀，只能匹配属性
  assert.doesNotMatch(idle, /运行中不能重新开始/);

  const running = renderToStaticMarkup(h(DebugHeader, { ...base, savedDuringRun: true, running: true, canOpen: false }));
  assert.match(running, /配置已更新，下一条消息起生效/);
  assert.doesNotMatch(running, /使用已保存的配置/);
  assert.doesNotMatch(running, /在会话中打开/);
  // 原因完整写在禁用按钮的悬停提示里（英文 / 日文更长，调试栏放不下单独一段文字）
  assert.match(running, /<button[^>]*title="运行中不能重新开始"/);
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
