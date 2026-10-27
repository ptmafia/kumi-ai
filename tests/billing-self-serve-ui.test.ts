// B2 计费自助（docs/superpowers/specs/2026-10-26-b2-design.md）的界面：逾期时能取消（条款行、按钮、确认框四问），
// 编辑者席位一块的减少入口（可以减 / 都有人在用 / 已安排 / 已安排改套餐 / 对公转账）、减少确认框、下期金额。静态渲染，同 billing-transparency-ui。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { planDef } from "../shared/billing/plans.ts";
import type { BalanceView, PlanId, SubscriptionView } from "../shared/billing/types.ts";
import type { BillingOverview } from "../src/features/billing/api.ts";
import { canCancel, cancelFacts, chargeBreakdown, heroPrice, nextCharge, planCard, seatPendingLine, seatReduce, seatReduceFacts, termsLine } from "../src/features/billing/billingCopy.ts";
import { BillingSections } from "../src/features/billing/BillingPage.tsx";
import { SeatReduceBody } from "../src/features/billing/SeatReduceDialog.tsx";

const DAY = 86_400_000;
const NOW = new Date(2026, 9, 20, 10, 0, 0).getTime();
const START = new Date(2026, 9, 16, 10, 0, 0).getTime();
const NOV16 = new Date(2026, 10, 16, 10, 0, 0).getTime();

function sub(o: Partial<SubscriptionView> = {}): SubscriptionView {
  const plan = (o.plan ?? "pro") as PlanId;
  return {
    plan, planVersion: "2026-10", status: "active", interval: "month", currency: "USD", seats: 7, editors: 4,
    periodStart: START, periodEnd: NOV16, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "stripe",
    paymentMethod: { brand: "visa", last4: "4242" }, billingDetails: null, pastDueSince: null, overQuota: [],
    price: { currency: "USD", base: 49_900, extraSeat: 3_500 }, entitlements: planDef(plan).entitlements, planSeatsIncluded: 5, seatsNext: null, ...o,
  };
}
const bal = (): BalanceView => ({ periodStart: START, periodEnd: NOV16, monthly: 40_000, included: 30_000, purchased: 0, available: 30_000, overdraftLimit: 4_000, usedThisPeriod: 10_000, paused: null });
const overview = (s: SubscriptionView): BillingOverview => ({ subscription: s, balance: bal(), invoices: [], plans: [], packs: [], currency: "USD", currencies: ["USD"], testMode: false, salesEmail: "sales@example.com", forecast: null });
const noop = () => {};
const handlers = { primary: noop, cancel: noop, buyCredits: noop, manageMembers: noop, openPortal: noop, editDetails: noop, viewInvoice: noop, reduceSeats: noop, undoSeatReduction: noop };
const render = (s: SubscriptionView) => renderToStaticMarkup(h(BillingSections, { overview: overview(s), now: NOW, h: handlers }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

// ---------------------------------------------------------------- 逾期时取消

test("逾期（银行卡 / 对公转账）能取消：按钮、条款行；试用、免费、已取消不能", () => {
  const pd = sub({ status: "past_due", pastDueSince: NOW - 2 * DAY });
  assert.equal(canCancel(pd), true);
  assert.equal(canCancel(sub({ status: "past_due", channel: "offline", paymentMethod: { kind: "bank_transfer" } })), true);
  assert.equal(canCancel(sub({ status: "canceled", cancelAt: NOV16 })), false);
  assert.equal(canCancel(sub({ status: "trialing" })), false);
  assert.equal(canCancel(sub({ plan: "free", channel: "none", price: null, periodEnd: null })), false);
  assert.equal(termsLine(pd), "不想继续用了也可以取消订阅：立即改为免费版，之后不会再扣款，数据都保留。");
  const html = render(pd);
  assert.match(html, /data-billing-cancel/);
  assert.match(text(html), /不想继续用了也可以取消订阅/);
});

test("取消确认框按四问写：逾期（银行卡、已暂停）、逾期（对公转账）、正常（按月 / 按年）", () => {
  const labels = (f: ReturnType<typeof cancelFacts>) => f.rows.map((r) => r.label);
  const pd = cancelFacts(sub({ status: "past_due", pastDueSince: NOW - 15 * DAY }), { now: NOW });
  assert.equal(pd.title, "取消订阅，现在改为免费版？");
  assert.deepEqual(labels(pd), ["什么时候生效", "钱", "哪些会变", "能不能撤回"]);
  assert.equal(pd.rows[0]!.text, "现在。确认后立即改为免费版。");
  assert.equal(pd.rows[1]!.text, "之后不会再从你的银行卡扣款，这期没扣成功的那笔也不会再自动扣；之前已付的不退。");
  assert.match(pd.rows[2]!.text, /1 位编辑者、每月 500 积分、只能用经济档模型/);
  assert.match(pd.rows[2]!.text, /Kumi 模型现在因逾期暂停，改为免费版后按免费版的额度恢复。/);
  assert.equal(pd.rows[3]!.text, "这一步立即生效，不能撤回；之后想继续用专业版，随时可以重新升级，数据都在。");
  assert.equal(pd.confirm, "取消订阅并改为免费版");
  assert.equal(pd.success, "已取消订阅，现在是免费版");
  // 逾期不满 14 天：不提暂停
  assert.doesNotMatch(cancelFacts(sub({ status: "past_due", pastDueSince: NOW - 2 * DAY }), { now: NOW }).rows[2]!.text, /暂停/);
  const off = cancelFacts(sub({ status: "past_due", channel: "offline", pastDueSince: NOW - DAY }), { now: NOW });
  assert.equal(off.rows[1]!.text, "之后不用再付款，未付的付款通知书作废；之前已付的不退。");
  const m = cancelFacts(sub(), { now: NOW });
  assert.equal(m.title, "取消订阅？");
  assert.equal(m.rows[0]!.text, "2026-11-16 前照常使用专业版，之后改为免费版。");
  assert.equal(m.rows[1]!.text, "不再续费；本期已付的不退。");
  assert.equal(m.rows[3]!.text, "2026-11-16 前可以在这里恢复订阅。");
  assert.equal(cancelFacts(sub({ interval: "year" }), { now: NOW }).rows[1]!.text, "不再续费；已付的年费不按月退。");
});

// ---------------------------------------------------------------- 减少额外席位

test("席位块：可以减时给「减少席位」；都有人在用时写先改角色；对公转账联系我们", () => {
  assert.deepEqual(seatReduce(sub()), { kind: "can", min: 5, max: 6, included: 5 });
  const html = render(sub());
  assert.match(html, /data-seat-reduce/);
  assert.match(text(html), /空着的额外席位也按月收费，可以减少：下个周期起生效。/);
  assert.doesNotMatch(text(html), /联系我们/);
  // 编辑者 6 位：最少 6
  assert.deepEqual(seatReduce(sub({ editors: 6 })), { kind: "can", min: 6, max: 6, included: 5 });
  // 都有人在用
  const full = sub({ editors: 7 });
  assert.deepEqual(seatReduce(full), { kind: "full" });
  const fh = render(full);
  assert.doesNotMatch(fh, /data-seat-reduce=/);
  assert.match(text(fh), /额外席位都有人在用。要减少，先在「成员」把不需要搭建的人改为成员或查看者（不占席位），再回来减少。/);
  // 没有额外席位
  assert.deepEqual(seatReduce(sub({ seats: 5 })), { kind: "none" });
  // 对公转账
  assert.deepEqual(seatReduce(sub({ channel: "offline", paymentMethod: { kind: "bank_transfer" } })), { kind: "contact" });
  assert.match(text(render(sub({ channel: "offline", paymentMethod: { kind: "bank_transfer" } }))), /要减少额外席位：\s*联系我们/);
  // 逾期、已取消：不给入口
  assert.deepEqual(seatReduce(sub({ status: "past_due", pastDueSince: NOW })), { kind: "none" });
  assert.deepEqual(seatReduce(sub({ status: "canceled", cancelAt: NOV16 })), { kind: "none" });
  // 已安排改套餐
  const sch = sub({ scheduled: { plan: "starter", interval: "month", at: NOV16 } });
  assert.deepEqual(seatReduce(sch), { kind: "scheduled", at: NOV16, plan: "starter" });
  assert.match(text(render(sch)), /已安排 2026-11-16 改为入门版：席位要等那之后再调。/);
});

test("减少确认框：步进器、最少说明、四问（日期、下期金额、少多少、不退、可撤回）", () => {
  const f = seatReduceFacts(sub(), 5);
  assert.deepEqual(f.rows.map((r) => r.label), ["什么时候生效", "钱", "会停什么", "能不能撤回"]);
  assert.equal(f.rows[0]!.text, "2026-11-16（下个计费周期）起减到 5 个；在那之前 7 个席位照常可用。");
  assert.equal(f.rows[1]!.text, "从 2026-11-16 起每月共付 $499（不含税），比现在少 $70；本期已付的不退。");
  assert.equal(f.rows[2]!.text, "不停任何功能，现有 4 位编辑者都不受影响；之后最多 5 位编辑者，要再加需要重新增加席位。");
  assert.equal(f.rows[3]!.text, "2026-11-16 前可以在「套餐与账单」撤回，席位保持 7 个、照原价续费。");
  assert.equal(f.min, "最少 5 个：套餐含 5 个编辑者席位，这部分不能减。");
  assert.equal(seatReduceFacts(sub({ editors: 6 }), 6).min, "最少 6 个：套餐含 5 个，现在有 6 位编辑者（含所有者）占着席位。要减得更多，先在「成员」把不需要搭建的人改为成员或查看者。");
  assert.match(seatReduceFacts(sub({ interval: "year", price: { currency: "USD", base: 502_800, extraSeat: 42_000 } }), 5).rows[1]!.text, /每年共付 \$5,028（不含税），比现在少 \$840/);
  const html = renderToStaticMarkup(h(SeatReduceBody, { sub: sub(), n: 5, setN: noop, onManageMembers: noop }));
  // 到边界用 aria-disabled（不用 disabled）：键盘按到边界时焦点留在按钮上，不掉到对话框外
  assert.match(html, /aria-label="减少一个"[^>]*aria-disabled="true"/);
  assert.doesNotMatch(html, /aria-label="减少一个"[^>]* disabled=""/);
  assert.match(html, /aria-label="增加一个"[^>]*aria-disabled="false"/);
  assert.match(html, /aria-label="增加一个"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(text(html), /下个周期起的席位数/);
  assert.match(text(html), /从 2026-11-16 起每月共付 \$499/);
});

test("已安排减少：席位块提示与撤回；下次付款按下期席位；拆分写本期与之后", () => {
  const p = sub({ seatsNext: 5 });
  assert.deepEqual(seatReduce(p), { kind: "pending", next: 5, at: NOV16 });
  assert.equal(seatPendingLine(p), "已安排 2026-11-16 起减到 5 个席位，之后每月少付 $70。在那之前 7 个席位照常可用；本期已付的不退。");
  const html = render(p);
  assert.match(html, /data-seat-pending/);
  assert.match(html, /data-seat-undo/);
  assert.equal(nextCharge(p)!.total, 49_900);
  assert.match(planCard(p, { now: NOW }).line, /下次付款 2026-11-16 · \$499（不含税）/);
  assert.equal(chargeBreakdown(p), "本期 $569；2026-11-16 起去掉 2 个额外席位，每月 $499");
  assert.equal(heroPrice(p), "$569 / 月", "标题旁是本期的价格");
  // 已取消时不提安排（不再续费）
  assert.equal(seatPendingLine(sub({ seatsNext: 5, status: "canceled", cancelAt: NOV16 })), null);
});
