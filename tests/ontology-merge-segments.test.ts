// 套模板合并进已有本体时的分群（mergeIntoExisting，server/ontology/templates/apply.ts）：已有同名指标照旧保留（不覆盖），片段带来的分群要是用到的指标
// 在合并后不能按分群的类型分组（validate.ts 的 segment_metric_dimension），就不带进来——否则套完模板本体就发布不了
// （门槛种子 10-14：3008 库的公共本体已有维度只有 platform / campaign / date 的「花费」，套 DTC 模板带进「本月预算快花完」，发布被挡）。
import test from "node:test";
import assert from "node:assert/strict";
import { mergeIntoExisting } from "../shared/ontology/merge.ts";
import { emptyDef, type OntologyDef } from "../shared/ontology/types.ts";

const metric = (name: string, dimensions: string[]) => ({ name, title: name, type: "simple", measure: name, dimensions, perspective: "platform" }) as never;

test("片段的分群用到的指标在合并后不能按分群的类型分组：不带进来；能分组的照常带进来", () => {
  const core: OntologyDef = { ...emptyDef(), metrics: [metric("spend", ["platform", "campaign", "date"])] };
  const fragment: OntologyDef = {
    ...emptyDef(),
    metrics: [metric("spend", ["platform", "campaign", "marketing_initiative", "date"])],
    segments: [
      { name: "budget_80", title: "本月预算快花完", on: "marketing_initiative", where: "budget > 0 && metric('spend', 'this_month') >= 0.8 * budget" },
      { name: "ungrouped", title: "未归组的新活动", on: "campaign", where: "metric('spend') > 0" },
      { name: "plain", title: "只看属性", on: "marketing_initiative", where: "budget > 0" },
    ],
  };
  const out = mergeIntoExisting(core, fragment);
  assert.deepEqual((out.segments ?? []).map((s) => s.name).sort(), ["plain", "ungrouped"]);
  // 已有的同名指标不覆盖
  assert.deepEqual((out.metrics[0] as { dimensions: string[] }).dimensions, ["platform", "campaign", "date"]);
});

test("已有本体里自己的分群照旧保留（只筛片段带来的）", () => {
  const core: OntologyDef = { ...emptyDef(), metrics: [metric("spend", ["campaign"])], segments: [{ name: "mine", title: "我的", on: "marketing_initiative", where: "metric('spend') > 0" }] };
  const out = mergeIntoExisting(core, { ...emptyDef(), segments: [] });
  assert.deepEqual((out.segments ?? []).map((s) => s.name), ["mine"]);
});
