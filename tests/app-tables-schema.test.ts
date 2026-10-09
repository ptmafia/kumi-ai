/** 数据表的结构（docs/superpowers/specs/2026-10-09-app-tables-design.md §2、§5）：manifest 校验、值的规范化、变更计划。纯函数，不碰数据库。 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseManifest } from "../server/engine/apps/manifest";
import { buildRow, convertValue, initialSchema, keyFromId, normalizeValue, planSchema, slotValues, transformRow } from "../server/engine/tables/schema";
import type { TableSpec } from "../shared/tables";

const base = { manifestVersion: 2, name: "t" };
const table = (o: Record<string, unknown> = {}) => ({ name: "leads", scope: "shared", columns: [{ name: "name", type: "text", required: true }], ...o });
const parse = (tables: unknown[], permissions = ["data.user", "data.shared"]) => parseManifest({ ...base, permissions, tables });
const rejects = (tables: unknown[], re: RegExp, permissions?: string[]) => assert.throws(() => parse(tables, permissions), (e: any) => e.status === 400 && re.test(e.message));

test("manifest：表名、列名、类型、权限对应、保留名、重名", () => {
  const m = parse([table()]);
  assert.equal(m.tables[0].title, "leads");
  assert.equal(m.tables[0].rowPolicy, "anyone");
  assert.equal(m.tables[0].columns[0].title, "name");
  rejects([table({ name: "Leads" })], /表名/);
  rejects([table({ name: "list" })], /保留字/);
  rejects([table(), table()], /重复/);
  rejects([table({ columns: [{ name: "a", type: "money" }] })], /type 只能是/);
  rejects([table({ columns: [{ name: "a", type: "text" }, { name: "a", type: "number" }] })], /列名「a」重复/);
  rejects([table()], /permissions 里要有 data\.shared/, ["data.user"]);
  rejects([table({ scope: "user" })], /data\.user/, ["data.shared"]);
  assert.deepEqual(parseManifest(base).tables, [], "没有 tables 时是空数组");
});

test("manifest：选项、索引、唯一、主键、默认值", () => {
  rejects([table({ columns: [{ name: "s", type: "single_select" }] })], /要写 options/);
  rejects([table({ columns: [{ name: "s", type: "text", options: ["a"] }] })], /不能写 options/);
  rejects([table({ columns: [{ name: "s", type: "long_text", index: true }] })], /不能建索引/);
  rejects([table({ columns: [{ name: "s", type: "text", index: true, maxLength: 1000 }] })], /255/);
  rejects([table({ columns: ["a", "b", "c"].map((n) => ({ name: n, type: "text", unique: true, maxLength: 50 })) })], /unique/);
  rejects([table({ columns: ["a", "b", "c", "d", "e"].map((n) => ({ name: n, type: "number", index: true })) })], /索引列太多/);
  rejects([table({ primaryKey: "nope" })], /primaryKey/);
  rejects([table({ columns: [{ name: "n", type: "number", default: "abc" }] })], /default/);
  const m = parse([
    table({
      primaryKey: "email",
      columns: [
        { name: "email", type: "email", default: "x@y.z" },
        { name: "stage", type: "single_select", options: ["new", { value: "won", label: "赢单", color: "green" }], default: "new" },
        { name: "owner", type: "user", default: "$me" },
        { name: "at", type: "datetime", default: "$now", index: true },
        { name: "amount", type: "currency" },
      ],
    }),
  ]);
  const t = m.tables[0];
  assert.equal(t.columns[0].required, true, "主键自动必填");
  assert.equal(t.columns[0].default, undefined, "主键不带默认值");
  assert.deepEqual(t.columns[1].options, [{ value: "new" }, { value: "won", label: "赢单", color: "green" }]);
  assert.equal(t.columns[2].default, "$me");
  assert.equal(t.columns[4].currency, "CNY");
});

test("值的规范化：每种类型", () => {
  const ok = (col: any, v: unknown, want: unknown, env = {}) => assert.deepEqual(normalizeValue({ name: "c", title: "c", ...col }, v, env), { value: want });
  const bad = (col: any, v: unknown) => assert.ok("error" in normalizeValue({ name: "c", title: "c", ...col }, v));
  ok({ type: "text" }, "  hi ", "hi");
  ok({ type: "text" }, "", undefined);
  bad({ type: "text", maxLength: 3 }, "abcd");
  ok({ type: "number" }, "12.5", 12.5);
  bad({ type: "number" }, "12a");
  bad({ type: "number" }, Infinity);
  ok({ type: "percentage" }, 0.12, 0.12);
  ok({ type: "boolean" }, false, false);
  bad({ type: "boolean" }, "yes");
  ok({ type: "date" }, "2026-02-28", "2026-02-28");
  bad({ type: "date" }, "2026-02-30");
  ok({ type: "date" }, "$today", "2026-10-09", { now: Date.UTC(2026, 9, 9, 12) });
  ok({ type: "datetime" }, "2026-10-09T09:30:00+08:00", "2026-10-09T01:30:00.000Z");
  ok({ type: "datetime" }, "2026-10-09", "2026-10-09T00:00:00.000Z");
  ok({ type: "datetime" }, Date.UTC(2026, 0, 1), "2026-01-01T00:00:00.000Z");
  bad({ type: "datetime" }, "10/9/2026");
  ok({ type: "single_select", options: [{ value: "a" }] }, "a", "a");
  bad({ type: "single_select", options: [{ value: "a" }] }, "b");
  ok({ type: "multi_select", options: [{ value: "a" }, { value: "b" }] }, ["b", "a", "b"], ["a", "b"]);
  bad({ type: "multi_select", options: [{ value: "a" }] }, ["x"]);
  ok({ type: "multi_select", options: [{ value: "a" }] }, [], undefined);
  ok({ type: "link" }, "https://kumi.example/x", "https://kumi.example/x");
  bad({ type: "link" }, "javascript:alert(1)");
  ok({ type: "email" }, " A@Example.com ", "a@example.com");
  bad({ type: "email" }, "a@b");
  ok({ type: "user" }, "$me", "u_1", { userId: "u_1" });
  bad({ type: "user" }, "has space");
  ok({ type: "json" }, { a: [1, 2] }, { a: [1, 2] });
  bad({ type: "json" }, { big: "x".repeat(40_000) });
});

const spec: TableSpec = parse([
  table({
    columns: [
      { name: "name", type: "text", required: true },
      { name: "stage", type: "single_select", options: ["new", "won"], default: "new", index: true },
      { name: "amount", type: "number", index: true },
      { name: "email", type: "email", unique: true },
      { name: "owner", type: "user", default: "$me" },
    ],
  }),
]).tables[0];

test("一行：默认值、必填、未知列、系统字段忽略、槽位", () => {
  const s = initialSchema(spec);
  assert.deepEqual(
    s.columns.map((c) => [c.name, c.slot ?? null]),
    [["name", null], ["stage", "t1"], ["amount", "n1"], ["email", "u1"], ["owner", null]],
  );
  const v = buildRow(s, { name: "A", amount: 3, _id: "ignored" }, { mode: "insert", env: { userId: "u_me" } });
  assert.deepEqual(v, { name: "A", stage: "new", amount: 3, owner: "u_me" });
  assert.deepEqual(slotValues(s, { ...v, email: "a@b.co" }), { t1: "new", t2: null, t3: null, t4: null, n1: 3, n2: null, n3: null, n4: null, u1: "a@b.co", u2: null });
  assert.throws(() => buildRow(s, { amount: 1 }, { mode: "insert" }), (e: any) => e.code === "invalid_row" && e.details.column === "name" && /不能为空/.test(e.message));
  assert.throws(() => buildRow(s, { name: "A", nope: 1 }, { mode: "insert" }), (e: any) => e.code === "unknown_column" && e.details.column === "nope");
  assert.throws(() => buildRow(s, { name: "A", stage: "lost" }, { mode: "insert" }), (e: any) => e.code === "invalid_row" && /「stage」：「lost」不是可选的值/.test(e.message));
  // patch：null 清空，必填不能清空
  assert.deepEqual(buildRow(s, { amount: null }, { mode: "patch", existing: v }), { name: "A", stage: "new", owner: "u_me" });
  assert.throws(() => buildRow(s, { name: null }, { mode: "patch", existing: v }), (e: any) => e.details.column === "name");
});

test("主键：数字主键接受数字或数字字符串", () => {
  const s = initialSchema(parse([table({ primaryKey: "no", columns: [{ name: "no", type: "number" }] })]).tables[0]);
  assert.equal(keyFromId(s, 42), "42");
  assert.equal(keyFromId(s, "42"), "42");
  assert.equal(keyFromId(s, "x"), null);
  const t = initialSchema(spec);
  assert.equal(keyFromId(t, "r123"), "r123");
});

test("变更计划：加列补默认、改名、停用与恢复、改类型（可转 / 不可转）、加唯一、拒绝改 scope 与主键", () => {
  const s0 = initialSchema(spec);
  const meta = { createdBy: "u_a", createdAt: Date.UTC(2026, 0, 2) };
  const next = (cols: any[], o: Record<string, unknown> = {}) => parse([table({ columns: cols, ...o })]).tables[0];
  // 加列（带默认）+ 改名 + 去掉 owner
  const p1 = planSchema(s0, next([
    { name: "name", type: "text", required: true },
    { name: "stage", type: "single_select", options: ["new", "won"], default: "new", index: true },
    { name: "value", type: "number", renamedFrom: "amount", index: true },
    { name: "email", type: "email", unique: true },
    { name: "source", type: "text", default: "web" },
    { name: "since", type: "date", default: "$today" },
  ]));
  assert.ok(p1.rewrite);
  assert.deepEqual(p1.refused, []);
  assert.ok(p1.changes.includes("rename amount -> value") && p1.changes.includes("archive owner") && p1.changes.includes("add source"));
  assert.equal(p1.next.columns.find((c) => c.name === "value")!.slot, "n1", "改名沿用原来的槽位");
  const r1 = transformRow(p1, { name: "A", stage: "won", amount: 5, owner: "u_x" }, meta);
  assert.deepEqual(r1, { value: { owner: "u_x", name: "A", stage: "won", value: 5, source: "web", since: "2026-01-02" }, problems: [] });
  // 恢复 owner（停用的数据还在）
  const p2 = planSchema(p1.next, next([...spec.columns.map(({ renamedFrom: _r, ...c }) => c).filter((c) => c.name !== "amount"), { name: "value", type: "number", index: true }]));
  assert.ok(p2.changes.includes("restore owner"));
  assert.equal(transformRow(p2, r1.value, meta).value.owner, "u_x");
  // 改类型：number → text 可以；text → number 遇到非数字记问题
  const p3 = planSchema(s0, next([{ name: "name", type: "number" }]));
  assert.deepEqual(transformRow(p3, { name: "12" }, meta).problems, []);
  assert.equal(transformRow(p3, { name: "abc" }, meta).problems.length, 1);
  assert.ok("error" in convertValue(["a", "b"], "multi_select", { name: "x", title: "x", type: "single_select", options: [{ value: "a" }, { value: "b" }] }));
  assert.deepEqual(convertValue("2026-01-01T00:00:00.000Z", "datetime", { name: "x", title: "x", type: "date" }), { value: "2026-01-01" });
  assert.ok("error" in convertValue("2026-01-01T08:00:00.000Z", "datetime", { name: "x", title: "x", type: "date" }));
  // 设为必填：空值没有默认 → 问题
  const p4 = planSchema(s0, next([{ name: "name", type: "text", required: true }, { name: "amount", type: "number", required: true }]));
  assert.equal(transformRow(p4, { name: "A" }, meta).problems[0].column, "amount");
  // 改 scope / 主键：拒绝
  assert.equal(planSchema(s0, { ...spec, scope: "user" }).refused.length, 1);
  assert.equal(planSchema(s0, { ...spec, primaryKey: "email" }).refused.length, 1);
  // 只改标题：不改写行
  assert.equal(planSchema(s0, { ...spec, title: "线索" }).rewrite, false);
});
