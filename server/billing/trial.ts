// 专业版试用（计划 B10；设计 8.1）。
//
// 谁有：新建工作空间时（KUMI_BILLING_DEFAULT_PLAN=trial，生产默认），这个人、这个企业域名都没试用过 → 专业版试用 14 天、2,000 积分、
// 不要付款方式；否则免费版。一次的判定落在 trial_claims（主键唯一）：
//   email:<规范化邮箱>（小写、去掉 +后缀；gmail 去掉点）；domain:<企业邮箱域名>（免费邮箱域名不占名额）。
//   card:<卡指纹>（首次绑卡时记，第一个绑这张卡的工作空间）、card_block:<卡指纹>（拒付黑名单）由 risk.ts 写。
//   手机号一项等中国区上线手机号登录时加（docs/LAUNCH-CHECKLIST.md）。
// 并发：认领用 INSERT … ON CONFLICT DO NOTHING / INSERT IGNORE / INSERT OR IGNORE，再读回这一行看是不是自己——同一个域名两个人同时注册，
// 只有一个拿到试用（不靠异常，pg 的事务不会因唯一冲突中止）。
// 免费邮箱注册的试用：freeMailTrial = 1，只能用经济、标准档，Kumi 模型每天最多 500 积分（credits.ts 的 canStart 读）。
// 试用积分：加购批次（kind trial，expiresAt = 试用结束），每月积分记 0。
// 到期（billingTick 的 trial 步骤）：前 3 天通知 + 邮件；到期 trialing → 免费版（条件更新），试用剩余积分作废（流水 expire），
// 按免费版重开积分周期。试用中付费（Stripe 结账）：lifecycle 的 setTrialConversionHandler → 试用积分作废、按新套餐本周期剩余比例发。
import { LessThanOrEqual } from "typeorm";
import type { Locale } from "../../shared/i18n/index.ts";
import { FREE_MAIL_DOMAINS, TRIAL_CREDITS, TRIAL_DAYS, TRIAL_REMIND_DAYS, type PlanId } from "../../shared/billing/types.ts";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { BillingSubscriptions, Idempotency, TrialClaims } from "../db/entities.ts";
import { audit } from "../store.ts";
import { log } from "../log.ts";
import { planAt } from "./catalog.ts";
import { grantCredits, restartPeriod } from "./credits.ts";
import { notifyBillingOwners, setTrialConversionHandler, systemCtx, transitionSubscription } from "./lifecycle.ts";
import { insertInitialRows, invalidateEntitlements } from "./subscriptions.ts";
import { registerBillingStep } from "./tick.ts";

const DAY_MS = 86_400_000;
const KEY_MAX = 255;

// ---------------------------------------------------------------- 邮箱

/** 规范化邮箱：小写、去空白、去掉本地部分的 +后缀；gmail / googlemail 去掉点并统一成 gmail.com */
export function normalizeEmail(email: string): string {
  const e = String(email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0 || at === e.length - 1) return e;
  let local = e.slice(0, at).split("+")[0]!;
  let domain = e.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replaceAll(".", "");
  return `${local}@${domain}`;
}

export const emailDomain = (email: string): string => {
  const e = normalizeEmail(email);
  return e.includes("@") ? e.slice(e.lastIndexOf("@") + 1) : "";
};

/** 免费邮箱域名（gmail、outlook、qq、163、yahoo.co.jp……）：不占企业域名名额，试用降档 */
export const isFreeMailDomain = (domain: string): boolean => FREE_MAIL_DOMAINS.includes(domain.toLowerCase());

export type TrialEligibility = {
  eligible: boolean;
  freeMail: boolean;
  /** 要认领的 trial_claims 键 */
  keys: string[];
  /** 不能试用的原因：没有邮箱、这个邮箱试用过、这个企业域名有人试用过 */
  reason: null | "no_email" | "email" | "domain";
};

/** 这个人能不能拿到试用（只读，不认领；测试与界面说明用）。真正的判定在 startTrialIfEligible 的认领里 */
export async function trialEligibility(user: { email: string }): Promise<TrialEligibility> {
  const email = normalizeEmail(user.email);
  const domain = emailDomain(user.email);
  if (!email.includes("@") || !domain) return { eligible: false, freeMail: false, keys: [], reason: "no_email" };
  const freeMail = isFreeMailDomain(domain);
  const emailKey = `email:${email}`.slice(0, KEY_MAX);
  const domainKey = `domain:${domain}`.slice(0, KEY_MAX);
  const keys = freeMail ? [emailKey] : [emailKey, domainKey];
  if (await repo(TrialClaims).exists({ where: { key: emailKey } })) return { eligible: false, freeMail, keys, reason: "email" };
  if (!freeMail && (await repo(TrialClaims).exists({ where: { key: domainKey } }))) return { eligible: false, freeMail, keys, reason: "domain" };
  return { eligible: true, freeMail, keys, reason: null };
}

/** 认领一个键（已有就不动），读回来看是不是这个工作空间的。三库都不靠唯一冲突异常 */
export async function claimKey(key: string, workspaceId: string, userId: string, at: number): Promise<boolean> {
  await repo(TrialClaims).createQueryBuilder().insert().values({ key, workspaceId, userId, at }).orIgnore().execute();
  const row = await repo(TrialClaims).findOneBy({ key });
  return row?.workspaceId === workspaceId;
}

/**
 * 新建工作空间时（createInitialSubscription 的试用分支，在 createWorkspace 的事务里）：能试用就写专业版试用的订阅与余额、发试用积分，
 * 返回 true；不能（邮箱 / 域名已试用过、同时注册时被别人抢先）返回 false，由调用方按免费版建。
 */
export async function startTrialIfEligible(ws: { id: string; createdAt: number }, user: { id: string; email: string }, locale: Locale): Promise<boolean> {
  const el = await trialEligibility(user);
  if (!el.eligible) return false;
  const at = ws.createdAt;
  const claimed: string[] = [];
  for (const key of el.keys) {
    if (!(await claimKey(key, ws.id, user.id, at))) {
      // 被占了（多半是同一企业域名的人同时注册）：这次不算用掉这个邮箱的名额
      for (const k of claimed) await repo(TrialClaims).delete({ key: k, workspaceId: ws.id });
      return false;
    }
    claimed.push(key);
  }
  const trialEndsAt = at + TRIAL_DAYS * DAY_MS;
  await insertInitialRows(ws, locale, "pro", { patch: { status: "trialing", trialEndsAt, freeMailTrial: el.freeMail ? 1 : 0 }, monthlyMilli: 0 });
  invalidateEntitlements(ws.id);
  const credits = (await planAt("pro")).trialCredits ?? TRIAL_CREDITS;
  await grantCredits(ws.id, { kind: "trial", credits, expiresAt: trialEndsAt, reason: "trial", by: "system", now: at });
  await audit({ workspaceId: ws.id, userId: user.id, role: "owner" }, "billing.trial.start", ws.id, { plan: "pro", trialEndsAt, credits, freeMail: el.freeMail });
  return true;
}

// ---------------------------------------------------------------- 到期（billingTick）

/** 同一件事只做一次（多实例、每小时重跑）：idempotency 表认领一个键，已有 → false */
export async function once(workspaceId: string, key: string, at: number): Promise<boolean> {
  if (await repo(Idempotency).exists({ where: { workspaceId, key } })) return false;
  try {
    await repo(Idempotency).insert({ workspaceId, key, runId: "billing", sessionId: null, createdAt: at });
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);

/** 试用到期前 3 天提醒（通知 + 邮件，每个试用一次）；到期转免费版。返回状态迁移次数 */
export async function trialTick(now: number): Promise<number> {
  const rows = await repo(BillingSubscriptions).find({ where: { status: "trialing", trialEndsAt: LessThanOrEqual(now + TRIAL_REMIND_DAYS * DAY_MS) }, take: 500 });
  let n = 0;
  for (const s of rows) {
    const end = Number(s.trialEndsAt);
    if (end > now) {
      if (await once(s.workspaceId, `trial_ending:${s.id}:${end}`, now))
        await notifyBillingOwners(s.workspaceId, "trial_ending", { days: Math.max(1, Math.ceil((end - now) / DAY_MS)), date: isoDate(end) }, { mail: true });
      continue;
    }
    if (await endTrial(s.workspaceId, now)) n++;
  }
  return n;
}

/** 试用到期 → 免费版（条件更新 WHERE status = trialing，多实例只生效一次）；试用剩余积分作废，按免费版重开积分周期 */
export async function endTrial(workspaceId: string, now: number): Promise<boolean> {
  const s = await repo(BillingSubscriptions).findOneBy({ workspaceId });
  if (!s || s.status !== "trialing") return false;
  const free = await planAt("free");
  const ok = await transitionSubscription(
    s,
    "trialing",
    { plan: "free", planVersion: free.version, status: "active", interval: "none", seats: free.entitlements.editorSeatsIncluded ?? 1, price: null, periodStart: now, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, freeMailTrial: 0 },
    now,
  );
  if (!ok) return false;
  try {
    await restartPeriod(workspaceId, now, { expireKinds: ["trial"] });
  } catch (e) {
    log.warn("试用结束后重开积分周期失败（下次读余额时按免费版结转）", { workspaceId, err: e });
  }
  await audit(systemCtx(workspaceId), "billing.trial.end", workspaceId, { from: s.plan, to: "free", converted: false });
  await notifyBillingOwners(workspaceId, "trial_ended", {});
  return true;
}

/** 试用中付费（Stripe 结账落库后，订阅已是新套餐）：试用积分作废，按新套餐本周期剩余比例发 */
export async function convertTrial(workspaceId: string, to: PlanId, now: number): Promise<void> {
  await restartPeriod(workspaceId, now, { expireKinds: ["trial"] });
  await audit(systemCtx(workspaceId), "billing.trial.end", workspaceId, { to, converted: true });
}

registerBillingStep("trial", trialTick);
setTrialConversionHandler(convertTrial);
