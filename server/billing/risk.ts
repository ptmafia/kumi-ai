// 风控与对账（计划 B10；设计 6.6、8.2）。
//
// 速度熔断（billingTick 的 velocity 步骤）：一个工作空间最近 1 小时 Kumi 模型用量 > VELOCITY_MIN_CREDITS_PER_HOUR 积分，
// 且 > 近 7 天小时均值 × VELOCITY_FACTOR → 暂停 Kumi 模型（credit_balances.pausedAt，canStart 回 402 models_paused），
// 通知所有者与平台管理员；平台管理员在「订阅」里恢复（B9 清 pausedAt、写 billing.models.resume）。恢复后不会因为暂停前那一小时
// 再被停：「最近 1 小时」从上一次暂停的时刻之后算起。「内部」套餐（不设限）不熔断。
//
// 拒付（webhooks.ts 的 setDisputeHandler）：暂停 Kumi 模型（原因 dispute）+ 卡指纹进黑名单（trial_claims 的 card_block:<指纹>，
// workspaceId 写来源）。首次绑卡（setCardBoundHandler）记 card:<指纹>（第一个绑这张卡的工作空间）；绑的卡在黑名单里 → 同样暂停。
// 卡指纹从拒付对象的 payment_method_details.card.fingerprint 取；取不到时用这个工作空间绑过的卡。
//
// 对账（billingTick 的 reconcile 步骤，设计 6.6）：Σ credit_ledger.delta = 余额（included + purchased）、Σ usage_events.credits =
// −Σ 流水里的 usage、未作废的加购批次剩余之和 = purchased、已付的积分包账单都发了积分、已付的订阅账单对应的订阅不再「等待到账」。
// 不一致只告警（审计 billing.reconcile + 通知平台管理员），不自动改数；同一处不一致只报一次（idempotency 表认领）。
import { createHash } from "node:crypto";
import { In, IsNull, Like, Not } from "typeorm";
import { msg, translate, LOCALES, type Locale } from "../../shared/i18n/index.ts";
import { CREDIT_MILLI, VELOCITY_FACTOR, VELOCITY_MIN_CREDITS_PER_HOUR } from "../../shared/billing/types.ts";
import { afterTx, repo } from "../db/data-source.ts";
import { Audit, BillingInvoices, BillingSubscriptions, CreditBalances, CreditGrants, CreditLedger, Memberships, TrialClaims, UsageEvents, Users, Workspaces } from "../db/entities.ts";
import { notify, type BillingNotificationEvent } from "../assets/notifications.ts";
import { mailConfigured, sendNoticeMail } from "../mail.ts";
import { isPlatformAdmin } from "../platform-admin.ts";
import { audit } from "../store.ts";
import { log } from "../log.ts";
import { billingNow } from "./clock.ts";
import { ensurePeriod, kumiModelMilli } from "./credits.ts";
import { notifyBillingOwners, systemCtx } from "./lifecycle.ts";
import { entitlements } from "./subscriptions.ts";
import { registerBillingStep } from "./tick.ts";
import { claimKey, once } from "./trial.ts";
import { setCardBoundHandler, setDisputeHandler } from "./webhooks.ts";

const HOUR_MS = 3_600_000;
const WEEK_HOURS = 7 * 24;

// ---------------------------------------------------------------- 平台管理员

const envList = (v: string | undefined, lower = false) =>
  String(v ?? "")
    .split(",")
    .map((e) => (lower ? e.trim().toLowerCase() : e.trim()))
    .filter(Boolean);

/** 平台管理员的用户 ID（PLATFORM_ADMIN_USER_IDS ∪ 已验证邮箱的 PLATFORM_ADMIN_EMAILS，与 isPlatformAdmin 同一规则） */
export async function platformAdminUserIds(): Promise<string[]> {
  const ids = new Set(envList(process.env.PLATFORM_ADMIN_USER_IDS));
  const emails = envList(process.env.PLATFORM_ADMIN_EMAILS, true);
  if (emails.length) {
    const users = await repo(Users).find({ where: { emailVerifiedAt: Not(IsNull()) }, select: { id: true, email: true } });
    for (const u of users) if (emails.includes(String(u.email).trim().toLowerCase()) && (await isPlatformAdmin(u.id))) ids.add(u.id);
  }
  return [...ids];
}

const ADMIN_MAIL: Partial<Record<BillingNotificationEvent, { subject: string; text: string }>> = {
  models_paused: { subject: msg("Kumi 平台：工作空间的 Kumi 模型已自动暂停"), text: msg("工作空间「{workspace}」（{workspaceId}）的 Kumi 模型已自动暂停（{reason}）。请在平台管理「订阅」里核对后恢复。") },
  reconcile_mismatch: { subject: msg("Kumi 平台：积分账目对不上"), text: msg("工作空间「{workspace}」（{workspaceId}）的积分账目对不上（{check}：应为 {expected}，实际 {actual}）。系统没有自动改数，请在平台管理「订阅」里核对。") },
};
const REASON_TEXT: Record<string, string> = { velocity: msg("用量异常"), dispute: msg("收到拒付") };
const CHECK_TEXT: Record<string, string> = {
  ledger_balance: msg("流水合计与余额"),
  usage_ledger: msg("用量与扣减"),
  grants_purchased: msg("加购批次与加购余额"),
  invoice_credits: msg("已付积分包账单与发放"),
  invoice_subscription: msg("已付订阅账单与订阅状态"),
};
const localeOf = (l: string | null | undefined): Locale => ((LOCALES as readonly string[]).includes(String(l)) ? (l as Locale) : "zh");

/**
 * 通知平台管理员（站内通知 + 邮件）：平台管理员在这个工作空间里就发到这里，否则发到他所在的每个工作空间（看得到铃铛的地方）；
 * data 带 admin: true、wsName、workspaceId。邮件在事务提交后发（没配邮件服务时跳过）。失败只记日志。
 */
export async function notifyPlatformAdmins(workspaceId: string, event: BillingNotificationEvent, data: Record<string, string | number> = {}): Promise<void> {
  try {
    const admins = await platformAdminUserIds();
    if (!admins.length) return void log.warn("计费告警没有平台管理员可通知（PLATFORM_ADMIN_USER_IDS 未设置）", { workspaceId, event, ...data });
    const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } });
    const wsName = ws?.name ?? workspaceId;
    for (const userId of admins) {
      const mine = await repo(Memberships).find({ where: { userId }, select: { workspaceId: true, userId: true }, take: 20 });
      const targets = mine.some((m) => m.workspaceId === workspaceId) ? [workspaceId] : mine.map((m) => m.workspaceId);
      for (const t of targets) await notify({ workspaceId: t, userId, actorId: "system", kind: "billing", assetId: null, data: { ...data, event, admin: true, wsName, workspaceId } });
    }
    const tpl = ADMIN_MAIL[event];
    if (!tpl || !mailConfigured()) return;
    const users = await repo(Users).find({ where: { id: In(admins) }, select: { id: true, email: true, locale: true } });
    afterTx(() => {
      void (async () => {
        for (const u of users) {
          if (!u.email) continue;
          const locale = localeOf(u.locale);
          const params: Record<string, string | number> = { ...data, workspace: wsName, workspaceId };
          if (typeof data.reason === "string" && REASON_TEXT[data.reason]) params.reason = translate(locale, REASON_TEXT[data.reason]!);
          if (typeof data.check === "string" && CHECK_TEXT[data.check]) params.check = translate(locale, CHECK_TEXT[data.check]!);
          await sendNoticeMail({ to: u.email, subject: translate(locale, tpl.subject, params), text: translate(locale, tpl.text, params), locale });
        }
      })().catch((e) => log.warn("平台管理员告警邮件没有发出", { workspaceId, event, err: e }));
    });
  } catch (e) {
    log.warn("通知平台管理员失败", { workspaceId, event, err: e });
  }
}

// ---------------------------------------------------------------- 暂停 Kumi 模型

export type PauseReason = "velocity" | "dispute";

/**
 * 暂停 Kumi 模型（与平台托管沙箱）：条件更新 WHERE pausedAt IS NULL（已暂停的不再动、不重复通知）。成功时写审计 billing.models.pause
 * （detail.at 是计费时钟的时刻，速度熔断据此跳过暂停前的用量）、通知所有者与平台管理员。返回这次是否新暂停。
 */
export async function pauseModels(workspaceId: string, reason: PauseReason, at: number, detail: Record<string, string | number> = {}): Promise<boolean> {
  await ensurePeriod(workspaceId, at);
  const r = await repo(CreditBalances).update({ workspaceId, pausedAt: IsNull() }, { pausedAt: at, pausedReason: reason });
  if (!r.affected) return false;
  await audit(systemCtx(workspaceId), "billing.models.pause", workspaceId, { reason, at, ...detail });
  await notifyBillingOwners(workspaceId, "models_paused", { reason });
  await notifyPlatformAdmins(workspaceId, "models_paused", { reason });
  return true;
}

/** 上一次暂停的时刻（计费时钟；审计 billing.models.pause 的 detail.at），没有暂停过时 0 */
async function lastPausedAt(workspaceId: string): Promise<number> {
  const row = await repo(Audit).findOne({ where: { workspaceId, action: "billing.models.pause" }, order: { seq: "DESC" }, select: { seq: true, detail: true } });
  if (!row) return 0;
  try {
    return Number(JSON.parse(row.detail)?.at) || 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------- 速度熔断

/** 速度熔断（每小时）：返回这次暂停了几个工作空间 */
export async function velocityTick(now: number): Promise<number> {
  const min = VELOCITY_MIN_CREDITS_PER_HOUR * CREDIT_MILLI;
  const candidates = await repo(UsageEvents)
    .createQueryBuilder("u")
    .select("u.workspaceId", "ws")
    .addSelect("COALESCE(SUM(u.credits), 0)", "total")
    .where("u.kind = :kind AND u.managed = 1 AND u.at >= :from AND u.at < :to", { kind: "model", from: now - HOUR_MS, to: now })
    .groupBy("u.workspaceId")
    .having("SUM(u.credits) > :min", { min })
    .getRawMany<{ ws: string; total: string | number }>();
  let n = 0;
  for (const c of candidates) {
    const ws = String(c.ws);
    try {
      const b = await repo(CreditBalances).findOne({ where: { workspaceId: ws }, select: { workspaceId: true, pausedAt: true } });
      if (b?.pausedAt != null) continue;
      if ((await entitlements(ws)).monthlyCredits === null) continue;
      const from = Math.max(now - HOUR_MS, (await lastPausedAt(ws)) + 1);
      const recent = await kumiModelMilli(ws, from, now);
      if (recent <= min) continue;
      const base = await kumiModelMilli(ws, now - HOUR_MS - WEEK_HOURS * HOUR_MS, now - HOUR_MS);
      // recent > (base / 168) × 10，整数比较
      if (recent * WEEK_HOURS <= base * VELOCITY_FACTOR) continue;
      const lastHour = Math.ceil(recent / CREDIT_MILLI);
      const hourlyAvg = Math.ceil(base / WEEK_HOURS / CREDIT_MILLI);
      if (await pauseModels(ws, "velocity", now, { lastHour, hourlyAvg })) n++;
    } catch (e) {
      log.warn("速度熔断检查失败", { workspaceId: ws, err: e });
    }
  }
  return n;
}

// ---------------------------------------------------------------- 拒付与卡指纹

const fingerprintOf = (o: any): string | null => {
  const fp = o?.payment_method_details?.card?.fingerprint ?? o?.charge?.payment_method_details?.card?.fingerprint ?? o?.evidence_details?.card?.fingerprint;
  return typeof fp === "string" && fp ? fp : null;
};

/** 这张卡在不在拒付黑名单里 */
export async function isCardBlocked(fingerprint: string): Promise<boolean> {
  return repo(TrialClaims).exists({ where: { key: `card_block:${fingerprint}`.slice(0, 255) } });
}

/** 收到拒付（在 webhook 的事务里）：卡指纹进黑名单、暂停 Kumi 模型（待人工处理） */
export async function handleDispute(workspaceId: string, dispute: any): Promise<void> {
  const at = billingNow();
  const fps = new Set<string>();
  const fp = fingerprintOf(dispute);
  if (fp) fps.add(fp);
  else for (const c of await repo(TrialClaims).find({ where: { workspaceId, key: Like("card:%") }, select: { key: true } })) fps.add(c.key.slice("card:".length));
  for (const f of fps) await claimKey(`card_block:${f}`.slice(0, 255), workspaceId, "stripe", at);
  await pauseModels(workspaceId, "dispute", at, { dispute: String(dispute?.id ?? ""), cards: fps.size });
}

/** 绑卡（订阅落库时）：第一个绑这张卡的工作空间记 card:<指纹>；卡在黑名单里 → 暂停 Kumi 模型 */
export async function handleCardBound(workspaceId: string, fingerprint: string): Promise<void> {
  const at = billingNow();
  await claimKey(`card:${fingerprint}`.slice(0, 255), workspaceId, "stripe", at);
  if (await isCardBlocked(fingerprint)) await pauseModels(workspaceId, "dispute", at, { blockedCard: 1 });
}

// ---------------------------------------------------------------- 对账

export type ReconcileCheck = "ledger_balance" | "usage_ledger" | "grants_purchased" | "invoice_credits" | "invoice_subscription";
export type ReconcileProblem = { workspaceId: string; check: ReconcileCheck; expected: number; actual: number; ref?: string };

const num = (v: unknown) => Number(v ?? 0) || 0;

async function sumBy(entity: any, alias: string, column: string, where: string, params: Record<string, unknown> = {}): Promise<Map<string, number>> {
  const qb = repo(entity).createQueryBuilder(alias).select(`${alias}.workspaceId`, "ws").addSelect(`COALESCE(SUM(${alias}.${column}), 0)`, "total");
  if (where) qb.where(where, params);
  const rows = await qb.groupBy(`${alias}.workspaceId`).getRawMany<{ ws: string; total: string | number }>();
  return new Map(rows.map((r) => [String(r.ws), num(r.total)]));
}

/**
 * 核对全部工作空间的积分与账单（只读）。余额行从没动过的（version = 0：新建以来没读过，还没补「open」流水）不核对流水。
 * 金额都是毫积分。
 */
export async function reconcile(): Promise<ReconcileProblem[]> {
  const out: ReconcileProblem[] = [];
  const balances = await repo(CreditBalances).find({ select: { workspaceId: true, included: true, purchased: true, version: true } });
  const ledger = await sumBy(CreditLedger, "l", "delta", "");
  const usageLedger = await sumBy(CreditLedger, "l", "delta", "l.reason = :r", { r: "usage" });
  const usage = await sumBy(UsageEvents, "u", "credits", "u.credits > 0");
  const grants = await sumBy(CreditGrants, "g", "remaining", "g.kind <> :k", { k: "period" });
  for (const b of balances) {
    const ws = b.workspaceId;
    const balance = num(b.included) + num(b.purchased);
    if (num(b.version) > 0 && (ledger.get(ws) ?? 0) !== balance) out.push({ workspaceId: ws, check: "ledger_balance", expected: balance, actual: ledger.get(ws) ?? 0 });
    if ((grants.get(ws) ?? 0) !== num(b.purchased)) out.push({ workspaceId: ws, check: "grants_purchased", expected: num(b.purchased), actual: grants.get(ws) ?? 0 });
  }
  for (const [ws, used] of usage) {
    const deducted = 0 - (usageLedger.get(ws) ?? 0) || 0;
    if (deducted !== used) out.push({ workspaceId: ws, check: "usage_ledger", expected: used, actual: deducted });
  }
  // 已付的积分包账单：都有发放批次（credit_grants.invoiceId）
  const paidPacks = await repo(BillingInvoices).find({ where: { kind: "credits", status: "paid" }, select: { id: true, workspaceId: true, number: true } });
  if (paidPacks.length) {
    const granted = new Set((await repo(CreditGrants).find({ where: { invoiceId: In(paidPacks.map((i) => i.id)) }, select: { id: true, invoiceId: true } })).map((g) => g.invoiceId));
    for (const i of paidPacks) if (!granted.has(i.id)) out.push({ workspaceId: i.workspaceId, check: "invoice_credits", expected: 1, actual: 0, ref: i.number });
  }
  // 已付的线下订阅账单：订阅不应还停在「等待到账」
  const pending = await repo(BillingSubscriptions).find({ where: { status: "pending_payment" }, select: { id: true, workspaceId: true } });
  if (pending.length) {
    const paid = await repo(BillingInvoices).find({ where: { workspaceId: In(pending.map((s) => s.workspaceId)), kind: "subscription", channel: "offline", status: "paid" }, select: { id: true, workspaceId: true, number: true, paidAt: true, updatedAt: true } });
    const subs = new Map((await repo(BillingSubscriptions).find({ where: { id: In(pending.map((s) => s.id)) }, select: { id: true, workspaceId: true, updatedAt: true } })).map((s) => [s.workspaceId, s]));
    for (const i of paid) {
      const s = subs.get(i.workspaceId);
      // 订阅在这张账单付款之后又开了新的付款通知书（又进了 pending_payment）是正常的
      if (s && num(s.updatedAt) <= num(i.updatedAt)) out.push({ workspaceId: i.workspaceId, check: "invoice_subscription", expected: 1, actual: 0, ref: i.number });
    }
  }
  return out;
}

const problemKey = (p: ReconcileProblem) => `reconcile:${createHash("sha256").update(`${p.check}|${p.ref ?? ""}|${p.expected}|${p.actual}`).digest("hex").slice(0, 32)}`;

/** 对账（每小时）：新发现的不一致写审计 billing.reconcile、通知平台管理员；返回新告警条数 */
export async function reconcileTick(now: number): Promise<number> {
  let n = 0;
  for (const p of await reconcile()) {
    if (!(await once(p.workspaceId, problemKey(p), now))) continue;
    n++;
    log.warn("billing: 对账不一致", { ...p });
    await audit(systemCtx(p.workspaceId), "billing.reconcile", p.workspaceId, { ...p });
    await notifyPlatformAdmins(p.workspaceId, "reconcile_mismatch", {
      check: p.check,
      expected: p.check.startsWith("invoice_") ? p.expected : Math.ceil(p.expected / CREDIT_MILLI),
      actual: p.check.startsWith("invoice_") ? p.actual : Math.ceil(p.actual / CREDIT_MILLI),
      ...(p.ref ? { ref: p.ref } : {}),
    });
  }
  return n;
}

registerBillingStep("velocity", velocityTick);
// 对账只告警、不迁移状态：不计入 billingTick 的迁移次数
registerBillingStep("reconcile", async (now) => {
  await reconcileTick(now);
  return 0;
});
setDisputeHandler(handleDispute);
setCardBoundHandler(handleCardBound);
