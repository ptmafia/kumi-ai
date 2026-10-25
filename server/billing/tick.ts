// 每小时一次的 billingTick（设计 6.6；B5，B10 追加试用与风控步骤）。主会话裁定：不另起定时器，登记到通用定时任务
// （server/engine/scheduler.ts 的 registerJobKind / ensureJob）：一个平台级任务（workspaceId = "_platform"），每小时跑一次所有步骤。
// 每一步都是条件更新（WHERE status = 旧状态 / updatedAt = 读到的值），多实例同时跑也只生效一次；定时任务本身也是条件认领。
// 测试直接调 billingTick(now)（可注入时钟）。
import { LessThanOrEqual } from "typeorm";
import { msg } from "../../shared/i18n/index.ts";
import { workspaceTimezone } from "../workspace-timezone.ts";
import { planOfRow, subscriptionOf } from "./subscriptions.ts";
import { repo } from "../db/data-source.ts";
import { BillingSubscriptions, CreditBalances, Memberships } from "../db/entities.ts";
import { ensureJob, registerJobKind } from "../engine/scheduler.ts";
import { log } from "../log.ts";
import { FORECAST_NOTICE_DAYS, PAST_DUE_DOWNGRADE_DAYS } from "../../shared/billing/types.ts";
import { notify } from "../assets/notifications.ts";
import { claimForecastNotice } from "./credits.ts";
import { creditForecast, SOURCE_LABEL } from "./usage.ts";
import { stripeChannel } from "./channels/index.ts";
import { fakeStripeRenewals } from "./channels/stripe-fake.ts";
import { notifyBillingOwners, toFree } from "./lifecycle.ts";
import { offlineOverdue, offlineRenewals } from "./offline.ts";
import { stripeMode } from "./stripe-config.ts";

export const BILLING_JOB = "billing_tick";
/** 平台级任务挂在这个「工作空间」名下（scheduled_jobs 按工作空间 + 种类 + 键唯一） */
export const BILLING_JOB_WORKSPACE = "_platform";
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const steps = new Map<string, (now: number) => Promise<number>>();

/** 登记一个步骤：返回这一步做了几次状态迁移。同名覆盖（热重载、测试重复登记）。按登记顺序执行 */
export function registerBillingStep(name: string, fn: (now: number) => Promise<number>): void {
  steps.set(name, fn);
}

/** 依次跑所有步骤；某一步失败记日志，不影响其他步骤 */
export async function billingTick(now: number = Date.now()): Promise<{ transitions: number }> {
  let transitions = 0;
  for (const [name, fn] of steps) {
    try {
      transitions += await fn(now);
    } catch (e) {
      log.warn("billingTick 步骤失败", { step: name, err: e });
    }
  }
  return { transitions };
}

registerJobKind(BILLING_JOB, {
  timeoutMs: 15 * 60_000,
  async handler(_ctx, _job, o) {
    await billingTick(o.now);
    return { nextRunAt: o.now + HOUR_MS };
  },
});

/** 确保平台级的 billingTick 任务在（幂等；server/index.ts 在 startScheduler 之前调）。返回停止函数（任务在表里，停机由调度器统一处理） */
export function startBillingTick(): () => void {
  void ensureJob(BILLING_JOB_WORKSPACE, BILLING_JOB, "hourly", Date.now()).catch((e) => log.error("登记 billingTick 定时任务失败", { err: e }));
  return () => {};
}

// ---------------------------------------------------------------- 内置步骤（B5）

/** 打桩模式：「Stripe 那边」的续费（推进周期、扣款成功 / 失败、期末取消），事件经 webhook 落库 */
registerBillingStep("stripe_fake", async (now) => (stripeMode() === "fake" ? fakeStripeRenewals(now) : 0));

/** 线下订阅到期前 7 天生成下一期付款通知书并提醒 */
registerBillingStep("offline_renew", offlineRenewals);

/** 线下订阅到期没付：进入逾期 */
registerBillingStep("offline_overdue", offlineOverdue);

/** 取消的订阅到期：转免费版。Stripe 的以 customer.subscription.deleted 为准，这里多等一天兜底（webhook 丢了也能转） */
registerBillingStep("canceled", async (now) => {
  const rows = await repo(BillingSubscriptions).find({ where: { status: "canceled", cancelAt: LessThanOrEqual(now) }, take: 500 });
  let n = 0;
  for (const s of rows) {
    if (s.channel === "stripe" && Number(s.cancelAt) + DAY_MS > now) continue;
    if (await toFree(s.workspaceId, { now, reason: "canceled" })) n++;
  }
  return n;
});

/** 逾期 30 天：降为免费版（Stripe 订阅同时立即取消，不再扣款）。14–30 天的暂停不落库，由 overdueStage 按 pastDueSince 现算 */
registerBillingStep("past_due", async (now) => {
  const rows = await repo(BillingSubscriptions).find({ where: { status: "past_due", pastDueSince: LessThanOrEqual(now - PAST_DUE_DOWNGRADE_DAYS * DAY_MS) }, take: 500 });
  let n = 0;
  for (const s of rows) {
    if (s.channel === "stripe" && s.subscriptionRef) await stripeChannel().cancelNow(s).catch((e) => log.warn("逾期降级时取消 Stripe 订阅失败", { workspaceId: s.workspaceId, err: e }));
    if (await toFree(s.workspaceId, { now, reason: "past_due" })) n++;
    else {
      // 打桩时 cancelNow 已经经 webhook 转了免费版：也算这一次迁移
      const fresh = await repo(BillingSubscriptions).findOneBy({ id: s.id });
      if (fresh?.plan === "free" && s.plan !== "free") n++;
    }
  }
  return n;
});

// ---------------------------------------------------------------- 预计用完的提前提醒（B 定价透明）

/** 只看最近这么久余额有变动的工作空间（没在用的不会突然用完） */
const FORECAST_ACTIVE_MS = 2 * HOUR_MS;
const FORECAST_BATCH = 500;
/** 一次检查最多翻这么多页（保护；正常一页就够） */
const FORECAST_MAX_PAGES = 40;
/** 邮件里的日期按工作空间的时区写（与站内铃铛按浏览器本地时间写同一天） */
const dayIn = (ms: number, tz: string) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
};
const NEXT_PAID = msg("可以提前买积分或升级；");
const NEXT_FREE = msg("可以提前升级（免费版不能买积分）；");

/**
 * 按现在的用法会在周期结束前用完、且离用完不超过 FORECAST_NOTICE_DAYS 天：所有者收铃铛 + 邮件（能买积分、升级的人），
 * 编辑者收铃铛（搭自动化、规则、Agent 的人，可以调整用法；点开去「用量」）。成员、查看者不发——积分用完时他们在输入框上方看到原因。
 * 同一周期只发一次（claimForecastNotice 条件更新）；买积分 / 发放积分 / 换套餐后清掉标记，仍会用完时再发一次；不限额、已用完的不发。
 * 只扫最近 2 小时余额有变动、本周期还没发过预计提醒也还没用完的余额行（排除写在 SQL 里，按工作空间 id 翻页，不会被已提醒过的行占满一批）
 */
export async function forecastNotices(now: number, o: { batch?: number } = {}): Promise<number> {
  const batch = o.batch ?? FORECAST_BATCH;
  let cursor = "";
  let sent = 0;
  for (let page = 0; page < FORECAST_MAX_PAGES; page++) {
    const rows = await repo(CreditBalances)
      .createQueryBuilder("b")
      .select(["b.workspaceId"])
      .where("b.updatedAt > :since AND b.workspaceId > :cursor", { since: now - FORECAST_ACTIVE_MS, cursor })
      .andWhere("b.notified NOT LIKE :fc AND b.notified NOT LIKE :full", { fc: '%"credits_forecast"%', full: '%"credits_100"%' })
      .orderBy("b.workspaceId", "ASC")
      .limit(batch)
      .getMany();
    for (const r of rows) if (await forecastNotice(r.workspaceId, now)) sent++;
    if (rows.length < batch) break;
    cursor = rows[rows.length - 1]!.workspaceId;
  }
  return sent;
}

async function forecastNotice(workspaceId: string, now: number): Promise<boolean> {
  const f = await creditForecast(workspaceId, { at: now, locale: "zh" });
  if (!f || f.runOutAt === null || f.available <= 0 || f.runOutAt - now > FORECAST_NOTICE_DAYS * DAY_MS) return false;
  if (!(await claimForecastNotice(workspaceId, now))) return false;
  const top = f.bySource[0]?.key ?? "conversation";
  const data = { runOutAt: f.runOutAt, periodEnd: f.periodEnd, source: top };
  const tz = await workspaceTimezone(workspaceId);
  const free = planOfRow(await subscriptionOf(workspaceId)) === "free";
  await notifyBillingOwners(workspaceId, "credits_forecast", data, {
    mail: true,
    mailParams: { date: dayIn(f.runOutAt, tz), end: dayIn(f.periodEnd, tz), source: SOURCE_LABEL[top as keyof typeof SOURCE_LABEL] ?? top, next: free ? NEXT_FREE : NEXT_PAID },
  });
  for (const m of await repo(Memberships).find({ where: { workspaceId, role: "editor" }, select: { userId: true } }))
    await notify({ workspaceId, userId: m.userId, actorId: "system", kind: "billing", assetId: null, data: { ...data, event: "credits_forecast", to: "usage" } });
  return true;
}
registerBillingStep("credits_forecast", forecastNotices);
