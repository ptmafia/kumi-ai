// 真实模型走查 11 严重 6（R11-C）：前后对比没抓到退步（兑换率 45.4% → 40.1%，期望 0.454，判「持平，对错一样」）。
// 根因三处：基准题的期望值按指标标题写（「积分兑换率」），只按指标名比就永远对不上；百分比写成 45.4 也要认；
// 两边都没算出这个指标（工具出错）时不能判「对错一样」，要写没比较成。
import test from "node:test";
import assert from "node:assert/strict";
import { expectedMetricsScore, observeUi } from "../shared/eval-ui.ts";
import { judgeCase, type CaseSide } from "../shared/ontology/compare.ts";

const result = (value: number, extra: Record<string, unknown> = {}) => ({
  role: "toolResult",
  data: { toolName: "compute_metric", content: [{ type: "text", text: "[step:c1] " + JSON.stringify({ metric: { name: "member_points.points_redeem_rate", title: "积分兑换率", synonyms: ["兑换率"], format: "percent", ...extra }, total: { value }, rows: [] }) }] },
});

test("期望值按指标标题、同义词写也认；全名、短名照旧", () => {
  const ui = observeUi([result(0.454468944622)], { preview: false });
  for (const metric of ["积分兑换率", "兑换率", "member_points.points_redeem_rate", "points_redeem_rate"])
    assert.deepEqual(expectedMetricsScore([{ metric, value: 0.454, tolerance: 0.02 }], ui), { score: 1, matched: 1, wanted: 1 }, metric);
  assert.deepEqual(expectedMetricsScore([{ metric: "订单金额合计", value: 0.454 }], ui), { score: 0, matched: 0, wanted: 1 }, "别的指标不算");
});

test("退步要抓得到：期望 0.454，改后算出 0.4006 → 不在容差内", () => {
  const before = observeUi([result(0.454468944622)], { preview: false });
  const after = observeUi([result(0.400592179744)], { preview: false });
  assert.equal(expectedMetricsScore([{ metric: "积分兑换率", value: 0.454, tolerance: 0.02 }], before)!.score, 1);
  assert.equal(expectedMetricsScore([{ metric: "积分兑换率", value: 0.454, tolerance: 0.02 }], after)!.score, 0);
});

test("百分比指标：期望写成 45.4（百分数）也认；不是百分比的指标不乘 100", () => {
  const ui = observeUi([result(0.454468944622)], { preview: false });
  assert.equal(expectedMetricsScore([{ metric: "积分兑换率", value: 45.4 }], ui)!.score, 1);
  assert.equal(expectedMetricsScore([{ metric: "积分兑换率", value: 40.06 }], ui)!.score, 0);
  const plain = observeUi([result(0.454468944622, { format: "number" })], { preview: false });
  assert.equal(expectedMetricsScore([{ metric: "积分兑换率", value: 45.4 }], plain)!.score, 0);
});

test("两边都没算出这个指标（工具出错）：没比较成，不判「对错一样」；改后才没算出来照旧是严重退步", () => {
  const side = (expected: "pass" | "fail", computed: boolean): CaseSide => ({ status: "done", answerable: true, expected, computed });
  const c = (d: CaseSide, p: CaseSide) => judgeCase({ id: "q1", input: "上个月积分兑换率是多少", draft: d, published: p });
  const none = c(side("fail", false), side("fail", false));
  assert.equal(none.outcome, "skipped");
  assert.match(none.reason.message, /都没算出/);
  assert.equal(c(side("fail", true), side("pass", true)).outcome, "hard");
  assert.equal(c(side("fail", false), side("pass", true)).outcome, "hard");
  assert.equal(c(side("fail", true), side("fail", true)).outcome, "same", "两边都算了、都不对：对错一样");
});
