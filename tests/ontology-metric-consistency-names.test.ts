// 出处核对误报（真实模型走查 9）：度量和指标同名（「已转商机线索数」既是度量、又是一个简单指标；线索转化率 = 已转商机线索数 ÷ 线索数），
// 卡片「已转商机线索数」列引用线索转化率的 compute_metric 结果里的 numerator——这就是同一个度量算出来的数，不能算「不是 compute_metric 算的」。
// 发布检查「必须评审」的名单里同名的度量和指标只列一次。
import test from "node:test";
import assert from "node:assert/strict";
import { cardMetricConsistency, type MetricVocab } from "../shared/ontology/metric-consistency.ts";
import type { SourceLookup } from "../shared/cards/resolve.ts";
import type { CardSpec } from "../shared/cards/types.ts";

const vocab: MetricVocab[] = [
  { name: "lead_conversion_rate", title: "线索转商机率", perspective: "ours", numerator: "converted_leads", denominator: "lead_count" },
  { name: "converted_leads", title: "已转商机线索数", perspective: "ours", measure: "converted_leads" },
  { name: "lead_total", title: "线索数", perspective: "ours", measure: "lead_count" },
  { name: "opportunity_count", title: "商机数", perspective: "ours", measure: "opportunity_count" },
];
const result = { metric: { name: "lead_conversion_rate" }, rows: [{ channel: "官网", value: 0.4, numerator: 2, denominator: 5 }, { channel: "展会", value: 0.4, numerator: 2, denominator: 5 }] };
const lookup: SourceLookup = (id) => (id === "s1" ? { stepId: "s1", label: "", ok: true, value: result, text: "", tool: "compute_metric", metric: { name: "lead_conversion_rate", title: "线索转商机率", perspective: "ours", version: 1, scope: "core" } as never } : undefined);

test("比率指标结果里的分子 / 分母，标签是同一度量的简单指标名：算一致（不是误报）", () => {
  const spec = {
    type: "table",
    title: "各渠道线索转化",
    data: {
      columns: [
        { key: "channel", label: "渠道", type: "text" },
        { key: "converted", label: "已转商机线索数", type: "number" },
        { key: "leads", label: "线索数", type: "number" },
        { key: "rate", label: "线索转商机率", type: "percent" },
      ],
      rows: [0, 1].map((i) => ({ channel: { $ref: `s1#/rows/${i}/channel` }, converted: { $ref: `s1#/rows/${i}/numerator` }, leads: { $ref: `s1#/rows/${i}/denominator` }, rate: { $ref: `s1#/rows/${i}/value` } })),
    },
  } as unknown as CardSpec;
  assert.deepEqual(cardMetricConsistency(spec, lookup, vocab), { labeled: 6, consistent: 6 });
  // 整行引用（map）也一样
  const whole = { ...spec, data: { ...(spec.data as object), rows: { $ref: "s1#/rows", map: { channel: "/channel", converted: "/numerator", leads: "/denominator", rate: "/value" } } } } as unknown as CardSpec;
  assert.deepEqual(cardMetricConsistency(whole, lookup, vocab), { labeled: 6, consistent: 6 });
});

test("分子标成了别的指标名（商机数）：仍不一致", () => {
  const spec = { type: "kpi", title: "x", data: { items: [{ label: "商机数", value: { $ref: "s1#/rows/0/numerator" } }] } } as unknown as CardSpec;
  assert.deepEqual(cardMetricConsistency(spec, lookup, vocab), { labeled: 1, consistent: 0 });
});
