// 懂你：排名 / 筛选默认排除没意义的样本（UX 北极星 ⑤，feat/ux-sensible-defaults；静态稿 kumi-mockups/ux-north-star.html §5）。
// 真实复测 r8–r11 q5「上周 ROAS 最差的 3 个」：结果是 39 个零转化活动里花费最多的 3 个（ranking.ties = 39 个 0）。
// 比率指标排名时：分子为 0 的、分母不到这次各分组分母中位数 20% 的不比，排除了什么写进结果、「我替你做了这些选择」（可改成包括没有转化的）、
// 回答下面给「看 N 个没有转化的」；普通合计、按日期拆的不受影响。端到端用例在 tests/trust-model-visible.test.ts 末尾。
import test from "node:test";
import assert from "node:assert/strict";
import { meaningfulSample, rankRows } from "../server/ontology/metrics.ts";
import { GATE_META } from "../scripts/gate/fake-platforms.ts";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";

/** 照 r11 q5 的形状：41 个有转化（花费 60–1,500）、39 个零转化（花费 20–286）、3 个花费不到 10 块的有转化活动 */
const rows = [
  ...Array.from({ length: 41 }, (_, i) => ({ group: { campaign: { title: `有转化 ${i}` } }, numerator: (i + 1) * 30, denominator: 60 + i * 35, value: ((i + 1) * 30) / (60 + i * 35) })),
  ...Array.from({ length: 39 }, (_, i) => ({ group: { campaign: { title: `零转化 ${i}` } }, numerator: 0, denominator: 20 + i * 7, value: 0 })),
  ...Array.from({ length: 3 }, (_, i) => ({ group: { campaign: { title: `很小 ${i}` } }, numerator: 1, denominator: 2 + i, value: 1 / (2 + i) })),
  { group: { campaign: { title: "没花钱" } }, numerator: 0, denominator: 0, value: null },
];

test("只比较有意义的样本：零转化的 39 个、花费不到中位数 20% 的不比；门槛按这次的分布算出来；最差的 3 个是有转化里 ROAS 最低的", () => {
  const s = meaningfulSample(rows as never, 3)!;
  assert.ok(s);
  assert.equal(s.rule.zeroNumerator, 39);
  assert.ok(s.rule.belowThreshold >= 3, JSON.stringify(s.rule));
  assert.equal(s.rule.of, 83);
  assert.equal(s.rule.kept + s.rule.zeroNumerator + s.rule.belowThreshold, s.rule.of);
  const ranked = rankRows(s.rows as never, { order: "asc", limit: 3 });
  assert.ok(ranked.rows.every((r: any) => /^有转化/.test(r.group.campaign.title)), JSON.stringify(ranked.rows.map((r: any) => r.group.campaign.title)));
  assert.equal(ranked.ties, undefined, "不再是 39 个并列的 0");
  // 没花钱的照旧不参与排名
  assert.equal(ranked.unranked, 1);
});

test("门槛数据（稳定性 Q3-rank、门槛用例）：没有零转化、花费都够量——不排除，最差 3 个照旧是秋季清仓 F、新品种草 D、相似人群 H", () => {
  const gate = GATE_META.filter((c) => c.status === "ACTIVE").map((c) => ({ group: { campaign: { title: c.name } }, numerator: c.budget * 7 * c.roas, denominator: c.budget * 7, value: c.roas }));
  assert.equal(meaningfulSample(gate as never, 3), null);
  const ranked = rankRows(gate as never, { order: "asc", limit: 3 });
  assert.deepEqual(ranked.rows.map((r: any) => r.group.campaign.title), ["秋季清仓 F", "新品种草 D", "相似人群 H"]);
});

test("剩下的不够要的个数、或只有一个分组：不排除（宁可照旧也不给出比要的少的名单）", () => {
  const few = [
    { group: { c: "a" }, numerator: 0, denominator: 100, value: 0 },
    { group: { c: "b" }, numerator: 0, denominator: 90, value: 0 },
    { group: { c: "c" }, numerator: 50, denominator: 100, value: 0.5 },
  ];
  assert.equal(meaningfulSample(few as never, 3), null);
  assert.ok(meaningfulSample(few as never, 1));
  assert.equal(meaningfulSample([few[2]] as never, 1), null);
});

test("「我替你做了这些选择」：多一条「比哪些广告活动」——只比了哪些、没比的有几个，可改成「包括没有转化价值的」；回答下面给「看 39 个没有转化价值的广告活动」", async () => {
  const sample = { threshold: 120, zeroNumerator: 39, belowThreshold: 3, kept: 41, of: 83, numerator: "转化价值", denominator: "花费", dimension: "广告活动" };
  const value = { metric: { name: "platform_roas" }, period: { from: "2026-10-05", to: "2026-10-11" }, timezone: "Asia/Shanghai", rows: [], total: { value: 2 } };
  const details = { kind: "metric_trust", v: 1, period: { arg: "last_week", applies: true, weekStart: "monday", tzSource: "metric" }, sample };
  const calls: TrustCall[] = [{ id: "c1", tool: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: "last_week", order: "asc", limit: 3 }, result: JSON.stringify(value), details, ok: true }];
  const a = assumptionsOf(calls).find((x) => x.kind === "sample") as any;
  assert.ok(a, JSON.stringify(assumptionsOf(calls)));
  assert.equal(a.zeroNumerator, 39);
  const { turnAssumptions, sampleNextSteps } = await import("../src/features/conversation/assumptionView.ts");
  const views = turnAssumptions([{ id: "c1", toolName: "compute_metric", args: calls[0].args, result: calls[0].result, details, status: "done" } as never], "zh");
  const v = views.find((x) => x.source.kind === "sample")!;
  assert.equal(v.label, "比哪些广告活动");
  assert.equal(v.value, "花费 ≥ 120 且有转化价值的 41 个");
  // 门槛写出数（乔布斯评审 P1-6：「花费不到门槛」看不出是多少）；旧记录没有币种时写数字
  assert.equal(v.why, "另外 39 个没有转化价值的、3 个花费不到 120 的单独列，不混进排名");
  assert.deepEqual(v.options.map((o) => o.label), ["只比有转化价值的", "包括没有转化价值的"]);
  assert.equal(v.options[1].message, "排名时包括没有转化价值的广告活动，按这个重算");
  assert.deepEqual(sampleNextSteps(views, "zh"), [{ label: "看 39 个没有转化价值的广告活动", prompt: "把刚才排名时没比的、没有转化价值的 39 个广告活动列出来" }]);
  const en = turnAssumptions([{ id: "c1", toolName: "compute_metric", args: calls[0].args, result: calls[0].result, details, status: "done" } as never], "en").find((x) => x.source.kind === "sample")!;
  assert.match(en.options[1].label, /Include those with no 转化价值/);
});

// 验收前真实复测 r14 P0-2：用户要求全比（sample: "all" 且原话核对得上）时，「我做的选择」照样有「比哪些广告活动」这一条——写明比的是全部、
// 含几个没有转化价值的，一键改回「只比有转化价值的」；不再给「看 N 个没有转化价值的」（已经在名单里了）
test("r14 P0-2：全比时「比哪些广告活动」照样显示——比的是全部、可一键改回只比有转化价值的", async () => {
  const sample = { threshold: 40, zeroNumerator: 44, belowThreshold: 2, kept: 52, of: 98, noDenominator: 75, numerator: "转化价值", denominator: "花费", dimension: "广告活动", currency: "USD", all: true };
  const value = { metric: { name: "platform_roas" }, period: { from: "2026-10-12", to: "2026-10-18" }, timezone: "Asia/Shanghai", rows: [], total: { value: 2.93 } };
  const details = { kind: "metric_trust", v: 1, period: { arg: "last_week", applies: true, weekStart: "monday", tzSource: "metric" }, sample };
  const args = { metric: "ROAS（平台口径）", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3, sample: "all" };
  const a = assumptionsOf([{ id: "c1", tool: "compute_metric", args, result: JSON.stringify(value), details, ok: true }]).find((x) => x.kind === "sample") as any;
  assert.ok(a);
  assert.equal(a.all, true);
  const { turnAssumptions, sampleNextSteps } = await import("../src/features/conversation/assumptionView.ts");
  const views = turnAssumptions([{ id: "c1", toolName: "compute_metric", args, result: JSON.stringify(value), details, status: "done" } as never], "zh");
  const v = views.find((x) => x.source.kind === "sample")!;
  assert.equal(v.label, "比哪些广告活动");
  assert.equal(v.value, "有花费的全部 98 个，含 44 个没有转化价值的");
  assert.deepEqual(v.options.map((o) => o.label), ["包括没有转化价值的", "只比有转化价值的"]);
  assert.equal(v.options[0].current, true);
  assert.equal(v.options[1].message, "排名时只比有转化价值的广告活动，按这个重算");
  assert.deepEqual(sampleNextSteps(views, "zh"), []);
  for (const loc of ["en", "ja"] as const) {
    const x = turnAssumptions([{ id: "c1", toolName: "compute_metric", args, result: JSON.stringify(value), details, status: "done" } as never], loc).find((y) => y.source.kind === "sample")!;
    assert.doesNotMatch(x.value + x.why + x.options.map((o) => o.label + (o.message ?? "")).join(""), /全部|只比|含 |按你/, `${loc} 都译了`);
  }
});
