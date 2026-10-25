// 积分池（计划 §A.7、B3；设计第 3 节）。金额一律毫积分整数（参数里的 milli）；grantCredits / clawbackCredits 的 credits 是积分。
//
// 余额的形状（credit_balances 一行 / 工作空间）：
//   included：本周期套餐包含积分的剩余，可以为负（负数部分就是透支）；purchased：未过期加购批次（credit_grants.remaining）之和；
//   overdraftLimit：max(200 积分, 每月积分 × 10%)；「内部」套餐记一个极大值（UNLIMITED_MILLI），不拦。
//   能开始新运行：available = included + purchased > 0；透支用光（进收尾轮）：available ≤ −overdraftLimit。
//
// 并发（多实例）：每次改余额都在一个事务里——pg 先对余额行加行锁（SELECT … FOR UPDATE），
// 再按版本号条件更新（version = version + 1 WHERE version = 读到的值），affected = 0 时重读重算（最多 DEDUCT_MAX_RETRIES 次）；
// sqlite 单写者。扣减与流水（credit_ledger）、批次剩余（credit_grants.remaining）同一事务，由 meter.ts 的 setDeductor 挂进
// 写 usage_events 的同一事务。Σ credit_ledger.delta = included + purchased（新余额行第一次被读到时补一笔 period_reset「open」）。
//
// 结转（ensurePeriod）：不依赖定时任务，开始前检查、扣减、读余额时顺带推进——跨过 periodEnd 时 included 设为新周期的每月积分
// （上周期剩余或透支一笔清零，流水 period_reset），过期的加购批次清零（流水 expire），notified 重置。周期按月：起点是订阅的
// periodStart（免费版 = 工作空间创建时间）的每月同日（31 日在小月取月末）。线下付款的订阅在 past_due 时
// 新周期每月积分记 0，到账后由 B5 调 grantCredits({ kind: "period" }) 补。
//
// 提醒：扣减后跨过 80%（本周期已用 ÷（已用 + 剩余）≥ 0.8）、100%（available ≤ 0）、透支用光时，在同一次条件更新里写 notified，
// 写成功的那一次（多实例下只有一个）在事务提交后发 billing 通知给所有者；100% 与透支用光另发邮件（没配邮件服务时跳过）。
//
// 时钟（B10 统一）：不传 now 时一律读 billingNow()（server/billing/clock.ts），与订阅、账单、billingTick 同一个时钟，测试注入一处生效。
import { In, LessThanOrEqual, MoreThan } from "typeorm";
import { msg, translate, LOCALES, type Locale } from "../../shared/i18n/index.ts";
import { managedModel, TIER_LABEL } from "../../shared/billing/models.ts";
import { PLAN_LABEL } from "../../shared/billing/plans.ts";
import { CREDIT_MILLI, DEDUCT_MAX_RETRIES, OVERDRAFT_MIN_MILLI, OVERDRAFT_RATIO, PAST_DUE_PAUSE_DAYS, TRIAL_FREEMAIL_DAILY_CREDITS, type BalanceView, type GrantKind, type LedgerReason, type ModelTier, type PlanId } from "../../shared/billing/types.ts";
import type { BillingErrorCode, BillingErrorData } from "../../shared/billing/errors.ts";
import { displayCredits } from "../../shared/billing/credits.ts";
import type { Resource } from "../../shared/types.ts";
import { afterTx, getDataSource, repo } from "../db/data-source.ts";
import { CreditBalances, CreditGrants, CreditLedger, Memberships, UsageEvents, Users, Workspaces, type CreditBalanceRow, type CreditGrantRow } from "../db/entities.ts";
import { ApiError, id, transaction, type Context } from "../store.ts";
import { billingNow } from "./clock.ts";
import { log } from "../log.ts";
import { notify, type BillingNotificationEvent } from "../assets/notifications.ts";
import { mailConfigured, sendNoticeMail } from "../mail.ts";
import { setDeductor } from "./meter.ts";
import { planAt } from "./catalog.ts";
import { entitlements, planOfRow, subscriptionOf } from "./subscriptions.ts";

export type BalanceRow = CreditBalanceRow;

/** 「内部」套餐的透支额度（毫积分）：等于不设限 */
export const UNLIMITED_MILLI = 1e15;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- 周期

/** anchor 往后第 n 个月的同日同时刻（31 日在小月取月末），UTC */
export function addMonths(anchor: number, n: number): number {
  const d = new Date(anchor);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

/** 包含 at 的那个积分周期（以 anchor 为起点按月切） */
export function periodAt(anchor: number, at: number): { start: number; end: number } {
  if (at < anchor) return { start: anchor, end: addMonths(anchor, 1) };
  const a = new Date(anchor);
  const b = new Date(at);
  let n = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  while (n > 0 && addMonths(anchor, n) > at) n--;
  while (addMonths(anchor, n + 1) <= at) n++;
  return { start: addMonths(anchor, n), end: addMonths(anchor, n + 1) };
}

type PlanCredits = { monthly: number; unlimited: boolean; anchor: number };

/** 新周期发多少（毫积分）、是不是不设限（内部套餐）、周期从哪天起算 */
async function planCredits(workspaceId: string): Promise<PlanCredits> {
  const sub = await subscriptionOf(workspaceId);
  const anchor = Number(sub.periodStart) || 0;
  const ent = await entitlements(workspaceId);
  if (ent.monthlyCredits === null) return { monthly: 0, unlimited: true, anchor };
  // 专业版试用（B10）：没有每月积分，只有试用积分（加购批次，试用结束时作废）
  if (sub.status === "trialing") return { monthly: 0, unlimited: false, anchor };
  // 线下付款：新周期的积分等到账再发（B5 到账后 grantCredits kind = period）
  if (sub.channel === "offline" && sub.status === "past_due") return { monthly: 0, unlimited: false, anchor };
  return { monthly: Math.max(0, Math.round(ent.monthlyCredits)) * CREDIT_MILLI, unlimited: false, anchor };
}

/** 透支额度：max(200 积分, 每月积分 × 10%)；不设限时一个极大值 */
export const overdraftFor = (monthlyMilli: number, unlimited: boolean): number =>
  unlimited ? UNLIMITED_MILLI : Math.max(OVERDRAFT_MIN_MILLI, Math.ceil(monthlyMilli * OVERDRAFT_RATIO));

// ---------------------------------------------------------------- 余额行（事务内）

type Notified = Partial<Record<"credits_80" | "credits_100" | "credits_out" | "credits_forecast", true>>;
const parseNotified = (s: string | null | undefined): Notified => {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/** 数值列在 pg 里可能是字符串：统一成 number */
function norm(b: CreditBalanceRow): CreditBalanceRow {
  return {
    ...b,
    periodStart: Number(b.periodStart),
    periodEnd: Number(b.periodEnd),
    monthly: Number(b.monthly),
    included: Number(b.included),
    purchased: Number(b.purchased),
    overdraftLimit: Number(b.overdraftLimit),
    usedThisPeriod: Number(b.usedThisPeriod),
    pausedAt: b.pausedAt == null ? null : Number(b.pausedAt),
    version: Number(b.version),
    updatedAt: Number(b.updatedAt),
  };
}

const lockRows = () => getDataSource().options.type !== "better-sqlite3";

/** 读余额行（pg 加行锁）。必须在事务里调用 */
async function readLocked(workspaceId: string): Promise<CreditBalanceRow | null> {
  const qb = repo(CreditBalances).createQueryBuilder("b").where("b.workspaceId = :ws", { ws: workspaceId });
  if (lockRows()) qb.setLock("pessimistic_write");
  const row = await qb.getOne();
  return row ? norm(row) : null;
}

type LedgerInput = { workspaceId: string; at: number; delta: number; bucket: "included" | "purchased"; reason: LedgerReason; balanceAfter: number; grantId?: string | null; usageEventId?: string | null; by?: string | null; note?: string | null };
async function ledger(r: LedgerInput): Promise<void> {
  await repo(CreditLedger).insert({
    id: id("cl"),
    workspaceId: r.workspaceId,
    at: r.at,
    delta: r.delta,
    bucket: r.bucket,
    reason: r.reason,
    grantId: r.grantId ?? null,
    usageEventId: r.usageEventId ?? null,
    by: r.by ?? null,
    note: r.note ? r.note.slice(0, 200) : null,
    balanceAfter: r.balanceAfter,
  });
}

/** 按版本号条件更新余额行；affected = 0（别的实例先改了）返回 false */
async function casUpdate(b: CreditBalanceRow, patch: Partial<CreditBalanceRow>, at: number): Promise<boolean> {
  const r = await repo(CreditBalances).update({ workspaceId: b.workspaceId, version: b.version }, { ...patch, version: b.version + 1, updatedAt: at });
  return !!r.affected;
}

/** 批次剩余按读到的值条件更新：余额行已加锁，撞上说明数据不一致——整个事务回滚（不是可重试的冲突） */
async function setRemaining(g: CreditGrantRow, remaining: number): Promise<void> {
  const r = await repo(CreditGrants).update({ id: g.id, remaining: g.remaining }, { remaining });
  if (!r.affected) throw new Error("credit_grants.remaining 与余额不一致");
}

/** 版本号条件更新重试了 DEDUCT_MAX_RETRIES 次仍没成功 */
class Conflict extends Error {}

/**
 * 事务内：拿到这个工作空间最新的余额行（加锁），没有就建，周期过了就结转、加购到期就清零。
 * plan 由调用方在事务外取好（sqlite 的事务持进程锁，事务里不做慢的读）。
 */
async function currentBalance(workspaceId: string, at: number, plan: PlanCredits): Promise<CreditBalanceRow> {
  for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
    let b = await readLocked(workspaceId);
    if (!b) {
      // 迁移前的工作空间、测试直接插表的工作空间：按套餐建一行（多实例同时建：只有一个插进去）
      const p = periodAt(plan.anchor || at, at);
      await repo(CreditBalances)
        .createQueryBuilder()
        .insert()
        .values({ workspaceId, periodStart: p.start, periodEnd: p.end, monthly: plan.monthly, included: plan.monthly, purchased: 0, overdraftLimit: overdraftFor(plan.monthly, plan.unlimited), usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: at })
        .orIgnore()
        .execute();
      b = await readLocked(workspaceId);
      if (!b) throw new Error("credit_balances 行建不出来");
    }
    if (b.version === 0 && b.monthly > 0 && b.included === b.monthly && b.purchased === 0 && b.usedThisPeriod === 0) {
      // 新建以来没动过的余额行（这里建的、或新建工作空间时 createInitialSubscription 建的）：本周期的每月积分补一笔流水，Σ 流水 = 余额
      if (!(await casUpdate(b, {}, at))) continue;
      await ledger({ workspaceId, at, delta: b.monthly, bucket: "included", reason: "period_reset", balanceAfter: b.monthly, note: "open" });
      b = { ...b, version: 1, updatedAt: at };
    }
    const roll = at >= b.periodEnd;
    // 到期的加购批次
    const expired: CreditGrantRow[] =
      b.purchased > 0 ? await repo(CreditGrants).find({ where: { workspaceId, remaining: MoreThan(0), expiresAt: LessThanOrEqual(at) }, order: { expiresAt: "ASC", createdAt: "ASC" } }) : [];
    if (!roll && !expired.length) return b;
    const expiredMilli = expired.reduce((s, g) => s + Number(g.remaining), 0);
    const purchased = Math.max(0, b.purchased - expiredMilli);
    let patch: Partial<CreditBalanceRow> = { purchased };
    let included = b.included;
    if (roll) {
      const p = periodAt(plan.anchor && plan.anchor <= at ? plan.anchor : b.periodStart, at);
      included = plan.monthly;
      patch = { ...patch, periodStart: p.start, periodEnd: Math.max(p.end, at + 1), monthly: plan.monthly, included, overdraftLimit: overdraftFor(plan.monthly, plan.unlimited), usedThisPeriod: 0, notified: "{}" };
    }
    if (!(await casUpdate(b, patch, at))) continue;
    let after = b.included + b.purchased;
    for (const g of expired) {
      const left = Number(g.remaining);
      await setRemaining(g, 0);
      after -= left;
      await ledger({ workspaceId, at, delta: -left, bucket: "purchased", reason: "expire", grantId: g.id, balanceAfter: after });
    }
    if (roll) {
      after += included - b.included;
      await ledger({ workspaceId, at, delta: included - b.included, bucket: "included", reason: "period_reset", balanceAfter: after });
    }
    return { ...b, ...patch, included, version: b.version + 1, updatedAt: at };
  }
  throw new Conflict();
}

/** 读余额；周期过了就结转（月积分清零重发、加购到期作废），条件更新，多实例安全 */
export async function ensurePeriod(workspaceId: string, at: number = billingNow()): Promise<BalanceRow> {
  const plan = await planCredits(workspaceId);
  return transaction(() => currentBalance(workspaceId, at, plan));
}

// ---------------------------------------------------------------- 扣减

/** 还有剩余、没过期的加购批次：先到期先扣（不过期的排最后） */
async function liveGrants(workspaceId: string, at: number): Promise<CreditGrantRow[]> {
  const rows = await repo(CreditGrants).find({ where: { workspaceId, remaining: MoreThan(0) } });
  const exp = (g: CreditGrantRow) => (g.expiresAt == null ? Infinity : Number(g.expiresAt));
  return rows.filter((g) => exp(g) > at).sort((a, b) => exp(a) - exp(b) || Number(a.createdAt) - Number(b.createdAt) || a.id.localeCompare(b.id));
}

const reached80 = (used: number, available: number) => used > 0 && used * 5 >= (used + Math.max(0, available)) * 4;

/** 这次之后该发哪个提醒（已发过的不再发）。只发最高的一档，低的几档一并记为已发 */
function thresholdEvents(n: Notified, available: number, used: number, overdraft: number, unlimited: boolean): { next: Notified; send: BillingNotificationEvent | null } {
  if (unlimited) return { next: n, send: null };
  const next = { ...n };
  let send: BillingNotificationEvent | null = null;
  if (reached80(used, available) && !n.credits_80) {
    next.credits_80 = true;
    send = "credits_80";
  }
  if (available <= 0 && !n.credits_100) {
    next.credits_80 = next.credits_100 = true;
    send = "credits_100";
  }
  if (available <= -overdraft && !n.credits_out) {
    next.credits_80 = next.credits_100 = next.credits_out = true;
    send = "credits_out";
  }
  return { next, send };
}

/** 在 meterModelUsage / meterSandboxMinutes 的事务里扣毫积分：套餐包含 → 加购（先到期先扣）→ 透支；out = 透支用光 */
export async function deduct(workspaceId: string, milli: number, o: { usageEventId: string; now?: number }): Promise<{ balanceAfter: number; out: boolean }> {
  const at = o.now ?? billingNow();
  const amount = Math.max(0, Math.round(milli));
  const plan = await planCredits(workspaceId);
  try {
    return await transaction(async () => {
      for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
        const b = await currentBalance(workspaceId, at, plan);
        let rest = amount;
        let included = b.included;
        // 1. 本周期套餐包含（正的部分）
        const fromIncluded = Math.min(rest, Math.max(0, included));
        included -= fromIncluded;
        rest -= fromIncluded;
        // 2. 加购：先到期先扣
        const takes: { g: CreditGrantRow; take: number }[] = [];
        if (rest > 0 && b.purchased > 0) {
          for (const g of await liveGrants(workspaceId, at)) {
            if (rest <= 0) break;
            const take = Math.min(rest, Number(g.remaining));
            takes.push({ g, take });
            rest -= take;
          }
        }
        const fromPurchased = takes.reduce((s, x) => s + x.take, 0);
        // 3. 透支：included 往负扣
        included -= rest;
        const purchased = Math.max(0, b.purchased - fromPurchased);
        const available = included + purchased;
        const used = b.usedThisPeriod + amount;
        const unlimited = plan.unlimited || b.overdraftLimit >= UNLIMITED_MILLI;
        const { next, send } = thresholdEvents(parseNotified(b.notified), available, used, b.overdraftLimit, unlimited);
        if (!(await casUpdate(b, { included, purchased, usedThisPeriod: used, notified: JSON.stringify(next) }, at))) continue;
        let after = b.included + b.purchased;
        for (const { g, take } of takes) {
          await setRemaining(g, Number(g.remaining) - take);
          after -= take;
          await ledger({ workspaceId, at, delta: -take, bucket: "purchased", reason: "usage", grantId: g.id, usageEventId: o.usageEventId, balanceAfter: after });
        }
        const fromIncludedTotal = amount - fromPurchased;
        if (fromIncludedTotal > 0 || !takes.length) {
          after -= fromIncludedTotal;
          await ledger({ workspaceId, at, delta: -fromIncludedTotal, bucket: "included", reason: "usage", usageEventId: o.usageEventId, balanceAfter: after });
        }
        if (send) afterTx(() => track(sendThresholdNotice(workspaceId, send)));
        return { balanceAfter: available, out: !unlimited && available <= -b.overdraftLimit };
      }
      throw new Conflict();
    });
  } catch (e) {
    if (!(e instanceof Conflict)) throw e;
    // 重试几次都撞上别人的更新（这之前没有写入）：用量照记（usage_events 在调用方的事务里），这次不扣，由对账发现
    log.warn("billing: 扣减积分多次冲突，这次没有扣", { workspaceId, milli: amount, usageEventId: o.usageEventId });
    return { balanceAfter: NaN, out: false };
  }
}

// 扣减挂进计量（同一事务）
setDeductor(deduct);

// ---------------------------------------------------------------- 提醒

const pendingNotices = new Set<Promise<unknown>>();
function track(p: Promise<unknown>): void {
  pendingNotices.add(p);
  void p.finally(() => pendingNotices.delete(p));
}
/** 等已经排上的提醒（通知、邮件）发完：测试用 */
export async function creditsNoticesIdle(): Promise<void> {
  while (pendingNotices.size) await Promise.allSettled([...pendingNotices]);
}

const MAIL_SUBJECT: Partial<Record<BillingNotificationEvent, string>> = {
  credits_100: msg("Kumi · 本月积分已用完"),
  credits_out: msg("Kumi · 积分已用完，运行已进入收尾"),
};
const MAIL_BODY: Partial<Record<BillingNotificationEvent, string>> = {
  credits_100: msg("工作空间「{workspace}」本月的积分已用完：新的问题暂时不能发送，正在运行的会照常跑完。购买积分或升级套餐后继续使用：{link}"),
  credits_out: msg("工作空间「{workspace}」的积分和透支额度都已用完：正在运行的会话这一轮先写出总结后停下。购买积分或升级套餐后继续使用：{link}"),
};
const localeOf = (l: string | null | undefined): Locale => ((LOCALES as readonly string[]).includes(String(l)) ? (l as Locale) : "zh");

/** 给所有者发 billing 通知；100% 与透支用光另发邮件。失败只记日志 */
async function sendThresholdNotice(workspaceId: string, event: BillingNotificationEvent): Promise<void> {
  try {
    const owners = await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true, workspaceId: true } });
    for (const o of owners) await notify({ workspaceId, userId: o.userId, actorId: "system", kind: "billing", assetId: null, data: { event } });
    const subject = MAIL_SUBJECT[event];
    if (!subject || !owners.length || !mailConfigured()) return;
    const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } });
    const users = await repo(Users).find({ where: { id: In(owners.map((o) => o.userId)) } });
    const link = `${String(process.env.KUMI_PUBLIC_URL ?? "").replace(/\/+$/, "")}/#/settings/billing`;
    for (const u of users) {
      if (!u.email) continue;
      const locale = localeOf(u.locale);
      await sendNoticeMail({ to: u.email, subject: translate(locale, subject), text: translate(locale, MAIL_BODY[event]!, { workspace: ws?.name ?? "", link }), locale });
    }
  } catch (e) {
    log.warn("billing: 积分提醒没有发出", { workspaceId, event, err: e });
  }
}

/**
 * 预计用完的提前提醒（billingTick 的 credits_forecast；B 定价透明）：本周期还没发过、也还没用完（credits_100）时，
 * 条件更新记下 credits_forecast，成功（多实例下只有一个）返回 true，由调用方发提醒。周期结转与买积分 / 升级时清掉
 */
export async function claimForecastNotice(workspaceId: string, at: number = billingNow()): Promise<boolean> {
  return transaction(async () => {
    const b = await readLocked(workspaceId);
    if (!b) return false;
    const n = parseNotified(b.notified);
    if (n.credits_forecast || n.credits_100 || at >= b.periodEnd) return false;
    return casUpdate(b, { notified: JSON.stringify({ ...n, credits_forecast: true }) }, at);
  });
}

// ---------------------------------------------------------------- 开始前检查

const CREDITS_EXHAUSTED = msg("本月积分已用完，新的问题暂时不能发送：购买积分或升级套餐后继续");
const SANDBOX_EXHAUSTED = msg("本月积分已用完，执行服务暂停：购买积分或升级套餐后继续");
const MODELS_PAUSED = msg("Kumi 模型已暂停使用：请联系我们恢复；自带 API Key 的模型照常可用");
const PAYMENT_OVERDUE = msg("账单逾期已超过 {days} 天，Kumi 模型暂停使用：付款后恢复；自带 API Key 的模型照常可用");
const TIER_NOT_IN_PLAN = msg("{plan}不含「{tier}」档的 Kumi 模型：换一个模型，或升级套餐");
const FREEMAIL_TIER = msg("用个人邮箱注册的试用只含经济、标准档的 Kumi 模型，不含「{tier}」档：换一个模型，或升级套餐");
const FREEMAIL_DAILY = msg("用个人邮箱注册的试用每天最多用 {n} 积分的 Kumi 模型，今天已用完：明天再继续，或升级套餐");
const FREEMAIL_TRIAL_TIERS: readonly ModelTier[] = ["economy", "standard"];

/** [from, to) 里 Kumi 模型（托管、模型调用，不含沙箱分钟）用了多少毫积分：免费邮箱试用的每天上限、速度熔断（B10）用 */
export async function kumiModelMilli(workspaceId: string, from: number, to: number): Promise<number> {
  const r = await repo(UsageEvents)
    .createQueryBuilder("u")
    .select("COALESCE(SUM(u.credits), 0)", "total")
    .where("u.workspaceId = :ws AND u.kind = :kind AND u.managed = 1 AND u.at >= :from AND u.at < :to", { ws: workspaceId, kind: "model", from, to })
    .getRawOne<{ total: string | number | null }>();
  return Number(r?.total ?? 0) || 0;
}

function billingError(code: BillingErrorCode, message: string, params: Record<string, string | number>, data: Omit<BillingErrorData, "code">): ApiError {
  const e = new ApiError(402, message, { ...(Object.keys(params).length ? { params } : {}), code, details: { ...data } });
  // 套餐名、档位名按请求的语言翻译
  if (typeof params.plan === "string" || typeof params.tier === "string")
    e.localized = (locale: Locale) =>
      translate(locale, e.source, { ...params, ...(typeof params.plan === "string" ? { plan: translate(locale, params.plan) } : {}), ...(typeof params.tier === "string" ? { tier: translate(locale, params.tier) } : {}) });
  return e;
}

/** 满足这个档位的最便宜的公开套餐（升级对话框推荐） */
async function planWithTier(tier: ModelTier, current: PlanId): Promise<PlanId | undefined> {
  for (const p of ["starter", "pro", "enterprise"] as PlanId[]) {
    if (p === current) continue;
    if ((await planAt(p)).entitlements.modelTiers.includes(tier)) return p;
  }
  return undefined;
}

/**
 * 开始前检查（设计 3.4）：不允许时抛 402。
 *   - 不是 Kumi 模型、也不用平台托管沙箱 → 放行；
 *   - 套餐不含这个档位 → plan_required（feature = model_tier）；
 *   - 被风控暂停 → models_paused；订阅逾期超过 14 天 → payment_overdue；
 *   - available ≤ 0 → credits_exhausted（「内部」套餐不拦）。
 * sandbox = true（自带 Key 的对话用平台托管沙箱）：只看暂停与余额。now 只给测试用。
 */
export async function canStart(ctx: Context, o: { managed: boolean; tier?: ModelTier; sandbox?: boolean; now?: number }): Promise<void> {
  if (!o.managed && !o.sandbox) return;
  const at = o.now ?? billingNow();
  const ws = ctx.workspaceId;
  const sub = await subscriptionOf(ws);
  const current = planOfRow(sub);
  if (o.managed && o.tier) {
    const ent = await entitlements(ws);
    if (!ent.modelTiers.includes(o.tier)) {
      const plan = await planWithTier(o.tier, current);
      throw billingError("plan_required", TIER_NOT_IN_PLAN, { plan: PLAN_LABEL[current], tier: TIER_LABEL[o.tier] }, { feature: "model_tier", current, ...(plan ? { plan } : {}) });
    }
  }
  const b = await ensurePeriod(ws, at);
  if (b.pausedAt) throw billingError("models_paused", MODELS_PAUSED, {}, { current });
  if (o.managed && sub.status === "past_due" && sub.pastDueSince != null && at - Number(sub.pastDueSince) > PAST_DUE_PAUSE_DAYS * DAY_MS)
    throw billingError("payment_overdue", PAYMENT_OVERDUE, { days: PAST_DUE_PAUSE_DAYS }, { current });
  // 免费邮箱注册的专业版试用（B10；设计 8.1）：只能用经济、标准档；Kumi 模型每天（UTC 自然日）最多 TRIAL_FREEMAIL_DAILY_CREDITS 积分
  if (o.managed && sub.status === "trialing" && Number(sub.freeMailTrial)) {
    if (o.tier && !FREEMAIL_TRIAL_TIERS.includes(o.tier)) throw billingError("plan_required", FREEMAIL_TIER, { tier: TIER_LABEL[o.tier] }, { feature: "model_tier", current, plan: "pro" });
    const dayStart = Math.floor(at / DAY_MS) * DAY_MS;
    if ((await kumiModelMilli(ws, dayStart, at + 1)) >= TRIAL_FREEMAIL_DAILY_CREDITS * CREDIT_MILLI)
      throw billingError("credits_exhausted", FREEMAIL_DAILY, { n: TRIAL_FREEMAIL_DAILY_CREDITS }, { current, limit: TRIAL_FREEMAIL_DAILY_CREDITS });
  }
  if (b.overdraftLimit >= UNLIMITED_MILLI || (await creditsUnlimited(ws))) return;
  if (b.included + b.purchased <= 0) throw billingError("credits_exhausted", o.managed ? CREDITS_EXHAUSTED : SANDBOX_EXHAUSTED, {}, { current });
}

/** Agent / 起草 / 标题 / 评判用的模型连接 → canStart：Kumi 模型按所选模型（空 = 连接的默认模型）的档位 */
export async function canStartWithProvider(ctx: Context, provider: Pick<Resource, "data"> | null | undefined, model?: string | null, o: { sandbox?: boolean } = {}): Promise<void> {
  const managed = provider?.data?.protocol === "kumi";
  if (!managed && !o.sandbox) return;
  const m = managed ? managedModel(String(model || provider?.data?.model || "")) : undefined;
  await canStart(ctx, { managed, ...(m ? { tier: m.tier } : {}), ...(o.sandbox ? { sandbox: true } : {}) });
}

/**
 * 这个工作空间现在能用哪些 Kumi 模型档位（模型选择框的 allowed，与 canStart 的档位判断同一规则）：套餐的 modelTiers；
 * 免费邮箱注册的试用再收窄到经济、标准档。requires：不能用的档位升级到哪个套餐就能用（选项上写「{套餐}可用」）。
 */
export async function modelTierAccess(workspaceId: string): Promise<{ allowed: ModelTier[]; requires: Partial<Record<ModelTier, PlanId>> }> {
  const sub = await subscriptionOf(workspaceId);
  const current = planOfRow(sub);
  let allowed = [...(await entitlements(workspaceId)).modelTiers];
  const freeMail = sub.status === "trialing" && Number(sub.freeMailTrial) > 0;
  if (freeMail) allowed = allowed.filter((t) => FREEMAIL_TRIAL_TIERS.includes(t));
  const requires: Partial<Record<ModelTier, PlanId>> = {};
  for (const t of ["economy", "standard", "premium", "flagship"] as ModelTier[]) {
    if (allowed.includes(t)) continue;
    const p = freeMail ? "pro" : await planWithTier(t, current);
    if (p) requires[t] = p;
  }
  return { allowed, requires };
}

/** 是不是「积分已用完」的 402 */
export const isCreditsExhausted = (e: unknown): boolean => e instanceof ApiError && e.status === 402 && e.code === "credits_exhausted";

// ---------------------------------------------------------------- 发放 / 扣回 / 换套餐

/** 余额变多以后，已经不成立的提醒标记清掉（买了积分之后再用完还会再提醒） */
function relaxNotified(n: Notified, available: number, used: number, overdraft: number): Notified {
  const next = { ...n };
  // 预计用完的提前提醒（B 定价透明）：余额变了就重新判断，之后仍会在周期结束前用完时再提醒一次
  delete next.credits_forecast;
  if (available > -overdraft) delete next.credits_out;
  if (available > 0) delete next.credits_100;
  if (!reached80(used, available)) delete next.credits_80;
  return next;
}

/**
 * 发积分：kind = period（线下到账补发本周期的每月积分）进「套餐包含」，本周期结束清零；其余（purchase 加购、grant 平台管理员发放、
 * trial 试用）进「加购」批次，expiresAt 到期作废（null = 不过期；有效期由调用方定：加购 PURCHASE_VALID_DAYS、发放默认 GRANT_VALID_DAYS_DEFAULT）。
 */
export async function grantCredits(workspaceId: string, g: { kind: GrantKind; credits: number; expiresAt: number | null; reason?: string; by?: string; invoiceId?: string; now?: number }): Promise<void> {
  const milli = Math.round(g.credits) * CREDIT_MILLI;
  if (!(milli > 0)) throw new Error("发放的积分要是正整数");
  const at = g.now ?? billingNow();
  const plan = await planCredits(workspaceId);
  await transaction(async () => {
    for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
      const b = await currentBalance(workspaceId, at, plan);
      const period = g.kind === "period";
      const included = period ? b.included + milli : b.included;
      const purchased = period ? b.purchased : b.purchased + milli;
      const monthly = period ? b.monthly + milli : b.monthly;
      const overdraftLimit = period && b.overdraftLimit < UNLIMITED_MILLI ? overdraftFor(monthly, false) : b.overdraftLimit;
      const notified = JSON.stringify(relaxNotified(parseNotified(b.notified), included + purchased, b.usedThisPeriod, overdraftLimit));
      if (!(await casUpdate(b, { included, purchased, monthly, overdraftLimit, notified }, at))) continue;
      const grantId = id("cg");
      await repo(CreditGrants).insert({
        id: grantId,
        workspaceId,
        kind: g.kind,
        amount: milli,
        // 「套餐包含」的剩余记在余额行的 included 上，这一行只留记录
        remaining: period ? 0 : milli,
        expiresAt: period ? b.periodEnd : g.expiresAt,
        invoiceId: g.invoiceId ?? null,
        reason: g.reason ? g.reason.slice(0, 200) : null,
        by: g.by ?? null,
        createdAt: at,
      });
      await ledger({ workspaceId, at, delta: milli, bucket: period ? "included" : "purchased", reason: g.kind === "purchase" ? "purchase" : "grant", grantId, by: g.by ?? null, note: g.reason ?? null, balanceAfter: included + purchased });
      return;
    }
    throw new Conflict();
  });
}

/** 扣回积分（退款、发错了，平台管理员手工）：先从加购扣（后到期的先扣），不够再扣本周期套餐包含（可以扣成负数） */
export async function clawbackCredits(workspaceId: string, credits: number, o: { reason: string; by: string; now?: number }): Promise<void> {
  const milli = Math.round(credits) * CREDIT_MILLI;
  if (!(milli > 0)) throw new Error("扣回的积分要是正整数");
  const at = o.now ?? billingNow();
  const plan = await planCredits(workspaceId);
  await transaction(async () => {
    for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
      const b = await currentBalance(workspaceId, at, plan);
      let rest = milli;
      const takes: { g: CreditGrantRow; take: number }[] = [];
      for (const g of (await liveGrants(workspaceId, at)).reverse()) {
        if (rest <= 0) break;
        const take = Math.min(rest, Number(g.remaining));
        takes.push({ g, take });
        rest -= take;
      }
      const fromPurchased = milli - rest;
      const included = b.included - rest;
      const purchased = Math.max(0, b.purchased - fromPurchased);
      if (!(await casUpdate(b, { included, purchased }, at))) continue;
      let after = b.included + b.purchased;
      for (const { g, take } of takes) {
        await setRemaining(g, Number(g.remaining) - take);
        after -= take;
        await ledger({ workspaceId, at, delta: -take, bucket: "purchased", reason: "clawback", grantId: g.id, by: o.by, note: o.reason, balanceAfter: after });
      }
      if (rest > 0) {
        after -= rest;
        await ledger({ workspaceId, at, delta: -rest, bucket: "included", reason: "clawback", by: o.by, note: o.reason, balanceAfter: after });
      }
      return;
    }
    throw new Conflict();
  });
}

/**
 * 不限额度（「内部」套餐）：以权益的 monthlyCredits === null 为准。余额行的 overdraftLimit 不能当依据——新建工作空间时
 * （subscriptions.ts insertInitialRows）内部套餐记的是 0，要等换套餐或周期结转才变成 UNLIMITED_MILLI（走查 12 N2：用量页因此写「还剩 0 · 已用完」）。
 * 用量页、预计用完、余额视图、能否开始都走这一个判断。
 */
export async function creditsUnlimited(workspaceId: string): Promise<boolean> {
  return (await entitlements(workspaceId)).monthlyCredits === null;
}

/** 余额（界面用，积分向上取整）。「内部」套餐：overdraftLimit 记 0、unlimited = true（creditsUnlimited） */
export async function balanceView(workspaceId: string, at: number = billingNow()): Promise<BalanceView> {
  const b = await ensurePeriod(workspaceId, at);
  const unlimited = b.overdraftLimit >= UNLIMITED_MILLI || (await creditsUnlimited(workspaceId));
  const reason = b.pausedReason === "dispute" || b.pausedReason === "overdue" ? b.pausedReason : "velocity";
  // 试用积分单独算出来（都在加购那一档里）：界面把「试用积分」和真正买的「加购」分开写
  const trialMilli = b.purchased > 0 ? (await repo(CreditGrants).find({ where: { workspaceId, kind: "trial", remaining: MoreThan(0) }, select: { id: true, remaining: true, expiresAt: true } })).filter((g) => g.expiresAt == null || Number(g.expiresAt) > at).reduce((n, g) => n + Number(g.remaining), 0) : 0;
  return {
    periodStart: b.periodStart,
    periodEnd: b.periodEnd,
    monthly: displayCredits(b.monthly),
    included: displayCredits(b.included),
    purchased: displayCredits(b.purchased),
    trial: displayCredits(Math.min(trialMilli, Math.max(0, b.purchased))),
    available: displayCredits(b.included + b.purchased),
    overdraftLimit: unlimited ? 0 : displayCredits(b.overdraftLimit),
    usedThisPeriod: displayCredits(b.usedThisPeriod),
    unlimited,
    paused: b.pausedAt ? { at: b.pausedAt, reason } : null,
  };
}

/** 毫积分 × 剩余比例（整数运算，向下取整） */
const prorate = (milli: number, left: number, total: number): number =>
  total > 0 && left > 0 ? Number((BigInt(Math.round(milli)) * BigInt(Math.round(Math.min(left, total)))) / BigInt(Math.round(total))) : 0;

/**
 * 换套餐时的积分（设计 6.5）：升级立即补「新旧月积分之差 × 本周期剩余比例」（流水 upgrade），本周期的每月积分与透支额度按新套餐记；
 * 降级不动（下期按新额度）。换成「内部」= 不设限；从「内部」换到别的套餐：本周期套餐包含 = 新月积分 × 剩余比例（流水 adjust）。
 * 调用前先改好订阅并 invalidateEntitlements（B5 / B9）。
 */
export async function applyPlanChangeCredits(workspaceId: string, from: PlanId, to: PlanId, at: number): Promise<void> {
  const fromM = (await planAt(from)).entitlements.monthlyCredits;
  const toM = (await planAt(to)).entitlements.monthlyCredits;
  const plan = await planCredits(workspaceId);
  await transaction(async () => {
    for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
      const b = await currentBalance(workspaceId, at, plan);
      if (toM === null) {
        if (!(await casUpdate(b, { overdraftLimit: UNLIMITED_MILLI }, at))) continue;
        return;
      }
      const left = b.periodEnd - at;
      const total = b.periodEnd - b.periodStart;
      const toMilli = toM * CREDIT_MILLI;
      let included = b.included;
      let monthly = b.monthly;
      let reason: LedgerReason = "upgrade";
      if (fromM === null) {
        included = prorate(toMilli, left, total);
        monthly = toMilli;
        reason = "adjust";
      } else if (toM > fromM) {
        included = b.included + prorate((toM - fromM) * CREDIT_MILLI, left, total);
        monthly = toMilli;
      }
      const overdraftLimit = overdraftFor(monthly, false);
      const delta = included - b.included;
      const notified = JSON.stringify(relaxNotified(parseNotified(b.notified), included + b.purchased, b.usedThisPeriod, overdraftLimit));
      if (!(await casUpdate(b, { included, monthly, overdraftLimit, notified }, at))) continue;
      if (delta) await ledger({ workspaceId, at, delta, bucket: "included", reason, note: `${from} → ${to}`, balanceAfter: included + b.purchased });
      return;
    }
    throw new Conflict();
  });
}

/**
 * 重开积分周期（B10：试用结束转免费版、试用中付费转正式）：先作废 expireKinds 这几类还有剩余的加购批次（流水 expire，
 * 例如试用积分），再从 at 所在的周期（以订阅的 periodStart 为起点按月切）重新起算：本周期套餐包含 = 新套餐的每月积分 ×
 * 本周期剩余比例（流水 period_reset），已用、提醒、透支额度按新套餐重置。调用前先改好订阅并 invalidateEntitlements。
 */
export async function restartPeriod(workspaceId: string, at: number = billingNow(), o: { expireKinds?: GrantKind[] } = {}): Promise<void> {
  const plan = await planCredits(workspaceId);
  await transaction(async () => {
    for (let attempt = 0; attempt < DEDUCT_MAX_RETRIES; attempt++) {
      const b = await currentBalance(workspaceId, at, plan);
      const kill: CreditGrantRow[] = o.expireKinds?.length
        ? await repo(CreditGrants).find({ where: { workspaceId, kind: In(o.expireKinds), remaining: MoreThan(0) }, order: { createdAt: "ASC" } })
        : [];
      const killed = kill.reduce((s, g) => s + Number(g.remaining), 0);
      const p = periodAt(plan.anchor && plan.anchor <= at ? plan.anchor : at, at);
      const included = plan.unlimited ? 0 : prorate(plan.monthly, p.end - at, p.end - p.start);
      const purchased = Math.max(0, b.purchased - killed);
      const patch: Partial<CreditBalanceRow> = { periodStart: p.start, periodEnd: p.end, monthly: plan.monthly, included, purchased, overdraftLimit: overdraftFor(plan.monthly, plan.unlimited), usedThisPeriod: 0, notified: "{}" };
      if (!(await casUpdate(b, patch, at))) continue;
      let after = b.included + b.purchased;
      for (const g of kill) {
        const left = Number(g.remaining);
        await setRemaining(g, 0);
        after -= left;
        await ledger({ workspaceId, at, delta: -left, bucket: "purchased", reason: "expire", grantId: g.id, note: g.kind, balanceAfter: after });
      }
      if (included !== b.included) {
        after += included - b.included;
        await ledger({ workspaceId, at, delta: included - b.included, bucket: "included", reason: "period_reset", balanceAfter: after });
      }
      return;
    }
    throw new Conflict();
  });
}
