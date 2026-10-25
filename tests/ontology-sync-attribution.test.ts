/**
 * S 按需同步：按订单归因到广告活动（attribution: { model: "last_visit_utm" }，设计 §3）。
 * 订单的 utm_campaign（不分大小写、去空白）对上同期花费记录里的广告活动名称或编号 → 算进那个活动；对不上的不算进分子并写明；
 * 同名活动对上不止一个时不归（写明）。按广告活动、渠道拆；合计 = 归因到的净销售额 ÷ 全部花费。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId, googleCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, withStoreMetrics } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-sync-attribution");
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

const ws = "ws_onto_sync_attr";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_sa_owner", name: "SA" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx, (d) => {
  withStoreMetrics(d);
  const roas = d.metrics.find((m) => "name" in m && m.name === "roas") as { dimensions: string[] };
  roas.dimensions = ["date", "platform", "campaign"];
});
const rt = await loadRuntime(ctx, { ids: [coreId] });
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });

const today = dateInZone(Date.now(), "Asia/Shanghai");
const money = (n: number) => ({ shopMoney: { amount: String(n), currencyCode: "CNY" } });
const utmOf = (i: number) => (i <= 4 ? "Spring_Sale " : i <= 6 ? "summer promo" : i === 9 ? "unknown" : i === 10 ? metaCampaignId("m2") : undefined);
fake.shopify.orders.splice(
  0,
  Infinity,
  ...Array.from({ length: 10 }, (_, k) => {
    const i = k + 1;
    const utm = utmOf(i);
    return { id: `gid://shopify/Order/${i}`, legacyResourceId: String(i), name: `#${i}`, createdAt: `${addDays(today, -i)}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: money(110), subtotalPriceSet: money(100), totalRefundedSet: money(0), customer: null, ...(utm ? { customerJourneySummary: { lastVisit: { utmParameters: { campaign: utm } } } } : {}) };
  }),
);
const days = Array.from({ length: 10 }, (_, k) => addDays(today, -(k + 1)));
fake.meta.insights.splice(0, Infinity, ...days.flatMap((d) => [
  { campaign_id: metaCampaignId("m1"), campaign_name: "spring_sale", date_start: d, spend: "50", account_currency: "CNY" },
  { campaign_id: metaCampaignId("m2"), campaign_name: "Summer Promo", date_start: d, spend: "30", account_currency: "CNY" },
]));
fake.google.rows.splice(0, Infinity);
const P10 = { from: addDays(today, -10), to: addDays(today, -1) };
const title = (g: unknown) => (g && typeof g === "object" ? (g as { title: string }).title : g);

test("归因：utm_campaign 对上活动名称或编号；按活动拆、合计 = 归因到的净销售额 ÷ 全部花费；对不上的写明", async () => {
  await sync.startSync(ctx, { types: ["order", "ad_spend_daily"], since: addDays(today, -30) });
  await sync.runSyncUntilIdle(ws, "order");
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  const r = await computeMetric(ctx, rt, { metric: "roas", groupBy: ["campaign"], period: P10 });
  const rows = Object.fromEntries(r.rows.map((x) => [title(x.group.campaign), x]));
  assert.deepEqual(Object.keys(rows).sort(), ["Summer Promo", "spring_sale"]);
  assert.equal(rows.spring_sale.numerator, 440);
  assert.equal(rows.spring_sale.denominator, 500);
  assert.equal(rows.spring_sale.value, 0.88);
  assert.equal(rows["Summer Promo"].numerator, 330, "名称不分大小写 + 按编号对上的 1 笔");
  assert.equal(rows["Summer Promo"].value, 1.1);
  assert.equal(r.total.numerator, 770);
  assert.equal(r.total.denominator, 800);
  assert.ok(r.warnings.some((w) => w.message.includes("没对上{target}") && w.params?.n === 3 && w.params?.target === "广告活动"), JSON.stringify(r.warnings));
  const byPlatform = await computeMetric(ctx, rt, { metric: "roas", groupBy: ["platform"], period: P10 });
  assert.equal(byPlatform.rows.length, 1);
  assert.equal(byPlatform.rows[0].group.platform, "meta");
  assert.equal(byPlatform.rows[0].value, 770 / 800);
});

test("同名活动对上不止一个：不归、写明", async () => {
  fake.google.rows.splice(0, Infinity, ...days.map((d) => ({ campaign: { id: googleCampaignId("g1"), name: "summer promo" }, segments: { date: d }, metrics: { costMicros: String(20 * 1_000_000), conversionsValue: 0 }, customer: { currencyCode: "CNY" } })));
  await sync.stopSync(ctx, "ad_spend_daily");
  await sync.startSync(ctx, { types: ["ad_spend_daily"], since: addDays(today, -30) });
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  const r = await computeMetric(ctx, rt, { metric: "roas", groupBy: ["campaign"], period: P10 });
  const rows = Object.fromEntries(r.rows.map((x) => [title(x.group.campaign), x]));
  assert.equal(rows["Summer Promo"].numerator, 110, "只剩按编号对上的那 1 笔");
  assert.ok(r.warnings.some((w) => w.message.includes("不止一个{target}") && w.params?.n === 2), JSON.stringify(r.warnings));
});

test("归因按广告活动、按渠道筛：在对上活动之后再筛（不下推成订单上没有的字段，不会算成 0）", async () => {
  // 上一个测试加了一个同名的 Google 活动：花费一侧多了它，这里只看 Meta
  const { objectId } = await import("../shared/ontology/ids.ts");
  const m1 = objectId(ws, "campaign", `meta|${metaCampaignId("m1")}`);
  const byCampaign = await computeMetric(ctx, rt, { metric: "roas", filters: { campaign: m1 }, period: P10 });
  assert.equal(byCampaign.total.numerator, 440);
  assert.equal(byCampaign.total.denominator, 500);
  const meta = await computeMetric(ctx, rt, { metric: "roas", filters: { platform: "meta" }, period: P10 });
  assert.equal(meta.total.numerator, 550, "Meta：spring_sale 4 笔 + 按编号对上 m2 的 1 笔（同名的 summer promo 不归）");
  assert.equal(meta.total.denominator, 800);
});

test("归因结果写明没对上的笔数与金额（卡片用）", async () => {
  const r = await computeMetric(ctx, rt, { metric: "roas", period: P10 });
  assert.equal(r.attribution?.unmatched, 3);
  assert.equal(r.attribution?.unmatchedAmount, 330);
  // 占比：没对上的金额 ÷ 全部订单金额（卡片写「约占 N%」）
  assert.ok(typeof r.attribution?.share === "number" && r.attribution.share > 0 && r.attribution.share < 1, JSON.stringify(r.attribution));
});

test("分子分母币种不同（店铺 CNY、广告账户 USD）：不给比值，写明没有换算", async () => {
  fake.meta.insights.forEach((x) => (x.account_currency = "USD"));
  fake.google.rows.splice(0, Infinity);
  await sync.stopSync(ctx, "ad_spend_daily");
  await sync.startSync(ctx, { types: ["ad_spend_daily"], since: addDays(today, -30) });
  await sync.runSyncUntilIdle(ws, "ad_spend_daily");
  const r = await computeMetric(ctx, rt, { metric: "roas", period: P10 });

  assert.equal(r.total.value, null);
  assert.match(r.currencyWarning?.message ?? "", /币种不同/);
  const mer = await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(mer.total.value, null);
  assert.match(mer.currencyWarning?.message ?? "", /币种不同/);
});
