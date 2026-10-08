import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeSection, fieldBaseKey, fieldDomId, sectionDomId, sectionLabel } from "../src/features/agents/sections.ts";
import { readOnlyGuard } from "../src/components/readOnly.ts";
import { FormField } from "../src/features/agents/editor/FormField.tsx";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";
import { BasicSection } from "../src/features/agents/editor/BasicSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

test("sections：分区与字段的 DOM id、分区标签", () => {
  assert.equal(sectionDomId("capabilities"), "agent-section-capabilities");
  assert.equal(fieldDomId("starters.2"), "agent-field-starters-2");
  assert.equal(sectionLabel("memory"), "记忆与资产");
});

test("fieldBaseKey：修复 F4——出错字段没有对应 DOM 元素时，用它取字段名去拼提示；子字段取父字段", () => {
  assert.equal(fieldBaseKey("starters.2"), "starters");
  assert.equal(fieldBaseKey("name"), "name");
  assert.equal(fieldBaseKey("providerId"), "providerId");
});

test("activeSection：取最后一个顶部已滚到视口上沿（含 24px 余量）的分区；滚到底时取最后一个", () => {
  const tops = [
    { id: "basic" as const, top: 0 },
    { id: "prompt" as const, top: 400 },
    { id: "capabilities" as const, top: 900 },
  ];
  assert.equal(activeSection(tops, 0, false), "basic");
  assert.equal(activeSection(tops, 380, false), "prompt");
  assert.equal(activeSection(tops, 600, false), "prompt");
  assert.equal(activeSection(tops, 600, true), "capabilities");
  assert.equal(activeSection([], 0, false), null);
});

const ev = (key?: string) => ({
  key,
  prevented: false,
  stopped: false,
  preventDefault() {
    this.prevented = true;
  },
  stopPropagation() {
    this.stopped = true;
  },
});

test("readOnlyGuard：关闭时不加任何属性", () => {
  assert.deepEqual(readOnlyGuard(false), {});
});

test("readOnlyGuard：拦下点击、指针和会改值的按键，放行 Tab 与 Escape（裁定 M2-9）", () => {
  const g = readOnlyGuard(true) as any;
  assert.equal(g["aria-disabled"], true);
  const click = ev();
  g.onClickCapture(click);
  assert.ok(click.prevented && click.stopped);
  const down = ev();
  g.onPointerDownCapture(down);
  assert.ok(down.prevented && down.stopped);
  for (const k of [" ", "Enter", "ArrowDown", "ArrowUp"]) {
    const e = ev(k);
    g.onKeyDownCapture(e);
    assert.ok(e.prevented && e.stopped, `应拦下 ${JSON.stringify(k)}`);
  }
  for (const k of ["Tab", "Escape"]) {
    const e = ev(k);
    g.onKeyDownCapture(e);
    assert.ok(!e.prevented && !e.stopped, `应放行 ${k}`);
  }
});

test("FormField：标签关联控件；有错误时 aria-invalid，aria-describedby 指向错误文字", () => {
  const ok = renderToStaticMarkup(h(FormField, { field: "name", label: "名称", help: "说明", children: (a: any) => h("input", a) }));
  assert.match(ok, /<label[^>]*for="agent-field-name"/);
  assert.match(ok, /<input[^>]*id="agent-field-name"/);
  assert.match(ok, /aria-describedby="agent-field-name-help"/);
  assert.doesNotMatch(ok, /aria-invalid/);
  const bad = renderToStaticMarkup(
    h(FormField, { field: "name", label: "名称", help: "说明", error: "请输入 Agent 名称", children: (a: any) => h("input", a) }),
  );
  assert.match(bad, /aria-invalid="true"/);
  assert.match(bad, /aria-describedby="agent-field-name-error"/);
  assert.match(bad, /id="agent-field-name-error"[^>]*>请输入 Agent 名称/);
  assert.doesNotMatch(bad, /说明/);
});

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(EditorHeader, {
      name: "落地页诊断助手",
      color: "blue",
      status: "ready",
      isNew: false,
      canEdit: true,
      savedAt: Date.UTC(2026, 8, 28, 11, 26),
      saving: false,
      saveDisabledReason: null,
      onBack() {},
      onSave() {},
      onHistory() {},
      onCopy() {},
      copyLabel: "复制",
      onDelete() {},
      deleteBlockedReason: null,
      ...over,
    }),
  );

test("EditorHeader：可编辑的用户有保存、⋯、历史版本，状态只显示（发布 / 改回草稿是明确的操作），名称用衬线；页头带 aria-label 供脚本定位", () => {
  const html = header();
  assert.match(html, /<header[^>]*aria-label="编辑器页头"/);
  assert.match(html, />保存<\/button>/);
  assert.match(html, /aria-label="Agent 操作"/);
  assert.match(html, /历史版本/);
  assert.match(html, /已发布/);
  assert.match(html, /上次保存 /);
  assert.match(html, /font-serif/);
});

test("EditorHeader：查看者看不到保存和 ⋯，状态不是按钮，历史版本仍可看（spec §9.7）", () => {
  const html = header({ canEdit: false });
  assert.doesNotMatch(html, />保存<\/button>/);
  assert.doesNotMatch(html, /Agent 操作/);
  assert.doesNotMatch(html, /点击切换/);
  assert.match(html, /历史版本/);
});

test("EditorHeader：新建时显示「尚未保存」，没有历史版本和 ⋯；保存禁用时，原因在「上次保存」旁边写成看得见的小字（M3 全局约束），外层 span 的 title 只作兜底", () => {
  const html = header({ isNew: true, savedAt: null, onHistory: undefined, onCopy: undefined, onDelete: undefined });
  assert.match(html, /尚未保存/);
  assert.doesNotMatch(html, /历史版本/);
  assert.doesNotMatch(html, /Agent 操作/);
  const clean = header({ saveDisabledReason: "没有需要保存的更改" });
  assert.match(clean, /上次保存 [^<]*<\/span><span[^>]*class="[^"]*text-caption text-ink-3[^"]*"[^>]*>没有需要保存的更改<\/span>/);
  assert.match(clean, /<button[^>]*disabled=""[^>]*>保存<\/button>/);
  assert.match(clean, /<span[^>]*title="没有需要保存的更改"[^>]*><button[^>]*disabled=""/);
  const removed = header({ saveDisabledReason: "这个 Agent 已被删除，无法保存" });
  assert.match(removed, /<span[^>]*text-ink-3[^>]*>这个 Agent 已被删除，无法保存<\/span>/);
  const enabled = header();
  assert.match(enabled, /上次保存 [^<]*<\/span><span class="ml-auto"><\/span>/);
  assert.doesNotMatch(enabled, /<span[^>]*title="[^"]*"[^>]*><button[^>]*>保存/);
  // 查看者没有保存按钮，也就不显示禁用原因
  assert.doesNotMatch(header({ canEdit: false, saveDisabledReason: "没有需要保存的更改" }), /没有需要保存的更改/);
});

const fakeForm = () =>
  ({
    draft: draftFromConfig("落地页诊断助手", { prompt: "p", starters: ["诊断本周落地页的转化漏斗"] }),
    shown: {},
    set() {},
    touch() {},
  }) as any;

test("BasicSection（查看者）：输入框只读而不是禁用，颜色按钮带 aria-disabled 而没有 disabled，没有增删开场问题的入口", () => {
  const html = renderToStaticMarkup(h(BasicSection, { form: fakeForm(), readOnly: true, data: {} as any, agentId: "agent_1" }));
  // React 19 的 renderToStaticMarkup 输出的是驼峰的 readOnly=""，并把 value 放在最后（实测）
  assert.match(html, /<input[^>]*readOnly=""[^>]*value="落地页诊断助手"/);
  assert.doesNotMatch(html, /添加开场问题/);
  assert.doesNotMatch(html, /删除开场问题/);
  const radios = html.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, 3);
  for (const r of radios) {
    assert.match(r, /aria-disabled="true"/);
    assert.doesNotMatch(r, /\sdisabled=""/);
  }
});

test("BasicSection（可编辑）：可以删除开场问题；满 4 条后「添加」禁用并写明原因", () => {
  const form = fakeForm();
  form.draft.starters = ["1", "2", "3", "4"];
  const html = renderToStaticMarkup(h(BasicSection, { form, readOnly: false, data: {} as any, agentId: "agent_1" }));
  assert.match(html, /删除开场问题 1/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>.*?添加开场问题/);
  assert.match(html, /最多 4 条/);
});

test("SectionNav：分区页签单行、放不下时横向滚动（不折成两行）；行尾可放固定内容（窄屏的「调试」按钮）", async () => {
  const { SectionNav } = await import("../src/features/agents/editor/SectionNav.tsx");
  const items = [{ id: "basic", label: "Overview" }, { id: "prompt", label: "Instructions" }] as any;
  const html = renderToStaticMarkup(h(SectionNav, { items, active: "basic", onJump: () => {}, trailing: h("button", null, "调试") }));
  const nav = html.match(/<nav[^>]*>/)![0];
  assert.doesNotMatch(nav, /flex-wrap/);
  assert.match(nav, /overflow-x-auto/);
  assert.match(html, /<\/nav><div[^>]*><button>调试<\/button><\/div>/);
});

test("EditorHeader 窄屏：能编辑时「开始会话 / 历史版本 / 分享」只在 sm 以上显示在页头，窄屏收进 ⋯（设计走查 C-01：420px 宽时「发布」被挤出屏幕）", () => {
  const html = header({ status: "draft", onPublish() {}, onStart() {}, onShare() {} });
  for (const name of ["开始会话", "历史版本", "分享"]) assert.match(html, new RegExp(`<button[^>]*class="[^"]*hidden sm:inline-flex[^"]*"[^>]*aria-label="${name}"`), name);
  // 查看者没有 ⋯：这几个按钮照常显示
  const viewer = header({ canEdit: false, onStart() {}, onShare() {} });
  assert.doesNotMatch(viewer, /hidden sm:inline-flex/);
});
