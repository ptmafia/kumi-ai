// Stripe 价格的 lookup_key 与订阅对象的归一化（B5）。纯函数：真实现（channels/stripe.ts）、打桩（channels/stripe-fake.ts）、webhook 共用。
//   套餐基础价  kumi_<plan>_<version>_<currency>_<interval>          （shared/billing/catalog.ts 的 stripeLookupKey）
//   额外编辑者  kumi_<plan>_<version>_<currency>_<interval>_seat     （单价 = 价格快照的 extraSeat；数量 = 额外席位数）
//   积分包      kumi_<pack>_<version>_<currency>                     （pack 以 pack_ 开头，与套餐不会撞）
import { stripeLookupKey } from "../../shared/billing/catalog.ts";
import type { PlanDef } from "../../shared/billing/plans.ts";
import { CURRENCIES, PLAN_IDS, type CreditPackDef, type Currency, type PlanId } from "../../shared/billing/types.ts";
import type { RemoteSubscription, StripePriceSpec } from "./channels/types.ts";

export const planPriceKey = (plan: PlanId, version: string, currency: Currency, interval: "month" | "year"): string => stripeLookupKey({ kind: "plan", plan, version, currency, interval });
export const seatPriceKey = (plan: PlanId, version: string, currency: Currency, interval: "month" | "year"): string => `${planPriceKey(plan, version, currency, interval)}_seat`;
export const packPriceKey = (pack: string, version: string, currency: Currency): string => stripeLookupKey({ kind: "pack", pack, version, currency });

export type ParsedKey =
  | { kind: "plan"; plan: PlanId; version: string; currency: Currency; interval: "month" | "year"; seat: boolean }
  | { kind: "pack"; pack: string; version: string; currency: Currency };

/** 解析 lookup_key；不是 Kumi 建的价格返回 null */
export function parseLookupKey(key: string | null | undefined): ParsedKey | null {
  if (!key || !key.startsWith("kumi_")) return null;
  const rest = key.slice(5);
  const plan = /^(.+)_(cny|jpy|usd)_(month|year)(_seat)?$/.exec(rest);
  if (plan) {
    const head = plan[1]!;
    const i = head.lastIndexOf("_");
    if (i <= 0) return null;
    const id = head.slice(0, i);
    const version = head.slice(i + 1);
    if (!(PLAN_IDS as readonly string[]).includes(id) || !version) return null;
    return { kind: "plan", plan: id as PlanId, version, currency: plan[2]!.toUpperCase() as Currency, interval: plan[3] as "month" | "year", seat: !!plan[4] };
  }
  const pack = /^(pack_.+)_(cny|jpy|usd)$/.exec(rest);
  if (pack) {
    const head = pack[1]!;
    const i = head.lastIndexOf("_");
    if (i <= 0) return null;
    return { kind: "pack", pack: head.slice(0, i), version: head.slice(i + 1), currency: pack[2]!.toUpperCase() as Currency };
  }
  return null;
}

/** 一个套餐版本要在 Stripe 建的价格：每个币种 × 周期一个基础价，有额外席位价的再加一个席位价 */
export function planPriceSpecs(p: PlanDef): StripePriceSpec[] {
  const out: StripePriceSpec[] = [];
  for (const currency of CURRENCIES) {
    for (const interval of ["month", "year"] as const) {
      const s = p.prices[currency]?.[interval];
      if (!s) continue;
      out.push({ lookupKey: planPriceKey(p.id, p.version, currency, interval), currency, amount: s.base, interval, product: `kumi_plan_${p.id}`, name: `Kumi ${p.id} ${p.version}` });
      if (s.extraSeat != null) out.push({ lookupKey: seatPriceKey(p.id, p.version, currency, interval), currency, amount: s.extraSeat, interval, product: "kumi_editor_seat", name: `Kumi editor seat ${p.id} ${p.version}` });
    }
  }
  return out;
}

export function packPriceSpecs(p: CreditPackDef): StripePriceSpec[] {
  return (Object.entries(p.prices) as [Currency, number][]).map(([currency, amount]) => ({
    lookupKey: packPriceKey(p.id, p.version, currency),
    currency,
    amount,
    interval: null,
    product: `kumi_${p.id}`,
    name: `Kumi credits ${p.credits} ${p.version}`,
  }));
}

const STATUSES: RemoteSubscription["status"][] = ["active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"];
const sec = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v * 1000 : 0);

/**
 * Stripe 的 subscription 对象 → RemoteSubscription。兼容新旧 API 版本：current_period_* 在订阅上（旧）或在每个 item 上（2025-03 起）。
 * customer / default_payment_method 可能是 id 字符串，也可能是展开后的对象。
 */
export function normalizeStripeSubscription(o: any): RemoteSubscription | null {
  if (!o || typeof o !== "object" || typeof o.id !== "string") return null;
  const items: any[] = Array.isArray(o.items?.data) ? o.items.data : [];
  let base: RemoteSubscription["base"] = null;
  let extraSeats = 0;
  for (const it of items) {
    const k = parseLookupKey(it?.price?.lookup_key);
    if (k?.kind !== "plan") continue;
    if (k.seat) extraSeats += Math.max(0, Number(it.quantity) || 0);
    else base = { plan: k.plan, version: k.version, currency: k.currency, interval: k.interval };
  }
  const first = items[0] ?? {};
  const pm = typeof o.default_payment_method === "object" && o.default_payment_method?.card ? o.default_payment_method.card : null;
  return {
    id: o.id,
    customer: typeof o.customer === "string" ? o.customer : (o.customer?.id ?? null),
    status: STATUSES.includes(o.status) ? o.status : "incomplete",
    periodStart: sec(o.current_period_start ?? first.current_period_start),
    periodEnd: sec(o.current_period_end ?? first.current_period_end),
    cancelAtPeriodEnd: !!o.cancel_at_period_end,
    workspaceId: typeof o.metadata?.workspaceId === "string" ? o.metadata.workspaceId : null,
    base,
    extraSeats,
    paymentMethod: pm ? { brand: String(pm.brand ?? ""), last4: String(pm.last4 ?? "") } : null,
    cardFingerprint: pm && typeof pm.fingerprint === "string" && pm.fingerprint ? pm.fingerprint : null,
  };
}

/** 加一个周期（UTC 的每月同日；31 号遇到小月落到月底，与 Stripe 一致） */
export function addInterval(at: number, interval: "month" | "year", n = 1): number {
  const d = new Date(at);
  const day = d.getUTCDate();
  const target = new Date(at);
  target.setUTCDate(1);
  if (interval === "month") target.setUTCMonth(target.getUTCMonth() + n);
  else target.setUTCFullYear(target.getUTCFullYear() + n);
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.getTime();
}
