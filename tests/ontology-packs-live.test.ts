// 平台数据包跑通假平台（计划 M2-2）：四个包合并成公共本体并发布，实时查询每个包的类型——映射后的属性值、
// 分页（Meta cursor 两页、Google 按 7 天切块且每块翻页、Shopify /variables/after 三页、GA4 offset 三页）、日期切块、
// 币种（Meta CNY、Google Ads USD 分行不合计），指标数值与手算一致；平台识别与「缺什么连什么」的下一步。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 这里按块数、调用顺序验证切块、并行、降级与不完整的语义：固定用按天 / 按并发切块的取法；按页数切块（默认）见 tests/ontology-live-speed.test.ts
process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0";
// 这里验证逐块串行时的翻页、切块、降级与上限；按块并行取在 tests/ontology-live-parallel.test.ts
process.env.ONTOLOGY_LIVE_CONCURRENCY = "1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS, type FakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";
import type { StandardPlatform } from "../shared/ontology/standard-actions.ts";

await setupTestDb("ontology-packs-live");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { platformSources, applyPackFor } = await import("../server/ontology/packs/sources.ts");
const { mergeDefs } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");

const ws = "ws_onto_packs";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_packs", name: "Packs" });
const ids = await addFakeIntegrations(ctx, fake);
const SETTINGS = { meta_account_id: FAKE_IDS.metaAccount, google_customer_id: FAKE_IDS.googleCustomer, ga4_property_id: FAKE_IDS.ga4Property };
const PLATFORMS: StandardPlatform[] = ["meta", "google_ads", "shopify", "ga4"];

// ---------------------------------------------------------------- 数据（手算见各测试）

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from + "T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10));
const OCT = days("2026-10-01", 28);

function seed(f: FakePlatforms) {
  // Meta：4 个活动 × 28 天 = 112 行（每页 100 → 两页）。活动 i：每天花费 10i + 0.5，omni_purchase 3 次 / 价值 30i，purchase 2 次 / 价值 25i（不能相加）
  f.meta.campaigns.splice(0, Infinity, ...[1, 2, 3, 4].map((i) => ({ id: `2385${i}`, name: `Meta 活动 ${i}`, status: "ACTIVE", account_id: "1001", daily_budget: String(5000 * i) }) as never));
  f.meta.insights.splice(0, Infinity);
  for (const d of OCT)
    for (const i of [1, 2, 3, 4])
      f.meta.insights.push({
        campaign_id: `2385${i}`,
        campaign_name: `Meta 活动 ${i}`,
        date_start: d,
        spend: String(10 * i + 0.5),
        account_currency: "CNY",
        impressions: String(1000 * i),
        clicks: String(10 * i),
        actions: [
          { action_type: "purchase", value: "2" },
          { action_type: "omni_purchase", value: "3" },
        ],
        action_values: [
          { action_type: "purchase", value: String(25 * i) },
          { action_type: "omni_purchase", value: String(30 * i) },
        ],
      } as never);
  // Google Ads：2 个活动 × 28 天 = 56 行，每页 10 行；按 7 天切 4 块，每块 14 行 → 2 页，共 8 次调用。
  // 活动 j：每天 costMicros 5,000,000j + 250,000（5.25 / 10.25），转化价值 20j，币种 USD
  f.google.campaigns.splice(0, Infinity, ...[1, 2].map((j) => ({ campaign: { id: `900${j}`, name: `Google 活动 ${j}`, status: "ENABLED" } })));
  f.google.rows.splice(0, Infinity);
  for (const d of OCT)
    for (const j of [1, 2])
      f.google.rows.push({ campaign: { id: `900${j}`, name: `Google 活动 ${j}` }, segments: { date: d }, metrics: { costMicros: String(5_000_000 * j + 250_000), conversionsValue: 20 * j, clicks: String(4 * j), impressions: String(100 * j) } as never, customer: { currencyCode: "USD", id: FAKE_IDS.googleCustomer } as never });
  f.google.pageSize = 10;
  // Shopify：90 笔订单（每页 40 → 三页），订单 i 金额 100 + i，第 (i % 3) + 1 天；i % 15 == 0 是测试单，i % 20 == 0 已取消；奇数是首单
  f.shopify.orders.splice(
    0,
    Infinity,
    ...Array.from({ length: 90 }, (_, k) => {
      const i = k + 1;
      return {
        id: `gid://shopify/Order/${7000 + i}`,
        legacyResourceId: String(7000 + i),
        name: `#${2000 + i}`,
        createdAt: `2026-11-0${(i % 3) + 1}T02:00:00Z`,
        test: i % 15 === 0,
        cancelledAt: i % 20 === 0 ? "2026-11-05T00:00:00Z" : null,
        currencyCode: "CNY",
        sourceName: "web",
        email: `buyer${i}@example.com`,
        totalPriceSet: { shopMoney: { amount: `${100 + i}.00`, currencyCode: "CNY" } },
        customer: { id: `gid://shopify/Customer/${800 + (i % 10)}` },
        customerJourneySummary: { customerOrderIndex: i % 2 === 1 ? 1 : 2, lastVisit: { utmParameters: { source: i <= 30 ? "facebook" : "google", medium: "paid", campaign: "双11" } } },
      };
    }),
  );
  // 客户 10 个，其中 4 个下过 ≥ 2 单 → 新客复购率 40%
  f.shopify.customers.splice(
    0,
    Infinity,
    ...Array.from({ length: 10 }, (_, k) => ({ id: `gid://shopify/Customer/${800 + k}`, legacyResourceId: String(800 + k), createdAt: `2026-11-0${(k % 3) + 1}T03:00:00Z`, numberOfOrders: String(k < 4 ? 2 + k : 1), amountSpent: { amount: "100.0", currencyCode: "CNY" }, defaultEmailAddress: { emailAddress: `c${k}@example.com` } })),
  );
  // GA4：10 天 × 3 个来源 / 媒介 × 20 个活动名 = 600 行（每页 250 → 三页）；每行 10 次访问、4 次有效访问、1 次关键事件
  const SM = ["google / cpc", "facebook / paid_social", "(direct) / (none)"];
  f.ga4.rows.splice(0, Infinity);
  for (const d of days("2026-11-01", 10))
    for (const sm of SM)
      for (let c = 0; c < 20; c++)
        f.ga4.rows.push({ dimensionValues: [{ value: d.replace(/-/g, "") }, { value: sm }, { value: c === 0 ? "(not set)" : `活动 ${c}` }], metricValues: [{ value: "10" }, { value: "4" }, { value: "1" }] });
}

// ---------------------------------------------------------------- 识别与下一步

test("平台识别：四个假平台的集成按动作指纹认出来（地址是 127.0.0.1、名字不标准也行）；全都就绪时没有问题", async () => {
  const all = await platformSources(ctx, { settings: SETTINGS });
  // Ptengine 走 MCP（这里没有 MCP 连接，见 tests/ontology-ptengine.test.ts）：只看四个走集成的平台
  assert.deepEqual(all.map((s) => s.platform), [...PLATFORMS, "ptengine"]);
  const list = all.filter((s) => s.platform !== "ptengine");
  for (const s of list) {
    assert.equal(s.integration?.id, ids[s.platform], s.platform);
    assert.equal(s.integration?.connected, true);
    assert.deepEqual(s.integration?.missing, []);
    assert.deepEqual(s.problems, [], s.platform);
    assert.equal(s.ready, true);
    assert.ok(s.settings.every((x) => x.title && x.help));
  }
});

test("缺什么连什么：没有 Shopify → 用集成构建助手接入（预填标准动作）；Meta 集成少了动作 → 给这个集成补上；没连接 → 去连接；GA4 没填媒体资源 → 去填写", async () => {
  const { ctx: c2 } = await seedWorkspace({ workspaceId: "ws_onto_packs2", userId: "u_packs2", name: "Packs2" });
  const defs = fake.integrations();
  // Meta：名字和标识都乱写，少了 get_insights
  const metaData = { ...defs.meta.data, slug: "fb-xyz", actions: (defs.meta.data.actions as { name: string }[]).filter((a) => a.name !== "get_insights") };
  const meta = await addResource(c2, "integration", "我们的脸书", metaData, defs.meta.secret);
  // Google Ads：没有凭据 → 没连接
  const google = await addResource(c2, "integration", "Google Ads", defs.google_ads.data);
  // GA4：齐全，但设置里没有媒体资源编号
  await addResource(c2, "integration", "GA4", defs.ga4.data, defs.ga4.secret);
  const list = await platformSources(c2, { settings: { meta_account_id: FAKE_IDS.metaAccount, google_customer_id: FAKE_IDS.googleCustomer } });
  const by = Object.fromEntries(list.map((s) => [s.platform, s]));

  assert.equal(by.meta.integration?.id, meta.id);
  assert.deepEqual(by.meta.integration?.missing, ["get_insights"]);
  assert.deepEqual(by.meta.problems.map((p) => p.next), [{ kind: "add_actions", integrationId: meta.id, integration: "fb-xyz", name: "我们的脸书", platform: "meta", actions: ["get_insights"] }]);

  assert.deepEqual(by.google_ads.problems.map((p) => [p.code, p.next?.kind]), [["not_connected", "connect"]]);
  assert.equal((by.google_ads.problems[0].next as { integrationId: string }).integrationId, google.id);

  assert.equal(by.shopify.integration, null);
  assert.deepEqual(by.shopify.problems.map((p) => p.next), [{ kind: "build_integration", integration: "shopify", platform: "shopify", actions: ["count_orders", "get_shop", "list_customers", "list_orders", "list_products", "list_product_variants", "get_product_inventory"] }]);

  assert.deepEqual(by.ga4.problems.map((p) => p.next), [{ kind: "settings", setting: "ga4_property_id" }]);
  assert.equal(by.ga4.problems[0].params?.setting, "GA4 媒体资源编号");

  // 套用时片段跟着用户的集成标识走；默认设置补上
  const r = await applyPackFor(c2, "meta", { settings: { meta_account_id: FAKE_IDS.metaAccount } });
  assert.equal(r.integration?.id, meta.id);
  assert.ok(r.fragment.types.every((t) => (t.sources ?? []).every((s) => s.integration === "fb-xyz")));
  assert.equal(r.settings.meta_conversion_action, "omni_purchase");
});

// ---------------------------------------------------------------- 四个包合并、发布、实时查询

let rt: Awaited<ReturnType<typeof loadRuntime>>;

test("四个包合并成公共本体草稿并发布（过发布检查）；设置写回本体", async () => {
  await ensureCore(ctx);
  let def: OntologyDef = emptyDef();
  let settings: Record<string, string> = {};
  for (const p of PLATFORMS) {
    const r = await applyPackFor(ctx, p, { settings: SETTINGS, timezone: "Asia/Shanghai", currency: "CNY" });
    assert.deepEqual(r.problems, [], p);
    def = mergeDefs(def, r.fragment);
    settings = { ...settings, ...r.settings };
  }
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
  const core = await getOntology(ctx, "core");
  assert.equal(core.data.v, 1);
  rt = await loadRuntime(ctx, { ids: [core.id] });
  assert.equal(rt.settings.values.meta_conversion_action, "omni_purchase");
  seed(fake);
});

const OCT_RANGE = { from: "2026-10-01", to: "2026-10-28" };

test("Meta + Google Ads 每日花费：Meta cursor 两页（100 + 12）、Google 7 天一块共 4 块、每块两页；花费字符串转数字、micros ÷ 1e6；转化只取 omni_purchase", async () => {
  fake.reset();
  const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: OCT_RANGE });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, 112 + 56);
  assert.deepEqual(r.platforms, ["Meta", "Google Ads"]);
  const metaCalls = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
  assert.equal(metaCalls.length, 2);
  assert.equal(metaCalls[0].query.limit, "100");
  assert.equal(metaCalls[0].query.level, "campaign");
  assert.equal(metaCalls[0].query.time_increment, "1");
  assert.deepEqual(JSON.parse(metaCalls[0].query.time_range), { since: "2026-10-01", until: "2026-10-28" });
  const gCalls = fake.callsOf("google_ads").filter((c) => /segments\.date/.test(String(c.body?.query)));
  assert.equal(gCalls.length, 8);
  const chunks = [...new Set(gCalls.map((c) => /BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(String(c.body.query))!.slice(1).join("~")))];
  assert.deepEqual(chunks, ["2026-10-01~2026-10-07", "2026-10-08~2026-10-14", "2026-10-15~2026-10-21", "2026-10-22~2026-10-28"]);

  const m = r.rows.find((x) => x._platform === "meta" && x.campaign_id === "23852" && x.spend_date === "2026-10-05")!;
  assert.deepEqual([m.spend, m.impressions, m.clicks, m.conversions, m.conversion_value, m.currency, m.account_id], [20.5, 2000, 20, 3, 60, "CNY", "1001"]);
  const g = r.rows.find((x) => x._platform === "google_ads" && x.campaign_id === "9002" && x.spend_date === "2026-10-28")!;
  assert.deepEqual([g.spend, g.clicks, g.impressions, g.conversions, g.conversion_value, g.currency], [10.25, 8, 200, 0, 40, "USD"]);
});

test("花费与 ROAS（平台口径）按平台分：两个币种分行、不跨币种合计；数值与手算一致", async () => {
  fake.reset();
  const spend = await computeMetric(ctx, rt, { metric: "spend", groupBy: ["platform"], period: OCT_RANGE });
  // Meta：28 × Σ(10i + 0.5, i=1..4) = 28 × 102 = 2856（CNY）；Google：28 × (5.25 + 10.25) = 434（USD）
  assert.deepEqual(
    spend.rows.map((x) => [x.group.platform, x.currency, x.value]),
    [
      ["meta", "CNY", 2856],
      ["google_ads", "USD", 434],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
  );
  assert.equal(spend.total.value, null);
  assert.deepEqual(spend.totals!.map((x) => [x.currency, x.value]), [["CNY", 2856], ["USD", 434]]);
  assert.ok(spend.currencyWarning);

  const roas = await computeMetric(ctx, rt, { metric: "platform_roas", groupBy: ["platform"], period: OCT_RANGE });
  // Meta：28 × 30 × (1+2+3+4) = 8400 ÷ 2856；Google：28 × (20 + 40) = 1680 ÷ 434
  const by = Object.fromEntries(roas.rows.map((x) => [String(x.group.platform), x]));
  assert.equal(by.meta.numerator, 8400);
  assert.equal(by.meta.denominator, 2856);
  assert.ok(Math.abs(by.meta.value! - 8400 / 2856) < 1e-9);
  assert.ok(Math.abs(by.google_ads.value! - 1680 / 434) < 1e-9);

  // 只看 Meta：转化 = 28 天 × 4 个活动 × 3（omni_purchase），不是 3 + 2
  const conv = await computeMetric(ctx, rt, { metric: "platform_conversions", filters: { platform: "meta" }, period: OCT_RANGE });
  assert.equal(conv.total.value, 336);
  const ctr = await computeMetric(ctx, rt, { metric: "ctr", filters: { platform: "meta" }, period: OCT_RANGE });
  // 点击 28 × 10 × 10 = 2800；曝光 28 × 1000 × 10 = 280000
  assert.ok(Math.abs(ctr.total.value! - 0.01) < 1e-12);
  // 按活动分组（外键 platform + campaign_id → 广告活动）
  const byCampaign = await computeMetric(ctx, rt, { metric: "spend", groupBy: ["campaign"], filters: { platform: "meta" }, period: OCT_RANGE });
  assert.deepEqual(byCampaign.rows.map((x) => [(x.group.campaign as { title: string }).title, x.value]).sort(), [["Meta 活动 1", 294], ["Meta 活动 2", 574], ["Meta 活动 3", 854], ["Meta 活动 4", 1134]]);
});

test("广告活动：Meta 预算是最小单位 ÷ 100；两个平台的活动在同一个类型里", async () => {
  fake.reset();
  const r = await fetchLive(ctx, rt, "campaign", {});
  assert.deepEqual(
    r.rows.map((x) => [x._platform, x.external_id, x.status, x.daily_budget]).sort(),
    [
      ["google_ads", "9001", "enabled", null],
      ["google_ads", "9002", "enabled", null],
      ["meta", "23851", "active", 50],
      ["meta", "23852", "active", 100],
      ["meta", "23853", "active", 150],
      ["meta", "23854", "active", 200],
    ],
  );
});

const NOV3 = { from: "2026-11-01", to: "2026-11-03" };

test("Shopify 订单：/variables/after 翻三页（40 + 40 + 10）；有效订单数、订单金额、客单价、新客首单与手算一致；邮箱打码", async () => {
  fake.reset();
  const r = await fetchLive(ctx, rt, "order", { range: NOV3 });
  assert.equal(r.rows.length, 90);
  const calls = fake.callsOf("shopify").filter((c) => /orders\(/.test(String(c.body?.query)));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.variables.first, 40);
  assert.ok(calls[1].body.variables.after);
  const o1 = r.rows.find((x) => x.order_id === "7001")!;
  assert.deepEqual([o1.total, o1.currency, o1.customer_id, o1.customer_order_index, o1.is_test, o1.utm_source], [101, "CNY", "801", 1, false, "facebook"]);
  assert.notEqual(o1.email, "buyer1@example.com");
  assert.ok(!JSON.stringify(r.rows).includes("buyer1@example.com"));

  // 有效 = 90 − 测试 6（15…90）− 已取消 3（20、40、80；60 已算在测试里）= 81
  const orders = await computeMetric(ctx, rt, { metric: "orders", period: NOV3 });
  assert.equal(orders.total.value, 81);
  // Σ(100+i) = 13095；去掉测试 915、已取消 440 → 11740
  const total = await computeMetric(ctx, rt, { metric: "order_total", period: NOV3 });
  assert.equal(total.total.value, 11740);
  const aov = await computeMetric(ctx, rt, { metric: "aov", period: NOV3 });
  assert.ok(Math.abs(aov.total.value! - 11740 / 81) < 1e-9);
  // 首单：奇数 45 笔，去掉测试里的奇数 15、45、75 → 42
  const first = await computeMetric(ctx, rt, { metric: "first_orders", period: NOV3 });
  assert.equal(first.total.value, 42);
  // 按 UTM 来源：i ≤ 30 是 facebook
  const bySource = await computeMetric(ctx, rt, { metric: "orders", groupBy: ["utm_source"], period: NOV3 });
  // facebook：30 − 测试 2（15、30）− 已取消 1（20）= 27；google：81 − 27 = 54
  assert.deepEqual(bySource.rows.map((x) => [x.group.utm_source, x.value]).sort(), [["facebook", 27], ["google", 54]]);
});

test("Shopify 客户与新客复购率：10 个新客、4 个下过 ≥ 2 单 → 40%", async () => {
  fake.reset();
  const rate = await computeMetric(ctx, rt, { metric: "repeat_rate", period: NOV3 });
  assert.equal(rate.total.value, 0.4);
  const shop = await fetchLive(ctx, rt, "shop", {});
  assert.deepEqual([shop.rows[0].shop_id, shop.rows[0].currency, shop.rows[0].shop_timezone], ["1", "CNY", "Asia/Shanghai"]);
});

test("GA4：offset 翻三页（250 + 250 + 100，rowCount 600）；来源 / 媒介拆开；(not set) 保留；访问次数与有效访问率与手算一致", async () => {
  fake.reset();
  const range = { from: "2026-11-01", to: "2026-11-10" };
  const r = await fetchLive(ctx, rt, "session_daily", { range });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, 600);
  const calls = fake.callsOf("ga4");
  assert.deepEqual(calls.map((c) => [c.body.offset ?? 0, c.body.limit]), [[0, 250], [250, 250], [500, 250]]);
  assert.deepEqual(calls[0].body.dimensions.map((d: { name: string }) => d.name), ["date", "sessionSourceMedium", "sessionCampaignName"]);
  const ns = r.rows.filter((x) => x.campaign_name === "(not set)");
  assert.equal(ns.length, 30);
  const direct = r.rows.find((x) => x.source_medium === "(direct) / (none)")!;
  assert.deepEqual([direct.source, direct.medium], ["(direct)", "(none)"]);

  const sessions = await computeMetric(ctx, rt, { metric: "sessions", groupBy: ["source"], period: range });
  // 每个来源：10 天 × 20 个活动 × 10 次 = 2000
  assert.deepEqual(sessions.rows.map((x) => [x.group.source, x.value]).sort(), [["(direct)", 2000], ["facebook", 2000], ["google", 2000]]);
  const er = await computeMetric(ctx, rt, { metric: "engagement_rate", period: range });
  assert.ok(Math.abs(er.total.value! - 0.4) < 1e-12);
});

test("集成少了标准读动作时实时查询的下一步是「给这个集成补上」（add_actions），不是另建集成", async () => {
  const { updateResource } = await import("../server/store.ts");
  const defs = fake.integrations();
  await updateResource(ctx, ids.meta, "Meta Ads", { ...defs.meta.data, actions: (defs.meta.data.actions as { name: string }[]).filter((a) => a.name !== "get_insights") });
  const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: OCT_RANGE });
  const meta = r.sources.find((s) => s.id === "meta_insights")!;
  assert.equal(meta.error?.code, "action_missing");
  assert.deepEqual(meta.error?.next, { kind: "add_actions", integrationId: ids.meta, integration: "meta-ads", name: "Meta Ads", platform: "meta", actions: ["get_insights"] });
  assert.deepEqual(r.platforms, ["Google Ads"]);
});
