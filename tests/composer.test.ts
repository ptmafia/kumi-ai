import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { composerMode, shouldSubmitOnKey } from "../src/features/conversation/composerMode.ts";
import { Composer } from "../src/features/conversation/Composer.tsx";

const base = { draft: "", running: false, sending: false, archived: false, canEdit: true };

test("composerMode 覆盖 spec §7.6 的每个状态", () => {
  assert.equal(composerMode(base), "idle");
  assert.equal(composerMode({ ...base, draft: "hi" }), "idle");
  assert.equal(composerMode({ ...base, sending: true }), "sending");
  assert.equal(composerMode({ ...base, running: true }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "  " }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "补充" }), "steer");
  assert.equal(composerMode({ ...base, archived: true, running: true }), "archived");
  assert.equal(composerMode({ ...base, canEdit: false, archived: true }), "readonly");
});

test("shouldSubmitOnKey：Enter 提交；Shift+Enter 换行；输入法组字中（isComposing 或 keyCode 229）不提交", () => {
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false }), true);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, keyCode: 229 }), false);
  assert.equal(shouldSubmitOnKey({ key: "a", shiftKey: false }), false);
});

const noop = () => {};
const render = (props: any) =>
  renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "回复…", onSend: noop, onSteer: noop, onStop: noop, ...props }));

test("Composer：空闲且没有输入时发送按钮禁用；发送按钮用强调色", () => {
  const html = render({ mode: "idle" });
  assert.match(html, /aria-label="发送"[^>]*disabled|disabled[^>]*aria-label="发送"/);
  assert.match(html, /bg-accent-ink/);
});

test("Composer：运行中没有输入时显示停止按钮", () => {
  assert.match(render({ mode: "stop" }), /aria-label="停止运行"/);
});

test("Composer：运行中有输入时主按钮是插话，另有其他发送方式菜单", () => {
  const html = render({ mode: "steer", value: "补充" });
  assert.match(html, /插话/);
  assert.match(html, /aria-label="其他发送方式"/);
});

test("Composer：已归档时换成横条，并提供取消归档入口", () => {
  const html = render({ mode: "archived", onUnarchive: noop });
  assert.match(html, /此会话已归档/);
  assert.match(html, /取消归档后继续/);
  assert.doesNotMatch(html, /<textarea/);
});

test("Composer：查看者模式下输入框禁用，并显示说明", () => {
  const html = render({ mode: "readonly", readonlyText: "你是查看者，无法发送消息" });
  assert.match(html, /<textarea[^>]*disabled/);
  assert.match(html, /你是查看者，无法发送消息/);
});

test("Composer：插话草稿超过 4000 字时禁用插话按钮，改显示超限提示", () => {
  const html = render({ mode: "steer", value: "字".repeat(4001) });
  assert.match(html, /插话最多 4000 字（当前 4001 字）/);
  assert.match(html, /<button[^>]*\bdisabled\b[^>]*>(?:(?!<\/?button)[\s\S])*插话/);
});
