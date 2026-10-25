/**
 * S 按需同步（docs/superpowers/specs/2026-10-25-s-design.md §3）：可算性判定改成「需要同步」。
 * - 带归因、跨类型（派生 / 不相连的比率）且有来源类型 → STORAGE_REASON（要先把数据同步到 Kumi 才能算），syncNeedTypes 给出要同步的来源类型；
 * - 全是团队维护的类型跨类型 → 仍是 CROSS_TYPE_REASON（同步解决不了）；
 * - 单类型的实时指标 → live: true，不需要同步。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { coreDef, prop } from "./helpers/ontology-defs.ts";
import { CROSS_TYPE_REASON, STORAGE_REASON, metricAvailability } from "../server/ontology/publish.ts";
import { syncNeedTypes } from "../shared/ontology/sync-needs.ts";
import type { MetricDef, ObjectTypeDef, OntologyDef } from "../shared/ontology/types.ts";

const orderType = (): ObjectTypeDef => ({
  name: "order",
  title: "订单",
  kind: "event",
  origin: "source",
  storage: "live",
  primaryKey: ["order_id"],
  titleProperty: "order_id",
  timeProperty: "created_at",
  properties: [prop("order_id", "identifier"), prop("created_at", "datetime"), prop("subtotal", "currency"), prop("refunded", "currency"), prop("utm_campaign", "text")],
  sources: [{ id: "shopify_orders", integration: "shopify", action: "list_orders", input: {}, items: "/data", map: { order_id: "/id", created_at: "/createdAt", subtotal: "/s", refunded: "/r", utm_campaign: "/u" } }],
});
const m = (x: Partial<MetricDef> & Pick<MetricDef, "name" | "type">): MetricDef => ({ title: x.name, description: "", dimensions: ["date"], grains: ["day"], timezone: "UTC", perspective: "ours", format: "number", ...x }) as MetricDef;

function def(): OntologyDef {
  const d = coreDef();
  d.types.push(orderType());
  d.measures.push({ name: "net_sales", on: "order", agg: "sum", property: "subtotal", title: "净销售额" }, { name: "refunds", on: "order", agg: "sum", property: "refunded", title: "退款" });
  d.metrics.push(
    m({ name: "net_sales", type: "simple", measure: "net_sales" }),
    m({ name: "refunds", type: "simple", measure: "refunds" }),
    m({ name: "net_after", type: "derived", expr: "net_sales - refunds" }),
    m({ name: "mer", type: "derived", expr: "net_after / spend_total" }),
    m({ name: "roas", type: "ratio", numerator: "net_sales", denominator: "spend", attribution: { model: "last_visit_utm" } }),
    m({ name: "sales_per_spend", type: "ratio", numerator: "net_sales", denominator: "spend" }),
  );
  return d;
}
const scope = { layer: "core" as const, slug: "core", core: null };

test("跨类型的派生、不相连的比率、带归因：要先同步，给出要同步的来源类型", () => {
  const d = def();
  const a = metricAvailability(d, scope);
  assert.deepEqual(a.mer, { live: false, reason: STORAGE_REASON });
  assert.deepEqual(a.roas, { live: false, reason: STORAGE_REASON });
  assert.deepEqual(a.sales_per_spend, { live: false, reason: STORAGE_REASON });
  assert.equal(STORAGE_REASON, "要先把数据同步到 Kumi 才能算");
  assert.deepEqual(syncNeedTypes(d, scope, "mer"), ["order", "ad_spend_daily"]);
  assert.deepEqual(syncNeedTypes(d, scope, "roas"), ["order", "ad_spend_daily"]);
  assert.deepEqual(syncNeedTypes(d, scope, "sales_per_spend"), ["order", "ad_spend_daily"]);
});

test("同一类型上的派生、实时指标：能算，不需要同步", () => {
  const d = def();
  const a = metricAvailability(d, scope);
  assert.deepEqual(a.net_after, { live: true });
  assert.deepEqual(a.platform_roas, { live: true });
  assert.deepEqual(syncNeedTypes(d, scope, "net_after"), []);
  assert.deepEqual(syncNeedTypes(d, scope, "platform_roas"), []);
  assert.deepEqual(syncNeedTypes(d, scope, "no_such_metric"), []);
});

test("全是团队维护的类型跨类型：仍是对不齐（同步解决不了）", () => {
  const d = def();
  d.types.push({ name: "member", title: "会员", kind: "entity", origin: "native", storage: "stored", primaryKey: ["no"], titleProperty: "no", properties: [prop("no", "identifier")] });
  d.types.push({ name: "points", title: "积分", kind: "event", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "no", timeProperty: "at", properties: [prop("no", "identifier"), prop("at", "date"), prop("pts", "number")] });
  d.measures.push({ name: "members", on: "member", agg: "count", title: "会员数" }, { name: "pts", on: "points", agg: "sum", property: "pts", title: "积分" });
  d.metrics.push(m({ name: "pts_per_member", type: "ratio", numerator: "pts", denominator: "members" }));
  assert.deepEqual(metricAvailability(d, scope).pts_per_member, { live: false, reason: CROSS_TYPE_REASON });
  assert.deepEqual(syncNeedTypes(d, scope, "pts_per_member"), []);
});

test("来源类型标成 stored：要先同步这个类型", () => {
  const d = def();
  d.types.find((t) => t.name === "order")!.storage = "stored";
  assert.deepEqual(metricAvailability(d, scope).net_sales, { live: false, reason: STORAGE_REASON });
  assert.deepEqual(syncNeedTypes(d, scope, "net_sales"), ["order"]);
});

test("带归因、但订单上没有活动参数（或花费对不到广告活动）：同步也算不了，写明原因，不叫人去同步", async () => {
  const { ATTRIBUTION_REASON } = await import("../server/ontology/publish.ts");
  const d = def();
  const o = d.types.find((t) => t.name === "order")!;
  o.properties = o.properties.filter((p) => p.name !== "utm_campaign");
  const a = metricAvailability(d, scope);
  assert.equal(a.roas.reason, ATTRIBUTION_REASON);
  assert.equal(metricAvailability(def(), scope).roas.reason, STORAGE_REASON, "有活动参数、花费能对到广告活动：要先同步");
});
