/**
 * 计费 B0 的共享契约（计划 docs/superpowers/plans/2026-10-11-billing.md §A.5–A.10）：审计键、通知种类、收尾原因、设置分区、
 * 金额与积分显示、区域与默认币种、服务端桩的保守默认。不连库。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUDIT_ACTIONS } from "../shared/audit.ts";
import { guardNotices, NOTICE_FINAL_CREDITS } from "../shared/run-guard.ts";
import { notificationTarget, notificationText } from "../src/app/notifications.ts";
import { settingsSections, PLATFORM_LABEL, paneLabel } from "../src/features/settings/nav.ts";
import { formatCredits, formatMoney } from "../src/features/billing/format.ts";
import { billingErrorOf } from "../src/features/billing/useUpgradePrompt.ts";

const BILLING_AUDIT = [
  "billing.plan.change", "billing.plan.schedule", "billing.subscription.cancel", "billing.subscription.renew", "billing.subscription.admin_update",
  "billing.seats.change", "billing.credits.purchase", "billing.credits.grant", "billing.credits.clawback", "billing.invoice.create", "billing.invoice.paid",
  "billing.invoice.void", "billing.invoice.tax", "billing.details.update", "billing.trial.start", "billing.trial.end", "billing.models.pause",
  "billing.models.resume", "billing.past_due", "billing.downgrade", "billing.catalog.save", "billing.catalog.status",
];

test("审计键：计费的 22 个动作都有标签", () => {
  for (const k of BILLING_AUDIT) assert.ok(AUDIT_ACTIONS[k], `缺审计标签 ${k}`);
});

test("通知：billing 种类按事件写句子（积分的三档由 B3 补），认不出的事件给通用句子；点开去「套餐与账单」", () => {
  const n = (event: string) => ({ kind: "billing" as const, actorName: "", data: { event }, assetId: null, assetAvailable: false });
  assert.equal(notificationText(n("credits_80")), "本月积分已用了 80%");
  assert.equal(notificationText(n("credits_100")), "本月积分已用完，新的问题暂时不能发送");
  assert.equal(notificationText(n("credits_out")), "积分已用完。为了让正在进行的回答写完，又先借用了一点积分，之后发放或购买的积分会先补上这部分；正在进行的会话会先写出总结，购买积分或升级后可以继续提问");
  assert.equal(notificationText(n("something_new")), "套餐与账单有新的提醒");
  assert.deepEqual(notificationTarget(n("credits_80")), { name: "settings", tab: "billing" });
});

test("运行保护：积分用完的收尾轮有自己的提示", () => {
  assert.equal(NOTICE_FINAL_CREDITS, "积分已用完，这一轮请 Agent 先写出总结");
  assert.deepEqual(guardNotices({ wrapUp: "credits" }), [NOTICE_FINAL_CREDITS]);
});

test("设置分区：所有者 12 个（Kumi 助手在最前；执行服务并进「数据与存储」；个性化在最后）（套餐与账单、用量排在成员后面），成员 5 个（含已连接的外部应用）；平台管理有「订阅」的名字", () => {
  const owner = settingsSections("owner", false);
  assert.equal(owner[0].items.length, 12);
  assert.deepEqual(owner[0].items.slice(0, 5), ["assistant", "models", "members", "billing", "usage"]);
  assert.deepEqual(settingsSections("member", false)[0].items, ["models", "usage", "connected-apps", "data", "personalization"]);
  assert.equal(paneLabel("billing"), "套餐与账单");
  assert.equal(paneLabel("usage"), "用量");
  assert.equal(PLATFORM_LABEL.subscriptions, "订阅");
  assert.equal(paneLabel("subscriptions"), "订阅");
});

test("设置页：两个新分区是真正的页面（B7 / B8 换掉了 B0 的「即将上线」占位）", async () => {
  const { SettingsPage } = await import("../src/features/settings/SettingsPage.tsx");
  const data = { workspace: { id: "w", name: "W", role: "owner" }, user: { id: "u" }, resources: [], isPlatformAdmin: false } as any;
  for (const tab of ["billing", "usage"] as const) {
    const html = renderToStaticMarkup(h(SettingsPage, { tab, data, refresh: async () => {} }));
    assert.doesNotMatch(html, /即将上线/, tab);
    assert.match(html, new RegExp(`aria-current="page"[^>]*>${tab === "billing" ? "套餐与账单" : "用量"}<`));
  }
});

test("金额按币种显示（最小货币单位 → 元 / 円 / 美元）；积分向上取整、带千分位", () => {
  assert.equal(formatMoney(299_900, "CNY", "zh"), "¥2,999");
  assert.equal(formatMoney(19_950, "CNY", "zh"), "¥199.50");
  assert.equal(formatMoney(79_800, "JPY", "ja"), "￥79,800");
  assert.equal(formatMoney(15_900, "USD", "en"), "$159");
  assert.equal(formatMoney(6_550, "USD", "en"), "$65.50");
  assert.equal(formatCredits(40_000_000, "zh"), "40,000");
  assert.equal(formatCredits(1_001, "en"), "2");
  assert.equal(formatCredits(0, "ja"), "0");
});

test("402 识别：带计费错误码的才算", () => {
  // B7 起带上 details（feature、limit、previewable…），没有时是空对象
  assert.deepEqual(billingErrorOf(Object.assign(new Error("积分已用完"), { status: 402, code: "credits_exhausted" })), { code: "credits_exhausted", message: "积分已用完", details: {} });
  assert.deepEqual(billingErrorOf(Object.assign(new Error("x"), { status: 402, code: "seat_required", details: { limit: 5, previewable: true } }))?.details, { limit: 5, previewable: true });
  assert.equal(billingErrorOf(Object.assign(new Error("x"), { status: 402, code: "other" })), null);
  assert.equal(billingErrorOf(Object.assign(new Error("x"), { status: 400, code: "plan_required" })), null);
  assert.equal(billingErrorOf(null), null);
});

test("区域：默认 global；KUMI_REGION=cn；默认币种 cn → CNY，global 日文 → JPY，其余 → USD", async () => {
  const { billingRegion, defaultCurrency } = await import("../server/billing/region.ts");
  const prev = process.env.KUMI_REGION;
  try {
    delete process.env.KUMI_REGION;
    assert.equal(billingRegion(), "global");
    process.env.KUMI_REGION = "cn";
    assert.equal(billingRegion(), "cn");
    process.env.KUMI_REGION = "mars";
    assert.equal(billingRegion(), "global", "认不出的值按 global");
  } finally {
    if (prev === undefined) delete process.env.KUMI_REGION;
    else process.env.KUMI_REGION = prev;
  }
  assert.equal(defaultCurrency("cn", "en"), "CNY");
  assert.equal(defaultCurrency("global", "ja"), "JPY");
  assert.equal(defaultCurrency("global", "zh"), "USD");
  assert.equal(defaultCurrency("global", "en"), "USD");
});

test("默认套餐：KUMI_BILLING_DEFAULT_PLAN 优先；未设置时生产 → trial，其他 → internal", async () => {
  const { defaultPlanSetting } = await import("../server/billing/region.ts");
  const prev = { p: process.env.KUMI_BILLING_DEFAULT_PLAN, n: process.env.NODE_ENV };
  try {
    delete process.env.KUMI_BILLING_DEFAULT_PLAN;
    process.env.NODE_ENV = "test";
    assert.equal(defaultPlanSetting(), "internal");
    process.env.NODE_ENV = "production";
    assert.equal(defaultPlanSetting(), "trial");
    process.env.KUMI_BILLING_DEFAULT_PLAN = "free";
    assert.equal(defaultPlanSetting(), "free");
    process.env.KUMI_BILLING_DEFAULT_PLAN = "bogus";
    assert.equal(defaultPlanSetting(), "trial", "认不出的值按未设置处理");
  } finally {
    if (prev.p === undefined) delete process.env.KUMI_BILLING_DEFAULT_PLAN;
    else process.env.KUMI_BILLING_DEFAULT_PLAN = prev.p;
    if (prev.n === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev.n;
  }
});

// entitlements 与价目读侧已由 B4 实现（读库）：没有订阅行时默认 internal、价目按库里的版本，见 tests/billing-entitlements.test.ts
test("canStart：自带 Key、不用平台托管沙箱时直接放行（不读余额；B3 起 Kumi 模型按余额判，见 billing-credits）", async () => {
  const { canStart } = await import("../server/billing/credits.ts");
  await canStart({ workspaceId: "ws_any", userId: "u", role: "member" }, { managed: false });
});
