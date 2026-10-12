// 订阅与权益（计划 §A.7；设计 5.1、5.2、6.4、9.8）。B4：读侧（subscriptionOf / entitlements / requireEntitlement / editorCount）
// 与新建工作空间时的订阅（internal / free）；B5 写侧（结账、改套餐、取消……）、B10 试用分支往这里加。
//
// 权益 = 订阅 → 套餐版本（价目表 server/billing/catalog.ts）→ 权益 → 叠加 overrides（企业合同的个别值）：
//   - 付费套餐锁版本：按订阅上的 planVersion 读（老客户的价格与权益到续约才换，决定 14）；
//   - internal / free 不锁版本（UNLOCKED_PLANS）：总是读当前上架版本，平台管理员改了清缓存后立即生效。
// 按工作空间缓存 30 秒；订阅变更（B5 / B9）调 invalidateEntitlements，价目变更（invalidateCatalog）一起清。
import { IsNull, MoreThan } from "typeorm";
import type { Locale } from "../../shared/i18n/index.ts";
import { planFrom, UNLOCKED_PLANS } from "../../shared/billing/catalog.ts";
import { CREDIT_MILLI, ENTITLEMENT_CACHE_MS, OVERDRAFT_MIN_MILLI, OVERDRAFT_RATIO, PLAN_IDS, type Entitlements, type PlanId } from "../../shared/billing/types.ts";
import { repo } from "../db/data-source.ts";
import { BillingSubscriptions, CreditBalances, Invites, Memberships, type BillingSubscriptionRow } from "../db/entities.ts";
import { log } from "../log.ts";
import { isPlatformAdmin } from "../platform-admin.ts";
import { id, now, type Context } from "../store.ts";
import { loadCatalog, onCatalogInvalidated } from "./catalog.ts";
import { billingRegion, defaultCurrency, defaultPlanSetting } from "./region.ts";
import { planLimitError } from "./limits.ts";

export type SubscriptionRow = BillingSubscriptionRow;

const warned = new Set<string>();

/** 没有订阅行时的默认（不落库）：KUMI_BILLING_DEFAULT_PLAN；trial 没法凭空判定，按 free（设计 9.8） */
function defaultSubscription(workspaceId: string): SubscriptionRow {
  const plan: PlanId = defaultPlanSetting() === "internal" ? "internal" : "free";
  const region = billingRegion();
  return {
    id: "",
    workspaceId,
    plan,
    planVersion: "",
    status: "active",
    interval: "none",
    currency: defaultCurrency(region, "zh"),
    region,
    seats: 0,
    price: null,
    overrides: null,
    periodStart: 0,
    periodEnd: null,
    trialEndsAt: null,
    cancelAt: null,
    scheduled: null,
    previous: null,
    channel: "none",
    customerRef: null,
    subscriptionRef: null,
    paymentMethod: null,
    billingDetails: null,
    pastDueSince: null,
    freeMailTrial: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** 工作空间的订阅；没有行时按 KUMI_BILLING_DEFAULT_PLAN 规则返回默认（不落库），每个工作空间记一次告警 */
export async function subscriptionOf(workspaceId: string): Promise<SubscriptionRow> {
  const row = await repo(BillingSubscriptions).findOneBy({ workspaceId });
  if (row) return row;
  if (!warned.has(workspaceId)) {
    warned.add(workspaceId);
    log.warn("billing: 工作空间没有订阅行，按默认套餐处理", { workspaceId });
  }
  return defaultSubscription(workspaceId);
}

const isPlanId = (p: string): p is PlanId => (PLAN_IDS as readonly string[]).includes(p);

/** 订阅上的套餐（库里是认不出的值时按 free：权益最少，不会多给） */
export const planOfRow = (sub: Pick<SubscriptionRow, "plan">): PlanId => (isPlanId(sub.plan) ? sub.plan : "free");

/**
 * 新建工作空间时写订阅与余额（在 createWorkspace 的事务里调用；本仓库的事务经 AsyncLocalStorage 传递，tx 参数只为签名一致）。
 * 套餐：o.plan = "internal" 且建的人是平台管理员 → internal（不是平台管理员时忽略）；否则按 KUMI_BILLING_DEFAULT_PLAN：
 * internal → internal，free → free，trial → 专业版试用（B10，server/billing/trial.ts：这个人、这个企业域名都没试用过才给，否则免费版）。
 */
export async function createInitialSubscription(_tx: unknown, ws: { id: string; createdAt: number }, user: { id: string; email: string }, locale: Locale, o: { plan?: "internal" } = {}): Promise<void> {
  const setting = defaultPlanSetting();
  const internal = (o.plan === "internal" && (await isPlatformAdmin(user.id))) || setting === "internal";
  if (!internal && setting === "trial") {
    const { startTrialIfEligible } = await import("./trial.ts");
    if (await startTrialIfEligible(ws, user, locale)) return;
  }
  await insertInitialRows(ws, locale, internal ? "internal" : "free");
}

/**
 * 写新工作空间的订阅行与余额行（createInitialSubscription 与 B10 的试用分支共用）。patch 覆盖订阅行的字段（试用：status、trialEndsAt、
 * freeMailTrial）；monthlyMilli 覆盖本周期的每月积分（试用记 0，试用积分另发加购批次）。
 */
export async function insertInitialRows(ws: { id: string; createdAt: number }, locale: Locale, plan: PlanId, o: { patch?: Partial<SubscriptionRow>; monthlyMilli?: number } = {}): Promise<void> {
  const def = planFrom(await loadCatalog(), plan);
  const region = billingRegion();
  const at = ws.createdAt;
  await repo(BillingSubscriptions).insert({
    ...defaultSubscription(ws.id),
    id: id("bsub"),
    plan,
    planVersion: def.version,
    currency: defaultCurrency(region, locale),
    seats: def.entitlements.editorSeatsIncluded ?? 0,
    periodStart: at,
    createdAt: at,
    updatedAt: at,
    ...o.patch,
  });
  // 余额：积分周期按月，免费版按工作空间创建日（设计 2.3）；internal 月积分记 0（不设限，B3 的 canStart 不拦 internal）
  const monthly = o.monthlyMilli ?? (def.entitlements.monthlyCredits ?? 0) * CREDIT_MILLI;
  const end = new Date(at);
  end.setUTCMonth(end.getUTCMonth() + 1);
  await repo(CreditBalances).insert({
    workspaceId: ws.id,
    periodStart: at,
    periodEnd: end.getTime(),
    monthly,
    included: monthly,
    purchased: 0,
    // 试用（每月积分 0、只有试用积分）也有透支额度的下限：跑到一半用完时照常收尾
    overdraftLimit: monthly || o.monthlyMilli === 0 ? Math.max(OVERDRAFT_MIN_MILLI, Math.floor(monthly * OVERDRAFT_RATIO)) : 0,
    usedThisPeriod: 0,
    notified: "{}",
    pausedAt: null,
    pausedReason: null,
    version: 0,
    updatedAt: at,
  });
}

const cache = new Map<string, { at: number; value: Promise<Entitlements> }>();
onCatalogInvalidated(() => cache.clear());

function parseOverrides(s: string | null): Partial<Entitlements> {
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

async function compute(workspaceId: string): Promise<Entitlements> {
  const sub = await subscriptionOf(workspaceId);
  const plan = planOfRow(sub);
  const catalog = await loadCatalog();
  const locked = !UNLOCKED_PLANS.includes(plan) && !!sub.planVersion;
  let def;
  try {
    def = planFrom(catalog, plan, locked ? sub.planVersion : undefined);
  } catch {
    // 订阅上的版本在价目表里找不到（数据错误）：按当前上架版本，记告警
    log.warn("billing: 订阅的套餐版本在价目表里找不到，按当前上架版本", { workspaceId, plan, planVersion: sub.planVersion });
    def = planFrom(catalog, plan);
  }
  return { ...def.entitlements, ...parseOverrides(sub.overrides) };
}

/** 订阅 → 套餐版本 → 权益 → 叠加 overrides；按工作空间缓存 30 秒 */
export async function entitlements(workspaceId: string): Promise<Entitlements> {
  const t = Date.now();
  const hit = cache.get(workspaceId);
  if (hit && t - hit.at < ENTITLEMENT_CACHE_MS) return hit.value;
  const value = compute(workspaceId);
  cache.set(workspaceId, { at: t, value });
  value.catch(() => {
    if (cache.get(workspaceId)?.value === value) cache.delete(workspaceId);
  });
  return value;
}

/** 订阅变更时清权益缓存（B5 / B9 写订阅后调用） */
export function invalidateEntitlements(workspaceId: string): void {
  cache.delete(workspaceId);
}

/**
 * 到了权益上限 → 402 plan_required（details.feature = key）。
 *   - 布尔权益（evals、apiKeys、extraEditors、ruleAgent、writeActions）：false 就拒绝；
 *   - 数量权益（apps、ontologyScenarios、membersMax……）：null 不限；否则 used() + 1 > 上限时拒绝（「再新建一个」的检查）。
 * 只拦新建：降级后超出的已有资源照常读写。
 */
export async function requireEntitlement(ctx: Context, key: keyof Entitlements, used?: () => Promise<number>): Promise<void> {
  const ent = await entitlements(ctx.workspaceId);
  const v = ent[key];
  if (typeof v === "boolean") {
    if (!v) throw await planLimitError(ctx.workspaceId, key, {});
    return;
  }
  if (typeof v !== "number" || !used) return;
  const n = await used();
  if (n + 1 > v) throw await planLimitError(ctx.workspaceId, key, { limit: v, used: n });
}

/** 编辑者人数：角色是所有者或编辑者的成员 + 待接受（没过期、没撤销）的编辑者邀请。exceptEmail：这个邮箱的待接受邀请不算（重新邀请会作废它） */
export async function editorCount(workspaceId: string, o: { exceptEmail?: string } = {}): Promise<number> {
  const members = (await repo(Memberships).countBy({ workspaceId, role: "owner" })) + (await repo(Memberships).countBy({ workspaceId, role: "editor" }));
  return members + (await pendingInvites(workspaceId, "editor", o.exceptEmail));
}

/** 成员 + 查看者（免费版最多 5 人）：成员关系 + 待接受的成员 / 查看者邀请 */
export async function memberCount(workspaceId: string, o: { exceptEmail?: string } = {}): Promise<number> {
  const members = (await repo(Memberships).countBy({ workspaceId, role: "member" })) + (await repo(Memberships).countBy({ workspaceId, role: "viewer" }));
  return members + (await pendingInvites(workspaceId, "member", o.exceptEmail)) + (await pendingInvites(workspaceId, "viewer", o.exceptEmail));
}

async function pendingInvites(workspaceId: string, role: string, exceptEmail?: string): Promise<number> {
  const rows = await repo(Invites).find({ where: { workspaceId, role, acceptedAt: IsNull(), revokedAt: IsNull(), expiresAt: MoreThan(now()) }, select: { id: true, email: true } });
  return rows.filter((r) => r.email !== exceptEmail).length;
}
