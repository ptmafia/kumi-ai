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
import { Facts } from "../src/features/billing/Facts.tsx";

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
  // 设计复核 / 代码复核 I4：合同套餐逾期时不能自助取消（欠款按合同）
  assert.equal(canCancel(sub({ plan: "enterprise", status: "past_due", channel: "offline", pastDueSince: NOW })), false);
  assert.equal(canCancel(sub({ plan: "agency_client", status: "past_due", channel: "offline", pastDueSince: NOW })), false);
  assert.equal(termsLine(pd), "不想继续用了也可以取消订阅：立即改为免费版，之后不会再扣款，数据都保留。");
  const html = render(pd);
  assert.match(html, /data-billing-cancel/);
  assert.match(text(html), /不想继续用了也可以取消订阅/);
});

test("取消确认框按四问写：逾期（银行卡、已暂停）、逾期（对公转账）、正常（按月 / 按年）", () => {
  const labels = (f: ReturnType<typeof cancelFacts>) => f.rows.map((r) => r.label);
  // 设计复核 I5：已暂停时「Kumi 模型」单独一行放最前；I1：本期剩下的套餐积分用到哪天写清楚；I3：关闭按钮不写双重否定
  const pd = cancelFacts(sub({ status: "past_due", pastDueSince: NOW - 15 * DAY }), { now: NOW, balance: { included: 40_000, periodEnd: NOV16 } });
  assert.equal(pd.title, "取消订阅，现在改为免费版？");
  assert.deepEqual(labels(pd), ["Kumi 模型", "什么时候生效", "费用", "积分", "哪些会变", "能不能撤回"]);
  assert.equal(pd.rows[0]!.text, "现在因逾期暂停；确认后立即恢复，按免费版的额度使用。");
  assert.equal(pd.rows[1]!.text, "现在。确认后立即改为免费版。");
  assert.equal(pd.rows[2]!.text, "之后不会再从你的银行卡扣款，没扣成功的那笔也不会再自动扣（它会留在账单里，显示「待付款」）；之前已付的不退。");
  assert.match(pd.rows[3]!.text, /这个周期剩下的 40,000 积分可以用到 2026-11-16，之后每月 500 积分/);
  assert.match(pd.rows[4]!.text, /1 位编辑者、每月 500 积分、只能用经济档模型/);
  assert.equal(pd.rows[5]!.text, "这一步立即生效，不能撤回；之后想继续用专业版，随时可以重新升级，数据都在。");
  assert.equal(pd.confirm, "取消订阅并改为免费版");
  assert.equal(pd.keep, "保留专业版");
  assert.equal(pd.success, "已取消订阅，现在是免费版");
  // 逾期不满 14 天：不提暂停
  const early = cancelFacts(sub({ status: "past_due", pastDueSince: NOW - 2 * DAY }), { now: NOW });
  assert.deepEqual(labels(early), ["什么时候生效", "费用", "哪些会变", "能不能撤回"]);
  const off = cancelFacts(sub({ status: "past_due", channel: "offline", pastDueSince: NOW - DAY }), { now: NOW });
  assert.equal(off.rows[1]!.text, "之后不用再付款，未付的付款通知书作废；之前已付的不退。");
  const m = cancelFacts(sub(), { now: NOW });
  assert.equal(m.title, "取消订阅？");
  assert.equal(m.rows[0]!.text, "2026-11-16 前照常使用专业版，之后改为免费版。");
  assert.equal(m.rows[1]!.text, "不再续费；本期已付的不退。");
  assert.equal(m.keep, "保留专业版");
  assert.doesNotMatch(m.rows[2]!.text, /这个周期剩下的/, "期末取消时不写（到期才转免费版，周期跟着结束）");
  assert.equal(m.rows[3]!.text, "2026-11-16 前可以在这里恢复订阅。");
  assert.equal(cancelFacts(sub({ interval: "year" }), { now: NOW }).rows[1]!.text, "不再续费；已付的年费不按月退。");
});

// ---------------------------------------------------------------- 减少额外席位

test("席位块：可以减时给「减少席位」；都有人在用时写先改角色；对公转账联系我们", () => {
  assert.deepEqual(seatReduce(sub()), { kind: "can", min: 5, max: 6, included: 5 });
  const html = render(sub());
  assert.match(html, /data-seat-reduce/);
  // 设计复核 I7：多少钱、哪天、退不退、能减几个一眼看到
  assert.match(text(html), /可以减掉 2 个空着的额外席位，每月省 \$70：\s*2026-11-16\s*起生效，本期不退。/);
  assert.match(text(render(sub({ interval: "year", price: { currency: "USD", base: 502_800, extraSeat: 42_000 } }))), /可以减掉 2 个空着的额外席位，每年省 \$840：/);
  assert.match(text(render(sub({ editors: 6 }))), /可以减掉 1 个空着的额外席位，每月省 \$35：/);
  assert.doesNotMatch(text(html), /联系我们/);
  // 编辑者 6 位：最少 6
  assert.deepEqual(seatReduce(sub({ editors: 6 })), { kind: "can", min: 6, max: 6, included: 5 });
  // 都有人在用
  const full = sub({ editors: 7 });
  assert.deepEqual(seatReduce(full), { kind: "full" });
  const fh = render(full);
  assert.doesNotMatch(fh, /data-seat-reduce=/);
  assert.match(text(fh), /额外席位都有人在用。要减少，先到「成员」页，把不需要搭建内容的人改为「成员」或「查看者」角色（不占席位），再回来减少。/);
  assert.match(fh, /data-seat-full-members/);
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
  // 代码复核 I1：已安排减少后又安排了改套餐——仍显示安排，但不给撤回，写清原因
  const both = sub({ seatsNext: 5, scheduled: { plan: "starter", interval: "month", at: NOV16 } });
  assert.deepEqual(seatReduce(both), { kind: "pending", next: 5, at: NOV16, canUndo: false });
  const bh = render(both);
  assert.match(bh, /data-seat-pending/);
  assert.doesNotMatch(bh, /data-seat-undo/);
  assert.match(text(bh), /已安排 2026-11-16 改为入门版：席位要等那之后再调。/);
  assert.match(text(render(sch)), /已安排 2026-11-16 改为入门版：席位要等那之后再调。/);
});

test("减少确认框：步进器、最少说明、四问（日期、下期金额、少多少、不退、可撤回）", () => {
  const f = seatReduceFacts(sub(), 5);
  // 设计复核 C1：安排之后编辑者就以下期席位为上限（服务端 checkEditorSeat），不写「在那之前 7 个席位照常可用」；I6：两个确认框的标签一致
  assert.deepEqual(f.rows.map((r) => r.label), ["什么时候生效", "费用", "哪些会变", "能不能撤回"]);
  assert.equal(f.rows[0]!.text, "2026-11-16（下个计费周期）起减到 5 个。");
  assert.equal(f.rows[1]!.text, "从 2026-11-16 起每月共付 $499（不含税），比现在少 $70；本期已付的不退。");
  assert.equal(f.rows[2]!.text, "现有 4 位编辑者都不受影响。从现在起编辑者最多 5 位（还能再加 1 位）；要更多，先撤回减少。");
  assert.equal(seatReduceFacts(sub({ editors: 5 }), 5).rows[2]!.text, "现有 5 位编辑者都不受影响。从现在起编辑者最多 5 位，不能再加；要加，先撤回减少。");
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
  assert.deepEqual(seatReduce(p), { kind: "pending", next: 5, at: NOV16, canUndo: true });
  assert.equal(seatPendingLine(p), "已安排 2026-11-16 起减到 5 个席位，之后每月少付 $70；本期已付的不退。现有编辑者照常使用，在那之前最多还能再加 1 位。");
  assert.equal(seatPendingLine(sub({ seatsNext: 5, editors: 5 })), "已安排 2026-11-16 起减到 5 个席位，之后每月少付 $70；本期已付的不退。现有编辑者照常使用；在那之前要再加编辑者，先撤回减少。");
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

test("设计复核 I4：逾期的当前套餐卡写出哪天暂停、哪天改为免费版", () => {
  const pdDay = new Date(2026, 9, 18, 10, 0, 0).getTime();
  assert.equal(planCard(sub({ status: "past_due", pastDueSince: pdDay }), { now: NOW }).line, "续费扣款没有成功：请更新付款方式。2026-11-01 起 Kumi 模型会暂停，2026-11-17 起改为免费版。");
  assert.equal(planCard(sub({ status: "past_due", pastDueSince: pdDay - 16 * DAY }), { now: NOW }).line, "续费扣款没有成功：请更新付款方式。Kumi 模型已因逾期暂停，2026-11-01 起改为免费版。");
  assert.match(planCard(sub({ status: "past_due", channel: "offline", pastDueSince: pdDay }), { now: NOW }).line, /还没有收到付款：请按付款通知书尽快付款。2026-11-01 起 Kumi 模型会暂停，2026-11-17 起改为免费版。/);
});

test("设计复核第 2 轮：取消后那张没扣成功的账单写清状态；本期积分单列一行；已安排减少时不写空着几个", () => {
  const pd = cancelFacts(sub({ status: "past_due", pastDueSince: NOW - 2 * DAY }), { now: NOW, balance: { included: 40_000, periodEnd: NOV16 }, unpaid: { total: 56_900, currency: "USD" } });
  assert.deepEqual(pd.rows.map((r) => r.label), ["什么时候生效", "费用", "积分", "哪些会变", "能不能撤回"]);
  assert.equal(pd.rows[1]!.text, "之后不会再从你的银行卡扣款，没扣成功的那笔 $569 也不会再自动扣（它会留在账单里，显示「待付款」）；之前已付的不退。");
  assert.equal(pd.rows[2]!.text, "这个周期剩下的 40,000 积分可以用到 2026-11-16，之后每月 500 积分；已经买的积分 12 个月内仍可使用。");
  assert.doesNotMatch(pd.rows[3]!.text, /积分 12 个月|剩下的/);
  // 账单列表：订阅已经不在了的那张「待付款」银行卡账单，状态下面写一句
  const free = sub({ plan: "free", status: "active", channel: "none", interval: "none", price: null, periodEnd: null, seats: 1, editors: 1, planSeatsIncluded: 1 });
  const inv = { id: "i1", number: "KM-1", kind: "subscription", channel: "stripe", status: "open", currency: "USD", subtotal: 56_900, tax: 0, total: 56_900, lines: [], applies: { type: "none" }, reference: null, dueAt: null, paidAt: null, hostedUrl: null, taxInvoice: null, note: null, createdAt: NOW } as any;
  const html = renderToStaticMarkup(h(BillingSections, { overview: { ...overview(free), invoices: [inv] }, now: NOW, h: handlers }));
  assert.match(text(html), /待付款 订阅已取消，不会再自动扣款/);
  // 订阅还在（逾期中）时不写这句
  assert.doesNotMatch(text(renderToStaticMarkup(h(BillingSections, { overview: { ...overview(sub({ status: "past_due", pastDueSince: NOW })), invoices: [inv] }, now: NOW, h: handlers }))), /订阅已取消，不会再自动扣款/);
  // 已安排减少：席位总数那一句不写「现在有 3 个空着」（和「最多还能再加 1 位」打架）
  assert.doesNotMatch(text(render(sub({ seatsNext: 5 }))), /空着/);
  // 日期不断行：确认框里的日期包在 nowrap 里
  assert.match(renderToStaticMarkup(h(Facts, { rows: pd.rows })), /<span class="whitespace-nowrap">2026-11-16<\/span>/);
});
