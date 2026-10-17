// 输入框改版（docs/superpowers/specs/2026-10-08-composer-design.md §1、§2）：@ 与 / 共用一个选择列表组件、标签统一、
// 模板参数表单、教用法的提示语、底栏（+ / Agent / 推理深度 / 确认方式）、运行状态条。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer, approvalChoices } from "../src/features/conversation/Composer.tsx";
import { SlashPickerView, slashRows } from "../src/features/conversation/SlashPicker.tsx";
import { RunStatusBar, runStatusCounts } from "../src/features/conversation/RunStatus.tsx";
import type { SlashCommand } from "../src/features/conversation/slash.ts";

const noop = () => {};
const commands: SlashCommand[] = [
  { kind: "template", group: "template", name: "weekly", description: "周报", template: { name: "weekly", content: "写一份 $1 的周报", params: [{ name: "部门" }] } },
  { kind: "template", group: "template", name: "hello", description: "", template: { name: "hello", content: "打个招呼" } },
  { kind: "skill", group: "bound", name: "campaign-analysis", description: "分析营销活动" },
  { kind: "skill", group: "other", name: "ad-copy", description: "写广告文案" },
];
const render = (props: any) => renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "给 Agent 发消息，@ 引用资产，/ 使用技能或模板", onSend: noop, onSteer: noop, onStop: noop, mode: "idle", ...props }));

test("/ 选择：按 模板 → 技能 → 其他技能（本次临时使用）分组；搜索时平铺；没绑定的技能标「本次临时使用」", () => {
  const { items, groups } = slashRows(commands, "");
  assert.deepEqual(items.map((c) => c.name), ["weekly", "hello", "campaign-analysis", "ad-copy"]);
  assert.deepEqual(groups.map((g) => g.group), ["template", "bound", "other"]);
  const html = renderToStaticMarkup(h(SlashPickerView, { inline: true, query: "", items, groups, activeIndex: 3, none: false, title: "使用技能或模板", onPick: noop, onHover: noop }));
  assert.match(html, /data-slash-picker/);
  assert.match(html, />技能</);
  assert.match(html, /其他技能 · 本次临时使用/);
  assert.match(html, /role="option"[^>]*aria-selected="true"[^>]*>[\s\S]*?\/ad-copy[\s\S]*?本次临时使用/);
  assert.match(html, /↑↓ 选择 · Enter 使用 · Esc 关闭/);
  assert.doesNotMatch(html, /placeholder="搜索技能或模板"/, "在输入框里打 / 唤起时不显示搜索框");
  const search = slashRows(commands, "文案");
  assert.deepEqual(search.items.map((c) => c.name), ["ad-copy"]);
  assert.equal(search.groups.length, 0);
});

test("/ 选择与 @ 选择是同一个列表组件：同样的外框、搜索提示与键盘说明位置", async () => {
  const { ReferencePickerView } = await import("../src/features/conversation/ReferencePicker.tsx");
  const ref = renderToStaticMarkup(h(ReferencePickerView, { inline: true, query: "复盘", filter: "all", trail: [], recent: [], items: [], status: "ready", hasMore: false, activeIndex: 0, selectedIds: new Set<string>(), onQuery: noop, onFilter: noop, onPick: noop, onEnter: noop, onBack: noop, onMore: noop, onHover: noop }));
  const slash = renderToStaticMarkup(h(SlashPickerView, { inline: true, query: "复盘", items: [], groups: [], activeIndex: 0, none: false, title: "使用技能或模板", onPick: noop, onHover: noop }));
  const frame = (s: string) => s.match(/^<div class="([^"]+)"/)![1];
  assert.equal(frame(ref), frame(slash));
  for (const html of [ref, slash]) assert.match(html, /搜索「复盘」/);
  assert.match(slash, /没有匹配「复盘」的技能或模板/);
});

test("提示语教用法；底栏「+」菜单、深度思考、确认方式依次排列，发送在最右（底栏不放 Agent：会话的在页头，首页的在输入框上方）", () => {
  const html = render({
    commands,
    onAddReference: noop,
    onAttach: noop,
    reasoning: { value: null, agentLevel: "medium", onChange: noop },
    approval: { value: "sandbox", canChange: true, onChange: noop, sandbox: true },
  });
  assert.match(html, /placeholder="给 Agent 发消息，@ 引用资产，\/ 使用技能或模板"/);
  const order = ["aria-label=\"添加附件、引用资产、使用技能或模板\"", "data-reasoning", "data-approval-mode", "aria-label=\"发送\""].map((s) => html.indexOf(s));
  assert.ok(order.every((x) => x > 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /思考：中/);
  assert.match(html, /重要操作时询问/);
  assert.doesNotMatch(html, /沙箱|Solo/, "按结果命名，不露沙箱 / Solo");
});

test("深度思考只在传了 reasoning 时显示（模型支持时由调用方传）；改过的高亮并说明只对这一条生效", () => {
  assert.doesNotMatch(render({}), /data-reasoning/);
  const html = render({ reasoning: { value: "high", agentLevel: "off", onChange: noop } });
  assert.match(html, /思考：高/);
  assert.match(html, /data-reasoning="override"/);
  assert.match(html, /只对这一条消息生效/);
});

test("确认方式：没有编辑 Agent 权限时只读显示，并说明谁能改", () => {
  const html = render({ approval: { value: "solo", canChange: false } });
  assert.match(html, /data-approval-mode="solo"/);
  assert.match(html, /自动运行/);
  assert.match(html, /只有能编辑这个 Agent 的人能改/);
});

test("确认方式是自动运行（多半是 Agent 的默认）：底栏按钮用警示色，旁边一句「写操作不会先问你」并作为按钮的说明；其他档位没有（r7 走查）", () => {
  const solo = render({ approval: { value: "solo", canChange: true, onChange: noop } });
  const button = solo.match(/<button[^>]*data-approval-mode="solo"[^>]*>/)?.[0] ?? "";
  assert.match(button, /bg-warn-bg/);
  assert.match(button, /text-warn-fg/);
  const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, "按钮用 aria-describedby 指向那句说明");
  const note = solo.match(/<span id="([^"]+)" data-approval-note[^>]*>([^<]*)<\/span>/);
  assert.equal(note?.[1], id);
  assert.equal(note?.[2], "写操作不会先问你");
  const ask = render({ approval: { value: "ask", canChange: true, onChange: noop } });
  assert.doesNotMatch(ask, /写操作不会先问你|data-approval-note|bg-warn-bg/);
});

test("标签统一：/ 技能、@ 资产、附件都在输入框上方，样式一致、可移除；临时使用的技能标出来", () => {
  const html = render({
    value: "/ad-copy 写三条",
    commands,
    onAddReference: noop,
    onRemoveReference: noop,
    references: [{ id: "artifact_p", kind: "page", name: "Q3 投放复盘" }],
    attachments: [{ id: "l1", name: "brief.pdf", mimeType: "application/pdf", size: 1024, status: "done", uploadId: "up_1" }],
    onRemoveAttachment: noop,
  });
  const textarea = html.indexOf("<textarea");
  for (const s of ['data-composer-chip="command"', 'data-composer-chip="reference"', 'data-composer-chip="attachment"']) {
    assert.ok(html.indexOf(s) > 0 && html.indexOf(s) < textarea, s);
  }
  const cls = (kind: string) => html.match(new RegExp(`data-composer-chip="${kind}"[^>]*class="([^"]+)"|class="([^"]+)"[^>]*data-composer-chip="${kind}"`))!.slice(1).find(Boolean)!.split(" ").filter((c) => /^(h-|rounded|border$|text-caption)/.test(c)).sort().join(" ");
  assert.equal(cls("command"), cls("reference"));
  assert.equal(cls("reference"), cls("attachment"));
  assert.match(html, /本次临时使用/);
  assert.match(html, /aria-label="移除技能 ad-copy"/);
  assert.match(html, /aria-label="移除引用 Q3 投放复盘"/);
  assert.match(html, /aria-label="移除附件 brief.pdf"/);
  assert.match(html, /写三条/);
});

test("带参数的模板：标签上有「填写参数」；没有参数的模板没有", () => {
  assert.match(render({ value: "/weekly 销售部", commands }), /aria-label="填写参数"/);
  assert.doesNotMatch(render({ value: "/hello ", commands }), /aria-label="填写参数"/);
});

test("输入框底栏的运行状态：等你处理、总时长（不写失败数：运行没结束时的失败都是中途的）；没有运行时不显示；静态（不转圈），不是 live region", () => {
  const steps = [
    { id: "s1", status: "running", children: [] },
    { id: "s2", status: "error", children: [{ id: "s3", status: "running", children: [] }] },
    { id: "s4", status: "done", children: [] },
  ] as any;
  assert.deepEqual(runStatusCounts(steps, 2), { running: 2, failed: 1, recovered: 0, awaiting: 2, questions: 0 });
  assert.equal(renderToStaticMarkup(h(RunStatusBar, { running: false, counts: { running: 0, failed: 0, awaiting: 0 }, startedAt: null, scrollRoot: null })), "");
  const html = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 2, failed: 1, awaiting: 1 }, startedAt: Date.now() - 63_000, scrollRoot: null }));
  assert.match(html, /运行中 · 1 分 0[34] 秒/);
  assert.doesNotMatch(html, /个失败/);
  assert.match(html, /1 项等你处理/, "确认与提问一起算（交互卡片 §15）");
  assert.equal((html.match(/<button/g) ?? []).length, 2);
  assert.doesNotMatch(html, /animate-spin|role="status"|aria-live/);
  const idle = renderToStaticMarkup(h(RunStatusBar, { running: true, counts: { running: 0, failed: 0, awaiting: 0 }, startedAt: null, scrollRoot: null }));
  assert.match(idle, /运行中/);
  assert.doesNotMatch(idle, /<button/);
});

test("确认方式：Agent 没有执行环境工具时只列「始终询问 / 自动运行」，「重要操作时询问」显示成「始终询问」（两者此时完全一样）", () => {
  assert.deepEqual(approvalChoices("sandbox", false).options.map((o) => o.value), ["ask", "solo"]);
  assert.equal(approvalChoices("sandbox", false).shown, "ask");
  assert.equal(approvalChoices("solo", false).shown, "solo");
  assert.deepEqual(approvalChoices("sandbox", true).options.map((o) => o.value), ["ask", "sandbox", "solo"]);
  const html = render({ approval: { value: "sandbox", canChange: true, onChange: noop, sandbox: false } });
  assert.match(html, /data-approval-mode="ask"/);
  assert.match(html, /始终询问/);
});
