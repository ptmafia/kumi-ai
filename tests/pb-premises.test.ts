/**
 * 工具结果写明的前提，回答必须如实带出（本体实测 2026-10-27 P0-3：Gemini 把没扣退款的 1.66 说成「扣除退款后的真实 ROAS」，
 * 工具结果里明明写着「已退款的金额没有扣掉」）。不靠模型自觉，服务端保证：
 *   - 前提挂在指标上（本体里「挂在指标上的说明」）：没扣退款的那几个（订单金额、客单价、净销售额、自有口径 ROAS）各挂一条，
 *     扣了退款的（MER、净销售额（扣退款））不挂；订单类型上的通用说明不再写「没有扣掉退款」（对 MER 不成立）；
 *   - 自有口径 ROAS 不再叫「真实 ROAS」（用户说「扣掉退款后真实的 ROAS」时会被认成它）；
 *   - compute_metric 的结果带结构化的必述前提 mustState（给模型），details.premises 给界面；取数不全的提醒也算前提；
 *   - 「我替你做了这些选择」下面常显一行「前提」（不管有没有出卡片），三语。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { templateCore, templateOf } from "../server/ontology/templates/index.ts";
import { isMetricReuse, type MetricDef } from "../shared/ontology/types.ts";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";
import { translate } from "../shared/i18n/index.ts";

const core = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: "act_1" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
const metricNames = new Set(core.metrics.filter((m) => !isMetricReuse(m)).map((m) => (m as MetricDef).name));
const premiseOf = (name: string) => (core.guidance ?? []).filter((g) => g.metric === name && !g.triggers?.length).map((g) => g.text);

test("没扣退款的指标各挂一条前提；扣了退款的不挂；订单上的通用说明不再说没扣退款", () => {
  for (const n of ["order_total", "aov", "net_sales", "roas"]) {
    assert.ok(metricNames.has(n), `模板里有 ${n}`);
    assert.ok(premiseOf(n).some((t) => /退款/.test(t)), `${n} 挂了退款前提：${JSON.stringify(premiseOf(n))}`);
  }
  for (const n of ["mer", "net_sales_after_refunds", "refunds"]) assert.deepEqual(premiseOf(n), [], `${n} 不挂`);
  const typeNote = (core.guidance ?? []).find((g) => g.name === "order_validity_note");
  assert.ok(typeNote && !/没有扣掉/.test(typeNote.text), typeNote?.text);
  const roas = core.metrics.find((m) => !isMetricReuse(m) && (m as MetricDef).name === "roas") as MetricDef;
  assert.ok(!(roas.synonyms ?? []).includes("真实 ROAS"), JSON.stringify(roas.synonyms));
});

test("「我替你做了这些选择」里常显前提（不管有没有出卡片）", () => {
  const call: TrustCall = {
    id: "c1",
    tool: "compute_metric",
    ok: true,
    args: { metric: "roas", period: "last_week" },
    result: JSON.stringify({ metric: { name: "roas", title: "ROAS（自有口径）" }, period: { from: "2026-10-19", to: "2026-10-25" }, total: { value: 1.66 } }),
    details: { kind: "metric_trust", v: 1, period: { arg: "last_week", applies: true, weekStart: "monday", tzSource: "ontology" }, premises: [{ text: "已退款的金额没有扣掉" }] },
  };
  const out = assumptionsOf([call]);
  const p = out.find((a) => a.kind === "premise");
  assert.ok(p, JSON.stringify(out));
  assert.equal((p as { text?: string }).text, "已退款的金额没有扣掉");
  assert.notEqual(translate("en", "前提"), "前提");
  assert.notEqual(translate("ja", "这次取数的情况"), "这次取数的情况");
});

test("compute_metric：挂在指标上的说明进结构化的 mustState（给模型）和 details.premises（给界面）；挂在类型上的不算", async () => {
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  const { setupTestDb, teardownTestDb, seedWorkspace } = await import("./helpers/db.ts");
  const { startFakePlatforms } = await import("./helpers/fake-ad-platforms.ts");
  const { addFakeIntegrations, publishDtcCore } = await import("./helpers/ontology-live.ts");
  await setupTestDb("pb-premises");
  const fake = await startFakePlatforms();
  try {
    await import("../server/assets/hooks");
    const { ctx } = await seedWorkspace({ workspaceId: "ws_pb_premises", userId: "u_pp", name: "PP" });
    await addFakeIntegrations(ctx, fake);
    await publishDtcCore(ctx, (d) => {
      d.guidance = [...(d.guidance ?? []), { name: "net_sales_refund_note", metric: "net_sales", text: "已退款的金额没有扣掉" }, { name: "order_type_note", on: "order", text: "只算有效订单" }];
    });
    const { loadRuntime } = await import("../server/ontology/runtime.ts");
    const { metricResult } = await import("../server/ontology/tools.ts");
    const { newMetricTrace, metricTrustOf } = await import("../server/ontology/trust.ts");
    const rt = await loadRuntime(ctx, { ids: ["core"] });
    const trace = newMetricTrace();
    const out = (await metricResult(ctx, rt, { metric: "net_sales", period: "last_30_days" } as never, { trace })) as { mustState?: string[]; answerNotes: string[] };
    assert.deepEqual(out.mustState, ["已退款的金额没有扣掉"]);
    assert.ok(out.answerNotes.some((n) => /mustState/.test(n)), JSON.stringify(out.answerNotes));
    const trust = metricTrustOf(rt, "net_sales", "last_30_days", undefined, trace);
    assert.deepEqual(trust?.premises, [{ text: "已退款的金额没有扣掉" }]);
    const spend = (await metricResult(ctx, rt, { metric: "spend", period: "last_30_days" } as never, { trace: newMetricTrace() })) as { mustState?: string[] };
    assert.equal(spend.mustState, undefined, "没有前提就没有这个字段");
  } finally {
    await fake.close();
    await teardownTestDb();
  }
});
