// 指标计算（计划 M1-6，设计 §1.5、§1.8）：「双 11」14 个活动人工关联到营销活动，平台口径 ROAS 按渠道 / 营销活动 / 活动 / 日期分组，
// 数值与手算一致；营销活动筛选换成 Meta 的下推；分母为 0 → null；时区分桶跨 DST；混合币种按币种分行并警告；
// 自有口径 roas 与跨类型的 derived 暂不可算（附原因与对照指标）；只含 Meta 的来源标签；上一期对比；团队维护类型走 stored；
// 新客复购（Shopify 客户）；截断要在警告里说明。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-metrics");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { metricSourceLabel } = await import("../shared/ontology/labels.ts");

const ws = "ws_onto_metrics";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_metrics", name: "Metrics" });
await addFakeIntegrations(ctx, fake);
// 夹具之外再加两个指标：团队维护类型上的预算（走 stored）、跨类型的 derived（花费 ÷ 订单数，暂不可算）
const coreId = await publishDtcCore(ctx, (d) => {
  d.measures.push({ name: "initiative_budget", on: "marketing_initiative", agg: "sum", property: "budget", time: "start_date", title: "营销活动预算" });
  d.metrics.push(
    { name: "initiative_budget", title: "营销活动预算", description: "团队维护的营销活动预算合计（按开始日期）", type: "simple", measure: "initiative_budget", dimensions: ["date"], grains: ["day", "month"], timezone: "Asia/Shanghai", currency: "CNY", perspective: "ours", format: "currency" },
    { name: "spend_per_order", title: "单均花费", description: "花费 ÷ 订单数", type: "derived", expr: "spend / orders", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", currency: "CNY", perspective: "ours", format: "currency" },
  );
});
const promoId = await publishPromo(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const NOV = { from: "2026-11-01", to: "2026-11-11" };

// 营销活动「双 11 大促」人工关联 14 个广告活动（Meta m1–m8、Google g1–g6）；m9 不关联
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000 });
await insertObject(ctx, rt, "marketing_initiative", { code: "x12", name: "双 12", start_date: "2026-12-01", budget: 3000 });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
for (const m of META_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("meta", metaCampaignId(m)));
for (const g of GOOGLE_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("google_ads", googleCampaignId(g)));

const near = (a: number | null | undefined, b: number) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
const byGroup = (rows: any[], dim: string) => Object.fromEntries(rows.map((r) => [typeof r.group[dim] === "object" && r.group[dim] ? r.group[dim].title : r.group[dim], r]));

test("双 11：14 个活动人工关联，按渠道分组的平台口径 ROAS 等于手算值；营销活动筛选下推成 Meta 的 campaign.id IN", async () => {
  fake.reset();
  const r = await computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: d11._oid }, period: NOV });
  const g = byGroup(r.rows, "platform");
  assert.deepEqual(Object.keys(g).sort(), ["google_ads", "meta"]);
  assert.equal(g.meta.numerator, 11880);
  assert.equal(g.meta.denominator, 3960);
  near(g.meta.value, 3);
  assert.equal(g.google_ads.numerator, 2310);
  assert.equal(g.google_ads.denominator, 1155);
  near(g.google_ads.value, 2);
  assert.equal(r.total.numerator, 14190);
  assert.equal(r.total.denominator, 5115);
  near(r.total.value, 14190 / 5115);
  assert.equal(r.mode, "live");
  assert.equal(r.truncated, false);
  assert.deepEqual(r.sources, ["Meta", "Google Ads"]);
  assert.equal(r.sourceLabel, "实时 · 含 Meta、Google Ads");
  assert.deepEqual(r.metric, { name: "platform_roas", version: 1, title: "ROAS（平台口径）", summary: r.metric.summary, perspective: "platform", scope: "core", format: "ratio", type: "ratio" });
  assert.deepEqual(r.ontology, { id: coreId, v: 1 });
  assert.ok(r.definitionHash);
  assert.ok(r.fetchedAt);
  assert.equal(metricSourceLabel(r.provenance), "ROAS（平台口径） · 实时 · 含 Meta、Google Ads");
  // Meta 的花费调用带上了营销活动里 8 个活动的 id
  const insights = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
  // 按渠道分组、不按日期：按整段日期汇总取（time_increment=all_days，复测 P2），每次调用都带上下推的筛选
  assert.ok(insights.length >= 1);
  assert.ok(insights.every((c) => c.query.time_increment === "all_days"));
  for (const c of insights) {
    const f = JSON.parse(c.query.filtering);
    // 键按 campaign_id 下推（不分平台）：14 个活动的 id，没有 m9
    assert.deepEqual([...f[0].value].sort(), [...META_PROMO.map(metaCampaignId), ...GOOGLE_PROMO.map(googleCampaignId)].sort());
  }

  // 不筛：m9（每天 1000、没有转化）也进来
  const all = await computeMetric(ctx, rt, { metric: "platform_roas", period: NOV });
  assert.equal(all.total.denominator, 5115 + 11000);
  assert.deepEqual(all.rows, [], "没有分组时只有合计");
});

test("按营销活动分组：没关联的活动单独一行「（未关联）」；按活动分组带活动名；按 campaign.platform 直接从外键取", async () => {
  fake.reset();
  const r = await computeMetric(ctx, rt, { metric: "spend", groupBy: ["marketing_initiative"], period: NOV });
  assert.equal(r.rows.length, 2);
  const d = r.rows.find((x: any) => x.group.marketing_initiative.id === d11._oid)!;
  assert.deepEqual(d.group.marketing_initiative, { id: d11._oid, title: "双 11 大促" });
  assert.equal(d.value, 5115);
  const un = r.rows.find((x: any) => x.group.marketing_initiative.unlinked)!;
  assert.equal(un.value, 11000);
  assert.equal(r.total.value, 16115);
  assert.equal(r.currency, "CNY");

  fake.reset();
  const c = await computeMetric(ctx, rt, { metric: "spend", groupBy: ["campaign"], filters: { platform: "google_ads" }, period: NOV });
  const titled = c.rows.map((x: any) => [x.group.campaign.title, x.value]).sort((a: any, b: any) => a[0].localeCompare(b[0]));
  assert.deepEqual(titled, GOOGLE_PROMO.map((id, j) => [`双11 Google ${id}`, 5 * (j + 1) * 11]));
  assert.ok(c.rows.every((x: any) => x.group.campaign.id === campaignOid("google_ads", googleCampaignId(x.group.campaign.title.slice(-2)))));
  assert.deepEqual(c.sources, ["Google Ads"], "筛 google_ads 时不调 Meta");
  assert.equal(fake.callsOf("meta").filter((x) => x.path.endsWith("/insights")).length, 0);
  assert.equal(c.sourceLabel, "实时 · 只含 Google Ads");
  assert.equal(metricSourceLabel(c.provenance), "花费 · 平台口径 · 实时 · 只含 Google Ads");

  const p = await computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["campaign.platform"], filters: { marketing_initiative: "双 11 大促" }, period: NOV });
  near(byGroup(p.rows, "campaign.platform").meta.value, 3);
  near(byGroup(p.rows, "campaign.platform").google_ads.value, 2);
});

test("日期分桶：按天每天 Meta 双 11 花费 360；按周（周一开始）；分母为 0 的期间 ROAS 是 null", async () => {
  fake.reset();
  const r = await computeMetric(ctx, rt, { metric: "spend", grain: "day", filters: { platform: "meta", marketing_initiative: d11._oid }, period: NOV });
  assert.equal(r.rows.length, 11);
  assert.deepEqual(r.rows[0].group, { date: "2026-11-01" });
  assert.ok(r.rows.every((x) => x.value === 360));
  const w = await computeMetric(ctx, rt, { metric: "spend", grain: "week", filters: { platform: "meta", marketing_initiative: d11._oid }, period: NOV });
  // 11-01 是周日：属于 10-26 那周；11-02–08 一周；11-09–11
  assert.deepEqual(w.rows.map((x) => [x.group.date, x.value]), [["2026-10-26", 360], ["2026-11-02", 2520], ["2026-11-09", 1080]]);
  const empty = await computeMetric(ctx, rt, { metric: "platform_roas", period: { from: "2026-12-01", to: "2026-12-02" } });
  assert.equal(empty.total.value, null);
  assert.equal(empty.total.denominator, 0);
  await assert.rejects(computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["status"], period: NOV }), (e: any) => e.status === 400 && e.code === "bad_group_by");
  await assert.rejects(computeMetric(ctx, rt, { metric: "nope", period: NOV }), (e: any) => e.status === 400 && e.code === "unknown_metric" && e.details.available.includes("platform_roas"));
  await assert.rejects(computeMetric(ctx, rt, { metric: "spend", period: { from: "2026-11-11", to: "2026-11-01" } }), (e: any) => e.status === 400 && e.code === "bad_period");
  // 用同义词也能找到
  const syn = await computeMetric(ctx, rt, { metric: "平台 ROAS", period: NOV });
  assert.equal(syn.metric.name, "platform_roas");
});

test("时区分桶跨 DST：纽约 11-01 夏令时结束，两笔订单都算在当地 11-01", async () => {
  fake.reset();
  const order = (id: number, createdAt: string) => ({ id: `gid://shopify/Order/${id}`, legacyResourceId: String(id), name: `#${id}`, createdAt, test: false, currencyCode: "USD", totalPriceSet: { shopMoney: { amount: "10.00", currencyCode: "USD" } }, customer: { id: "gid://shopify/Customer/1" } });
  fake.shopify.orders.splice(0, Infinity, order(1, "2026-11-01T04:30:00Z"), order(2, "2026-11-02T04:30:00Z"), order(3, "2026-11-02T05:30:00Z"), order(4, "2026-10-31T03:30:00Z"));
  const m = rt.metrics.get("orders")!;
  const rtNY = { ...rt, metrics: new Map(rt.metrics) };
  rtNY.metrics.set("orders", { ...m, def: { ...m.def, timezone: "America/New_York" } });
  const r = await computeMetric(ctx, rtNY, { metric: "orders", grain: "day", period: { from: "2026-11-01", to: "2026-11-02" } });
  assert.deepEqual(r.rows.map((x) => [x.group.date, x.value]), [["2026-11-01", 2], ["2026-11-02", 1]]);
  assert.equal(r.timezone, "America/New_York");
  // 同样的订单按上海时间：11-01 12:30、11-02 12:30、11-02 13:30
  const sh = await computeMetric(ctx, rt, { metric: "orders", grain: "day", period: { from: "2026-11-01", to: "2026-11-02" } });
  assert.deepEqual(sh.rows.map((x) => [x.group.date, x.value]), [["2026-11-01", 1], ["2026-11-02", 2]]);
});

test("混合币种：Google 账户是 JPY → 按币种分行、不出跨币种合计，给出警告", async () => {
  fake.reset();
  seedDouble11(fake, { googleCurrency: "JPY" });
  try {
    const r = await computeMetric(ctx, rt, { metric: "spend", groupBy: ["platform"], period: NOV });
    assert.deepEqual(r.rows.map((x) => [x.group.platform, x.currency, x.value]), [["google_ads", "JPY", 1155], ["meta", "CNY", 3960 + 11000]].sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
    assert.equal(r.total.value, null);
    assert.deepEqual(r.totals!.map((x) => [x.currency, x.value]), [["CNY", 14960], ["JPY", 1155]]);
    assert.equal(r.currencyWarning?.message, "数据里有多个币种（{currencies}），已按币种分行，没有跨币种合计");
    assert.equal(r.currencyWarning?.params?.currencies, "CNY、JPY");
    // ROAS 也不跨币种合计
    const roas = await computeMetric(ctx, rt, { metric: "platform_roas", filters: { marketing_initiative: d11._oid }, period: NOV });
    assert.equal(roas.total.value, null);
    assert.deepEqual(roas.totals!.map((x) => [x.currency, x.value]), [["CNY", 3], ["JPY", 2]]);
  } finally {
    seedDouble11(fake);
  }
});

test("自有口径 roas 暂不可算（订单上没有活动参数，同步也归不了因），附原因与平台口径对照；跨类型的 derived 要先同步", async () => {
  await assert.rejects(computeMetric(ctx, rt, { metric: "roas", period: NOV }), (e: any) => {
    assert.equal(e.status, 400);
    assert.equal(e.code, "metric_unavailable");
    assert.equal(e.message, "「ROAS」暂不可算：找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）");
    assert.equal(e.details.reason, "找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）");
    assert.deepEqual(e.details.counterpart, { name: "platform_roas", title: "ROAS（平台口径）", available: true });
    return true;
  });
  // 跨来源的派生（花费 ÷ 订单数）：同步到 Kumi 后能算（S 按需同步）
  assert.deepEqual(rt.metrics.get("spend_per_order")!.def.availability, { live: false, reason: "要先把数据同步到 Kumi 才能算" }, "发布时就标了暂不可算");
  await assert.rejects(computeMetric(ctx, rt, { metric: "spend_per_order", period: NOV }), (e: any) => e.code === "metric_unavailable");
});

test("只有 Meta 取到数据：Google 出错时来源只写 Meta，并带上 Google 的错误", async () => {
  fake.reset();
  fake.fail.google_ads = { status: 500 };
  const r = await computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: d11._oid }, period: NOV });
  assert.deepEqual(r.sources, ["Meta"]);
  assert.equal(r.sourceLabel, "实时 · 只含 Meta");
  assert.equal(r.provenance.platforms.join(), "Meta");
  assert.equal(r.sourceErrors?.[0].source, "Google Ads");
  assert.equal(r.sourceErrors?.[0].code, "platform_error");
  near(r.total.value, 3);
  fake.reset();
});

test("上一期对比：10-21–10-31 只有 m1 一天的数据", async () => {
  fake.reset();
  fake.meta.insights.push({ campaign_id: metaCampaignId("m1"), date_start: "2026-10-25", spend: "100", account_currency: "CNY", action_values: [{ action_type: "purchase", value: "250" }] });
  try {
    const r = await computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: d11._oid }, period: NOV, compare: "previous_period" });
    assert.deepEqual(r.previous?.period, { from: "2026-10-21", to: "2026-10-31" });
    near(r.previous?.total.value, 2.5);
    const meta = byGroup(r.rows, "platform").meta;
    near(meta.previous, 2.5);
    near(meta.change, (3 - 2.5) / 2.5);
    assert.equal(byGroup(r.rows, "platform").google_ads.previous, null);
  } finally {
    fake.meta.insights.pop();
  }
});

test("场景绑定：复用的公共指标照常算，出处是公共本体口径；团队维护的类型走 stored（营销活动预算，按开始日期）", async () => {
  fake.reset();
  const rtPromo = await loadRuntime(ctx, { ids: [promoId] });
  const r = await computeMetric(ctx, rtPromo, { metric: "platform_roas", filters: { marketing_initiative: d11._oid }, period: NOV });
  near(r.total.value, 14190 / 5115);
  assert.equal(r.metric.scope, "core");
  assert.equal(r.provenance.scope, "core");
  // 场景引用了订单：公共本体的订单数也在范围里（度量落在引用的公共类型上，走查 10 阻断 2）
  assert.ok(rtPromo.metrics.has("orders"), "度量落在场景引用的公共类型上的公共指标在范围里");
  await assert.rejects(computeMetric(ctx, rtPromo, { metric: "no_such_metric", period: NOV }), (e: any) => e.code === "unknown_metric");

  const b = await computeMetric(ctx, rt, { metric: "initiative_budget", period: { from: "2026-11-01", to: "2026-11-30" } });
  assert.equal(b.mode, "stored");
  assert.equal(b.total.value, 5000);
  assert.ok(b.asOf);
  assert.equal(b.sourceLabel, "团队维护");
  assert.deepEqual(b.sources, []);
  assert.equal(metricSourceLabel(b.provenance), "营销活动预算 · 自有口径 · 团队维护");
  const all = await computeMetric(ctx, rt, { metric: "initiative_budget", grain: "month", period: { from: "2026-11-01", to: "2026-12-31" } });
  assert.deepEqual(all.rows.map((x) => [x.group.date, x.value]), [["2026-11", 5000], ["2026-12", 3000]]);
});

test("这批新客的复购（Shopify 客户，实时）：11 月新客 4 个、其中 2 个下过 ≥ 2 单 → 复购率 0.5；结果里没有邮箱", async () => {
  fake.reset();
  const cust = (id: number, createdAt: string, orders: number) => ({ id: `gid://shopify/Customer/${id}`, legacyResourceId: String(id), createdAt, numberOfOrders: String(orders), amountSpent: { amount: String(orders * 99), currencyCode: "CNY" }, defaultEmailAddress: { emailAddress: `c${id}@example.com` } });
  fake.shopify.customers.splice(0, Infinity, cust(1, "2026-11-01T02:00:00Z", 1), cust(2, "2026-11-03T02:00:00Z", 3), cust(3, "2026-11-11T15:00:00Z", 2), cust(4, "2026-11-05T02:00:00Z", 1), cust(5, "2026-10-20T02:00:00Z", 5));
  const r = await computeMetric(ctx, rt, { metric: "repeat_rate", period: NOV });
  assert.equal(r.total.numerator, 2);
  assert.equal(r.total.denominator, 4);
  assert.equal(r.total.value, 0.5);
  assert.deepEqual(r.sources, ["Shopify"]);
  assert.ok(!JSON.stringify(r).includes("@example.com"));
});

test("截断：订单超过指标计算的行上限时结果标 truncated（原因 rows），第一条警告说明数字偏小、建议缩小范围", async () => {
  fake.reset();
  process.env.ONTOLOGY_LIVE_ENGINE_MAX_ROWS = "1000";
  fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 1100 }, (_, i) => ({ id: `gid://shopify/Order/${i}`, legacyResourceId: String(i), name: `#${i}`, createdAt: "2026-11-05T02:00:00Z", test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: "1", currencyCode: "CNY" } }, customer: null })));
  const r = await computeMetric(ctx, rt, { metric: "orders", period: NOV });
  assert.equal(r.truncated, true);
  assert.equal(r.total.value, 1000);
  assert.equal(r.coverage?.rows, 1000);
  assert.equal(r.coverage?.reason, "rows");
  assert.match(r.warnings[0].message, /结果被截断/);
  assert.match(r.warnings[0].message, /缩小日期范围/);
  delete process.env.ONTOLOGY_LIVE_ENGINE_MAX_ROWS;
});
