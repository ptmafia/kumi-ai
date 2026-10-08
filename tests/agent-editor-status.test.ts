/**
 * 走查 K-28：Agent 编辑器有「开始会话」（用已保存的配置开新会话）；状态不再藏在页头徽标的点击上
 * （发布 / 改回草稿见 tests/agent-publish.test.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";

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
