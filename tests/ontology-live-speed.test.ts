// 实时取数提速（fix/stab-c1，3008 走查 P1-1：compute_metric 每次 21–44 秒，撞 60 秒截止时数字不全）：
// 1. 字段按需：只要花费时 Meta insights 不带 actions / action_values；ROAS 只带 action_values；
// 2. 按页数切块：7 天逐日一次取全段（limit 500），按这个来源每天多少行估块数；一页过大先退回约定页大小再按原规则拆；
// 3. 短期缓存与同查询合并：同一调用者同一查询 120 秒内直接复用（含今天的 60 秒），标「数据取于 N 秒前」；不跨用户；不完整的不缓存；写动作后失效；
// 4. 按平台限流：同一工作空间对同一个集成的在途调用有上限；429 / Meta 限流码退避后重试；
// 5. 数字不变：同一组问题，新取法（字段按需 + 按页数切块 + 缓存）与原取法（全部关掉）算出的结果逐项相同。
// 假平台按真实 Meta 只回 fields 里的字段（honorFields）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0"; // 每个用例自己开
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-live-speed");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive, pruneFields, costLimitedSource } = await import("../server/ontology/live.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
const { mergeDefs } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { resources } = await import("../server/store.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");

const ws = "ws_live_speed";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_speed", name: "Speed" });
const ctxB = { ...ctx, userId: "u_speed_b" };
await addFakeIntegrations(ctx, fake, ["meta", "google_ads"]);
await ensureCore(ctx);
let def: OntologyDef = emptyDef();
let settings: Record<string, string> = {};
for (const p of ["meta", "google_ads"] as const) {
  const r = await applyPackFor(ctx, p, { settings: { meta_account_id: FAKE_IDS.metaAccount, google_customer_id: FAKE_IDS.googleCustomer }, timezone: "Asia/Shanghai", currency: "CNY" });
  def = mergeDefs(def, r.fragment);
  settings = { ...settings, ...r.settings };
}
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
await patchOntology(ctx, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

// 40 个 Meta 活动 × 35 天：活动 c 第 d 天花费 c + 0.25d，omni_purchase 价值 3 倍（ROAS 3），purchase 是另一个口径（不能相加）
const day = (i: number) => new Date(Date.parse("2026-09-08T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
const CAMPAIGNS = 40;
const DAYS = 35;
fake.meta.insights.splice(0, Infinity);
for (let d = 0; d < DAYS; d++)
  for (let c = 1; c <= CAMPAIGNS; c++)
    fake.meta.insights.push({
      campaign_id: `2385${String(c).padStart(4, "0")}`,
      campaign_name: `活动 ${c}`,
      account_id: "1001",
      date_start: day(d),
      spend: (c + 0.25 * d).toFixed(2),
      account_currency: "CNY",
      impressions: String(1000 * c),
      clicks: String(10 * c),
      actions: [
        { action_type: "omni_purchase", value: "2" },
        { action_type: "purchase", value: "1" },
      ],
      action_values: [
        { action_type: "omni_purchase", value: (3 * (c + 0.25 * d)).toFixed(2) },
        { action_type: "purchase", value: "1" },
      ],
    } as never);
// Google Ads：2 个活动每天各 5 / 10（USD）——另一个来源，不受 Meta 的字段按需影响
fake.google.rows.splice(0, Infinity);
for (let d = 0; d < DAYS; d++)
  for (const j of [1, 2])
    fake.google.rows.push({ campaign: { id: `900${j}`, name: `Google 活动 ${j}` }, segments: { date: day(d) }, metrics: { costMicros: String(5_000_000 * j), conversionsValue: 20 * j, clicks: String(j), impressions: String(100 * j) } as never, customer: { currencyCode: "USD", id: FAKE_IDS.googleCustomer } as never });
fake.google.pageSize = 10_000;

const W7 = { from: "2026-10-06", to: "2026-10-12" };
const W30 = { from: "2026-09-13", to: "2026-10-12" };
/** 手算：活动 1..40 在第 d 天的花费合计 */
const daySpend = (d: number) => Array.from({ length: CAMPAIGNS }, (_, i) => i + 1 + 0.25 * d).reduce((a, x) => a + x, 0);
const dIndex = (date: string) => Math.round((Date.parse(date + "T00:00:00Z") - Date.parse("2026-09-08T00:00:00Z")) / 86_400_000);

const ENV = ["ONTOLOGY_LIVE_HEAVY_PAGE_MAX", "ONTOLOGY_LIVE_CACHE_TTL_MS", "ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS", "ONTOLOGY_LIVE_PRUNE_FIELDS", "ONTOLOGY_LIVE_PAGE_CHUNKS", "ONTOLOGY_LIVE_PLATFORM_CONCURRENCY", "ONTOLOGY_LIVE_TIMEOUT_MS", "ONTOLOGY_LIVE_SLOW_TIMEOUT_MS", "INTEGRATION_ENGINE_MAX_BYTES"];
beforeEach(() => {
  clearLiveCache();
  fake.reset();
  fake.honorFields.meta = true;
  for (const k of ENV) delete process.env[k];
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
});

const insightCalls = () => fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
const fieldsOf = (c: { query: Record<string, string> }) => c.query.fields.split(",").sort();

// ---------------------------------------------------------------- 1. 字段按需

test("字段按需：只问花费时 insights 不带 actions / action_values / 曝光 / 点击，编号、名称、日期、币种照带；数字与手算一致", async () => {
  const out = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } });
  assert.equal(out.truncated, false);
  for (const c of insightCalls()) {
    const f = fieldsOf(c);
    for (const heavy of ["actions", "action_values", "impressions", "clicks"]) assert.ok(!f.includes(heavy), `不带 ${heavy}：${f}`);
    for (const k of ["account_id", "account_currency", "campaign_id", "campaign_name", "date_start", "spend"]) assert.ok(f.includes(k), `带 ${k}`);
  }
  assert.equal(out.rows.length, 7);
  for (const r of out.rows) assert.equal(r.value, daySpend(dIndex(String(r.group.date))));
  assert.equal(out.total.value, [0, 1, 2, 3, 4, 5, 6].reduce((a, i) => a + daySpend(dIndex(W7.from) + i), 0));
});

test("字段按需：要重字段（actions / action_values）的指标一律带全部字段、共用一次取数——ROAS、转化数、转化价值、CPA 只取一次（r14「上个月转化」4 个指标各取一遍）；ROAS 正好是 3", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, groupBy: ["campaign"], filters: { platform: "meta" } });
  const f = fieldsOf(insightCalls()[0]);
  for (const k of ["actions", "action_values", "spend", "impressions", "clicks"]) assert.ok(f.includes(k), `带 ${k}：${f}`);
  assert.equal(out.rows.length, CAMPAIGNS);
  assert.ok(out.rows.every((r) => r.value === 3), "每个活动 ROAS 3");
  assert.equal(out.total.value, 3);
  const n = insightCalls().length;
  const conv = await computeMetric(ctx, rt, { metric: "platform_conversions", period: W7, filters: { platform: "meta" } });
  const value = await computeMetric(ctx, rt, { metric: "platform_conversion_value", period: W7, filters: { platform: "meta" } });
  const cpa = await computeMetric(ctx, rt, { metric: "platform_cpa", period: W7, groupBy: ["campaign"], filters: { platform: "meta" } });
  assert.equal(insightCalls().length, n, "后面三个指标直接用同一次取数");
  assert.equal(conv.total.value, CAMPAIGNS * 7 * 2);
  assert.ok(value.total.value! > 0 && cpa.rows.length === CAMPAIGNS);
  // 只问花费照旧不带重字段（另一次取数）
  await computeMetric(ctx, rt, { metric: "spend", period: W7, filters: { platform: "meta" } });
  const last = fieldsOf(insightCalls().at(-1)!);
  assert.ok(insightCalls().length > n && !last.includes("actions") && !last.includes("action_values"));
});

test("字段按需：不给要用的属性（交互式查询把整行给模型看）照样请求全部字段；Google Ads（GAQL 会省略全为 0 的行）不改查询", async () => {
  await fetchLive(ctx, rt, "ad_spend_daily", { range: W7 });
  const f = fieldsOf(insightCalls()[0]);
  for (const k of ["actions", "action_values", "impressions", "clicks", "spend"]) assert.ok(f.includes(k));
  fake.reset();
  fake.honorFields.meta = true;
  await computeMetric(ctx, rt, { metric: "spend", period: W7 });
  const g = fake.callsOf("google_ads").map((c) => c.body.query as string);
  assert.ok(g.length && g.every((q) => q.includes("metrics.conversions_value") && q.includes("metrics.clicks")), "GAQL 原样");
});

test("字段按需：主键、时间、标题与关系外键用到的属性即使写成数值类型也照样请求（不会因此丢行）", async () => {
  const t = rt.types.get("ad_spend_daily")!;
  const types = new Map(rt.types);
  types.set("ad_spend_daily", { ...t, properties: t.properties.map((p) => (p.name === "campaign_id" ? { ...p, type: "number" as const } : p)) });
  const r = await fetchLive(ctx, { ...rt, types } as never, "ad_spend_daily", { range: W7, sources: ["meta_insights"], fields: ["spend"], engine: true });
  const f = fieldsOf(insightCalls()[0]);
  assert.ok(f.includes("campaign_id"));
  assert.ok(!f.includes("actions"));
  assert.equal(r.rows.length, CAMPAIGNS * 7);
});

test("和上一期比：这一期与上一期同时取（r14「上个月转化」每个指标两段先后取、订单数 60 + 60 秒）；数字与先后取一致", async () => {
  const starts: number[] = [];
  fake.delayFn.meta = () => (starts.push(Date.now()), 300);
  const t0 = Date.now();
  const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, compare: "previous_period", filters: { platform: "meta" } });
  const ms = Date.now() - t0;
  assert.equal(insightCalls().length, 2, "两段各一次");
  assert.ok(Math.abs(starts[1] - starts[0]) < 200, `两段同时发出：相差 ${starts[1] - starts[0]} 毫秒`);
  assert.ok(ms < 550, `总耗时约一段：${ms} 毫秒`);
  assert.equal(out.total.value, 3);
  assert.equal(out.previous?.total.value, 3);
  assert.deepEqual(out.previous?.period, { from: "2026-09-29", to: "2026-10-05" });
});

test("和上一期比：按查询成本限流的来源（Shopify，一路一路取）两段照旧先后取，不互相抢额度", () => {
  const shop = { sources: [{ integration: "shopify", action: "list_orders" }] };
  const meta = { sources: [{ integration: "meta-ads", action: "get_insights" }] };
  assert.equal(costLimitedSource(shop as never), true);
  assert.equal(costLimitedSource(meta as never), false);
});

test("pruneFields：只去掉只被没用到的数值属性引用的字段；没被引用的字段、非数值属性的字段、带模板的列表都保留", () => {
  const props = [
    { name: "spend", type: "currency" },
    { name: "conversions", type: "number" },
    { name: "conversion_value", type: "currency" },
    { name: "campaign_id", type: "identifier" },
    { name: "currency", type: "text" },
  ] as never;
  const map = { spend: { path: "/spend" }, conversions: { path: "/actions", find: { where: {}, path: "/value" } }, conversion_value: { path: "/action_values" }, campaign_id: "/campaign_id", currency: "/account_currency", platform: { const: "meta" } };
  const input = { fields: "campaign_id,account_currency,date_start,spend,actions,action_values,extra" };
  assert.equal(pruneFields(input, "/fields", map, props, ["spend"]).fields, "campaign_id,account_currency,date_start,spend,extra");
  assert.equal(pruneFields(input, "/fields", map, props, ["spend", "conversions"]).fields, "campaign_id,account_currency,date_start,spend,actions,extra");
  assert.equal(pruneFields(input, "/fields", map, props, ["spend", "conversions", "conversion_value"]), input, "全都要：原样");
  const tpl = { fields: "{{setting.f}}" };
  assert.equal(pruneFields(tpl, "/fields", map, props, []), tpl);
  // 同一个字段被两个属性引用，其中一个用得到就保留
  const shared = { ...map, conversions: { path: "/action_values" } };
  assert.equal(pruneFields(input, "/fields", shared, props, ["conversions"]).fields, "campaign_id,account_currency,date_start,actions,action_values,extra");
});

// ---------------------------------------------------------------- 2. 按页数切块

test("按页数切块：7 天逐日一次取全段（limit 500，一页取完），不再切成 7 个单天块", async () => {
  const out = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } });
  const calls = insightCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.limit, "500");
  assert.equal(calls[0].query.time_increment, "1");
  assert.deepEqual(JSON.parse(calls[0].query.time_range), { since: W7.from, until: W7.to });
  assert.equal(out.rows.length, 7);
});

test("按页数切块：按这个来源上次每天多少行估块数——每天 40 行时 30 天切 3 块（每块一页）并行；每天多时切得更细", async () => {
  // 先取一次，记下每天 40 行
  await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } });
  fake.reset();
  fake.honorFields.meta = true;
  fake.delayMs.meta = 50;
  const out = await computeMetric(ctx, rt, { metric: "spend", period: W30, grain: "day", filters: { platform: "meta" } });
  const ranges = insightCalls().map((c) => JSON.parse(c.query.time_range)).map((t) => `${t.since}~${t.until}`).sort();
  assert.deepEqual(ranges, ["2026-09-13~2026-09-22", "2026-09-23~2026-10-02", "2026-10-03~2026-10-12"], "500 ÷ 40 = 12 天一页 → 分匀成 3 块 × 10 天");
  assert.equal(fake.maxInFlight.meta, 3, "3 块并行");
  assert.equal(out.rows.length, 30);
  assert.equal(out.total.value, Array.from({ length: 30 }, (_, i) => daySpend(dIndex(W30.from) + i)).reduce((a, x) => a + x, 0));
});

test("按页数切块：一页太大（每行带很长的 actions）→ 先退回约定的 100 条一页，结果完整、数字不变", async () => {
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "2000000";
  // 带 action_values 时页大小上限本来就是 100（fix/meta-day-400）；这里模拟放大到 500 的老配置，验证退回
  process.env.ONTOLOGY_LIVE_HEAVY_PAGE_MAX = "500";
  fake.honorFields.meta = false; // 加长的 actions 用 actions_pad 模拟，不在 fields 里
  fake.pad.meta = 8_000; // 每行约 8 KB：280 行 ≈ 2.2 MB 超限，100 行 ≈ 0.8 MB 装得下
  const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } });
  const limits = insightCalls().map((c) => c.query.limit);
  assert.equal(limits[0], "500");
  assert.equal(limits[1], "100", "第二次退回约定页大小");
  assert.ok(limits.slice(1).every((l) => l === "100"));
  assert.equal(out.truncated, false);
  assert.equal(out.rows.length, 7);
  assert.ok(out.rows.every((r) => r.value === 3));
});

// ---------------------------------------------------------------- 3. 缓存与合并

test("缓存：同一个人 2 分钟内问同样的问题不再调平台，结果一样，标「数据取于 N 秒前」；取数时间是当初那次", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  const a = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day" });
  const calls = fake.calls.length;
  assert.ok(calls > 0);
  assert.equal(a.dataAgeSeconds, undefined, "现取的没有");
  const b = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day" });
  assert.equal(fake.calls.length, calls, "没再调平台");
  assert.deepEqual(b.rows, a.rows);
  assert.deepEqual(b.totals ?? b.total, a.totals ?? a.total);
  assert.equal(b.fetchedAt, a.fetchedAt);
  assert.equal(typeof b.dataAgeSeconds, "number");
  // 换个期间、换个指标（字段不同）都重新取
  await computeMetric(ctx, rt, { metric: "spend", period: W30, grain: "day" });
  assert.ok(fake.calls.length > calls);
});

test("缓存不跨用户：另一个人问同样的问题照常取数", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  await computeMetric(ctx, rt, { metric: "spend", period: W7 });
  const n = fake.calls.length;
  await computeMetric(ctxB as never, rt, { metric: "spend", period: W7 });
  assert.ok(fake.calls.length > n);
});

test("缓存的结果是各自的一份：改了第一次拿到的行不影响后面的", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  const a = await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  (a.rows[0] as Record<string, unknown>).spend = -1;
  a.rows.length = 1;
  const b = await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  assert.equal(b.rows.length, CAMPAIGNS * 7);
  assert.notEqual(b.rows[0].spend, -1);
  assert.equal(typeof b.cacheAgeMs, "number");
});

test("同查询合并：同一个人同时问 5 次同样的问题，只取一次；其中一个取消，其余照常拿到", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  fake.delayMs.meta = 100;
  const ac = new AbortController();
  const ps = [computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" }, signal: ac.signal }), ...Array.from({ length: 4 }, () => computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } }))];
  setTimeout(() => ac.abort(), 20);
  const out = await Promise.allSettled(ps);
  assert.equal(out[0].status, "rejected");
  const ok = out.slice(1).map((o) => (o as PromiseFulfilledResult<Awaited<(typeof ps)[number]>>).value);
  assert.equal(insightCalls().length, 1, "只取了一次");
  for (const r of ok) assert.deepEqual(r.rows, ok[0].rows);
  assert.equal(ok[0].rows.length, 7);
});

test("不完整的结果不缓存：到时限截断后再问会重新取", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "150";
  fake.delayMs.meta = 400;
  const a = await computeMetric(ctx, rt, { metric: "spend", period: W7, filters: { platform: "meta" } });
  assert.equal(a.truncated, true);
  // 到时限的平台调用不中止、接着跑完（r15，tests/live-call-join-r15.test.ts）：等它们跑完，平台也变快了
  await new Promise((r) => setTimeout(r, 450));
  fake.delayMs.meta = 0;
  const b = await computeMetric(ctx, rt, { metric: "spend", period: W7, filters: { platform: "meta" } });
  assert.equal(b.truncated, false, "截断的结果没进缓存：再问取全");
});

test("含今天的查询缓存得更短（默认 60 秒，可配）：过期后重新取", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  process.env.ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS = "60";
  const today = dateInZone(Date.now(), "Asia/Shanghai");
  const range = { from: today, to: today };
  await fetchLive(ctx, rt, "ad_spend_daily", { range, sources: ["meta_insights"] });
  await fetchLive(ctx, rt, "ad_spend_daily", { range, sources: ["meta_insights"] });
  assert.equal(insightCalls().length, 1, "60 毫秒内命中");
  await new Promise((r) => setTimeout(r, 90));
  await fetchLive(ctx, rt, "ad_spend_daily", { range, sources: ["meta_insights"] });
  assert.equal(insightCalls().length, 2, "过期后重新取");
  // 不含今天的仍按 120 秒（整行带 actions：按 100 条一页分块取，调用不止一次）
  await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  const n = insightCalls().length;
  assert.ok(n > 2);
  await new Promise((r) => setTimeout(r, 90));
  await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  assert.equal(insightCalls().length, n);
});

test("写操作后失效：调用了集成的写动作（例如暂停活动）之后，同样的问题重新取数", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  await fetchLive(ctx, rt, "campaign", {});
  await fetchLive(ctx, rt, "campaign", {});
  const meta = (await resources(ctx, "integration")).find((r) => (r.data as { slug?: string }).slug === "meta-ads")!;
  const n = fake.callsOf("meta").length;
  assert.ok(n >= 1);
  const write = { ...meta, data: { ...meta.data, actions: [...meta.data.actions, { name: "pause", title: "pause", description: "", method: "POST", path: "/23850001", input: { type: "object", properties: { status: { type: "string" } } }, effect: "write" }] } };
  await callIntegration(ctx, write as never, "pause", { status: "PAUSED" });
  await fetchLive(ctx, rt, "campaign", {});
  assert.equal(fake.callsOf("meta").filter((c) => c.path.endsWith("/campaigns")).length, 2, "失效后重新取");
});

test("缓存可以关掉（ONTOLOGY_LIVE_CACHE_TTL_MS=0）：每次都取", async () => {
  await computeMetric(ctx, rt, { metric: "spend", period: W7, filters: { platform: "meta" } });
  await computeMetric(ctx, rt, { metric: "spend", period: W7, filters: { platform: "meta" } });
  assert.equal(insightCalls().length, 2);
});

// ---------------------------------------------------------------- 4. 按平台限流

test("按平台限流：同一工作空间对 Meta 同时在途的调用不超过上限（缓存没命中、几个问题同时来）", async () => {
  process.env.ONTOLOGY_LIVE_PLATFORM_CONCURRENCY = "2";
  process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0"; // 按天切块，单个问题就有 7 路
  fake.delayMs.meta = 30;
  const outs = await Promise.all([
    computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } }),
    computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } }),
  ]);
  assert.equal(fake.maxInFlight.meta, 2, JSON.stringify(fake.callsOf("meta").map((c) => c.path)));
  assert.ok(outs.every((o) => !o.truncated && o.rows.length === 7));
});

test("429 限流：退避约 1 秒后重试，结果完整；Meta 的限流码（HTTP 400 code 17）同样按限流退避重试，不当成动作有问题", async () => {
  fake.fail.meta = { status: 429, times: 1 };
  let t0 = Date.now();
  let r = await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, CAMPAIGNS * 7);
  assert.ok(Date.now() - t0 >= 900, "退避了");
  // 不出错时要几次调用（整行带 actions：按 100 条一页分块取）
  clearLiveCache();
  fake.reset();
  await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  const clean = insightCalls().length;
  clearLiveCache();
  fake.reset();
  fake.fail.meta = { status: 400, times: 1, body: { error: { message: "(#17) User request limit reached", type: "OAuthException", code: 17 } } };
  t0 = Date.now();
  r = await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] });
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, CAMPAIGNS * 7);
  assert.equal(insightCalls().length, clean + 1, "限流的那次重试一次");
  // 一直限流：如实报限流（不是平台错误）
  clearLiveCache();
  fake.reset();
  fake.fail.meta = { status: 400, body: { error: { message: "(#17) User request limit reached", type: "OAuthException", code: 17 } } };
  const e = await fetchLive(ctx, rt, "ad_spend_daily", { range: W7, sources: ["meta_insights"] }).catch((x) => x);
  assert.equal(e.details.sources[0].error.code, "rate_limited");
});

// ---------------------------------------------------------------- 5. 数字不变

test("数字不变：同一组问题，新取法（字段按需 + 按页数切块 + 缓存，问两遍）与原取法（全部关掉）结果逐项相同", async () => {
  const QUESTIONS = [
    { metric: "spend", period: W7, grain: "day" },
    { metric: "spend", period: W7 },
    { metric: "spend", period: { from: "2026-10-12", to: "2026-10-12" } },
    { metric: "spend", period: W30, grain: "day", groupBy: ["platform"] },
    { metric: "spend", period: W7, groupBy: ["campaign"] },
    { metric: "spend", period: W7, filters: { campaign_id: { in: ["23850003", "23850007"] } }, grain: "day" },
    { metric: "platform_roas", period: W7, groupBy: ["campaign"] },
    { metric: "platform_roas", period: W7, grain: "day" },
    { metric: "platform_conversions", period: W7, grain: "day" },
    { metric: "cpc", period: W7, groupBy: ["platform"] },
    { metric: "ctr", period: W7 },
    { metric: "spend", period: W7, compare: "previous_period" },
  ] as const;
  const pick = (o: Awaited<ReturnType<typeof computeMetric>>) => ({ rows: o.rows, total: o.total, totals: o.totals, truncated: o.truncated, sources: o.sources, currency: o.currency, warnings: o.warnings, previous: o.previous });
  const run = async () => {
    const out = [];
    for (const q of QUESTIONS) out.push(pick(await computeMetric(ctx, rt, q as never)));
    return out;
  };
  process.env.ONTOLOGY_LIVE_PRUNE_FIELDS = "0";
  process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0";
  const before = await run();
  const beforeCalls = insightCalls().length;
  delete process.env.ONTOLOGY_LIVE_PRUNE_FIELDS;
  delete process.env.ONTOLOGY_LIVE_PAGE_CHUNKS;
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  fake.reset();
  fake.honorFields.meta = true;
  const now = await run();
  const nowCalls = insightCalls().length;
  const again = await run();
  for (let i = 0; i < QUESTIONS.length; i++) {
    assert.deepEqual(now[i], before[i], `第 ${i + 1} 题：${JSON.stringify(QUESTIONS[i])}`);
    assert.deepEqual(again[i], before[i], `第 ${i + 1} 题（缓存）`);
  }
  assert.ok(nowCalls < beforeCalls, `调用次数减少：${beforeCalls} → ${nowCalls}`);
  assert.equal(insightCalls().length, nowCalls, "问第二遍全部命中缓存");
});
