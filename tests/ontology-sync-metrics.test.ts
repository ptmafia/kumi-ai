/**
 * S 按需同步：指标读同步的数据（server/ontology/metrics.ts；设计 §2「读哪份数据」、§3）。
 * - 需要同步、没同步 → metric_unavailable，details.sync 写明要同步哪些类型；
 * - 同步好 → 跨类型的派生（MER（扣退款）=（净销售额 − 退款）÷ 花费）算得出，出处「已同步」，不调平台；
 * - 回填中 → 先用已有的部分算，结果带 sync（只含哪天以后、预计完成）与提醒；
 * - 能实时算的指标：期间超过 31 天且已同步覆盖 → 读同步数据；短期间照旧实时。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-sync-metrics");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addDays } = await import("../shared/ontology/time.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const sync = await import("../server/ontology/sync.ts");
const { metricSourceLabel } = await import("../shared/ontology/labels.ts");

/** 订单带商品小计、退款、UTM；MER（扣退款）= 净销售额（扣退款）÷ 花费 */
export function withStoreMetrics(d: OntologyDef): void {
  const order = d.types.find((t) => t.name === "order")!;
  order.properties.push({ name: "subtotal", title: "商品小计", type: "currency" }, { name: "refunded", title: "已退款", type: "currency" }, { name: "utm_campaign", title: "活动（UTM）", type: "text" });
  Object.assign(order.sources![0].map, { subtotal: { path: "/subtotalPriceSet/shopMoney/amount", scale: 1 }, refunded: { path: "/totalRefundedSet/shopMoney/amount", scale: 1 }, utm_campaign: "/customerJourneySummary/lastVisit/utmParameters/campaign" });
  d.measures.push({ name: "goods", on: "order", agg: "sum", property: "subtotal", filter: "is_test == false", title: "净销售额" }, { name: "refunds", on: "order", agg: "sum", property: "refunded", filter: "is_test == false", title: "退款金额" });
  const base = { dimensions: ["date"], grains: ["day", "month"] as ("day" | "month")[], timezone: "Asia/Shanghai", perspective: "ours" as const };
  d.metrics.push(
    { ...base, name: "goods", title: "净销售额", description: "商品小计", type: "simple", measure: "goods", currency: "CNY", format: "currency" },
    { ...base, name: "refunds", title: "退款金额", description: "已退款", type: "simple", measure: "refunds", currency: "CNY", format: "currency" },
    { ...base, name: "net_after", title: "净销售额（扣退款）", description: "净销售额 − 退款", type: "derived", expr: "goods - refunds", currency: "CNY", format: "currency" },
    { ...base, name: "mer", title: "MER（扣退款）", description: "净销售额（扣退款）÷ 花费", type: "derived", expr: "net_after / spend", format: "ratio" },
  );
}

const ws = "ws_onto_sync_metrics";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_sm_owner", name: "SM" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, withStoreMetrics);
const rt = await loadRuntime(ctx, { ids: [coreId] });
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });

const today = dateInZone(Date.now(), "Asia/Shanghai");
const money = (n: number) => ({ shopMoney: { amount: String(n), currencyCode: "CNY" } });
fake.shopify.orders.splice(
  0,
  Infinity,
  ...Array.from({ length: 10 }, (_, k) => {
    const i = k + 1;
    return { id: `gid://shopify/Order/${i}`, legacyResourceId: String(i), name: `#${i}`, createdAt: `${addDays(today, -i)}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: money(110), subtotalPriceSet: money(100), totalRefundedSet: money(i % 2 ? 0 : 10), customer: null };
  }),
);
fake.meta.insights.splice(0, Infinity, ...Array.from({ length: 10 }, (_, k) => ({ campaign_id: metaCampaignId("m1"), campaign_name: "spring_sale", date_start: addDays(today, -(k + 1)), spend: "50", account_currency: "CNY" })));
const P10 = { from: addDays(today, -10), to: addDays(today, -1) };

test("需要同步、没同步：算不了，写明要同步哪些类型", async () => {
  await assert.rejects(computeMetric(ctx, rt, { metric: "mer", period: P10 }), (e: any) => {
    assert.equal(e.code, "metric_unavailable");
    assert.equal(e.message, "「MER（扣退款）」暂不可算：要先把数据同步到 Kumi 才能算");
    assert.deepEqual(e.details.sync.types.map((x: any) => [x.name, x.title, x.status]), [["order", "订单", "none"], ["ad_spend_daily", "每日广告花费", "none"]]);
    return true;
  });
});

test("回填中：先用已有的部分算，结果写明只含哪天以后、预计完成时间", async () => {
  await sync.startSync(ctx, { types: ["order", "ad_spend_daily"], since: addDays(today, -59) });
  await sync.runSyncUntilIdle(ws, "order");
  await sync.runSyncSlice(ws, "ad_spend_daily");
  const r = await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(r.mode, "stored");
  assert.equal(r.sync?.status, "backfilling");
  assert.deepEqual(r.sync?.types, ["每日广告花费"]);
  assert.equal(r.sync?.coveredFrom, addDays(today, -6));
  assert.ok(r.warnings.some((w) => w.message.includes("还在回填")), JSON.stringify(r.warnings));
});

test("同步好：MER（扣退款）=（净销售额 − 退款）÷ 花费，出处「已同步」，不调平台", async () => {
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  fake.reset();
  const r = await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(r.total.value, 1.9);
  assert.equal(r.mode, "stored");
  assert.equal(r.sync, undefined, "完整：没有回填说明");
  assert.equal(r.provenance.synced, true);
  assert.equal(fake.calls.length, 0, "不调平台");
  assert.match(metricSourceLabel(r.provenance), /已同步 · 含 Shopify、Meta、Google Ads$/);
  const daily = await computeMetric(ctx, rt, { metric: "mer", period: P10, grain: "day" });
  assert.equal(daily.rows.length, 10);
  assert.equal(daily.rows.find((x) => x.group.date === addDays(today, -2))!.value, 1.8);
});

test("能实时算的指标：超过 31 天且已同步覆盖读同步数据；7 天照旧实时", async () => {
  fake.reset();
  const long = await computeMetric(ctx, rt, { metric: "spend", period: { from: addDays(today, -59), to: addDays(today, -1) } });
  assert.equal(long.total.value, 500);
  assert.equal(long.mode, "stored");
  assert.equal(fake.callsOf("meta").length, 0);
  const short = await computeMetric(ctx, rt, { metric: "spend", period: { from: addDays(today, -7), to: addDays(today, -1) } });
  assert.equal(short.mode, "live");
  assert.ok(fake.callsOf("meta").length > 0);
});
