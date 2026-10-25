// 演示路径（新建本体 → 接数据 → 提问）的实时取数与指标结果：
// - 按活动分组时活动标题一次最多取 500 个（不再第 50 个以后显示「meta · 1202…」）；取不到名字时写「未命名广告活动（尾号 090009）」；
// - 单次集成调用的时限跟着这次查询剩下的时限走（指标计算不再被 30 秒的单次上限卡住）；某块失败在剩余时限内重试一次；
// - 有日期块最终没取到：truncated、coverage.reason = "partial"、按取到的天数算覆盖率，提醒与 answerNotes 写人话、不叫用户缩小范围；
// - 排名问题（ROAS 最差的 3 个活动）：order + limit 由服务端排好、给 rank 与前 N 行的合计 topTotal。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 这里按块数、调用顺序验证切块、并行、降级与不完整的语义：固定用按天 / 按并发切块的取法；按页数切块（默认）见 tests/ontology-live-speed.test.ts
process.env.ONTOLOGY_LIVE_PAGE_CHUNKS = "0";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-live-partial");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { metricResult } = await import("../server/ontology/tools.ts");
const { rankRows } = await import("../server/ontology/metrics.ts");

const ws = "ws_onto_live_partial";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_live_partial", name: "Live partial" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });

const DAYS = ["2026-10-11", "2026-10-12", "2026-10-13"];
const RANGE = { from: DAYS[0], to: DAYS[2] };
const CAMPAIGNS = 120;
const cid = (i: number) => `1202474322580${String(90000 + i).padStart(5, "0")}`;
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
fake.google.rows.splice(0, Infinity);
// 最后一个活动不在活动列表里、花费行也不带名字（取不到名字）
for (let i = 0; i < CAMPAIGNS - 1; i++) fake.meta.campaigns.push({ id: cid(i), name: `活动 ${i}`, status: "ACTIVE" });
for (const d of DAYS)
  for (let i = 0; i < CAMPAIGNS; i++)
    fake.meta.insights.push({
      campaign_id: cid(i),
      ...(i < CAMPAIGNS - 1 ? { campaign_name: `活动 ${i}` } : {}),
      date_start: d,
      spend: "10",
      account_currency: "CNY",
      action_values: [{ action_type: "purchase", value: String(10 + i) }],
    });

const ENV = ["ONTOLOGY_LIVE_TIMEOUT_MS", "ONTOLOGY_LIVE_SLOW_TIMEOUT_MS", "ONTOLOGY_LIVE_CONCURRENCY", "INTEGRATION_TIMEOUT_MS"] as const;
function withEnv(env: Partial<Record<(typeof ENV)[number], string>>, fn: () => Promise<void>) {
  return async () => {
    fake.reset();
    for (const k of ENV) delete process.env[k];
    process.env.INTEGRATION_TIMEOUT_MS = "5000";
    Object.assign(process.env, env);
    try {
      await fn();
    } finally {
      for (const k of ENV) delete process.env[k];
      process.env.INTEGRATION_TIMEOUT_MS = "5000";
      fake.reset();
    }
  };
}
const metaReport = (r: { sources: { id: string }[] }) => r.sources.find((s) => s.id === "meta_insights") as any;
/** 只让第一天的 insights 请求失败（各块并行，按日期认） */
const firstDay = (c: { path: string; query: Record<string, string> }) => c.path.endsWith("/insights") && JSON.parse(c.query.time_range).since === DAYS[0];
const titleOf = (row: any) => (row.group.campaign as { title: string }).title;

test(
  "按活动分组：超过 50 个活动也都拿到名字；取不到名字的写「未命名广告活动（尾号 …）」，不露原始组合主键",
  withEnv({}, async () => {
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"] });
    assert.equal(out.rows.length, CAMPAIGNS);
    const titles = out.rows.map(titleOf);
    for (let i = 0; i < CAMPAIGNS - 1; i++) assert.ok(titles.includes(`活动 ${i}`), `活动 ${i} 有名字`);
    assert.ok(!titles.some((t: string) => t.includes(" · ")), "不再露「meta · 1202…」");
    assert.ok(titles.includes(`未命名广告活动（尾号 ${cid(CAMPAIGNS - 1).slice(-6)}）`));
  }),
);

test(
  "交互式查询：某块第一次超时，在剩余时限内自动重试一次，结果完整",
  withEnv({ INTEGRATION_TIMEOUT_MS: "300", ONTOLOGY_LIVE_TIMEOUT_MS: "5000" }, async () => {
    fake.delaySeq.meta = [800];
    const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: { from: DAYS[0], to: DAYS[0] }, sources: ["meta_insights"] });
    assert.equal(metaReport(r).error, undefined);
    assert.equal(r.truncated, false);
    assert.equal(r.rows.length, CAMPAIGNS);
    assert.equal(fake.callsOf("meta").length, 3, "第一页超时 + 重试成功 + 第二页");
  }),
);

test(
  "指标计算：单次调用的时限按这次剩下的时限给（不被 INTEGRATION_TIMEOUT_MS 卡住）",
  withEnv({ INTEGRATION_TIMEOUT_MS: "300", ONTOLOGY_LIVE_SLOW_TIMEOUT_MS: "8000" }, async () => {
    fake.delayMs.meta = 600;
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE });
    assert.equal(out.truncated, false);
    assert.equal(out.total.denominator, 10 * CAMPAIGNS * DAYS.length);
    assert.equal(out.sourceErrors, undefined);
  }),
);

test(
  "有一天平台报错（重试后仍失败）：不完整、reason partial、按取到的天数算覆盖率；提醒说哪天没取到、不叫缩小范围",
  withEnv({}, async () => {
    fake.fail.meta = { status: 504, match: firstDay };
    // 按天看才按天取（只要合计时整段汇总成一块，见 ontology-live-parallel 的汇总用例）
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, grain: "day" });
    assert.equal(out.truncated, true);
    assert.equal(out.coverage.reason, "partial");
    assert.ok(Math.abs(out.coverage.ratio - 2 / 3) < 1e-9);
    assert.equal(out.total.denominator, 10 * CAMPAIGNS * 2, "只算了取到的两天");
    const w = out.warnings.join("\n");
    assert.match(w, /Meta 有 1 天的数据这次没取到（平台超时）/);
    assert.doesNotMatch(w, /缩小|分账户|只取/);
    const note = out.answerNotes.find((n: string) => n.includes("不完整"));
    assert.ok(note, "answerNotes 说明不完整");
    assert.match(note, /don't answer as if the data were complete/);
    assert.match(note, /call compute_metric once more/);
    assert.ok(!out.answerNotes.some((n: string) => /建议(用户)?缩小|分账户/.test(n.replace(/不要建议[^；。]*/g, ""))), "不建议缩小范围");
  }),
);

test(
  "交互式查询也一样：有一天报错 → truncated、partial；平台 5xx 的错误说明不叫去检查集成",
  withEnv({}, async () => {
    fake.fail.meta = { status: 500, match: firstDay };
    const r = await fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"], limit: 1000 });
    assert.equal(r.truncated, true);
    assert.equal(r.coverage.reason, "partial");
    assert.equal(metaReport(r).stopped, "partial");
    assert.equal(r.rows.length, CAMPAIGNS * 2);
    assert.ok(r.warnings.some((w) => w.message.includes("没取到") && w.params?.days === 1));
    // 所有块都失败：整次失败，错误说明不叫去检查集成
    fake.reset();
    fake.fail.meta = { status: 500 };
    await assert.rejects(
      () => fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE, sources: ["meta_insights"] }),
      (e: any) => {
        assert.equal(e.code, "live_failed");
        assert.doesNotMatch(e.source, /检查/);
        return true;
      },
    );
  }),
);

test(
  "排名：order asc + limit 3 给出 ROAS 最差的 3 个活动（rank 1..3）与这 3 个的合计 topTotal；没有花费的行不参与排名",
  withEnv({}, async () => {
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: RANGE, groupBy: ["campaign"], order: "asc", limit: 3 } as any);
    assert.equal(out.rows.length, 3);
    assert.deepEqual(out.rows.map((r: any) => r.rank), [1, 2, 3]);
    assert.deepEqual(out.rows.map(titleOf), ["活动 0", "活动 1", "活动 2"]);
    assert.deepEqual(out.topTotal, { numerator: (10 + 11 + 12) * 3, denominator: 90, value: Number(((33 * 3) / 90).toPrecision(12)) });
    assert.ok(out.answerNotes.some((n: string) => n.includes("topTotal") && n.includes("$ref")));
    assert.equal(out.ranking.of, CAMPAIGNS);

    // 纯函数：值为 null（没有花费）的排在最后、不给名次，也不进前 N
    const rows = [
      { group: { c: "a" }, value: 2, numerator: 2, denominator: 1 },
      { group: { c: "b" }, value: null, numerator: 5, denominator: 0 },
      { group: { c: "c" }, value: 0.5, numerator: 1, denominator: 2 },
    ];
    const asc = rankRows(rows as any, { order: "asc" });
    assert.deepEqual(asc.rows.map((r) => [r.group.c, r.rank ?? null]), [["c", 1], ["a", 2], ["b", null]]);
    assert.equal(asc.unranked, 1);
    const top = rankRows(rows as any, { order: "asc", limit: 5 });
    assert.deepEqual(top.rows.map((r) => r.group.c), ["c", "a"]);
    assert.deepEqual(top.topTotal, { numerator: 3, denominator: 3, value: 1 });
    const desc = rankRows([{ group: {}, value: 3 }, { group: {}, value: 7 }] as any, { order: "desc", limit: 1, additive: true });
    assert.deepEqual(desc.topTotal, { value: 7 });
  }),
);

test(
  "复测 P1-5 / 审计 #59：「上周」由模型声明 periodKind: calendar——传了 last_7_days 就退回（服务端不再按原话改期间）；last_week 按自然周算并写明日期；滚动 7 天照旧；排名截断处并列时 answerNotes 要求说明并列",
  withEnv({}, async () => {
    const { resolvePeriod } = await import("../shared/ontology/time.ts");
    const tz = rt.settings.timezone || "UTC";
    const week = resolvePeriod("last_week", tz);
    await assert.rejects(metricResult(ctx, rt, { metric: "platform_roas", period: "last_7_days", periodKind: "calendar", groupBy: ["campaign"], order: "asc", limit: 3 } as any, { userText: "지난주 ROAS가 가장 낮은 캠페인 3개" }), /periodKind \(mismatch\)[\s\S]*last_week/);
    const out: any = await metricResult(ctx, rt, { metric: "platform_roas", period: "last_week", periodKind: "calendar", groupBy: ["campaign"], order: "asc", limit: 3 } as any, { userText: "지난주 ROAS가 가장 낮은 캠페인 3개" });
    assert.deepEqual(out.period, week, "按自然周");
    assert.ok(out.answerNotes.some((n: string) => n.includes("calendar week") && n.includes(week.from)), out.answerNotes.join("\n"));
    // 原话里写了「上周」、模型传了最近 7 天（没声明 periodKind）：照模型传的算，不再猜
    const rolling: any = await metricResult(ctx, rt, { metric: "platform_roas", period: "last_7_days" } as any, { userText: "上周 ROAS 最差的 3 个活动是哪些？" });
    assert.deepEqual(rolling.period, resolvePeriod("last_7_days", tz), "不按原话改期间");
  }),
);

test(
  "复测 P1-5：本体设置「每周开始于」周日 → 「上周」按周日到周六；设置不合法 400",
  withEnv({}, async () => {
    const { patchOntology } = await import("../server/ontology/defs.ts");
    const { loadRuntime: load } = await import("../server/ontology/runtime.ts");
    const { resolvePeriod } = await import("../shared/ontology/time.ts");
    await patchOntology(ctx, "core", { settings: { weekStart: "sunday" } });
    const rt2 = await load(ctx, { ids: [coreId] });
    assert.equal(rt2.settings.weekStart, "sunday");
    const out: any = await metricResult(ctx, rt2, { metric: "platform_roas", period: "last_week" } as any);
    const tz = rt2.settings.timezone || "UTC";
    assert.deepEqual(out.period, resolvePeriod("last_week", tz, Date.now(), { weekStart: "sunday" }));
    assert.equal(new Date(out.period.from + "T00:00:00Z").getUTCDay(), 0, "从周日开始");
    assert.ok(out.answerNotes.some((n: string) => n.includes("Sunday to Saturday")));
    await assert.rejects(patchOntology(ctx, "core", { settings: { weekStart: "friday" as never } }), /格式不对/);
    await patchOntology(ctx, "core", { settings: { weekStart: "monday" } });
  }),
);
