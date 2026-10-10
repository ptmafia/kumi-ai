/**
 * 确定性评估指标「指标口径一致」metric_consistency（计划 M1-8，设计 §4.6）：
 *   - 卡片：标了指标名（标签对上指标标题 / 同义词 / 名字，取最长的叫法）的数字，引用 compute_metric 结果 → 一致；手写数字 → 不一致；
 *     引用对照口径（counterpart）也算；$calc 全部参数都是同一指标的值才算；整行引用按行数计；标了我方口径指标名却引用别的步骤 → 平台口径；
 *   - 回答：指标名后面紧跟的数字在 compute_metric 结果里 → 一致；版本号、日期、计数不算；
 *   - observeUi 汇总卡片与最终回答；scoreCase：全一致 1、全不一致 0、没有指标数字不适用；不调评判模型。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { cardMetricConsistency, matchMetrics, textMetricConsistency, metricResultNumbers, type MetricVocab } from "../shared/ontology/metric-consistency.ts";
import { metricConsistency, observeUi, factsReason } from "../shared/eval-ui.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { StepSource } from "../shared/cards/resolve.ts";
import { translate } from "../shared/i18n/index.ts";

await setupTestDb("eval-metric-consistency");
const { scoreCase } = await import("../server/evals/metrics");
test.after(teardownTestDb);

const VOCAB: MetricVocab[] = [
  { name: "spend", title: "花费", synonyms: ["广告花费", "消耗"], perspective: "platform" },
  { name: "platform_roas", title: "ROAS（平台口径）", synonyms: ["平台 ROAS"], perspective: "platform" },
  { name: "roas", title: "ROAS", synonyms: ["投产比"], perspective: "ours", counterpart: "platform_roas" },
  { name: "orders", title: "订单数", perspective: "ours" },
];
const metricResult = { metric: { name: "platform_roas", title: "ROAS（平台口径）" }, rows: [{ group: { platform: "google_ads" }, value: 2 }, { group: { platform: "meta" }, value: 3 }], total: { value: 2.7742 } };
const spendResult = { metric: { name: "spend", title: "花费" }, rows: [], total: { value: 5115 } };
const steps: Record<string, StepSource> = {
  call_m: { stepId: "call_m", label: "x", ok: true, text: "", value: metricResult, metric: { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] } },
  call_s: { stepId: "call_s", label: "x", ok: true, text: "", value: spendResult, metric: { name: "spend", title: "花费", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] } },
  call_i: { stepId: "call_i", label: "读取报表", ok: true, text: "", value: { roas: 4.1, rows: [{ roas: 4 }, { roas: 5 }] } },
};
const lookup = (id: string) => steps[id];
const spec = (raw: unknown) => {
  const p = parseCardSpec(raw);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};

test("叫法匹配：取最长的；「ROAS（平台口径）」不算成「ROAS」；英文名不分大小写", () => {
  assert.deepEqual(matchMetrics("Meta ROAS（平台口径）", VOCAB).map((m) => m.name), ["platform_roas"]);
  assert.deepEqual(matchMetrics("Google Ads ROAS", VOCAB).map((m) => m.name), ["roas"]);
  assert.deepEqual(matchMetrics("总消耗", VOCAB).map((m) => m.name), ["spend"]);
  assert.deepEqual(matchMetrics("点击率", VOCAB), []);
});

test("卡片：引用 compute_metric → 一致；对照口径也算；手写数字、自己算的比率不一致；没有指标数字时 labeled 为 0", () => {
  const ok = cardMetricConsistency(
    spec({ type: "kpi", title: "ROAS", data: { items: [{ label: "Meta ROAS", value: { $ref: "call_m#/rows/1/value" } }, { label: "合计 ROAS（平台口径）", value: { $ref: "call_m#/total/value" } }] } }),
    lookup,
    VOCAB,
  );
  assert.deepEqual(ok, { labeled: 2, consistent: 2, platformSteps: [] });
  const bad = cardMetricConsistency(
    spec({
      type: "kpi",
      title: "ROAS",
      data: {
        items: [
          { label: "Meta ROAS", value: 3 },
          { label: "合计 ROAS", value: { $calc: { op: "ratio", args: [{ $ref: "call_m#/total/value" }, { $ref: "call_s#/total/value" }] } } },
          { label: "花费", value: { $ref: "call_s#/total/value" } },
        ],
      },
    }),
    lookup,
    VOCAB,
  );
  assert.deepEqual(bad, { labeled: 3, consistent: 1, platformSteps: [] });
  const none = cardMetricConsistency(spec({ type: "kpi", title: "点击", data: { items: [{ label: "点击率", value: { $ref: "call_i#/roas" } }] } }), lookup, VOCAB);
  assert.equal(none.labeled, 0);
});

test("卡片：表格整行引用按行数计；标了我方口径指标名却引用平台自报字段 → 那一步标平台口径", () => {
  const rows = cardMetricConsistency(
    spec({ type: "table", title: "各渠道", data: { columns: [{ key: "p", label: "渠道", type: "text" }, { key: "v", label: "ROAS（平台口径）", type: "number" }], rows: { $ref: "call_m#/rows", map: { p: "/group/platform", v: "/value" } } } }),
    lookup,
    VOCAB,
  );
  assert.deepEqual(rows, { labeled: 2, consistent: 2, platformSteps: [] });
  const platform = cardMetricConsistency(spec({ type: "kpi", title: "ROAS", data: { items: [{ label: "ROAS", value: { $ref: "call_i#/roas" } }] } }), lookup, VOCAB);
  assert.deepEqual(platform, { labeled: 1, consistent: 0, platformSteps: ["call_i"] });
});

test("卡片：本体里查出来的对象属性（「累计订单数」）不算平台自报字段，不标平台口径", () => {
  const q: StepSource = { stepId: "call_q", label: "查询对象", tool: "query_objects", ok: true, text: "", value: { rows: [{ customer_id: "1", orders_count: 2 }] } };
  const r = cardMetricConsistency(
    spec({ type: "table", title: "新客", data: { columns: [{ key: "id", label: "客户编号", type: "text" }, { key: "n", label: "累计订单数", type: "number" }], rows: { $ref: "call_q#/rows", map: { id: "/customer_id", n: "/orders_count" } } } }),
    (id) => (id === "call_q" ? q : lookup(id)),
    VOCAB,
  );
  assert.deepEqual(r.platformSteps, []);
});

test("回答：指标名后面的数字在 compute_metric 结果里 → 一致；版本号、日期、计数不算；万按显示精度比", () => {
  const computed = [metricResultNumbers(metricResult)!, metricResultNumbers(spendResult)!];
  assert.deepEqual(textMetricConsistency("双 11 期间 ROAS（平台口径 v1）：Meta 3，Google Ads 2。", VOCAB, computed), { labeled: 2, consistent: 2 });
  assert.deepEqual(textMetricConsistency("11 月 1 日到 11 日，14 个广告活动的 ROAS 合计 2.77。", VOCAB, computed), { labeled: 1, consistent: 1 });
  assert.deepEqual(textMetricConsistency("花费约 0.5 万，ROAS 是 4.2。", VOCAB, computed), { labeled: 2, consistent: 1 });
  assert.deepEqual(textMetricConsistency("订单数 120", VOCAB, computed), { labeled: 1, consistent: 0 }, "没算过的指标写的数字不一致");
  assert.deepEqual(textMetricConsistency("好的，已经改好了。", VOCAB, computed), { labeled: 0, consistent: 0 });
});

const msgs = (cardMc: { labeled: number; consistent: number } | null, answer: string) => [
  { role: "toolResult", data: { toolName: "compute_metric", isError: false, content: [{ type: "text", text: "[step:call_m]\n" + JSON.stringify({ ...metricResult, metric: { ...metricResult.metric, synonyms: ["平台 ROAS"] } }) }] } },
  ...(cardMc ? [{ role: "toolResult", data: { toolName: "show_card", isError: false, details: { kind: "card", card: { type: "kpi" }, verification: { status: "verified", checked: 2, metricConsistency: cardMc } } } }] : []),
  { role: "assistant", data: { content: [{ type: "text", text: answer }] } },
];

test("observeUi 汇总卡片与最终回答；scoreCase：一致 1、不一致 0、没有指标数字不适用", async () => {
  const good = observeUi(msgs({ labeled: 2, consistent: 2 }, "平台 ROAS：Meta 3、Google Ads 2"), { preview: false, metrics: VOCAB });
  assert.equal(good.metricLabeled, 4);
  assert.equal(good.metricConsistent, 4);
  const bad = observeUi(msgs({ labeled: 1, consistent: 0 }, "ROAS（平台口径）是 9.9"), { preview: false });
  assert.equal(bad.metricLabeled, 2);
  assert.equal(bad.metricConsistent, 0);
  const none = observeUi(msgs(null, "好的"), { preview: false });
  assert.equal(none.metricLabeled, undefined);
  assert.equal(metricConsistency(none), null);

  const spec = [{ id: "metric_consistency", key: "metric_consistency" as const, threshold: 0.9 }];
  const one = (await scoreCase({ input: "x", actualOutput: "y", ui: good }, spec, null))[0];
  assert.equal(one.score, 1);
  assert.equal(one.success, true);
  assert.deepEqual(one.facts, { consistent: 4, labeled: 4 });
  const zero = (await scoreCase({ input: "x", actualOutput: "y", ui: bad }, spec, null))[0];
  assert.equal(zero.score, 0);
  assert.equal(zero.success, false);
  const skipped = (await scoreCase({ input: "x", actualOutput: "y", ui: none }, spec, null))[0];
  assert.deepEqual(skipped.skipped, ["metricNumbers"]);
  assert.equal(factsReason("metric_consistency", one.facts!, (s, p) => translate("zh", s, p)), "4 / 4 个指标数字与本体按口径算出的结果一致");
  assert.equal(factsReason("metric_consistency", zero.facts!, (s, p) => translate("en", s, p)), "0 / 2 metric numbers match what the ontology computed");
});
