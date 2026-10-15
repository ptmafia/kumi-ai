import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FIELD_PLACE, fieldBaseKey, fieldDomId, placeOf, tabLabel } from "../src/features/agents/sections.ts";
import { DRAFT_KEYS } from "../src/features/agents/model.ts";
import { readOnlyGuard } from "../src/components/readOnly.ts";
import { FormField } from "../src/features/agents/editor/FormField.tsx";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";
import { BasicTab } from "../src/features/agents/editor/BasicSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

test("页签：4 个页签的名字；每个表单字段都登记了所在的页签（一项不少），高级里的再分组；子字段按父字段定位", () => {
  assert.deepEqual(["basic", "capabilities", "advanced", "quality"].map((x) => tabLabel(x as any)), ["基本", "能力", "高级", "质量"]);
  for (const k of DRAFT_KEYS) assert.ok(FIELD_PLACE[k], k);
  assert.deepEqual(placeOf("providerId"), { tab: "basic" });
  assert.deepEqual(placeOf("subAgentIds"), { tab: "capabilities" });
  assert.deepEqual(placeOf("autoApprove"), { tab: "advanced", group: "permissions" });
  assert.deepEqual(placeOf("maxTurns"), { tab: "advanced", group: "limits" });
  assert.deepEqual(placeOf("promptTemplates.0.name"), { tab: "advanced", group: "templates" });
  assert.equal(fieldDomId("starters.2"), "agent-field-starters-2");
  // 「高级」里的才有分组，其余页签没有
  for (const k of DRAFT_KEYS) assert.equal(!!FIELD_PLACE[k].group, FIELD_PLACE[k].tab === "advanced", k);
});

test("fieldBaseKey：修复 F4——出错字段没有对应 DOM 元素时，用它取字段名去拼提示；子字段取父字段", () => {
  assert.equal(fieldBaseKey("starters.2"), "starters");
  assert.equal(fieldBaseKey("name"), "name");
  assert.equal(fieldBaseKey("providerId"), "providerId");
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
  // 能保存时外层 span 的悬停提示只写「上次保存」（中、窄两档页头不显示这行小字，界面扫描 I2），不写禁用原因
  assert.match(enabled, /<span title="上次保存 [^"]*" class="inline-flex"><button[^>]*>保存/);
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

test("BasicTab（查看者）：头像不是按钮、输入框只读而不是禁用；开场问题是只读的芯片，没有增删改的入口", () => {
  const html = renderToStaticMarkup(h(BasicTab, { form: fakeForm(), readOnly: true, data: { resources: [], settings: {} } as any, agentId: "agent_1" }));
  // React 19 的 renderToStaticMarkup 输出的是驼峰的 readOnly=""，并把 value 放在最后（实测）
  assert.match(html, /<input[^>]*readOnly=""[^>]*value="落地页诊断助手"/);
  assert.doesNotMatch(html, /更换头像/);
  assert.match(html, /data-starter-chips[\s\S]*诊断本周落地页的转化漏斗/);
  assert.doesNotMatch(html, /删除开场问题|点一下修改|>添加</);
});

test("BasicTab（可编辑）：头像按钮在名称左边；它负责做什么、一句话介绍、开场问题（芯片，与新建页摘要卡同一个组件）、模型；满 4 条后没有「添加」，写明上限", () => {
  const form = fakeForm();
  const one = renderToStaticMarkup(h(BasicTab, { form, readOnly: false, data: { resources: [], settings: {} } as any, agentId: "agent_1" }));
  assert.match(one, /aria-label="更换头像".*id="agent-field-name"/s);
  for (const label of ["它负责做什么", "一句话介绍", "开场问题", "模型"]) assert.match(one, new RegExp(label));
  assert.match(one, /id="agent-field-starters"[\s\S]*data-starter-chips/);
  assert.match(one, /title="点一下修改"[^>]*><span class="min-w-0 truncate">诊断本周落地页的转化漏斗/);
  assert.match(one, /删除开场问题 1/);
  assert.match(one, />添加</);
  form.draft.starters = ["1", "2", "3", "4"];
  const full = renderToStaticMarkup(h(BasicTab, { form, readOnly: false, data: { resources: [], settings: {} } as any, agentId: "agent_1" }));
  assert.match(full, /删除开场问题 4/);
  assert.doesNotMatch(full, />添加</);
  assert.match(full, /最多 4 条/);
});

test("EditorTabs：页签单行、放不下时横向滚动（不折成两行）；role=tab、当前页签 aria-selected；能力页签带数量；行尾可放固定内容（窄屏的「试用」按钮）", async () => {
  const { EditorTabs } = await import("../src/features/agents/editor/EditorTabs.tsx");
  const html = renderToStaticMarkup(h(EditorTabs, { active: "basic", counts: { capabilities: 3 }, onChange: () => {}, trailing: h("button", null, "试用") }));
  const list = html.match(/<div role="tablist"[^>]*>/)![0];
  assert.doesNotMatch(list, /flex-wrap/);
  assert.match(list, /overflow-x-auto/);
  assert.equal(html.match(/role="tab"/g)?.length, 4);
  assert.match(html, /aria-selected="true"[^>]*>基本/);
  assert.match(html, /能力<span[^>]*>3<\/span>/);
  assert.match(html, /<div[^>]*><button>试用<\/button><\/div>/);
});

test("EditorHeader 窄屏：能编辑时「开始会话 / 历史版本 / 分享」只在页头宽 ≥ 40rem 时显示在页头，更窄收进 ⋯（设计走查 C-01：420px 宽时「发布」被挤出屏幕）", () => {
  const html = header({ status: "draft", onPublish() {}, onStart() {}, onShare() {} });
  for (const name of ["开始会话", "历史版本", "分享"]) assert.match(html, new RegExp(`<button[^>]*class="[^"]*hidden @min-\\[40rem\\]:inline-flex[^"]*"[^>]*aria-label="${name}"`), name);
  // 查看者没有 ⋯：这几个按钮照常显示
  const viewer = header({ canEdit: false, onStart() {}, onShare() {} });
  assert.doesNotMatch(viewer, /hidden @min-\[40rem\]:inline-flex/);
});

test("EditorHeader 中等宽度（界面扫描 I2：768 宽页头溢出、操作被挤出视口）：按页头自己的宽度分档——页头是容器；40–64rem 只留图标（有名字与悬停提示），「上次保存」收进保存按钮的悬停提示", async () => {
  const { headerTier, HEADER_TIERS } = await import("../src/features/agents/editor/EditorHeader.tsx");
  assert.equal(headerTier(380), "narrow");
  assert.equal(headerTier(HEADER_TIERS.menu), "medium");
  assert.equal(headerTier(720), "medium");
  assert.equal(headerTier(HEADER_TIERS.labels), "wide");
  const html = header({ status: "draft", onPublish() {}, onStart() {}, onShare() {}, savedAt: Date.now() });
  assert.match(html, /<div class="@container shrink-0"><header[^>]*class="flex h-14 items-center gap-1\.5 border-b border-divider px-3 @min-\[40rem\]:gap-2\.5 @min-\[40rem\]:px-5"/, "容器在页头外面一层：页头的内边距也按档位变");
  for (const name of ["开始会话", "历史版本", "分享"]) {
    assert.match(html, new RegExp(`aria-label="${name}" title="${name}"`), `${name}：只剩图标时悬停看得到名字`);
    assert.match(html, new RegExp(`<span class="hidden @min-\\[64rem\\]:inline">${name}</span>`), `${name}：文字只在宽档显示`);
  }
  assert.match(html, /<span class="hidden min-w-0 shrink-2 truncate whitespace-nowrap text-caption text-ink-3 @min-\[64rem\]:inline" title="上次保存 [^"]+">上次保存 /);
  assert.match(html, /<span title="上次保存 [^"]+" class="inline-flex"><button/, "没量到宽度之前（窄档）保存按钮的悬停提示里有「上次保存」");
  assert.doesNotMatch(html, /\bsm:(inline|contents|hidden|gap|px)/, "不再按窗口宽度（sm:）分档");
});
