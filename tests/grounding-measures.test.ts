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
