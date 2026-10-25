/**
 * 数据状态（计划 §F.1 关系图的节点状态）：缺集成 / 集成是草稿 / 缺动作 / 未连接 / 缺设置 / 已接通；团队维护的有数据 / 空；
 * 指标取用到的类型里最差的，暂不可算优先；还判断不了时返回 null。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { MetricDef, OntologyDef } from "../shared/ontology/types.ts";
import { metricDataStatus, typeDataStatus, type IntegrationLite, type StatusEnv } from "../src/features/ontology/dataStatus.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;
const type = (n: string) => dtc.types.find((x) => x.name === n)!;
const metric = (n: string) => dtc.metrics.find((m) => (m as MetricDef).name === n) as MetricDef;
const ALL: IntegrationLite[] = [
  { id: "i-meta", slug: "meta-ads", ready: true, actions: ["list_ad_accounts", "list_campaigns", "get_insights"] },
  { id: "i-g", slug: "google-ads", ready: true, actions: ["search"] },
  { id: "i-shop", slug: "shopify", ready: true, actions: ["list_orders", "list_customers", "get_shop"] },
  { id: "i-ga4", slug: "ga4", ready: true, actions: ["run_report"] },
];
const SETTINGS = { meta_account_id: "act_1", google_customer_id: "1", ga4_property_id: "2" };
const env = (o: Partial<StatusEnv> = {}): StatusEnv => ({ integrations: ALL, connections: {}, settings: SETTINGS, hasData: () => true, ...o });

test("来源类型：全部就绪 = 已接通，写明来自哪些平台", () => {
  const s = typeDataStatus(type("ad_spend_daily"), env())!;
  assert.equal(s.key, "live");
  assert.equal(s.label, "已接通");
  assert.equal(s.detail, "实时 · 来自 Meta、Google Ads");
});

test("缺集成 → 用集成构建助手接入；集成是草稿 → 去检查集成；少动作 → 让集成构建助手补上", () => {
  const missing = typeDataStatus(type("ad_spend_daily"), env({ integrations: ALL.filter((x) => x.slug !== "google-ads") }))!;
  assert.equal(missing.key, "missing_integration");
  assert.equal(missing.label, "缺集成");
  assert.equal(missing.detail, "还没有接入 Google Ads");
  assert.deepEqual(missing.next, { kind: "build_integration", integration: "google-ads", platform: "google_ads" });
  const draft = typeDataStatus(type("order"), env({ integrations: ALL.map((x) => (x.slug === "shopify" ? { ...x, ready: false } : x)) }))!;
  assert.equal(draft.key, "missing_integration");
  assert.equal(draft.next?.kind, "fix_integration");
  const noAction = typeDataStatus(type("order"), env({ integrations: ALL.map((x) => (x.slug === "shopify" ? { ...x, actions: [] } : x)) }))!;
  assert.match(noAction.detail, /还没有这份数据要用的动作/);
  // 集成已有、只少动作：让集成构建助手给这个集成补上（不另建）
  assert.deepEqual(noAction.next, { kind: "add_actions", integrationId: ALL.find((x) => x.slug === "shopify")!.id, integration: "shopify", platform: "shopify", actions: ["list_orders"] });
});

test("未连接 → 去连接；缺设置 → 去填写（定位到第一项）；多个问题取最差的", () => {
  const nc = typeDataStatus(type("campaign"), env({ connections: { "i-meta": { connected: false } } }))!;
  assert.equal(nc.key, "not_connected");
  assert.deepEqual(nc.next, { kind: "connect", integrationId: "i-meta", connectUrl: "#/connections/integrations?id=i-meta" });
  const ns = typeDataStatus(type("campaign"), env({ settings: {} }))!;
  assert.equal(ns.key, "missing_settings");
  assert.equal(ns.label, "缺设置");
  assert.deepEqual(ns.next, { kind: "settings", setting: "meta_account_id" });
  const both = typeDataStatus(type("campaign"), env({ settings: {}, integrations: ALL.filter((x) => x.slug !== "google-ads") }))!;
  assert.equal(both.key, "missing_integration", "缺集成比缺设置更要紧");
});

test("团队维护的类型：有数据 / 空；还没查到时不下结论", () => {
  assert.equal(typeDataStatus(type("marketing_initiative"), env())!.key, "has_data");
  const empty = typeDataStatus(type("marketing_initiative"), env({ hasData: () => false }))!;
  assert.equal(empty.key, "empty");
  assert.equal(empty.label, "空");
  assert.equal(typeDataStatus(type("marketing_initiative"), env({ hasData: () => undefined })), null);
  assert.equal(typeDataStatus(type("order"), env({ integrations: null })), null, "集成列表还没取到");
});

test("指标：暂不可算优先；否则取用到的类型里最差的；都好时写「可以计算」", () => {
  assert.equal(metricDataStatus(metric("roas"), dtc, null, env(), { live: false, reason: "要先把数据同步到 Kumi 才能算" })!.key, "unavailable");
  // 要先同步的指标：用到的来源类型都已同步到 Kumi 时可以算（S 按需同步）；只同步了一部分仍是暂不可算
  const synced = metricDataStatus(metric("roas"), dtc, null, env({ synced: ["order", "ad_spend_daily"] }), { live: false, reason: "要先把数据同步到 Kumi 才能算" })!;
  assert.deepEqual([synced.key, synced.detail], ["live", "读同步到 Kumi 的数据"]);
  assert.equal(metricDataStatus(metric("roas"), dtc, null, env({ synced: ["order"] }), { live: false, reason: "要先把数据同步到 Kumi 才能算" })!.key, "unavailable");
  const ok = metricDataStatus(metric("platform_roas"), dtc, null, env(), { live: true })!;
  assert.equal(ok.key, "live");
  assert.equal(ok.detail, "可以计算");
  const bad = metricDataStatus(metric("orders"), dtc, null, env({ integrations: ALL.filter((x) => x.slug !== "shopify") }))!;
  assert.equal(bad.key, "missing_integration");
  assert.equal(bad.detail, "还没有接入 Shopify");
});

test("能读，不能改（P1 N3）：类型上有集成动作、集成里没有对应写动作 → 让集成构建助手补写动作；建了但授权不够 → 去连接；指标照常可算", () => {
  const actions = [
    { name: "pause_campaign", title: "暂停广告活动", on: "campaign", kind: "integration", op: "update", parameters: { type: "object", properties: {} }, integration: [{ when: "platform == 'meta'", standard: "meta.update_campaign_status", input: {} }] },
  ] as OntologyDef["actions"];
  const withWrites = (writes: string[], actionsOf: string[] = []) => ALL.map((x) => (x.slug === "meta-ads" ? { ...x, actions: [...x.actions, ...actionsOf], writes } : { ...x, writes: [] }));
  // 没有集成动作：不判断写
  assert.equal(typeDataStatus(type("campaign"), env({ integrations: withWrites([]) }))!.key, "live");
  // 有集成动作、但没人用（没有 Agent 选中、没有未过期的自动规则用到）：不提（和概览「数据接入」同一条判断）
  assert.equal(typeDataStatus(type("campaign"), env({ integrations: withWrites([]), actions }))!.key, "live");
  assert.equal(typeDataStatus(type("campaign"), env({ integrations: withWrites([]), actions, inUse: ["resume_campaign"] }))!.key, "live");
  const ro = typeDataStatus(type("campaign"), env({ integrations: withWrites([]), actions, inUse: ["pause_campaign"] }))!;
  assert.equal(ro.key, "read_only");
  assert.equal(ro.label, "能读，不能改");
  assert.match(ro.detail, /Meta 能读，不能改：集成里还没有写动作/);
  assert.deepEqual(ro.next, { kind: "add_actions", integrationId: "i-meta", integration: "meta-ads", platform: "meta", actions: ["update_campaign_status"], write: true });
  const scope = typeDataStatus(type("campaign"), env({ integrations: withWrites([], ["update_campaign_status"]), actions, inUse: ["pause_campaign"] }))!;
  assert.equal(scope.key, "read_only");
  assert.equal(scope.next?.kind, "connect");
  assert.equal(typeDataStatus(type("campaign"), env({ integrations: withWrites(["meta.update_campaign_status"], ["update_campaign_status"]), actions, inUse: ["pause_campaign"] }))!.key, "live");
  // 更差的状态（缺设置）优先
  assert.equal(typeDataStatus(type("campaign"), env({ integrations: withWrites([]), actions, inUse: ["pause_campaign"], settings: { ...SETTINGS, meta_account_id: "" } }))!.key, "missing_settings");
});
