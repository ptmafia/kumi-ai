// 指标试算（计划 M2-3 previewMetric）：用草稿口径算（库里的草稿 / 传进来的定义 / 还没保存的选项），同一套实时读取；
// 暂不可算的选项返回原因不抛错；试算不改草稿。再把试算数字拿去和周报对（weekly.csv：Meta 3,960、Google 1,155，±1%）。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { MetricDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-preview-metric");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
const cleanup = async () => {
  await fake.close();
  await teardownTestDb();
};
after(cleanup);
const { previewMetric } = await import("../server/ontology/build/preview-metric.ts");
const { getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { readWeeklyReport, checkColumnMapping } = await import("../server/ontology/build/weekly-report.ts");
const { reportVocabulary } = await import("../shared/ontology/build/column-map.ts");

// 准备出错时先关掉假平台与数据库再抛（模块顶层失败时 after 不会跑，进程会一直挂着）
const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_preview", userId: "u_preview", name: "Preview" });
try {
  await addFakeIntegrations(ctx, fake);
  await publishDtcCore(ctx);
} catch (e) {
  await cleanup();
  throw e;
}
seedDouble11(fake);
// 周报只算大促里的活动：去掉日常拉新 m9
fake.meta.insights.splice(0, Infinity, ...fake.meta.insights.filter((r) => r.campaign_id !== "238500000009"));
const NOV = { from: "2026-11-01", to: "2026-11-11" };
const byPlatform = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.group.platform, r.value]));

test("库里的草稿：花费按平台分组 Meta 3,960、Google 1,155", async () => {
  const p = await previewMetric(ctx, { metric: "spend", period: NOV, groupBy: ["platform"] });
  assert.equal(p.draft, true);
  assert.ok(p.result);
  assert.deepEqual(byPlatform(p.result.rows), { meta: 3960, google_ads: 1155 });
  assert.equal(p.result.total.value, 5115);
  assert.equal(p.result.mode, "live");
});

test("还没保存的选项：换一个度量（只算 Meta）和一个新指标；试算不改草稿", async () => {
  const before = ontologyData(await getOntology(ctx, "core")).draftHash;
  const option: MetricDef = { name: "spend_meta", title: "Meta 花费", description: "只算 Meta 的花费", type: "simple", measure: "spend_meta", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", currency: "CNY", perspective: "platform", format: "currency" };
  const p = await previewMetric(ctx, { metric: option, measures: [{ name: "spend_meta", on: "ad_spend_daily", agg: "sum", property: "spend", filter: 'platform == "meta"', title: "Meta 花费" }], period: NOV });
  assert.equal(p.metric, "spend_meta");
  assert.equal(p.result?.total.value, 3960);
  // 同名覆盖：把 spend 改成只算 Google
  const g = await previewMetric(ctx, { metric: "spend", measures: [{ name: "spend", on: "ad_spend_daily", agg: "sum", property: "spend", filter: 'platform == "google_ads"', title: "花费" }], period: NOV });
  assert.equal(g.result?.total.value, 1155);
  assert.equal(ontologyData(await getOntology(ctx, "core")).draftHash, before, "草稿没变");
  // 传进来的定义
  const def = structuredClone(ontologyData(await getOntology(ctx, "core")).draft);
  def.measures = def.measures.map((m) => (m.name === "spend" ? { ...m, filter: 'platform == "meta"' } : m));
  const d = await previewMetric(ctx, { def, metric: "spend", period: NOV });
  assert.equal(d.result?.total.value, 3960);
});

test("暂不可算的选项：返回原因，不抛错；不认识的指标照常报错", async () => {
  const p = await previewMetric(ctx, { metric: "roas", period: NOV });
  assert.equal(p.result, undefined);
  assert.equal(p.unavailable?.message, "「{metric}」暂不可算：找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）");
  await assert.rejects(previewMetric(ctx, { metric: "nope", period: NOV }), (e: any) => e.code === "unknown_metric");
});

test("周报对试算：花费的合计与各渠道、平台口径 ROAS 都在 ±1% 内", async () => {
  const file = { name: "weekly.csv", mimeType: "text/csv", bytes: new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures/ontology/weekly.csv"))) };
  const report = readWeeklyReport(file);
  assert.deepEqual(report.period, { from: "2026-11-01", to: "2026-11-11", column: "周" });
  const period = { from: report.period!.from, to: report.period!.to };
  const label: Record<string, string> = { meta: "Meta", google_ads: "Google" };
  const spend = await previewMetric(ctx, { metric: "spend", period, groupBy: ["platform"] });
  const roas = await previewMetric(ctx, { metric: "platform_roas", period, groupBy: ["platform"] });
  const previews = [
    { candidate: "spend", value: spend.result!.total.value },
    ...spend.result!.rows.map((r) => ({ candidate: "spend", value: r.value, where: { 渠道: label[r.group.platform as string] } })),
    ...roas.result!.rows.map((r) => ({ candidate: "platform_roas", value: Math.round(r.value! * 100) / 100, where: { 渠道: label[r.group.platform as string] } })),
  ];
  const c = checkColumnMapping(report, [{ column: "花费", candidate: "spend" }, { column: "ROAS", candidate: "platform_roas" }], { vocabulary: reportVocabulary(ontologyData(await getOntology(ctx, "core")).draft), previews });
  assert.deepEqual(c.checks.map((x) => x.status), ["ok", "ok"]);
  assert.equal(c.checks[0].consistency?.length, 3);
  assert.equal(c.verified, 2);
});

test("还没写进草稿的度量直接写在指标里（走查 8）：提出来、补默认值后能试算；度量缺 on 时带改法退回", async () => {
  const { tempDefinitions } = await import("../server/ontology/builder-tools.ts");
  const d = ontologyData(await getOntology(ctx, "core"));
  const o = { draft: d.draft, layer: "core" as const, timezone: "Asia/Shanghai", currency: "CNY" };
  const t = tempDefinitions(o, { name: "meta_spend_opt", title: "Meta 花费", measure: { on: "ad_spend_daily", agg: "sum", property: "spend", filter: 'platform == "meta"', title: "Meta 花费" } }, []);
  assert.deepEqual(t.problems, []);
  assert.equal(typeof t.metric === "string" ? "" : t.metric.measure, "meta_spend_opt_measure");
  const p = await previewMetric(ctx, { metric: t.metric, measures: t.measures, period: NOV });
  assert.equal(p.result?.total.value, 3960);
  const bad = tempDefinitions(o, { name: "x", measure: "x_m" }, [{ name: "x_m", agg: "sum", property: "ad_spend_daily.spend", title: "花费" }]);
  assert.equal(bad.problems.length, 0, "「类型.属性」自动拆开");
  const bad2 = tempDefinitions(o, { name: "x", measure: "x_m" }, [{ name: "x_m", agg: "sum", property: "spend", title: "花费" }]);
  assert.match(bad2.problems.map((x) => `${x.what}${x.problem}${x.fix}`).join(), /度量「x_m」缺 on/);
});

test("稳定性 S7：场景里试算公共指标（场景没有同名指标）能算，和在公共本体里试算一样；场景里不存在、公共本体也没有的照常报错", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const sc = await createScenario(ctx, { name: "大促复盘", slug: "promo_pv", description: "复盘", uses: ["ad_spend_daily"] });
  const p = await previewMetric(ctx, { ontology: sc.id, metric: "spend", period: NOV, groupBy: ["platform"] });
  assert.ok(p.result, JSON.stringify(p).slice(0, 300));
  assert.deepEqual(byPlatform(p.result.rows), { meta: 3960, google_ads: 1155 });
  await assert.rejects(previewMetric(ctx, { ontology: sc.id, metric: "no_such_metric", period: NOV }), /没有指标/);
});
