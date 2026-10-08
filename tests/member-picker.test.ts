// 选成员（分享、转交、移除成员时转交）：按名字与邮箱（含拼音）搜，按名字排序，显示头像、邮箱与角色。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { memberOptions, MemberPicker } = await import("../src/components/MemberPicker.tsx");
const { comboRows } = await import("../src/components/Combobox.tsx");
const { loadPinyin } = await import("../shared/match.ts");

const people = [
  { id: "u3", name: "周 敏", email: "m03@example.com", role: "viewer" },
  { id: "u1", name: "Alice", email: "alice@example.com", role: "editor" },
  { id: "u2", name: "安 然", email: "m02@example.com", role: "member" },
  { id: "u4", name: "佐藤 花子", email: "sato@example.com", role: "owner" },
];

test("memberOptions：按名字排序；第二行是邮箱；行尾是角色；邮箱与拼音都能搜到", async () => {
  await loadPinyin();
  const opts = memberOptions(people);
  assert.deepEqual(opts.map((o) => o.label), ["安 然", "周 敏", "佐藤 花子", "Alice"], "中文界面按拼音序，拉丁字母排在后面");
  assert.equal(opts[3].description, "alice@example.com");
  assert.match(renderToStaticMarkup(h("span", null, opts[3].aside)), /编辑者/);
  assert.match(renderToStaticMarkup(h("span", null, opts[2].leading)), /佐/);
  assert.deepEqual(comboRows(opts, "m03").items.map((o) => o.value), ["u3"]);
  assert.deepEqual(comboRows(opts, "zhoumin").items.map((o) => o.value), ["u3"]);
  assert.deepEqual(comboRows(opts, "ALICE@").items.map((o) => o.value), ["u1"]);
});

test("MemberPicker：触发器显示占位或选中的人；超过 8 人时是可搜索的组合框", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ id: "m" + i, name: "成员 " + i, email: `m${i}@example.com`, role: "member" }));
  const html = renderToStaticMarkup(h(MemberPicker, { people: many, value: "", onChange: () => {}, label: "添加成员", placeholder: "添加成员…" }));
  assert.match(html, /data-combobox="search"/);
  assert.match(html, /添加成员…/);
  const chosen = renderToStaticMarkup(h(MemberPicker, { people: many, value: "m7", onChange: () => {}, label: "新所有者" }));
  assert.match(chosen, /成员 7/);
});
