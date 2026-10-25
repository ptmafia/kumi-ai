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
import { addFakeIntegrations, publishDtcCore, withStoreMetrics } from "./helpers/ontology-live.ts";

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

test("读指标细节：要先同步的指标没同步时说怎么走（照样算、再出同步卡，不拆开自己算）", async () => {
  const { describeForTests } = await import("../server/ontology/tools.ts");
  const d = (await describeForTests(ctx, rt, { metric: "mer" })) as any;
  assert.equal(d.metric.available, false);
  assert.match(d.metric.howToCompute, /call sync_data \(metric "mer"/);
  assert.match(d.metric.howToCompute, /Don't compute its parts separately/);
});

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
  // 分子、分母的同步覆盖不一样时只算两边都有的那段（订单已全、花费只到 6 天前起）：不拿一年的花费去除几天的订单
  assert.deepEqual(r.period, { from: addDays(today, -6), to: P10.to }, "期间收到两边都覆盖的那段");
  // 订单 1–6 天前：净销售额 600，退款 30（2、4、6 号单各 10）；花费 6 天 × 50 = 300 → (600 − 30) ÷ 300 = 1.9
  assert.equal(r.total.value, 1.9);
  // 按月看、已同步的还不到两个整月：先按细一级给出（不然只剩一个点），写明是先按细一级
  const monthly = await computeMetric(ctx, rt, { metric: "mer", period: { from: addDays(today, -59), to: P10.to }, grain: "month" });
  assert.equal(monthly.grain, "day", "这个指标不能按周：退到按天");
  assert.deepEqual(monthly.sync?.grainFrom, "month");
  assert.ok(monthly.rows.length >= 1);
  const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
  assert.equal(metricSourceOf(monthly)!.syncPartial?.grainFrom, "month");
  assert.equal(metricSourceOf(monthly)!.syncPartial?.grainTo, "day");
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
  assert.match(metricSourceLabel(r.provenance), /已同步：净销售额、退款金额来自 Shopify；花费来自 Meta、Google Ads$/);
  const { describeForTests } = await import("../server/ontology/tools.ts");
  const desc = (await describeForTests(ctx, rt, { metric: "mer" })) as any;
  assert.equal(desc.metric.available, true, "同步好了：指标细节写能算");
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

test("和上一期比：上一期不在同步窗口里——能实时算的上一期实时取；要同步的指标上一期标不完整、不比涨跌", async () => {
  fake.reset();
  const spend = await computeMetric(ctx, rt, { metric: "spend", period: { from: addDays(today, -40), to: addDays(today, -1) }, compare: "previous_period" });
  assert.equal(spend.mode, "stored", "这一期读同步数据");
  assert.ok(fake.callsOf("meta").length > 0, "上一期（不在同步窗口里）实时取");
  const mer = await computeMetric(ctx, rt, { metric: "mer", period: { from: addDays(today, -55), to: addDays(today, -46) }, compare: "previous_period" });
  assert.equal(mer.previous?.incomplete, true, "上一期没同步：不完整");
  assert.equal(mer.previous?.direction, undefined, "不比涨跌");
});

test("同步暂停了：照常用已同步的数据算，写明数据截至什么时候", async () => {
  await sync.pauseSync(ctx, "order");
  const r = await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(r.total.value, 1.9);
  assert.ok(r.warnings.some((w) => /同步已暂停，用的是/.test(w.message)), JSON.stringify(r.warnings));
  await sync.resumeSync(ctx, "order");
});

test("连接失效（同步自己隔一阵再试）：照常用已同步的数据算，写明同步出错、数据截至什么时候", async () => {
  await sync.runSyncUntilIdle(ws, "order");
  await sync.refreshSync(ctx, "order");
  fake.fail.shopify = { status: 401 };
  await sync.runSyncSlice(ws, "order");
  fake.reset();
  assert.equal((await sync.listSyncs(ctx)).find((v) => v.type === "order")!.error?.code, "not_connected");
  const r = await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(r.total.value, 1.9);
  assert.ok(r.warnings.some((w) => /同步出错了，用的是/.test(w.message)), JSON.stringify(r.warnings));
  await sync.resumeSync(ctx, "order");
  await sync.runSyncUntilIdle(ws, "order");
});

test("一次计算里同一类型、同一段只读一次同步数据（MER 的净销售额与退款都读订单）", async () => {
  const store = await import("../server/ontology/sync-store.ts");
  const before = store.syncReadCount();
  await computeMetric(ctx, rt, { metric: "mer", period: P10 });
  assert.equal(store.syncReadCount() - before, 2, "订单一次、每日广告花费一次");
});

test("群组复购：客户同步好后，按首次下单月份看新客复购率读同步数据（长期间、按月），不调平台", async () => {
  // 70 个客户：每天 1 个，偶数天的下过 2 单
  fake.shopify.customers.splice(0, Infinity, ...Array.from({ length: 70 }, (_, i) => ({ id: `gid://shopify/Customer/${i}`, legacyResourceId: String(i), createdAt: `${addDays(today, -i - 1)}T04:00:00Z`, numberOfOrders: String(i % 2 ? 1 : 2), amountSpent: { amount: "10", currencyCode: "CNY" } })));
  await sync.startSync(ctx, { types: ["customer"], since: addDays(today, -80) });
  await sync.runSyncUntilIdle(ws, "customer");
  fake.reset();
  const r = await computeMetric(ctx, rt, { metric: "repeat_rate", period: { from: addDays(today, -70), to: addDays(today, -1) }, grain: "month" });
  assert.equal(r.mode, "stored");
  assert.equal(r.provenance.synced, true);
  assert.equal(fake.callsOf("shopify").length, 0, "不调平台");
  assert.equal(r.total.value, 0.5);
  assert.ok(r.rows.length >= 3, "按首次下单月份分了几个月");
  await sync.stopSync(ctx, "customer");
});
