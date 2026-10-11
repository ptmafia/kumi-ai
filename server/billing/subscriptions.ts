// 订阅与权益（计划 §A.7；B4 读、B5 写、B10 试用分支）。B0 只有桩：entitlements() 返回「内部」套餐的权益（不设限，行为与计费前一致）。
import type { Locale } from "../../shared/i18n/index.ts";
import type { Entitlements } from "../../shared/billing/types.ts";
import { planDef } from "../../shared/billing/plans.ts";
import type { BillingSubscriptionRow } from "../db/entities.ts";
import type { Context } from "../store.ts";
import { notImplemented } from "./stub.ts";

export type SubscriptionRow = BillingSubscriptionRow;

/** 工作空间的订阅；没有行时按 KUMI_BILLING_DEFAULT_PLAN 规则返回默认（不落库）并记一次告警（B4） */
export async function subscriptionOf(_workspaceId: string): Promise<SubscriptionRow> {
  return notImplemented("subscriptionOf", "B4");
}

/**
 * 建工作空间的事务里写订阅与余额：internal / free（B4），trial 判定（B10）。
 * o.plan = "internal"：平台管理员自己建工作空间时可以直接进内部套餐；调用方不是平台管理员时忽略（B4 用 isPlatformAdmin 判断）。
 */
export async function createInitialSubscription(_tx: unknown, _ws: { id: string; createdAt: number }, _user: { id: string; email: string }, _locale: Locale, _o?: { plan?: "internal" }): Promise<void> {
  return notImplemented("createInitialSubscription", "B4 / B10");
}

/** 订阅 → 套餐版本 → 权益 → 叠加 overrides；按工作空间缓存 30 秒（B4）。桩：internal 权益 */
export async function entitlements(_workspaceId: string): Promise<Entitlements> {
  return planDef("internal").entitlements;
}

/** 订阅变更时清权益缓存（B4）。桩：没有缓存 */
export function invalidateEntitlements(_workspaceId: string): void {}

/** 超了权益上限 → fail(402, …, { code: "plan_required", details: { feature } })（B4）。桩：放行 */
export async function requireEntitlement(_ctx: Context, _key: keyof Entitlements, _used?: () => Promise<number>): Promise<void> {}

/** 所有者 + 编辑者 + 待接受的编辑者邀请（B4） */
export async function editorCount(_workspaceId: string): Promise<number> {
  return notImplemented("editorCount", "B4");
}
