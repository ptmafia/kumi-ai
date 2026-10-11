// 收款渠道（计划 §A.7；B5）：Stripe（或打桩实现 stripe-fake）与线下（对公转账 / 請求書）。
import type { Currency, Interval, PlanId } from "../../../shared/billing/types.ts";
import type { SubscriptionRow } from "../subscriptions.ts";

export type CheckoutRequest = {
  workspaceId: string;
  kind: "subscription" | "credits";
  plan?: PlanId;
  interval?: Interval;
  seats?: number;
  /** 积分包标识（CREDIT_PACKS / billing_catalog 的 key，如 pack_10k）；价格按当前上架版本（server/billing/catalog.ts 的 creditPacks） */
  pack?: string;
  currency: Currency;
  returnUrl: string;
};

export interface BillingChannel {
  checkout(r: CheckoutRequest): Promise<{ url: string }>;
  portal(workspaceId: string, returnUrl: string): Promise<{ url: string }>;
  changePlan(sub: SubscriptionRow, to: { plan: PlanId; interval: Interval }, when: "now" | "period_end"): Promise<void>;
  setSeats(sub: SubscriptionRow, seats: number): Promise<void>;
  /** 金额是最小货币单位 */
  previewSeats(sub: SubscriptionRow, seats: number): Promise<{ amountNow: number; amountNext: number; currency: Currency }>;
  cancel(sub: SubscriptionRow, atPeriodEnd: true): Promise<void>;
  renew(sub: SubscriptionRow): Promise<void>;
}
