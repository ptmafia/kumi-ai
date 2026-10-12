// 计费 B7「套餐与账单」与升级对话框（设计 7.2、6.4、5.4）：当前套餐卡五种状态 × 付款方式的文案、五块区块、升级对话框月付 / 年付价格与「当前套餐」、
// 中国区两步（开票信息表单 → 付款通知书）、席位确认框的金额、402 按角色分流（非所有者「已通知工作空间所有者」）、非所有者看不到「套餐与账单」、
// 账号菜单那一行、铃铛里成员请所有者处理的句子。静态渲染（renderToStaticMarkup），与 tests/billing-credits-ui.test.ts 同一写法。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { planDef } from "../shared/billing/plans.ts";
import type { PlanId, SubscriptionView } from "../shared/billing/types.ts";
import type { BillingOverview, InvoiceView, OfflineInvoice } from "../src/features/billing/api.ts";
import { accountPlanLine, checkoutDoneText, checkoutResultFrom, changeTiming, downgradeCopy, planCard, primaryAction, seatCopy } from "../src/features/billing/billingCopy.ts";
import { BillingSections } from "../src/features/billing/BillingPage.tsx";
import { BillingDetailsForm, CreditPacksPanel, offerAction, UpgradePlansPanel } from "../src/features/billing/UpgradeDialog.tsx";
import { OfflineInvoiceView, offlineInvoiceText } from "../src/features/billing/OfflineInvoiceView.tsx";
import { upgradeOutcome } from "../src/features/billing/UpgradeHost.tsx";
import { visibleSettingsTabs } from "../src/features/settings/nav.ts";
import { notificationText } from "../src/app/notifications.ts";

const DAY = 86_400_000;
const NOW = new Date(2026, 9, 11, 10, 0, 0).getTime();
const NOV11 = new Date(2026, 10, 11, 10, 0, 0).getTime();

function sub(o: Partial<SubscriptionView> = {}): SubscriptionView {
  const plan = (o.plan ?? "pro") as PlanId;
  return {
    plan, planVersion: "2026-10", status: "active", interval: "month", currency: "CNY", region: "cn", seats: 5, editors: 3,
    periodStart: NOW, periodEnd: NOV11, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "stripe",
    paymentMethod: { brand: "visa", last4: "4242" }, billingDetails: null, pastDueSince: null, overQuota: [],
    price: { currency: "CNY", base: 299_900, extraSeat: 19_900 }, entitlements: planDef(plan).entitlements, ...o,
  };
}
function invoice(o: Partial<InvoiceView> = {}): InvoiceView {
  return {
    id: "inv_1", number: "KM-2610-AB12", kind: "subscription", channel: "offline", status: "open", currency: "CNY", subtotal: 79_900, tax: 0, total: 79_900,
    lines: [{ kind: "plan", plan: "starter", interval: "month", quantity: 1, unitAmount: 79_900, amount: 79_900 }],
    applies: { type: "subscription", plan: "starter", interval: "month", seats: 2, periodStart: NOW, periodEnd: NOV11, renewal: false },
    reference: "KM-2610-AB12", dueAt: NOW + 14 * DAY, paidAt: null, hostedUrl: null, taxInvoice: null, note: null, createdAt: NOW, ...o,
  };
}
const offer = (id: PlanId) => {
  const d = planDef(id);
  const pr = d.prices.CNY;
  return {
    id, version: d.version, contactSales: !!d.contactSales, priceFrom: d.priceFrom?.CNY ?? null, entitlements: d.entitlements,
    prices: Object.fromEntries((["month", "year"] as const).filter((i) => pr?.[i]).map((i) => [i, { base: pr![i]!.base, extraSeat: pr![i]!.extraSeat }])),
  };
};
function overview(s: SubscriptionView, o: Partial<BillingOverview> = {}): BillingOverview {
  return {
    subscription: s,
    balance: { periodStart: NOW, periodEnd: NOV11, monthly: 40_000, included: 30_000, purchased: 10_000, available: 40_000, overdraftLimit: 4_000, usedThisPeriod: 10_000, paused: null },
    invoices: [], plans: (["starter", "pro", "enterprise"] as PlanId[]).map(offer),
    packs: [{ id: "pack_10k", credits: 10_000, price: 45_000, validDays: 365 }, { id: "pack_100k", credits: 100_000, price: 400_000, validDays: 365 }],
    currency: "CNY", currencies: ["CNY"], payment: "bank_transfer", testMode: false, salesEmail: "sales@example.com", ...o,
  };
}
const noop = () => {};
const handlers = { primary: noop, cancel: noop, buyCredits: noop, manageMembers: noop, openPortal: noop, editDetails: noop, viewInvoice: noop };

test("当前套餐卡：五种状态 × 付款方式各一句", () => {
  const trial = planCard(sub({ status: "trialing", trialEndsAt: NOW + 9 * DAY, channel: "none", paymentMethod: null, price: null }), { now: NOW });
  assert.equal(trial.title, "专业版试用 · 还剩 9 天");
  assert.match(trial.line, /之后自动改为免费版、不会扣费/);
  const card = planCard(sub(), { now: NOW });
  assert.equal(card.title, "专业版");
  assert.equal(card.line, "按月付 · 下次付款 2026-11-11 · ¥2,999");
  // 美元、日元价不含税（B11 通读）
  assert.equal(planCard(sub({ price: { currency: "USD", base: 49_900, extraSeat: null } }), { now: NOW }).line, "按月付 · 下次付款 2026-11-11 · $499（不含税）");
  const offline = planCard(sub({ channel: "offline", paymentMethod: { kind: "bank_transfer" }, interval: "year", price: { currency: "CNY", base: 2_999_000, extraSeat: null } }), { now: NOW });
  assert.equal(offline.line, "按年付 · 对公转账 · 到期 2026-11-11 · ¥29,990。到期前 7 天会在这里生成下一期付款通知书；要更改套餐请联系你的 Kumi 对接人");
  const pending = planCard(sub({ status: "pending_payment", channel: "offline" }), { now: NOW, openInvoice: invoice() });
  assert.match(pending.line, /^等待到账 · 付款通知书 KM-2610-AB12/);
  assert.match(planCard(sub({ status: "past_due" }), { now: NOW }).line, /续费扣款没有成功：请更新付款方式/);
  assert.match(planCard(sub({ status: "past_due", channel: "offline" }), { now: NOW }).line, /还没有收到付款/);
  assert.equal(planCard(sub({ status: "canceled", cancelAt: NOV11 }), { now: NOW }).line, "已取消，2026-11-11 后转为免费版；到期前可以恢复订阅");
  assert.equal(planCard(sub({ plan: "free", channel: "none", price: null, periodEnd: null }), { now: NOW }).title, "免费版");
  assert.equal(planCard(sub({ plan: "internal" }), { now: NOW }).title, "不计费");
  const scheduled = planCard(sub({ scheduled: { plan: "starter", interval: "month", at: NOV11 } }), { now: NOW });
  assert.equal(scheduled.line, "专业版用到 2026-11-11；之后改为入门版（按月付）");
  // 有价目时写那天起扣多少（不写现在套餐的「下次付款」，B11 通读）
  const withPrice = planCard(sub({ price: { currency: "USD", base: 49_900, extraSeat: null }, scheduled: { plan: "starter", interval: "month", at: NOV11 } }), { now: NOW, offers: [offer("starter")], currency: "USD" });
  assert.match(withPrice.line, /^专业版用到 2026-11-11；之后改为入门版（按月付），每月扣 \$\d+（不含税）$/);
});

test("主按钮：免费 / 试用「升级」，付费「更改套餐」，已取消「恢复订阅」，逾期（卡）「更新付款方式」，企业版没有", () => {
  assert.equal(primaryAction(sub({ plan: "free", channel: "none" })), "upgrade");
  assert.equal(primaryAction(sub({ status: "trialing", channel: "none" })), "upgrade");
  assert.equal(primaryAction(sub()), "change");
  assert.equal(primaryAction(sub({ status: "canceled" })), "renew");
  assert.equal(primaryAction(sub({ status: "past_due" })), "update_payment");
  assert.equal(primaryAction(sub({ status: "pending_payment", channel: "offline" }), { openInvoice: invoice() }), "view_instructions");
  assert.equal(primaryAction(sub({ plan: "enterprise" })), null);
});

test("「套餐与账单」五块：当前套餐 · 积分 · 编辑者席位 · 付款方式与开票信息 · 账单；超出配额一行", () => {
  const s = sub({ overQuota: [{ key: "apps", used: 7, limit: 5 }] });
  const html = renderToStaticMarkup(h(BillingSections, { overview: overview(s, { invoices: [invoice({ status: "paid", channel: "stripe", hostedUrl: "https://pay.example/inv" })] }), now: NOW, h: handlers }));
  assert.deepEqual([...html.matchAll(/data-billing-section="(\w+)"/g)].map((m) => m[1]), ["plan", "credits", "seats", "payment", "invoices"]);
  assert.match(html, /应用 7 \/ 5：不能再新建，现有的照常使用/);
  assert.match(html, /data-billing-primary="change"[^>]*>更改套餐/);
  assert.match(html, /取消订阅/);
  assert.match(html, /编辑者 3 \/ 5/);
  assert.match(html, /Visa •••• 4242/);
  assert.match(html, /套餐包含 30,000 \/ 40,000/);
  assert.match(html, /加购 10,000/);
  assert.match(html, /href="https:\/\/pay.example\/inv"/);
  assert.doesNotMatch(html, /毫积分|目录价|webhook|渠道|internal/);
  const trial = sub({ status: "trialing", trialEndsAt: NOW + 9 * DAY, channel: "none", paymentMethod: null, price: null });
  const trialHtml = renderToStaticMarkup(h(BillingSections, { overview: overview(trial, { balance: { periodStart: NOW, periodEnd: NOV11, monthly: 0, included: 0, purchased: 2_000, available: 2_000, overdraftLimit: 200, usedThisPeriod: 0, paused: null } }), now: NOW, h: handlers }));
  assert.match(trialHtml, /试用积分 2,000/);
  assert.doesNotMatch(trialHtml, /套餐包含 0 \/ 0|加购 2,000/);
});

test("不计费（内部套餐，走查 12 建议）：只有当前套餐 · 积分 · 编辑者席位，不显示「付款方式与开票信息」与「编辑」；有过账单才列账单", () => {
  const internal = sub({ plan: "internal", interval: "none", channel: "none", paymentMethod: null, price: null });
  const html = renderToStaticMarkup(h(BillingSections, { overview: overview(internal, { balance: null as never }), now: NOW, h: handlers }));
  assert.deepEqual([...html.matchAll(/data-billing-section="(\w+)"/g)].map((m) => m[1]), ["plan", "credits", "seats"]);
  assert.match(html, /不限额度/);
  assert.doesNotMatch(html, /开票信息|付款方式|>编辑<|还没有账单|购买积分/);
  const withOld = renderToStaticMarkup(h(BillingSections, { overview: overview(internal, { invoices: [invoice({ status: "paid", channel: "stripe", hostedUrl: "https://pay.example/inv" })] }), now: NOW, h: handlers }));
  assert.deepEqual([...withOld.matchAll(/data-billing-section="(\w+)"/g)].map((m) => m[1]), ["plan", "credits", "seats", "invoices"]);
  assert.doesNotMatch(withOld, /开票信息/);
  // 付费套餐照旧五块、有开票信息「编辑」
  const paid = renderToStaticMarkup(h(BillingSections, { overview: overview(sub()), now: NOW, h: handlers }));
  assert.match(paid, /data-billing-section="payment"[\s\S]*开票信息[\s\S]*>编辑</);
});

test("升级对话框：月付 / 年付价格（年付写折合每月与全年总价）；当前套餐那一列不可点；企业版联系我们", () => {
  const o = overview(sub({ plan: "starter", price: { currency: "CNY", base: 79_900, extraSeat: 19_900 } }));
  const month = renderToStaticMarkup(h(UpgradePlansPanel, { overview: o, interval: "month", busy: null, onSelect: noop }));
  assert.match(month, /¥799 \/ 月/);
  assert.match(month, /¥2,999 \/ 月/);
  assert.match(month, /¥12,000 起 \/ 月/);
  assert.match(month, /data-plan-current[^>]*>当前套餐/);
  assert.match(month, /data-plan-select="pro"/);
  assert.match(month, /mailto:sales@example.com/);
  const year = renderToStaticMarkup(h(UpgradePlansPanel, { overview: o, interval: "year", busy: null, onSelect: noop }));
  assert.match(year, /¥666 \/ 月/);
  assert.match(year, /¥2,499 \/ 月/);
  assert.match(year, /按年付 ¥7,990/);
  assert.match(year, /按年付 ¥29,990/);
  assert.match(year, /比按月付省 \d+%/);
  assert.match(year, /data-plan-select="starter"/, "当前是月付：同一套餐的年付可以选");
  assert.equal(offerAction(o.plans[1]!, "month", sub({ status: "trialing" })), "select", "试用中的专业版可以付款");
});

test("购买积分页签：两个积分包；免费版写清先升级且不能点", () => {
  const html = renderToStaticMarkup(h(CreditPacksPanel, { overview: overview(sub()), busy: null, onBuy: noop, onShowPlans: noop }));
  assert.match(html, /1 万积分/);
  assert.match(html, /¥450/);
  assert.match(html, /10 万积分/);
  const free = renderToStaticMarkup(h(CreditPacksPanel, { overview: overview(sub({ plan: "free" })), busy: null, onBuy: noop, onShowPlans: noop }));
  assert.match(free, /免费版不能购买积分：请先升级套餐/);
  assert.match(free, /data-pack-buy="pack_10k"[^>]*disabled|disabled[^>]*data-pack-buy="pack_10k"/);
});

test("中国区两步：开票信息（抬头、税号必填）→ 付款通知书（户名、账号、金额、识别码、有效期、复制、打印）", () => {
  const form = renderToStaticMarkup(h(BillingDetailsForm, { id: "f", initial: { name: "某某公司" }, requireTaxId: true, onSubmit: noop }));
  assert.match(form, /name="name"[^>]*required|required[^>]*name="name"/);
  assert.match(form, /name="taxId"[^>]*required|required[^>]*name="taxId"/);
  assert.match(form, /value="某某公司"/);
  const data: OfflineInvoice = { invoice: invoice(), payee: { name: "Kumi 科技有限公司", bank: "招商银行", account: "6225 0000 1111" }, details: { name: "某某公司", taxId: "91310000" }, workspaceName: "示例", jpRegistrationNo: null };
  const html = renderToStaticMarkup(h(OfflineInvoiceView, { data }));
  for (const s of ["付款通知书", "Kumi 科技有限公司", "招商银行", "6225 0000 1111", "¥799", "KM-2610-AB12", "某某公司 · 91310000", "复制", "打印", "@media print"]) assert.ok(html.includes(s), s);
  assert.match(offlineInvoiceText(data), /识别码（转账附言）：KM-2610-AB12/);
  const noPayee = renderToStaticMarkup(h(OfflineInvoiceView, { data: { ...data, payee: null } }));
  assert.match(noPayee, /收款账户请联系我们获取/);
});

test("席位确认框：本期按比例金额与之后每月 / 每年金额", () => {
  const m = seatCopy({ seats: 6, amountNow: 9_950, amountNext: 19_900, currency: "CNY", interval: "month" }, 5);
  assert.equal(m.title, "增加 1 个编辑者席位？");
  assert.match(m.description, /从 5 个增加到 6 个/);
  assert.match(m.description, /本期按剩余天数收 ¥99.50；之后每月共付 ¥199（套餐加全部席位/);
  const y = seatCopy({ seats: 7, amountNow: 3_500, amountNext: 42_000, currency: "USD", interval: "year" }, 5);
  assert.equal(y.title, "增加 2 个编辑者席位？");
  assert.match(y.description, /之后每年共付 \$420/);
});

test("402 分流：所有者弹升级对话框（积分用完停在「购买积分」、建议的套餐高亮）/ 席位确认框 / 去「套餐与账单」；其他角色「已通知工作空间所有者」", () => {
  const req = (code: any, details: any = {}, claimed = true) => ({ code, message: "原因", details, claimed });
  assert.deepEqual(upgradeOutcome(req("credits_exhausted"), true), { kind: "dialog", tab: "credits", reason: "原因" });
  assert.deepEqual(upgradeOutcome(req("plan_required", { feature: "apps", plan: "pro" }), true), { kind: "dialog", tab: "plans", reason: "原因", suggested: "pro" });
  const retry = async () => {};
  const seat = upgradeOutcome({ ...req("seat_required", { limit: 5, used: 5, previewable: true }), retry }, true);
  assert.equal(seat.kind, "seats");
  assert.equal((seat as any).seats, 6);
  assert.equal((seat as any).retry, retry);
  assert.deepEqual(upgradeOutcome(req("seat_required", { limit: 5, previewable: false }), true), { kind: "toast", message: "原因" });
  assert.deepEqual(upgradeOutcome(req("payment_overdue"), true), { kind: "billing_page", toast: "原因" });
  assert.deepEqual(upgradeOutcome(req("models_paused"), true), { kind: "toast", message: "原因" });
  assert.deepEqual(upgradeOutcome(req("plan_required"), false), { kind: "toast", message: "原因", description: "已通知工作空间所有者" });
  assert.deepEqual(upgradeOutcome(req("plan_required", {}, false), false), { kind: "toast", message: "已通知工作空间所有者", info: true });
});

test("非所有者看不到「套餐与账单」；账号菜单那一行（不计费的不显示）", () => {
  for (const role of ["editor", "member", "viewer"] as const) assert.ok(!visibleSettingsTabs(role).includes("billing"), role);
  assert.ok(visibleSettingsTabs("owner").includes("billing"));
  assert.equal(accountPlanLine({ plan: "pro", status: "trialing", trialEndsAt: NOW + 9 * DAY, available: 2000 }, NOW), "专业版试用 · 还剩 9 天");
  assert.equal(accountPlanLine({ plan: "starter", status: "pending_payment", trialEndsAt: null, available: 0 }, NOW), "入门版 · 等待到账");
  assert.equal(accountPlanLine({ plan: "free", status: "active", trialEndsAt: null, available: 500 }, NOW), "免费版");
  assert.equal(accountPlanLine({ plan: "internal", status: "active", trialEndsAt: null, available: null }, NOW), null);
});

test("铃铛：成员请所有者处理的句子（按原因与权益）", () => {
  const n = (data: any, actorName = "小王") => notificationText({ kind: "billing", actorName, data } as any);
  assert.equal(n({ event: "upgrade_requested", reason: "plan_required", feature: "evals" }), "小王 想发起评估，需要升级套餐");
  assert.match(n({ event: "upgrade_requested", reason: "credits_exhausted" }), /^小王 想继续使用 Kumi 模型，但本月积分已用完/);
  assert.equal(n({ event: "upgrade_requested", reason: "plan_required" }, ""), "有成员 想用的功能超出了当前套餐，需要升级套餐");
});

test("改套餐什么时候生效与降级确认句；付款回来的提示", () => {
  assert.equal(changeTiming({ plan: "starter", interval: "month" }, { plan: "pro", interval: "month" }), "now");
  assert.equal(changeTiming({ plan: "pro", interval: "month" }, { plan: "starter", interval: "month" }), "period_end");
  assert.equal(changeTiming({ plan: "pro", interval: "year" }, { plan: "pro", interval: "month" }), "period_end");
  assert.equal(downgradeCopy(NOV11, offer("starter")), "到 2026-11-11 生效，在那之前照常使用现在的套餐。之后：每月 10,000 积分、含 2 位编辑者。应用超过 5 个、业务指标库超过 3 个时不能再新建，现有的照常使用。");
  // 编辑者比新套餐多：写清保留、不能再新增（B11 通读）
  assert.match(downgradeCopy(NOV11, offer("starter"), { editors: 6, price: "$159（不含税）" }), /之后：每月扣 \$159（不含税）、每月 10,000 积分、含 2 位编辑者。现在的 6 位编辑者都保留，不会因为超出席位多收钱，但不能再把成员改成编辑者。/);
  assert.equal(checkoutResultFrom("#/settings/billing?checkout=success"), "success");
  assert.equal(checkoutResultFrom("#/settings/billing?checkout=cancel"), "cancel");
  assert.equal(checkoutResultFrom("#/settings/billing"), null);
  assert.equal(checkoutDoneText(invoice({ applies: { type: "subscription", plan: "pro", interval: "month", seats: 5, periodStart: NOW, periodEnd: NOV11, renewal: false } })), "已升级到专业版");
  assert.equal(checkoutDoneText(invoice({ applies: { type: "credits", pack: "pack_10k", credits: 10_000, validDays: 365 } })), "已购买 1 万积分");
});

test("路由保留「套餐与账单」付款回来的 ?checkout=（别的分区不保留）", async () => {
  const { parseHash, toHash } = await import("../src/app/routes.ts");
  assert.deepEqual(parseHash("#/settings/billing?checkout=success"), { name: "settings", tab: "billing", checkout: "success" });
  assert.equal(toHash(parseHash("#/settings/billing?checkout=cancel")), "#/settings/billing?checkout=cancel");
  assert.deepEqual(parseHash("#/settings/billing?checkout=weird"), { name: "settings", tab: "billing" });
  assert.deepEqual(parseHash("#/settings/members?checkout=success"), { name: "settings", tab: "members" });
});

test("降级确认框：席位怎么算写成一句（已加的席位带过去、其余超出的照常使用不收费；B11 通读第 4 轮）", () => {
  const txt = downgradeCopy(NOV11, offer("starter"), { editors: 6, extraSeats: 1, seatPrice: "$35（不含税）", price: "$194（不含税）" });
  assert.match(txt, /入门版含 2 位编辑者，加上你之前买的 1 个额外席位（每个 \$35（不含税）\/月，要减少请联系 Kumi）共 3 席。超出的 3 位编辑者不会被移除、也不另收费，但人数降到 3 位以内之前不能再新增编辑者。/);
});
