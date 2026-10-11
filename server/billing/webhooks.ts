// Stripe webhook（计划 §0.2 第 9 条；B5）：POST /api/billing/stripe/webhook，读原始请求体验签（STRIPE_WEBHOOK_SECRET；打桩用 whsec_fake）。
// 真 Stripe 推来的事件与打桩（stripe-fake.ts）自签的事件走这同一个函数。
//   1. 验签（时间戳 5 分钟内）；不对 → 400；
//   2. 涉及订阅的事件先回读一次订阅对象（以最新状态为准：重放、乱序都只会落到最新状态）——网络请求放在事务外；
//   3. 事务里先写 idempotency（键 stripe:<event.id>；主键冲突 = 处理过了，整个事务回滚、返回 handled: false），再按事件改订阅 / 账单 / 积分；
//      处理出错整个事务回滚、返回 500，Stripe 会重试。
import type { Currency } from "../../shared/billing/types.ts";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { BillingInvoices, BillingSubscriptions, Idempotency } from "../db/entities.ts";
import { log } from "../log.ts";
import { audit, fail, transaction } from "../store.ts";
import { loadCatalog } from "./catalog.ts";
import { stripeChannel } from "./channels/index.ts";
import type { RemoteSubscription } from "./channels/types.ts";
import { billingNow } from "./clock.ts";
import { grantCredits } from "./credits.ts";
import { insertInvoice, type InvoiceLine } from "./invoices.ts";
import { notifyBillingOwners, syncStripeSubscription, systemCtx, type SyncResult } from "./lifecycle.ts";
import { normalizeStripeSubscription, parseLookupKey } from "./stripe-keys.ts";
import { webhookSecret } from "./stripe-config.ts";
import { verifyStripeSignature } from "./stripe-signature.ts";

/** idempotency 表里 webhook 事件的「工作空间」列（事件 id 全局唯一，不按工作空间分）；runId 写非空值，免得被保留期清理当成中断的占位删掉 */
const IDEM_WS = "_stripe";
const IDEM_RUN = "stripe";
const DAY_MS = 86_400_000;

/** 拒付（charge.dispute.created）的处理：B10 登记「暂停 + 记卡指纹」；没登记时只记审计 */
let disputeHandler: ((workspaceId: string, dispute: any) => Promise<void>) | null = null;
export function setDisputeHandler(fn: ((workspaceId: string, dispute: any) => Promise<void>) | null): void {
  disputeHandler = fn;
}

/** 绑卡（订阅落库时看到默认付款方式的卡指纹）：B10 登记「记录首次绑卡、黑名单里的卡暂停 Kumi 模型」；没登记时不做 */
let cardBoundHandler: ((workspaceId: string, fingerprint: string) => Promise<void>) | null = null;
export function setCardBoundHandler(fn: ((workspaceId: string, fingerprint: string) => Promise<void>) | null): void {
  cardBoundHandler = fn;
}

type StripeEvent = { id: string; type: string; created?: number; data?: { object?: any } };

/** 事件涉及的订阅 id（checkout 会话、订阅对象、账单） */
function subscriptionIdOf(e: StripeEvent): string | null {
  const o = e.data?.object ?? {};
  if (e.type.startsWith("customer.subscription.")) return typeof o.id === "string" ? o.id : null;
  if (e.type === "checkout.session.completed") return o.mode === "subscription" && typeof o.subscription === "string" ? o.subscription : null;
  if (e.type.startsWith("invoice.")) {
    const s = o.subscription ?? o.parent?.subscription_details?.subscription;
    return typeof s === "string" ? s : (s?.id ?? null);
  }
  return null;
}

async function workspaceOfCustomer(customer: unknown): Promise<string | null> {
  if (typeof customer !== "string" || !customer) return null;
  const row = await repo(BillingSubscriptions).findOne({ where: { customerRef: customer }, select: { id: true, workspaceId: true } });
  return row?.workspaceId ?? null;
}

/** Stripe 账单 → Kumi 账单镜像（按 channelRef = Stripe invoice id 找；已付的不再改回未付） */
async function mirrorInvoice(workspaceId: string, o: any, status: "paid" | "open", now: number): Promise<void> {
  const ref = String(o.id ?? "");
  if (!ref) return;
  const existing = await repo(BillingInvoices).findOneBy({ channelRef: ref });
  if (existing) {
    if (existing.status !== "paid" && existing.status !== status) await repo(BillingInvoices).update({ id: existing.id }, { status, paidAt: status === "paid" ? now : null, updatedAt: now });
    return;
  }
  const currency = String(o.currency ?? "usd").toUpperCase() as Currency;
  const lines: InvoiceLine[] = (o.lines?.data ?? []).map((l: any): InvoiceLine => {
    const k = parseLookupKey(l?.price?.lookup_key ?? l?.pricing?.price_details?.price);
    const amount = Number(l.amount) || 0;
    const quantity = Number(l.quantity) || 1;
    if (l.proration) return { kind: "proration", amount };
    if (k?.kind === "plan") return { kind: k.seat ? "seat" : "plan", plan: k.plan, interval: k.interval, quantity, unitAmount: Math.round(amount / quantity), amount };
    return { kind: "manual", description: String(l.description ?? ""), quantity, unitAmount: Math.round(amount / quantity), amount };
  });
  const subtotal = Number(o.subtotal ?? o.amount_due ?? 0) || 0;
  const total = Number(o.total ?? subtotal) || 0;
  const tax = Number(o.tax ?? Math.max(0, total - subtotal)) || 0;
  await insertInvoice({
    workspaceId,
    kind: "subscription",
    channel: "stripe",
    status,
    currency,
    subtotal,
    tax,
    lines,
    applies: { type: "none" },
    paidAt: status === "paid" ? now : null,
    channelRef: ref,
    hostedUrl: typeof o.hosted_invoice_url === "string" ? o.hosted_invoice_url : null,
    createdBy: "stripe",
    at: now,
  });
}

/** 积分包结账完成：账单镜像（channelRef = checkout session id）+ 发放加购积分（购买时间 + 有效期）+ 审计 */
async function purchasePack(o: any, now: number): Promise<void> {
  const workspaceId = String(o.metadata?.workspaceId ?? o.client_reference_id ?? "");
  const packId = String(o.metadata?.pack ?? "");
  const version = String(o.metadata?.version ?? "");
  if (!workspaceId || !packId) return void log.warn("积分包结账完成的事件缺 metadata", { session: o.id });
  if (await repo(BillingInvoices).exists({ where: { channelRef: String(o.id) } })) return;
  const c = await loadCatalog();
  const pack = c.packs[`${packId}@${version}`] ?? c.currentPacks.find((p) => p.id === packId);
  if (!pack) return void log.warn("积分包结账完成，但价目里没有这个积分包", { session: o.id, pack: packId, version });
  const currency = String(o.currency ?? "usd").toUpperCase() as Currency;
  const subtotal = Number(o.amount_subtotal ?? o.amount_total ?? 0) || 0;
  const total = Number(o.amount_total ?? subtotal) || 0;
  const inv = await insertInvoice({
    workspaceId,
    kind: "credits",
    channel: "stripe",
    status: "paid",
    currency,
    subtotal,
    tax: Math.max(0, total - subtotal),
    lines: [{ kind: "pack", pack: pack.id, credits: pack.credits, quantity: 1, unitAmount: subtotal, amount: subtotal }],
    applies: { type: "credits", pack: pack.id, version: pack.version, credits: pack.credits, validDays: pack.validDays },
    paidAt: now,
    channelRef: String(o.id),
    createdBy: "stripe",
    at: now,
  });
  await grantCredits(workspaceId, { kind: "purchase", credits: pack.credits, expiresAt: now + pack.validDays * DAY_MS, invoiceId: inv.id, reason: pack.id });
  await audit(systemCtx(workspaceId), "billing.credits.purchase", workspaceId, { pack: pack.id, credits: pack.credits, currency, total, channel: "stripe" });
}

/**
 * 处理一个 Stripe webhook。签名不对 → 400（ApiError）；同一事件第二次 → { handled: false }；处理出错抛出（路由回 500，Stripe 重试）。
 */
export async function handleStripeWebhook(rawBody: Buffer, signature: string): Promise<{ handled: boolean }> {
  const now = billingNow();
  if (!verifyStripeSignature(rawBody, signature, webhookSecret(), now)) fail(400, "Stripe 签名无效");
  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    fail(400, "请求必须是有效 JSON");
  }
  if (!event!?.id || typeof event!.type !== "string") fail(400, "不是有效的 Stripe 事件");
  const e = event!;
  const key = `stripe:${e.id}`.slice(0, 255);
  if (await repo(Idempotency).exists({ where: { workspaceId: IDEM_WS, key } })) return { handled: false };

  // 事务外：回读订阅对象（真 Stripe 是网络请求）。回读不到时退回用事件里带的订阅对象
  const subId = subscriptionIdOf(e);
  let remote: RemoteSubscription | null = null;
  if (subId) {
    remote = await stripeChannel().retrieveSubscription(subId);
    if (!remote && e.type.startsWith("customer.subscription.")) remote = normalizeStripeSubscription(e.data?.object);
    if (remote && !remote.workspaceId && e.type === "checkout.session.completed") remote.workspaceId = String(e.data?.object?.metadata?.workspaceId ?? "") || null;
  }

  const after: (() => Promise<void>)[] = [];
  try {
    await transaction(async () => {
      await repo(Idempotency).insert({ workspaceId: IDEM_WS, key, runId: IDEM_RUN, sessionId: null, createdAt: now });
      const o = e.data?.object ?? {};
      let sync: SyncResult = null;
      switch (e.type) {
        case "checkout.session.completed":
          if (o.mode === "payment") await purchasePack(o, now);
          else if (remote) sync = await syncStripeSubscription(remote, now);
          break;
        case "customer.subscription.created":
        case "customer.subscription.updated":
        case "customer.subscription.deleted":
          if (remote) sync = await syncStripeSubscription(remote, now);
          break;
        case "invoice.paid":
        case "invoice.payment_failed": {
          if (remote) sync = await syncStripeSubscription(remote, now);
          const ws = sync?.workspaceId ?? (await workspaceOfCustomer(o.customer));
          if (ws) await mirrorInvoice(ws, o, e.type === "invoice.paid" ? "paid" : "open", now);
          break;
        }
        case "charge.dispute.created": {
          const ws = (await workspaceOfCustomer(o.customer)) ?? (typeof o.metadata?.workspaceId === "string" ? o.metadata.workspaceId : null);
          if (!ws) {
            log.warn("收到拒付，但找不到对应的工作空间", { dispute: o.id });
            break;
          }
          await audit(systemCtx(ws), "billing.dispute", ws, { dispute: String(o.id ?? ""), amount: Number(o.amount) || 0, reason: String(o.reason ?? "") });
          if (disputeHandler) await disputeHandler(ws, o);
          break;
        }
        default:
          // 没订阅的事件类型：只记下处理过（Stripe 后台建议只订阅需要的事件，见 docs/DEPLOY.md）
          break;
      }
      // 卡指纹（B10）：结账完成、订阅更新时看到的默认付款方式
      if (sync?.workspaceId && remote?.cardFingerprint && cardBoundHandler) await cardBoundHandler(sync.workspaceId, remote.cardFingerprint);
      // 进入逾期（续费扣款失败）：通知所有者 + 邮件。只在状态迁移的那一次发（订阅更新与账单失败两个事件谁先到都只发一条）
      if (sync?.status === "past_due" && sync.previousStatus !== "past_due") {
        const ws = sync.workspaceId;
        after.push(() => notifyBillingOwners(ws, "payment_failed", {}, { mail: true }));
      }
    });
  } catch (err) {
    if (isUniqueViolation(err) && (await repo(Idempotency).exists({ where: { workspaceId: IDEM_WS, key } }))) return { handled: false };
    throw err;
  }
  for (const fn of after) await fn();
  return { handled: true };
}
