// 共用的单选搜索下拉（src/components/Combobox.tsx）：分组、搜索（拼音、假名）、键盘移动、无结果说明、第二行描述。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { ComboboxPanel, comboRows, moveActive, Combobox } = await import("../src/components/Combobox.tsx");
const { loadPinyin } = await import("../shared/match.ts");

const opt = (i: number, extra: any = {}) => ({ value: "v" + i, label: "选项 " + i, ...extra });
const many = (n: number, extra: (i: number) => any = () => ({})) => Array.from({ length: n }, (_, i) => opt(i, extra(i)));
const panel = (props: any) => renderToStaticMarkup(h(ComboboxPanel, { label: "Agent", onSelect: () => {}, query: "", onQuery: () => {}, ...props }));

test("comboRows：不搜索时按分组（没分组的在最前、没有标题）；搜索时取消分组、按得分平铺", () => {
  const options = [opt(1, { group: "all", label: "销售周报" }), opt(2, { group: "recent", label: "周报" }), opt(3, { label: "置顶" }), opt(4, { group: "all", label: "客服", description: "回答周报问题" })];
  const groups = [{ key: "recent", title: "最近用过" }, { key: "all", title: "全部" }];
  const { rows } = comboRows(options, "", groups);
  assert.deepEqual(rows.map((r) => (r.kind === "group" ? "#" + r.title : r.option.value)), ["v3", "#最近用过", "v2", "#全部", "v1", "v4"]);
  const s = comboRows(options, "周报", groups);
  assert.ok(s.rows.every((r) => r.kind === "option"));
  assert.deepEqual(s.items.map((o) => o.value), ["v2", "v1", "v4"]);
});

test("comboRows：拼音（加载后）、平假名找片假名、关键词（邮箱）", async () => {
  await loadPinyin();
  const options = [opt(1, { label: "客服助手" }), opt(2, { label: "営業アシスタント" }), opt(3, { label: "王五", keywords: ["m07@example.com"] })];
  assert.deepEqual(comboRows(options, "kfzs").items.map((o) => o.value), ["v1"]);
  assert.deepEqual(comboRows(options, "あしすたんと").items.map((o) => o.value), ["v2"]);
  assert.deepEqual(comboRows(options, "m07").items.map((o) => o.value), ["v3"]);
  assert.deepEqual(comboRows(options, "wangwu").items.map((o) => o.value), ["v3"]);
});

test("moveActive：上下、Home / End、PageUp / PageDown 一次 10 项，到头停住，跳过不可选的", () => {
  const items = many(25).map((o, i) => ({ ...o, disabled: i === 1 }));
  assert.equal(moveActive(0, "ArrowDown", items), 2);
  assert.equal(moveActive(2, "ArrowUp", items), 0);
  assert.equal(moveActive(0, "ArrowUp", items), 0);
  assert.equal(moveActive(24, "ArrowDown", items), 24);
  assert.equal(moveActive(-1, "ArrowDown", items), 0);
  assert.equal(moveActive(5, "Home", items), 0);
  assert.equal(moveActive(5, "End", items), 24);
  assert.equal(moveActive(5, "PageDown", items), 15);
  assert.equal(moveActive(20, "PageDown", items), 24);
  assert.equal(moveActive(15, "PageUp", items), 5);
  assert.equal(moveActive(3, "PageUp", items), 0);
  assert.equal(moveActive(3, "a", items), null);
  assert.equal(moveActive(0, "ArrowDown", []), null);
});

test("ComboboxPanel：超过 8 项出现搜索框（role=combobox，指向 listbox）；8 项以内没有；分组标题与第二行描述", () => {
  assert.doesNotMatch(panel({ options: many(8) }), /role="combobox"/);
  const html = panel({ options: many(9, (i) => ({ group: i < 2 ? "recent" : "all", description: "说明 " + i })), groups: [{ key: "recent", title: "最近用过" }, { key: "all", title: "全部" }], value: "v3" });
  assert.match(html, /role="combobox"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /aria-controls="[^"]+-list"/);
  assert.ok(html.indexOf("最近用过") < html.indexOf("选项 0") && html.indexOf("全部") < html.indexOf("选项 2"));
  assert.match(html, /说明 4/);
  assert.match(html, /aria-selected="true"[^>]*>(?:(?!role="option").)*选项 3/);
  assert.match(html, /overflow-y-auto/);
});

test("ComboboxPanel：搜索没有结果时写清楚、给「清空搜索」和额外出路；底部栏", () => {
  const html = panel({ options: many(12), query: "不存在", emptyAction: h("a", { href: "#/agents" }, "去 Agent 页新建"), footer: "共 12 个" });
  assert.match(html, /没有匹配「不存在」的项/);
  assert.match(html, /清空搜索/);
  assert.match(html, /去 Agent 页新建/);
  assert.match(html, /共 12 个/);
});

test("Combobox：默认触发器是 role=combobox 的按钮，显示当前选中的名称；没选时显示占位；额外属性落在触发器上", () => {
  const html = renderToStaticMarkup(h(Combobox, { label: "选择 Agent", options: many(20), value: "v5", onChange: () => {}, id: "x1", "aria-describedby": "d" } as any));
  assert.match(html, /role="combobox"/);
  assert.match(html, /选项 5/);
  assert.match(html, /id="x1"/);
  assert.match(html, /aria-describedby="d"/);
  const empty = renderToStaticMarkup(h(Combobox, { label: "选择 Agent", placeholder: "请选择", options: many(20), value: "", onChange: () => {} } as any));
  assert.match(empty, /请选择/);
});

test("Pick：超过 8 个选项自动换成可搜索的 Combobox（触发器仍是 role=combobox、带 id 与只读守卫）；8 个以内仍是 Select", async () => {
  const { Pick } = await import("../src/components/Field.tsx");
  const options = many(9).map((o) => ({ value: o.value, label: o.label, description: "描述" }));
  const big = renderToStaticMarkup(h(Pick, { label: "选择 Agent", value: "v2", onChange: () => {}, options, id: "p1", "aria-disabled": true } as any));
  assert.match(big, /data-combobox="search"/);
  assert.match(big, /id="p1"/);
  assert.match(big, /aria-disabled="true"/);
  assert.match(big, /选项 2/);
  const small = renderToStaticMarkup(h(Pick, { label: "选择", value: "v2", onChange: () => {}, options: options.slice(0, 8) } as any));
  assert.doesNotMatch(small, /data-combobox="search"/);
  assert.match(small, /role="combobox"/);
});
