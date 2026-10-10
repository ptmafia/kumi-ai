// live 模式与指标计算用到的纯函数（计划 M1-6）：日期范围与预设、按时区分桶（跨 DST）、日期切块、
// 内存里的 where 过滤、个人信息打码、来源标签。
import test from "node:test";
import assert from "node:assert/strict";
import { addDays, bucketOf, chunkRange, inRange, localDate, previousPeriod, resolvePeriod, rangeDays } from "../shared/ontology/time.ts";
import { matchWhere, whereConditions } from "../shared/ontology/where.ts";
import { maskPii, maskRecord } from "../shared/ontology/pii.ts";
import { liveSourceLabel, metricSourceLabel, platformLabel } from "../shared/ontology/labels.ts";
import type { PropertyDef } from "../shared/ontology/types.ts";

test("日期：加减天、天数、切块（每块 ≤ N 天，最后一块到结束日）", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(rangeDays({ from: "2026-11-01", to: "2026-11-11" }), 11);
  assert.deepEqual(chunkRange({ from: "2026-11-01", to: "2026-11-11" }, 7), [
    { from: "2026-11-01", to: "2026-11-07" },
    { from: "2026-11-08", to: "2026-11-11" },
  ]);
  assert.deepEqual(chunkRange({ from: "2026-11-01", to: "2026-11-03" }, 7), [{ from: "2026-11-01", to: "2026-11-03" }]);
  assert.equal(inRange("2026-11-11", { from: "2026-11-01", to: "2026-11-11" }), true);
  assert.equal(inRange("2026-11-12", { from: "2026-11-01", to: "2026-11-11" }), false);
});

test("期间：显式日期与预设按指标时区算；上一期同样长度、紧挨着之前；不合法的 400", () => {
  // 2026-10-10 01:00 UTC = 上海 10-10 09:00、洛杉矶 10-09 18:00
  const now = Date.UTC(2026, 9, 10, 1, 0);
  assert.deepEqual(resolvePeriod("yesterday", "Asia/Shanghai", now), { from: "2026-10-09", to: "2026-10-09" });
  assert.deepEqual(resolvePeriod("yesterday", "America/Los_Angeles", now), { from: "2026-10-08", to: "2026-10-08" });
  assert.deepEqual(resolvePeriod("last_7_days", "Asia/Shanghai", now), { from: "2026-10-03", to: "2026-10-09" });
  assert.deepEqual(resolvePeriod("this_month", "Asia/Shanghai", now), { from: "2026-10-01", to: "2026-10-10" });
  assert.deepEqual(resolvePeriod("last_month", "Asia/Shanghai", now), { from: "2026-09-01", to: "2026-09-30" });
  assert.deepEqual(resolvePeriod({ from: "2026-11-01", to: "2026-11-11" }, "UTC", now), { from: "2026-11-01", to: "2026-11-11" });
  assert.deepEqual(previousPeriod({ from: "2026-11-01", to: "2026-11-11" }), { from: "2026-10-21", to: "2026-10-31" });
  assert.throws(() => resolvePeriod({ from: "2026-11-11", to: "2026-11-01" }, "UTC", now), /开始日期/);
  assert.throws(() => resolvePeriod({ from: "2026-13-01", to: "2026-13-02" }, "UTC", now), /日期/);
  assert.throws(() => resolvePeriod("someday" as never, "UTC", now), /期间/);
  assert.throws(() => resolvePeriod({ from: "2020-01-01", to: "2026-01-01" }, "UTC", now), /最多/);
});

test("分桶：日期原样、时间按时区换成当地日期（跨 DST 也对）；周从周一开始、月取 YYYY-MM", () => {
  assert.equal(localDate("2026-11-01", "America/New_York"), "2026-11-01");
  // 纽约 2026-11-01 02:00 夏令时结束：前后两个时刻各差 24 小时，都落在当地 11-01
  assert.equal(localDate("2026-11-01T04:30:00Z", "America/New_York"), "2026-11-01"); // 00:30 EDT
  assert.equal(localDate("2026-11-02T04:30:00Z", "America/New_York"), "2026-11-01"); // 23:30 EST
  assert.equal(localDate("2026-11-02T05:30:00Z", "America/New_York"), "2026-11-02"); // 00:30 EST
  assert.equal(localDate("2026-11-10T16:30:00Z", "Asia/Shanghai"), "2026-11-11");
  assert.equal(localDate("bad", "UTC"), null);
  assert.equal(bucketOf("2026-11-11", "day"), "2026-11-11");
  assert.equal(bucketOf("2026-11-11", "week"), "2026-11-09"); // 周三 → 周一
  assert.equal(bucketOf("2026-11-09", "week"), "2026-11-09");
  assert.equal(bucketOf("2026-11-15", "week"), "2026-11-09"); // 周日 → 本周一
  assert.equal(bucketOf("2026-11-11", "month"), "2026-11");
});

test("where：等于 / 运算符 / in / contains（不分大小写）/ empty；null 不满足比较", () => {
  const r = { platform: "meta", spend: 120, name: "Double 11 Sale", status: null };
  assert.equal(matchWhere(r, { platform: "meta" }), true);
  assert.equal(matchWhere(r, { platform: "google_ads" }), false);
  assert.equal(matchWhere(r, { spend: { gte: 100, lt: 200 } }), true);
  assert.equal(matchWhere(r, { spend: { gt: 120 } }), false);
  assert.equal(matchWhere(r, { platform: { in: ["meta", "google_ads"] } }), true);
  assert.equal(matchWhere(r, { name: { contains: "double" } }), true);
  assert.equal(matchWhere(r, { status: { empty: true } }), true);
  assert.equal(matchWhere(r, { status: null }), true);
  assert.equal(matchWhere(r, { status: { gt: 1 } }), false);
  assert.equal(matchWhere(r, { platform: { ne: "meta" } }), false);
  assert.deepEqual(whereConditions({ a: 1, b: { gt: 2, lt: 5 } }), [
    { property: "a", op: "eq", value: 1 },
    { property: "b", op: "gt", value: 2 },
    { property: "b", op: "lt", value: 5 },
  ]);
  assert.throws(() => whereConditions({ a: { like: 1 } }), /不认识的条件/);
  assert.throws(() => whereConditions({ a: { in: Array.from({ length: 501 }, (_, i) => i) } }), (e: any) => e.params?.n === 500);
});

const p = (name: string, type: PropertyDef["type"], pii?: PropertyDef["pii"]): PropertyDef => ({ name, title: name, type, pii });

test("打码：contact 邮箱留首字母与域名、电话只留后 4 位；personal 一律 ***；none 原样", () => {
  assert.equal(maskPii(p("email", "email", "contact"), "alice@example.com"), "a***@example.com");
  assert.equal(maskPii(p("phone", "phone", "contact"), "+8613800138000"), "***8000");
  assert.equal(maskPii(p("name", "text", "personal"), "王小明"), "***");
  assert.equal(maskPii(p("wechat", "text", "contact"), "wxid_abcdef"), "w***");
  assert.equal(maskPii(p("email", "email", "contact"), null), null);
  assert.equal(maskPii(p("note", "text", "none"), "公开"), "公开");
  const props = [p("email", "email", "contact"), p("full_name", "text", "personal"), p("orders", "number")];
  assert.deepEqual(maskRecord(props, { email: "bob@shop.jp", full_name: "Bob", orders: 3, _oid: "o1" }), { email: "b***@shop.jp", full_name: "***", orders: 3, _oid: "o1" });
});

test("来源标签：一个来源「只含」，多个「含」；指标出处「ROAS · 平台口径 v1 · 实时 · 只含 Meta」", () => {
  assert.equal(platformLabel("meta"), "Meta");
  assert.equal(platformLabel("google_ads"), "Google Ads");
  assert.equal(liveSourceLabel(["Meta"], "zh"), "实时 · 只含 Meta");
  assert.equal(liveSourceLabel(["Meta", "Google Ads"], "zh"), "实时 · 含 Meta、Google Ads");
  assert.equal(liveSourceLabel(["Meta"], "en"), "Live · Meta only");
  const prov = { title: "ROAS", perspective: "platform" as const, version: 1, scope: "core", mode: "live" as const, platforms: ["Meta"] };
  assert.equal(metricSourceLabel(prov, "zh"), "ROAS · 平台口径 v1 · 实时 · 只含 Meta");
  assert.equal(metricSourceLabel({ ...prov, perspective: "ours", scope: "promo", scenarioTitle: "大促复盘", mode: "stored", platforms: [] }, "zh"), "ROAS · 大促复盘口径 v1 · 人工维护");
});
