// 回答里跟在度量名后面的数（门槛 H01-2：deepseek 写「转化价值 66.05 万元」，这次 compute_metric 算出的转化价值是 53.05 万）：
// 这次运行算过某个度量（比率指标结果的分子 / 分母、简单指标的值），回答里紧跟它的名字（「转化价值（平台口径）」也认去掉括注的「转化价值」）的数
// 必须是算出来的某个数（万、亿按显示精度换算）；对不上时运行保护补一轮重写（grounding）。百分比（占比）不核对；指标名后面的数不归这里管。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("grounding-measures");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
after(teardownTestDb);
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { translate } = await import("../shared/i18n/index.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_grounding_measures", userId: "u_grounding_measures", name: "GroundingMeasures" });
const platform = { name: "platform", title: "平台", type: "single_select", required: true, description: "投在哪个平台", options: [{ value: "meta", label: "Meta" }, { value: "google_ads", label: "Google Ads" }] };
const def = {
  types: [
    {
      name: "campaign", title: "广告活动", description: "广告活动", kind: "entity", origin: "native", storage: "stored", primaryKey: ["platform", "external_id"], titleProperty: "name",
      properties: [platform, { name: "external_id", title: "活动编号", type: "identifier", required: true, description: "编号" }, { name: "name", title: "活动名称", type: "text", required: true, description: "名称" }],
    },
    {
      name: "daily", title: "每日投放", description: "每天的花费", kind: "event", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "campaign_id", timeProperty: "spend_date",
      properties: [
        platform,
        { name: "campaign_id", title: "活动编号", type: "identifier", required: true, description: "活动编号" },
        { name: "spend_date", title: "投放日期", type: "date", required: true, description: "日期" },
        { name: "spend", title: "花费", type: "currency", currency: "CNY", description: "花费" },
        { name: "value", title: "转化价值", type: "currency", currency: "CNY", description: "转化价值" },
      ],
    },
  ],
  links: [{ name: "daily_campaign", from: "daily", to: "campaign", title: "属于", inverseTitle: "有", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] }, description: "按平台和编号对应" }],
  constraints: [],
  guidance: [],
  measures: [
    { name: "spend", on: "daily", agg: "sum", property: "spend", title: "花费" },
    { name: "value", on: "daily", agg: "sum", property: "value", title: "转化价值（平台口径）" },
  ],
  metrics: [{ name: "roas", title: "ROAS", description: "转化价值 ÷ 花费", type: "ratio", numerator: "value", denominator: "spend", dimensions: ["campaign", "campaign.platform", "date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "platform", format: "ratio" }],
  actions: [],
};
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core", { kind: "auto_apply" } as never);
const irt = await loadInstanceRuntime(ctx.workspaceId);
await insertObject(ctx, irt, "campaign", { platform: "meta", external_id: "m1", name: "Meta 1" });
await insertObject(ctx, irt, "campaign", { platform: "google_ads", external_id: "g1", name: "Google 1" });
await insertObject(ctx, irt, "daily", { platform: "meta", campaign_id: "m1", spend_date: "2025-11-01", spend: 100, value: 300 });
await insertObject(ctx, irt, "daily", { platform: "google_ads", campaign_id: "g1", spend_date: "2025-11-01", spend: 100, value: 200 });
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
const g = await import("../server/ontology/grounding.ts");
const lg = await import("../server/engine/loop-guard.ts");
const period = { from: "2025-11-01", to: "2025-11-11" };
g.noteComputed("run-measures", await computeMetric(ctx, rt, { metric: "roas", groupBy: ["campaign.platform"], period }));

test("度量名后面的数对不上这次算出的分子 / 分母：算不一致（万按显示精度换算；去掉括注的叫法也认）", () => {
  assert.equal(g.measureMismatch(rt, "整体是赚的：花费 200 元、转化价值 500 元，ROAS 2.5。", "run-measures"), null);
  assert.equal(g.measureMismatch(rt, "整体是赚的：花费 0.02 万元、转化价值 0.05 万元，ROAS 2.5。", "run-measures"), null);
  assert.equal(g.measureMismatch(rt, "Meta 花费 100 元，转化价值 300 元。", "run-measures"), null, "按分组的分子分母也算");
  assert.ok(g.measureMismatch(rt, "整体是赚的：花费 200 元、转化价值 660 元，ROAS 2.5。", "run-measures"));
  assert.ok(g.measureMismatch(rt, "整体是赚的：花费 200 元、转化价值 0.07 万元，ROAS 2.5。", "run-measures"));
});

test("不核对的：百分比（占比）、指标名后面的数、这次没算过的运行", () => {
  assert.equal(g.measureMismatch(rt, "Meta 花费占 50%，ROAS 3。", "run-measures"), null);
  assert.equal(g.measureMismatch(rt, "花费 200 元，ROAS 9.9（自己估的）。", "run-measures"), null, "指标名后面的数不归度量核对");
  assert.equal(g.measureMismatch(rt, "花费 999 元。", "run-nothing"), null);
});

test("运行保护：度量数对不上时补一轮重写（grounding），对得上不补", () => {
  const rec = (runId: string) => ({ runId, tc: { labels: new Map([["compute_metric", "x"]]), approvalPolicy: new Map(), ontology: rt, showCard: true, askUser: "on" }, locale: "zh" }) as never;
  g.noteComputed("run-m2", { metric: { name: "roas" }, total: { value: 2.5, numerator: 500, denominator: 200 } });
  g.noteComputed("run-m3", { metric: { name: "roas" }, total: { value: 2.5, numerator: 500, denominator: 200 } });
  const n = lg.askNudgeFor(rec("run-m2"), [{ role: "user", content: "整体怎么样" }, { role: "assistant", content: [{ type: "text", text: "整体是赚的：花费 200 元、转化价值 660 元，ROAS 2.5。" }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "grounding");
  const ok = lg.askNudgeFor(rec("run-m3"), [{ role: "user", content: "整体怎么样" }, { role: "assistant", content: [{ type: "text", text: "整体是赚的：花费 200 元、转化价值 500 元，ROAS 2.5。" }], stopReason: "stop" }] as never);
  assert.equal(ok, null);
});

test("只核对紧跟在度量名后面的那一个数：括号里的花费后面接着写别的活动、别的数不算（门槛复跑 ds H01-2 的误报）", () => {
  assert.equal(g.measureMismatch(rt, "Meta 1 最好（ROAS 3，花费 ¥100），Google 1 次之（2.00）；拖后腿的有 618 Meta 06（0.90）。", "run-measures"), null);
  assert.equal(g.measureMismatch(rt, "花费的情况：这次一共 999 元。", "run-measures"), null, "离名字太远的数不当成它的值");
  assert.ok(g.measureMismatch(rt, "Meta 1 最好（ROAS 3，花费 ¥150），Google 1 次之。", "run-measures"));
});

test("度量名和数之间隔着别的话就不当成它的值；「花费为 / 花费合计 / 花费：」照样核对", () => {
  assert.equal(g.measureMismatch(rt, "它们各自的花费在本体里是 618 活动里较小的几笔。", "run-measures"), null);
  assert.ok(g.measureMismatch(rt, "花费为 ¥150。", "run-measures"));
  assert.ok(g.measureMismatch(rt, "花费合计 ¥150。", "run-measures"));
  assert.ok(g.measureMismatch(rt, "转化价值：0.07 万。", "run-measures"));
});

test("带千分位的数后面跟计数单位（「5,400 分」）整个不算，不退回去只认开头的「5」", async () => {
  const { textMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const vocab = [{ name: "pts", title: "兑换积分", perspective: "ours" as const }];
  assert.deepEqual(textMetricConsistency("兑换积分 5,400 分。", vocab, [{ name: "pts", numbers: [5400] }]), { labeled: 0, consistent: 0 });
  assert.deepEqual(textMetricConsistency("兑换积分 5,400。", vocab, [{ name: "pts", numbers: [5400] }]), { labeled: 1, consistent: 1 });
});

test("卡片：标签写的是比率分子 / 分母那个度量的名字（「转化价值（平台口径）」引用 ROAS 结果的 numerator）算一致，即使公共本体另有同名指标（门槛复跑 H01：卡片被判口径不对、模型重发卡片）", async () => {
  const { cardMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const { parseCardSpec } = await import("../shared/cards/schema.ts");
  const vocab = [
    { name: "platform_value", title: "转化价值（平台口径）", perspective: "platform" as const, measure: "platform_value" },
    { name: "p618.roas", title: "ROAS（平台口径）", perspective: "platform" as const, numerator: "p618.value", denominator: "p618.spend", numeratorTitle: "转化价值（平台口径）", denominatorTitle: "花费" },
  ];
  const step = { stepId: "call_r", label: "x", ok: true, text: "", value: { total: { value: 2.5, numerator: 500, denominator: 200 } }, metric: { name: "p618.roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "p618", mode: "stored", platforms: [] } };
  const p = parseCardSpec({ type: "kpi", title: "618", data: { items: [{ label: "转化价值（平台口径）", value: { $ref: "call_r#/total/numerator" } }, { label: "转化价值", value: { $ref: "call_r#/total/numerator" } }, { label: "转化价值（平台口径）", value: { $ref: "call_r#/total/denominator" } }] } });
  assert.ok(p.ok);
  assert.deepEqual(cardMetricConsistency((p as any).spec, (id: string) => (id === "call_r" ? (step as never) : undefined), vocab as never), { labeled: 2, consistent: 1 }, "分子对上标签算一致；分母（花费）标成转化价值不算；「转化价值」没对上任何指标不计");
});

test("比较里的阈值不是指标值（「ROAS（平台口径）连续低于 1.5 就提醒」「花费超过 150 的活动」）：核对前抹掉（门槛复跑 ds H01-3：规则建议里的 1.5 触发了重写）", () => {
  assert.equal(g.maskThresholds("ROAS（平台口径）连续低于 1.5 就提醒；花费超过 ¥150 的活动；ROAS ≥ 2"), "ROAS（平台口径）连续低于     就提醒；花费超过      的活动；ROAS ≥  ");
  assert.equal(g.measureMismatch(rt, "建议：花费超过 150 的活动先看一眼。", "run-measures"), null);
  assert.equal(g.maskThresholds("ROAS（平台口径）2.45，花费 194,400"), "ROAS（平台口径）2.45，花费 194,400", "不是比较的数照旧");
});

test("compute_metric 的分组结果附按值从高到低的名单（byValue），声明了阈值（threshold）时附满足的个数与阈值上下各几个（门槛 H01-2；审计 #128 不再从问题文字里抽）；按时间拆的不排", async () => {
  const { metricResult } = await import("../server/ontology/tools.ts");
  const r = (await metricResult(ctx, rt, { metric: "roas", groupBy: ["campaign"], period, threshold: { cmp: "gte", value: 2.5 } }, { userText: "ROAS 2.5 이상인 캠페인은 몇 개?" })) as any;
  assert.deepEqual(r.byValue, [{ group: "Meta 1", value: 3 }, { group: "Google 1", value: 2 }]);
  assert.deepEqual(r.thresholdCounts, [{ threshold: 2.5, cmp: "gte", matching: 1, atOrAbove: 1, below: 1 }]);
  assert.ok(r.answerNotes.some((n: string) => n.includes("thresholdCounts")));
  const plain = (await metricResult(ctx, rt, { metric: "roas", groupBy: ["campaign"], period }, { userText: "ROAS 2.5 以上的活动有几个" })) as any;
  assert.equal(plain.thresholdCounts, undefined, "没声明阈值：不从问题文字里抽");
  assert.ok(plain.answerNotes.some((n: string) => n.includes("byValue")));
  assert.equal(plain.byValue.length, 2);
  const daily = (await metricResult(ctx, rt, { metric: "roas", groupBy: ["campaign"], grain: "day", period }, {})) as any;
  assert.equal(daily.byValue, undefined);
  const total = (await metricResult(ctx, rt, { metric: "roas", period }, {})) as any;
  assert.equal(total.byValue, undefined);
});

test("问的是某个平台（维度的选项，如「Meta」），这次没按它筛也没按它分组：answerNotes 写明数字是全部的合计、要按它重算（门槛重跑 ds H01-3：把全部 20 个活动的合计当成了 Meta 的）", async () => {
  const { metricResult } = await import("../server/ontology/tools.ts");
  const warned = (r: any) => r.answerNotes.some((n: string) => /「Meta」/.test(n) && /合计/.test(n));
  assert.ok(warned(await metricResult(ctx, rt, { metric: "roas", period }, { userText: "双 11 Meta 表现如何" })), "没筛没分组：提醒");
  assert.equal(warned(await metricResult(ctx, rt, { metric: "roas", period, filters: { "campaign.platform": "meta" } }, { userText: "双 11 Meta 表现如何" })), false, "按它筛了");
  assert.equal(warned(await metricResult(ctx, rt, { metric: "roas", period, groupBy: ["campaign.platform"] }, { userText: "双 11 Meta 表现如何" })), false, "按它分组了");
  assert.equal(warned(await metricResult(ctx, rt, { metric: "roas", period }, { userText: "双 11 整体怎么样" })), false, "没提到某个选项");
});

test("问的是比率指标的分子 / 分母（「转化价值」不是单独的指标，是 ROAS 的分子）：点明用 compute_metric 算 ROAS、取结果里的 numerator / denominator（门槛重跑 ds H03-2：找不到转化价值指标，绕去查明细、开沙箱求和）", async () => {
  const basis = await import("../server/ontology/basis.ts");
  const parts = basis.measuresAsMetricParts(rt, "双 11 的转化价值是多少");
  assert.deepEqual(parts.map((p) => [p.measure, p.metric, p.part]), [["转化价值（平台口径）", "ROAS", "numerator"], ]);
  assert.deepEqual(basis.measuresAsMetricParts(rt, "双 11 一共花费多少").map((p) => [p.measure, p.part]), [["花费", "denominator"]]);
  assert.deepEqual(basis.measuresAsMetricParts(rt, "双 11 的 ROAS 是多少"), [], "问的就是指标");
  const hint = basis.metricPartsHint(parts);
  assert.match(hint, /「转化价值（平台口径）」[\s\S]*「ROAS」[\s\S]*part: "numerator"[\s\S]*#\/part\/value/);
  // 审计 #81：度量叫法的词典译名也认（快路）；别的语言认不出时模型照样声明 part
  assert.deepEqual(basis.measuresAsMetricParts(rt, "conversion value for Double 11?").map((p) => [p.measure, p.part]), [["转化价值（平台口径）", "numerator"]]);
  assert.deepEqual(basis.measuresAsMetricParts(rt, "더블 11 전환 가치는 얼마?"), []);
});

test("审计 #81：compute_metric 声明 part 取比率的分子 / 分母本身（「전환 가치는 얼마?」）：结果的 part.value 就是那一项", async () => {
  const { metricResult } = await import("../server/ontology/tools.ts");
  const r = (await metricResult(ctx, rt, { metric: "roas", period, part: "numerator" }, { userText: "전환 가치는 얼마?" })) as any;
  assert.equal(r.part.name, "numerator");
  assert.equal(r.part.value, r.total.numerator);
  assert.match(r.part.title, /转化价值/);
  assert.ok(r.answerNotes.some((n: string) => n.includes("#/part/value")));
  const den = (await metricResult(ctx, rt, { metric: "roas", period, part: "denominator" }, {})) as any;
  assert.equal(den.part.value, den.total.denominator);
});
