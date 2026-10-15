// live 模式（计划 M1-6，设计 §1.8、§2.4）：本地假平台（Meta / Google Ads / Shopify / GA4 的标准读动作）——
// 运行时按绑定裁剪、翻页（Meta cursor、Shopify /variables/after、GA4 offset）、Google 按 7 天切块、下推与内存过滤、
// 截断与覆盖率（1,000 条 / 每个来源 ceil(条数 / 页大小) 次调用 / 20 秒）、个人信息打码、
// 一个来源失败其余照常、401 / 5xx / 429 / 超过 256 KB、缺集成引导到「集成构建」、没连接引导去连接、缺设置。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 这里按块数、调用顺序验证切块、并行、降级与不完整的语义：固定用按天 / 按并发切块的取法；按页数切块（默认）见 tests/ontology-live-speed.test.ts
process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0";
// 这里验证逐块串行时的翻页、切块、降级与上限；按块并行取在 tests/ontology-live-parallel.test.ts
process.env.ONTOLOGY_LIVE_CONCURRENCY = "1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, PROMO_DAYS, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-live");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive, LIVE_MAX_ROWS } = await import("../server/ontology/live.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { clearRuntimeCache } = await import("../server/ontology/runtime-cache.ts");

const ws = "ws_onto_live";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_live", name: "Live" });
const integrations = await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const promoId = await publishPromo(ctx);
seedDouble11(fake);
const RANGE = { from: "2026-11-01", to: "2026-11-11" };
const rtCore = await loadRuntime(ctx, { ids: [coreId] });

const order = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `gid://shopify/Order/${5000 + i}`,
  legacyResourceId: String(5000 + i),
  name: `#${1000 + i}`,
  createdAt: `2026-11-${String((i % 11) + 1).padStart(2, "0")}T02:00:00Z`,
  test: false,
  currencyCode: "CNY",
  email: `buyer${i}@example.com`,
  totalPriceSet: { shopMoney: { amount: String(100 + i), currencyCode: "CNY" } },
  customer: { id: `gid://shopify/Customer/${700 + (i % 50)}` },
  customerJourneySummary: { customerOrderIndex: 1 },
  ...extra,
});

test("运行时：绑定公共本体 → 全部类型与指标；只绑场景 → 场景 uses 的公共类型、reuse 的公共指标；设置来自公共本体", async () => {
  assert.equal(rtCore.core?.id, coreId);
  assert.equal(rtCore.coreBound, true);
  assert.ok(rtCore.types.has("session_daily") && rtCore.types.has("shop"));
  assert.ok(rtCore.metrics.has("roas") && rtCore.metrics.has("platform_roas"));
  assert.equal(rtCore.settings.values.meta_account_id, "act_1001");
  assert.equal(rtCore.metrics.get("platform_roas")!.v, 1);
  assert.ok(rtCore.metrics.get("platform_roas")!.definitionHash);

  const rtPromo = await loadRuntime(ctx, { ids: [promoId] });
  assert.equal(rtPromo.coreBound, false);
  assert.deepEqual([...rtPromo.types.keys()].sort(), ["ad_spend_daily", "campaign", "marketing_initiative", "order"]);
  assert.deepEqual([...rtPromo.links.keys()].sort(), ["initiative_campaigns", "spend_campaign"], "两端都在范围里的关系才留");
  // 只绑场景：复用的公共指标，加上度量落在场景引用的公共类型上的公共指标（走查 10 阻断 2，shared/ontology/scope.ts）
  assert.deepEqual([...rtPromo.metrics.keys()].sort(), ["net_sales", "orders", "platform_conversion_value", "platform_roas", "roas", "spend"]);
  assert.deepEqual(rtPromo.metrics.get("spend")!.reusedBy, ["promo"], "显式复用的仍记着是哪个场景复用的");
  assert.deepEqual(rtPromo.metrics.get("platform_roas")!.reusedBy, ["promo"]);
  assert.equal(rtPromo.scenarios[0].title, "大促复盘");
  assert.equal(rtPromo.settings.timezone, "Asia/Shanghai", "只绑场景时设置仍取公共本体的");

  // 看不到 / 不存在的跳过
  const rtNone = await loadRuntime(ctx, { ids: ["ontology_nope"] });
  assert.deepEqual(rtNone.skipped, [{ id: "ontology_nope", reason: "not_found" }]);
  assert.equal(rtNone.types.size, 0);
});

test("Meta + Google Ads 合并：Meta cursor 一页、Google 按 7 天切块且每块翻页；数值按类型转成数字、find 取购买价值", async () => {
  fake.reset();
  fake.google.pageSize = 20;
  const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, 9 * 11 + 6 * 11);
  assert.deepEqual(r.platforms, ["Meta", "Google Ads"]);
  assert.deepEqual(r.coverage, { rows: 165, ratio: 1 });
  // Google：两块（11-01–07、11-08–11），每块按 nextPageToken 翻页：42 行 3 页 + 24 行 2 页
  const g = fake.callsOf("google_ads");
  assert.equal(g.length, 5);
  const between = g.map((c) => /BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(c.body.query)!.slice(1).join("~"));
  assert.deepEqual(between, ["2026-11-01~2026-11-07", "2026-11-01~2026-11-07", "2026-11-01~2026-11-07", "2026-11-08~2026-11-11", "2026-11-08~2026-11-11"]);
  assert.equal(g[0].body.pageToken, undefined);
  assert.ok(g[1].body.pageToken, "第二页带上 nextPageToken");
  const report = r.sources.find((s) => s.id === "google_spend")!;
  assert.equal(report.calls, 5);
  // Meta：time_range 与 limit 进查询串
  const m = fake.callsOf("meta");
  assert.equal(m.length, 1);
  assert.deepEqual(JSON.parse(m[0].query.time_range), { since: "2026-11-01", until: "2026-11-11" });
  assert.equal(m[0].query.limit, "100");
  const m3 = r.rows.find((x) => x.platform === "meta" && x.campaign_id === metaCampaignId("m3") && x.spend_date === "2026-11-05")!;
  assert.equal(m3.spend, 30);
  assert.equal(m3.conversion_value, 90, "action_values 里按 action_type=purchase 取");
  assert.equal(m3._oid, objectId(ws, "ad_spend_daily", `meta|${metaCampaignId("m3")}|2026-11-05`));
  const m9 = r.rows.find((x) => x.campaign_id === metaCampaignId("m9"))!;
  assert.equal(m9.conversion_value, 0, "没有购买转化 → default 0");
  const g2 = r.rows.find((x) => x.platform === "google_ads" && x.campaign_id === googleCampaignId("g2") && x.spend_date === "2026-11-11")!;
  assert.equal(g2.spend, 10, "costMicros × 0.000001");
  assert.equal(g2.currency, "CNY");
  fake.google.pageSize = 10_000;
});

test("下推与内存过滤：campaign_id in → Meta 的 filtering；Google 不支持下推，在内存里过滤；结果只含条件里的活动", async () => {
  fake.reset();
  const ids = [metaCampaignId("m1"), metaCampaignId("m2"), googleCampaignId("g1")];
  const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, where: { campaign_id: { in: ids } } });
  assert.equal(r.rows.length, 3 * 11);
  assert.deepEqual([...new Set(r.rows.map((x) => x.campaign_id))].sort(), [...ids].sort());
  const filtering = JSON.parse(fake.callsOf("meta")[0].query.filtering);
  assert.deepEqual(filtering, [{ field: "campaign.id", operator: "IN", value: ids }]);
  // 日期范围在内存里也补一次：只要 11-03
  const one = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: { from: "2026-11-03", to: "2026-11-03" }, where: { platform: "google_ads", spend: { gte: 20 } } });
  assert.deepEqual(one.rows.map((x) => x.campaign_id).sort(), [googleCampaignId("g4"), googleCampaignId("g5"), googleCampaignId("g6")]);
  // 不认识的属性 400；个人信息只能按完整值筛
  await assert.rejects(fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, where: { nope: 1 } }), (e: any) => e.status === 400 && e.code === "unknown_property");
  await assert.rejects(fetchLive(ctx, rtCore, "order", { range: RANGE, where: { email: { contains: "buyer" } } }), (e: any) => e.status === 400 && e.code === "pii_filter");
});

test("Shopify：客户端凭据换令牌、游标写在 /variables/after、每页 40 条；邮箱打码；datetime 按指标时区过滤（下推两边各放宽一天）", async () => {
  fake.reset();
  fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 100 }, (_, i) => order(i)));
  // 一条在上海时间 11-12 00:30（UTC 11-11 16:30）：不在 11-01–11-11 里
  fake.shopify.orders.push(order(100, { createdAt: "2026-11-11T16:30:00Z" }));
  const r = await fetchLive(ctx, rtCore, "order", { range: RANGE });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, 100);
  const calls = fake.callsOf("shopify");
  assert.equal(calls.length, 3, "101 条按 40 条一页 = 3 次");
  assert.equal(calls[0].body.variables.first, 40);
  assert.equal(calls[0].body.variables.after, undefined);
  assert.ok(calls[1].body.variables.after, "第二页的游标写进 variables.after");
  assert.equal(calls[0].body.variables.query, "created_at:>=2026-10-31 created_at:<=2026-11-12");
  assert.ok(calls[0].body.query.startsWith("query KumiListOrders"), "固定查询由集成定义的 const 强制");
  assert.equal(fake.callsOf("token" as never).length, 1, "客户端凭据只换一次令牌");
  const first = r.rows.find((x) => x.order_name === "#1000")!;
  assert.equal(first.email, "b***@example.com");
  assert.equal(first.total, 100);
  assert.equal(first.customer_id, "700");
  assert.equal(first.is_test, false);
  assert.ok(!JSON.stringify(r).includes("buyer0@"), "原始邮箱不出现在结果里");
});

test("截断：Shopify 订单 1,200 条 → 25 次调用、1,000 条、truncated；GA4 offset 分页的覆盖率按总数算", async () => {
  fake.reset();
  fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 1200 }, (_, i) => order(i)));
  const r = await fetchLive(ctx, rtCore, "order", { range: RANGE });
  assert.equal(r.truncated, true);
  assert.equal(r.rows.length, LIVE_MAX_ROWS);
  assert.equal(fake.callsOf("shopify").length, 25);
  assert.equal(r.coverage.rows, 1000);
  assert.equal(r.coverage.ratio, null, "游标分页不知道总数");

  fake.reset();
  fake.ga4.rows.splice(0, Infinity, ...PROMO_DAYS.flatMap((d) => ["Organic Search", "Paid Social", "Direct"].map((ch, k) => ({ dimensionValues: [{ value: d.replace(/-/g, "") }, { value: ch }], metricValues: [{ value: String(100 + k) }] }))));
  const all = await fetchLive(ctx, rtCore, "session_daily", { range: RANGE });
  assert.equal(all.rows.length, 33);
  assert.equal(all.truncated, false);
  assert.equal(fake.callsOf("ga4")[0].body.limit, 1000);
  assert.equal(fake.callsOf("ga4")[0].body.offset, undefined);
  const part = await fetchLive(ctx, rtCore, "session_daily", { range: RANGE, limit: 11 });
  assert.equal(part.truncated, true);
  assert.equal(part.rows.length, 11);
  assert.equal(part.coverage.ratio, 1 / 3);
});

test("切块的覆盖率与 budget：只用 Google、30 天、最多 100 条、每页 10 条 → 预算 6 次（按 50 条一页估 2 次 + 5 块各至少一次 − 1），第一块翻 5 页取完、第二块取 1 页就停；覆盖到 11-07", async () => {
  fake.reset();
  fake.google.pageSize = 10;
  try {
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: { from: "2026-11-01", to: "2026-11-30" }, limit: 100, sources: ["google_spend"] });
    assert.equal(fake.callsOf("google_ads").length, 6);
    assert.equal(r.truncated, true);
    assert.equal(r.sources[0].stopped, "budget");
    assert.equal(r.coverage.reason, "budget");
    assert.equal(r.coverage.through, "2026-11-07");
    assert.equal(r.coverage.ratio, 7 / 30);
    assert.deepEqual(r.platforms, ["Google Ads"]);
  } finally {
    fake.google.pageSize = 10_000;
  }
});

test("一个来源失败其余照常：Meta 401 → 引导重新连接；Google 503 → 稍后再试；两个都失败才整次失败", async () => {
  fake.reset();
  fake.fail.meta = { status: 401 };
  const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE });
  assert.deepEqual(r.platforms, ["Google Ads"]);
  assert.equal(r.rows.length, 66);
  const meta = r.sources.find((s) => s.id === "meta_insights")!;
  assert.equal(meta.error?.code, "auth_failed");
  assert.equal(meta.error?.status, 401);
  assert.deepEqual(meta.error?.next, { kind: "connect", integrationId: integrations.meta, connectUrl: `#/connections/integrations?id=${integrations.meta}` });
  assert.ok(r.warnings.some((w) => w.message.includes("拒绝了这次查询")));
  assert.ok(!JSON.stringify(r).includes("Invalid OAuth"), "平台原文不进结果");

  fake.fail.google_ads = { status: 503 };
  await assert.rejects(fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE }), (e: any) => {
    assert.equal(e.status, 502);
    assert.equal(e.code, "live_failed");
    assert.deepEqual(e.details.sources.map((s: any) => s.error.code), ["auth_failed", "platform_error"]);
    return true;
  });
  fake.reset();
  fake.fail.google_ads = { status: 429 };
  const r2 = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE });
  assert.equal(r2.sources.find((s) => s.id === "google_spend")!.error?.code, "rate_limited");
  assert.deepEqual(r2.platforms, ["Meta"]);
});

test("单次响应超过 256 KB（Meta 每行带很长的 actions）：本体取数不按给模型的上限截断，一次取完、结果完整", async () => {
  fake.reset();
  fake.pad.meta = 5000; // 99 行 × 约 5 KB ≈ 500 KB
  const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] });
  const meta = r.sources.find((s) => s.id === "meta_insights")!;
  assert.equal(meta.error, undefined);
  assert.equal(r.rows.length, 99);
  assert.equal(r.truncated, false);
  assert.equal(meta.calls, 1);
  assert.equal(meta.adjusted, undefined, "没有降级");
  fake.reset();
});

test("仍然过大：自动把日期范围二分重试，后面的日期块按学到的跨度切；结果完整、覆盖率 1、降级记在来源报告里", async () => {
  fake.reset();
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "600000";
  fake.pad.meta = 20_000; // 一天 9 行 ≈ 180 KB；3 天 ≈ 540 KB；6 天 ≈ 1 MB
  try {
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] });
    const meta = r.sources.find((s) => s.id === "meta_insights")!;
    assert.equal(meta.error, undefined);
    assert.equal(r.rows.length, 99, "9 个活动 × 11 天，一条不少");
    assert.equal(new Set(r.rows.map((x) => x._oid)).size, 99);
    assert.equal(r.truncated, false);
    assert.deepEqual(r.coverage, { rows: 99, ratio: 1 });
    assert.deepEqual(meta.adjusted, { retries: 2, rangeDays: 3 });
    const ranges = fake.callsOf("meta").map((c) => JSON.parse(c.query.time_range)).map((t) => `${t.since}~${t.until}`);
    assert.deepEqual(ranges, ["2026-11-01~2026-11-11", "2026-11-01~2026-11-06", "2026-11-01~2026-11-03", "2026-11-04~2026-11-06", "2026-11-07~2026-11-09", "2026-11-10~2026-11-11"]);
  } finally {
    delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
    fake.reset();
  }
});

test("单日仍然过大：按页大小减半重试（游标位置不变），直到装得下", async () => {
  fake.reset();
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "600000";
  fake.pad.meta = 150_000; // 一天 9 行 ≈ 1.35 MB；3 行 ≈ 450 KB
  try {
    const day = { from: "2026-11-05", to: "2026-11-05" };
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: day, sources: ["meta_insights"] });
    const meta = r.sources.find((s) => s.id === "meta_insights")!;
    assert.equal(meta.error, undefined);
    assert.equal(r.rows.length, 9);
    assert.equal(r.truncated, false);
    assert.deepEqual(meta.adjusted, { retries: 5, pageSize: 3 });
    assert.deepEqual(fake.callsOf("meta").map((c) => c.query.limit), ["100", "50", "25", "12", "6", "3", "3", "3"]);
  } finally {
    delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
    fake.reset();
  }
});

test("Meta 嫌这次要的数据太多（code 100 / subcode 1487534）：同样自动按日期拆小重试，不当成平台错误", async () => {
  fake.reset();
  fake.fail.meta = { status: 400, times: 1, body: { error: { message: "Please reduce the amount of data you're asking for, then retry your request", type: "OAuthException", code: 100, error_subcode: 1487534 } } };
  try {
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] });
    const meta = r.sources.find((s) => s.id === "meta_insights")!;
    assert.equal(meta.error, undefined);
    assert.equal(r.rows.length, 99);
    assert.deepEqual(meta.adjusted, { retries: 1, rangeDays: 6 });
    // 别的 400 仍是平台错误
    fake.reset();
    fake.fail.meta = { status: 400, times: 1 };
    const r2 = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] }).catch((e) => e);
    assert.equal(r2.details.sources[0].error.code, "platform_error");
  } finally {
    fake.reset();
  }
});

test("降级手段用尽：拆到单日、页大小减到 1 仍过大 → 报人看得懂的原因、系统已试过的事和唯一要做的事；不支持调页大小的来源同样说明", async () => {
  fake.reset();
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "100000";
  fake.big.meta = true; // 不管怎么拆，每次都回 300 KB
  fake.big.google_ads = true;
  try {
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE }).catch((e) => e);
    assert.equal(r.code, "live_failed");
    const meta = r.details.sources.find((s: any) => s.id === "meta_insights");
    assert.equal(meta.error.code, "too_large");
    assert.equal(meta.error.next.kind, "fix_integration");
    assert.match(meta.error.message, /单日.*每页条数减到 \{size\} 条.*去掉用不到的字段/);
    assert.deepEqual(meta.error.params, { name: "Meta Ads", limit: "98 KB", day: "2026-11-01", size: 1 });
    assert.deepEqual(fake.callsOf("meta").map((c) => c.query.limit), ["100", "100", "100", "100", "100", "50", "25", "12", "6", "3", "1"]);
    const google = r.details.sources.find((s: any) => s.id === "google_spend");
    assert.equal(google.error.code, "too_large");
    assert.match(google.error.message, /不支持调小每页条数/);
    assert.equal(google.error.params.day, "2026-11-01");
    const { translate } = await import("../shared/i18n/index.ts");
    assert.ok(!/[\u4e00-\u9fff]/.test(translate("en", meta.error.message, meta.error.params).replace(meta.error.params.name, "")), "有英文翻译");
  } finally {
    delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
    fake.reset();
  }
});

test("超过总时长：慢的来源标截断并警告，快的照常", async () => {
  fake.reset();
  process.env.ONTOLOGY_LIVE_TIMEOUT_MS = "300";
  fake.delayMs.meta = 1500;
  try {
    const r = await fetchLive(ctx, rtCore, "ad_spend_daily", { range: RANGE });
    assert.equal(r.truncated, true);
    assert.deepEqual(r.platforms, ["Google Ads"]);
    assert.ok(r.warnings.some((w) => w.message.includes("秒")));
    assert.equal(r.sources.find((s) => s.id === "meta_insights")!.stopped, "deadline");
  } finally {
    delete process.env.ONTOLOGY_LIVE_TIMEOUT_MS;
    fake.reset();
  }
});

test("没给日期范围：调用要日期时按最近 30 天查并提醒；按订单号下推（不再需要日期）", async () => {
  fake.reset();
  const r = await fetchLive(ctx, rtCore, "ad_spend_daily", {});
  assert.ok(r.range);
  assert.ok(r.warnings.some((w) => w.params?.days === 30));
  fake.reset();
  fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 5 }, (_, i) => order(i)));
  const one = await fetchLive(ctx, rtCore, "order", { where: { order_name: "#1003" } });
  assert.equal(one.range, undefined);
  assert.deepEqual(one.rows.map((x) => x.order_name), ["#1003"]);
  assert.equal(fake.callsOf("shopify")[0].body.variables.query, "name:#1003");
});

test("缺集成 → 引导到「集成构建」；没连接 → 引导去连接；缺设置 → 引导去填；团队维护的类型不按实时查", async () => {
  const ws2 = "ws_onto_live2";
  const { ctx: c2 } = await seedWorkspace({ workspaceId: ws2, userId: "u_live2", name: "Live2" });
  // 只有 Meta 与没填凭据的 Shopify
  const { addResource } = await import("../server/store.ts");
  const defs = fake.integrations();
  await addResource(c2, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
  const shopId = (await addResource(c2, "integration", defs.shopify.name, defs.shopify.data)).id;
  // 发布要求来源集成都在：先建齐，发布后删掉 Google / GA4
  const g = await addResource(c2, "integration", defs.google_ads.name, defs.google_ads.data, defs.google_ads.secret);
  const ga = await addResource(c2, "integration", defs.ga4.name, defs.ga4.data, defs.ga4.secret);
  await publishDtcCore(c2, undefined, { values: { google_customer_id: "1234567890" } });
  const { trashAsset } = await import("../server/assets/repo.ts");
  await trashAsset(c2, g.id);
  await trashAsset(c2, ga.id);
  clearRuntimeCache();
  const rt2 = await loadRuntime(c2, { ids: ["core"] });

  await assert.rejects(fetchLive(c2, rt2, "session_daily", { range: RANGE }), (e: any) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, "integration_missing");
    assert.match(e.message, /还没有集成「ga4」.*集成构建/);
    assert.deepEqual(e.details.next, { kind: "build_integration", integration: "ga4", platform: "ga4" });
    return true;
  });
  await assert.rejects(fetchLive(c2, rt2, "order", { range: RANGE }), (e: any) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, "integration_not_connected");
    assert.deepEqual(e.details.next, { kind: "connect", integrationId: shopId, connectUrl: `#/connections/integrations?id=${shopId}` });
    return true;
  });
  // 广告活动：Meta 缺设置 meta_account_id → 引导去填；Google 集成没了 → 引导建
  await assert.rejects(fetchLive(c2, rt2, "campaign", {}), (e: any) => {
    const codes = e.details.sources.map((s: any) => [s.id, s.error.code, s.error.next?.kind]);
    assert.deepEqual(codes, [
      ["meta_campaigns", "input", "settings"],
      ["google_campaigns", "integration_missing", "build_integration"],
    ]);
    return true;
  });
  await assert.rejects(fetchLive(c2, rt2, "marketing_initiative", {}), (e: any) => e.status === 400 && e.code === "not_live");
});

test("同一个来源类型的手动关联可以指向 live 对象：_oid 与 stored 同一算法（META_PROMO / GOOGLE_PROMO 夹具）", async () => {
  fake.reset();
  const r = await fetchLive(ctx, rtCore, "campaign", {});
  assert.equal(r.rows.length, META_PROMO.length + 1 + GOOGLE_PROMO.length);
  const m1 = r.rows.find((x) => x.external_id === metaCampaignId("m1"))!;
  assert.equal(m1._oid, objectId(ws, "campaign", `meta|${metaCampaignId("m1")}`));
  assert.equal(m1.status, "active");
  // _oid 能当条件（在内存里过滤）
  const only = await fetchLive(ctx, rtCore, "campaign", { where: { _oid: m1._oid } });
  assert.deepEqual(only.rows.map((x) => x.name), ["双11 Meta m1"]);
});
