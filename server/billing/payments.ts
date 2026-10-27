// 所有者的付款操作（计划 B5；设计 6.1、6.3–6.5）：Stripe 结账（订阅 / 积分包）、改套餐、取消 / 恢复、加席位（先预览按比例金额）、
// Customer Portal、「套餐与账单」的总览。
import type { Locale } from "../../shared/i18n/index.ts";
import { publicPlans } from "../../shared/billing/plans.ts";
import { planFrom } from "../../shared/billing/catalog.ts";
import type { BalanceView, CreditForecast, Currency, Interval, PlanId, SubscriptionView } from "../../shared/billing/types.ts";
import { log } from "../log.ts";
import { audit, fail, transaction, type Context } from "../store.ts";
import { lockTree } from "../assets/paths.ts";
import { creditPacks, loadCatalog, planAt } from "./catalog.ts";
import { stripeChannel } from "./channels/index.ts";
import { billingNow } from "./clock.ts";
import { balanceView } from "./credits.ts";
import { creditForecast } from "./usage.ts";
import { recentInvoices, type InvoiceView } from "./invoices.ts";
import { changeTiming, requireBillingOwner, subscriptionView, syncStripeSubscription, toFree, updateSubscription } from "./lifecycle.ts";
import { defaultCurrency } from "./defaults.ts";
import { stripeMode } from "./stripe-config.ts";
import { editorCount, planOfRow, subscriptionOf, type SubscriptionRow } from "./subscriptions.ts";
import { ApiError } from "../store.ts";

const STRIPE_CURRENCIES: Currency[] = ["USD", "JPY"];
const SELF_SERVE: PlanId[] = ["starter", "pro"];
/** 合同套餐：续约与取消按合同（逾期时不能自助取消） */
const CONTRACT: PlanId[] = ["enterprise", "agency_client"];

/** 这次结账用的币种：付过款（有 Stripe 客户）后固定；否则用请求里的、或按界面语言默认（日文 → 日元，其他 → 美元） */
function checkoutCurrency(sub: SubscriptionRow, requested: Currency | undefined, locale: Locale): Currency {
  if (sub.customerRef) {
    if (requested && requested !== sub.currency) fail(400, "付过款后币种不能更改（当前为 {currency}）", { currency: sub.currency });
    return sub.currency as Currency;
  }
  const c = requested ?? (STRIPE_CURRENCIES.includes(sub.currency as Currency) ? (sub.currency as Currency) : defaultCurrency(locale));
  if (!STRIPE_CURRENCIES.includes(c)) fail(400, "银行卡付款只支持美元或日元");
  return c;
}

/** 已经有在用的 Stripe 订阅（要改套餐走 /billing/change） */
const hasLiveStripe = (sub: SubscriptionRow) => sub.channel === "stripe" && !!sub.subscriptionRef && ["active", "past_due", "canceled"].includes(sub.status);

/** POST /api/billing/checkout：Stripe Checkout（打桩时是 Kumi 的假结账页）。席位 = max(套餐包含, 当前编辑者人数) */
export async function checkoutSubscription(ctx: Context, b: { plan: PlanId; interval: Interval; currency?: Currency }, o: { locale: Locale; returnUrl: string }): Promise<{ url: string }> {
  requireBillingOwner(ctx);
  if (!SELF_SERVE.includes(b.plan)) fail(400, "这个套餐不能自助购买：企业版请联系我们");
  if (b.interval !== "month" && b.interval !== "year") fail(400, "付款周期只能是按月或按年");
  const sub = await subscriptionOf(ctx.workspaceId);
  if (hasLiveStripe(sub)) fail(409, "已经有付费订阅：请用「更改套餐」");
  if (sub.channel === "offline" && ["active", "past_due"].includes(sub.status)) fail(409, "当前订阅通过线下付款，要更改请联系我们");
  const currency = checkoutCurrency(sub, b.currency, o.locale);
  const def = await planAt(b.plan);
  if (!def.prices[currency]?.[b.interval]) fail(400, "这个套餐没有 {currency} 的价格", { currency });
  const included = def.entitlements.editorSeatsIncluded ?? 0;
  const seats = Math.max(included, await editorCount(ctx.workspaceId));
  return stripeChannel().checkout({ workspaceId: ctx.workspaceId, kind: "subscription", plan: b.plan, interval: b.interval, seats, currency, returnUrl: o.returnUrl });
}

/** POST /api/billing/credits/checkout：积分包一次性付款（免费版不能买，先升级） */
export async function checkoutCredits(ctx: Context, b: { pack: string }, o: { locale: Locale; returnUrl: string }): Promise<{ url: string }> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  if (planOfRow(sub) === "free") fail(402, "免费版不能购买积分：请先升级套餐", undefined, { code: "plan_required", details: { current: "free", plan: "starter" } });
  const currency = checkoutCurrency(sub, undefined, o.locale);
  const pack = (await creditPacks(currency)).find((p) => p.id === b.pack);
  if (!pack) fail(400, "没有这个积分包，请刷新后重试");
  return stripeChannel().checkout({ workspaceId: ctx.workspaceId, kind: "credits", pack: pack!.id, currency, returnUrl: o.returnUrl });
}

async function requireStripeSub(ctx: Context): Promise<SubscriptionRow> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  if (!hasLiveStripe(sub)) {
    if (sub.channel === "offline") fail(400, "线下付款的订阅请联系我们更改");
    fail(400, "还没有银行卡付款的订阅：请先选择套餐付款");
  }
  return sub;
}

/** 改完 Stripe 后回读订阅对象落库（与 webhook 同一个函数；打桩时 webhook 已经同步落过，这里什么都不变） */
async function resync(sub: SubscriptionRow, by: string): Promise<void> {
  const remote = await stripeChannel().retrieveSubscription(sub.subscriptionRef!);
  if (remote) await syncStripeSubscription(remote, billingNow(), { by });
}

/** POST /api/billing/change：升级立即（按比例补差价、补积分），降级期末（写 scheduled） */
export async function changeSubscriptionPlan(ctx: Context, b: { plan: PlanId; interval: Interval }): Promise<{ when: "now" | "period_end"; at: number }> {
  const sub = await requireStripeSub(ctx);
  if (sub.status === "canceled") fail(409, "订阅已取消：先恢复订阅再更改套餐");
  if (sub.status !== "active") fail(409, "付款逾期中：请先更新付款方式");
  if (!SELF_SERVE.includes(b.plan)) fail(400, "这个套餐不能自助购买：企业版请联系我们");
  if (b.interval !== "month" && b.interval !== "year") fail(400, "付款周期只能是按月或按年");
  const def = await planAt(b.plan);
  if (!def.prices[sub.currency as Currency]?.[b.interval]) fail(400, "这个套餐没有 {currency} 的价格", { currency: sub.currency });
  const when = changeTiming({ plan: planOfRow(sub), interval: sub.interval as Interval }, b);
  if (when === "same") fail(400, "已经是这个套餐");
  const now = billingNow();
  if (when === "now") {
    await stripeChannel().changePlan(sub, b, "now");
    await resync(sub, ctx.userId);
    return { when, at: now };
  }
  const at = Number(sub.periodEnd) || now;
  await stripeChannel().changePlan(sub, b, "period_end");
  const fresh = await subscriptionOf(ctx.workspaceId);
  if (!(await updateSubscription(fresh, { scheduled: JSON.stringify({ plan: b.plan, interval: b.interval, at }) }, now))) fail(409, "订阅刚刚有变化，请刷新后重试");
  await audit(ctx, "billing.plan.schedule", ctx.workspaceId, { from: sub.plan, to: b.plan, interval: b.interval, at });
  return { when, at };
}

/**
 * POST /api/billing/cancel。正常订阅：期末取消（到期前可以恢复）；线下付款的订阅只在 Kumi 里记，不再生成下一期付款通知书。
 * 付款逾期（B2）：立即转免费版、不再扣款——银行卡订阅调渠道的立即取消（与逾期 30 天自动降级同一个封装，付款平台随即停止自动扣款），
 * 线下订阅直接转免费版（未付的付款通知书作废，toFree 的现有规则）。逾期欠款不另追缴、也不另作废（docs/superpowers/specs/2026-10-26-b2-design.md 第 8 节拍板）
 */
export async function cancelSubscription(ctx: Context): Promise<{ when: "now" | "period_end"; at: number }> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  const now = billingNow();
  if (sub.status === "past_due" && (hasLiveStripe(sub) || sub.channel === "offline")) {
    // 合同套餐（企业版、客户工作空间）的欠款按合同处理，不能在这里一键作废（代码复核 I4）
    if (CONTRACT.includes(planOfRow(sub))) fail(400, "合同套餐：续约与取消按合同，请联系你的 Kumi 对接人");
    if (hasLiveStripe(sub)) await stripeChannel().cancelNow(sub);
    // 打桩时立即取消已经经 webhook 转了免费版（toFree 返回 false）：重读确认
    if (!(await toFree(ctx.workspaceId, { now, reason: "canceled_overdue", by: ctx.userId })) && planOfRow(await subscriptionOf(ctx.workspaceId)) !== "free") fail(409, "订阅刚刚有变化，请刷新后重试");
    await audit(ctx, "billing.subscription.cancel", ctx.workspaceId, { plan: sub.plan, at: now, immediate: true, pastDue: true });
    return { when: "now", at: now };
  }
  if (hasLiveStripe(sub)) {
    if (sub.status === "canceled") fail(409, "订阅已经取消了");
    await stripeChannel().cancel(sub, true);
    await resync(sub, ctx.userId);
  } else if (sub.channel === "offline" && sub.status === "active" && sub.periodEnd) {
    if (!(await updateSubscription(sub, { status: "canceled", cancelAt: Number(sub.periodEnd), scheduled: null }, now))) fail(409, "订阅刚刚有变化，请刷新后重试");
  } else fail(400, "当前套餐没有可取消的订阅");
  const at = Number(sub.periodEnd) || now;
  await audit(ctx, "billing.subscription.cancel", ctx.workspaceId, { plan: sub.plan, at: Number(sub.periodEnd) || null, immediate: false });
  return { when: "period_end", at };
}

/** POST /api/billing/renew：到期前恢复已取消的订阅 */
export async function renewSubscription(ctx: Context): Promise<void> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  if (sub.status !== "canceled") fail(409, "订阅没有取消，不需要恢复");
  if (hasLiveStripe(sub)) {
    await stripeChannel().renew(sub);
    await resync(sub, ctx.userId);
  } else if (!(await updateSubscription(sub, { status: "active", cancelAt: null }, billingNow()))) fail(409, "订阅刚刚有变化，请刷新后重试");
  await audit(ctx, "billing.subscription.renew", ctx.workspaceId, { plan: sub.plan });
}

async function seatTarget(ctx: Context, seats: number): Promise<SubscriptionRow> {
  if (!Number.isInteger(seats) || seats < 1 || seats > 1000) fail(400, "席位数要是 1 到 1000 的整数");
  const sub = await subscriptionOf(ctx.workspaceId);
  if (!hasLiveStripe(sub)) fail(400, "线下付款的订阅请联系我们增加席位");
  if (sub.status !== "active") fail(409, "订阅不是正常状态，暂时不能增加席位");
  const def = planFrom(await loadCatalog(), planOfRow(sub));
  if (!def.entitlements.extraEditors) fail(400, "当前套餐不能增加编辑者席位：请升级套餐");
  if (sub.seatsNext != null) fail(409, "已安排 {date} 起减到 {n} 个编辑者席位：要再加编辑者，先在「套餐与账单」撤回减少", { date: new Date(Number(sub.periodEnd)).toISOString().slice(0, 10), n: Number(sub.seatsNext) });
  if (seats <= (Number(sub.seats) || 0)) fail(400, "要减少席位，请在「编辑者席位」里点「减少席位」");
  return sub;
}

/** GET /api/billing/seats/preview?seats=：加到 seats 个席位，现在按比例收多少、下一期每期多少（最小货币单位） */
export async function previewSeatChange(ctx: Context, seats: number): Promise<{ seats: number; amountNow: number; amountNext: number; currency: Currency; interval: Interval }> {
  requireBillingOwner(ctx);
  const sub = await seatTarget(ctx, seats);
  // interval：席位确认框写「之后每月 / 每年」（B7）
  return { seats, ...(await stripeChannel().previewSeats(sub, seats)), interval: sub.interval as Interval };
}

/** POST /api/billing/seats：确认后立即生效（Stripe 按剩余天数收钱）；成员页随后重试原来的改角色 / 邀请 */
export async function setSubscriptionSeats(ctx: Context, seats: number): Promise<{ seats: number }> {
  requireBillingOwner(ctx);
  const sub = await seatTarget(ctx, seats);
  await stripeChannel().setSeats(sub, seats);
  await resync(sub, ctx.userId);
  const now = await subscriptionOf(ctx.workspaceId);
  return { seats: Number(now.seats) || seats };
}

// ---------------------------------------------------------------- 减少额外编辑者席位（B2）

/**
 * 减少 / 撤回前先按付款平台的订阅对象落一次库（代码复核 I3）：webhook 晚到时库里可能还是上一期，
 * 那时按旧周期安排会让本期白送或白丢席位。线下付款、没有银行卡订阅的照常报错
 */
async function freshStripeSub(ctx: Context): Promise<SubscriptionRow> {
  const sub = await subscriptionOf(ctx.workspaceId);
  if (sub.channel === "offline") fail(400, "线下付款的订阅请联系我们更改席位");
  if (!hasLiveStripe(sub)) fail(400, "还没有银行卡付款的订阅：请先选择套餐付款");
  await resync(sub, ctx.userId);
  return subscriptionOf(ctx.workspaceId);
}

/** 下个周期起的席位要满足的条件：银行卡订阅正常、没安排改套餐、≥ 套餐目录包含、≥ 编辑者人数（含待接受的编辑者邀请）、< 本期席位 */
async function reduceTarget(ctx: Context, seats: number): Promise<SubscriptionRow> {
  requireBillingOwner(ctx);
  if (!Number.isInteger(seats) || seats < 1 || seats > 1000) fail(400, "席位数要是 1 到 1000 的整数");
  const sub = await freshStripeSub(ctx);
  if (sub.status !== "active") fail(409, "订阅不是正常状态，暂时不能更改席位");
  const scheduled = sub.scheduled ? (JSON.parse(sub.scheduled) as { at: number }) : null;
  if (scheduled) fail(409, "已安排 {date} 改套餐：席位要等那之后再调", { date: new Date(scheduled.at).toISOString().slice(0, 10) });
  const current = Number(sub.seats) || 0;
  if (seats >= current) fail(400, "要减少的席位数要比现在的 {n} 个少", { n: current });
  const included = (await planAt(planOfRow(sub), sub.planVersion).catch(() => planAt(planOfRow(sub)))).entitlements.editorSeatsIncluded ?? 0;
  if (seats < included) fail(400, "套餐含 {n} 个编辑者席位，不能再少", { n: included });
  const editors = await editorCount(ctx.workspaceId);
  if (seats < editors) fail(400, "现在有 {n} 位编辑者（含所有者和待接受的编辑者邀请）占着席位：席位不能少于这个数。要减少，先把不需要搭建的人改为成员或查看者", { n: editors });
  return sub;
}

/**
 * POST /api/billing/seats/reduce：从下个周期起减到 seats 个编辑者席位（本期不退、本期席位照常可用）。
 * 再调一次可以改成别的数（仍要比本期少）；撤回用 undoSeatReduction。返回本期席位、下期席位、生效日（本期结束）
 */
export async function scheduleSeatReduction(ctx: Context, seats: number): Promise<{ seats: number; seatsNext: number | null; at: number }> {
  const sub = await reduceTarget(ctx, seats);
  await stripeChannel().scheduleSeats(sub, seats);
  await resync(sub, ctx.userId);
  // 代码复核 I2：校验人数到落库之间别人可能刚把人改成编辑者（那时还看不到 seatsNext）。落库后在工作空间锁里再数一次，
  // 之后的改角色都会看到 seatsNext；超了就把付款平台改回本期数量、撤销安排
  const editors = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    return editorCount(ctx.workspaceId);
  });
  if (editors > seats) {
    const cur = await subscriptionOf(ctx.workspaceId);
    await stripeChannel().scheduleSeats(cur, Number(cur.seats));
    await resync(cur, ctx.userId);
    fail(409, "现在有 {n} 位编辑者（含所有者和待接受的编辑者邀请）占着席位：席位不能少于这个数。要减少，先把不需要搭建的人改为成员或查看者", { n: editors });
  }
  const now = await subscriptionOf(ctx.workspaceId);
  await audit(ctx, "billing.seats.schedule", ctx.workspaceId, { from: Number(sub.seats), to: seats, at: Number(sub.periodEnd) });
  return { seats: Number(now.seats), seatsNext: now.seatsNext == null ? null : Number(now.seatsNext), at: Number(now.periodEnd) };
}

/** POST /api/billing/seats/reduce/undo：撤回已安排的减少（席位保持本期的数量、照原价续费；不按比例补钱） */
export async function undoSeatReduction(ctx: Context): Promise<{ seats: number }> {
  requireBillingOwner(ctx);
  const sub = await freshStripeSub(ctx);
  if (sub.seatsNext == null) fail(409, "没有已安排的席位减少");
  // 代码复核 I1：已安排期末改套餐时，付款平台的下一段已经按减少后的数量排好，只改眼下的订阅项会两边对不上
  if (sub.scheduled) fail(409, "已安排 {date} 改套餐：席位要等那之后再调", { date: new Date((JSON.parse(sub.scheduled) as { at: number }).at).toISOString().slice(0, 10) });
  await stripeChannel().scheduleSeats(sub, Number(sub.seats));
  await resync(sub, ctx.userId);
  await audit(ctx, "billing.seats.schedule.undo", ctx.workspaceId, { seats: Number(sub.seats), was: Number(sub.seatsNext) });
  return { seats: Number((await subscriptionOf(ctx.workspaceId)).seats) };
}

/** POST /api/billing/portal：Stripe Customer Portal（换卡、看 Stripe 发票） */
export async function openPortal(ctx: Context, returnUrl: string): Promise<{ url: string }> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  if (!sub.customerRef) fail(400, "还没有绑定银行卡：先选择套餐付款");
  return stripeChannel().portal(ctx.workspaceId, returnUrl);
}

export type BillingOverview = {
  subscription: SubscriptionView;
  balance: BalanceView | null;
  invoices: InvoiceView[];
  plans: { id: PlanId; version: string; prices: Partial<Record<Interval, { base: number; extraSeat: number | null }>>; contactSales: boolean; priceFrom: number | null; entitlements: unknown }[];
  packs: { id: string; credits: number; price: number; validDays: number }[];
  currency: Currency;
  /** 可选的币种（还没付过款的工作空间可切换；付过款后只有一个） */
  currencies: Currency[];
  /** 打桩模式（开发 / 测试）：界面可以提示「测试付款」 */
  testMode: boolean;
  /** 企业版「联系我们」的邮箱（BILLING_SALES_EMAIL；没配时 null，界面不给邮件链接）（B7） */
  salesEmail: string | null;
  /** 本周期积分预测（按来源拆开；B 定价透明）。不限额或读取失败时 null（页面不显示预测，余额照常） */
  forecast: CreditForecast | null;
};

/** GET /api/billing（所有者）：当前套餐、积分、最近账单、可升级的套餐与积分包（按当前币种的价格） */
export async function billingOverview(ctx: Context, locale: Locale, requested?: Currency): Promise<BillingOverview> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  const currencies: Currency[] = sub.customerRef ? [sub.currency as Currency] : STRIPE_CURRENCIES;
  // requested：升级对话框切换币种（还没付过款时，B7）；不在可选范围里的忽略
  const currency =
    requested && currencies.includes(requested)
      ? requested
      : currencies.includes(sub.currency as Currency)
        ? (sub.currency as Currency)
        : currencies.includes(defaultCurrency(locale))
          ? defaultCurrency(locale)
          : currencies[0]!;
  const catalog = await loadCatalog();
  let balance: BalanceView | null = null;
  try {
    balance = await balanceView(ctx.workspaceId);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    log.warn("读积分余额失败", { workspaceId: ctx.workspaceId, err: e });
  }
  let forecast: CreditForecast | null = null;
  try {
    forecast = await creditForecast(ctx.workspaceId, { locale });
  } catch (e) {
    log.warn("积分预测失败", { workspaceId: ctx.workspaceId, err: e });
  }
  return {
    subscription: await subscriptionView(ctx.workspaceId),
    balance,
    invoices: await recentInvoices(ctx.workspaceId),
    plans: publicPlans().map((p) => {
      const cur = planFrom(catalog, p.id);
      const pr = cur.prices[currency];
      return {
        id: cur.id,
        version: cur.version,
        prices: Object.fromEntries((["month", "year"] as const).filter((i) => pr?.[i]).map((i) => [i, { base: pr![i]!.base, extraSeat: pr![i]!.extraSeat }])),
        contactSales: !!cur.contactSales,
        priceFrom: cur.priceFrom?.[currency] ?? null,
        entitlements: cur.entitlements,
      };
    }),
    packs: (await creditPacks(currency)).map((p) => ({ id: p.id, credits: p.credits, price: p.prices[currency]!, validDays: p.validDays })),
    currency,
    currencies,
    testMode: stripeMode() !== "live",
    salesEmail: String(process.env.BILLING_SALES_EMAIL ?? "").trim() || null,
    forecast,
  };
}
