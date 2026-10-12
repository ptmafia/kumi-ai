// 本体表达式语言（计划 M1-2）：解析、检查、求值、SQL 编译快照、映射取值、模板。纯函数，不连库。
import { test } from "node:test";
import { interpolate } from "../shared/i18n/index.ts";
import assert from "node:assert/strict";
import { checkExpr, checkRegex, evalBool, evalExpr, exprRefs, ExprError, lintExpr, parseExpr, EXPR_MAX_LENGTH, type ExprEnv, type ExprScope } from "../shared/ontology/expr.ts";
import { applyMap, applyMapExpr, checkMapExpr, getPointer, setPointer } from "../shared/ontology/map-expr.ts";
import { checkTemplate, renderInput, templateVars } from "../shared/ontology/template.ts";
import { compileExprSql, objectSqlTarget, type Dialect, type SqlBuilder } from "../server/ontology/expr-sql.ts";

/** ExprError → 填好参数的中文 */
const said = (re: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ExprError, String(e));
  assert.match(interpolate(e.message, e.params), re);
  return true;
};
const ev = (src: string, env: Partial<ExprEnv> = {}) => evalExpr(parseExpr(src), { this: {}, ...env });
const evb = (src: string, env: Partial<ExprEnv> = {}) => evalBool(parseExpr(src), { this: {}, ...env });

function throwsExpr(src: string, re: RegExp, pos?: number) {
  assert.throws(
    () => parseExpr(src),
    (e: unknown) => {
      assert.ok(e instanceof ExprError, String(e));
      assert.match(interpolate(e.message, e.params), re);
      if (pos !== undefined) assert.equal(e.params.pos, pos);
      return true;
    },
  );
}

// ---------------------------------------------------------------- 设计 §1.4 / §1.5 / §1.6 的示例

test("验证规则：结束日期不早于开始日期", () => {
  const src = "end_date == null || end_date >= start_date";
  assert.equal(evb(src, { this: { start_date: "2026-11-01", end_date: null } }), true);
  assert.equal(evb(src, { this: { start_date: "2026-11-01", end_date: "2026-11-11" } }), true);
  assert.equal(evb(src, { this: { start_date: "2026-11-01", end_date: "2026-10-31" } }), false);
  assert.equal(evb(src, { this: { start_date: "2026-11-01" } }), true, "缺属性当 null");
});

test("old：预算调整超过 20%", () => {
  const src = "abs(daily_budget - old.daily_budget) / old.daily_budget > 0.2";
  assert.equal(evb(src, { this: { daily_budget: 130 }, old: { daily_budget: 100 } }), true);
  assert.equal(evb(src, { this: { daily_budget: 115 }, old: { daily_budget: 100 } }), false);
  assert.equal(evb(src, { this: { daily_budget: 80 }, old: { daily_budget: 100 } }), false, "正好 20% 不算超过");
  assert.equal(evb(src, { this: { daily_budget: 79 }, old: { daily_budget: 100 } }), true);
  assert.equal(evb(src, { this: { daily_budget: 130 } }), false, "新建时没有 old：null 参与运算为 null，比较为假");
  assert.equal(evb(src, { this: { daily_budget: 130 }, old: { daily_budget: 0 } }), false, "除数为 0 → null");
});

test("一跳聚合：count / sum / exists / min / max 与条件", () => {
  const links: Record<string, Record<string, unknown>[]> = {
    initiative_campaigns: [
      { platform: "meta", spend: 10, status: "active" },
      { platform: "google_ads", spend: 5, status: "paused" },
      { platform: "meta", spend: null, status: "active" },
    ],
    budgets: [{ amount: 300 }, { amount: 200 }],
    person: [],
  };
  const env: Partial<ExprEnv> = { this: { budget_cap: 600, start_date: "2026-11-01", min_spend: 6 }, link: (n) => links[n] ?? [] };
  assert.equal(ev("count(link.initiative_campaigns)", env), 3);
  assert.equal(evb("count(link.initiative_campaigns) <= 50", env), true);
  assert.equal(evb("sum(link.budgets, amount) <= budget_cap", env), true);
  assert.equal(ev("sum(link.budgets, amount)", env), 500);
  assert.equal(evb("exists(link.person)", env), false);
  assert.equal(ev("count(link.initiative_campaigns, platform == 'meta')", env), 2);
  assert.equal(ev("sum(link.initiative_campaigns, spend, status == 'active')", env), 10);
  assert.equal(ev("min(link.initiative_campaigns, spend)", env), 5);
  assert.equal(ev("max(link.initiative_campaigns, platform)", env), "meta");
  assert.equal(ev("min(link.person, amount)", env), null, "没有对端 → null");
  assert.equal(ev("sum(link.person, amount)", env), 0, "sum 没有对端 → 0");
  assert.equal(ev("count(link.initiative_campaigns, spend > this.min_spend)", env), 1, "条件里 this.x 指当前对象");
  assert.equal(evb("start_date != null && count(link.initiative_campaigns) > 0", env), true, "状态守卫");
});

test("度量过滤与动作条件", () => {
  const f = "status != 'refunded' && test == false";
  assert.equal(evb(f, { this: { status: "paid", test: false } }), true);
  assert.equal(evb(f, { this: { status: "refunded", test: false } }), false);
  assert.equal(evb(f, { this: { status: "paid", test: true } }), false);
  assert.equal(evb(f, { this: { status: "paid" } }), false, "test 缺失（null）不等于 false");
  assert.equal(evb("first_order_date != null", { this: { first_order_date: "2026-01-01" } }), true);
  assert.equal(evb("status == 'active'", { this: { status: "active" } }), true);
  const approval = "abs(params.daily_budget - object.daily_budget) / object.daily_budget > 0.2";
  assert.equal(evb(approval, { params: { daily_budget: 200 }, object: { daily_budget: 100 } }), true);
  assert.equal(evb("object.platform == 'meta'", { object: { platform: "meta" } }), true);
});

test("函数、in、优先级、null 规则", () => {
  assert.equal(ev("1 + 2 * 3"), 7);
  assert.equal(ev("(1 + 2) * 3"), 9);
  assert.equal(ev("-2 * 3"), -6);
  assert.equal(ev("7 / 2"), 3.5);
  assert.equal(ev("1 / 0"), null);
  assert.equal(ev("!true || true && false"), false);
  assert.equal(ev("len('日本語')"), 3);
  assert.equal(ev("len(tags)", { this: { tags: ["a", "b"] } }), 2);
  assert.equal(ev("lower('AbC')"), "abc");
  assert.equal(ev("contains(name, '双11')", { this: { name: "2026-双11-meta" } }), true);
  assert.equal(ev("contains(tags, 'vip')", { this: { tags: ["vip"] } }), true);
  assert.equal(ev("contains(name, 'x')", { this: {} }), false);
  assert.equal(ev("startsWith(name, '2026-')", { this: { name: "2026-1111" } }), true);
  assert.equal(ev("daysBetween('2026-11-01', '2026-11-11')"), 10);
  assert.equal(ev("daysBetween(a, '2026-11-11')", { this: {} }), null);
  assert.equal(ev("coalesce(a, b, 3)", { this: { b: 2 } }), 2);
  assert.equal(ev("status in ['active', 'paused']", { this: { status: "paused" } }), true);
  assert.equal(ev("status in ['active']", { this: {} }), false);
  assert.equal(ev("x in []", { this: { x: 1 } }), false);
  assert.equal(ev("a == b", { this: {} }), true, "null == null");
  assert.equal(ev("a != 1", { this: {} }), true);
  assert.equal(ev("a < 1", { this: {} }), false);
  assert.equal(ev("!(a < 1)", { this: {} }), true);
  assert.equal(ev("'a\\'b' == \"a'b\""), true);
  // now / today 用调用方的时刻与时区
  const now = Date.UTC(2026, 10, 10, 18, 0, 0); // UTC 11-10 18:00 = 上海 11-11 02:00
  assert.equal(ev("today()", { now, timezone: "Asia/Shanghai" }), "2026-11-11");
  assert.equal(ev("today()", { now }), "2026-11-10");
  assert.equal(ev("now()", { now }), "2026-11-10T18:00:00.000Z");
  assert.equal(evb("start_date <= today()", { this: { start_date: "2026-11-11" }, now, timezone: "Asia/Shanghai" }), true);
  // 属性名碰上原型键也不会取到函数
  assert.equal(ev("constructor", { this: {} }), null);
});

test("exprRefs：引用分析", () => {
  const r = exprRefs(parseExpr("a > old.b && params.c == object.d && count(link.l, e > this.f) > 0"));
  assert.deepEqual(r, { props: ["a", "f"], old: ["b"], params: ["c"], object: ["d"], links: ["l"] });
});

// ---------------------------------------------------------------- 非法输入

test("非法输入：带位置的错误", () => {
  throwsExpr("campaign.platform == 'meta'", /不能跨两跳/, 9);
  throwsExpr("old.a.b > 1", /不能跨两跳/);
  throwsExpr("count(link.a, count(link.b) > 0) > 0", /不能跨两跳/);
  throwsExpr("foo(1)", /不认识的函数「foo」/, 1);
  throwsExpr("link.a > 1", /只能写在 count/);
  throwsExpr("a = 1", /比较相等要写 ==/, 3);
  throwsExpr("a & b", /&&/);
  throwsExpr("'abc", /字符串没有结束引号/, 1);
  throwsExpr("a >", /没写完/);
  throwsExpr("a b", /多出来「b」/, 3);
  throwsExpr("len(a, b)", /参数个数不对/);
  throwsExpr("sum(link.a) > 0", /sum 要写成/);
  throwsExpr("count(a) > 0", /第一个参数要是 link/);
  throwsExpr("a $ b", /不认识的符号「\$」/);
  throwsExpr("[1, 2]", /列表只能写在 in 后面/);
  throwsExpr("   ", /空的/);
  assert.throws(() => parseExpr("a".repeat(EXPR_MAX_LENGTH + 1)), /太长/);
  assert.throws(() => parseExpr(Array.from({ length: 120 }, (_, i) => `a${i}`).join(" + ")), /太复杂/);
  // 1000 字符以内、200 节点以内可以
  assert.doesNotThrow(() => parseExpr(Array.from({ length: 90 }, (_, i) => `a${i}`).join(" + ")));
});

test("checkExpr：引用与类型", () => {
  const scope: ExprScope = {
    props: { start_date: "date", end_date: "date", daily_budget: "currency", status: "single_select", tags: "multi_select", test: "boolean" },
    links: { budgets: { amount: "number", note: "text" } },
  };
  const msgs = (src: string, s: ExprScope = scope, expect?: "boolean") => lintExpr(src, s, expect).map((i) => i.message);
  assert.deepEqual(msgs("end_date == null || end_date >= start_date", scope, "boolean"), []);
  assert.deepEqual(msgs("sum(link.budgets, amount) <= daily_budget", scope, "boolean"), []);
  assert.deepEqual(msgs("_oid != null && _createdAt > 0", scope, "boolean"), [], "系统属性自动可用");
  assert.match(msgs("nope > 1")[0], /没有属性「\{name\}」/);
  assert.match(msgs("old.daily_budget > 1")[0], /不能用 old/);
  assert.deepEqual(msgs("old.daily_budget > 1", { ...scope, old: true }), []);
  assert.match(msgs("params.x > 1")[0], /不能用 \{root\}/);
  assert.deepEqual(msgs("params.x > 1", { ...scope, params: "any" }), []);
  assert.match(msgs("params.x > 1", { ...scope, params: { y: "number" } })[0], /\{root\} 里没有/);
  assert.match(msgs("count(link.nope) > 1")[0], /没有关系「\{name\}」/);
  assert.match(msgs("sum(link.budgets, note) > 1")[0], /这里要是/);
  assert.match(msgs("count(link.budgets, nope == 1) > 1")[0], /关系对端没有属性/);
  assert.match(msgs("status > 1")[0], /不能比较/);
  assert.match(msgs("daily_budget + status > 1")[0], /这里要是/);
  assert.match(msgs("tags == 'a'")[0], /多选和 JSON 只能和 null 比较/);
  assert.match(msgs("daily_budget", scope, "boolean")[0], /结果要是/);
  assert.match(msgs("count(link.budgets) > 0", { props: {} })[0], /这里不能用/);
  assert.match(msgs("a > 1 &&")[0], /没写完/, "解析错误也走 issue");
  const issue = checkExpr(parseExpr("1 > 0 && nope"), scope)[0];
  assert.equal(issue.pos, 9);
  assert.equal(issue.params?.pos, 10);
});

test("checkRegex：RE2 子集", () => {
  assert.equal(checkRegex("^(\\d{4})-meta$"), null);
  assert.equal(checkRegex("utm_campaign=([^&]+)"), null);
  assert.match(checkRegex("(a)\\1")!.message, /反向引用/);
  assert.match(checkRegex("(?<n>a)\\k<n>")!.message, /反向引用/);
  assert.match(checkRegex("(?=a)b")!.message, /前瞻或回看/);
  assert.match(checkRegex("(?<!a)b")!.message, /前瞻或回看/);
  assert.match(checkRegex("(a+)+$")!.message, /嵌套量词/);
  assert.match(checkRegex("(\\d{2,})*")!.message, /嵌套量词/);
  assert.match(checkRegex("x".repeat(201))!.message, /太长/);
  assert.match(checkRegex("(abc")!.message, /写得不对/);
});

// ---------------------------------------------------------------- SQL 编译快照

class FakeSql implements SqlBuilder {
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

const PROPS = [
  { name: "name", type: "text", slot: "t1" },
  { name: "status", type: "single_select" },
  { name: "daily_budget", type: "currency", slot: "n1" },
  { name: "spend", type: "number" },
  { name: "test", type: "boolean" },
  { name: "start_date", type: "date", slot: "d1" },
  { name: "end_date", type: "date" },
  { name: "tags", type: "multi_select" },
];
function compile(d: Dialect, src: string) {
  const s = new FakeSql(d);
  const target = objectSqlTarget(s, {
    alias: "o",
    properties: PROPS,
    links: { budgets: { link: "initiative_budgets", dir: "out", properties: [{ name: "amount", type: "number", slot: "n1" }] } },
    now: Date.UTC(2026, 10, 10, 18),
    timezone: "Asia/Shanghai",
  });
  return { sql: compileExprSql(parseExpr(src), s, target), params: s.params };
}

test("SQL 快照：日期验证规则（三种数据库）", () => {
  const src = "end_date == null || end_date >= start_date";
  assert.deepEqual(compile("sqlite", src), {
    sql: `((json_extract(o."value", '$."end_date"') IS NULL) OR COALESCE(json_extract(o."value", '$."end_date"') >= json_extract(o."value", '$."start_date"'), FALSE))`,
    params: [],
  });
  assert.deepEqual(compile("postgres", src), {
    sql: `((((o."value"::jsonb ->> 'end_date') COLLATE "C") IS NULL) OR COALESCE(((o."value"::jsonb ->> 'end_date') COLLATE "C") >= ((o."value"::jsonb ->> 'start_date') COLLATE "C"), FALSE))`,
    params: [],
  });
  assert.deepEqual(compile("mysql", src), {
    sql: "(((JSON_UNQUOTE(NULLIF(JSON_EXTRACT(o.`value`, '$.\"end_date\"'), CAST('null' AS JSON))) COLLATE utf8mb4_bin) IS NULL) OR COALESCE((JSON_UNQUOTE(NULLIF(JSON_EXTRACT(o.`value`, '$.\"end_date\"'), CAST('null' AS JSON))) COLLATE utf8mb4_bin) >= (JSON_UNQUOTE(NULLIF(JSON_EXTRACT(o.`value`, '$.\"start_date\"'), CAST('null' AS JSON))) COLLATE utf8mb4_bin), FALSE))",
    params: [],
  });
});

test("SQL 快照：过滤、槽位、参数顺序", () => {
  const src = "status != 'refunded' && test == false && daily_budget / spend > 0.5 && name in ['a', 'b']";
  const sq = compile("sqlite", src);
  assert.equal(
    sq.sql,
    `((((NOT (json_extract(o."value", '$."status"') IS ?)) AND (json_extract(o."value", '$."test"') IS 0)) AND COALESCE((o."n1" * 1.0 / NULLIF(json_extract(o."value", '$."spend"'), 0)) > 0.5, FALSE)) AND COALESCE(o."t1" IN (?, ?), FALSE))`,
  );
  assert.deepEqual(sq.params, ["refunded", "a", "b"]);
  const pg = compile("postgres", src);
  assert.equal(
    pg.sql,
    `((((NOT (((o."value"::jsonb ->> 'status') COLLATE "C") IS NOT DISTINCT FROM CAST($1 AS TEXT))) AND ((CASE (o."value"::jsonb ->> 'test') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END) IS NOT DISTINCT FROM 0)) AND COALESCE((o."n1" * 1.0 / NULLIF(((o."value"::jsonb ->> 'spend')::double precision), 0)) > 0.5, FALSE)) AND COALESCE(o."t1" IN (CAST($2 AS TEXT), CAST($3 AS TEXT)), FALSE))`,
  );
  const my = compile("mysql", src);
  assert.equal(
    my.sql,
    "((((NOT ((JSON_UNQUOTE(NULLIF(JSON_EXTRACT(o.`value`, '$.\"status\"'), CAST('null' AS JSON))) COLLATE utf8mb4_bin) <=> ?)) AND ((CASE JSON_VALUE(o.`value`, '$.\"test\"') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END) <=> 0)) AND COALESCE((o.`n1` * 1.0 / NULLIF(JSON_VALUE(o.`value`, '$.\"spend\"' RETURNING DOUBLE), 0)) > 0.5, FALSE)) AND COALESCE(o.`t1` IN (?, ?), FALSE))",
  );
  // mysql 的 LOCATE 把第二个参数放前面：参数按 SQL 里出现的顺序登记
  const loc = compile("mysql", "contains(name, 'x') && status == 'y'");
  assert.equal(loc.sql, "(COALESCE(LOCATE(?, o.`t1`) > 0, FALSE) AND ((JSON_UNQUOTE(NULLIF(JSON_EXTRACT(o.`value`, '$.\"status\"'), CAST('null' AS JSON))) COLLATE utf8mb4_bin) <=> ?))");
  assert.deepEqual(loc.params, ["x", "y"]);
});

test("SQL 快照：一跳聚合编成相关子查询", () => {
  // LEFT JOIN：没有存储行的 live 对端也计入（与写入时的 JS 求值一致）
  const sq = compile("sqlite", "sum(link.budgets, amount, amount > this.spend) <= daily_budget");
  assert.equal(
    sq.sql,
    `COALESCE((SELECT COALESCE(SUM(oo1."n1"), 0) FROM "onto_links" ol1 LEFT JOIN "onto_objects" oo1 ON oo1."id" = ol1."toId" WHERE ol1."workspaceId" = o."workspaceId" AND ol1."link" = ? AND ol1."fromId" = o."id" AND ol1."deletedAt" IS NULL AND (oo1."id" IS NULL OR oo1."deletedAt" IS NULL) AND COALESCE(oo1."n1" > json_extract(o."value", '$."spend"'), FALSE)) <= o."n1", FALSE)`,
  );
  assert.deepEqual(sq.params, ["initiative_budgets"]);
  const pg = compile("postgres", "exists(link.budgets)");
  assert.equal(
    pg.sql,
    `EXISTS (SELECT 1 FROM "onto_links" ol1 LEFT JOIN "onto_objects" oo1 ON oo1."id" = ol1."toId" WHERE ol1."workspaceId" = o."workspaceId" AND ol1."link" = CAST($1 AS TEXT) AND ol1."fromId" = o."id" AND ol1."deletedAt" IS NULL AND (oo1."id" IS NULL OR oo1."deletedAt" IS NULL))`,
  );
});

test("SQL 编译：today() 用调用方时区；old / params 不能进 SQL；非真假结果报错", () => {
  const t = compile("sqlite", "start_date <= today()");
  assert.deepEqual(t.params, ["2026-11-11"]);
  assert.throws(() => compile("sqlite", "old.spend > 1"), said(/不能用 old/));
  assert.throws(() => compile("sqlite", "params.x > 1"), said(/不能用 params/));
  assert.throws(() => compile("sqlite", "spend + 1"), /这里要是真假/);
  assert.throws(() => compile("sqlite", "nope > 1"), /没有属性/);
  assert.throws(() => compile("sqlite", "count(link.nope) > 1"), /没有关系/);
});

// ---------------------------------------------------------------- 映射取值

test("map-expr：Meta action_values 用 find，Google cost_micros 用 scale", () => {
  const meta = {
    campaign_id: "120",
    spend: "12.34",
    action_values: [
      { action_type: "link_click", value: "1" },
      { action_type: "offsite_conversion.fb_pixel_purchase", value: "456.70" },
    ],
  };
  const m = {
    platform: { const: "meta" },
    campaign_id: "/campaign_id",
    spend: { path: "/spend", scale: 1 },
    conversion_value: { path: "/action_values", find: { where: { action_type: "{{setting.meta_purchase_action}}" }, path: "/value" }, scale: 1, default: 0 },
  } as const;
  const r = applyMap(meta, m, { setting: { meta_purchase_action: "offsite_conversion.fb_pixel_purchase" } });
  assert.deepEqual(r, { value: { platform: "meta", campaign_id: "120", spend: 12.34, conversion_value: 456.7 }, errors: [] });
  // 找不到 → default
  assert.equal(applyMapExpr({ action_values: [] }, m.conversion_value, { setting: { meta_purchase_action: "x" } }), 0);
  // find 的 where 也可以用指针
  assert.equal(applyMapExpr({ a: [{ k: { t: "x" }, v: 1 }] }, { path: "/a", find: { where: { "/k/t": "x" }, path: "/v" } }), 1);

  const google = { campaign: { id: "987" }, metrics: { costMicros: "1230000" }, segments: { date: "2026-11-11" } };
  assert.equal(applyMapExpr(google, { path: "/metrics/costMicros", scale: 1e-6 }), 1.23);
  assert.equal(applyMapExpr(google, "/segments/date"), "2026-11-11");
  assert.equal(applyMapExpr(google, "/nope"), null);
});

test("map-expr：regex / split / trim / lower / parseDate / 错误", () => {
  assert.equal(applyMapExpr({ n: "2026-1111-Meta" }, { path: "/n", regex: "^(\\d{4}-\\d{4})" }), "2026-1111");
  assert.equal(applyMapExpr({ n: "a|B |c" }, { path: "/n", split: { sep: "|", index: 1 }, trim: true, lower: true }), "b");
  assert.equal(applyMapExpr({ n: "a|b|c" }, { path: "/n", split: { sep: "|", index: -1 } }), "c");
  assert.equal(applyMapExpr({ d: "20261111" }, { path: "/d", parseDate: "ymd" }), "2026-11-11");
  assert.equal(applyMapExpr({ d: 1_700_000_000 }, { path: "/d", parseDate: "unix_s" }), "2023-11-14T22:13:20.000Z");
  assert.equal(applyMapExpr({ d: "1700000000000" }, { path: "/d", parseDate: "unix_ms" }), "2023-11-14T22:13:20.000Z");
  assert.equal(applyMapExpr({ d: "2026-11-11T08:00:00+08:00" }, { path: "/d", parseDate: "iso" }), "2026-11-11T00:00:00.000Z");
  assert.equal(applyMapExpr({ d: "2026-11-11" }, { path: "/d", parseDate: "iso" }), "2026-11-11");
  assert.equal(applyMapExpr({ s: "ACTIVE" }, { path: "/s", lower: true }), "active");
  const r = applyMap({ a: "abc", d: "11/11/2026" }, { a: { path: "/a", scale: 0.01 }, d: { path: "/d", parseDate: "iso" }, ok: { const: 1 } });
  assert.deepEqual(r.value, { a: null, d: null, ok: 1 });
  assert.deepEqual(r.errors.map((e) => e.property), ["a", "d"]);
  assert.match(r.errors[0].message, /不是数字/);
  // 不合法的正则不执行
  assert.throws(() => applyMapExpr({ n: "aaaa" }, { path: "/n", regex: "(a+)+$" }), /嵌套量词/);
});

test("JSON Pointer：取值、转义、写入", () => {
  const doc = { "a/b": { "m~n": [10, 20] }, data: { orders: { pageInfo: { endCursor: "c1" } } } };
  assert.equal(getPointer(doc, "/a~1b/m~0n/1"), 20);
  assert.equal(getPointer(doc, "/data/orders/pageInfo/endCursor"), "c1");
  assert.equal(getPointer(doc, "/a~1b/m~0n/x"), undefined);
  assert.equal(getPointer(doc, ""), doc);
  const input = { query: "q", variables: { first: 50 } };
  const next = setPointer(input, "/variables/after", "c1");
  assert.deepEqual(next, { query: "q", variables: { first: 50, after: "c1" } });
  assert.deepEqual(input, { query: "q", variables: { first: 50 } }, "不改原对象");
  assert.deepEqual(setPointer({}, "/after", "x"), { after: "x" });
  assert.throws(() => getPointer(doc, "data"), /JSON Pointer/);
  assert.throws(() => setPointer({}, "/__proto__/x", 1), /JSON Pointer/);
});

test("checkMapExpr：定义校验", () => {
  assert.deepEqual(checkMapExpr("/id"), []);
  assert.deepEqual(checkMapExpr({ const: 1 }), []);
  assert.deepEqual(checkMapExpr({ path: "/a", find: { where: { k: "{{setting.x}}" }, path: "/v" }, scale: 0.01 }), []);
  assert.match(checkMapExpr("id")[0].message, /JSON Pointer/);
  assert.match(checkMapExpr({ path: "/a", regex: "(?=x)" })[0].message, /前瞻/);
  assert.match(checkMapExpr({ path: "/a", scale: 0 })[0].message, /scale/);
  assert.match(checkMapExpr({ path: "/a", find: { where: { k: "{{params.x}}" }, path: "/v" } })[0].message, /模板变量/);
  assert.match(checkMapExpr(42)[0].message, /取值要写成/);
});

// ---------------------------------------------------------------- 模板

test("renderInput：变量、保留类型、缺值", () => {
  const input = {
    ad_account_id: "act_{{setting.meta_account_id}}",
    time_range: '{"since":"{{range.from}}","until":"{{ range.to }}"}',
    limit: "{{page.size}}",
    nested: [{ q: "{{params.q}}" }],
    fixed: 1,
  };
  const out = renderInput(input, { setting: { meta_account_id: "123" }, range: { from: "2026-11-01", to: "2026-11-11" }, page: { size: 500 }, params: { q: "x" } });
  assert.deepEqual(out, { ad_account_id: "act_123", time_range: '{"since":"2026-11-01","until":"2026-11-11"}', limit: 500, nested: [{ q: "x" }], fixed: 1 });
  assert.throws(() => renderInput(input, { range: { from: "a", to: "b" }, page: { size: 1 }, params: { q: "x" } }), said(/「setting.meta_account_id」没有值/));
  assert.throws(() => renderInput({ x: "{{secret.token}}" }, {}), /不认识的模板变量/);
  assert.equal(renderInput({ v: "{{value}}" }, { value: 3 }).v, 3);
  assert.deepEqual(templateVars(input), ["setting.meta_account_id", "range.from", "range.to", "page.size", "params.q"]);
  assert.deepEqual(checkTemplate(input), []);
  assert.match(checkTemplate({ a: "{{range.start}}" })[0].message, /不认识的模板变量/);
  assert.match(checkTemplate({ a: "{{setting.x" })[0].message, /模板写得不对/);
});

// ---------------------------------------------------------------- 分群用的四个函数（P1 计划 §A.1，N1）

test("分群函数：metric() / daysInRow() / me() 的解析与元数", () => {
  const m = parseExpr("metric('roas', 'last_7_days') > 3");
  assert.equal(m.k, "bin");
  assert.deepEqual((m as any).l.fn, "metric");
  parseExpr("metric('spend') > 10000");
  parseExpr("daysInRow('roas', '<', 1.5) >= 3");
  parseExpr("me() == 'u1'");
  throwsExpr("metric() > 1", /metric 的参数个数不对/);
  throwsExpr("metric('a', 'last_7_days', 1) > 1", /metric 的参数个数不对/);
  throwsExpr("daysInRow('roas', '<') > 1", /daysInRow 的参数个数不对/);
  throwsExpr("me(1) == 'x'", /me 的参数个数不对/);
});

const SEG: ExprScope = { props: { status: "single_select", budget: "currency", owner_id: "user" }, links: { initiative_campaigns: { name: "text" } }, metrics: ["roas", "spend"], me: true, owner: true };

test("分群函数：类型检查（只在分群作用域里能用，参数要是字面量）", () => {
  assert.deepEqual(lintExpr("metric('roas', 'last_7_days') > 3 && metric('spend') > 10000", SEG, "boolean"), []);
  assert.deepEqual(lintExpr("status == 'active' && daysInRow('roas', '<', 1.5) >= 3", SEG, "boolean"), []);
  assert.deepEqual(lintExpr("owner == me()", SEG, "boolean"), []);
  assert.deepEqual(lintExpr("budget > 0 && metric('spend', 'this_month') >= 0.8 * budget", SEG, "boolean"), []);
  const say = (src: string, s: ExprScope = SEG) => lintExpr(src, s, "boolean").map((i) => interpolate(i.message, i.params)).join("\n");
  // 别的地方（验证规则、过滤）不能用
  assert.match(say("metric('roas') > 1", { props: {} }), /这里不能用 metric\(\)/);
  assert.match(say("daysInRow('roas', '<', 1) > 1", { props: {} }), /这里不能用 daysInRow\(\)/);
  assert.match(say("me() == 'x'", { props: {} }), /这里不能用 me\(\)/);
  assert.match(say("owner == 'x'", { props: {} }), /没有属性「owner」/);
  // 指标名要存在、期间要是预设、比较符与阈值要是字面量
  assert.match(say("metric('nope') > 1"), /没有指标「nope」/);
  assert.match(say("metric(status) > 1"), /metric 的第 1 个参数要写成带引号的名字/);
  assert.match(say("metric('roas', 'last_three_days') > 1"), /期间「last_three_days」不认识/);
  assert.equal(say("metric('roas', 'last_3_days') > 1"), "", "last_N_days 认得（走查 12 N5）");
  assert.match(say("daysInRow('roas', '==', 1) > 1"), /daysInRow 的比较要写 <、<=、> 或 >=/);
  assert.match(say("daysInRow('roas', '<', budget) > 1"), /daysInRow 的第 3 个参数要写数字/);
  // 聚合里不能用
  assert.match(say("exists(link.initiative_campaigns, metric('roas') > 1)"), /关系对端不能用 metric\(\)/);
  // 类型：metric 是数字
  assert.match(say("metric('roas') == 'x'"), /数字和文本不能比较/);
});

test("分群函数：求值（预取的指标值、连续天数、当前用户）", () => {
  const env: Partial<ExprEnv> = {
    this: { status: "active", budget: 100, owner: "u1" },
    userId: "u1",
    metric: (name, period) => (name === "roas" ? (period === "last_7_days" || period === null ? 3.5 : 1) : name === "spend" ? 85 : null),
    daysInRow: (name, op, value) => (name === "roas" && op === "<" && value === 1.5 ? 4 : 0),
  };
  assert.equal(evb("metric('roas') > 3", env), true);
  assert.equal(evb("metric('roas', 'last_30_days') > 3", env), false);
  assert.equal(evb("metric('spend', 'this_month') >= 0.8 * budget", env), true);
  assert.equal(evb("daysInRow('roas', '<', 1.5) >= 3", env), true);
  assert.equal(evb("daysInRow('roas', '<', 2) >= 3", env), false);
  assert.equal(evb("owner == me()", env), true);
  assert.equal(evb("owner == me()", { ...env, userId: "u2" }), false);
  // 没有预取时：metric 是 null（比较为假），daysInRow 是 0，me() 是 null
  assert.equal(ev("metric('roas')"), null);
  assert.equal(ev("daysInRow('roas', '<', 1)"), 0);
  assert.equal(ev("me()"), null);
});

test("分群函数：exprCalls 列出用到的指标调用（预取用）", async () => {
  const { exprCalls } = await import("../shared/ontology/expr.ts");
  const e = parseExpr("metric('roas', 'last_7_days') > 3 && metric('spend') > 1 && daysInRow('roas', '<', 1.5) >= 3 && owner == me()");
  assert.deepEqual(exprCalls(e), {
    metrics: [
      { name: "roas", period: "last_7_days" },
      { name: "spend", period: null },
    ],
    daysInRow: [{ name: "roas", op: "<", value: 1.5 }],
    me: true,
    owner: true,
  });
});

test("SQL 编译：me() 编成参数；metric() / daysInRow() 不能下推", () => {
  const s = new FakeSql("postgres");
  const target = { ...objectSqlTarget(s, { alias: "o", properties: [{ name: "owner_id", type: "user", slot: "t1" }] }), userId: "u_9" };
  assert.equal(compileExprSql(parseExpr("owner_id == me()"), s, target), `(o."t1" IS NOT DISTINCT FROM CAST($1 AS TEXT))`);
  assert.deepEqual(s.params, ["u_9"]);
  assert.throws(() => compile("sqlite", "metric('roas') > 1"), said(/metric\(\) 要先算指标，不能下推到数据库/));
  assert.throws(() => compile("sqlite", "daysInRow('roas', '<', 1) > 1"), said(/daysInRow\(\) 要先算指标，不能下推到数据库/));
  assert.throws(() => compile("sqlite", "me() == 'x'"), said(/不知道当前用户/));
});
