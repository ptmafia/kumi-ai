// 本体 M1 可用性收尾（计划 M1-12）：设置表单、去填写、确认卡不重复、只读口径抽屉按卡片版本
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

// ---------------------------------------------------------------- 确认卡：标题与「本体动作 · 改预算」框不重复

const ontologyPreview = {
  component: "diff" as const,
  data: {
    rows: [{ label: "预算", before: null, after: 6000 }],
    ontologyAction: { name: "set_budget", title: "改预算", op: "update", typeTitle: "营销活动", object: { _oid: "o1", title: "双 11" }, linksAdded: [], linksRemoved: [], warnings: [] },
    rowParams: { "0": "/params/amount" },
  },
  impact: [],
  editable: ["/params/amount"],
  schema: { type: "object" },
  fields: { 预算: "/params/amount" },
  warnings: [],
};

test("本体动作确认卡：动作名只在标题里出现一次，对象写在标题下面", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const approval = { actionId: "act_1", name: "本体动作 · 改预算", tool: "onto_set_budget", agentId: "a", args: { object: "o1", params: { amount: 6000 } }, preview: ontologyPreview };
  const summary = summarizeApproval(approval.tool, approval.args, [], ontologyPreview as never);
  assert.ok(summary);
  assert.equal(summary!.subject, "对象：营销活动「双 11」");
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: approval as never, source: null, label: approval.name, summary, timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  const plain = html.replace(/<[^>]+>/g, "\n");
  assert.equal(plain.split("本体动作 · 改预算").length - 1, 2, "标题一次 +「以后自动允许」一次，不再有单独一框");
  assert.match(html, /data-approval-subject[^>]*>对象：营销活动「双 11」</);
  assert.ok(html.indexOf("data-approval-subject") < html.indexOf("6,000"), "对象在前后对比之前");
});

test("确认卡：摘要标题和卡片标题不同时照常显示（系统集成动作不受影响）", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const approval = { actionId: "act_2", name: "int_x_send", tool: "int_x_send", agentId: "a", args: { a: 1 } };
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: approval as never, source: null, label: "int_x_send", summary: { title: "邮件 · 发送", facts: ["收件人：4200"], code: [] }, timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  assert.match(html, />邮件 · 发送</);
  assert.match(html, /收件人：4200/);
});

// ---------------------------------------------------------------- 卡片打开的只读口径：按卡片上的版本

const metric = (version: number, summary: string) => ({ name: "platform_roas", title: "ROAS（平台口径）", type: "ratio", perspective: "platform", numerator: "spend", denominator: "spend", dimensions: [], grains: [], timezone: "UTC", format: "ratio", version, description: summary });
const defWith = (version: number, summary: string) => ({ types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [metric(version, summary)], actions: [] });
const detailWith = (v: number, version: number) => ({ id: "ont_core", name: "公共本体", data: { layer: "core", slug: "core", v, published: defWith(version, `现在 v${version}`), draft: defWith(version, `现在 v${version}`) } });
const versions = [
  { v: 3, kind: "publish", metricVersions: { platform_roas: 2 } },
  { v: 2, kind: "publish", metricVersions: { platform_roas: 1 } },
  { v: 1, kind: "publish", metricVersions: { platform_roas: 1 } },
];

test("卡片口径：版本没变 → 用当前定义，不提示", async () => {
  const { loadCardMetric } = await import("../src/features/ontology/cardMetric.ts");
  const r = await loadCardMetric({ ontology: "core", name: "platform_roas", version: 2 }, { loadDetail: async () => detailWith(3, 2) as never, loadVersions: async () => versions as never, loadVersionDef: async () => assert.fail("不该取历史版本") });
  assert.equal(r.mode, "current");
  assert.equal((r.def.metrics[0] as { description?: string }).description, "现在 v2");
});

test("卡片口径：当前已是 v2，卡片是 v1 → 按卡片的本体版本取当时的定义（卡片带 ontologyV 时直接用）", async () => {
  const { loadCardMetric } = await import("../src/features/ontology/cardMetric.ts");
  const asked: number[] = [];
  const deps = { loadDetail: async () => detailWith(3, 2) as never, loadVersions: async () => versions as never, loadVersionDef: async (v: number) => (asked.push(v), defWith(1, `当时 v1（本体 v${v}）`)) as never };
  const r = await loadCardMetric({ ontology: "core", name: "platform_roas", version: 1, ontologyV: 1 }, deps);
  assert.equal(r.mode, "card");
  assert.equal(r.cardVersion, 1);
  assert.equal(r.currentVersion, 2);
  assert.equal((r.def.metrics[0] as { description?: string }).description, "当时 v1（本体 v1）");
  assert.deepEqual(asked, [1]);
  // 旧卡片没有 ontologyV：取指标还是 v1 的最近一次发布（本体 v2）
  const old = await loadCardMetric({ ontology: "core", name: "platform_roas", version: 1 }, deps);
  assert.equal(old.mode, "card");
  assert.deepEqual(asked, [1, 2]);
});

test("卡片口径：取不到历史版本 → 退回当前版本并注明", async () => {
  const { loadCardMetric } = await import("../src/features/ontology/cardMetric.ts");
  const r = await loadCardMetric({ ontology: "core", name: "platform_roas", version: 1 }, { loadDetail: async () => detailWith(3, 2) as never, loadVersions: async () => versions as never, loadVersionDef: async () => { throw new Error("404"); } });
  assert.equal(r.mode, "fallback");
  assert.equal((r.def.metrics[0] as { description?: string }).description, "现在 v2");
  const none = await loadCardMetric({ ontology: "core", name: "platform_roas", version: 9 }, { loadDetail: async () => detailWith(3, 2) as never, loadVersions: async () => versions as never, loadVersionDef: async () => assert.fail("没有对应版本，不该去取") });
  assert.equal(none.mode, "fallback");
});

test("卡片口径的提示文字：当前已是 vN、取不到时注明", async () => {
  const { cardMetricNote } = await import("../src/features/ontology/cardMetric.ts");
  assert.equal(cardMetricNote({ mode: "card", cardVersion: 1, currentVersion: 2 }), "这是卡片计算时的口径 v1。当前已是 v2。");
  assert.equal(cardMetricNote({ mode: "fallback", cardVersion: 1, currentVersion: 2 }), "取不到卡片计算时的口径 v1，下面是当前的 v2。");
  assert.equal(cardMetricNote({ mode: "current", cardVersion: 2, currentVersion: 2 }), null);
});

// ---------------------------------------------------------------- 本体设置：按定义里引用的设置项生成表单

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8"));

test("设置项从定义里读：来源绑定引用的 {{setting.x}} → 字段名、用在哪个集成的哪个参数、哪些类型、必填", async () => {
  const { settingFields } = await import("../src/features/ontology/settingsModel.ts");
  const f = settingFields([dtc, null], { google_customer_id: "123", old_key: "x" });
  assert.deepEqual(f.map((x) => x.key), ["meta_account_id", "google_customer_id", "ga4_property_id", "old_key"]);
  const meta = f[0];
  assert.equal(meta.required, true);
  assert.equal(meta.missing, true);
  assert.deepEqual(meta.uses.map((u) => u.integration), ["meta-ads"]);
  assert.deepEqual(meta.uses[0].params, ["ad_account_id"]);
  assert.ok(meta.uses[0].types.length >= 2, "广告活动、每日花费都用它");
  assert.equal(f[1].missing, false);
  assert.equal(f[3].required, false, "定义里没有来源用它的旧值：可选，可以清掉");
  // 要定位的设置项不在定义里（例如场景的来源用到）：也加进来
  const extra = settingFields([dtc], {}, "scene_only");
  assert.equal(extra.at(-1)?.key, "scene_only");
  assert.equal(extra.at(-1)?.required, true);
});

test("设置项的说明：调用哪个集成时填进哪个参数、用于哪些类型", async () => {
  const { settingFields, settingHelp, settingTypes } = await import("../src/features/ontology/settingsModel.ts");
  const [meta] = settingFields([dtc], {});
  assert.equal(settingHelp(meta), "调用 meta-ads 时填进参数 ad_account_id");
  assert.ok(settingTypes(meta).includes("广告活动"), "用于哪些类型（类型标题是用户内容，界面单独标出）");
  const [, , , old] = settingFields([dtc], { old_key: "x" });
  assert.equal(settingHelp(old), "定义里已经没有来源用它，可以清空。");
});

test("会话步骤里的「去填写」：读工具结果里结构化的 next.kind（失败结果末尾的 [next] 行、成功结果 JSON 里的 next），不匹配句子", async () => {
  const { nextsInResult, nextTrailer } = await import("../shared/ontology/step-next.ts");
  const { nextText } = await import("../server/ontology/tools.ts");
  const settings = { kind: "settings", setting: "meta_account_id" } as const;
  // 失败：文字 + 末尾一行
  const failed = "实时查询失败：Meta：来源「meta_insights」要用设置「meta_account_id」（" + nextText(settings) + "）" + nextTrailer([settings, settings, { kind: "nope" }]);
  assert.deepEqual(nextsInResult(failed), [settings]);
  // 句子换了说法也不受影响；没有结构化字段就没有按钮
  assert.deepEqual(nextsInResult("本体设置里填上「meta_account_id」"), []);
  // 成功：JSON（带步骤标记）里的 next 与 sourceErrors[].next
  const ok = "[step:c1] " + JSON.stringify({ rows: [], next: [{ kind: "settings", setting: "ga4_property_id" }], sourceErrors: [{ source: "Meta", next: { kind: "connect", integrationId: "i1", connectUrl: "#/connections/integrations?id=i1" } }] });
  assert.deepEqual(nextsInResult(ok), [
    { kind: "settings", setting: "ga4_property_id" },
    { kind: "connect", integrationId: "i1", connectUrl: "#/connections/integrations?id=i1" },
  ]);
  assert.deepEqual(nextsInResult("没有问题"), []);
  assert.equal(nextTrailer([]), "");
});

test("「去填写」按钮：下一步是缺设置时打开公共本体的本体设置并定位到缺的那一项", async () => {
  const { nextLabel } = await import("../src/features/ontology/metricsModel.ts");
  assert.equal(nextLabel({ kind: "settings", setting: "meta_account_id" }), "去填写");
  const { settingsRoute } = await import("../src/features/ontology/settingsModel.ts");
  assert.deepEqual(settingsRoute("meta_account_id", { name: "ontologyCore", tab: "objects", type: "ad_spend_daily" }), { name: "ontologyCore", tab: "objects", type: "ad_spend_daily", settings: "meta_account_id" });
  assert.deepEqual(settingsRoute("meta_account_id", { name: "ontologyScene", id: "s1" }), { name: "ontologyCore", settings: "meta_account_id" });
  assert.deepEqual(settingsRoute("x", { name: "conversation", sessionId: "c1" } as never), { name: "ontologyCore", settings: "x" });
});

test("本体设置表单：字段来自定义，缺的那一项标出来；保存后立即生效、不用重新发布写在说明里；成员只读", async () => {
  const { SettingsForm } = await import("../src/features/ontology/OntologySettingsDrawer.tsx");
  const fields = (await import("../src/features/ontology/settingsModel.ts")).settingFields([dtc], {});
  const props = { fields, values: {}, timezone: "UTC", currency: "USD", focus: "meta_account_id", canEdit: true, onValue: () => {}, onTimezone: () => {}, onCurrency: () => {} };
  const html = renderToStaticMarkup(h(SettingsForm, props));
  assert.match(html, /data-ontology-setting="meta_account_id"/);
  assert.match(html, /data-ontology-setting="ga4_property_id"/);
  assert.match(html, /调用 meta-ads 时填进参数 ad_account_id/);
  assert.equal(html.split('aria-invalid="true"').length - 1, 1, "只有要定位的那一项标红");
  assert.match(html, /还没填：用到它的实时查询现在会失败/);
  assert.equal(html.split(">还没填<").length - 1, 2, "其余缺项标「还没填」");
  assert.match(html, /时区/);
  assert.match(html, /币种/);
  const ro = renderToStaticMarkup(h(SettingsForm, { ...props, canEdit: false }));
  assert.match(ro, /disabled=""/);
});
