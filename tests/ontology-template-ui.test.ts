// 模板对话框与数据接入清单的界面模型（计划 M2-8）：平台一行的状态与下一步、能不能起步、能点选的设置与服务端一致、清单标题。
import test from "node:test";
import assert from "node:assert/strict";
import { PICKABLE_SETTINGS, accessHeadline, canStart, guessCurrency, platformRow, type SourceView } from "../src/features/ontology/templateModel.ts";
import { pickableSettings } from "../server/ontology/templates/apply.ts";

const src = (o: Partial<SourceView>): SourceView => ({ platform: "meta", label: "Meta", settings: [], integration: null, problems: [], ready: true, usable: true, ...o });

test("平台一行：没有集成 → 用集成构建助手接入；缺动作 → 补上；未连接 → 去连接；缺设置但对话框里填了 → 已接通", () => {
  const build = { kind: "build_integration" as const, integration: "meta-ads", actions: ["get_insights"] };
  let r = platformRow(src({ usable: false, problems: [{ code: "integration_missing", message: "", next: build }] }), {});
  assert.equal(r.status, "missing_integration");
  assert.deepEqual(r.next, build);
  r = platformRow(src({ usable: false, problems: [{ code: "actions_missing", message: "", next: { kind: "add_actions", integrationId: "i", integration: "meta-ads", actions: ["x"] } }] }), {});
  assert.equal(r.status, "missing_actions");
  assert.equal(r.next?.kind, "add_actions");
  r = platformRow(src({ problems: [{ code: "not_connected", message: "", next: { kind: "connect", integrationId: "i", connectUrl: "#/x" } }] }), {});
  assert.equal(r.status, "not_connected");
  const setting = { key: "meta_account_id", title: "Meta 广告账户", help: "", required: true, from: { action: "list_ad_accounts" } };
  const missing = src({ settings: [setting], problems: [{ code: "setting_missing", message: "", next: { kind: "settings", setting: "meta_account_id" } }] });
  assert.equal(platformRow(missing, {}).status, "missing_settings");
  assert.equal(platformRow(missing, {}).next, null, "缺设置就地填，不给「去填写」");
  assert.equal(platformRow(missing, { meta_account_id: "act_1" }).status, "ready");
});

test("能不能起步：模板要的平台里至少一个能放进本体", () => {
  assert.equal(canStart([src({ usable: false })], ["meta"]), false);
  assert.equal(canStart([src({ usable: true, platform: "ga4" })], ["meta"]), false);
  assert.equal(canStart([src({ usable: false }), src({ platform: "shopify", usable: true })], ["meta", "shopify"]), true);
});

test("能点选的设置和服务端数据包一致", () => {
  assert.deepEqual([...PICKABLE_SETTINGS].sort(), pickableSettings().map((x) => x.key).sort());
});

test("清单标题按缺什么写；币种按界面语言猜", () => {
  assert.equal(accessHeadline({ key: "k", kind: "platform", label: "GA4", status: "missing_integration", next: null, questions: ["q"], later: [] }), "接入 GA4 后可以回答");
  assert.equal(accessHeadline({ key: "k", kind: "upload", label: "营销活动", status: "empty", next: null, questions: ["q"], later: [] }), "上传「营销活动」后可以回答");
  assert.equal(accessHeadline({ key: "k", kind: "platform", label: "Shopify", status: "not_connected", next: null, questions: ["q"], later: [] }), "连接 Shopify 后可以回答");
  assert.equal(guessCurrency("ja"), "JPY");
  assert.equal(guessCurrency("zh"), "CNY");
  assert.equal(guessCurrency("en"), "USD");
});
