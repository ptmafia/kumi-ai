/**
 * 广告 × 网站的跨平台口径（P 流设计 §二 E，接 S 按需同步 docs/superpowers/specs/2026-10-25-s-design.md §8）：
 *   - 点击到站率 = 网站上按活动参数记到的访问 ÷ 广告点击（访问按 utm_campaign 归到广告活动，S 的归因）；
 *   - 点击留资率 = 留资数 ÷ 广告点击（同上）；
 *   - 每次到站访问成本 = 单次点击成本 ÷ 点击到站率（= 花费 ÷ 归到这个活动的访问）；
 *   - 每个留资成本（网站口径）= 单次点击成本 ÷ 点击留资率（= 花费 ÷ 归到这个活动的留资）。
 * 发布时标「要先把数据同步到 Kumi 才能算」；同步前问 → 不可算并写明要同步哪几类（对话里出 S 的同步确认卡）；同步后按广告活动直接给数；
 * 来源行写清两边各自是什么（花费、点击来自 Meta；访问、留资来自 Ptengine）。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { startFakePtengine, type PtRow } from "./helpers/fake-ptengine-mcp.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";

await setupTestDb("site-joint-metrics");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
const { addDays } = await import("../shared/ontology/time.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const today = dateInZone(Date.now(), "Asia/Shanghai");
const pt = await startFakePtengine({ today });
after(async () => {
  await fake.close();
  await pt.close();
  await teardownTestDb();
});
const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
const { saveDraft, getOntology, patchOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { metricSourceLabel } = await import("../shared/ontology/labels.ts");
const sync = await import("../server/ontology/sync.ts");

const ws = "ws_site_joint";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_sj_owner", name: "SJ" });
await addFakeIntegrations(ctx, fake, ["meta"]);
const mcp = await saveMcpConnection(ctx, { name: "Ptengine", data: { url: pt.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
await discoverMcp(ctx, mcp.id);
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });

// 近 10 天：Meta 两个活动（spring_sale 每天花 100、点 50；Summer Promo 每天花 60、点 30）；
// 网站上 spring_sale 每天 40 次访问、2 个留资，summer promo（大小写不同也对得上）每天 15 次访问、1 个留资，(not set) 的直接访问不算
const days = Array.from({ length: 10 }, (_, k) => addDays(today, -(k + 1)));
// 第三个活动 Brand Always On：名称和网站上的活动参数对不上，但落地页链接里带的是 utm_campaign=brand_ao（按落地页对上，和首页「今天」同一个规则）
const creative = (link: string) => ({ data: [{ id: "ad1", creative: { object_story_spec: { link_data: { link } } } }] });
fake.meta.campaigns.splice(
  0,
  Infinity,
  { id: "238500000701", name: "spring_sale", status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4) },
  { id: "238500000702", name: "Summer Promo", status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4) },
  { id: "238500000703", name: "Brand Always On", status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), ads: creative("https://kumi.example/lp?utm_source=facebook&utm_campaign=brand_ao") },
);
fake.meta.insights.splice(
  0,
  Infinity,
  ...days.flatMap((d) => [
    { campaign_id: "238500000701", campaign_name: "spring_sale", date_start: d, spend: "100", clicks: "50", account_currency: "CNY" } as never,
    { campaign_id: "238500000702", campaign_name: "Summer Promo", date_start: d, spend: "60", clicks: "30", account_currency: "CNY" } as never,
    { campaign_id: "238500000703", campaign_name: "Brand Always On", date_start: d, spend: "40", clicks: "20", account_currency: "CNY" } as never,
  ]),
);
const row = (date: string, campaign: string, sessions: number, leads: number): PtRow => ({ date, source_channel: "Campaign $$ facebook", campaign, landing_page: "/", sessions, users: sessions, bounced: 0, durationMs: 30_000, base: sessions, goals: { "goal-lead-1": leads } });
pt.rows.length = 0;
for (const d of days) pt.rows.push(row(d, "spring_sale", 40, 2), row(d, "summer promo", 15, 1), row(d, "brand_ao", 10, 0), { ...row(d, "", 100, 0), source_channel: "Direct" });

const settings = { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY", ptengine_profile_id: "pt_demo01", ptengine_goal_id: "goal-lead-1" };
const def = templateCore(templateOf("b2b"), { platforms: { meta: "meta-ads", ptengine: "ptengine" }, settings, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
{
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await patchOntology(ctx, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
  await publish(ctx, "core");
}
const coreId = (await getOntology(ctx, "core")).id;
const P10 = { from: days[9], to: days[0] };
const NAMES = ["click_to_visit_rate", "click_to_lead_rate", "cost_per_site_visit", "cost_per_site_lead"];
/** 派生指标是两个比率相除：小数点后很远的位数可能差一点（界面按两位小数写） */
const near = (a: unknown, b: number, what: string) => assert.ok(typeof a === "number" && Math.abs(a - b) < 1e-6, `${what}: ${a} ≠ ${b}`);
const title = (g: unknown) => (g && typeof g === "object" ? (g as { title: string }).title : g);

test("接了广告平台和 Ptengine：本体里有四个跨平台口径，发布时标「要先把数据同步到 Kumi 才能算」", async () => {
  const pub = ontologyData(await getOntology(ctx, "core")).published!;
  for (const n of NAMES) {
    const m = pub.metrics.find((x) => "name" in x && x.name === n) as { availability?: { live: boolean; reason?: string }; title: string } | undefined;
    assert.ok(m, n);
    assert.equal(m!.availability?.live, false, n);
    assert.match(m!.availability?.reason ?? "", /同步到 Kumi/, n);
  }
  // 只接 Ptengine（没有广告平台）时不加
  const solo = templateCore(templateOf("b2b"), { platforms: { ptengine: "ptengine" }, settings, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  for (const n of NAMES) assert.ok(!solo.metrics.some((x) => "name" in x && x.name === n), n);
});

test("还没同步：问到就说要先同步哪几类（对话里出同步确认卡），不悄悄算成别的数", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  await assert.rejects(computeMetric(ctx, rt, { metric: "cost_per_site_visit", groupBy: ["campaign"], period: P10 }), (e: any) => {
    assert.equal(e.code, "metric_unavailable");
    return true;
  });
  const { syncNeeds, findMetric } = await import("../server/ontology/metrics.ts");
  assert.deepEqual(syncNeeds(rt, findMetric(rt, "cost_per_site_visit")).sort(), ["ad_spend_daily", "campaign_visit_daily"]);
  assert.deepEqual(syncNeeds(rt, findMetric(rt, "cost_per_site_lead")).sort(), ["ad_spend_daily", "goal_conversion_daily"]);
});

test("同步之后：按广告活动直接给数；来源行写清两边各自是什么", async () => {
  await sync.startSync(ctx, { types: ["ad_spend_daily", "campaign_visit_daily", "goal_conversion_daily"], since: addDays(today, -12) });
  for (const t of ["ad_spend_daily", "campaign_visit_daily", "goal_conversion_daily"]) await sync.runSyncUntilIdle(ws, t);
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const rate = await computeMetric(ctx, rt, { metric: "click_to_visit_rate", groupBy: ["campaign"], period: P10 });
  const byC = Object.fromEntries(rate.rows.map((r) => [title(r.group.campaign), r]));
  assert.equal(byC.spring_sale.value, 0.8, "400 次访问 ÷ 500 次点击");
  assert.equal(byC["Summer Promo"].value, 0.5, "150 ÷ 300（活动参数大小写不同也对上）");
  assert.equal(byC["Brand Always On"].value, 0.5, "100 ÷ 200（名称对不上，按落地页链接里的活动参数 brand_ao 对上）");
  const cpv = await computeMetric(ctx, rt, { metric: "cost_per_site_visit", groupBy: ["campaign"], period: P10 });
  const v = Object.fromEntries(cpv.rows.map((r) => [title(r.group.campaign), r.value]));
  near(v.spring_sale, 2.5, "1000 ÷ 400");
  near(v["Summer Promo"], 4, "600 ÷ 150");
  const cpl = await computeMetric(ctx, rt, { metric: "cost_per_site_lead", groupBy: ["campaign"], period: P10 });
  const l = Object.fromEntries(cpl.rows.map((r) => [title(r.group.campaign), r.value]));
  near(l.spring_sale, 50, "1000 ÷ 20");
  near(l["Summer Promo"], 60, "600 ÷ 10");
  // 来源：两边各自是什么
  const label = metricSourceLabel(cpv.provenance, "zh");
  assert.match(label, /已同步/);
  assert.match(label, /花费、点击来自 Meta/, label);
  assert.match(label, /活动访问次数来自 Ptengine/, label);
  assert.match(metricSourceLabel(cpv.provenance, "en"), /from Ptengine/);
});

test("来源行（纯函数）：两边来源不同时分开写；只有一边时照旧", () => {
  const base = { title: "每次到站访问成本", perspective: "ours" as const, version: 1, scope: "core", mode: "stored" as const, synced: true as const, platforms: ["Meta", "Ptengine"] };
  assert.equal(metricSourceLabel({ ...base, parts: [{ what: ["花费", "点击"], platforms: ["Meta"] }, { what: ["活动访问次数"], platforms: ["Ptengine"] }] }, "zh"), "每次到站访问成本 · 自有口径 · 已同步：花费、点击来自 Meta；活动访问次数来自 Ptengine");
  assert.equal(metricSourceLabel({ ...base, mode: "live", synced: undefined, parts: [{ what: ["花费"], platforms: ["Meta", "Google Ads"] }, { what: ["访问"], platforms: ["Ptengine"] }] } as never, "en"), "每次到站访问成本 · First-party · Live: 花费 from Meta, Google Ads; 访问 from Ptengine");
  assert.equal(metricSourceLabel({ ...base, parts: [{ what: ["花费"], platforms: ["Meta"] }] }, "zh"), "每次到站访问成本 · 自有口径 · 已同步 · 含 Meta、Ptengine");
});

test("卡片来源行也分开写：compute_metric 结果里的两边来源带到卡片出处", async () => {
  const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
  const parts = [{ what: ["花费", "点击"], platforms: ["Meta"] }, { what: ["活动访问次数"], platforms: ["Ptengine"] }];
  const src = metricSourceOf({ metric: { name: "cost_per_site_visit", title: "每次到站访问成本" }, provenance: { title: "每次到站访问成本", perspective: "ours", version: 1, scope: "core", mode: "stored", synced: true, platforms: ["Meta", "Ptengine"], parts } })!;
  assert.deepEqual(src.parts, parts);
  assert.equal(metricSourceLabel({ ...src }, "zh"), "每次到站访问成本 · 自有口径 · 已同步：花费、点击来自 Meta；活动访问次数来自 Ptengine");
});
