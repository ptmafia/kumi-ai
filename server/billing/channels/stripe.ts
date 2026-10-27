// Stripe 的真实现（计划 B5；设计 6.3）：Checkout（订阅 mode=subscription 用 lookup_key 找价格，积分包 mode=payment）、
// Customer Portal、Subscription 更新（升级立即按比例；降级用 Subscription Schedule 期末生效）、按比例预览、期末取消 / 恢复。
// 只在配置了 STRIPE_SECRET_KEY 时用（test mode；live 的启动条件见 ../stripe-config.ts）。本期不配置 live 密钥，CI 与子代理一律打桩。
//
// 直接调 Stripe REST API（https://api.stripe.com/v1，表单编码），不引 stripe npm 包：用到的接口很少，
// 签名验证与打桩共用 ../stripe-signature.ts，避免两套实现。固定 API 版本见 STRIPE_API_VERSION。
import { creditPacks, planAt } from "../catalog.ts";
import { billingNow } from "../clock.ts";
import { normalizeStripeSubscription, packPriceKey, parseLookupKey, planPriceKey, seatPriceKey } from "../stripe-keys.ts";
import { subscriptionOf, type SubscriptionRow } from "../subscriptions.ts";
import type { CheckoutRequest, RemoteSubscription, StripeChannel, StripePriceSpec } from "./types.ts";
import type { Currency, PlanId } from "../../../shared/billing/types.ts";

const API = "https://api.stripe.com/v1";
/** 固定 API 版本：订阅的 current_period_* 新版本在 item 上，normalizeStripeSubscription 两种都认 */
export const STRIPE_API_VERSION = "2025-03-31.basil";

type Params = Record<string, unknown>;
/** Stripe 的表单编码：嵌套对象 a[b][c]=v，数组 a[0][b]=v */
export function formEncode(p: Params, prefix = "", out: string[] = []): string {
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x !== null && typeof x === "object" ? formEncode(x as Params, `${key}[${i}]`, out) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(x))}`)));
    else if (typeof v === "object") formEncode(v as Params, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}

export function realStripeChannel(secretKey: string, mode: "test" | "live"): StripeChannel {
  async function call<T = any>(method: "GET" | "POST" | "DELETE", path: string, params: Params = {}, idempotencyKey?: string): Promise<T> {
    const body = formEncode(params);
    const url = method === "GET" && body ? `${API}${path}?${body}` : `${API}${path}`;
    const headers: Record<string, string> = { Authorization: `Bearer ${secretKey}`, "Stripe-Version": STRIPE_API_VERSION };
    if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const r = await fetch(url, { method, headers, body: method === "POST" ? body : undefined, signal: AbortSignal.timeout(20_000) });
    const data = (await r.json().catch(() => ({}))) as any;
    if (!r.ok) throw new Error(`Stripe ${method} ${path} 失败（${r.status}）：${data?.error?.message ?? ""}`);
    return data as T;
  }

  const priceIds = new Map<string, string>();
  async function priceId(lookupKey: string): Promise<string> {
    const hit = priceIds.get(lookupKey);
    if (hit) return hit;
    const r = await call<{ data: { id: string }[] }>("GET", "/prices", { lookup_keys: [lookupKey], active: true });
    const id = r.data[0]?.id;
    if (!id) throw new Error(`Stripe 里还没有价格 ${lookupKey}：请先在平台管理「订阅」里同步价目（POST /api/admin/billing/stripe/catalog）`);
    priceIds.set(lookupKey, id);
    return id;
  }

  /** 日本消费税 10%（固定税率，exclusive）：按 metadata 找，没有就建一个 */
  let jpTax: string | null = null;
  async function jpTaxRate(): Promise<string> {
    if (jpTax) return jpTax;
    const list = await call<{ data: { id: string; metadata?: Record<string, string>; active: boolean }[] }>("GET", "/tax_rates", { limit: 100, active: true });
    const found = list.data.find((t) => t.metadata?.kumi === "jp_consumption_10");
    jpTax = found?.id ?? (await call<{ id: string }>("POST", "/tax_rates", { display_name: "消費税", percentage: 10, inclusive: false, country: "JP", jurisdiction: "JP", metadata: { kumi: "jp_consumption_10" } }, "kumi_tax_jp_10")).id;
    return jpTax;
  }
  const taxRates = async (currency: Currency) => (currency === "JPY" ? [await jpTaxRate()] : undefined);
  const jpInvoiceFields = (currency: Currency) => {
    const no = (process.env.JP_INVOICE_REGISTRATION_NO ?? "").trim();
    return currency === "JPY" && no ? [{ name: "登録番号", value: no }] : undefined;
  };

  async function remote(ref: string): Promise<any> {
    return call("GET", `/subscriptions/${encodeURIComponent(ref)}`, { expand: ["default_payment_method"] });
  }
  function baseItem(o: any): { id: string; key: ReturnType<typeof parseLookupKey> } {
    for (const it of o.items?.data ?? []) {
      const key = parseLookupKey(it?.price?.lookup_key);
      if (key?.kind === "plan" && !key.seat) return { id: it.id, key };
    }
    throw new Error(`Stripe 订阅 ${o.id} 没有 Kumi 的基础价格`);
  }
  const seatItem = (o: any) => (o.items?.data ?? []).find((it: any) => (parseLookupKey(it?.price?.lookup_key) as { seat?: boolean } | null)?.seat);

  const channel: StripeChannel = {
    mode,

    async checkout(r: CheckoutRequest) {
      const sub = await subscriptionOf(r.workspaceId);
      const sep = r.returnUrl.includes("?") ? "&" : "?";
      const common: Params = {
        success_url: `${r.returnUrl}${sep}checkout=success`,
        cancel_url: `${r.returnUrl}${sep}checkout=cancel`,
        client_reference_id: r.workspaceId,
        ...(sub.customerRef ? { customer: sub.customerRef } : {}),
      };
      const tax = await taxRates(r.currency);
      if (r.kind === "subscription") {
        const interval = r.interval === "year" ? "year" : "month";
        const def = await planAt(r.plan!);
        const included = def.entitlements.editorSeatsIncluded ?? 0;
        const extra = Math.max(0, (r.seats ?? included) - included);
        const line_items: Params[] = [{ price: await priceId(planPriceKey(r.plan!, def.version, r.currency, interval)), quantity: 1, tax_rates: tax }];
        if (extra > 0) line_items.push({ price: await priceId(seatPriceKey(r.plan!, def.version, r.currency, interval)), quantity: extra, tax_rates: tax });
        const metadata = { workspaceId: r.workspaceId, kind: "subscription", plan: r.plan!, interval, version: def.version };
        const s = await call<{ url: string }>("POST", "/checkout/sessions", { ...common, mode: "subscription", line_items, metadata, subscription_data: { metadata: { workspaceId: r.workspaceId } } });
        return { url: s.url };
      }
      const pack = (await creditPacks(r.currency)).find((p) => p.id === r.pack);
      if (!pack) throw new Error(`没有积分包 ${r.pack}`);
      const fields = jpInvoiceFields(r.currency);
      const s = await call<{ url: string }>("POST", "/checkout/sessions", {
        ...common,
        mode: "payment",
        line_items: [{ price: await priceId(packPriceKey(pack.id, pack.version, r.currency)), quantity: 1, tax_rates: tax }],
        metadata: { workspaceId: r.workspaceId, kind: "credits", pack: pack.id, version: pack.version },
        invoice_creation: { enabled: true, invoice_data: { metadata: { workspaceId: r.workspaceId }, ...(fields ? { custom_fields: fields } : {}) } },
      });
      return { url: s.url };
    },

    async portal(workspaceId: string, returnUrl: string) {
      const sub = await subscriptionOf(workspaceId);
      if (!sub.customerRef) throw new Error("这个工作空间还没有 Stripe 客户");
      const configuration = (process.env.STRIPE_PORTAL_CONFIGURATION ?? "").trim() || undefined;
      const s = await call<{ url: string }>("POST", "/billing_portal/sessions", { customer: sub.customerRef, return_url: returnUrl, configuration });
      return { url: s.url };
    },

    async changePlan(sub: SubscriptionRow, to: { plan: PlanId; interval: string }, when: "now" | "period_end") {
      const o = await remote(sub.subscriptionRef!);
      const interval = to.interval === "year" ? "year" : "month";
      const def = await planAt(to.plan);
      const currency = sub.currency as Currency;
      const base = baseItem(o);
      const seat = seatItem(o);
      const tax = await taxRates(currency);
      if (when === "now") {
        const items: Params[] = [{ id: base.id, price: await priceId(planPriceKey(to.plan, def.version, currency, interval)), tax_rates: tax }];
        if (seat) items.push({ id: seat.id, price: await priceId(seatPriceKey(to.plan, def.version, currency, interval)), quantity: seat.quantity, tax_rates: tax });
        await call("POST", `/subscriptions/${o.id}`, { items, proration_behavior: "create_prorations", cancel_at_period_end: false });
        return;
      }
      // 期末生效：Subscription Schedule 两段——本期照旧，下一期换成新价格，之后释放回普通订阅
      const schedule = o.schedule ? { id: typeof o.schedule === "string" ? o.schedule : o.schedule.id } : await call<{ id: string }>("POST", "/subscription_schedules", { from_subscription: o.id });
      const cur = (o.items?.data ?? []).map((it: any) => ({ price: it.price.id, quantity: it.quantity, tax_rates: tax }));
      const next: Params[] = [{ price: await priceId(planPriceKey(to.plan, def.version, currency, interval)), quantity: 1, tax_rates: tax }];
      if (seat) next.push({ price: await priceId(seatPriceKey(to.plan, def.version, currency, interval)), quantity: seat.quantity, tax_rates: tax });
      const first = o.items?.data?.[0] ?? {};
      await call("POST", `/subscription_schedules/${schedule.id}`, {
        end_behavior: "release",
        phases: [
          { items: cur, start_date: o.current_period_start ?? first.current_period_start, end_date: o.current_period_end ?? first.current_period_end },
          { items: next, iterations: 1 },
        ],
      });
    },

    async setSeats(sub: SubscriptionRow, seats: number) {
      const o = await remote(sub.subscriptionRef!);
      const base = baseItem(o);
      const k = base.key as Extract<ReturnType<typeof parseLookupKey>, { kind: "plan" }>;
      const def = await planAt(k.plan, k.version);
      const extra = Math.max(0, seats - (def.entitlements.editorSeatsIncluded ?? 0));
      const seat = seatItem(o);
      const tax = await taxRates(k.currency);
      const items: Params[] = seat
        ? [extra > 0 ? { id: seat.id, quantity: extra } : { id: seat.id, deleted: true }]
        : extra > 0
          ? [{ price: await priceId(seatPriceKey(k.plan, k.version, k.currency, k.interval)), quantity: extra, tax_rates: tax }]
          : [];
      if (!items.length) return;
      // 加席位立即按剩余天数收钱（设计 6.4「本期按剩余天数收」）
      await call("POST", `/subscriptions/${o.id}`, { items, proration_behavior: "always_invoice" });
    },

    async scheduleSeats(sub: SubscriptionRow, seats: number) {
      const o = await remote(sub.subscriptionRef!);
      const k = baseItem(o).key as Extract<ReturnType<typeof parseLookupKey>, { kind: "plan" }>;
      const def = await planAt(k.plan, k.version);
      const extra = Math.max(0, seats - (def.entitlements.editorSeatsIncluded ?? 0));
      const seat = seatItem(o);
      const items: Params[] = seat
        ? [extra > 0 ? { id: seat.id, quantity: extra } : { id: seat.id, deleted: true }]
        : extra > 0
          ? [{ price: await priceId(seatPriceKey(k.plan, k.version, k.currency, k.interval)), quantity: extra, tax_rates: await taxRates(k.currency) }]
          : [];
      if (!items.length) return;
      // 不按比例：本期已付的不退、撤回时也不补，下一张续费账单按新数量（B2 设计第 5 节）
      await call("POST", `/subscriptions/${o.id}`, { items, proration_behavior: "none" });
    },

    async previewSeats(sub: SubscriptionRow, seats: number) {
      const o = await remote(sub.subscriptionRef!);
      const base = baseItem(o);
      const k = base.key as Extract<ReturnType<typeof parseLookupKey>, { kind: "plan" }>;
      const def = await planAt(k.plan, k.version);
      const extra = Math.max(0, seats - (def.entitlements.editorSeatsIncluded ?? 0));
      const seat = seatItem(o);
      const price = def.prices[k.currency]?.[k.interval];
      const items: Params[] = seat ? [{ id: seat.id, quantity: extra }] : extra > 0 ? [{ price: await priceId(seatPriceKey(k.plan, k.version, k.currency, k.interval)), quantity: extra }] : [];
      const preview = await call<{ lines: { data: { amount: number; parent?: { subscription_item_details?: { proration?: boolean } }; proration?: boolean }[] } }>("POST", "/invoices/create_preview", {
        subscription: o.id,
        subscription_details: { items, proration_behavior: "always_invoice", proration_date: Math.floor(billingNow() / 1000) },
      });
      const amountNow = preview.lines.data.filter((l) => l.proration ?? l.parent?.subscription_item_details?.proration).reduce((s, l) => s + l.amount, 0);
      return { amountNow: Math.max(0, amountNow), amountNext: (price?.base ?? 0) + extra * (price?.extraSeat ?? 0), currency: k.currency };
    },

    async cancel(sub: SubscriptionRow) {
      await call("POST", `/subscriptions/${sub.subscriptionRef}`, { cancel_at_period_end: true });
    },

    async renew(sub: SubscriptionRow) {
      await call("POST", `/subscriptions/${sub.subscriptionRef}`, { cancel_at_period_end: false });
    },

    async cancelNow(sub: SubscriptionRow) {
      if (sub.subscriptionRef) await call("DELETE", `/subscriptions/${sub.subscriptionRef}`, { prorate: false });
    },

    async retrieveSubscription(ref: string): Promise<RemoteSubscription | null> {
      try {
        return normalizeStripeSubscription(await remote(ref));
      } catch {
        return null;
      }
    },

    async ensurePrices(specs: StripePriceSpec[]) {
      const done: string[] = [];
      for (const s of specs) {
        const r = await call<{ data: { id: string }[] }>("GET", "/prices", { lookup_keys: [s.lookupKey] });
        if (r.data[0]) {
          priceIds.set(s.lookupKey, r.data[0].id);
          done.push(s.lookupKey);
          continue;
        }
        // 产品按固定 id 建（幂等：已存在时 Stripe 返回 400 resource_already_exists，忽略）
        await call("POST", "/products", { id: s.product, name: s.name }, `kumi_product_${s.product}`).catch(() => undefined);
        const p = await call<{ id: string }>(
          "POST",
          "/prices",
          { product: s.product, currency: s.currency.toLowerCase(), unit_amount: s.amount, lookup_key: s.lookupKey, nickname: s.name, ...(s.interval ? { recurring: { interval: s.interval } } : {}) },
          `kumi_price_${s.lookupKey}`,
        );
        priceIds.set(s.lookupKey, p.id);
        done.push(s.lookupKey);
      }
      return done;
    },
  };
  return channel;
}
