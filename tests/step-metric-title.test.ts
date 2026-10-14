// 计算指标的步骤在算的时候就写指标的显示名，不露 platform_roas 这类本体里的名字（2026-10-14 走查 P1-1 遗留）
import test from "node:test";
import assert from "node:assert/strict";
import { ontologyStepName } from "../shared/ontology/labels.ts";

test("运行中的事件：参数里的指标名换成显示名；已经是标题或找不到时原样", async () => {
  const { withMetricTitle } = await import("../server/engine/durable/kumi-run.ts");
  const rt = { metrics: new Map([["platform_roas", { def: { title: "ROAS（平台口径）" } }], ["meta_review.cpa_x", { def: { title: "单次转化成本（场景）" } }]]) };
  assert.equal((withMetricTitle({ callId: "c", args: { metric: "platform_roas", period: "last_week" } }, rt).args as any).metric, "ROAS（平台口径）");
  assert.equal((withMetricTitle({ args: { metric: "cpa_x" } }, rt).args as any).metric, "单次转化成本（场景）");
  assert.equal((withMetricTitle({ args: { metric: "ROAS（平台口径）" } }, rt).args as any).metric, "ROAS（平台口径）");
  assert.equal((withMetricTitle({ args: { metric: "unknown_one" } }, rt).args as any).metric, "unknown_one");
});

test("还没出结果的步骤名：参数是标题写标题，是本体里的名字时写「计算指标」", () => {
  assert.equal(ontologyStepName("compute_metric", { metric: "ROAS（平台口径）" }, undefined, "zh"), "计算 ROAS（平台口径）");
  assert.equal(ontologyStepName("compute_metric", { metric: "platform_roas" }, undefined, "zh"), "计算指标");
});
