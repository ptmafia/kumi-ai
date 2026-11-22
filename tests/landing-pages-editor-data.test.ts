/**
 * 编辑器「区块数据」层（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 15；src/features/landing-pages/editor/block-data/model.ts）：
 * 纯函数——相对深浅不丢数字、每块的读屏文案、草稿改过时层的状态优先级；以及数据层比对「画布上改过哪几块」用的 GET /landing-pages/:id/versions/:v/source。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import type { AnalysisState, BlockMetricValues, BlockMetricsBlock, BlockMetricsResult } from "../shared/landing-pages/block-metrics.ts";

const M = await import("../src/features/landing-pages/editor/block-data/model.ts");

const m = (impressionRate: number, avgStaySec: number, exitRate: number, impressions = 500, conversionRate: number | null = null): BlockMetricValues => ({ impressions, impressionRate, avgStaySec, exits: Math.round(impressions * exitRate), exitRate, conversionRate });
const block = (id: string, status: BlockMetricsBlock["status"], metrics: BlockMetricValues | null, extra: Partial<BlockMetricsBlock> = {}): BlockMetricsBlock => ({ id, name: `块${id}`, section: null, isNew: false, status, metrics, previous: null, ...extra });
const state = (s: Partial<AnalysisState> = {}): AnalysisState => ({
  pageId: "p",
  state: "ready",
  level: "blocks",
  reason: null,
  actions: [],
  version: 3,
  url: "https://lp.example.com/a",
  publishedAt: 1,
  draftChanged: false,
  domain: { id: "d", host: "lp.example.com" },
  profile: { id: "pr", name: "英国站", sid: "s1" },
  readyAt: null,
  pending: false,
  blocks: 3,
  ...s,
});
const result = (r: Partial<BlockMetricsResult> = {}): BlockMetricsResult => ({
  state: state(),
  level: "blocks",
  fallback: null,
  version: 3,
  device: "phone",
  range: { kind: "since_version", from: "2026-11-20", to: "2026-11-22", spansVersions: false },
  goal: null,
  blocks: [],
  average: m(0.6, 8, 0.1),
  page: null,
  previous: null,
  draftChanged: false,
  insufficient: false,
  fetchedAt: 1,
  ...r,
});

test("relative shading keeps numbers", () => {
  const blocks = [block("a", "ok", m(1, 9, 0.18)), block("b", "ok", m(0.61, 4, 0.24)), block("c", "low_sample", m(0.31, 14, 0.04, 60)), block("d", "no_data", null, { isNew: true }), block("e", "ok", m(0.82, 5, 0.09))];
  const canvas = [...blocks.map((b) => ({ id: b.id, name: b.name })), { id: "f", name: "草稿新加" }];
  const bars = M.barViews(canvas, result({ blocks }), { changed: new Set(["b"]), viewingOld: false });
  // 深浅只按曝光率的相对高低：最高最深、最低最浅；没有数字的块没有深浅
  assert.deepEqual(
    bars.map((b) => b.shade),
    [4, 2, 0, null, 3, null],
  );
  // 每块有数字就照样能显示（样本不足也给数字，只是另有说明）；深浅不替代数字
  for (const b of bars.filter((x) => x.metrics)) {
    for (const k of M.METRIC_KEYS.filter((k) => k !== "conversionRate")) assert.ok(M.fmtMetric(k, b.metrics!), `${b.id} ${k} 有数字`);
    assert.equal(M.visibleMetrics(b, 10, false).length, 1, "再矮也至少有一项数字");
  }
  assert.deepEqual(M.visibleMetrics(bars[0]!, 200, false), ["impressionRate", "avgStaySec", "exitRate"]);
  // 流失率明显高于全页平均：矮的条上优先显示它
  assert.equal(bars[1]!.notable, "exitRate");
  assert.deepEqual(M.visibleMetrics(bars[1]!, 50, false), ["impressionRate", "exitRate"]);
  assert.deepEqual(M.visibleMetrics(bars[1]!, 30, false), ["exitRate"], "只放得下一行：给最该看的那一项");
  assert.deepEqual(
    bars.map((b) => b.kind),
    ["ok", "ok", "low_sample", "new_block", "ok", "draft_only"],
  );
  assert.equal(bars[1]!.changed, true);
  assert.equal(M.fmtPct(0.021), "2.1%");
  assert.equal(M.fmtPct(0.62), "62%");
  assert.equal(M.fmtPct(0.05), "5%");
  assert.equal(M.fmtSec(3.4356), "3.4 秒");
  assert.equal(M.fmtSec(65), "1 分 5 秒");
  // 全都一样时都是最深一档（不是全浅）
  assert.deepEqual(M.shadeSteps([0.5, 0.5, null]), [4, 4, null]);
  assert.match(M.shadeColor(0), /color-mix\(in oklab, var\(--color-data-1\) 20%/);
});

test("aria label per block", () => {
  const blocks = [block("a", "ok", m(0.62, 8, 0.21, 800, 0.021)), block("b", "low_sample", m(0.3, 14, 0.04, 40)), block("c", "no_data", null, { isNew: true }), block("d", "not_tracked", null), block("e", "ok", m(0.7, 9, 0.05))];
  const bars = M.barViews(
    [...blocks.map((b) => ({ id: b.id, name: b.name })), { id: "z", name: "使用方法" }],
    result({ blocks, average: m(0.6, 9, 0.1), goal: "123" }),
    { changed: new Set(["e"]), viewingOld: false },
  );
  assert.equal(M.blockAriaLabel(bars[0]!), "区块 1（块a） · 曝光率 62%，平均停留 8 秒，流失率 21%，转化率 2.1%。流失率明显高于全页平均");
  assert.equal(M.blockAriaLabel(bars[1]!), "区块 2（块b） · 曝光率 30%，平均停留 14 秒，流失率 4%。曝光少于 100 次，数字仅供参考");
  assert.equal(M.blockAriaLabel(bars[2]!), "区块 3（块c） · 这一版新加，还没有数据");
  assert.equal(M.blockAriaLabel(bars[3]!), "区块 4（块d） · 这个设备上不显示这块");
  assert.equal(M.blockAriaLabel(bars[4]!), "区块 5（块e） · 曝光率 70%，平均停留 9 秒，流失率 5%。画布上改过，数字是线上版的");
  assert.equal(M.blockAriaLabel(bars[5]!), "区块 6（使用方法） · 还没发布，没有数据");
  // 看以前的版本：画布上有、那一版没有的块
  const old = M.barViews([{ id: "a", name: "块a" }, { id: "z", name: "使用方法" }], result({ blocks: [blocks[0]!], version: 2 }), { changed: new Set(), viewingOld: true });
  assert.equal(M.blockAriaLabel(old[1]!, 2), "区块 2（使用方法） · 第 2 版没有这块");
  // 每块的文案各不相同（读屏能分清是哪一块）
  assert.equal(new Set(bars.map((b) => M.blockAriaLabel(b))).size, bars.length);
});

test("state priority when draft differs", () => {
  // 取数中 / 失败优先于一切
  assert.equal(M.layerMode({ result: null, loading: true, error: null }), "loading");
  assert.equal(M.layerMode({ result: result({ draftChanged: true }), loading: true, error: null }), "loading");
  assert.equal(M.layerMode({ result: null, loading: false, error: new Error("x") }), "error");
  // 未就绪：草稿改过也不提示草稿（先要能取到数）
  const none = result({ level: "none", state: state({ state: "kumi_address", level: "none", draftChanged: true }), draftChanged: true, blocks: [] });
  assert.equal(M.layerMode({ result: none, loading: false, error: null }), "not_ready");
  assert.deepEqual(M.layerNotices(none, { viewingOld: false, draftChanged: true }), []);
  // 只有整页数据：仍提示草稿已改
  const page = result({ level: "page", fallback: "blocks_waiting_ptengine", state: state({ state: "blocks_waiting_ptengine", level: "page" }), draftChanged: true });
  assert.equal(M.layerMode({ result: page, loading: false, error: null }), "page");
  assert.deepEqual(M.layerNotices(page, { viewingOld: false, draftChanged: true }), ["draft_changed"]);
  // 区块级：草稿已改 + 样本不足 + 时间跨了版本，按这个顺序叠
  const blocks = result({ draftChanged: true, insufficient: true, range: { kind: "30d", from: "2026-10-24", to: "2026-11-22", spansVersions: true } });
  assert.equal(M.layerMode({ result: blocks, loading: false, error: null }), "blocks");
  assert.deepEqual(M.layerNotices(blocks, { viewingOld: false, draftChanged: true }), ["draft_changed", "insufficient", "spans_versions"]);
  // 看以前的版本：说「在看第 N 版」，不再说草稿已改（画布本来就不是那一版）
  assert.deepEqual(M.layerNotices(blocks, { viewingOld: true, draftChanged: true }), ["viewing_old", "insufficient"]);
  // 采集中：区块级照常，叠一条采集中
  const collecting = result({ state: state({ state: "collecting", readyAt: Date.now() + 60_000 }) });
  assert.deepEqual(M.layerNotices(collecting, { viewingOld: false, draftChanged: false }), ["collecting"]);
  // 每块：草稿里新加的块是 draft_only（不是「这一版新加」），改过的块保留数字只加标记
  const bars = M.barViews([{ id: "a", name: "A" }, { id: "n", name: "N" }], result({ blocks: [block("a", "ok", m(0.5, 5, 0.1))] }), { changed: new Set(["a"]), viewingOld: false });
  assert.deepEqual(
    bars.map((b) => [b.kind, b.changed, !!b.metrics]),
    [
      ["ok", true, true],
      ["draft_only", false, false],
    ],
  );
});

test("compare to page average reads as words", () => {
  const avg = m(0.6, 9, 0.1);
  assert.deepEqual(M.compareToAverage("exitRate", m(0.6, 9, 0.24), avg), { text: "比全页平均高 14 个点", tone: "bad" });
  assert.deepEqual(M.compareToAverage("avgStaySec", m(0.6, 4, 0.1), avg), { text: "比全页平均短 5 秒", tone: "bad" });
  assert.deepEqual(M.compareToAverage("impressionRate", m(0.605, 9, 0.1), avg), { text: "与全页平均持平", tone: "neutral" });
  assert.deepEqual(M.compareToAverage("impressionRate", m(0.9, 9, 0.1), avg), { text: "比全页平均高 30 个点", tone: "good" });
  assert.equal(M.compareToAverage("conversionRate", m(0.9, 9, 0.1), avg), null);
});

// ── GET /landing-pages/:id/versions/:v/source ─────────────────────

const { setupTestDb, teardownTestDb } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
await setupTestDb("lp-editor-data");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

test("version source for per-block draft compare", async () => {
  const p = await app.request("/landing-pages", "POST", { name: "数据层" });
  assert.equal(p.status, 200, p.text);
  const v = await app.request(`/landing-pages/${p.body.id}/versions`, "POST", {});
  assert.equal(v.status, 200, v.text);
  const src = await app.request(`/landing-pages/${p.body.id}/versions/${v.body.version}/source`);
  assert.equal(src.status, 200, src.text);
  assert.equal(src.body.source, p.body.draft, "就是存版本时的源（不是成品）");
  assert.equal((await app.request(`/landing-pages/${p.body.id}/versions/99/source`)).status, 404);
});
