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
import { planDef } from "../shared/billing/plans.ts";

const BILLING_AUDIT = [
  "billing.plan.change", "billing.plan.schedule", "billing.subscription.cancel", "billing.subscription.renew", "billing.subscription.admin_update",
  "billing.seats.change", "billing.credits.purchase", "billing.credits.grant", "billing.credits.clawback", "billing.invoice.create", "billing.invoice.paid",
  "billing.invoice.void", "billing.invoice.tax", "billing.details.update", "billing.trial.start", "billing.trial.end", "billing.models.pause",
  "billing.models.resume", "billing.past_due", "billing.downgrade", "billing.catalog.save", "billing.catalog.status",
];

test("审计键：计费的 22 个动作都有标签", () => {
  for (const k of BILLING_AUDIT) assert.ok(AUDIT_ACTIONS[k], `缺审计标签 ${k}`);
});

test("通知：billing 种类先给通用句子，点开去「套餐与账单」", () => {
  const n = { kind: "billing" as const, actorName: "", data: { event: "credits_80" }, assetId: null, assetAvailable: false };
  assert.equal(notificationText(n), "套餐与账单有新的提醒");
  assert.deepEqual(notificationTarget(n), { name: "settings", tab: "billing" });
});

test("运行保护：积分用完的收尾轮有自己的提示", () => {
  assert.equal(NOTICE_FINAL_CREDITS, "积分已用完，这一轮请 Agent 先写出总结");
  assert.deepEqual(guardNotices({ wrapUp: "credits" }), [NOTICE_FINAL_CREDITS]);
});

test("设置分区：所有者 10 个（套餐与账单、用量排在成员后面），成员 3 个；平台管理有「订阅」的名字", () => {
  const owner = settingsSections("owner", false);
  assert.equal(owner[0].items.length, 10);
  assert.deepEqual(owner[0].items.slice(0, 4), ["models", "members", "billing", "usage"]);
  assert.deepEqual(settingsSections("member", false)[0].items, ["models", "usage", "data"]);
  assert.equal(paneLabel("billing"), "套餐与账单");
  assert.equal(paneLabel("usage"), "用量");
  assert.equal(PLATFORM_LABEL.subscriptions, "订阅");
  assert.equal(paneLabel("subscriptions"), "订阅");
});

test("设置页：两个新分区先显示「即将上线」占位", async () => {
  const { SettingsPage } = await import("../src/features/settings/SettingsPage.tsx");
  const data = { workspace: { id: "w", name: "W", role: "owner" }, user: { id: "u" }, resources: [], isPlatformAdmin: false } as any;
  for (const tab of ["billing", "usage"] as const) {
    const html = renderToStaticMarkup(h(SettingsPage, { tab, data, refresh: async () => {} }));
    assert.match(html, /即将上线/, tab);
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
  assert.deepEqual(billingErrorOf(Object.assign(new Error("积分已用完"), { status: 402, code: "credits_exhausted" })), { code: "credits_exhausted", message: "积分已用完" });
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

test("服务端桩：entitlements 返回 internal 权益、canStart 放行（批 1 之前不影响任何现有行为）", async () => {
  const { entitlements } = await import("../server/billing/subscriptions.ts");
  const { canStart } = await import("../server/billing/credits.ts");
  assert.deepEqual(await entitlements("ws_any"), planDef("internal").entitlements);
  await canStart({ workspaceId: "ws_any", userId: "u", role: "member" }, { managed: true, tier: "flagship", sandbox: true });
});

test("价目桩：读侧返回代码默认（当前版本、默认积分包按币种过滤）", async () => {
  const { loadCatalog, planAt, creditPacks } = await import("../server/billing/catalog.ts");
  assert.equal((await loadCatalog()).currentPlan.pro, "2026-10");
  assert.deepEqual(await planAt("internal"), planDef("internal"));
  assert.deepEqual((await creditPacks("JPY")).map((p) => p.prices.JPY), [9_800, 88_000]);
});
