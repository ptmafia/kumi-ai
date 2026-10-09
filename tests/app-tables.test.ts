/**
 * 应用的结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md）：经能力管线 tables.* 端到端。
 * 三种数据库同一套断言：查询语义（大小写、空值、多选、日期、有无索引一致）、排序与游标、统计、配额、
 * 权限与隔离、重新发布时的检查与首访迁移、审计。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows, countRows as countDb } from "./helpers/db.ts";

process.env.APP_DATA_MAX_BYTES = String(200 * 1024);
process.env.APP_TABLE_MAX_ROWS = "300";
process.env.APP_INVOKE_PER_MINUTE = "100000";
await setupTestDb("app-tables");
const { startAppsPlatform, addMember, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { getAsset } = await import("../server/assets/repo");

const workspaceId = "ws_tables";
const { ctx: owner } = await seedWorkspace({ workspaceId, userId: "u_tb_owner", name: "Tables" });
const bob = await addMember(workspaceId, "u_tb_bob");
const viewer = await addMember(workspaceId, "u_tb_view", "viewer");

const LEADS = {
  name: "leads",
  title: "线索",
  scope: "shared",
  columns: [
    { name: "name", type: "text", required: true, maxLength: 100 },
    { name: "company", type: "text", index: true, maxLength: 100 },
    { name: "note", type: "text" },
    { name: "stage", type: "single_select", options: ["new", "contacted", "won", "lost"], default: "new", index: true },
    { name: "tags", type: "multi_select", options: ["vip", "cn", "jp"] },
    { name: "amount", type: "currency", index: true },
    { name: "score", type: "number" },
    { name: "hot", type: "boolean" },
    { name: "met_on", type: "date" },
    { name: "email", type: "email", unique: true },
    { name: "owner", type: "user", default: "$me" },
  ],
};
const NOTES = { name: "notes", title: "笔记", scope: "user", columns: [{ name: "text", type: "long_text", required: true }] };
const PERMS = ["user.read", "data.user", "data.shared"];

async function sharedApp(name: string, manifest: Record<string, unknown> = { permissions: PERMS, tables: [LEADS, NOTES] }) {
  const app = await publishTestApp(owner, name, manifest as any);
  const ref = apps.refOf(app.id);
  await apps.setVisibility(owner, ref, "workspace");
  return { ref, id: app.id };
}
const call = (ctx: any, ref: string, cap: string, args: unknown = {}, token?: { scopes: string[]; readOnly: boolean }) => invokeCapability(ctx, ref as any, cap, args, () => {}, undefined, token);
const code = (c: string) => (e: any) => e.code === c;

const main = await sharedApp("crm");
await apps.install(owner, main.ref as any, {});
await apps.install(bob, main.ref as any, {});
await apps.install(viewer, main.ref as any, {});
const leads = (ctx: any, cap: string, args: Record<string, unknown> = {}) => call(ctx, main.ref, `tables.${cap}`, { table: "leads", ...args });

test("安装时建好表资产：共享表一张（归所有者、成员可编辑），个人表每人一张（私有）", async () => {
  const tables = await findRows("asset_tables", { appRef: main.ref });
  assert.deepEqual(tables.filter((t: any) => t.name === "leads").map((t: any) => t.userId), [""]);
  assert.deepEqual(tables.filter((t: any) => t.name === "notes").map((t: any) => t.userId).sort(), ["u_tb_bob", "u_tb_owner", "u_tb_view"]);
  const assets = await findRows("assets", { workspaceId, kind: "table" });
  const shared = assets.find((a: any) => a.name === "crm · 线索");
  assert.equal(shared.ownerId, "u_tb_owner");
  assert.equal(shared.visibility, "edit");
  const mine = assets.filter((a: any) => a.name === "crm · 笔记");
  assert.equal(mine.length, 3);
  assert.ok(mine.every((a: any) => a.visibility === "private"));
  const list: any = await call(bob, main.ref, "tables.list");
  assert.deepEqual(list.map((t: any) => t.name), ["leads", "notes"]);
  assert.equal(list[0].columns.length, 11);
});

test("insert / get / update / delete：系统字段、默认值、校验错误码、重复、乐观锁", async () => {
  const r: any = await leads(bob, "insert", { row: { name: "Ann", amount: 100, email: "Ann@X.com", tags: ["vip"] } });
  assert.match(r._id, /^r/);
  assert.equal(r.stage, "new");
  assert.equal(r.owner, "u_tb_bob");
  assert.equal(r.email, "ann@x.com");
  assert.equal(r.note, null);
  assert.equal(r._createdBy, "u_tb_bob");
  assert.deepEqual(await leads(bob, "get", { id: r._id }), r);
  assert.equal(await leads(bob, "get", { id: "nope" }), null);
  await assert.rejects(leads(bob, "insert", { row: { amount: 1 } }), (e: any) => e.status === 400 && e.code === "invalid_row" && e.details.column === "name");
  await assert.rejects(leads(bob, "insert", { row: { name: "x", amount: "abc" } }), (e: any) => e.code === "invalid_row" && e.details.column === "amount");
  await assert.rejects(leads(bob, "insert", { row: { name: "x", nope: 1 } }), code("unknown_column"));
  await assert.rejects(leads(bob, "insert", { row: { name: "x", owner: "u_stranger" } }), (e: any) => e.code === "invalid_row" && e.details.column === "owner");
  await assert.rejects(leads(bob, "insert", { row: { name: "Dup", email: "ann@x.com" } }), (e: any) => e.status === 409 && e.code === "unique_violation" && JSON.stringify(e.details.columns) === '["email"]');
  await assert.rejects(call(bob, main.ref, "tables.insert", { table: "nope", row: {} }), (e: any) => e.status === 404 && e.code === "table_not_found");
  const u: any = await leads(bob, "update", { id: r._id, patch: { stage: "won", note: "签了", tags: null }, expectedUpdatedAt: r._updatedAt });
  assert.equal(u.stage, "won");
  assert.equal(u.tags, null);
  assert.equal(u.name, "Ann");
  await assert.rejects(leads(bob, "update", { id: r._id, patch: { score: 1 }, expectedUpdatedAt: r._updatedAt - 1 }), (e: any) => e.status === 409 && e.code === "conflict");
  await assert.rejects(leads(bob, "update", { id: "nope", patch: { score: 1 } }), (e: any) => e.status === 404 && e.code === "row_not_found");
  assert.deepEqual(await leads(bob, "delete", { id: r._id }), { deleted: true });
  assert.deepEqual(await leads(bob, "delete", { id: r._id }), { deleted: false });
  const many: any = await leads(bob, "insertMany", { rows: [{ name: "m1" }, { name: "m2" }] });
  assert.equal(many.rows.length, 2);
  // insertMany 全有或全无
  await assert.rejects(leads(bob, "insertMany", { rows: [{ name: "ok" }, { amount: 1 }] }), (e: any) => e.code === "invalid_row" && e.details.index === 1);
  await assert.rejects(leads(bob, "insertMany", { rows: [{ name: "a", email: "same@x.com" }, { name: "b", email: "same@x.com" }] }), code("unique_violation"));
  assert.equal(await leads(bob, "count", { where: { name: { in: ["ok", "a", "b"] } } }), 0);
  for (const x of many.rows) await leads(bob, "delete", { id: x._id });
});

test("主键：声明的列做主键，重复 409，不能改主键", async () => {
  const app = await sharedApp("signup", {
    permissions: PERMS,
    tables: [{ name: "signups", scope: "shared", primaryKey: "email", columns: [{ name: "email", type: "email" }, { name: "seats", type: "number", default: 1 }] }],
  });
  await apps.install(bob, app.ref as any, {});
  const s = (cap: string, args: Record<string, unknown>) => call(bob, app.ref, `tables.${cap}`, { table: "signups", ...args });
  const r: any = await s("insert", { row: { email: "A@b.co" } });
  assert.equal(r._id, "a@b.co");
  await assert.rejects(s("insert", { row: { email: "a@b.co" } }), (e: any) => e.code === "unique_violation" && JSON.stringify(e.details.columns) === '["email"]');
  assert.equal(((await s("get", { id: "a@b.co" })) as any).seats, 1);
  await assert.rejects(s("update", { id: "a@b.co", patch: { email: "c@d.co" } }), code("primary_key_immutable"));
  assert.equal(((await s("update", { id: "a@b.co", patch: { email: "a@b.co", seats: 3 } })) as any).seats, 3);
});

// ---------------------------------------------------------------- 查询语义

const DATA = [
  { name: "alpha", company: "Acme", note: "Big Deal", stage: "won", tags: ["vip", "cn"], amount: 300, score: 9, hot: true, met_on: "2026-01-05", email: "a@x.com" },
  { name: "Bravo", company: "acme", note: "small deal", stage: "lost", tags: ["jp"], amount: 50, score: 2, hot: false, met_on: "2026-02-10", email: "b@x.com" },
  { name: "charlie", company: "Zeta", stage: "contacted", tags: ["vip"], amount: 120, score: 5, met_on: "2026-02-20" },
  { name: "delta", company: "Beta", note: "deal?", amount: 120, hot: true, met_on: "2026-03-01" },
  { name: "echo", note: "100%_off", stage: "won", tags: [], score: 7, hot: false },
  { name: "foxtrot", company: "Acme", stage: "new", amount: 75.5, score: 1, met_on: "2026-03-15" },
];
let ids: Record<string, string> = {};
const names = (r: any) => r.rows.map((x: any) => x.name);
const q = (args: Record<string, unknown>) => leads(owner, "query", args) as Promise<any>;

test("查询：准备数据", async () => {
  for (const d of DATA) {
    const r: any = await leads(owner, "insert", { row: d });
    ids[d.name] = r._id;
    await new Promise((res) => setTimeout(res, 2));
  }
  assert.equal(await leads(owner, "count"), DATA.length);
});

test("过滤：eq（区分大小写，有索引 / 无索引一致）、ne 含空值、gt / lt、in、empty", async () => {
  assert.deepEqual(names(await q({ where: { company: "Acme" }, sort: "name" })), ["alpha", "foxtrot"], "索引列 eq 区分大小写");
  assert.deepEqual(names(await q({ where: { note: "Big Deal" } })), ["alpha"], "无索引列 eq 区分大小写");
  assert.deepEqual(names(await q({ where: { note: "big deal" } })), []);
  assert.deepEqual(names(await q({ where: { stage: { ne: "won" } }, sort: "name" })), ["Bravo", "charlie", "delta", "foxtrot"], "ne 也匹配空值");
  assert.deepEqual(names(await q({ where: { amount: { gt: 100 } }, sort: "name" })), ["alpha", "charlie", "delta"]);
  assert.deepEqual(names(await q({ where: { score: { gte: 5, lt: 9 } }, sort: "name" })), ["charlie", "echo"], "无索引数字范围");
  assert.deepEqual(names(await q({ where: { amount: { lte: 75.5 } }, sort: "name" })), ["Bravo", "foxtrot"]);
  assert.deepEqual(names(await q({ where: { stage: { in: ["won", "lost"] } }, sort: "name" })), ["Bravo", "alpha", "echo"]);
  assert.deepEqual(names(await q({ where: { company: { empty: true } } })), ["echo"]);
  assert.deepEqual(names(await q({ where: { note: { empty: false } }, sort: "name" })), ["Bravo", "alpha", "delta", "echo"]);
  assert.deepEqual(names(await q({ where: { hot: true }, sort: "name" })), ["alpha", "delta"]);
  assert.deepEqual(names(await q({ where: { hot: { ne: true } }, sort: "name" })), ["Bravo", "charlie", "echo", "foxtrot"]);
  assert.deepEqual(names(await q({ where: { met_on: { gte: "2026-02-01", lt: "2026-03-01" } }, sort: "name" })), ["Bravo", "charlie"], "日期范围");
  assert.deepEqual(names(await q({ where: { email: "A@X.COM" } })), ["alpha"], "邮箱按小写比较");
  assert.deepEqual(names(await q({ where: { _id: ids.delta } })), ["delta"], "系统字段");
  assert.deepEqual(names(await q({ where: { _createdAt: { gte: (await leads(owner, "get", { id: ids.echo }) as any)._createdAt } }, sort: "name" })), ["echo", "foxtrot"]);
});

test("过滤：contains（不区分大小写、转义 % _）、多选 contains / in", async () => {
  assert.deepEqual(names(await q({ where: { note: { contains: "DEAL" } }, sort: "name" })), ["Bravo", "alpha", "delta"]);
  assert.deepEqual(names(await q({ where: { company: { contains: "acm" } }, sort: "name" })), ["Bravo", "alpha", "foxtrot"], "索引列 contains");
  assert.deepEqual(names(await q({ where: { note: { contains: "%_" } } })), ["echo"], "% 与 _ 按字面匹配");
  assert.deepEqual(names(await q({ where: { note: { contains: "0%" } } })), ["echo"]);
  assert.deepEqual(names(await q({ where: { tags: { contains: "vip" } }, sort: "name" })), ["alpha", "charlie"]);
  assert.deepEqual(names(await q({ where: { tags: { in: ["jp", "cn"] } }, sort: "name" })), ["Bravo", "alpha"]);
  assert.deepEqual(names(await q({ where: { tags: { empty: true } }, sort: "name" })), ["delta", "echo", "foxtrot"], "空数组按空存");
  assert.deepEqual(names(await q({ where: { tags: { contains: "vip" }, stage: "won", amount: { gt: 0 } } })), ["alpha"], "多个条件是且");
});

test("排序：二进制顺序、空值永远在最后、同值按主键；游标翻页不重不漏", async () => {
  assert.deepEqual(names(await q({ sort: "name" })), ["Bravo", "alpha", "charlie", "delta", "echo", "foxtrot"], "大写字母排在小写前（码点顺序）");
  const asc = names(await q({ sort: "amount" }));
  assert.equal(asc.at(-1), "echo", "空值在最后（升序）");
  assert.deepEqual(asc.slice(0, 2), ["Bravo", "foxtrot"]);
  const desc = names(await q({ sort: "-amount" }));
  assert.equal(desc[0], "alpha");
  assert.equal(desc.at(-1), "echo", "空值在最后（降序）");
  const sameAmount = asc.filter((n: string) => n === "charlie" || n === "delta");
  assert.deepEqual(sameAmount, [ids.charlie < ids.delta ? "charlie" : "delta", ids.charlie < ids.delta ? "delta" : "charlie"], "同值按主键");
  assert.deepEqual(names(await q({ sort: { column: "met_on", direction: "desc" } })).at(-1), "echo");
  for (const sort of ["name", "-amount", "score", "-met_on", "hot", "-_createdAt", "company"]) {
    const all = names(await q({ sort, limit: 200 }));
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await q({ sort, limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...names(page));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    assert.deepEqual(seen, all, `sort=${sort} 翻页`);
  }
  await assert.rejects(q({ sort: "tags" }), code("invalid_query"));
  await assert.rejects(q({ sort: "name", cursor: (await q({ sort: "score", limit: 1 })).nextCursor }), code("invalid_query"));
  await assert.rejects(q({ limit: 500 }), code("invalid_query"));
  await assert.rejects(q({ where: { tags: { gt: 1 } } }), code("invalid_query"));
  await assert.rejects(q({ where: { amount: { gt: "abc" } } }), code("invalid_query"));
  await assert.rejects(q({ where: { amount: { like: 1 } } }), code("invalid_query"));
  await assert.rejects(q({ where: { nope: 1 } }), code("unknown_column"));
});

test("count / aggregate：分组、分桶、sum / avg / min / max、按指标排序", async () => {
  assert.equal(await leads(owner, "count", { where: { stage: "won" } }), 2);
  const byStage: any = await leads(owner, "aggregate", { groupBy: "stage", metrics: [{ op: "count" }, { op: "sum", column: "amount" }, { op: "avg", column: "score" }] });
  assert.deepEqual(byStage.groups, [
    { group: "contacted", count: 1, sum_amount: 120, avg_score: 5 },
    { group: "lost", count: 1, sum_amount: 50, avg_score: 2 },
    { group: "new", count: 2, sum_amount: 195.5, avg_score: 1 },
    { group: "won", count: 2, sum_amount: 300, avg_score: 8 },
  ], "没写 stage 的行用了默认值 new");
  const top: any = await leads(owner, "aggregate", { groupBy: "stage", metrics: [{ op: "sum", column: "amount", as: "total" }], sort: "-total", limit: 2 });
  assert.deepEqual(top.groups, [{ group: "won", total: 300 }, { group: "new", total: 195.5 }]);
  assert.equal(top.truncated, true);
  const byMonth: any = await leads(owner, "aggregate", { groupBy: { column: "met_on", bucket: "month" }, metrics: [{ op: "count" }] });
  assert.deepEqual(byMonth.groups, [{ group: "2026-01", count: 1 }, { group: "2026-02", count: 2 }, { group: "2026-03", count: 2 }, { group: null, count: 1 }]);
  const all: any = await leads(owner, "aggregate", { metrics: [{ op: "count" }, { op: "min", column: "met_on" }, { op: "max", column: "amount" }, { op: "count", column: "note" }], where: { amount: { gt: 0 } } });
  assert.deepEqual(all.groups, [{ count: 5, min_met_on: "2026-01-05", max_amount: 300, count_note: 3 }]);
  const byHot: any = await leads(owner, "aggregate", { groupBy: "hot" });
  assert.deepEqual(byHot.groups, [{ group: false, count: 2 }, { group: true, count: 2 }, { group: null, count: 2 }]);
  await assert.rejects(leads(owner, "aggregate", { metrics: [{ op: "sum", column: "name" }] }), code("invalid_query"));
  await assert.rejects(leads(owner, "aggregate", { groupBy: { column: "name", bucket: "month" } }), code("invalid_query"));
});

test("查询结果带 users：user 列与创建人的名字", async () => {
  const r = await q({ where: { _id: ids.alpha } });
  assert.equal(r.rows[0].owner, "u_tb_owner");
  assert.equal(typeof r.users.u_tb_owner, "string");
});

// ---------------------------------------------------------------- 权限与隔离

test("权限：缺 data.shared 403 permission_denied；查看者只能读共享表、能写自己的个人表；只读工具令牌不能写", async () => {
  const noShared = await sharedApp("crm-noshared", { permissions: ["data.user"], tables: [NOTES] });
  await apps.install(bob, noShared.ref as any, {});
  // manifest 没声明的表
  await assert.rejects(call(bob, noShared.ref, "tables.query", { table: "leads" }), code("table_not_found"));
  // 撤销 data.user 后
  await apps.updateInstall(bob, noShared.ref as any, { revoke: ["data.user"] });
  await assert.rejects(call(bob, noShared.ref, "tables.insert", { table: "notes", row: { text: "x" } }), (e: any) => e.status === 403 && e.code === "permission_denied");
  assert.deepEqual(await call(bob, noShared.ref, "tables.list"), [], "list 按生效的权限过滤");
  await assert.rejects(leads(viewer, "insert", { row: { name: "v" } }), (e: any) => e.status === 403);
  assert.ok(((await leads(viewer, "query")) as any).rows.length > 0);
  await call(viewer, main.ref, "tables.insert", { table: "notes", row: { text: "查看者自己的笔记" } });
  await assert.rejects(call(bob, main.ref, "tables.insert", { table: "leads", row: { name: "ro" } }, { scopes: PERMS, readOnly: true }), (e: any) => e.status === 403 && /只读/.test(e.message));
  assert.ok(((await call(bob, main.ref, "tables.query", { table: "leads" }, { scopes: PERMS, readOnly: true })) as any).rows.length > 0);
});

test("隔离：个人表按人隔离；同一应用在另一个工作空间是另一张表", async () => {
  await call(owner, main.ref, "tables.insert", { table: "notes", row: { text: "所有者的" } });
  await call(bob, main.ref, "tables.insert", { table: "notes", row: { text: "bob 的" } });
  const mine: any = await call(owner, main.ref, "tables.query", { table: "notes" });
  assert.deepEqual(mine.rows.map((r: any) => r.text), ["所有者的"]);
  const { ensureAppTable } = await import("../server/engine/tables/store");
  const other = await seedWorkspace({ workspaceId: "ws_tables_2", userId: "u_tb_other", name: "Other" });
  const app = await apps.loadApp(owner, main.ref as any);
  const h = await ensureAppTable(other.ctx, app, app.manifest.tables[0], "");
  const { queryRows } = await import("../server/engine/tables/store");
  assert.equal((await queryRows(h, {})).rows.length, 0);
  const hMain = await ensureAppTable(owner, app, app.manifest.tables[0], "");
  assert.notEqual(h.id, hMain.id);
});

test("rowPolicy: creator：成员只能改删自己建的行，所有者都能改", async () => {
  const app = await sharedApp("board", { permissions: PERMS, tables: [{ name: "ideas", scope: "shared", rowPolicy: "creator", columns: [{ name: "t", type: "text" }] }] });
  for (const c of [owner, bob]) await apps.install(c, app.ref as any, {});
  const carol = await addMember(workspaceId, "u_tb_carol");
  await apps.install(carol, app.ref as any, {});
  const i = (ctx: any, cap: string, a: Record<string, unknown>) => call(ctx, app.ref, `tables.${cap}`, { table: "ideas", ...a });
  const r: any = await i(bob, "insert", { row: { t: "bob 的" } });
  await assert.rejects(i(carol, "update", { id: r._id, patch: { t: "改" } }), (e: any) => e.status === 403 && e.code === "not_row_creator");
  await assert.rejects(i(carol, "delete", { id: r._id }), code("not_row_creator"));
  assert.equal(((await i(bob, "update", { id: r._id, patch: { t: "自己改" } })) as any).t, "自己改");
  assert.equal(((await i(owner, "update", { id: r._id, patch: { t: "所有者改" } })) as any).t, "所有者改");
});

test("配额：行数上限、单行大小、应用总量", async () => {
  const app = await sharedApp("quota", { permissions: PERMS, tables: [{ name: "logs", scope: "user", columns: [{ name: "m", type: "long_text" }] }] });
  await apps.install(bob, app.ref as any, {});
  const ins = (rows: unknown[]) => call(bob, app.ref, "tables.insertMany", { table: "logs", rows });
  await assert.rejects(ins([{ m: "x".repeat(49_000) + "y".repeat(1000) + "z".repeat(20_000) }]), (e: any) => e.code === "invalid_row" || e.code === "row_too_large");
  await ins(Array.from({ length: 300 }, (_, k) => ({ m: `l${k}` })));
  await assert.rejects(ins([{ m: "one more" }]), (e: any) => e.status === 413 && e.code === "row_limit");
  const big = await sharedApp("quota2", { permissions: PERMS, tables: [{ name: "logs", scope: "user", columns: [{ name: "m", type: "long_text" }] }] });
  await apps.install(bob, big.ref as any, {});
  await assert.rejects(
    (async () => {
      for (let k = 0; k < 10; k++) await call(bob, big.ref, "tables.insertMany", { table: "logs", rows: [{ m: "q".repeat(30_000) }] });
    })(),
    (e: any) => e.status === 413 && e.code === "quota_exceeded",
  );
});

// ---------------------------------------------------------------- 重新发布：检查与首访迁移

test("重新发布：加列补默认、改名、停用；会丢数据的改类型拒绝发布；首访迁移只做一次并记审计", async () => {
  const v1 = { permissions: PERMS, tables: [{ name: "deals", scope: "shared", columns: [{ name: "title", type: "text" }, { name: "amount", type: "text" }, { name: "memo", type: "text" }] }] };
  const app = await sharedApp("pipeline", v1);
  await apps.install(bob, app.ref as any, {});
  const d = (cap: string, a: Record<string, unknown> = {}) => call(bob, app.ref, `tables.${cap}`, { table: "deals", ...a }) as Promise<any>;
  await d("insert", { row: { title: "A", amount: "100", memo: "m1" } });
  await d("insert", { row: { title: "B", amount: "abc" } });
  // text → number：B 的 amount 转不了 → 拒绝
  await assert.rejects(
    publishTestApp(owner, "pipeline", { permissions: PERMS, tables: [{ name: "deals", scope: "shared", columns: [{ name: "title", type: "text" }, { name: "amount", type: "number" }] }] } as any),
    (e: any) => e.status === 400 && e.code === "schema_change_refused" && /1 行不符合/.test(e.message),
  );
  // 改 scope：拒绝
  await assert.rejects(publishTestApp(owner, "pipeline", { permissions: PERMS, tables: [{ ...v1.tables[0], scope: "user" }] } as any), code("schema_change_refused"));
  // 修好数据再发：改类型 + 改名 + 加列（默认）+ 去掉 memo
  const b = (await d("query", { where: { title: "B" } })).rows[0];
  await d("update", { id: b._id, patch: { amount: "7" } });
  await publishTestApp(owner, "pipeline", {
    permissions: PERMS,
    tables: [{ name: "deals", scope: "shared", columns: [{ name: "name", type: "text", renamedFrom: "title" }, { name: "amount", type: "number", index: true }, { name: "stage", type: "single_select", options: ["open", "won"], default: "open" }] }],
  } as any);
  const before = await countDb("audit", { action: "table.migrate" });
  // 并发首访：只迁移一次
  const [r1, r2] = await Promise.all([d("query", { sort: "amount" }), d("query", { sort: "amount" })]);
  assert.deepEqual(r1.rows.map((r: any) => [r.name, r.amount, r.stage, "memo" in r]), [["B", 7, "open", false], ["A", 100, "open", false]]);
  assert.deepEqual(r2.rows.map((r: any) => r.name), ["B", "A"]);
  assert.equal((await countDb("audit", { action: "table.migrate" })) - before, 1);
  assert.equal(await d("count", { where: { amount: { gt: 50 } } }), 1, "新索引槽位已写好");
  // 把 memo 加回来：停用期间的数据还在
  await publishTestApp(owner, "pipeline", {
    permissions: PERMS,
    tables: [{ name: "deals", scope: "shared", columns: [{ name: "name", type: "text" }, { name: "amount", type: "number", index: true }, { name: "stage", type: "single_select", options: ["open", "won"], default: "open" }, { name: "memo", type: "text" }] }],
  } as any);
  assert.equal((await d("query", { where: { name: "A" } })).rows[0].memo, "m1");
  // 加唯一但已有重复 → 拒绝
  await d("insert", { row: { name: "A", amount: 1 } });
  await assert.rejects(
    publishTestApp(owner, "pipeline", { permissions: PERMS, tables: [{ name: "deals", scope: "shared", columns: [{ name: "name", type: "text", unique: true, maxLength: 100 }, { name: "amount", type: "number", index: true }, { name: "stage", type: "single_select", options: ["open", "won"], default: "open" }, { name: "memo", type: "text" }] }] } as any),
    (e: any) => e.code === "schema_change_refused" && /重复/.test(e.message),
  );
  // 去掉整张表：数据保留，资产还在
  await publishTestApp(owner, "pipeline", { permissions: PERMS, tables: [] } as any);
  assert.equal((await findRows("asset_tables", { appRef: app.ref, name: "deals" })).length, 1);
  const { tableRetired, openTableById } = await import("../server/engine/tables/store");
  const row = (await findRows("asset_tables", { appRef: app.ref, name: "deals" }))[0];
  assert.equal(await tableRetired({ appRef: app.ref, name: "deals" }), true);
  assert.equal((await openTableById(row.id))!.schema.columns.length >= 4, true);
});

test("审计：写调用记 app.invoke，读调用不记", async () => {
  const before = await countDb("audit", { action: "app.invoke" });
  await leads(bob, "insert", { row: { name: "audited" } });
  await leads(bob, "query");
  const after = await findRows("audit", { action: "app.invoke" });
  assert.equal(after.length - before, 1);
  assert.match(after.at(-1).detail ?? after.at(-1).data ?? "", /tables\.insert/);
});

test("删除应用：所有数据表（行 + 资产）一起删掉", async () => {
  const app = await sharedApp("gone", { permissions: PERMS, tables: [LEADS] });
  await apps.install(bob, app.ref as any, {});
  await call(bob, app.ref, "tables.insert", { table: "leads", row: { name: "x" } });
  const t = (await findRows("asset_tables", { appRef: app.ref }))[0];
  const asset = (await findRows("assets", { locatorId: t.id, kind: "table" }))[0];
  assert.ok(await getAsset(owner, asset.id, { withData: false }));
  const { dropAppTables } = await import("../server/engine/apps/app-data");
  await dropAppTables(workspaceId, app.ref);
  assert.equal(await countDb("table_rows", { tableId: t.id }), 0);
  assert.equal((await findRows("asset_tables", { appRef: app.ref })).length, 0);
});
