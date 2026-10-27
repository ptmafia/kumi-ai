// 收款渠道（计划 §A.7；B5）：Stripe（或打桩实现 stripe-fake）与线下（平台管理员登记的請求書，银行转账）。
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
  /**
   * 从下个周期起按 seats 个编辑者席位收费（B2 自助减少额外席位 / 撤回减少）：本期不按比例退、也不补，下一张续费账单按新数量。
   * 本期能用的席位不变（syncStripeSubscription 看到同一周期里付款平台的席位变少时保留本期席位、记 seatsNext）
   */
  scheduleSeats(sub: SubscriptionRow, seats: number): Promise<void>;
  /** 金额是最小货币单位 */
  previewSeats(sub: SubscriptionRow, seats: number): Promise<{ amountNow: number; amountNext: number; currency: Currency }>;
  cancel(sub: SubscriptionRow, atPeriodEnd: true): Promise<void>;
  renew(sub: SubscriptionRow): Promise<void>;
}

/**
 * Stripe 订阅对象的归一化形状（B5）：webhook 收到事件后回读一次订阅（计划 §E「以 Stripe 订阅对象的最新状态为准」），按它改 Kumi 的订阅行。
 * 时间是毫秒；base 是基础价格的 lookup_key 解析出的套餐 / 版本 / 币种 / 周期（认不出时 null，不动套餐）；extraSeats 是额外编辑者席位数。
 */
export type RemoteSubscription = {
  id: string;
  customer: string | null;
  status: "active" | "trialing" | "past_due" | "unpaid" | "canceled" | "incomplete" | "incomplete_expired" | "paused";
  periodStart: number;
  periodEnd: number;
  cancelAtPeriodEnd: boolean;
  workspaceId: string | null;
  base: { plan: PlanId; version: string; currency: Currency; interval: "month" | "year" } | null;
  extraSeats: number;
  paymentMethod: { brand: string; last4: string } | null;
  /** 默认付款方式的卡指纹（Stripe card.fingerprint；B10 记「首次绑卡」与拒付黑名单用）。没有卡时 null */
  cardFingerprint?: string | null;
};

/** Stripe 渠道（真实现 stripe.ts / 打桩 stripe-fake.ts）在 BillingChannel 之外的能力 */
export interface StripeChannel extends BillingChannel {
  readonly mode: "fake" | "test" | "live";
  retrieveSubscription(ref: string): Promise<RemoteSubscription | null>;
  /** 立即取消（逾期 30 天降为免费版时；不退款） */
  cancelNow(sub: SubscriptionRow): Promise<void>;
  /** 按 lookup_key 建产品与价格（幂等）；返回涉及的 lookup_key */
  ensurePrices(keys: StripePriceSpec[]): Promise<string[]>;
}

/** 要在 Stripe 建的一个价格：lookup_key、币种、金额（最小货币单位）、周期（积分包没有）、显示名 */
export type StripePriceSpec = { lookupKey: string; currency: Currency; amount: number; interval: "month" | "year" | null; product: string; name: string };
