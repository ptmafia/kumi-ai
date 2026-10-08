/**
 * 走查 K-28：Agent 编辑器有「开始会话」（用已保存的配置开新会话）；「草稿 / 就绪」是明确的控件并写明含义，
 * 不再藏在页头徽标的点击上。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";
import { BasicSection } from "../src/features/agents/editor/BasicSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(EditorHeader, {
      name: "周报助手",
      color: "blue",
      status: "draft",
      isNew: false,
      canEdit: true,
      savedAt: 1,
      saving: false,
      saveDisabledReason: null,
      onBack() {},
      onSave() {},
      copyLabel: "复制",
      onStart() {},
      dirty: false,
      ...over,
    }),
  );

test("EditorHeader：有「开始会话」；有未保存的更改时写明用的是已保存的配置；新建（还没保存）时没有", () => {
  assert.match(header(), />开始会话</);
  assert.match(header({ dirty: true }), /title="用已保存的配置开始会话"/);
  assert.doesNotMatch(header({ onStart: undefined, isNew: true }), /开始会话/);
});

test("EditorHeader：状态徽标不再是可点击切换的按钮", () => {
  const html = header();
  assert.doesNotMatch(html, /点击切换/);
  assert.match(html, /草稿/);
});

const form = (status: "draft" | "ready") =>
  ({ draft: draftFromConfig("周报助手", { prompt: "p", status }), shown: {}, set() {}, touch() {} }) as any;

test("BasicSection：状态是一组单选（草稿 / 就绪），每一项写明含义", () => {
  const html = renderToStaticMarkup(h(BasicSection, { form: form("draft"), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(html, /role="radiogroup"[^>]*aria-labelledby="agent-status-label"/);
  assert.match(html, /role="radio" aria-checked="true"[^>]*>.*?草稿/s);
  assert.match(html, /还在调试/);
  assert.match(html, /首页默认优先选/);
});
