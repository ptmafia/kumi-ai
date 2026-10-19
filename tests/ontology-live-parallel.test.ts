// 实时取数的时限与并行（3008 走查：compute_metric 取 Meta insights 每页 10–20 秒，20 秒只够取第一页 → 「只取到 100 条」）：
// - 带日期的来源把日期范围按天 / 按块切开、并行取（并发上限可配），每块里游标串行；
// - 指标计算（只进引擎、不进模型）用更长的时限（ONTOLOGY_LIVE_SLOW_TIMEOUT_MS）与更高的行上限（ONTOLOGY_LIVE_ENGINE_MAX_ROWS）；
// - 截断原因分 deadline / budget / rows 写进来源报告与覆盖率；时限导致的截断不建议用户缩小日期范围。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 这里按块数、调用顺序验证切块、并行、降级与不完整的语义：固定用按天 / 按并发切块的取法；按页数切块（默认）见 tests/ontology-live-speed.test.ts
process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-live-parallel");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { metricResult } = await import("../server/ontology/tools.ts");

const ws = "ws_onto_live_par";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_live_par", name: "Live parallel" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });

// 150 个活动 × 3 天 = 450 行；Meta 每页 100 条：整段串行要 5 页，按天切开每天 2 页
const DAYS = ["2026-10-11", "2026-10-12", "2026-10-13"];
const RANGE = { from: DAYS[0], to: DAYS[2] };
const CAMPAIGNS = 150;
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
fake.google.rows.splice(0, Infinity);
for (const d of DAYS)
  for (let i = 0; i < CAMPAIGNS; i++)
    fake.meta.insights.push({
      campaign_id: `2385${String(i).padStart(6, "0")}`,
      campaign_name: `活动 ${i}`,
      date_start: d,
      spend: "10",
      account_currency: "CNY",
      action_values: [{ action_type: "purchase", value: "30" }],
    });

const ENV = ["ONTOLOGY_LIVE_TIMEOUT_MS", "ONTOLOGY_LIVE_SLOW_TIMEOUT_MS", "ONTOLOGY_LIVE_CONCURRENCY", "ONTOLOGY_LIVE_ENGINE_MAX_ROWS"] as const;
function withEnv(env: Partial<Record<(typeof ENV)[number], string>>, fn: () => Promise<void>) {
  return async () => {
    fake.reset();
    for (const k of ENV) delete process.env[k];
    Object.assign(process.env, env);
    try {
      await fn();
    } finally {
      for (const k of ENV) delete process.env[k];
      fake.reset();
    }
  };
}

const metaReport = (r: { sources: { id: string }[] }) => r.sources.find((s) => s.id === "meta_insights") as any;

test(
  "每页慢、要多页：按天切开并行取（3 天 = 3 路），每天里游标串行；指标计算用长时限，取完不截断",
  withEnv({ ONTOLOGY_LIVE_TIMEOUT_MS: "1000", ONTOLOGY_LIVE_SLOW_TIMEOUT_MS: "8000" }, async () => {
    fake.delayMs.meta = 600;
    // 按天看（grain day）才按天取；只要合计时按整段汇总，见最后一个用例
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"], grain: "day" });
    assert.equal(out.truncated, false, "不再只取到第一页");
    assert.equal(out.rows.length, CAMPAIGNS * DAYS.length);
    assert.equal(out.total.denominator, 10 * CAMPAIGNS * DAYS.length);
    assert.ok(!out.answerNotes.some((n: string) => n.includes("截断")));
    const calls = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
    const ranges = calls.map((c) => JSON.parse(c.query.time_range));
    assert.deepEqual([...new Set(ranges.map((x) => `${x.since}~${x.until}`))].sort(), DAYS.map((d) => `${d}~${d}`), "按天切开");
    assert.equal(calls.length, 6, "每天 2 页");
    assert.equal(fake.maxInFlight.meta, 3, "3 天 3 路并行");
  }),
);

test(
  "交互式查询保持短时限：到点停下，来源报告写明原因 deadline 与覆盖率；警告说平台响应慢、不叫缩小范围",
  withEnv({ ONTOLOGY_LIVE_TIMEOUT_MS: "1000" }, async () => {
    fake.delayMs.meta = 600;
    const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] });
    assert.equal(r.truncated, true);
    assert.equal(r.rows.length, 300, "每天的第一页都取到了（并行），第二页到点");
    const rep = metaReport(r);
    assert.equal(rep.stopped, "deadline");
    assert.equal(rep.calls, 6);
    assert.equal(r.coverage.reason, "deadline");
    assert.equal(r.coverage.ratio, 0, "没有一天取完");
    assert.ok(r.warnings.some((w) => w.message.includes("平台响应慢")));
    assert.ok(!r.warnings.some((w) => w.message.includes("缩小")));
  }),
);

test(
  "指标计算到时限：answerNotes 说平台响应慢、在时限内只取到部分，不建议缩小日期范围或加筛选；来源报告给覆盖率",
  withEnv({ ONTOLOGY_LIVE_SLOW_TIMEOUT_MS: "1000" }, async () => {
    fake.delayMs.meta = 600;
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"], grain: "day" });
    assert.equal(out.truncated, true);
    assert.equal(out.coverage.reason, "deadline");
    assert.equal(out.coverage.rows, 300);
    const note = out.answerNotes.find((n: string) => n.includes("Truncated") || n.includes("Incomplete"));
    assert.ok(note, "有截断说明");
    assert.match(note, /the platform was slow/);
    assert.doesNotMatch(note, /, and suggest narrowing/);
    assert.match(note, /don't suggest narrowing the date range or adding filters/);
    assert.ok(!out.warnings.some((w: string) => /缩小|加筛选/.test(w)), "给人看的提醒也不叫缩小范围");
    assert.ok(out.warnings.some((w: string) => w.includes("平台响应慢")));
  }),
);

test(
  "指标计算的行上限：超过上限是 rows（才建议缩小日期范围或加筛选）；默认上限高于交互式的 1,000 条",
  withEnv({ ONTOLOGY_LIVE_ENGINE_MAX_ROWS: "200" }, async () => {
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"] });
    assert.equal(out.truncated, true);
    assert.equal(out.coverage.reason, "rows");
    const note = out.answerNotes.find((n: string) => n.includes("Truncated"));
    assert.match(note, /suggest narrowing the date range or adding filters/);
    delete process.env.ONTOLOGY_LIVE_ENGINE_MAX_ROWS;
    const { liveEngineMaxRows, LIVE_MAX_ROWS } = await import("../server/ontology/live.ts");
    assert.ok(liveEngineMaxRows() > LIVE_MAX_ROWS);
  }),
);

test(
  "并发上限可配（=1 时逐块串行）；条数到上限是 rows；调用次数到上限是 budget",
  withEnv({ ONTOLOGY_LIVE_CONCURRENCY: "1" }, async () => {
    const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"], limit: 1000 });
    assert.equal(fake.maxInFlight.meta, 1);
    assert.equal(r.truncated, false, "并发 1：串行 5 页取完");
    assert.equal(metaReport(r).stopped, undefined);
    fake.reset();
    const small = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"], limit: 150 });
    assert.equal(small.truncated, true);
    assert.equal(metaReport(small).stopped, "rows");
    assert.equal(small.coverage.reason, "rows");
    // Google 每页 5 条、最多 100 条：按 50 条一页估 → 2 次调用，只拿到 10 条 → budget
    fake.reset();
    fake.google.pageSize = 5;
    for (const d of DAYS) for (let i = 0; i < 20; i++) fake.google.rows.push({ campaign: { id: `9100${i}`, name: `G ${i}` }, segments: { date: d }, metrics: { costMicros: "1000000", conversionsValue: 2 }, customer: { currencyCode: "CNY" } });
    try {
      const g = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["google_spend"], limit: 100 });
      assert.equal(g.truncated, true);
      assert.equal(g.rows.length, 10);
      const rep = g.sources.find((s) => s.id === "google_spend") as any;
      assert.equal(rep.stopped, "budget");
      assert.equal(g.coverage.reason, "budget");
    } finally {
      fake.google.pageSize = 10_000;
      fake.google.rows.splice(0, Infinity);
    }
  }),
);

test(
  "并行时单次响应过大：同样自动降级——每页减半（各块共用学到的页大小），按日期拆块（还没开始的块也按学到的跨度切）；结果完整",
  withEnv({}, async () => {
    process.env.INTEGRATION_ENGINE_MAX_BYTES = "150000";
    fake.pad.meta = 1500; // 一页 100 行 ≈ 170 KB 过大，50 行 ≈ 85 KB 装得下
    try {
      const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] });
      const rep = metaReport(r);
      assert.equal(rep.error, undefined);
      assert.equal(r.truncated, false);
      assert.equal(r.rows.length, CAMPAIGNS * DAYS.length);
      assert.equal(rep.adjusted.pageSize, 50);
      assert.deepEqual(
        r.rows.map((x) => x.spend_date).filter((d, i, a) => d !== a[i - 1]),
        DAYS,
        "合并后按日期顺序",
      );

      // 10 天、每天 4 个活动、2 路并行 → 3 天一块；3 天一块过大（每行 30 KB），2 天装得下
      fake.reset();
      process.env.ONTOLOGY_LIVE_CONCURRENCY = "2";
      fake.pad.meta = 30_000;
      process.env.INTEGRATION_ENGINE_MAX_BYTES = "300000";
      const days10 = Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
      for (const d of days10) for (let i = 0; i < 4; i++) fake.meta.insights.push({ campaign_id: `2399${i}`, campaign_name: `九月 ${i}`, date_start: d, spend: "1", account_currency: "CNY" });
      const r2 = await fetchLive(ctx, rt, "ad_spend_daily", { range: { from: days10[0], to: days10[9] }, sources: ["meta_insights"] });
      const rep2 = metaReport(r2);
      assert.equal(rep2.error, undefined);
      assert.equal(r2.truncated, false);
      assert.equal(r2.rows.length, 40);
      assert.equal(rep2.adjusted.rangeDays, 2);
      assert.ok(fake.maxInFlight.meta! <= 2);
      // 第一次是 3 天一块（10 天、2 路 → 每路 2 块左右），撞上过大后全部按 2 天取
      const spans = fake.callsOf("meta").map((c) => JSON.parse(c.query.time_range)).map((t) => (Date.parse(t.until) - Date.parse(t.since)) / 86_400_000 + 1);
      assert.equal(Math.max(...spans), 3);
      assert.ok(spans.filter((n) => n <= 2).length >= 5, "降级后按 2 天一块取完");
    } finally {
      delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
      fake.meta.insights.splice(CAMPAIGNS * DAYS.length);
    }
  }),
);

test(
  "来源没写 rangeChunkDays（套包保存失败的老本体，复测 P1-1）：按标准动作的上限（Meta insights 31 天）切块，不整段去取",
  withEnv({ ONTOLOGY_LIVE_CONCURRENCY: "1" }, async () => {
    const src = rt.types.get("ad_spend_daily")?.sources?.find((s: { id: string }) => s.id === "meta_insights") as { rangeChunkDays?: number } | undefined;
    assert.ok(src, "DTC 公共本体有 meta_insights");
    assert.equal(src!.rangeChunkDays, undefined, "夹具里的 Meta 来源没写 rangeChunkDays（和 3008 上的公共本体一样）");
    await metricResult(ctx, rt, { metric: "platform_roas", period: { from: "2026-07-01", to: "2026-09-08" } });
    const spans = fake
      .callsOf("meta")
      .filter((c) => c.path.endsWith("/insights"))
      .map((c) => JSON.parse(c.query.time_range))
      .map((r: { since: string; until: string }) => (Date.parse(r.until) - Date.parse(r.since)) / 86_400_000 + 1);
    assert.ok(spans.length >= 3, `70 天至少切 3 块：${JSON.stringify(spans)}`);
    assert.ok(spans.every((d: number) => d <= 31), `每块不超过 31 天：${JSON.stringify(spans)}`);
  }),
);

test(
  "只要合计（按活动、不按日期）时 Meta insights 按整段汇总取（time_increment=all_days）：调用少、不切块，数字和按天取的一样；按日期分组时照旧按天取（复测 P2）",
  withEnv({}, async () => {
    const byCampaign: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"] });
    const calls = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
    assert.ok(calls.length > 0 && calls.every((c) => c.query.time_increment === "all_days"), JSON.stringify(calls.map((c) => c.query.time_increment)));
    assert.equal(new Set(calls.map((c) => c.query.time_range)).size, 1, "3 天一块，不为并行切细");
    assert.equal(calls.length, 1, "150 个活动、汇总时每页 500：1 页（按天取 450 行、每页 100 要 6 页）");
    assert.equal(calls[0].query.limit, "500");
    assert.equal(byCampaign.truncated, false);
    assert.equal(byCampaign.rows.length, CAMPAIGNS);
    assert.equal(byCampaign.total.denominator, 10 * CAMPAIGNS * DAYS.length, "花费合计和按天取一样");
    assert.equal(byCampaign.total.value, 3);
    // 按日期分组：要按天的数，照旧 time_increment=1
    fake.reset();
    const byDay: any = await metricResult(ctx, rt, { metric: "spend", period: RANGE, grain: "day" });
    const dayCalls = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
    assert.ok(dayCalls.every((c) => c.query.time_increment === "1"));
    assert.equal(byDay.rows.length, DAYS.length);
  }),
);
