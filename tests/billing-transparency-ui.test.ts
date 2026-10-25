// B 定价透明（docs/superpowers/specs/2026-10-25-b-design.md）：「套餐与账单」三问——付了多少、得到什么；本周期会不会超（按来源拆开）；超了会怎样。
// 以及升级对话框的取消规则、「用量」页预计句、输入框上方积分用完提示、铃铛的预计用完提醒。静态渲染，与 billing-page-ui.test.ts 同一写法。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { planDef } from "../shared/billing/plans.ts";
import type { BalanceView, CreditForecast, PlanId, SubscriptionView } from "../shared/billing/types.ts";
import type { BillingOverview } from "../src/features/billing/api.ts";
import { cancelCopy, forecastView, nextCharge, planCard, planIncludes, termsLine, cancelPolicy, whenOutRows } from "../src/features/billing/billingCopy.ts";
import { BillingSections } from "../src/features/billing/BillingPage.tsx";
import { usageForecast } from "../src/features/billing/UsagePage.tsx";
import { creditsOutText } from "../src/features/conversation/CreditsBar.tsx";
import { notificationTarget, notificationText } from "../src/app/notifications.ts";

const DAY = 86_400_000;
const NOW = new Date(2026, 9, 20, 10, 0, 0).getTime();
const START = new Date(2026, 9, 11, 10, 0, 0).getTime();
const NOV11 = new Date(2026, 10, 11, 10, 0, 0).getTime();
const M = 1000;

function sub(o: Partial<SubscriptionView> = {}): SubscriptionView {
  const plan = (o.plan ?? "pro") as PlanId;
  return {
    plan, planVersion: "2026-10", status: "active", interval: "month", currency: "USD", seats: 5, editors: 3,
    periodStart: START, periodEnd: NOV11, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "stripe",
    paymentMethod: { brand: "visa", last4: "4242" }, billingDetails: null, pastDueSince: null, overQuota: [],
    price: { currency: "USD", base: 49_900, extraSeat: 3_500 }, entitlements: planDef(plan).entitlements, ...o,
  };
}
const bal = (o: Partial<BalanceView> = {}): BalanceView => ({ periodStart: START, periodEnd: NOV11, monthly: 40_000, included: 30_000, purchased: 0, available: 30_000, overdraftLimit: 4_000, usedThisPeriod: 10_000, paused: null, ...o });
const fc = (o: Partial<CreditForecast> = {}): CreditForecast => ({
  windowDays: 7, used: 10_000 * M, projected: 28_000 * M, available: 30_000 * M, runOutAt: null, periodEnd: NOV11,
  bySource: [{ key: "conversation", label: "会话", used: 7_000 * M, projected: 20_000 * M }, { key: "rule", label: "自动规则", used: 3_000 * M, projected: 8_000 * M }],
  ...o,
});
function overview(s: SubscriptionView, o: Partial<BillingOverview> = {}): BillingOverview {
  return { subscription: s, balance: bal(), invoices: [], plans: [], packs: [], currency: "USD", currencies: ["USD"], testMode: false, salesEmail: null, forecast: fc(), ...o };
}
const noop = () => {};
const handlers = { primary: noop, cancel: noop, buyCredits: noop, manageMembers: noop, openPortal: noop, editDetails: noop, viewInvoice: noop };
const render = (o: BillingOverview) => renderToStaticMarkup(h(BillingSections, { overview: o, now: NOW, h: handlers }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

test("付了多少：下次付款写合计（套餐 + 额外编辑者席位），并拆开写；没有额外席位只写套餐价", () => {
  const s = sub({ seats: 7 });
  assert.deepEqual(nextCharge(s), { total: 49_900 + 2 * 3_500, base: 49_900, extra: 2, seatAmount: 7_000, currency: "USD" });
  assert.match(planCard(s, { now: NOW }).line, /下次付款 2026-11-11 · \$569（不含税）/);
  const html = text(render(overview(s)));
  assert.match(html, /套餐 \$499 \+ 2 个额外编辑者席位 \$70/);
  assert.match(html, /其中 2 个是额外席位，每个 \$35\/月；要减少请联系我们/);
  const plain = sub();
  assert.equal(nextCharge(plain)!.extra, 0);
  assert.match(planCard(plain, { now: NOW }).line, /\$499（不含税）/);
  assert.doesNotMatch(text(render(overview(plain))), /额外编辑者席位 \$/);
  // 按年付：额外席位的年价（快照里已是 12 个月）
  const year = sub({ interval: "year", seats: 6, price: { currency: "USD", base: 502_800, extraSeat: 42_000 } });
  assert.equal(nextCharge(year)!.total, 502_800 + 42_000);
});

test("得到什么：包含一行按实际权益生成；「查看全部」展开完整权益；免费版卡片与取消确认框按权益写", () => {
  const items = planIncludes(planDef("pro").entitlements);
  assert.deepEqual(items.slice(0, 2), ["每月 40,000 积分", "5 位编辑者（含所有者）"]);
  assert.ok(items.includes("全部模型档位"));
  assert.ok(planIncludes(planDef("free").entitlements).includes("只含经济档模型"));
  const html = render(overview(sub()));
  assert.match(html, /data-billing-includes/);
  assert.match(html, /<details[^>]*data-billing-all-entitlements/);
  assert.match(text(html), /查看全部/);
  assert.match(text(html), /应用数据容量（MB） 100 MB/);
  // 平台管理员覆盖过的权益：照实写
  const custom = sub({ plan: "free", status: "active", channel: "none", interval: "none", price: null, paymentMethod: null, entitlements: { ...planDef("free").entitlements, monthlyCredits: 800, apps: 3 } });
  assert.equal(planCard(custom, { now: NOW }).line, "不收费；升级后可以增加编辑者、使用全部模型档位、购买积分");
  assert.ok(planIncludes(custom.entitlements).includes("每月 800 积分"));
  assert.ok(planIncludes(custom.entitlements).includes("3 个应用"));
  assert.match(cancelCopy(sub()), /每月 500 积分/);
});

test("条款行：按月 / 按年 / 对公转账 / 免费 / 企业；已取消、逾期、试用、不计费不显示", () => {
  assert.equal(termsLine(sub()), "按月付，随时可以取消：取消后用到 2026-11-11，不再续费；已付的本期费用不退。");
  assert.equal(termsLine(sub({ interval: "year" })), "按年付，随时可以取消：取消后用到 2026-11-11，不再续费；已付的年费不按月退。");
  assert.match(termsLine(sub({ channel: "offline", paymentMethod: { kind: "bank_transfer" } }))!, /对公转账不会自动续费/);
  assert.equal(termsLine(sub({ plan: "free", channel: "none", interval: "none", price: null, periodEnd: null })), "免费版不收费，不需要付款方式。");
  assert.match(termsLine(sub({ plan: "enterprise", channel: "offline" }))!, /合同套餐/);
  for (const s of [sub({ status: "canceled", cancelAt: NOV11 }), sub({ status: "past_due", pastDueSince: NOW - DAY }), sub({ status: "trialing", trialEndsAt: NOW + 5 * DAY }), sub({ plan: "internal" })]) assert.equal(termsLine(s), null, s.status + s.plan);
  assert.match(text(render(overview(sub()))), /按月付，随时可以取消/);
  assert.equal(cancelPolicy(), "按月付随时可以取消，用到本期结束、不再续费；已付的不退。积分用完不会自动扣费。");
});

test("会不会超：预计句三态 + 数据少时注明；按来源拆开最多 4 行、其余合一行", () => {
  assert.deepEqual(forecastView(fc(), NOW), { tone: "neutral", text: "按近 7 天的用法，本周期大约用 28,000 积分，够用到 2026-11-11。" });
  const out = forecastView(fc({ projected: 52_345 * M, runOutAt: NOV11 - 8 * DAY }), NOW)!;
  assert.equal(out.tone, "warn");
  assert.equal(out.text, "按近 7 天的用法，本周期大约用 52,000 积分，约 2026-11-03 用完，比周期结束早 8 天。");
  assert.equal(forecastView(fc({ used: 0, projected: 0, bySource: [] }), NOW)!.text, "最近还没有用量，暂时估不出本周期会用多少。");
  assert.match(forecastView(fc({ windowDays: 2 }), NOW)!.text, /按近 2 天的用法.*（数据还少，仅供参考）$/);
  // 已用完：不写预计（「积分用完后」那一块高亮）
  assert.equal(forecastView(fc({ available: 0, runOutAt: NOW }), NOW), null);
  assert.equal(forecastView(null, NOW), null);

  const many = fc({
    bySource: ["conversation", "rule", "sandbox", "app", "api", "eval"].map((key, i) => ({ key, label: key, used: 0, projected: (6 - i) * 1000 * M })),
  });
  const html = render(overview(sub(), { forecast: many }));
  const rows = [...html.matchAll(/data-forecast-source="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["conversation", "rule", "sandbox", "app", "rest"]);
  assert.match(text(html), /其他 2 项/);
  assert.match(text(html), /本周期预计/);
  const warn = render(overview(sub(), { forecast: fc({ runOutAt: NOV11 - 8 * DAY }) }));
  assert.match(warn, /data-forecast-tone="warn"/);
  assert.match(text(warn), /提前买积分或升级，或在「用量」里看看是什么在耗积分/);
});

test("超了会怎样：「积分用完后」四行常驻；用完时高亮；免费版不写买积分；不计费不显示", () => {
  const r = whenOutRows(sub(), bal());
  assert.match(r.pause, /用 Kumi 模型的新问题/);
  assert.match(r.pause, /执行服务/);
  assert.match(r.pause, /按时间的自动化/);
  assert.match(r.keep, /自带 API Key 的对话/);
  assert.match(r.keep, /自动规则的检查与通知/);
  assert.match(r.nofee, /没有超额费用/);
  assert.match(r.nofee, /最多 4,000 积分/);
  assert.match(r.nofee, /新周期清零/);
  assert.equal(r.next, "买积分（马上可用）、升级（立即生效），或等 2026-11-11 新周期自动恢复");
  const free = whenOutRows(sub({ plan: "free", channel: "none", interval: "none", price: null }), bal({ monthly: 500, overdraftLimit: 200 }));
  assert.equal(free.next, "升级（立即生效），或等 2026-11-11 新周期自动恢复");
  assert.doesNotMatch(free.nofee, /买积分/);
  assert.equal(whenOutRows(sub({ status: "trialing", trialEndsAt: NOV11 }), bal()).next, "买积分或升级，马上可用");

  const html = render(overview(sub()));
  assert.match(html, /data-billing-section="when-out"/);
  assert.match(html, /data-when-out="later"/);
  const now = render(overview(sub(), { balance: bal({ included: -50, available: -50 }), forecast: fc({ available: -50 * M, runOutAt: NOW }) }));
  assert.match(now, /data-when-out="now"/);
  assert.match(text(now), /积分用完后 · 现在就是这样/);
  const internal = render(overview(sub({ plan: "internal", entitlements: planDef("internal").entitlements, price: null }), { forecast: null }));
  assert.doesNotMatch(internal, /when-out|本周期预计|data-billing-includes/);
});

test("借用的积分：不另收费，本周期内买积分先抵掉、新周期清零（不再说「之后从积分里补上」）", () => {
  const html = text(render(overview(sub(), { balance: bal({ included: -120, purchased: 1000, available: 880 }) })));
  assert.match(html, /借用了 120 积分写完，不另收费：本周期内买的积分会先抵掉这部分，新周期清零/);
  assert.doesNotMatch(html, /已从现在的积分里补上/);
  const out = notificationText({ kind: "billing", data: { event: "credits_out" } } as never);
  assert.doesNotMatch(out, /之后发放或购买的积分会先补上/);
  assert.match(out, /借用的部分不另收费/);
});

test("用量页预计句、输入框提示、铃铛的预计用完提醒与去处", () => {
  const base = { balance: { used: 10_000 * M, total: 40_000 * M, unlimited: false, periodStart: START, periodEnd: NOV11 }, runOutAt: null };
  assert.equal(usageForecast({ ...base, forecast: fc() }), "按近 7 天的用法，本周期大约用 28,000 积分，够用到 2026-11-11。");
  assert.equal(usageForecast({ ...base, runOutAt: NOV11 - 8 * DAY, forecast: fc({ runOutAt: NOV11 - 8 * DAY }) }), "按近 7 天的用法，本周期大约用 28,000 积分，约 2026-11-03 用完，比周期结束早 8 天。");
  assert.equal(usageForecast({ balance: { ...base.balance, used: 40_000 * M }, runOutAt: NOW, forecast: fc({ available: 0, runOutAt: NOW }) }), "本月积分已用完");

  assert.equal(creditsOutText(NOV11), "本月积分已用完，新的问题暂时不能发送。2026-11-11 起恢复；自带 API Key 的对话、查看看板和数据照常。");
  assert.equal(creditsOutText(null), "本月积分已用完，新的问题暂时不能发送。自带 API Key 的对话、查看看板和数据照常。");

  const owner = { kind: "billing", assetId: null, assetAvailable: false, data: { event: "credits_forecast", runOutAt: NOV11 - 8 * DAY, periodEnd: NOV11, source: "rule" } } as never;
  assert.equal(notificationText(owner), "按现在的用法，本周期积分约 2026-11-03 用完（周期到 2026-11-11）。用得最多的是「自动规则」");
  assert.deepEqual(notificationTarget(owner), { name: "settings", tab: "billing" });
  const editor = { kind: "billing", assetId: null, assetAvailable: false, data: { event: "credits_forecast", runOutAt: NOV11 - 8 * DAY, periodEnd: NOV11, source: "rule", to: "usage" } } as never;
  assert.deepEqual(notificationTarget(editor), { name: "settings", tab: "usage" });
});
