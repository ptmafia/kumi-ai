// Stripe 的打桩实现（计划 §0.2 第 9 条；设计 6.3「测试与开发」；B5）：没配 STRIPE_SECRET_KEY 时用。不发任何网络请求。
//   - checkout 返回 Kumi 自己的假结账页（GET /api/billing/fake-checkout/:id，两个按钮「支付成功」「支付失败」）；
//   - 点了「支付成功」后按 Stripe 的事件与签名格式自签 webhook（checkout.session.completed、invoice.paid），
//     直接交给 handleStripeWebhook——与真 Stripe 走完全相同的处理代码；
//   - 改套餐 / 改席位 / 取消 / 恢复立即发 customer.subscription.updated（与真 Stripe 一样，webhook 处理时回读订阅对象）；
//   - 续费：billingTick 的 stripe_fake 步骤把到期的假订阅推进一个周期并发 invoice.paid（或 invoice.payment_failed）。
// 「Stripe 那边」的状态（结账会话、订阅对象）存在进程内存里：重启后丢失，webhook 处理会退回用事件里带的订阅对象。只给开发、测试、走查用。
import { randomBytes } from "node:crypto";
import { creditPacks, planAt } from "../catalog.ts";
import { taxFor } from "../invoices.ts";
import { billingNow } from "../clock.ts";
import { addInterval, normalizeStripeSubscription, packPriceKey, planPriceKey, seatPriceKey, parseLookupKey } from "../stripe-keys.ts";
import { signStripePayload } from "../stripe-signature.ts";
import { webhookSecret } from "../stripe-config.ts";
import { subscriptionOf, type SubscriptionRow } from "../subscriptions.ts";
import type { CheckoutRequest, RemoteSubscription, StripeChannel, StripePriceSpec } from "./types.ts";
import type { Currency, PlanId } from "../../../shared/billing/types.ts";

type Item = { id: string; lookupKey: string; quantity: number; amount: number; currency: Currency; interval: "month" | "year" | null };
type FakeSession = {
  id: string;
  workspaceId: string;
  mode: "subscription" | "payment";
  items: Item[];
  currency: Currency;
  returnUrl: string;
  metadata: Record<string, string>;
  customer: string | null;
  status: "open" | "complete" | "failed";
};
type FakeSub = {
  id: string;
  customer: string;
  workspaceId: string;
  status: RemoteSubscription["status"];
  periodStart: number;
  periodEnd: number;
  cancelAtPeriodEnd: boolean;
  items: Item[];
  /** 期末生效的改套餐（真 Stripe 用 Subscription Schedule） */
  schedule: Item[] | null;
  failNext: boolean;
  /** 默认付款方式的卡指纹（B10：首次绑卡、拒付黑名单）；结账时取 nextFingerprint */
  fingerprint: string;
};

const sessions = new Map<string, FakeSession>();
/** 下一次结账「绑的卡」的指纹（测试用 _fakeStripe.setNextCardFingerprint 换卡） */
const DEFAULT_FINGERPRINT = "fp_fake_4242";
let nextFingerprint = DEFAULT_FINGERPRINT;
const subs = new Map<string, FakeSub>();
const rid = (p: string) => `${p}_fake_${randomBytes(9).toString("hex")}`;
const amountOf = (items: Item[]) => items.reduce((s, i) => s + i.amount * i.quantity, 0);
const taxOf = taxFor;

async function planItems(plan: PlanId, interval: "month" | "year", currency: Currency, extraSeats: number): Promise<Item[]> {
  const def = await planAt(plan);
  const s = def.prices[currency]?.[interval];
  if (!s) throw new Error(`fake stripe: ${plan} 没有 ${currency} ${interval} 价格`);
  const out: Item[] = [{ id: rid("si"), lookupKey: planPriceKey(plan, def.version, currency, interval), quantity: 1, amount: s.base, currency, interval }];
  if (extraSeats > 0 && s.extraSeat != null) out.push({ id: rid("si"), lookupKey: seatPriceKey(plan, def.version, currency, interval), quantity: extraSeats, amount: s.extraSeat, currency, interval });
  return out;
}

const priceObj = (i: Item) => ({ id: `price_${i.lookupKey}`, object: "price", lookup_key: i.lookupKey, currency: i.currency.toLowerCase(), unit_amount: i.amount, recurring: i.interval ? { interval: i.interval } : null });
function subObject(s: FakeSub) {
  return {
    id: s.id,
    object: "subscription",
    customer: s.customer,
    status: s.status,
    current_period_start: Math.floor(s.periodStart / 1000),
    current_period_end: Math.floor(s.periodEnd / 1000),
    cancel_at_period_end: s.cancelAtPeriodEnd,
    metadata: { workspaceId: s.workspaceId },
    default_payment_method: { id: "pm_fake", card: { brand: "visa", last4: "4242", fingerprint: s.fingerprint } },
    items: { object: "list", data: s.items.map((i) => ({ id: i.id, object: "subscription_item", quantity: i.quantity, price: priceObj(i) })) },
  };
}

/** 按 Stripe 的格式签名并交给 webhook 处理函数（与真 Stripe 推送同一条路径） */
async function deliver(type: string, object: unknown): Promise<void> {
  const at = billingNow();
  const event = { id: rid("evt"), object: "event", type, created: Math.floor(at / 1000), livemode: false, data: { object } };
  const raw = JSON.stringify(event);
  const { handleStripeWebhook } = await import("../webhooks.ts");
  await handleStripeWebhook(Buffer.from(raw), signStripePayload(raw, webhookSecret(), at));
  lastEvents.push(raw);
  if (lastEvents.length > 50) lastEvents.shift();
}
const lastEvents: string[] = [];

function invoiceObject(s: FakeSub, items: Item[], reason: string, paid: boolean, amount?: number) {
  const subtotal = amount ?? amountOf(items);
  const currency = items[0]?.currency ?? "USD";
  const tax = taxOf(currency, subtotal);
  return {
    id: rid("in"),
    object: "invoice",
    customer: s.customer,
    subscription: s.id,
    billing_reason: reason,
    status: paid ? "paid" : "open",
    currency: currency.toLowerCase(),
    subtotal,
    tax,
    total: subtotal + tax,
    amount_paid: paid ? subtotal + tax : 0,
    hosted_invoice_url: null,
    period_start: Math.floor(s.periodStart / 1000),
    period_end: Math.floor(s.periodEnd / 1000),
    lines: { data: items.map((i) => ({ amount: i.amount * i.quantity, quantity: i.quantity, price: priceObj(i), proration: reason === "subscription_update" })) },
  };
}

async function fakeSubOf(sub: SubscriptionRow): Promise<FakeSub> {
  const s = sub.subscriptionRef ? subs.get(sub.subscriptionRef) : undefined;
  if (!s) throw new Error("fake stripe: 找不到这个订阅（打桩的订阅只存在内存里，服务重启后要重新结账）");
  return s;
}

/** 按剩余时间比例算的金额（整数，四舍五入） */
const prorate = (amount: number, s: { periodStart: number; periodEnd: number }, now: number) => {
  const total = s.periodEnd - s.periodStart;
  const left = Math.max(0, s.periodEnd - now);
  return total > 0 ? Math.round((amount * left) / total) : 0;
};

export const fakeStripeChannel: StripeChannel = {
  mode: "fake",

  async checkout(r: CheckoutRequest) {
    const cur = await subscriptionOf(r.workspaceId);
    const id = rid("cs");
    let items: Item[];
    const metadata: Record<string, string> = { workspaceId: r.workspaceId, kind: r.kind };
    if (r.kind === "subscription") {
      const interval = r.interval === "year" ? "year" : "month";
      const def = await planAt(r.plan!);
      const included = def.entitlements.editorSeatsIncluded ?? 0;
      items = await planItems(r.plan!, interval, r.currency, Math.max(0, (r.seats ?? included) - included));
      Object.assign(metadata, { plan: r.plan!, interval, version: def.version });
    } else {
      const pack = (await creditPacks(r.currency)).find((p) => p.id === r.pack);
      if (!pack) throw new Error(`fake stripe: 没有积分包 ${r.pack}`);
      items = [{ id: rid("si"), lookupKey: packPriceKey(pack.id, pack.version, r.currency), quantity: 1, amount: pack.prices[r.currency]!, currency: r.currency, interval: null }];
      Object.assign(metadata, { pack: pack.id, version: pack.version });
    }
    sessions.set(id, { id, workspaceId: r.workspaceId, mode: r.kind === "subscription" ? "subscription" : "payment", items, currency: r.currency, returnUrl: r.returnUrl, metadata, customer: cur.customerRef, status: "open" });
    return { url: `/api/billing/fake-checkout/${id}` };
  },

  async portal(_workspaceId: string, returnUrl: string) {
    // 打桩没有「Stripe 那边」的付款方式页面：直接回到「套餐与账单」
    return { url: returnUrl };
  },

  async changePlan(sub, to, when) {
    const s = await fakeSubOf(sub);
    const interval = to.interval === "year" ? "year" : "month";
    const extra = s.items.filter((i) => parseLookupKey(i.lookupKey)?.kind === "plan" && (parseLookupKey(i.lookupKey) as { seat: boolean }).seat).reduce((n, i) => n + i.quantity, 0);
    const items = await planItems(to.plan, interval, sub.currency as Currency, extra);
    if (when === "period_end") {
      s.schedule = items;
      return;
    }
    const now = billingNow();
    const oldInterval = s.items[0]?.interval;
    // 按比例：新价格剩余部分 − 旧价格剩余部分（周期变了时 Stripe 重置账期，按新周期全价减旧周期剩余）
    let charge: number;
    if (oldInterval !== interval) {
      charge = Math.max(0, amountOf(items) - prorate(amountOf(s.items), s, now));
      s.periodStart = now;
      s.periodEnd = addInterval(now, interval);
    } else charge = Math.max(0, prorate(amountOf(items), s, now) - prorate(amountOf(s.items), s, now));
    s.items = items;
    s.schedule = null;
    await deliver("customer.subscription.updated", subObject(s));
    if (charge > 0) await deliver("invoice.paid", invoiceObject(s, items, "subscription_update", true, charge));
  },

  async setSeats(sub, seats) {
    const s = await fakeSubOf(sub);
    const base = s.items.find((i) => !(parseLookupKey(i.lookupKey) as { seat?: boolean } | null)?.seat)!;
    const k = parseLookupKey(base.lookupKey);
    if (k?.kind !== "plan") throw new Error("fake stripe: 订阅没有基础价格");
    const def = await planAt(k.plan, k.version);
    const extra = Math.max(0, seats - (def.entitlements.editorSeatsIncluded ?? 0));
    const preview = await this.previewSeats(sub, seats);
    const seatPrice = def.prices[k.currency]?.[k.interval]?.extraSeat ?? 0;
    s.items = s.items.filter((i) => i === base);
    if (extra > 0) s.items.push({ id: rid("si"), lookupKey: seatPriceKey(k.plan, k.version, k.currency, k.interval), quantity: extra, amount: seatPrice, currency: k.currency, interval: k.interval });
    await deliver("customer.subscription.updated", subObject(s));
    if (preview.amountNow > 0) await deliver("invoice.paid", invoiceObject(s, s.items, "subscription_update", true, preview.amountNow));
  },

  async scheduleSeats(sub, seats) {
    // 与真 Stripe 的 proration_behavior: none 一致：只改订阅项的数量，不出按比例账单；续费时按新数量扣
    const s = await fakeSubOf(sub);
    const base = s.items.find((i) => !(parseLookupKey(i.lookupKey) as { seat?: boolean } | null)?.seat)!;
    const k = parseLookupKey(base.lookupKey);
    if (k?.kind !== "plan") throw new Error("fake stripe: 订阅没有基础价格");
    const def = await planAt(k.plan, k.version);
    const extra = Math.max(0, seats - (def.entitlements.editorSeatsIncluded ?? 0));
    const seatPrice = def.prices[k.currency]?.[k.interval]?.extraSeat ?? 0;
    s.items = s.items.filter((i) => i === base);
    if (extra > 0) s.items.push({ id: rid("si"), lookupKey: seatPriceKey(k.plan, k.version, k.currency, k.interval), quantity: extra, amount: seatPrice, currency: k.currency, interval: k.interval });
    await deliver("customer.subscription.updated", subObject(s));
  },

  async previewSeats(sub, seats) {
    const s = await fakeSubOf(sub);
    const base = s.items.find((i) => !(parseLookupKey(i.lookupKey) as { seat?: boolean } | null)?.seat)!;
    const k = parseLookupKey(base.lookupKey);
    if (k?.kind !== "plan") throw new Error("fake stripe: 订阅没有基础价格");
    const def = await planAt(k.plan, k.version);
    const included = def.entitlements.editorSeatsIncluded ?? 0;
    const seatPrice = def.prices[k.currency]?.[k.interval]?.extraSeat ?? 0;
    const curExtra = s.items.filter((i) => i !== base).reduce((n, i) => n + i.quantity, 0);
    const nextExtra = Math.max(0, seats - included);
    return { amountNow: Math.max(0, prorate((nextExtra - curExtra) * seatPrice, s, billingNow())), amountNext: base.amount + nextExtra * seatPrice, currency: k.currency };
  },

  async cancel(sub) {
    const s = await fakeSubOf(sub);
    s.cancelAtPeriodEnd = true;
    await deliver("customer.subscription.updated", subObject(s));
  },

  async renew(sub) {
    const s = await fakeSubOf(sub);
    s.cancelAtPeriodEnd = false;
    await deliver("customer.subscription.updated", subObject(s));
  },

  async cancelNow(sub) {
    const s = sub.subscriptionRef ? subs.get(sub.subscriptionRef) : undefined;
    if (!s || s.status === "canceled") return;
    s.status = "canceled";
    await deliver("customer.subscription.deleted", subObject(s));
  },

  async retrieveSubscription(ref) {
    const s = subs.get(ref);
    return s ? normalizeStripeSubscription(subObject(s)) : null;
  },

  async ensurePrices(specs: StripePriceSpec[]) {
    // 打桩直接认任何 lookup_key（计划 B5）
    return specs.map((s) => s.lookupKey);
  },
};

/** 假结账页的数据（GET /api/billing/fake-checkout/:id） */
export function fakeCheckoutSession(id: string): { id: string; workspaceId: string; mode: "subscription" | "payment"; currency: Currency; amount: number; tax: number; status: FakeSession["status"]; metadata: Record<string, string> } | null {
  const s = sessions.get(id);
  if (!s) return null;
  const amount = amountOf(s.items);
  return { id: s.id, workspaceId: s.workspaceId, mode: s.mode, currency: s.currency, amount, tax: taxOf(s.currency, amount), status: s.status, metadata: { ...s.metadata } };
}

/**
 * 假结账页点了按钮（POST /api/billing/fake-checkout/:id）。success：建假订阅、发 checkout.session.completed（订阅另发 invoice.paid）；
 * fail：什么都不发（与真 Stripe Checkout 一样，卡被拒时不会开通）。返回要跳回的地址（?checkout=success|cancel）。
 */
export async function completeFakeCheckout(id: string, result: "success" | "fail"): Promise<{ redirect: string }> {
  const s = sessions.get(id);
  if (!s || s.status !== "open") throw new Error("fake stripe: 结账会话不存在或已结束");
  const back = (r: string) => `${s.returnUrl}${s.returnUrl.includes("?") ? "&" : "?"}checkout=${r}`;
  if (result === "fail") {
    s.status = "failed";
    return { redirect: back("cancel") };
  }
  s.status = "complete";
  const now = billingNow();
  const customer = s.customer ?? rid("cus");
  const amount = amountOf(s.items);
  let subscription: string | null = null;
  let fs: FakeSub | null = null;
  if (s.mode === "subscription") {
    const interval = s.items[0]!.interval ?? "month";
    fs = { id: rid("sub"), customer, workspaceId: s.workspaceId, status: "active", periodStart: now, periodEnd: addInterval(now, interval), cancelAtPeriodEnd: false, items: s.items, schedule: null, failNext: false, fingerprint: nextFingerprint };
    subs.set(fs.id, fs);
    subscription = fs.id;
  }
  await deliver("checkout.session.completed", {
    id: s.id,
    object: "checkout.session",
    mode: s.mode,
    customer,
    subscription,
    client_reference_id: s.workspaceId,
    metadata: s.metadata,
    currency: s.currency.toLowerCase(),
    amount_subtotal: amount,
    amount_total: amount + taxOf(s.currency, amount),
    payment_status: "paid",
    status: "complete",
  });
  if (fs) await deliver("invoice.paid", invoiceObject(fs, fs.items, "subscription_create", true));
  return { redirect: back("success") };
}

/**
 * 续费（billingTick 的 stripe_fake 步骤，只在打桩模式登记）：到期的假订阅——取消了的发 customer.subscription.deleted；
 * 其余推进一个周期（有期末改套餐的先换价格），发 invoice.paid，标了 failNext 的发 invoice.payment_failed 并进 past_due。返回处理了几个。
 */
export async function fakeStripeRenewals(now: number): Promise<number> {
  let n = 0;
  for (const s of subs.values()) {
    if (s.status === "canceled" || s.periodEnd > now) continue;
    n++;
    if (s.cancelAtPeriodEnd) {
      s.status = "canceled";
      await deliver("customer.subscription.deleted", subObject(s));
      continue;
    }
    for (let i = 0; i < 24 && s.periodEnd <= now; i++) {
      if (s.schedule) {
        s.items = s.schedule;
        s.schedule = null;
      }
      const interval = s.items[0]?.interval ?? "month";
      s.periodStart = s.periodEnd;
      s.periodEnd = addInterval(s.periodStart, interval);
    }
    const fail = s.failNext;
    s.failNext = false;
    s.status = fail ? "past_due" : "active";
    await deliver("customer.subscription.updated", subObject(s));
    await deliver(fail ? "invoice.payment_failed" : "invoice.paid", invoiceObject(s, s.items, "subscription_cycle", !fail));
  }
  return n;
}

/** 测试与走查用：控制「Stripe 那边」 */
export const _fakeStripe = {
  /** 下一次续费扣款失败 */
  failNextRenewal(subRef: string): void {
    const s = subs.get(subRef);
    if (s) s.failNext = true;
  },
  /** 逾期后重新扣款成功（相当于客户在 Portal 换了卡） */
  async payPastDue(subRef: string): Promise<void> {
    const s = subs.get(subRef);
    if (!s) return;
    s.status = "active";
    await deliver("customer.subscription.updated", subObject(s));
    await deliver("invoice.paid", invoiceObject(s, s.items, "subscription_cycle", true));
  },
  subscription(subRef: string) {
    const s = subs.get(subRef);
    return s ? { ...s, items: s.items.map((i) => ({ ...i })) } : null;
  },
  /** 最近发出的事件（原始 JSON），测试重放 / 乱序用 */
  events(): string[] {
    return [...lastEvents];
  },
  /** 把当前订阅对象包成一个事件（测试构造乱序：先拿到旧状态的事件，晚一点再投递） */
  snapshotEvent(subRef: string, type = "customer.subscription.updated"): string | null {
    const s = subs.get(subRef);
    if (!s) return null;
    return JSON.stringify({ id: rid("evt"), object: "event", type, created: Math.floor(billingNow() / 1000), livemode: false, data: { object: subObject(s) } });
  },
  sign(raw: string): string {
    return signStripePayload(raw, webhookSecret(), billingNow());
  },
  /** 下一次结账绑的卡换成这个指纹（不传恢复默认） */
  setNextCardFingerprint(fp?: string): void {
    nextFingerprint = fp || DEFAULT_FINGERPRINT;
  },
  reset(): void {
    nextFingerprint = DEFAULT_FINGERPRINT;
    sessions.clear();
    subs.clear();
    lastEvents.length = 0;
  },
};
