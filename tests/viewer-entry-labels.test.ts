// 页头里回编辑器的入口按权限叫（第 2 期验收：只有查看权限的成员在发布页右上角看到「回到编辑」）：
// 能改的人「回到编辑」；只能查看的人「查看页面 / 查看表单」（进只读编辑器）、预览里「退出预览」——不出现编辑暗示。jsdom 里真实挂载页头。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";

const dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
g.IS_REACT_ACT_ENVIRONMENT = true;
g.requestAnimationFrame ??= (cb: (n: number) => void) => setTimeout(() => cb(0), 0);
g.localStorage ??= dom.window.localStorage;
g.navigator ??= dom.window.navigator;
// 中文界面（i18n 按 localStorage 里存的界面语言定）
dom.window.localStorage.setItem("kumi-locale", "zh");
const { createRoot } = await import("react-dom/client");
const { TopBar } = await import("../src/features/landing-pages/editor/TopBar.tsx");
const { EditorTopBar } = await import("../src/features/forms/editor/EditorTopBar.tsx");

async function render(el: ReturnType<typeof h>): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return host;
}
const noop = () => {};

test("落地页编辑器预览里：能改的人「回到编辑」，只能查看的人「退出预览」", async () => {
  const props = { name: "页", handle: null, status: "saved", saveError: null, showSave: false, blocking: 0, canUndo: false, canRedo: false, editable: false, preview: true, compact: false, previewFrames: [], onMedia: noop, onBack: noop, onCheck: noop, onPreview: noop, onVersions: noop, onPublish: noop, onData: noop } as const;
  const editor = await render(h(TopBar, { ...props, canPublish: true } as never));
  assert.match(editor.querySelector("[data-lp-preview]")!.textContent!, /回到编辑/);
  const viewer = await render(h(TopBar, { ...props, canPublish: false } as never));
  const b = viewer.querySelector("[data-lp-preview]")!;
  assert.match(b.textContent!, /退出预览/);
  assert.doesNotMatch(viewer.textContent!, /回到编辑/);
});

test("表单的发布 / 分析页：能改的人「回到编辑」，只能查看的人「查看表单」；预览里查看者「退出预览」", async () => {
  const props = { name: "表", status: "saved", saveError: null, showSave: false, locales: ["zh"], locale: "zh", onLocale: noop, canUndo: false, canRedo: false, onUndo: noop, onRedo: noop, onVersions: noop, onExport: noop, onBack: noop, compact: false, onTab: noop } as const;
  const editor = await render(h(EditorTopBar, { ...props, tab: "publish", canPublish: true } as never));
  assert.equal(editor.querySelector("[data-editor-back-edit]")!.getAttribute("data-editor-back-edit"), "edit");
  assert.match(editor.querySelector("[data-editor-back-edit]")!.textContent!, /回到编辑/);
  const viewer = await render(h(EditorTopBar, { ...props, tab: "publish", canPublish: false } as never));
  const b = viewer.querySelector("[data-editor-back-edit]")!;
  assert.equal(b.getAttribute("data-editor-back-edit"), "view");
  assert.match(b.textContent!, /查看表单/);
  assert.doesNotMatch(viewer.textContent!, /回到编辑/);
  const preview = await render(h(EditorTopBar, { ...props, tab: "preview", canPublish: false } as never));
  assert.match(preview.querySelector("[data-editor-preview]")!.textContent!, /退出预览/);
});
