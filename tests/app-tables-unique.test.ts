/**
 * 数据表的组合唯一（docs/superpowers/specs/2026-10-09-app-tables-design.md §2.3、§3.2）：
 * manifest 里表级 "unique": [["email", "session"]]，与列上的 unique: true 共用两个唯一槽位（u1 / u2，存组合键的哈希）。
 * 三种数据库同一套断言：规范化（大小写、空白、数字、时区）、空值不参与、并发重复提交只成功一个、
 * 首访迁移、发布时有重复就拒绝并写明是哪些行、错误码 unique_violation 带列。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { parseManifest } from "../server/engine/apps/manifest";
import { initialSchema, planSchema, slotValues, buildRow } from "../server/engine/tables/schema";

process.env.APP_INVOKE_PER_MINUTE = "100000";

// ---------------------------------------------------------------- 纯函数：manifest 与槽位

const base = { manifestVersion: 2, name: "t", permissions: ["data.user", "data.shared"] };
const COLS = [
  { name: "name", type: "text", required: true },
  { name: "email", type: "email", required: true },
  { name: "session", type: "single_select", options: ["上午场", "下午场"], required: true },
  { name: "seats", type: "number" },
  { name: "note", type: "long_text" },
  { name: "tags", type: "multi_select", options: ["a"] },
  { name: "code", type: "text", unique: true, maxLength: 50 },
];
const tbl = (o: Record<string, unknown> = {}) => ({ name: "signups", scope: "shared", columns: COLS, ...o });
const parse = (t: unknown) => parseManifest({ ...base, tables: [t] });
const rejects = (t: unknown, re: RegExp) => assert.throws(() => parse(t), (e: any) => e.status === 400 && re.test(e.message), String(re));

test("manifest：组合唯一的写法与限制", () => {
  const t = parse(tbl({ unique: [["email", "session"]] })).tables[0];
  assert.deepEqual(t.unique, [["email", "session"]]);
  assert.equal(parse(tbl()).tables[0].unique, undefined, "不写就没有");
  rejects(tbl({ unique: [["email"]] }), /至少 2 列.*"unique": true/);
  rejects(tbl({ unique: ["email", "session"] }), /数组的数组/);
  rejects(tbl({ unique: [["email", "nope"]] }), /没有列「nope」/);
  rejects(tbl({ unique: [["email", "email"]] }), /重复/);
  rejects(tbl({ unique: [["email", "note"]] }), /long_text/);
  rejects(tbl({ unique: [["email", "tags"]] }), /multi_select/);
  rejects(tbl({ unique: [["email", "session"], ["session", "email"]] }), /重复/);
  rejects(tbl({ primaryKey: "email", unique: [["email", "session"]] }), /主键/);
  // 唯一约束合计最多 2 个（列上的 unique 也算）：code 已占一个
  rejects(tbl({ unique: [["email", "session"], ["name", "session"]] }), /最多 2 个唯一约束/);
  assert.equal(parse(tbl({ unique: [["email", "session"], ["name", "session"]], columns: COLS.map(({ unique: _u, ...c }: any) => c) })).tables[0].unique!.length, 2);
  // 组合里的 text 列存的是哈希，不受 255 的限制
  assert.ok(parse(tbl({ unique: [["name", "session"]] })));
});

test("槽位：组合唯一占一个 u 槽位，值是规范化后的组合键哈希；任一列为空就不参与", () => {
  const spec = parse(tbl({ unique: [["email", "session"]] })).tables[0];
  const s = initialSchema(spec);
  assert.equal(s.columns.find((c) => c.name === "code")!.slot, "u1");
  assert.deepEqual(s.uniques, [{ columns: ["email", "session"], slot: "u2" }]);
  const row = (o: Record<string, unknown>) => buildRow(s, { name: "A", email: "a@x.com", session: "上午场", ...o }, { mode: "insert" });
  const k = slotValues(s, row({})).u2!;
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.equal(slotValues(s, row({ email: "  A@X.COM " })).u2, k, "邮箱大小写、首尾空白规范化后相同");
  assert.equal(slotValues(s, row({ name: "B", seats: 3 })).u2, k, "别的列不影响");
  assert.notEqual(slotValues(s, row({ session: "下午场" })).u2, k);
  assert.notEqual(slotValues(s, row({ email: "b@x.com" })).u2, k);
  // 列的顺序不影响（按列名排序后算）
  const s2 = initialSchema(parse(tbl({ unique: [["session", "email"]] })).tables[0]);
  assert.equal(slotValues(s2, row({})).u2, k);
  // 空值：不参与（与单列 unique 相同；要强制请把列设为必填）
  const s3 = initialSchema(parse(tbl({ unique: [["email", "seats"]] })).tables[0]);
  assert.equal(slotValues(s3, buildRow(s3, { name: "A", email: "a@x.com", session: "上午场" }, { mode: "insert" })).u2, null);
  assert.notEqual(slotValues(s3, buildRow(s3, { name: "A", email: "a@x.com", session: "上午场", seats: "2" }, { mode: "insert" })).u2, null);
  // 数字：2 与 "2" 与 2.0 相同
  const a = slotValues(s3, buildRow(s3, { name: "A", email: "a@x.com", session: "上午场", seats: "2" }, { mode: "insert" })).u2;
  assert.equal(slotValues(s3, buildRow(s3, { name: "A", email: "a@x.com", session: "上午场", seats: 2.0 }, { mode: "insert" })).u2, a);
});

test("变更计划：加组合唯一要改写行，沿用槽位；去掉组合唯一释放槽位", () => {
  const s0 = initialSchema(parse(tbl()).tables[0]);
  const p1 = planSchema(s0, parse(tbl({ unique: [["email", "session"]] })).tables[0]);
  assert.ok(p1.rewrite);
  assert.ok(p1.changes.includes("unique add email+session"));
  assert.deepEqual(p1.next.uniques, [{ columns: ["email", "session"], slot: "u2" }]);
  // 再发布同样的结构：不改写；只换列的顺序也不算变化
  assert.equal(planSchema(p1.next, parse(tbl({ unique: [["email", "session"]] })).tables[0]).rewrite, false);
  assert.equal(planSchema(p1.next, parse(tbl({ unique: [["session", "email"]] })).tables[0]).rewrite, false);
  const p2 = planSchema(p1.next, parse(tbl()).tables[0]);
  assert.ok(p2.rewrite && p2.changes.includes("unique drop email+session"));
  assert.equal(p2.next.uniques, undefined);
});

// ---------------------------------------------------------------- 三种数据库：写入、并发、迁移、发布检查

await setupTestDb("app-tables-unique");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { repo, isUniqueViolation } = await import("../server/db/data-source.ts");
const { TableRows, AssetTables } = await import("../server/db/entities.ts");

const workspaceId = "ws_uq";
const { ctx: owner } = await seedWorkspace({ workspaceId, userId: "u_uq_owner", name: "Unique" });
const bob = await addMember(workspaceId, "u_uq_bob");
const PERMS = ["user.read", "data.user", "data.shared"];
const SIGNUPS = {
  name: "signups",
  title: "报名",
  scope: "shared",
  unique: [["email", "session"]],
  columns: [
    { name: "name", type: "text", title: "姓名", required: true },
    { name: "email", type: "email", title: "邮箱", required: true },
    { name: "session", type: "single_select", title: "场次", options: ["上午场", "下午场"], required: true },
  ],
};
const app = await publishTestApp(owner, "event", { permissions: PERMS, tables: [SIGNUPS] } as any);
const ref = apps.refOf(app.id);
await apps.setVisibility(owner, ref, "workspace");
await apps.install(owner, ref as any, {});
await apps.install(bob, ref as any, {});
const call = (ctx: any, cap: string, args: Record<string, unknown> = {}) => invokeCapability(ctx, ref as any, `tables.${cap}`, { table: "signups", ...args }, () => {});
const violation = (columns: string[]) => (e: any) => e.status === 409 && e.code === "unique_violation" && JSON.stringify(e.details?.columns) === JSON.stringify(columns);

test("写入：同一邮箱同一场次重复 → 409 unique_violation 带列；换场次可以；改成重复也拒绝", async () => {
  const a: any = await call(bob, "insert", { row: { name: "Ann", email: "ann@x.com", session: "上午场" } });
  await assert.rejects(call(bob, "insert", { row: { name: "Ann2", email: " ANN@x.com ", session: "上午场" } }), (e: any) => violation(["email", "session"])(e) && /「邮箱」\+「场次」/.test(e.message));
  const b: any = await call(bob, "insert", { row: { name: "Ann", email: "ann@x.com", session: "下午场" } });
  await assert.rejects(call(bob, "update", { id: b._id, patch: { session: "上午场" } }), violation(["email", "session"]));
  // insertMany 里自己重复：整批拒绝
  await assert.rejects(call(bob, "insertMany", { rows: [{ name: "c", email: "c@x.com", session: "上午场" }, { name: "c2", email: "C@x.com", session: "上午场" }] }), violation(["email", "session"]));
  assert.equal(await call(bob, "count", { where: { email: "c@x.com" } }), 0);
  // 删掉之后可以再报
  await call(bob, "delete", { id: a._id });
  await call(owner, "insert", { row: { name: "Ann", email: "ann@x.com", session: "上午场" } });
  const list: any = await invokeCapability(bob, ref as any, "tables.list", {}, () => {});
  assert.deepEqual(list[0].unique, [["email", "session"]]);
});

test("并发：同一邮箱同一场次同时提交，只有一个成功，其余 unique_violation（数据库唯一约束兜底）", async () => {
  for (let round = 0; round < 3; round++) {
    const email = `race${round}@x.com`;
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => call(i % 2 ? bob : owner, "insert", { row: { name: `r${i}`, email, session: "下午场" } })));
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.equal(ok.length, 1, `第 ${round} 轮只成功一个`);
    for (const r of bad) assert.ok(violation(["email", "session"])(r.reason), `其余是 unique_violation：${r.reason?.code} ${r.reason?.message}`);
    assert.equal(await call(bob, "count", { where: { email } }), 1);
  }
});

test("数据库层：绕过应用层预检直接写重复的组合键，唯一索引拒绝", async () => {
  const t = (await repo(AssetTables).findOneBy({ appRef: ref, name: "signups" }))!;
  const [row] = await repo(TableRows).find({ where: { tableId: t.id }, take: 1 });
  const schema = JSON.parse(t.schema!);
  const slot = schema.uniques[0].slot as "u1" | "u2";
  assert.ok(row[slot], "已有行存了组合键");
  await assert.rejects(
    repo(TableRows).insert({ tableId: t.id, key: "r_raw_dup", value: row.value, size: row.size, createdAt: 1, updatedAt: 1, createdBy: "", updatedBy: "", [slot]: row[slot] } as any),
    (e: unknown) => isUniqueViolation(e),
  );
});

test("发布：已有重复时加组合唯一被拒绝，写明是哪些行；去重后能发布，首访迁移按新约束", async () => {
  const v1 = { name: "regs", title: "登记", scope: "shared", columns: [{ name: "email", type: "email", title: "邮箱" }, { name: "day", type: "date", title: "日期" }, { name: "who", type: "text" }] };
  const a2 = await publishTestApp(owner, "regs", { permissions: PERMS, tables: [v1] } as any);
  const ref2 = apps.refOf(a2.id);
  await apps.install(owner, ref2 as any, {});
  const r = (cap: string, args: Record<string, unknown> = {}) => invokeCapability(owner, ref2 as any, `tables.${cap}`, { table: "regs", ...args }, () => {});
  const x1: any = await r("insert", { row: { email: "dup@x.com", day: "2026-11-01", who: "1" } });
  const x2: any = await r("insert", { row: { email: "DUP@x.com", day: "2026-11-01", who: "2" } });
  await r("insert", { row: { email: "dup@x.com", day: "2026-11-02", who: "3" } });
  await r("insert", { row: { email: "solo@x.com", who: "no day" } });
  await r("insert", { row: { email: "solo@x.com", who: "no day either" } });
  await assert.rejects(publishTestApp(owner, "regs", { permissions: PERMS, tables: [{ ...v1, unique: [["email", "day"]] }] } as any), (e: any) => {
    assert.equal(e.code, "schema_change_refused");
    assert.match(e.message, /「邮箱」\+「日期」/);
    assert.match(e.message, /1 组重复/);
    assert.match(e.message, /dup@x\.com/);
    assert.ok(e.message.includes(x1._id) && e.message.includes(x2._id), e.message);
    assert.deepEqual(e.details.duplicates[0].rows.sort(), [x1._id, x2._id].sort());
    assert.deepEqual(e.details.duplicates[0].columns, ["email", "day"]);
    return true;
  });
  // 去掉重复（空日期的两行不算重复）后可以发布；之后按新约束拒绝
  await r("delete", { id: x2._id });
  await publishTestApp(owner, "regs", { permissions: PERMS, tables: [{ ...v1, unique: [["email", "day"]] }] } as any);
  await assert.rejects(r("insert", { row: { email: "dup@x.com", day: "2026-11-01" } }), (e: any) => e.code === "unique_violation" && JSON.stringify(e.details.columns) === JSON.stringify(["email", "day"]));
  await r("insert", { row: { email: "solo@x.com", who: "空日期不参与" } });
  const t = (await repo(AssetTables).findOneBy({ appRef: ref2, name: "regs" }))!;
  assert.deepEqual(JSON.parse(t.schema!).uniques.map((u: any) => u.columns), [["email", "day"]]);
  const rows = await repo(TableRows).find({ where: { tableId: t.id } });
  const slot = JSON.parse(t.schema!).uniques[0].slot;
  assert.equal(rows.filter((x: any) => x[slot]).length, 2, "已有两行（有日期的）补上了组合键");
});

test("发布：别人的个人表里的重复只给数量，不给内容", async () => {
  const v1 = { name: "mine", scope: "user", columns: [{ name: "email", type: "email" }, { name: "tag", type: "text" }] };
  const a3 = await publishTestApp(owner, "mine", { permissions: PERMS, tables: [v1] } as any);
  const ref3 = apps.refOf(a3.id);
  await apps.setVisibility(owner, ref3, "workspace");
  await apps.install(bob, ref3 as any, {});
  const m = (cap: string, args: Record<string, unknown> = {}) => invokeCapability(bob, ref3 as any, `tables.${cap}`, { table: "mine", ...args }, () => {});
  await m("insert", { row: { email: "secret@x.com", tag: "t" } });
  await m("insert", { row: { email: "secret@x.com", tag: "t" } });
  await assert.rejects(publishTestApp(owner, "mine", { permissions: PERMS, tables: [{ ...v1, unique: [["email", "tag"]] }] } as any), (e: any) => {
    assert.equal(e.code, "schema_change_refused");
    assert.match(e.message, /1 组重复/);
    assert.ok(!e.message.includes("secret@x.com"), e.message);
    assert.ok(!JSON.stringify(e.details).includes("secret@x.com"));
    return true;
  });
});
