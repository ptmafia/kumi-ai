// 走查 12 N8：改前改后对比是缓存的——更新基准题的期望值后，发布对话框还是旧结论；结论里也没有改前改后的数字；
// 金卡那题两边算出的数一样，裁判偏好写法也标成「变好」（噪声）。
// - 记录带受影响的题的指纹（题目、期望值）：题变了就过期，重新比较（复用 compare_pending）；
// - 只算出一个数的题带上改前改后的数（发布对话框写「改前 45.4% → 改后 40.1%」）；
// - 两边算出的数（或回答里加粗的数）一样时，裁判的偏好不算变好 / 退步。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { casesFingerprint, compareFresh, headlineNumbers, judgeCase, type CaseSide, type CompareView } from "../shared/ontology/compare.ts";
import { CompareLine } from "../src/features/ontology/CompareLine.tsx";

test("指纹：期望值改了就变；顺序不算", () => {
  const a = { id: "q1", input: "上个月积分兑换率是多少", expectedMetrics: [{ metric: "积分兑换率", value: 0.454 }] } as never;
  const b = { id: "q2", input: "金卡呢" } as never;
  const a2 = { id: "q1", input: "上个月积分兑换率是多少", expectedMetrics: [{ metric: "积分兑换率", value: 0.401 }] } as never;
  assert.equal(casesFingerprint([a, b]), casesFingerprint([b, a]));
  assert.notEqual(casesFingerprint([a, b]), casesFingerprint([a2, b]));
  const rec = { draftHash: "d", baseV: 3, status: "done", casesHash: casesFingerprint([a, b]) } as never;
  assert.equal(compareFresh(rec, { draftHash: "d", v: 3, casesHash: casesFingerprint([a, b]) }), true);
  assert.equal(compareFresh(rec, { draftHash: "d", v: 3, casesHash: casesFingerprint([a2, b]) }), false);
  // 没有受影响的题 / 还在等的记录不因为题变了作废（从零搭建：先存口径、后存基准题，发布不能被 compare_pending 拦住）
  for (const status of ["none", "waiting", "running", "error"]) assert.equal(compareFresh({ ...(rec as object), status } as never, { draftHash: "d", v: 3, casesHash: casesFingerprint([a2, b]) }), true, status);
});

test("两边算出的数一样：裁判偏好写法不算变好；数不一样照旧", () => {
  const side = (values: number[], headline?: string): CaseSide => ({ status: "done", answerable: true, values, ...(headline ? { headline } : {}) });
  const same = judgeCase({ id: "q", input: "上个月金卡会员的积分兑换率是多少", draft: side([0.1034, 0.4006, 0.5148, 0.679]), published: side([0.1034, 0.4006, 0.5148, 0.679]), pairwise: "draft" });
  assert.equal(same.outcome, "same");
  assert.match(same.reason.message, /算出的数一样/);
  // 分组的数因为整体口径变了不完全一样，但回答的加粗数字一样（金卡 51.5%）
  const head = judgeCase({ id: "q", input: "金卡", draft: side([0.4006, 0.5148], "51.5%"), published: side([0.4545, 0.5148], "51.5%"), pairwise: "draft" });
  assert.equal(head.outcome, "same");
  const diff = judgeCase({ id: "q", input: "整体", draft: side([0.4006], "40.1%"), published: side([0.4545], "45.4%"), pairwise: "draft" });
  assert.equal(diff.outcome, "better");
  assert.equal(headlineNumbers("上个月金卡会员的**积分兑换率是 51.5%**（兑换 1,300 分）"), "51.5%");
  assert.equal(headlineNumbers("**口径**：订单 **¥11,882**"), "11882");
  assert.equal(headlineNumbers("没有加粗 45.4%"), undefined);
});

test("发布对话框：有退步时逐题列表直接展开，写改前改后的数", () => {
  const view: CompareView = {
    needed: true,
    fresh: true,
    status: "done",
    line: "前后对比：0 道变好 · 0 道退步 · 1 道严重退步",
    bad: true,
    etaMinutes: null,
    cases: [{ caseId: "q", input: "上个月积分兑换率是多少", outcome: "hard", reason: "改了以后算出的数和期望值对不上了", numbers: { before: 0.4545, after: 0.40059, percent: true } }],
  };
  const html = renderToStaticMarkup(h(CompareLine, { view, defaultOpen: true }));
  assert.match(html, /data-ontology-compare-cases/);
  assert.match(html, /45\.5%.*40\.1%/);
  assert.doesNotMatch(renderToStaticMarkup(h(CompareLine, { view })), /data-ontology-compare-cases/, "默认收起");
});

// ── DB：期望值改了，对比过期并重新排 ──

await setupTestDb("ontology-r12-compare");
after(teardownTestDb);
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const bench = await import("../server/ontology/benchmark.ts");
const { scheduleCompare, compareStatus } = await import("../server/ontology/compare.ts");
const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
const { ctx } = await seedWorkspace({ workspaceId: "ws_r12_compare", userId: "u_r12_cmp", name: "S" });
const core0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(ctx, "core");
const q = (value: number) => [{ id: "q_budget", input: "预算合计是多少", ontologyRefs: { types: [], metrics: ["budget_total"] }, expectedMetrics: [{ metric: "budget_total", value }] }];
await bench.saveBenchmarkQuestions(ctx, "core", q(100));
// 改口径：预算合计只算有名称的活动（度量加筛选，口径签名变了）
{
  const cur = await getOntology(ctx, "core");
  const def = structuredClone(cur.data.draft);
  def.measures[0] = { ...def.measures[0], filter: "name != null" } as never;
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
}

test("基准题的期望值改了：比较完的结果过期，重新排一次（记录换成新的指纹）", async () => {
  const first = await scheduleCompare(ctx, "core");
  assert.ok(first && first.status === "waiting", JSON.stringify(first));
  assert.ok(first!.casesHash);
  // 当作已经比较完
  await writeBuildMeta(ctx, "core", (d) => ({ build: { ...((d.build as Record<string, unknown>) ?? {}), compare: { ...first!, status: "done", finishedAt: 1, result: { better: 0, worse: 0, same: 1, hard: 0, skipped: 0, cases: [] } } } }));
  assert.equal((await compareStatus(ctx, "core", "zh")).fresh, true);
  await bench.saveBenchmarkQuestions(ctx, "core", q(80));
  assert.equal((await compareStatus(ctx, "core", "zh")).fresh, false, "期望值改了：结果过期");
  const second = await scheduleCompare(ctx, "core", { now: true });
  assert.ok(second && second.status === "waiting");
  assert.notEqual(second!.casesHash, first!.casesHash);
  assert.equal((await compareStatus(ctx, "core", "zh")).fresh, true);
});
