// 复测 P1-5：「上周 ROAS 最差的 3 个活动」
// - 3 个活动 ROAS 都是 0，没说有多少个并列 0；名次不按花费排（第 2 名花费 105、第 3 名 112）→ 排名给并列信息、同值按量从大到小；
// - 「上周」按最近 7 天（10/7–10/13）算 → 按自然周（按本体的一周起始日，默认周一）；「最近 7 天」仍是滚动 7 天。
import test from "node:test";
import assert from "node:assert/strict";
import { rankRows } from "../server/ontology/metrics.ts";
import { resolvePeriod } from "../shared/ontology/time.ts";
import { fetchDeclaredErrors } from "../server/ontology/fetch-declared.ts";

test("rankRows：截断处有并列时给出 ties（一共几个、列了几个、从第几名起）；同值按分母（花费）从大到小", () => {
  const rows = [
    { group: { c: "a" }, value: 0, numerator: 0, denominator: 105.41 },
    { group: { c: "b" }, value: 0, numerator: 0, denominator: 137.22 },
    { group: { c: "c" }, value: 0, numerator: 0, denominator: 111.96 },
    { group: { c: "d" }, value: 0, numerator: 0, denominator: 20 },
    { group: { c: "e" }, value: 1.5, numerator: 30, denominator: 20 },
    { group: { c: "f" }, value: null, numerator: 0, denominator: 0 },
  ];
  const r = rankRows(rows as never, { order: "asc", limit: 3 });
  assert.deepEqual(r.rows.map((x) => x.group.c), ["b", "c", "a"], "同是 0：花费 137 > 112 > 105");
  assert.deepEqual(r.ties, { value: 0, total: 4, shown: 3, firstRank: 1 });
  // 没有并列溢出时不给
  assert.equal(rankRows(rows as never, { order: "asc", limit: 4 }).ties, undefined);
  assert.equal(rankRows(rows as never, { order: "desc", limit: 1 }).ties, undefined);
  // 并列从中间开始：第 2 名起都是 0
  const mid = rankRows([{ group: { c: "x" }, value: -1, denominator: 5 }, ...rows] as never, { order: "asc", limit: 2 });
  assert.deepEqual(mid.ties, { value: 0, total: 4, shown: 1, firstRank: 2 });
});

test("resolvePeriod：上周 = 上一个自然周（默认周一起，可设周日起）；最近 7 天是滚动的；按时区算今天", () => {
  const now = Date.parse("2026-10-14T03:00:00Z"); // 上海 10/14 周三 11:00
  assert.deepEqual(resolvePeriod("last_week", "Asia/Shanghai", now), { from: "2026-10-05", to: "2026-10-11" });
  assert.deepEqual(resolvePeriod("last_week", "Asia/Shanghai", now, { weekStart: "sunday" }), { from: "2026-10-04", to: "2026-10-10" });
  assert.deepEqual(resolvePeriod("this_week", "Asia/Shanghai", now, { weekStart: "sunday" }), { from: "2026-10-11", to: "2026-10-14" });
  assert.deepEqual(resolvePeriod("last_7_days", "Asia/Shanghai", now), { from: "2026-10-07", to: "2026-10-13" });
  // 周日当天：周一起的「本周」从 6 天前开始，周日起的「本周」就是今天
  const sunday = Date.parse("2026-10-18T03:00:00Z");
  assert.deepEqual(resolvePeriod("this_week", "Asia/Shanghai", sunday), { from: "2026-10-12", to: "2026-10-18" });
  assert.deepEqual(resolvePeriod("this_week", "Asia/Shanghai", sunday, { weekStart: "sunday" }), { from: "2026-10-18", to: "2026-10-18" });
  // 时区：UTC 10/13 20:00 在上海已是 10/14
  assert.deepEqual(resolvePeriod("last_week", "UTC", Date.parse("2026-10-11T20:00:00Z")), { from: "2026-09-28", to: "2026-10-04" });
  assert.deepEqual(resolvePeriod("last_week", "Asia/Shanghai", Date.parse("2026-10-11T20:00:00Z")), { from: "2026-10-05", to: "2026-10-11" });
});

test("「上周」：模型声明 periodKind（calendar）就要传 last_week，传了 last_7_days 退回；不再从原话里认「上周」（审计 #59）", () => {
  assert.equal(fetchDeclaredErrors({ period: "last_7_days", periodKind: "calendar" })[0]?.code, "mismatch");
  assert.deepEqual(fetchDeclaredErrors({ period: "last_week", periodKind: "calendar" }), []);
  assert.deepEqual(fetchDeclaredErrors({ period: "last_7_days", periodKind: "rolling" }), []);
});

