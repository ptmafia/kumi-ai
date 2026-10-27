// 订阅的写侧（计划 B5；设计 6.2–6.5）：订阅状态机。读侧（subscriptionOf / entitlements / editorCount）在 subscriptions.ts（B4）。
//
// 状态：trialing（B10）· active · past_due（续费失败 / 到期未付）· canceled（期末转免费版）。
// 每次改订阅：条件更新（WHERE id AND updatedAt = 读到的值，并发只成功一个）→ invalidateEntitlements → 写审计。
//
// Stripe 订阅以 Stripe 的订阅对象为准：所有者的操作（改套餐、席位、取消、恢复）先改 Stripe，再回读订阅对象经 syncStripeSubscription 落库；
// webhook 收到事件也回读订阅对象走同一个函数（重放、乱序都只会落到最新状态）。升级（月积分变多）在落库成功的那一次补积分。
import { In, LessThanOrEqual } from "typeorm";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { planFrom } from "../../shared/billing/catalog.ts";
import type { PlanDef } from "../../shared/billing/plans.ts";
import {
  PAST_DUE_DOWNGRADE_DAYS,
  PAST_DUE_PAUSE_DAYS,
  type BillingDetails,
  type Currency,
  type Interval,
  type PlanId,
  type PriceSnapshot,
  type SubscriptionStatus,
  type SubscriptionView,
} from "../../shared/billing/types.ts";
import { repo } from "../db/data-source.ts";
import { BillingInvoices, BillingSubscriptions, Memberships, Users } from "../db/entities.ts";
import { log } from "../log.ts";
import { mailConfigured, sendNoticeMail } from "../mail.ts";
import { notify, type BillingNotificationEvent } from "../assets/notifications.ts";
import { audit, fail, type Context } from "../store.ts";
import { loadCatalog, planAt } from "./catalog.ts";
import { billingNow } from "./clock.ts";
import { applyPlanChangeCredits } from "./credits.ts";
import { parseJson } from "./invoices.ts";
import { overQuota } from "./limits.ts";
import { editorCount, entitlements, invalidateEntitlements, planOfRow, subscriptionOf, type SubscriptionRow } from "./subscriptions.ts";
import type { RemoteSubscription } from "./channels/types.ts";

const DAY_MS = 86_400_000;
export const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

/** 套餐与账单的写操作：只有登录的所有者（API Key 不行：付款与金额只给所有者本人看） */
export function requireBillingOwner(ctx: Context): void {
  if (ctx.apiKeyId) fail(403, "套餐与账单需要所有者登录后操作，不接受 API Key");
  if (ctx.role !== "owner") fail(403, "只有工作空间所有者可以管理套餐与账单");
}

// ---------------------------------------------------------------- 通知与邮件

const MAIL: Partial<Record<BillingNotificationEvent, { subject: string; text: string }>> = {
  payment_failed: { subject: msg("Kumi：续费扣款失败"), text: msg("「{workspace}」的续费扣款没有成功。请在 Kumi 的「套餐与账单」里更新付款方式；逾期 14 天后 Kumi 模型会暂停，30 天后降为免费版。") },
  renewal_due: { subject: msg("Kumi：下一期的付款通知书"), text: msg("「{workspace}」的套餐将于 {date} 到期，下一期的付款通知书已生成（识别码 {reference}）。请在到期前完成对公转账，付款时在附言里填写识别码。") },
  // B10：试用到期前 3 天
  // B 定价透明：按现在的用法，积分会在周期结束前用完（billingTick credits_forecast）
  credits_forecast: {
    subject: msg("Kumi：积分预计 {date} 用完"),
    text: msg("按近 7 天的用法，「{workspace}」本周期的积分约 {date} 用完（周期到 {end}），用得最多的是「{source}」。{next}积分用完后用 Kumi 模型的新问题会暂停，自带 API Key 的对话和查看数据照常，不会自动扣费。"),
  },
  trial_ending: { subject: msg("Kumi：专业版试用即将结束"), text: msg("「{workspace}」的专业版试用将于 {date} 结束，之后改为免费版，数据都会保留。想继续用专业版，请在 Kumi 的「套餐与账单」里升级。") },
};

/** 给工作空间的所有者发 billing 通知（data.event）；mail = 同时发邮件（没配邮件服务时跳过）。失败只记日志，不打断主流程 */
export async function notifyBillingOwners(workspaceId: string, event: BillingNotificationEvent, data: Record<string, unknown> = {}, o: { mail?: boolean; /** 只用于邮件的参数（按收件人的语言翻译，覆盖 data 里的同名项） */ mailParams?: Record<string, string> } = {}): Promise<void> {
  try {
    const owners = await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true } });
    for (const m of owners) await notify({ workspaceId, userId: m.userId, actorId: "system", kind: "billing", assetId: null, data: { ...data, event } });
    const tpl = MAIL[event];
    if (!o.mail || !tpl || !mailConfigured() || !owners.length) return;
    const { Workspaces } = await import("../db/entities.ts");
    const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } });
    const users = await repo(Users).find({ where: { id: In(owners.map((m) => m.userId)) }, select: { id: true, email: true, locale: true } });
    for (const u of users) {
      if (!u.email) continue;
      const locale = (["zh", "en", "ja"].includes(String(u.locale)) ? u.locale : "zh") as Locale;
      const params = {
        workspace: ws?.name ?? "",
        ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
        ...Object.fromEntries(Object.entries(o.mailParams ?? {}).map(([k, v]) => [k, translate(locale, v)])),
      };
      await sendNoticeMail({ to: u.email, subject: translate(locale, tpl.subject, params), text: translate(locale, tpl.text, params), locale });
    }
  } catch (e) {
    log.warn("计费通知发送失败", { workspaceId, event, err: e });
  }
}

// ---------------------------------------------------------------- 条件更新

/** WHERE id AND updatedAt = 读到的值：并发只成功一个。返回是否成功 */
export async function updateSubscription(row: SubscriptionRow, patch: Partial<SubscriptionRow>, now: number): Promise<boolean> {
  if (!row.id) return false;
  const r = await repo(BillingSubscriptions).update({ id: row.id, updatedAt: row.updatedAt }, { ...patch, updatedAt: Math.max(now, Number(row.updatedAt) + 1) });
  if (r.affected) invalidateEntitlements(row.workspaceId);
  return !!r.affected;
}

/** 状态迁移：WHERE id AND status = from（billingTick 用；多实例同时跑只生效一次） */
export async function transitionSubscription(row: SubscriptionRow, from: SubscriptionStatus, patch: Partial<SubscriptionRow>, now: number): Promise<boolean> {
  const r = await repo(BillingSubscriptions).update({ id: row.id, status: from }, { ...patch, updatedAt: Math.max(now, Number(row.updatedAt) + 1) });
  if (r.affected) invalidateEntitlements(row.workspaceId);
  return !!r.affected;
}

// ---------------------------------------------------------------- 套餐比较

/** 升级 / 降级的顺序（同一档的客户工作空间与入门版并列） */
const PLAN_RANK: Record<PlanId, number> = { free: 0, starter: 1, agency_client: 1, pro: 2, enterprise: 3, internal: 4 };

/** 改套餐什么时候生效（设计 6.5）：升级立即、降级期末；同一套餐月付 → 年付立即、年付 → 月付期末 */
export function changeTiming(from: { plan: PlanId; interval: Interval }, to: { plan: PlanId; interval: Interval }): "now" | "period_end" | "same" {
  if (PLAN_RANK[to.plan] > PLAN_RANK[from.plan]) return "now";
  if (PLAN_RANK[to.plan] < PLAN_RANK[from.plan]) return "period_end";
  if (from.plan !== to.plan) return "now";
  if (from.interval === to.interval) return "same";
  return to.interval === "year" ? "now" : "period_end";
}

const monthly = (p: PlanDef) => p.entitlements.monthlyCredits ?? 0;

/** 订阅上的套餐定义（锁版本；版本找不到时用当前上架版本） */
async function planOfSub(sub: SubscriptionRow): Promise<PlanDef> {
  const c = await loadCatalog();
  try {
    return planFrom(c, planOfRow(sub), sub.planVersion || undefined);
  } catch {
    return planFrom(c, planOfRow(sub));
  }
}

/** 试用中付费（B10 接上：试用积分作废、按新套餐本周期剩余比例发）；没登记时按普通升级补积分 */
let trialConverted: ((workspaceId: string, to: PlanId, now: number) => Promise<void>) | null = null;
export function setTrialConversionHandler(fn: ((workspaceId: string, to: PlanId, now: number) => Promise<void>) | null): void {
  trialConverted = fn;
}

/** 套餐变了之后的积分：月积分变多（升级）立即补「差额 × 本周期剩余比例」（B3 applyPlanChangeCredits）；变少的下期按新额度 */
async function creditsForPlanChange(workspaceId: string, from: { plan: PlanId; status: string; def: PlanDef }, to: PlanDef, now: number): Promise<void> {
  if (from.status === "trialing" && trialConverted) return trialConverted(workspaceId, to.id, now);
  if (monthly(to) > monthly(from.def)) await applyPlanChangeCredits(workspaceId, from.plan, to.id, now);
}

// ---------------------------------------------------------------- Stripe 订阅落库

export type SyncResult = { workspaceId: string; status: SubscriptionStatus; previousStatus: SubscriptionStatus; planChanged: boolean; downgraded: boolean } | null;

/**
 * 按 Stripe 订阅对象（回读的最新状态）改 Kumi 的订阅行。幂等：同一状态再落一次什么都不变。
 *   - 找行：subscriptionRef = 订阅 id；没有（结账完成的事件还没到）按订阅 metadata.workspaceId；
 *   - canceled / incomplete_expired → 转免费版；incomplete / paused → 不动（还没付款）；
 *   - 其余：套餐 / 版本 / 币种 / 周期取基础价格的 lookup_key；席位 = 套餐包含 + 额外席位；
 *     past_due / unpaid → past_due（pastDueSince 记第一次）；cancel_at_period_end → canceled（cancelAt = 期末）；否则 active。
 */
export async function syncStripeSubscription(remote: RemoteSubscription, now: number, o: { by?: string } = {}): Promise<SyncResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let row = await repo(BillingSubscriptions).findOneBy({ subscriptionRef: remote.id });
    if (!row && remote.workspaceId) row = await repo(BillingSubscriptions).findOneBy({ workspaceId: remote.workspaceId });
    if (!row) {
      log.warn("Stripe 订阅找不到对应的工作空间", { subscription: remote.id, workspaceId: remote.workspaceId });
      return null;
    }
    const previousStatus = row.status as SubscriptionStatus;
    const ours = row.subscriptionRef === remote.id;
    if (remote.status === "canceled" || remote.status === "incomplete_expired") {
      if (!ours || row.channel !== "stripe") return null;
      await toFree(row.workspaceId, { now, reason: "stripe_canceled", by: o.by });
      return { workspaceId: row.workspaceId, status: "active", previousStatus, planChanged: true, downgraded: true };
    }
    if (remote.status === "incomplete" || remote.status === "paused" || !remote.base) return null;
    // 已经换成了另一个订阅（比如取消后重新结账）：旧订阅的事件不再改这一行
    if (row.subscriptionRef && !ours && row.channel === "stripe" && (row.status as SubscriptionStatus) !== "canceled") return null;
    const { plan, version, currency, interval } = remote.base;
    const c = await loadCatalog();
    let def: PlanDef;
    try {
      def = planFrom(c, plan, version);
    } catch {
      def = planFrom(c, plan);
    }
    const price: PriceSnapshot | null = def.prices[currency]?.[interval] ?? null;
    const remoteSeats = (def.entitlements.editorSeatsIncluded ?? 0) + remote.extraSeats;
    // B2：同一周期里付款平台那边的席位比本期少 = 所有者安排了下个周期减少（scheduleSeats，不按比例）——本期席位照常可用，
    // 记下期席位；进入新周期（续费、改周期）或数量回到本期（撤回）时落成付款平台的数量、清掉安排
    const pendingCut = ours && row.channel === "stripe" && row.periodEnd != null && remote.periodEnd <= Number(row.periodEnd) && remoteSeats < Number(row.seats);
    const seats = pendingCut ? Number(row.seats) : remoteSeats;
    const seatsNext = pendingCut ? remoteSeats : null;
    const status: SubscriptionStatus = remote.status === "past_due" || remote.status === "unpaid" ? "past_due" : remote.cancelAtPeriodEnd ? "canceled" : "active";
    const scheduled = parseJson<{ plan: PlanId; interval: Interval; at: number } | null>(row.scheduled, null);
    const keepScheduled = scheduled && !(scheduled.plan === plan && scheduled.interval === interval) && status !== "canceled";
    const patch: Partial<SubscriptionRow> = {
      plan,
      planVersion: def.version,
      status,
      interval,
      currency,
      seats,
      seatsNext,
      price: price ? JSON.stringify(price) : null,
      periodStart: remote.periodStart,
      periodEnd: remote.periodEnd,
      trialEndsAt: null,
      cancelAt: remote.cancelAtPeriodEnd ? remote.periodEnd : null,
      scheduled: keepScheduled ? row.scheduled : null,
      channel: "stripe",
      customerRef: remote.customer ?? row.customerRef,
      subscriptionRef: remote.id,
      paymentMethod: remote.paymentMethod ? JSON.stringify(remote.paymentMethod) : row.paymentMethod,
      pastDueSince: status === "past_due" ? (previousStatus === "past_due" && row.pastDueSince ? row.pastDueSince : now) : null,
    };
    const same = (Object.keys(patch) as (keyof SubscriptionRow)[]).every((k) => String(patch[k] ?? "") === String(row![k] ?? ""));
    if (same) return { workspaceId: row.workspaceId, status, previousStatus, planChanged: false, downgraded: false };
    const fromDef = await planOfSub(row);
    if (!(await updateSubscription(row, patch, now))) continue;
    const planChanged = row.plan !== plan || row.channel !== "stripe";
    const ctx = { ...systemCtx(row.workspaceId), ...(o.by ? { userId: o.by } : {}) };
    if (planChanged || row.interval !== interval) {
      await creditsForPlanChange(row.workspaceId, { plan: planOfRow(row), status: previousStatus, def: fromDef }, def, now);
      await audit(ctx, "billing.plan.change", row.workspaceId, { from: row.plan, to: plan, interval, currency, channel: "stripe" });
    }
    if (status === "past_due" && previousStatus !== "past_due") await audit(ctx, "billing.past_due", row.workspaceId, { channel: "stripe" });
    if (Number(row.seats) !== seats && !planChanged) await audit(ctx, "billing.seats.change", row.workspaceId, { from: Number(row.seats), to: seats });
    return { workspaceId: row.workspaceId, status, previousStatus, planChanged, downgraded: false };
  }
  log.warn("Stripe 订阅落库多次冲突，放弃这一次（下一个事件会再落）", { subscription: remote.id });
  return null;
}

// ---------------------------------------------------------------- 降为免费版

/** canceled_overdue：所有者在付款逾期时自助取消（B2，立即生效） */
export type FreeReason = "canceled" | "stripe_canceled" | "past_due" | "canceled_overdue" | "admin";

/**
 * 转免费版（取消到期、Stripe 订阅被删、逾期 30 天）：数据保留，超出免费版配额的只拦新建。未付的线下账单作废。
 * 保留 customerRef 与币种（Stripe 客户币种固定，以后再订阅还用这个客户）。
 */
export async function toFree(workspaceId: string, o: { now: number; reason: FreeReason; by?: string }): Promise<boolean> {
  const row = await repo(BillingSubscriptions).findOneBy({ workspaceId });
  if (!row || (row.plan === "free" && row.channel === "none")) return false;
  const free = await planAt("free");
  const ok = await updateSubscription(
    row,
    {
      plan: "free",
      planVersion: free.version,
      status: "active",
      interval: "none",
      seats: free.entitlements.editorSeatsIncluded ?? 1,
      seatsNext: null,
      price: null,
      periodStart: o.now,
      periodEnd: null,
      trialEndsAt: null,
      cancelAt: null,
      scheduled: null,
      channel: "none",
      subscriptionRef: null,
      paymentMethod: null,
      pastDueSince: null,
    },
    o.now,
  );
  if (!ok) return false;
  await repo(BillingInvoices).update({ workspaceId, channel: "offline", status: "open" }, { status: "void", note: "转为免费版时作废", updatedAt: o.now });
  await audit({ ...systemCtx(workspaceId), ...(o.by ? { userId: o.by } : {}) }, "billing.downgrade", workspaceId, { from: row.plan, reason: o.reason });
  await notifyBillingOwners(workspaceId, "downgraded", { from: row.plan, reason: o.reason });
  return true;
}

// ---------------------------------------------------------------- 逾期

/** 逾期阶段（设计 6.5）：0–14 天提示；14–30 天暂停 Kumi 模型与平台托管沙箱（402 payment_overdue，B3 canStart 读）；30 天以上降为免费版 */
export function overdueStage(sub: Pick<SubscriptionRow, "status" | "pastDueSince">, now: number = billingNow()): "none" | "notice" | "paused" | "downgrade" {
  if (sub.status !== "past_due" || sub.pastDueSince == null) return "none";
  const days = (now - Number(sub.pastDueSince)) / DAY_MS;
  if (days >= PAST_DUE_DOWNGRADE_DAYS) return "downgrade";
  if (days >= PAST_DUE_PAUSE_DAYS) return "paused";
  return "notice";
}

// ---------------------------------------------------------------- 视图

const PAYMENT_METHOD = (sub: SubscriptionRow): SubscriptionView["paymentMethod"] => {
  if (sub.channel === "offline") return { kind: "bank_transfer" };
  const pm = parseJson<{ brand?: string; last4?: string } | null>(sub.paymentMethod, null);
  return pm?.last4 ? { brand: String(pm.brand ?? ""), last4: String(pm.last4) } : null;
};

/** 「套餐与账单」的当前套餐（SubscriptionView） */
export async function subscriptionView(workspaceId: string): Promise<SubscriptionView> {
  const sub = await subscriptionOf(workspaceId);
  const n = (v: unknown) => (v == null ? null : Number(v));
  return {
    plan: planOfRow(sub),
    planVersion: sub.planVersion,
    status: sub.status as SubscriptionStatus,
    interval: sub.interval as Interval,
    currency: sub.currency as Currency,
    seats: Number(sub.seats) || 0,
    seatsNext: sub.seatsNext == null ? null : Number(sub.seatsNext),
    editors: await editorCount(workspaceId),
    periodStart: Number(sub.periodStart) || 0,
    periodEnd: n(sub.periodEnd),
    trialEndsAt: n(sub.trialEndsAt),
    cancelAt: n(sub.cancelAt),
    scheduled: parseJson(sub.scheduled, null),
    channel: sub.channel as SubscriptionView["channel"],
    paymentMethod: PAYMENT_METHOD(sub),
    billingDetails: parseJson<BillingDetails | null>(sub.billingDetails, null),
    pastDueSince: n(sub.pastDueSince),
    overQuota: await overQuota(workspaceId),
    price: parseJson<PriceSnapshot | null>(sub.price, null),
    entitlements: await entitlements(workspaceId),
    planSeatsIncluded: await planAt(planOfRow(sub), sub.planVersion)
      .then((d) => d.entitlements.editorSeatsIncluded)
      .catch(() => null),
  };
}

/** 开票信息（所有者；线下付款通知书、Stripe 发票抬头用） */
export async function setBillingDetails(ctx: Context, details: BillingDetails): Promise<void> {
  requireBillingOwner(ctx);
  const sub = await subscriptionOf(ctx.workspaceId);
  if (!sub.id) fail(409, "这个工作空间还没有订阅记录，请刷新后重试");
  await repo(BillingSubscriptions).update({ id: sub.id }, { billingDetails: JSON.stringify(details), updatedAt: Math.max(billingNow(), Number(sub.updatedAt) + 1) });
  await audit(ctx, "billing.details.update", ctx.workspaceId, { name: details.name });
}

/** 某个时刻之前到期的订阅（billingTick 用）：status + 一个时间列 ≤ now */
export async function dueSubscriptions(status: SubscriptionStatus, column: "periodEnd" | "cancelAt" | "pastDueSince", before: number, extra: Partial<Record<keyof SubscriptionRow, unknown>> = {}): Promise<SubscriptionRow[]> {
  return repo(BillingSubscriptions).find({ where: { status, [column]: LessThanOrEqual(before), ...extra } as never, take: 500 });
}
