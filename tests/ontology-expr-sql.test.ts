// 本体表达式 SQL 编译（计划 M1-2）：同一批表达式在三种数据库里跑出来的结果，必须与 JS 求值（evalExpr）一致。
// 用测试自建的两张小表（与 onto_objects / onto_links 同名列），不依赖本体迁移。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { evalBool, parseExpr, type ExprRecord } from "../shared/ontology/expr.ts";
import { compileExprSql, objectSqlTarget, type Dialect, type SqlBuilder, type TargetProperty } from "../server/ontology/expr-sql.ts";

let query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
let d: Dialect;

class Sql implements SqlBuilder {
  params: unknown[] = [];
  constructor(readonly d: Dialect) {}
  p(v: unknown) {
    this.params.push(v);
    return this.d === "postgres" ? `$${this.params.length}` : "?";
  }
  q(n: string) {
    return this.d === "mysql" ? `\`${n}\`` : `"${n}"`;
  }
}

const MAIN: TargetProperty[] = [
  { name: "name", type: "text", slot: "t1" },
  { name: "code", type: "text" },
  { name: "status", type: "single_select" },
  { name: "daily_budget", type: "currency", slot: "n1" },
  { name: "spend", type: "number" },
  { name: "test", type: "boolean" },
  { name: "start_date", type: "date", slot: "d1" },
  { name: "end_date", type: "date" },
  { name: "tags", type: "multi_select" },
];
const BUDGET: TargetProperty[] = [
  { name: "amount", type: "number", slot: "n1" },
  { name: "note", type: "text" },
];
const LINKS = {
  budgets: { link: "initiative_budgets", dir: "out" as const, properties: BUDGET },
  parents: { link: "initiative_parent", dir: "in" as const, properties: MAIN },
};

type Obj = { id: string; ws: string; type: string; value: ExprRecord; deleted?: boolean };
const OBJECTS: Obj[] = [
  { id: "o1", ws: "w1", type: "init", value: { name: "2026-双11-meta", code: "ABC", status: "active", daily_budget: 130, spend: 10, test: false, start_date: "2026-11-01", end_date: "2026-11-11", tags: ["vip", "new"] } },
  { id: "o2", ws: "w1", type: "init", value: { name: "x", code: "abc", status: "refunded", daily_budget: 100, spend: null, test: true, start_date: "2026-11-05", end_date: "2026-11-01", tags: ["a"] } },
  { id: "o3", ws: "w1", type: "init", value: { name: "2025 other", status: "paused", spend: 0, start_date: "2026-12-01", end_date: null } },
  { id: "o4", ws: "w1", type: "init", value: { name: null, status: null, daily_budget: 50, spend: 20, test: false, tags: [] } },
  { id: "b1", ws: "w1", type: "budget", value: { amount: 300, note: "a" } },
  { id: "b2", ws: "w1", type: "budget", value: { amount: 100, note: "z" } },
  { id: "b3", ws: "w1", type: "budget", value: { amount: 500, note: "deleted" }, deleted: true },
  { id: "b4", ws: "w1", type: "budget", value: { amount: 50, note: "link deleted" } },
  { id: "b5", ws: "w2", type: "budget", value: { amount: 9999, note: "other ws" } },
];
type Link = { id: string; ws: string; link: string; from: string; to: string; deleted?: boolean };
const LINK_ROWS: Link[] = [
  { id: "l1", ws: "w1", link: "initiative_budgets", from: "o1", to: "b1" },
  { id: "l2", ws: "w1", link: "initiative_budgets", from: "o1", to: "b2" },
  { id: "l3", ws: "w1", link: "initiative_budgets", from: "o1", to: "b3" },
  { id: "l4", ws: "w1", link: "initiative_budgets", from: "o1", to: "b4", deleted: true },
  { id: "l5", ws: "w1", link: "initiative_budgets", from: "o4", to: "b1" },
  { id: "l6", ws: "w2", link: "initiative_budgets", from: "o2", to: "b5" },
  { id: "l7", ws: "w1", link: "initiative_parent", from: "o3", to: "o1" },
];

const NOW = Date.UTC(2026, 10, 10, 18); // 上海 2026-11-11

before(async () => {
  await setupTestDb("onto-expr-sql");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  query = (sql, params = []) => ds.query(sql, params);
  const t = ds.options.type;
  d = t === "postgres" ? "postgres" : t === "mysql" ? "mysql" : "sqlite";
  const s = new Sql(d);
  const q = (n: string) => s.q(n);
  const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
  const VC = (n: number) => `VARCHAR(${n})`;
  const BIN = d === "mysql" ? "VARCHAR(255) COLLATE utf8mb4_bin" : d === "postgres" ? 'VARCHAR(255) COLLATE "C"' : "TEXT";
  const DBL = d === "postgres" ? "DOUBLE PRECISION" : d === "mysql" ? "DOUBLE" : "REAL";
  for (const tb of ["xexpr_links", "xexpr_objects"]) await query(`DROP TABLE IF EXISTS ${q(tb)}`);
  await query(
    `CREATE TABLE ${q("xexpr_objects")} (${q("id")} ${VC(24)} PRIMARY KEY, ${q("workspaceId")} ${VC(64)} NOT NULL, ${q("type")} ${VC(80)} NOT NULL, ${q("value")} ${BIG} NOT NULL, ${q("deletedAt")} BIGINT NULL, ${q("t1")} ${BIN} NULL, ${q("n1")} ${DBL} NULL)`,
  );
  await query(
    `CREATE TABLE ${q("xexpr_links")} (${q("id")} ${VC(24)} PRIMARY KEY, ${q("workspaceId")} ${VC(64)} NOT NULL, ${q("link")} ${VC(120)} NOT NULL, ${q("fromId")} ${VC(24)} NOT NULL, ${q("toId")} ${VC(24)} NOT NULL, ${q("deletedAt")} BIGINT NULL)`,
  );
  for (const o of OBJECTS) {
    const p = new Sql(d);
    const t1 = o.type === "init" ? o.value.name : null;
    const n1 = o.type === "init" ? o.value.daily_budget : o.value.amount;
    await query(
      `INSERT INTO ${q("xexpr_objects")} (${["id", "workspaceId", "type", "value", "deletedAt", "t1", "n1"].map(q).join(", ")}) VALUES (${[o.id, o.ws, o.type, JSON.stringify(o.value), o.deleted ? 1 : null, t1 ?? null, n1 ?? null].map((v) => p.p(v)).join(", ")})`,
      p.params,
    );
  }
  for (const l of LINK_ROWS) {
    const p = new Sql(d);
    await query(
      `INSERT INTO ${q("xexpr_links")} (${["id", "workspaceId", "link", "fromId", "toId", "deletedAt"].map(q).join(", ")}) VALUES (${[l.id, l.ws, l.link, l.from, l.to, l.deleted ? 1 : null].map((v) => p.p(v)).join(", ")})`,
      p.params,
    );
  }
});

after(async () => {
  const s = new Sql(d);
  for (const tb of ["xexpr_links", "xexpr_objects"]) await query(`DROP TABLE IF EXISTS ${s.q(tb)}`).catch(() => {});
  await teardownTestDb();
});

/** JS 侧：同样的数据，同样的关系规则（同工作空间、排除软删） */
function jsIds(src: string): string[] {
  const e = parseExpr(src);
  const byId = new Map(OBJECTS.map((o) => [o.id, o]));
  return OBJECTS.filter((o) => o.type === "init" && !o.deleted)
    .filter((o) =>
      evalBool(e, {
        this: { ...o.value, _oid: o.id },
        now: NOW,
        timezone: "Asia/Shanghai",
        link: (name) => {
          const L = LINKS[name as keyof typeof LINKS];
          return LINK_ROWS.filter((l) => !l.deleted && l.ws === o.ws && l.link === L.link && (L.dir === "out" ? l.from : l.to) === o.id)
            .map((l) => byId.get(L.dir === "out" ? l.to : l.from)!)
            .filter((x) => x && !x.deleted)
            .map((x) => ({ ...x.value, _oid: x.id }));
        },
      }),
    )
    .map((o) => o.id)
    .sort();
}

async function sqlIds(src: string): Promise<string[]> {
  const s = new Sql(d);
  const target = objectSqlTarget(s, { alias: "o", properties: MAIN, links: LINKS, now: NOW, timezone: "Asia/Shanghai", tables: { objects: "xexpr_objects", links: "xexpr_links" } });
  const typeP = s.p("init");
  const where = compileExprSql(parseExpr(src), s, target);
  const rows = await query(`SELECT o.${s.q("id")} AS id FROM ${s.q("xexpr_objects")} o WHERE o.${s.q("type")} = ${typeP} AND o.${s.q("deletedAt")} IS NULL AND ${where}`, s.params);
  return rows.map((r) => String(r.id)).sort();
}

const CASES = [
  "end_date == null || end_date >= start_date",
  "abs(daily_budget - 100) / 100 > 0.2",
  "status != 'refunded' && test == false",
  "test",
  "!test",
  "test != true",
  "status in ['active', 'paused']",
  "status == null",
  "name != null && !(name in ['x'])",
  "contains(name, '双11')",
  "startsWith(name, '2026')",
  "len(name) > 5",
  "lower(code) == 'abc'",
  "contains(tags, 'vip')",
  "len(tags) >= 2",
  "tags == null",
  "tags != null",
  "daysBetween(start_date, end_date) >= 10",
  "coalesce(spend, 0) > 5",
  "spend / daily_budget > 0.1",
  "-spend < -5",
  "spend * 2 + 1 >= 21",
  "daily_budget / spend == null",
  "start_date <= today()",
  "_oid != 'o1'",
  "count(link.budgets) >= 2",
  "sum(link.budgets, amount) <= daily_budget",
  "exists(link.budgets, amount > 250)",
  "min(link.budgets, amount) < 150",
  "max(link.budgets, note) == 'z'",
  "count(link.budgets, amount > this.spend * 10) > 0",
  "count(link.parents) > 0",
  "exists(link.parents, status == 'paused')",
  "count(link.budgets) == 0",
];

test("SQL 与 JS 求值结果一致（当前数据库）", async () => {
  for (const src of CASES) {
    const js = jsIds(src);
    const sql = await sqlIds(src);
    assert.deepEqual(sql, js, `${d}: ${src}`);
  }
});

test("夹具有区分度（抽查）", () => {
  assert.deepEqual(jsIds("end_date == null || end_date >= start_date"), ["o1", "o3", "o4"]);
  assert.deepEqual(jsIds("count(link.budgets) >= 2"), ["o1"], "软删的对象和关系不算；别的工作空间不算");
  assert.deepEqual(jsIds("count(link.parents) > 0"), ["o1"]);
  assert.deepEqual(jsIds("test"), ["o2"]);
});
