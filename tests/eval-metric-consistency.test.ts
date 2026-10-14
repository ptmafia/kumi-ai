/**
 * 确定性评估指标「指标口径一致」metric_consistency（计划 M1-8，设计 §4.6）：
 *   - 卡片：标了指标名（标签对上指标标题 / 同义词 / 名字，取最长的叫法）的数字，引用 compute_metric 结果 → 一致；手写数字 → 不一致；
 *     引用对照口径（counterpart）也算；$calc 全部参数都是同一指标的值才算；整行引用按行数计；标了自有口径指标名却引用别的步骤 → 平台口径；
 *   - 回答：指标名后面紧跟的数字在 compute_metric 结果里 → 一致；版本号、日期、计数不算；
 *   - observeUi 汇总卡片与最终回答；scoreCase：全一致 1、全不一致 0、没有指标数字不适用；不调评判模型。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { cardMetricConsistency, platformFieldsOf, platformReportedSteps, matchMetrics, textMetricConsistency, metricResultNumbers, type MetricVocab } from "../shared/ontology/metric-consistency.ts";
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
  assert.deepEqual(ok, { labeled: 2, consistent: 2 });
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
  assert.deepEqual(bad, { labeled: 3, consistent: 1 });
  const none = cardMetricConsistency(spec({ type: "kpi", title: "点击", data: { items: [{ label: "点击率", value: { $ref: "call_i#/roas" } }] } }), lookup, VOCAB);
  assert.equal(none.labeled, 0);
});

test("卡片：表格整行引用按行数计", () => {
  const rows = cardMetricConsistency(
    spec({ type: "table", title: "各渠道", data: { columns: [{ key: "p", label: "渠道", type: "text" }, { key: "v", label: "ROAS（平台口径）", type: "number" }], rows: { $ref: "call_m#/rows", map: { p: "/group/platform", v: "/value" } } } }),
    lookup,
    VOCAB,
  );
  assert.deepEqual(rows, { labeled: 2, consistent: 2 });
  const platform = cardMetricConsistency(spec({ type: "kpi", title: "ROAS", data: { items: [{ label: "ROAS", value: { $ref: "call_i#/roas" } }] } }), lookup, VOCAB);
  assert.deepEqual(platform, { labeled: 1, consistent: 0 });
});

// 「平台口径」按出处判断，不按列名（M2-9 验收）：数字来自 compute_metric 的看那个指标（出处本身写口径），
// 来自本体查询的看那个属性是不是平台口径指标用到的数（例如每日广告花费的转化价值），来自集成动作的原始结果都是平台自报
const DEF = {
  measures: [
    { name: "spend", on: "ad_spend_daily", agg: "sum", property: "spend" },
    { name: "conversion_value", on: "ad_spend_daily", agg: "sum", property: "conversion_value" },
    { name: "returning_customers", on: "customer", agg: "count", filter: "orders_count >= 2" },
    { name: "new_customers", on: "customer", agg: "count" },
  ],
  metrics: [
    { name: "platform_roas", perspective: "platform", type: "ratio", numerator: "conversion_value", denominator: "spend" },
    { name: "repeat_rate", perspective: "ours", type: "ratio", numerator: "returning_customers", denominator: "new_customers" },
  ],
};
const isPlatform = platformFieldsOf(DEF.metrics as never, DEF.measures as never);
const pSteps: Record<string, StepSource> = {
  ...steps,
  q_spend: { stepId: "q_spend", label: "查询对象", tool: "query_objects", ok: true, text: "", value: { type: "ad_spend_daily", rows: [{ spend: 10, conversion_value: 30 }] } },
  q_cust: { stepId: "q_cust", label: "查询对象", tool: "query_objects", ok: true, text: "", value: { type: "customer", rows: [{ customer_id: "1", orders_count: 2 }] } },
  i_meta: { stepId: "i_meta", label: "Meta · 广告洞察", tool: "int_abcd1234_get_insights", ok: true, text: "", value: { data: [{ spend: "10" }] } },
};
const pLookup = (id: string) => pSteps[id];

test("平台口径按出处：平台口径指标用到的属性（转化价值）标；名字带指标名的别的属性（累计订单数）不标", () => {
  assert.equal(isPlatform("ad_spend_daily", "conversion_value"), true);
  assert.equal(isPlatform("ad_spend_daily", "spend"), true);
  assert.equal(isPlatform("customer", "orders_count"), false);
  const card = spec({
    type: "table",
    title: "新客",
    data: { columns: [{ key: "id", label: "客户编号", type: "text" }, { key: "n", label: "累计订单数", type: "number" }], rows: { $ref: "q_cust#/rows", map: { id: "/customer_id", n: "/orders_count" } } },
  });
  assert.deepEqual(platformReportedSteps(card, pLookup, isPlatform), []);
  const roas = spec({ type: "kpi", title: "ROAS", data: { items: [{ label: "ROAS", value: { $calc: { op: "ratio", args: [{ $ref: "q_spend#/rows/0/conversion_value" }, { $ref: "q_spend#/rows/0/spend" }] } } }] } });
  assert.deepEqual(platformReportedSteps(roas, pLookup, isPlatform), ["q_spend"]);
});

test("平台口径按出处：列名带不带指标名都一样；compute_metric 的出处自己写口径不另标；集成动作的原始结果标", () => {
  const plain = spec({ type: "kpi", title: "x", data: { items: [{ label: "随便叫", value: { $ref: "q_spend#/rows/0/conversion_value" } }] } });
  assert.deepEqual(platformReportedSteps(plain, pLookup, isPlatform), ["q_spend"]);
  const metric = spec({ type: "kpi", title: "x", data: { items: [{ label: "ROAS", value: { $ref: "call_m#/rows/0/value" } }] } });
  assert.deepEqual(platformReportedSteps(metric, pLookup, isPlatform), []);
  const raw = spec({ type: "kpi", title: "x", data: { items: [{ label: "花费", value: { $ref: "i_meta#/data/0/spend" } }] } });
  assert.deepEqual(platformReportedSteps(raw, pLookup, isPlatform), ["i_meta"]);
  const other = spec({ type: "kpi", title: "x", data: { items: [{ label: "ROAS", value: { $ref: "call_i#/roas" } }] } });
  assert.deepEqual(platformReportedSteps(other, pLookup, isPlatform), [], "别的步骤（读报表）不知道口径，不标");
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

// 门槛最终跑表（ds I02-1）：引用数据表（read_reference 读到的表格资产、query_table、read_attachment）的数字，列名正好叫「花费」，
// 原来按「标了指标名却不是 compute_metric 算的」判不一致，show_card 要求改用 compute_metric 重发——表格数据根本不在本体里，
// 模型只能原样重发、再把回答写一遍。表格数据不是对本体指标的说法，不计入；手写的、引用本体查询 / 集成原始结果的照样算。
test("卡片：引用数据表（表格资产、query_table、附件）的数字不按本体指标核对；手写与本体 / 集成结果照旧", () => {
  const tableSteps: Record<string, StepSource> = {
    ...steps,
    call_t: { stepId: "call_t", label: "读取资产", ok: true, text: "", tool: "read_reference", value: { kind: "table", rows: [{ spend: 10750 }] } },
    call_q: { stepId: "call_q", label: "查询数据表", ok: true, text: "", tool: "query_table", value: { rows: [{ spend: 10500 }] } },
    call_a: { stepId: "call_a", label: "读取附件", ok: true, text: "", tool: "read_attachment", value: { rows: [{ spend: 9750 }] } },
    call_p: { stepId: "call_p", label: "读取资产", ok: true, text: "", tool: "read_reference", value: { kind: "page", content: "花费 5000" } },
  };
  const look = (id: string) => tableSteps[id];
  const table = cardMetricConsistency(
    spec({ type: "kpi", title: "10 月投放表", data: { items: [{ label: "花费（元）", value: { $ref: "call_t#/rows/0/spend" } }, { label: "花费", value: { $ref: "call_q#/rows/0/spend" } }, { label: "花费", value: { $ref: "call_a#/rows/0/spend" } }] } }),
    look,
    VOCAB,
  );
  assert.deepEqual(table, { labeled: 0, consistent: 0 });
  const rows = cardMetricConsistency(spec({ type: "table", title: "表", data: { columns: [{ key: "v", label: "花费", type: "number" }], rows: { $ref: "call_q#/rows", map: { v: "/spend" } } } }), look, VOCAB);
  assert.deepEqual(rows, { labeled: 0, consistent: 0 }, "整行引用数据表同样不计");
  // 没有放宽：手写、引用集成原始结果、读文档页面里的数照样计入且不一致；混着手写的 $calc 照样不一致
  const bad = cardMetricConsistency(
    spec({ type: "kpi", title: "x", data: { items: [{ label: "花费", value: 10750 }, { label: "ROAS", value: { $ref: "call_i#/roas" } }, { label: "花费", value: { $ref: "call_p#/content" } }, { label: "花费", value: { $calc: { op: "sum", args: [{ $ref: "call_q#/rows/0/spend" }, 100] } } }] } }),
    look,
    VOCAB,
  );
  assert.deepEqual(bad, { labeled: 4, consistent: 0 });
});

// 门槛最终跑表（sonnet K05-3）：日文提问时卡片列名写 compute_metric 结果 display 里的「広告費」（场景「双 11」的「花费」翻过来的），
// 原来只认中文标题与同义词：「広告費」只对上公共本体「花费」的日文同义词，引用的却是场景的「花费」→ 判不一致，要求重发两次。
// 指标标题的英文 / 日文译名（同一部术语词典）也算这个指标的叫法；手写数字照样不一致。
test("卡片：标签写指标标题的日文 / 英文译名，引用同一指标的 compute_metric 结果算一致", () => {
  const vocab: MetricVocab[] = [
    { name: "spend", title: "花费", synonyms: ["広告費"], perspective: "platform" },
    { name: "double11.d11_spend", title: "花费", synonyms: ["广告花费", "消耗"], perspective: "platform" },
  ];
  const st: Record<string, StepSource> = {
    call_d: { stepId: "call_d", label: "x", ok: true, text: "", value: { rows: [{ value: 97200 }, { value: 194400 }], total: { value: 291600 } }, metric: { name: "double11.d11_spend", title: "花费", perspective: "platform", version: 1, scope: "double11", mode: "stored", platforms: [] } },
  };
  const look = (id: string) => st[id];
  const ja = cardMetricConsistency(spec({ type: "table", title: "双11 チャネル別広告費", data: { columns: [{ key: "c", label: "チャネル", type: "text" }, { key: "s", label: "広告費", type: "currency" }], rows: { $ref: "call_d#/rows", map: { c: "/group/p", s: "/value" } } } }), look, vocab);
  assert.deepEqual(ja, { labeled: 2, consistent: 2 });
  const en = cardMetricConsistency(spec({ type: "kpi", title: "x", data: { items: [{ label: "Ad spend", value: { $ref: "call_d#/total/value" } }] } }), look, vocab);
  assert.deepEqual(en, { labeled: 1, consistent: 1 });
  const bad = cardMetricConsistency(spec({ type: "kpi", title: "x", data: { items: [{ label: "広告費", value: 291600 }] } }), look, vocab);
  assert.deepEqual(bad, { labeled: 1, consistent: 0 });
});
