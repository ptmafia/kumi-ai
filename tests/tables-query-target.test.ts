// 查询引擎参数化（计划 M1-5）：数据表经 tableTarget 的结果不变；同一套 where / sort / 游标 / 聚合能用在别的表上（本体对象的
// 范围、软删、系统字段映射、时间槽毫秒、左连的扩展列）。三库同一套断言。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { insertRow, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { QueryTarget } from "../server/engine/tables/query.ts";

let Q: typeof import("../server/engine/tables/query.ts");

before(async () => {
  await setupTestDb("tables-query-target");
  Q = await import("../server/engine/tables/query.ts");
});
after(teardownTestDb);

const SCHEMA = {
  columns: [
    { name: "name", title: "名字", type: "text" as const, slot: "t1" as const, index: true },
    { name: "note", title: "备注", type: "text" as const },
    { name: "amount", title: "金额", type: "currency" as const, slot: "n1" as const, index: true },
    { name: "met_on", title: "见面", type: "date" as const },
    { name: "tags", title: "标签", type: "multi_select" as const, options: [{ value: "vip" }, { value: "cn" }] },
    { name: "code", title: "编号", type: "text" as const },
  ],
  primaryKey: "code",
};

test("数据表：tableTarget 的 where / sort / 游标 / count / 聚合与原来一致", async () => {
  const rows = [
    { key: "A1", value: { code: "A1", name: "Alice", note: "x", amount: 30, met_on: "2026-10-01", tags: ["vip"] } },
    { key: "B2", value: { code: "B2", name: "bob", amount: 10, met_on: "2026-09-01", tags: ["cn"] } },
    { key: "C3", value: { code: "C3", name: "Carol", tags: [] } as Record<string, unknown> },
    { key: "D4", value: { code: "D4", name: "dave", amount: 20, met_on: "2026-10-01" } },
  ];
  let t = 1000;
  for (const r of rows)
    await insertRow("table_rows", { tableId: "tbl1", key: r.key, value: JSON.stringify(r.value), size: 10, createdAt: t, updatedAt: t++, createdBy: "u1", updatedBy: "u1", t1: r.value.name, n1: (r.value as any).amount ?? null });
  await insertRow("table_rows", { tableId: "tbl2", key: "Z", value: JSON.stringify({ code: "Z", name: "other" }), size: 1, createdAt: 1, updatedAt: 1, createdBy: "u", updatedBy: "u" });
  const target = Q.tableTarget("tbl1", SCHEMA as any);
  // 默认按创建时间
  assert.deepEqual((await Q.queryRaw(target, {})).rows.map((r) => r.key), ["A1", "B2", "C3", "D4"]);
  // 数值降序，空值最后；游标翻页
  const p1 = await Q.queryRaw(target, { sort: "-amount", limit: 2 });
  assert.deepEqual(p1.rows.map((r) => r.key), ["A1", "D4"]);
  const p2 = await Q.queryRaw(target, { sort: "-amount", limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.rows.map((r) => r.key), ["B2", "C3"]);
  assert.equal(p2.nextCursor, null);
  // 文本二进制排序（大写在前）
  assert.deepEqual((await Q.queryRaw(target, { sort: "name" })).rows.map((r) => r.key), ["A1", "C3", "B2", "D4"]);
  // 条件：contains 不分大小写、主键、多选、日期、空值
  assert.deepEqual((await Q.queryRaw(target, { where: { name: { contains: "A" } } })).rows.map((r) => r.key), ["A1", "C3", "D4"]);
  assert.deepEqual((await Q.queryRaw(target, { where: { code: "B2" } })).rows.map((r) => r.key), ["B2"]);
  assert.deepEqual((await Q.queryRaw(target, { where: { tags: { contains: "vip" } } })).rows.map((r) => r.key), ["A1"]);
  assert.deepEqual((await Q.queryRaw(target, { where: { met_on: { gte: "2026-10-01" } } })).rows.map((r) => r.key), ["A1", "D4"]);
  assert.deepEqual((await Q.queryRaw(target, { where: { amount: null } })).rows.map((r) => r.key), ["C3"]);
  assert.deepEqual((await Q.queryRaw(target, { where: { _id: { in: ["A1", "Z"] } } })).rows.map((r) => r.key), ["A1"]);
  // 返回的行形状
  const one = (await Q.queryRaw(target, { where: { code: "A1" } })).rows[0];
  assert.deepEqual({ ...one, value: JSON.parse(one.value) }, { key: "A1", value: rows[0].value, createdAt: 1000, updatedAt: 1000, createdBy: "u1", updatedBy: "u1" });
  assert.equal(await Q.countRaw(target, { amount: { gt: 15 } }), 2);
  const agg = await Q.aggregateRaw(target, { groupBy: { column: "met_on", bucket: "month" }, metrics: [{ op: "sum", column: "amount" }, { op: "count" }] });
  assert.deepEqual(agg.groups, [
    { group: "2026-09", sum_amount: 10, count: 1 },
    { group: "2026-10", sum_amount: 50, count: 2 },
    { group: null, sum_amount: null, count: 1 },
  ]);
  const all = [];
  for await (const r of Q.scanRaw(target, { sort: "code" })) all.push(r.key);
  assert.deepEqual(all, ["A1", "B2", "C3", "D4"]);
  await assert.rejects(Q.queryRaw(target, { where: { nope: 1 } }), (e: any) => e.code === "unknown_column");
});

type Row = { id: string; value: Record<string, unknown>; ext: Record<string, unknown> | null };

test("别的表：范围多列、软删、系统字段映射、时间槽毫秒比较与排序、左连扩展列", async () => {
  const objs = [
    { id: "o1", type: "promo", key: "k1", value: { title: "双11", start: "2026-11-01", budget: 100 }, d1: Date.UTC(2026, 10, 1), n1: 100 },
    { id: "o2", type: "promo", key: "k2", value: { title: "618", start: "2026-06-18", budget: 50 }, d1: Date.UTC(2026, 5, 18), n1: 50 },
    { id: "o3", type: "promo", key: "k3", value: { title: "已删", start: "2026-12-01" }, d1: Date.UTC(2026, 11, 1), deletedAt: 5 },
    { id: "o4", type: "other", key: "k4", value: { title: "别的类型", start: "2026-11-02" }, d1: Date.UTC(2026, 10, 2) },
    { id: "o5", type: "promo", key: "k5", value: { title: "无日期" } },
  ];
  for (const [i, o] of objs.entries())
    await insertRow("onto_objects", {
      id: o.id, workspaceId: "w1", ontologyId: "core", type: o.type, key: o.key, value: JSON.stringify(o.value), valueHash: "h", origin: "native", sources: "[]",
      version: 1, createdAt: 100 + i, updatedAt: 100 + i, createdBy: "u", updatedBy: "u", deletedAt: o.deletedAt ?? null, d1: o.d1 ?? null, n1: o.n1 ?? null, t1: String(o.value.title),
    });
  await insertRow("onto_extensions", { id: "e1", workspaceId: "w1", ontologyId: "scA", objectId: "o2", value: JSON.stringify({ tier: "gold" }), version: 1, updatedAt: 1, updatedBy: "u", t1: "gold" });
  await insertRow("onto_extensions", { id: "e2", workspaceId: "w1", ontologyId: "scB", objectId: "o1", value: JSON.stringify({ tier: "silver" }), version: 1, updatedAt: 1, updatedBy: "u", t1: "silver" });
  const target = (scenario: string): QueryTarget<Row> => ({
    table: "onto_objects",
    joins: (s) => `LEFT JOIN ${s.q("onto_extensions")} x ON x.${s.q("workspaceId")} = r.${s.q("workspaceId")} AND x.${s.q("objectId")} = r.${s.q("id")} AND x.${s.q("ontologyId")} = ${s.p(scenario)}`,
    scope: [{ column: "workspaceId", value: "w1" }, { column: "type", value: "promo" }],
    alive: "deletedAt",
    system: { _oid: { column: "id", type: "system_text" }, _createdAt: { column: "createdAt", type: "system_number" } },
    columns: [
      { name: "title", type: "text", slot: "t1" },
      { name: "start", type: "date", slot: "d1" },
      { name: "budget", type: "currency", slot: "n1" },
      { name: "tier", type: "text", alias: "x", slot: "t1" },
    ],
    valueColumn: "value",
    keyColumn: "id",
    select: [{ as: "id", column: "id" }, { as: "value", column: "value" }, { as: "ext", column: "value", alias: "x" }],
    rowOf: (x) => ({ id: String(x.id), value: JSON.parse(String(x.value)), ext: x.ext ? JSON.parse(String(x.ext)) : null }),
  });
  const t = target("scA");
  assert.deepEqual((await Q.queryRaw(t, {})).rows.map((r) => r.id), ["o1", "o2", "o5"]);
  // 时间槽：比较值换成毫秒；排序按毫秒，空值最后；游标跨页
  assert.deepEqual((await Q.queryRaw(t, { where: { start: { gte: "2026-07-01" } } })).rows.map((r) => r.id), ["o1"]);
  assert.deepEqual((await Q.queryRaw(t, { where: { start: "2026-06-18" } })).rows.map((r) => r.id), ["o2"]);
  const p1 = await Q.queryRaw(t, { sort: "-start", limit: 1 });
  assert.deepEqual(p1.rows.map((r) => r.id), ["o1"]);
  const p2 = await Q.queryRaw(t, { sort: "-start", limit: 5, cursor: p1.nextCursor });
  assert.deepEqual(p2.rows.map((r) => r.id), ["o2", "o5"]);
  // 系统字段映射到 id 列
  assert.deepEqual((await Q.queryRaw(t, { where: { _oid: "o2" } })).rows.map((r) => r.id), ["o2"]);
  // 左连扩展：只看当前场景的
  assert.deepEqual((await Q.queryRaw(t, { where: { tier: "gold" } })).rows.map((r) => [r.id, r.ext]), [["o2", { tier: "gold" }]]);
  assert.deepEqual((await Q.queryRaw(target("scB"), { where: { tier: "gold" } })).rows, []);
  assert.deepEqual((await Q.queryRaw(target("scB"), { where: { tier: { empty: false } } })).rows.map((r) => r.id), ["o1"]);
  assert.equal(await Q.countRaw(t, { budget: { gte: 50 } }), 2);
  // 聚合：日期取 ISO 文本分组 / 求 min
  const agg = await Q.aggregateRaw(t, { groupBy: { column: "start", bucket: "month" }, metrics: [{ op: "sum", column: "budget" }, { op: "min", column: "start" }] });
  assert.deepEqual(agg.groups, [
    { group: "2026-06", sum_budget: 50, min_start: "2026-06-18" },
    { group: "2026-11", sum_budget: 100, min_start: "2026-11-01" },
    { group: null, sum_budget: null, min_start: null },
  ]);
});
