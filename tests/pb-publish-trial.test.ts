/**
 * 发布前拦住坏口径（本体实测 2026-10-27 P0-2：Gemini 把「ROAS（自有口径）」的分子换成一个没有数据的新字段，发布后分子、分母都是 0，
 * 团队指标被改坏了，确认卡上看不出来）：发布检查对这次改了口径的指标用最近 30 天试算——
 *   - 改之前算得出数、改之后分子 / 分母取不到数（0 ÷ 0、全空）：拦下，用业务话写原因和改法（有现成的同名指标时点名用它）；
 *   - 分子有数、分母一直是 0：拦下；
 *   - 正常的改动照常能发布；默认本体、自动应用、回滚不试算。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, withStoreMetrics } from "./helpers/ontology-live.ts";

await setupTestDb("pb-publish-trial");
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
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { translate } = await import("../shared/i18n/index.ts");
const sync = await import("../server/ontology/sync.ts");

const ws = "ws_pb_publish_trial";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_pt_owner", name: "PT" });
await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx, (d) => {
  withStoreMetrics(d);
  const roas = d.metrics.find((m) => "name" in m && m.name === "roas") as { title: string; dimensions: string[] };
  roas.title = "ROAS（自有口径）";
  roas.dimensions = ["date", "platform", "campaign"];
});
sync._setSyncHooks({ continue: async () => {}, notify: async () => {} });

const today = dateInZone(Date.now(), "Asia/Shanghai");
const money = (n: number) => ({ shopMoney: { amount: String(n), currencyCode: "CNY" } });
fake.shopify.orders.splice(
  0,
  Infinity,
  ...Array.from({ length: 12 }, (_, k) => ({ id: `gid://shopify/Order/${k + 1}`, legacyResourceId: String(k + 1), name: `#${k + 1}`, createdAt: `${addDays(today, -(k + 1))}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: money(120), subtotalPriceSet: money(100), totalRefundedSet: money(k % 4 === 0 ? 100 : 0), customer: null, customerJourneySummary: { lastVisit: { utmParameters: { campaign: "spring_sale" } } } })),
);
fake.meta.insights.splice(0, Infinity, ...Array.from({ length: 12 }, (_, k) => ({ campaign_id: metaCampaignId("m1"), campaign_name: "spring_sale", date_start: addDays(today, -(k + 1)), spend: "50", account_currency: "CNY" })));
fake.google.rows.splice(0, Infinity);
await sync.startSync(ctx, { types: ["order", "ad_spend_daily"], since: addDays(today, -40) });
await sync.runSyncUntilIdle(ws, "order");
await sync.runSyncUntilIdle(ws, "ad_spend_daily");

/** 把草稿改成 edit 之后的样子（从已发布的定义起改） */
async function draftWith(edit: (d: any) => void) {
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.published ?? cur.data.draft);
  edit(def);
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
}
const trialIssues = (c: { problems: { code: string; path: string; message: string; params?: Record<string, unknown> }[] }) => c.problems.filter((p) => p.code === "trial_empty");

test("前提：同步好以后 ROAS（自有口径）算得出数", async () => {
  const rt = await loadRuntime(ctx, { ids: ["core"] });
  const r = await computeMetric(ctx, rt, { metric: "roas", period: "last_30_days" });
  assert.ok(typeof r.total?.value === "number" && r.total.value > 0, JSON.stringify(r.total));
});

test("Gemini 那一版：分子换成一个没有数据的新字段 → 发布检查拦下，写明改之前是多少、改法里点名现成的「净销售额（扣退款）」", async () => {
  await draftWith((d) => {
    const order = d.types.find((t: any) => t.name === "order");
    order.properties.push({ name: "net_sales_after_refunds", title: "净销售额（扣退款）", type: "number", description: "订单金额减去退款金额" });
    d.measures.push({ name: "net_sales_after_refunds", on: "order", agg: "sum", property: "net_sales_after_refunds", title: "净销售额（扣退款）", description: "ROAS 的分子" });
    const roas = d.metrics.find((m: any) => m.name === "roas");
    roas.numerator = "net_sales_after_refunds";
    roas.title = "ROAS（自有口径，扣退款）";
  });
  const c = await publishCheck(ctx, "core");
  const hit = trialIssues(c);
  assert.equal(hit.length, 1, JSON.stringify(c.problems));
  const zh = translate("zh", hit[0].message, hit[0].params as never);
  assert.match(zh, /ROAS（自有口径，扣退款）/);
  assert.match(zh, /最近 30 天/);
  assert.match(zh, /改之前/);
  assert.match(zh, /净销售额（扣退款）/, "改法点名现成的指标");
  assert.doesNotMatch(zh, /net_sales_after_refunds|measure|度量/, "业务话，不露内部名");
  for (const l of ["en", "ja"] as const) assert.notEqual(translate(l, hit[0].message, hit[0].params as never), translate("zh", hit[0].message, hit[0].params as never), l);
  await assert.rejects(publish(ctx, "core"), (e: any) => e.status === 409 && e.details?.problems?.some((p: any) => p.code === "trial_empty"));
});

test("分母改成一直是 0 的量（分子有数、改之前分母有数）：拦下；新加的指标不试算（广告停投、刚开始记留资时分母本来就是 0）", async () => {
  await draftWith((d) => {
    d.measures.push({ name: "test_orders_spend", on: "ad_spend_daily", agg: "sum", property: "spend", filter: "spend < 0", title: "退货花费" });
    d.metrics.find((m: any) => m.name === "roas").denominator = "test_orders_spend";
    d.metrics.push({ name: "odd_ratio", title: "订单金额与退货花费比", description: "订单金额 ÷ 退货花费", type: "ratio", numerator: "net_sales", denominator: "test_orders_spend", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "ratio" });
  });
  const hit = trialIssues(await publishCheck(ctx, "core"));
  assert.equal(hit.length, 1, JSON.stringify(hit));
  assert.match(translate("zh", hit[0].message, hit[0].params as never), /分母「退货花费」一直是 0/);
  assert.match(hit[0].path, /roas/);
});

test("正常的改动（ROAS 的分子换成现成的「净销售额」）：不拦，能发布", async () => {
  await draftWith((d) => {
    const roas = d.metrics.find((m: any) => m.name === "roas");
    roas.numerator = "goods";
    roas.title = "ROAS（自有口径，商品金额）";
  });
  const c = await publishCheck(ctx, "core");
  assert.deepEqual(trialIssues(c), [], JSON.stringify(c.problems));
  const r = await publish(ctx, "core");
  assert.ok(r.v > 1);
});
