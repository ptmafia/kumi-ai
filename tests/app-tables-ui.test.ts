/** 资产库数据表视图的纯函数（src/features/assets/tableModel.ts）：筛选条件 → where、排序切换、表单值 ↔ 行、导出地址。 */
import test from "node:test";
import assert from "node:assert/strict";
import { exportPath, formSchemaOf, formValuesOf, nextSort, rowFromForm, whereOf, filterOpsOf, uniqueSummary } from "../src/features/assets/tableModel.ts";
import type { TableColumn } from "../shared/tables.ts";

const cols: TableColumn[] = [
  { name: "name", title: "姓名", type: "text", required: true },
  { name: "rate", title: "转化率", type: "percentage" },
  { name: "amount", title: "金额", type: "currency", currency: "JPY" },
  { name: "at", title: "时间", type: "datetime" },
  { name: "tags", title: "标签", type: "multi_select", options: [{ value: "a" }, { value: "b" }] },
  { name: "meta", title: "附加", type: "json" },
  { name: "ok", title: "完成", type: "boolean" },
];

test("筛选条件 → where：同列合并、百分比按 % 输入、空值条件、没填值的跳过", () => {
  assert.deepEqual(
    whereOf(
      [
        { column: "amount", op: "gt", value: "1,000" },
        { column: "amount", op: "lte", value: "5000" },
        { column: "rate", op: "gte", value: "12" },
        { column: "name", op: "empty", value: "false" },
        { column: "ok", op: "eq", value: "true" },
        { column: "name", op: "contains", value: "  " },
      ],
      cols,
    ),
    { amount: { gt: 1000, lte: 5000 }, rate: { gte: 0.12 }, name: { empty: false }, ok: { eq: true } },
  );
  assert.ok(!filterOpsOf("multi_select").includes("in"), "界面上不给 in");
});

test("点列头：升序 → 降序 → 不排序", () => {
  let s = nextSort(null, "amount");
  assert.deepEqual(s, { column: "amount", direction: "asc" });
  s = nextSort(s, "amount");
  assert.deepEqual(s, { column: "amount", direction: "desc" });
  assert.equal(nextSort(s, "amount"), null);
  assert.deepEqual(nextSort(s, "name"), { column: "name", direction: "asc" });
});

test("表单：百分比按 %、JSON 写成文字、多选是数组；编辑时只提交改了的列，清空写 null；JSON 不合法给错误", () => {
  const row = { _id: "r1", _createdAt: 1, _updatedAt: 1, _createdBy: "u", _updatedBy: "u", name: "A", rate: 0.125, amount: 100, at: null, tags: ["a"], meta: { k: 1 }, ok: true };
  const v = formValuesOf(cols, row);
  assert.equal(v.rate, 12.5);
  assert.equal(v.meta, JSON.stringify({ k: 1 }, null, 2));
  assert.deepEqual(v.tags, ["a"]);
  assert.deepEqual(rowFromForm(cols, { ...v, rate: 20, tags: [], name: "A" }, row), { row: { rate: 0.2, tags: null }, errors: {} });
  assert.deepEqual(rowFromForm(cols, { ...v, meta: "{bad" }, row).errors, { meta: "不是合法的 JSON" });
  const insert = rowFromForm(cols, { name: "B", amount: "2,500", at: "2026-10-09T09:30" }, null);
  assert.equal(insert.row.amount, 2500);
  assert.equal(insert.row.at, new Date("2026-10-09T09:30").toISOString());
  assert.equal("rate" in insert.row, false, "新增时空的列不提交");
  const schema = formSchemaOf(cols, [{ id: "u1", name: "甲", email: "a@x" }], null, "insert");
  assert.deepEqual(schema.required, ["name"]);
  assert.equal((schema.properties.amount as any)["x-kumi-unit"], "currency:JPY");
  assert.equal((schema.properties.rate as any)["x-kumi-unit"], "percent");
});

test("导出地址带当前筛选与排序", () => {
  const p = exportPath("table_1", { amount: { gt: 1 } }, { column: "amount", direction: "desc" });
  assert.equal(decodeURIComponent(p.split("?q=")[1]), JSON.stringify({ where: { amount: { gt: 1 } }, sort: "-amount" }));
  assert.equal(decodeURIComponent(exportPath("t", {}, null).split("?q=")[1]), "{}");
});

test("表头说明哪些值不能重复：主键、列上的 unique、组合唯一（第六轮走查）", () => {
  const columns: TableColumn[] = [
    { name: "email", title: "邮箱", type: "email" },
    { name: "session", title: "场次", type: "single_select", options: [{ value: "上午" }] },
    { name: "code", title: "编号", type: "text", unique: true },
  ];
  assert.equal(uniqueSummary({ columns, primaryKey: null, unique: [["email", "session"]] }), "不能重复：「编号」、「邮箱」 + 「场次」");
  assert.equal(uniqueSummary({ columns: columns.slice(0, 2), primaryKey: "email" }), "不能重复：「邮箱」");
  assert.equal(uniqueSummary({ columns: columns.slice(0, 2), primaryKey: null, unique: [] }), null);
});
