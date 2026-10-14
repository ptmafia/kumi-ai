// 指标筛选的取值（门槛 A03：deepseek 按平台筛「google」，实际取值是 google_ads，分子分母都是 0、回答 ROAS 0）：
// - 单选属性的筛选值按选项认：大小写、空格、标点不同，或写的是选项的显示名（「Google Ads」→ google_ads）都算对上；
// - 筛选一条记录都没对上时，结果的 warnings 里写明「没对上，不是数据为 0」，并列出这一维实际的取值（带显示名），让模型换值重算。
// 维度筛选（campaign.platform，沿关系）与度量类型自己的属性（platform，下推成 where）两种写法都管。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("ontology-metric-filter-values");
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

const { ctx } = await seedWorkspace({ workspaceId: "ws_filter_values", userId: "u_filter_values", name: "FilterValues" });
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
    { name: "value", on: "daily", agg: "sum", property: "value", title: "转化价值" },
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
const period = { from: "2025-11-01", to: "2025-11-11" };
const warningText = (r: { warnings: { message: string; params?: Record<string, unknown> }[] }) => r.warnings.map((w) => translate("zh", w.message, w.params as never)).join("\n");

test("单选属性的筛选值按选项认：显示名、大小写不同都算对上（维度筛选与度量类型自己的属性）", async () => {
  for (const filters of [{ "campaign.platform": "Google Ads" }, { "campaign.platform": "GOOGLE_ADS" }, { platform: "Google Ads" }, { platform: "google ads" }, { platform: { in: ["Google Ads"] } }]) {
    const r = await computeMetric(ctx, rt, { metric: "roas", filters, period });
    assert.equal(r.total.numerator, 200, JSON.stringify(filters));
    assert.equal(r.total.denominator, 100, JSON.stringify(filters));
  }
});

test("筛选一条都没对上：warnings 写明不是数据为 0，并列出这一维实际的取值", async () => {
  for (const filters of [{ "campaign.platform": "google" }, { platform: "google" }]) {
    const r = await computeMetric(ctx, rt, { metric: "roas", filters, period });
    assert.equal(r.total.denominator, 0, JSON.stringify(filters));
    const w = warningText(r);
    assert.match(w, /google/, w);
    assert.match(w, /没对上/, w);
    assert.match(w, /google_ads（Google Ads）/, w);
    assert.match(w, /meta（Meta）/, w);
  }
});

test("筛选对上了、只是这段时间没有数据：不提示取值", async () => {
  const r = await computeMetric(ctx, rt, { metric: "roas", filters: { platform: "meta" }, period: { from: "2025-12-01", to: "2025-12-02" } });
  assert.doesNotMatch(warningText(r), /没对上/);
});
