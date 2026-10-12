// 走查 12 建议：「获得积分合计」的预览栏贴的是兑换率的预览——模型把一句预览抄给了一批里的四个指标，
// 数字都在本会话的试算结果里（是兑换率的），「未核对」标不出来。按指标名把试算结果分开核对：贴错的从确认卡上去掉。
import test from "node:test";
import assert from "node:assert/strict";
import { foreignPreviews, resultMetricName } from "../shared/ontology/build/preview-owner.ts";
import { collectNumbers } from "../shared/ontology/build/number-provenance.ts";

/** 走查 12 会话里那次兑换率试算（preview_metric 的结果） */
const rateResult = { metric: "points_exchange_rate", total: { value: 0.454468944622, numerator: 5400, denominator: 11882 }, rows: [{ key: "普通", value: 0.679117147708 }, { key: "金卡", value: 0.514851485149 }, { key: "银卡", value: 0.103412616339 }] };
const ratePreview = "9 月：整体 45.4%（普通 67.9%、金卡 51.5%、银卡 10.3%）";
const metric = (name: string, preview: string) => ({ op: "add", kind: "metric", name, value: { name }, evidence: { preview } });

test("一句预览抄给了几个指标：只有兑换率自己的留下，其余标出来源", () => {
  const byMetric = new Map([[resultMetricName(rateResult)!, collectNumbers(rateResult)]]);
  const changes = [
    { op: "add", kind: "measure", name: "points_earned", value: {}, evidence: { preview: ratePreview } },
    metric("points_exchange_rate", ratePreview),
    metric("points_earned_total", ratePreview),
    metric("points_redeemed_total", ratePreview),
    metric("order_amount_total_metric", "9 月：整体 ¥11,882"),
  ];
  const bad = foreignPreviews(changes, byMetric);
  assert.deepEqual(bad.map((b) => [b.index, b.name, b.from]), [
    [2, "points_earned_total", "points_exchange_rate"],
    [3, "points_redeemed_total", "points_exchange_rate"],
  ]);
});

test("自己试算过、数对得上的不动；没有数字的预览不动；选项用临时名字试算的不算别的指标", () => {
  const own = { metric: "member_points_12.points_earned_total", total: { value: 11882 } };
  const byMetric = new Map([
    ["points_exchange_rate", collectNumbers(rateResult)],
    ["points_earned_total", collectNumbers(own)],
    ["option_b", collectNumbers({ total: { value: 2500.5 } })],
  ]);
  assert.equal(resultMetricName({ metric: { name: "x.y" } }), "x.y");
  const changes = [metric("points_exchange_rate", ratePreview), metric("points_earned_total", "9 月：整体 11,882 分"), metric("member_count_metric", "暂时算不出来"), metric("avg", "9 月 2,500.5")];
  assert.deepEqual(foreignPreviews(changes, byMetric), []);
});
