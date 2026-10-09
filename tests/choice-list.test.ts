// 共用的多选列表（ChoiceList）：绑定到 Agent、让 Agent 用它、Agent 编辑页的能力 / 子 Agent 勾选共用；
// 内置构建助手不进「绑定到 Agent」和子 Agent，「让 Agent 用它」里单独分组放最后。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { ChoiceList, visibleChoices, moveFocusIndex } = await import("../src/components/ChoiceList.tsx");

const item = (i: number, extra: any = {}) => ({ id: "i" + i, label: "选项 " + i, checked: false, ...extra });
const list = (n: number, extra: (i: number) => any = () => ({})) => Array.from({ length: n }, (_, i) => item(i, extra(i)));
const render = (props: any) => renderToStaticMarkup(h(ChoiceList, { label: "Agent", onToggle: () => {}, ...props }));

test("ChoiceList：8 个以内不显示搜索框，超过 8 个显示；标题旁写「已选 n / 共 m」", () => {
  assert.doesNotMatch(render({ items: list(8) }), /type="search"/);
  const html = render({ items: list(9, (i) => ({ checked: i < 2 })) });
  assert.match(html, /type="search"/);
  assert.match(html, /已选 2 \/ 共 9/);
  assert.match(html, /max-h-/);
  assert.match(html, /overflow-y-auto/);
});

test("visibleChoices：已选的排最前（其余保持原顺序）；按名称与描述搜索，不区分大小写与全角半角", () => {
  const items = [item(1, { label: "Writer" }), item(2, { label: "周报", searchText: "每周 Report" }), item(3, { label: "ｓｅｏ助手", checked: true })];
  assert.deepEqual(visibleChoices(items, "", new Set(["i3"])).map((x) => x.id), ["i3", "i1", "i2"]);
  assert.deepEqual(visibleChoices(items, "report", new Set()).map((x) => x.id), ["i2"]);
  assert.deepEqual(visibleChoices(items, "WRI", new Set()).map((x) => x.id), ["i1"]);
  assert.deepEqual(visibleChoices(items, "SEO", new Set()).map((x) => x.id), ["i3"]);
});

test("visibleChoices：用共用匹配函数——拼音（名称的全拼与首字母）、平假名找片假名、名称命中排在描述命中之前", async () => {
  const { loadPinyin } = await import("../shared/match.ts");
  await loadPinyin();
  const items = [item(1, { label: "写手", searchText: "客服话术" }), item(2, { label: "客服助手" }), item(3, { label: "営業アシスタント" })];
  assert.deepEqual(visibleChoices(items, "kfzs", new Set()).map((x) => x.id), ["i2"]);
  assert.deepEqual(visibleChoices(items, "kefu", new Set()).map((x) => x.id), ["i2"]);
  assert.deepEqual(visibleChoices(items, "あしすたんと", new Set()).map((x) => x.id), ["i3"]);
  assert.deepEqual(visibleChoices(items, "客服", new Set()).map((x) => x.id), ["i2", "i1"]);
});

test("ChoiceList：搜索没有结果时给说明；不可选的保留原因", () => {
  const html = render({ items: list(9, (i) => (i === 0 ? { disabled: true, reason: "已绑定", checked: true } : {})), defaultQuery: "不存在" });
  assert.match(html, /没有匹配「不存在」的项/);
  assert.match(html, /换个关键词，或者清空搜索查看全部。/);
  const all = render({ items: list(3, (i) => (i === 0 ? { disabled: true, reason: "已绑定", checked: true } : {})) });
  assert.match(all, /已绑定/);
  assert.match(all, /disabled=""/);
});

test("ChoiceList：分组按给定顺序，分组标题在组前（「内置助手」放最后）", () => {
  const html = render({ items: [item(1, { group: "builtin", label: "应用构建助手" }), item(2, { label: "写手" })], groups: [{ key: "builtin", title: "内置助手" }] });
  assert.ok(html.indexOf("写手") < html.indexOf("内置助手") && html.indexOf("内置助手") < html.indexOf("应用构建助手"));
});

test("moveFocusIndex：上下键在勾选框之间移动，到头停住", () => {
  assert.equal(moveFocusIndex(0, "ArrowDown", 3), 1);
  assert.equal(moveFocusIndex(2, "ArrowDown", 3), 2);
  assert.equal(moveFocusIndex(0, "ArrowUp", 3), 0);
  assert.equal(moveFocusIndex(-1, "ArrowDown", 3), 0);
  assert.equal(moveFocusIndex(1, "Home", 3), 0);
  assert.equal(moveFocusIndex(1, "End", 3), 2);
  assert.equal(moveFocusIndex(1, "a", 3), null);
});

test("Agent 编辑页「添加能力」对话框：30 个技能时有搜索框和「已选 n / 共 m」", async () => {
  const { CapabilityChoices } = await import("../src/features/agents/editor/CapabilitySections.tsx");
  const { draftFromConfig } = await import("../src/features/agents/model.ts");
  const skills = Array.from({ length: 30 }, (_, i) => ({ id: "skill_" + i, kind: "skill", name: "skill-" + i, data: { version: "1.0", description: "说明 " + i, files: [] } }));
  const data = { resources: skills, settings: {}, sessions: [], runs: [] } as any;
  const form = { draft: draftFromConfig("A", { prompt: "p", skillIds: ["skill_29"] }), shown: {}, set() {}, touch() {} } as any;
  const html = renderToStaticMarkup(h(CapabilityChoices, { form, readOnly: false, data, agentId: "a" }));
  assert.match(html, /type="search"/);
  assert.match(html, /已选 1 \/ 共 30/);
  assert.ok(html.indexOf("skill-29") < html.indexOf("skill-0"), "已选的排在最前");
});
