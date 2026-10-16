// 订阅与支付的 HTTP 接口（计划 §A.8 里 B5 的部分）。所有者接口要登录（API Key 403）；平台管理接口 requirePlatformAdminFor。
// Stripe webhook 不在这里：它要原始请求体、不走登录，server/api.ts 在鉴权之前调 handleStripeWebhookRequest。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { msg, translate } from "../../shared/i18n/index.ts";
import type { Currency, Interval, PlanId } from "../../shared/billing/types.ts";
import { requestLocale } from "../locale.ts";
import { publicBaseUrl } from "../oauth.ts";
import { requirePlatformAdminFor } from "../platform-admin.ts";
import { authorize, fail, parse, type Context } from "../store.ts";
import { planAt } from "./catalog.ts";
import { stripeChannel } from "./channels/index.ts";
import { completeFakeCheckout, fakeCheckoutSession } from "./channels/stripe-fake.ts";
import { setBillingDetails } from "./lifecycle.ts";
import { BillingDetailsSchema, createOfflineInvoice, invoiceForOwner, markInvoicePaid, registerManualInvoice } from "./offline.ts";
import {
  billingOverview,
  cancelSubscription,
  changeSubscriptionPlan,
  checkoutCredits,
  checkoutSubscription,
  openPortal,
  previewSeatChange,
  renewSubscription,
  setSubscriptionSeats,
} from "./payments.ts";
import { loadCatalog } from "./catalog.ts";
import { packPriceSpecs, planPriceSpecs } from "./stripe-keys.ts";
import { fakeBillingAllowed, stripeMode } from "./stripe-config.ts";
import { handleStripeWebhook } from "./webhooks.ts";
import type { CatalogEntry } from "../../shared/billing/catalog.ts";
import { PLAN_LABEL } from "../../shared/billing/plans.ts";
import type { Locale } from "../../shared/i18n/index.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const planSchema = z.enum(["free", "starter", "pro", "enterprise", "agency_client", "internal"]);
const intervalSchema = z.enum(["month", "year"]);
const currencySchema = z.enum(["CNY", "JPY", "USD"]);

/** 「套餐与账单」的地址（Checkout / Portal 回来的地方）：前端是 hash 路由 */
const billingPageUrl = (req: IncomingMessage) => `${publicBaseUrl(req)}/#/settings/billing`;

async function rawBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) fail(413, "请求内容过大");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * POST /api/billing/stripe/webhook（不登录，验签）：读原始请求体交给 handleStripeWebhook。签名不对 400；处理出错 500（Stripe 会重试）。
 * server/api.ts 在鉴权与 CSRF 检查之前调用；返回 true = 处理了。
 */
export async function handleStripeWebhookRequest(req: IncomingMessage, res: ServerResponse, parts: string[], method: string, send: Helpers["send"]): Promise<boolean> {
  if (!(method === "POST" && parts[0] === "billing" && parts[1] === "stripe" && parts[2] === "webhook" && parts.length === 3)) return false;
  // 生产环境没配 Stripe（打桩不开放）时没有这个接口：打桩渠道在进程内直接交给 handleStripeWebhook，不经过这里
  if (stripeMode() === "fake" && !fakeBillingAllowed()) fail(404, "接口不存在");
  const body = await rawBody(req, 1024 * 1024);
  const r = await handleStripeWebhook(body, String(req.headers["stripe-signature"] ?? ""));
  send(res, { received: true, duplicate: !r.handled });
  return true;
}

const FAKE_TEXT = {
  title: msg("测试付款"),
  note: msg("这是开发与测试用的模拟付款页，不会真的扣款。"),
  amount: msg("金额"),
  tax: msg("其中消费税"),
  success: msg("支付成功"),
  failure: msg("支付失败"),
  done: msg("这次付款已经结束。"),
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 打桩模式的假结账页（GET 渲染两个按钮，POST 提交结果）：只有这次结账所属工作空间的所有者能用 */
async function fakeCheckout(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, method: string, h: Helpers): Promise<void> {
  if (stripeMode() !== "fake" || !fakeBillingAllowed()) fail(404, "接口不存在");
  if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
  const s = fakeCheckoutSession(id);
  if (!s) fail(404, "结账会话不存在或已过期");
  const owner = await authorize(ctx.userId, s!.workspaceId).catch(() => null);
  if (!owner || owner.role !== "owner") fail(403, "只有工作空间所有者可以管理套餐与账单");
  const locale = requestLocale(req);
  const tr = (k: string) => translate(locale, k);
  if (method === "GET") {
    const label = s!.mode === "subscription" ? `${tr(s!.metadata.plan ? planLabel(s!.metadata.plan) : "")} · ${tr(s!.metadata.interval === "year" ? msg("按年付") : msg("按月付"))}` : `${tr(msg("购买积分"))} · ${s!.metadata.pack}`;
    const total = formatMoneyPlain(s!.amount + s!.tax, s!.currency, locale);
    const body =
      s!.status !== "open"
        ? `<p>${esc(tr(FAKE_TEXT.done))}</p>`
        : `<form method="post"><button name="result" value="success">${esc(tr(FAKE_TEXT.success))}</button> <button name="result" value="fail">${esc(tr(FAKE_TEXT.failure))}</button></form>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(tr(FAKE_TEXT.title))}</title>` +
        `<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}h1{font-size:1.25rem}.muted{color:#666;font-size:.875rem}button{font-size:1rem;padding:.5rem 1rem;margin:.25rem .5rem .25rem 0}</style></head><body>` +
        `<h1>${esc(tr(FAKE_TEXT.title))}</h1><p class="muted">${esc(tr(FAKE_TEXT.note))}</p><p>${esc(label)}</p>` +
        `<p>${esc(tr(FAKE_TEXT.amount))}：<strong data-amount="${s!.amount + s!.tax}">${esc(total)}</strong>${s!.tax ? ` <span class="muted">（${esc(tr(FAKE_TEXT.tax))} ${esc(formatMoneyPlain(s!.tax, s!.currency, locale))}）</span>` : ""}</p>${body}</body></html>`,
    );
    return;
  }
  // POST：表单（result=success|fail）或 JSON { result }
  const raw = (await rawBody(req, 10_000)).toString("utf8");
  const ct = String(req.headers["content-type"] ?? "");
  const result = ct.includes("application/json") ? (JSON.parse(raw || "{}") as { result?: string }).result : new URLSearchParams(raw).get("result");
  if (result !== "success" && result !== "fail") fail(400, "请求参数不合法：{details}", { details: "result" });
  const { redirect } = await completeFakeCheckout(id, result as "success" | "fail").catch((e) => {
    if (e instanceof Error && e.message.startsWith("fake stripe:")) fail(409, "这次付款已经结束。");
    throw e;
  });
  if (ct.includes("application/json")) return h.send(res, { redirect });
  res.writeHead(303, { Location: redirect, "Cache-Control": "no-store" });
  res.end();
}

const planLabel = (p: string) => PLAN_LABEL[p as PlanId] ?? p;
const MINOR: Record<Currency, number> = { CNY: 100, JPY: 1, USD: 100 };
const TAG: Record<Locale, string> = { zh: "zh-CN", en: "en-US", ja: "ja-JP" };
/** 与前端 src/features/billing/format.ts 的 formatMoney 同一规则（假结账页是服务端渲染的） */
function formatMoneyPlain(amount: number, currency: Currency, locale: Locale): string {
  const whole = amount % MINOR[currency] === 0;
  const home = locale === "zh" ? "CNY" : locale === "ja" ? "JPY" : "USD";
  return new Intl.NumberFormat(TAG[locale], { style: "currency", currency, currencyDisplay: currency === home || currency === "USD" ? "narrowSymbol" : "code", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(amount / MINOR[currency]);
}

/** /api/billing/*（B5）与 /api/admin/billing/{stripe,invoices,workspaces/:id/invoices}；处理了返回 true */
export async function handlePaymentApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const locale = requestLocale(req);
  if (parts[0] === "billing") {
    const [, a, b] = parts;
    const n = parts.length;
    if (method === "GET" && n === 1) {
      // ?currency=：升级对话框切换币种（B7）
      const c = url.searchParams.get("currency");
      return void h.send(res, await billingOverview(ctx, locale, c === "USD" || c === "JPY" || c === "CNY" ? c : undefined)), true;
    }
    if (method === "POST" && a === "checkout" && n === 2) {
      const body = parse(z.object({ plan: planSchema, interval: intervalSchema, currency: currencySchema.optional() }), await h.json(req, 2000));
      h.send(res, await checkoutSubscription(ctx, body as { plan: PlanId; interval: Interval; currency?: Currency }, { locale, returnUrl: billingPageUrl(req) }));
      return true;
    }
    if (method === "POST" && a === "credits" && b === "checkout" && n === 3) {
      const body = parse(z.object({ pack: z.string().min(1).max(40) }), await h.json(req, 1000));
      h.send(res, await checkoutCredits(ctx, body, { locale, returnUrl: billingPageUrl(req) }));
      return true;
    }
    if (method === "POST" && a === "offline-invoice" && n === 2) {
      const body = parse(
        z.object({ kind: z.enum(["subscription", "credits"]), plan: planSchema.optional(), interval: intervalSchema.optional(), pack: z.string().min(1).max(40).optional(), details: BillingDetailsSchema }),
        await h.json(req, 10_000),
      );
      const inv = await createOfflineInvoice(ctx, body as never);
      h.send(res, (await invoiceForOwner(ctx, inv.id)), 201);
      return true;
    }
    if (method === "POST" && a === "change" && n === 2) {
      const body = parse(z.object({ plan: planSchema, interval: intervalSchema }), await h.json(req, 1000));
      h.send(res, await changeSubscriptionPlan(ctx, body as { plan: PlanId; interval: Interval }));
      return true;
    }
    if (method === "POST" && a === "cancel" && n === 2) return void (await cancelSubscription(ctx), h.send(res, { ok: true })), true;
    if (method === "POST" && a === "renew" && n === 2) return void (await renewSubscription(ctx), h.send(res, { ok: true })), true;
    if (method === "GET" && a === "seats" && b === "preview" && n === 3) return void h.send(res, await previewSeatChange(ctx, Number(url.searchParams.get("seats")))), true;
    if (method === "POST" && a === "seats" && n === 2) {
      const body = parse(z.object({ seats: z.number().int() }), await h.json(req, 1000));
      h.send(res, await setSubscriptionSeats(ctx, body.seats));
      return true;
    }
    if (method === "POST" && a === "portal" && n === 2) return void h.send(res, await openPortal(ctx, billingPageUrl(req))), true;
    if (method === "PUT" && a === "details" && n === 2) {
      const details = parse(BillingDetailsSchema, await h.json(req, 10_000));
      await setBillingDetails(ctx, details);
      h.send(res, { ok: true });
      return true;
    }
    if (method === "GET" && a === "invoices" && b && n === 3) return void h.send(res, await invoiceForOwner(ctx, b)), true;
    if ((method === "GET" || method === "POST") && a === "fake-checkout" && b && n === 3) return void (await fakeCheckout(req, res, ctx, b, method, h)), true;
    return false;
  }
  if (parts[0] === "admin" && parts[1] === "billing") {
    const [, , a, b, c] = parts;
    const n = parts.length;
    // 按 lookup_key 建 Stripe 产品与价格（幂等；打桩直接返回）：当前上架的套餐与积分包
    if (method === "POST" && a === "stripe" && b === "catalog" && n === 4) {
      await requirePlatformAdminFor(ctx);
      const cat = await loadCatalog();
      const specs = [
        ...(Object.keys(cat.currentPlan) as PlanId[]).flatMap((id) => planPriceSpecs(cat.plans[`${id}@${cat.currentPlan[id]}`]!)),
        ...cat.currentPacks.flatMap(packPriceSpecs),
      ];
      h.send(res, { lookupKeys: await stripeChannel().ensurePrices(specs), mode: stripeMode() });
      return true;
    }
    if (method === "POST" && a === "invoices" && b && c === "paid" && n === 5) {
      const body = parse(z.object({ paidAt: z.number().int().positive().optional(), channelRef: z.string().trim().max(120).optional(), note: z.string().trim().max(200).optional() }), await h.json(req, 2000));
      h.send(res, await markInvoicePaid(ctx, b, body));
      return true;
    }
    if (method === "POST" && a === "workspaces" && b && c === "invoices" && n === 5) {
      h.send(res, await registerManualInvoice(ctx, b, await h.json(req, 10_000)), 201);
      return true;
    }
  }
  return false;
}

/**
 * B9 上架价目时调：按这个版本建 Stripe 价格（幂等；打桩直接返回 lookup_key）。中国区不用 Stripe，直接返回空。
 */
export async function ensureStripePrices(entry: Pick<CatalogEntry, "kind" | "key" | "version">): Promise<string[]> {
  if (process.env.KUMI_REGION === "cn") return [];
  if (entry.kind === "plan") return stripeChannel().ensurePrices(planPriceSpecs(await planAt(entry.key as PlanId, entry.version)));
  const cat = await loadCatalog();
  const pack = cat.packs[`${entry.key}@${entry.version}`];
  return pack ? stripeChannel().ensurePrices(packPriceSpecs(pack)) : [];
}
