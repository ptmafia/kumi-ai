// B 定价透明（docs/superpowers/specs/2026-10-25-b-design.md）：「套餐与账单」三问——付了多少、得到什么；本周期会不会超（按来源拆开）；超了会怎样。
// 以及升级对话框的取消规则、「用量」页预计句、输入框上方积分用完提示、铃铛的预计用完提醒。静态渲染，与 billing-page-ui.test.ts 同一写法。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { planDef } from "../shared/billing/plans.ts";
import type { BalanceView, CreditForecast, PlanId, SubscriptionView } from "../shared/billing/types.ts";
import type { BillingOverview } from "../src/features/billing/api.ts";
import { cancelFacts, chargeBreakdown, forecastView, nextCharge, planCard, planIncludes, termsLine, cancelPolicy, whenOutRows } from "../src/features/billing/billingCopy.ts";
import { BillingSections } from "../src/features/billing/BillingPage.tsx";
import { usageForecast } from "../src/features/billing/UsagePage.tsx";
import { CreditsBar, creditsOutText } from "../src/features/conversation/CreditsBar.tsx";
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
  return { subscription: s, balance: bal(), invoices: [], plans: [], packs: [], currency: "USD", currencies: ["USD"], testMode: false, salesEmail: "sales@example.com", forecast: fc(), ...o };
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
  // 席位：总数 = 套餐含 + 额外（单价），空着的也照收；银行卡付款可以自助减少（B2），对公转账联系我们（有邮箱时是链接）
  assert.match(html, /7 个席位 = 套餐含 5 个 \+ 额外 2 个（每个 \$35\/月），现在有 4 个空着。/);
  assert.match(html, /可以减掉 2 个空着的额外席位，每月省 \$70/);
  const raw = render(overview(s));
  assert.match(render(overview(sub({ seats: 7, channel: "offline", paymentMethod: { kind: "bank_transfer" } }))), /href="mailto:sales@example.com/);
  // 价格是主角：标题旁写每月合计
  assert.match(raw, /data-billing-hero-price[^>]*>\$569 \/ 月/);
  const plain = sub();
  assert.equal(nextCharge(plain)!.extra, 0);
  assert.match(planCard(plain, { now: NOW }).line, /\$499（不含税）/);
  assert.doesNotMatch(text(render(overview(plain))), /额外编辑者席位 \$/);
  // 按年付：额外席位的年价（快照里已是 12 个月）
  const year = sub({ interval: "year", seats: 6, price: { currency: "USD", base: 502_800, extraSeat: 42_000 } });
  assert.equal(nextCharge(year)!.total, 502_800 + 42_000);
  // 代码复核 2：平台管理员把包含席位覆盖成 8，实际扣款仍按目录的 5 个算额外席位
  const over = sub({ seats: 7, planSeatsIncluded: 5, entitlements: { ...planDef("pro").entitlements, editorSeatsIncluded: 8 } });
  assert.equal(nextCharge(over)!.extra, 2);
  // 代码复核 6：已安排换套餐时不拆现在套餐的价（那天扣的是新套餐的钱）
  assert.equal(chargeBreakdown(sub({ seats: 7, scheduled: { plan: "starter", interval: "month", at: NOV11 } })), null);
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
  assert.match(text(html), /可以加购编辑者席位 是/);
  assert.match(text(html), /场景本体数 不限/);
  // 窄屏上下排、宽屏两列且不把值挤成一列
  assert.match(html, /data-entitlement-row[^>]*class="[^"]*flex-col[^"]*sm:grid/);
  // 平台管理员覆盖过的权益：照实写
  const custom = sub({ plan: "free", status: "active", channel: "none", interval: "none", price: null, paymentMethod: null, entitlements: { ...planDef("free").entitlements, monthlyCredits: 800, apps: 3 } });
  assert.equal(planCard(custom, { now: NOW }).line, "免费，不需要付款方式。升级后可以增加编辑者、使用全部模型档位、购买积分。");
  assert.ok(planIncludes(custom.entitlements).includes("每月 800 积分"));
  assert.ok(planIncludes(custom.entitlements).includes("3 个应用"));
  assert.match(cancelFacts(sub()).rows[2]!.text, /每月 500 积分/);
});

test("条款行：按月 / 按年 / 对公转账 / 免费 / 企业；已取消、试用、不计费不显示（逾期另写可以取消，见 billing-self-serve-ui）", () => {
  assert.equal(termsLine(sub()), "随时可以取消：取消后仍可用到 2026-11-11，不再续费；本期已付的费用不退。");
  assert.equal(termsLine(sub({ interval: "year" })), "随时可以取消：取消后仍可用到 2026-11-11，不再续费；已付的年费不按月退。");
  assert.match(termsLine(sub({ channel: "offline", paymentMethod: { kind: "bank_transfer" } }))!, /对公转账不会自动续费/);
  // 免费版：卡片那一句已经说了「免费，不需要付款方式」，不再重复
  assert.equal(termsLine(sub({ plan: "free", channel: "none", interval: "none", price: null, periodEnd: null })), null);
  assert.match(termsLine(sub({ plan: "enterprise", channel: "offline" }))!, /合同套餐/);
  // 代码复核 7：不能自助取消的（平台管理员手动设的付费套餐）不写「随时可以取消」
  assert.equal(termsLine(sub({ channel: "none" })), null);
  for (const s of [sub({ status: "canceled", cancelAt: NOV11 }), sub({ status: "trialing", trialEndsAt: NOW + 5 * DAY }), sub({ plan: "internal" })]) assert.equal(termsLine(s), null, s.status + s.plan);
  assert.match(text(render(overview(sub()))), /随时可以取消：取消后仍可用到/);
  // 升级对话框底部：跟着按月 / 按年切换
  assert.equal(cancelPolicy("month"), "随时可以取消，用到本期结束、不再续费；已付的不退 · 积分用完不会自动扣费");
  assert.equal(cancelPolicy("year"), "随时可以取消，用到这一年结束、不再续费；已付年费不按月退 · 积分用完不会自动扣费");
});

test("会不会超：预计句三态 + 数据少时注明；按来源拆开最多 4 行、其余合一行", () => {
  // 结论而不是数字：够用写周期结束时还剩多少；会超写几天后用完、还差多少
  assert.deepEqual(forecastView(fc(), NOW), { tone: "neutral", text: "按近 7 天的用法，本周期预计用约 28,000 积分，到 2026-11-11 周期结束还剩约 12,000。" });
  const out = forecastView(fc({ projected: 52_345 * M, runOutAt: NOV11 - 8 * DAY }), NOW)!;
  assert.equal(out.tone, "warn");
  assert.equal(out.text, "按近 7 天的用法，积分约 14 天后（2026-11-03）用完，比周期结束早 8 天；要用到 2026-11-11 还差约 12,000 积分。");
  assert.match(forecastView(fc({ projected: 52_345 * M, runOutAt: NOW + 3 * 3_600_000 }), NOW)!.text, /积分约 1 天内/);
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
  // 按来源写占预计的比例（不写积分数：避免与「用量」页的已用数、标题的总数对不上）；执行服务不带「（分钟）」
  assert.match(text(html), /conversation 29%/);
  assert.match(text(render(overview(sub(), { forecast: fc({ bySource: [{ key: "sandbox", label: "执行服务（分钟）", used: 1, projected: 1000 * M }] }) }))), /执行服务 100%/);
  assert.match(text(html), /本周期预计/);
  const warn = render(overview(sub(), { forecast: fc({ runOutAt: NOV11 - 8 * DAY }) }));
  assert.match(warn, /data-forecast-tone="warn"/);
  // 会超时：点名主要来源，给能点的下一步
  assert.match(text(warn), /主要用在「会话」（占 71%）/);
  assert.match(warn, /data-forecast-buy/);
  assert.match(warn, /data-forecast-usage/);
  // 积分怎么算：收进可展开的说明，不挡在余额和预计之间
  assert.match(warn, /<details[^>]*data-billing-credits-how/);
});

test("超了会怎样：「积分用完后」四行常驻；用完时高亮；免费版不写买积分；不计费不显示", () => {
  const r = whenOutRows(sub(), bal());
  assert.match(r.pause, /用 Kumi 模型回答的新问题/);
  assert.match(r.pause, /执行服务/);
  // 代码复核 4：只有用 Kumi 模型的自动化与「请 Agent 分析」会暂停（自带 Key 的照跑）
  assert.match(r.pause, /用 Kumi 模型的按时间自动化/);
  assert.match(r.keep, /自带 API Key 的对话/);
  assert.match(r.keep, /自动规则的检查与通知/);
  assert.match(r.nofee, /没有超额费用/);
  assert.match(r.nofee, /最多 4,000 积分/);
  assert.match(r.nofee, /到新周期一笔勾销/);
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
  assert.match(text(now), /积分已用完 · 2026-11-11 自动恢复/);
  assert.match(text(now), /按近 7 天的用法，要用到 2026-11-11 还需要约 18,000 积分/);
  assert.match(now, /data-when-out-buy/);
  const internal = render(overview(sub({ plan: "internal", entitlements: planDef("internal").entitlements, price: null }), { forecast: null }));
  assert.doesNotMatch(internal, /when-out|本周期预计|data-billing-includes/);
});

test("借用的积分：不另收费，本周期内买积分先抵掉、新周期清零（不再说「之后从积分里补上」）", () => {
  const html = text(render(overview(sub(), { balance: bal({ included: -120, purchased: 1000, available: 880 }) })));
  assert.match(html, /借用了 120 积分写完，不另收费：本周期内买的积分会先抵掉这部分，到新周期一笔勾销/);
  assert.doesNotMatch(html, /已从现在的积分里补上/);
  const out = notificationText({ kind: "billing", data: { event: "credits_out" } } as never);
  assert.doesNotMatch(out, /之后发放或购买的积分会先补上/);
  assert.match(out, /借用的部分不另收费/);
});

test("用量页预计句、输入框提示、铃铛的预计用完提醒与去处", () => {
  const base = { balance: { used: 10_000 * M, total: 40_000 * M, unlimited: false, periodStart: START, periodEnd: NOV11 }, runOutAt: null };
  assert.equal(usageForecast({ ...base, forecast: fc() }, NOW), "按近 7 天的用法，本周期预计用约 28,000 积分，到 2026-11-11 周期结束还剩约 12,000。");
  assert.match(usageForecast({ ...base, runOutAt: NOV11 - 8 * DAY, forecast: fc({ projected: 52_345 * M, runOutAt: NOV11 - 8 * DAY }) }, NOW), /^按近 7 天的用法，积分约 14 天后（2026-11-03）用完/);
  assert.equal(usageForecast({ balance: { ...base.balance, used: 40_000 * M }, runOutAt: NOW, forecast: fc({ available: 0, runOutAt: NOW }) }), "本月积分已用完");

  assert.equal(creditsOutText(NOV11), "本周期积分已用完，Kumi 模型暂停接新问题，2026-11-11 恢复；看板、数据和自带 API Key 的对话照常。");
  assert.equal(creditsOutText(null), "本周期积分已用完，Kumi 模型暂停接新问题；看板、数据和自带 API Key 的对话照常。");
  // 窄屏：文字占满一行，按钮换到下一行（不把文字挤成一列）
  assert.match(renderToStaticMarkup(h(CreditsBar, { owner: false, resetsAt: NOV11 })), /basis-full/);

  const owner = { kind: "billing", assetId: null, assetAvailable: false, data: { event: "credits_forecast", runOutAt: NOV11 - 8 * DAY, periodEnd: NOV11, source: "rule" } } as never;
  assert.equal(notificationText(owner), "按现在的用法，本周期积分约 2026-11-03 用完（周期到 2026-11-11）。用得最多的是「自动规则」");
  assert.deepEqual(notificationTarget(owner), { name: "settings", tab: "billing" });
  const editor = { kind: "billing", assetId: null, assetAvailable: false, data: { event: "credits_forecast", runOutAt: NOV11 - 8 * DAY, periodEnd: NOV11, source: "rule", to: "usage" } } as never;
  assert.deepEqual(notificationTarget(editor), { name: "settings", tab: "usage" });
  // 编辑者：说他能做什么
  assert.equal(notificationText(editor), "按现在的用法，本周期积分约 2026-11-03 用完（周期到 2026-11-11），用得最多的是「自动规则」。可以调低自动规则或 Agent 的用量；要加积分请找所有者");
});
