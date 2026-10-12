// 线下付款（计划 B5；设计 6.3、决定 7、8；Q7）：中国区对公转账的付款通知书、平台管理员确认到账、日本請求書的登记。
//   - 付款通知书：收款账户（BILLING_BANK_ACCOUNT_CN / _JP）、金额、唯一识别码（= 账单编号，付款附言填它）、14 天有效；
//     每个工作空间同时只能有一张未付的（锁工作空间行后再查，并发两张只成功一张）。
//   - 套餐：生成后**立即开通**（pending_payment，开通前的样子存进 previous），确认到账才发本期积分；14 天没到账回到原套餐（billingTick）。
//   - 续费（中国 MVP 不做自动续费）：到期前 7 天生成下一期付款通知书并提醒；到期没付进入逾期（past_due），14 天暂停 Kumi 模型、30 天降为免费版。
//   - 确认到账（平台管理员）：条件更新 open → paid，然后按 applies 生效。界面在平台管理「订阅」（B9）。
import { z } from "zod";
import { OFFLINE_INVOICE_VALID_DAYS, OFFLINE_RENEW_NOTICE_DAYS, type BillingDetails, type Currency, type InvoiceKind, type Interval, type PlanId } from "../../shared/billing/types.ts";
import { repo } from "../db/data-source.ts";
import { BillingInvoices, BillingSubscriptions, Workspaces } from "../db/entities.ts";
import { lockTree } from "../assets/paths.ts";
import { requirePlatformAdminFor } from "../platform-admin.ts";
import { audit, fail, parse, transaction, type Context } from "../store.ts";
import { creditPacks, loadCatalog, planAt } from "./catalog.ts";
import { billingNow } from "./clock.ts";
import { grantCredits } from "./credits.ts";
import { insertInvoice, invoiceView, parseJson, type InvoiceApplies, type InvoiceLine, type InvoiceRow, type InvoiceView } from "./invoices.ts";
import { notifyBillingOwners, previousOf, requireBillingOwner, systemCtx, transitionSubscription, updateSubscription, type PreviousState } from "./lifecycle.ts";
import { billingRegion } from "./region.ts";
import { addInterval } from "./stripe-keys.ts";
import { editorCount, invalidateEntitlements, planOfRow, subscriptionOf, type SubscriptionRow } from "./subscriptions.ts";

const DAY_MS = 86_400_000;
const SELF_SERVE: PlanId[] = ["starter", "pro"];

/** 收款账户（环境变量 JSON：{ name 户名, bank 开户行, account 账号, branch? 支店 / 支行, type? 口座種別 }）；没配时 null（界面写「请联系我们获取收款账户」） */
export type Payee = { name: string; bank: string; account: string; branch?: string; type?: string };
export function payeeFor(currency: Currency): Payee | null {
  const raw = currency === "CNY" ? process.env.BILLING_BANK_ACCOUNT_CN : currency === "JPY" ? process.env.BILLING_BANK_ACCOUNT_JP : undefined;
  const v = parseJson<Partial<Payee> | null>(raw, null);
  return v && v.name && v.account ? { name: String(v.name), bank: String(v.bank ?? ""), account: String(v.account), ...(v.branch ? { branch: String(v.branch) } : {}), ...(v.type ? { type: String(v.type) } : {}) } : null;
}

export const BillingDetailsSchema = z.object({
  name: z.string().trim().min(1).max(200),
  taxId: z.string().trim().max(64).optional(),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(64).optional(),
  bank: z.string().trim().max(200).optional(),
  account: z.string().trim().max(64).optional(),
  email: z.string().trim().max(200).optional(),
  jpRegistrationNo: z.string().trim().max(32).optional(),
});

type SubApplies = Extract<InvoiceApplies, { type: "subscription" }>;

/** 一期订阅的金额与明细：基础价 + 额外编辑者席位 × 单价（价格按当前上架版本——续约时换成新价，决定 14） */
async function subscriptionCharge(plan: PlanId, interval: "month" | "year", currency: Currency, seats: number): Promise<{ amount: number; lines: InvoiceLine[]; version: string; price: SubApplies["price"]; seats: number }> {
  const def = await planAt(plan);
  const price = def.prices[currency]?.[interval];
  if (!price) fail(400, "这个套餐没有 {currency} 的价格", { currency });
  const included = def.entitlements.editorSeatsIncluded ?? 0;
  const extra = Math.max(0, seats - included);
  const lines: InvoiceLine[] = [{ kind: "plan", plan, interval, quantity: 1, unitAmount: price!.base, amount: price!.base }];
  if (extra > 0 && price!.extraSeat != null) lines.push({ kind: "seat", plan, interval, quantity: extra, unitAmount: price!.extraSeat, amount: price!.extraSeat * extra });
  return { amount: lines.reduce((s, l) => s + (l as { amount: number }).amount, 0), lines, version: def.version, price: price!, seats: Math.max(seats, included) };
}

/** 工作空间未付的线下账单 */
const openOffline = (workspaceId: string) => repo(BillingInvoices).findOneBy({ workspaceId, channel: "offline", status: "open" });

/**
 * 生成付款通知书（所有者；只在中国区）。kind = subscription：立即开通套餐（pending_payment），到账后发本期积分；
 * 当前已是同一套餐、同一周期的线下订阅时是提前续费（不改订阅）。kind = credits：到账后发积分包。已有未付的 → 409。
 */
export async function createOfflineInvoice(ctx: Context, r: { kind: InvoiceKind; plan?: PlanId; interval?: Interval; pack?: string; details: BillingDetails }): Promise<InvoiceRow> {
  requireBillingOwner(ctx);
  if (billingRegion() !== "cn") fail(400, "对公转账只在中国区提供：请用银行卡付款");
  const details = parse(BillingDetailsSchema, r.details) as BillingDetails;
  const now = billingNow();
  const currency: Currency = "CNY";
  // 金额先在事务外算好（读价目）；事务里锁工作空间行、查「未付的」、写账单与订阅
  let charge: Awaited<ReturnType<typeof subscriptionCharge>> | null = null;
  let packApplies: Extract<InvoiceApplies, { type: "credits" }> | null = null;
  let packPrice = 0;
  if (r.kind === "subscription") {
    if (!r.plan || !SELF_SERVE.includes(r.plan)) fail(400, "这个套餐不能自助购买：企业版请联系我们");
    if (r.interval !== "month" && r.interval !== "year") fail(400, "付款周期只能是按月或按年");
    charge = await subscriptionCharge(r.plan!, r.interval as "month" | "year", currency, await editorCount(ctx.workspaceId));
  } else if (r.kind === "credits") {
    const sub = await subscriptionOf(ctx.workspaceId);
    if (planOfRow(sub) === "free") fail(402, "免费版不能购买积分：请先升级套餐", undefined, { code: "plan_required", details: { current: "free", plan: "starter" } });
    const pack = (await creditPacks(currency)).find((p) => p.id === r.pack);
    if (!pack) fail(400, "没有这个积分包，请刷新后重试");
    packApplies = { type: "credits", pack: pack!.id, version: pack!.version, credits: pack!.credits, validDays: pack!.validDays };
    packPrice = pack!.prices[currency]!;
  } else fail(400, "付款通知书只能用来购买套餐或积分");

  const inv = await transaction(async () => {
    await lockTree(ctx.workspaceId);
    if (await openOffline(ctx.workspaceId)) fail(409, "已经有一张未付的付款通知书：请先完成付款，或等它过期后再生成");
    const sub = await subscriptionOf(ctx.workspaceId);
    if (!sub.id) fail(409, "这个工作空间还没有订阅记录，请刷新后重试");
    if (sub.channel === "stripe" && ["active", "past_due", "canceled"].includes(sub.status)) fail(409, "当前订阅用银行卡付款：请在「套餐与账单」里更改");
    const dueAt = now + OFFLINE_INVOICE_VALID_DAYS * DAY_MS;
    if (packApplies) {
      const inv = await insertInvoice({ workspaceId: ctx.workspaceId, kind: "credits", channel: "offline", status: "open", currency, subtotal: packPrice, tax: 0, lines: [{ kind: "pack", pack: packApplies.pack, credits: packApplies.credits, quantity: 1, unitAmount: packPrice, amount: packPrice }], applies: packApplies, reference: true, dueAt, details, createdBy: ctx.userId, at: now });
      await updateSubscription(sub, { billingDetails: JSON.stringify(details) }, now);
      return inv;
    }
    const c = charge!;
    const plan = r.plan!;
    const interval = r.interval as "month" | "year";
    const renewal = sub.channel === "offline" && sub.status === "active" && sub.plan === plan && sub.interval === interval && !!sub.periodEnd;
    const periodStart = renewal ? Number(sub.periodEnd) : now;
    const applies: SubApplies = { type: "subscription", plan, interval, planVersion: c.version, price: c.price, seats: c.seats, periodStart, periodEnd: addInterval(periodStart, interval), renewal };
    const inv = await insertInvoice({ workspaceId: ctx.workspaceId, kind: "subscription", channel: "offline", status: "open", currency, subtotal: c.amount, tax: 0, lines: c.lines, applies, reference: true, dueAt, details, createdBy: ctx.userId, at: now });
    const patch: Partial<SubscriptionRow> = { billingDetails: JSON.stringify(details) };
    if (!renewal)
      Object.assign(patch, {
        plan,
        planVersion: c.version,
        status: "pending_payment",
        interval,
        currency,
        seats: c.seats,
        price: JSON.stringify(c.price),
        periodStart: applies.periodStart,
        periodEnd: applies.periodEnd,
        trialEndsAt: null,
        cancelAt: null,
        scheduled: null,
        previous: JSON.stringify(previousOf(sub)),
        channel: "offline",
        subscriptionRef: null,
        paymentMethod: null,
        pastDueSince: null,
      } satisfies Partial<SubscriptionRow>);
    if (!(await updateSubscription(sub, patch, now))) fail(409, "订阅刚刚有变化，请刷新后重试");
    return inv;
  });
  invalidateEntitlements(ctx.workspaceId);
  await audit(ctx, "billing.invoice.create", inv.id, { number: inv.number, kind: inv.kind, total: Number(inv.total), currency, channel: "offline" });
  return inv;
}

/** GET /api/billing/invoices/:id（所有者）：付款通知书可打印页的数据（账单 + 收款账户 + 開票信息 + 日本的登録番号） */
export async function invoiceForOwner(ctx: Context, invoiceId: string): Promise<{ invoice: InvoiceView; payee: Payee | null; details: BillingDetails | null; workspaceName: string; jpRegistrationNo: string | null }> {
  requireBillingOwner(ctx);
  const row = await repo(BillingInvoices).findOneBy({ id: invoiceId, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "账单不存在");
  const ws = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, name: true } });
  const view = invoiceView(row!);
  const details = parseJson<{ details?: BillingDetails } | null>(row!.taxInvoice, null)?.details ?? parseJson<BillingDetails | null>((await subscriptionOf(ctx.workspaceId)).billingDetails, null);
  return {
    invoice: view,
    payee: row!.channel === "offline" ? payeeFor(view.currency) : null,
    details,
    workspaceName: ws?.name ?? "",
    jpRegistrationNo: view.currency === "JPY" ? (process.env.JP_INVOICE_REGISTRATION_NO ?? "").trim() || null : null,
  };
}

/** 订阅类账单到账后生效：周期、状态 active、清 previous / pastDueSince；返回要补发本期积分的数量（积分，0 = 不补） */
async function applySubscriptionPaid(sub: SubscriptionRow, a: SubApplies, paidAt: number, currency: Currency): Promise<number> {
  const def = await planAt(a.plan, a.planVersion).catch(() => planAt(a.plan));
  const monthly = def.entitlements.monthlyCredits ?? 0;
  const stillPending = sub.status === "pending_payment" && sub.plan === a.plan;
  // 续费：周期推进到这一期；逾期中（这一期已经开始了）付款时补发本期积分（逾期期间本期积分为 0）
  if (a.renewal && sub.channel === "offline" && sub.plan === a.plan) {
    const late = paidAt >= a.periodStart;
    // 提前付：本期照旧，到期日延到下一期末；逾期后付：周期推进到这一期
    const ok = await updateSubscription(sub, { status: "active", periodStart: late ? a.periodStart : Number(sub.periodStart), periodEnd: a.periodEnd, planVersion: def.version, price: a.price ? JSON.stringify(a.price) : sub.price, seats: a.seats, pastDueSince: null, cancelAt: null }, paidAt);
    if (!ok) fail(409, "订阅刚刚有变化，请重试");
    return late && sub.status === "past_due" ? monthly : 0;
  }
  // 新开通 / 升级：pending_payment → active；已经回退了（14 天后才到账）也照样开通，周期从到账时算
  const patch: Partial<SubscriptionRow> = stillPending
    ? { status: "active", previous: null, pastDueSince: null }
    : {
        plan: a.plan,
        planVersion: def.version,
        status: "active",
        interval: a.interval,
        currency,
        seats: a.seats,
        price: a.price ? JSON.stringify(a.price) : null,
        periodStart: paidAt,
        periodEnd: addInterval(paidAt, a.interval),
        trialEndsAt: null,
        cancelAt: null,
        scheduled: null,
        previous: null,
        channel: "offline",
        subscriptionRef: null,
        pastDueSince: null,
      };
  if (!(await updateSubscription(sub, patch, paidAt))) fail(409, "订阅刚刚有变化，请重试");
  return monthly;
}

/**
 * 确认到账（平台管理员）：条件更新 open → paid（已处理过 → 409），然后按 applies 生效——订阅 active、周期、补发本期积分；积分包发放加购积分。
 * 审计记在账单所属的工作空间；所有者收到「已到账」通知。
 */
export async function markInvoicePaid(admin: Context, invoiceId: string, o: { paidAt?: number; channelRef?: string; note?: string } = {}): Promise<InvoiceView> {
  await requirePlatformAdminFor(admin);
  const paidAt = o.paidAt ?? billingNow();
  const inv = await repo(BillingInvoices).findOneBy({ id: invoiceId });
  if (!inv) fail(404, "账单不存在");
  const ws = inv!.workspaceId;
  const result = await transaction(async () => {
    await lockTree(ws);
    const r = await repo(BillingInvoices).update(
      { id: invoiceId, status: "open" },
      { status: "paid", paidAt, updatedAt: paidAt, ...(o.channelRef ? { channelRef: o.channelRef.slice(0, 120) } : {}), ...(o.note ? { note: o.note.slice(0, 200) } : {}) },
    );
    if (!r.affected) fail(409, "这张账单已经确认过或已作废");
    const applies = parseJson<InvoiceApplies>(inv!.applies, { type: "none" });
    let credits = 0;
    if (applies.type === "subscription") {
      const sub = await subscriptionOf(ws);
      credits = await applySubscriptionPaid(sub, applies, paidAt, inv!.currency as Currency);
      if (credits > 0) await grantCredits(ws, { kind: "period", credits, expiresAt: null, invoiceId, reason: "offline_paid", by: admin.userId });
    } else if (applies.type === "credits") {
      await grantCredits(ws, { kind: "purchase", credits: applies.credits, expiresAt: paidAt + applies.validDays * DAY_MS, invoiceId, reason: applies.pack, by: admin.userId });
      credits = applies.credits;
    }
    return { applies, credits };
  });
  invalidateEntitlements(ws);
  const actx: Context = { workspaceId: ws, userId: admin.userId, role: "owner" };
  await audit(actx, "billing.invoice.paid", invoiceId, { number: inv!.number, total: Number(inv!.total), currency: inv!.currency, credits: result.credits, channelRef: o.channelRef ?? null });
  if (result.applies.type === "credits") await audit(actx, "billing.credits.purchase", ws, { pack: result.applies.pack, credits: result.applies.credits, channel: "offline", invoice: inv!.number });
  await notifyBillingOwners(ws, "payment_received", { number: inv!.number });
  return invoiceView((await repo(BillingInvoices).findOneBy({ id: invoiceId }))!);
}

export const ManualInvoiceSchema = z.object({
  currency: z.enum(["CNY", "JPY", "USD"]),
  subtotal: z.number().int().min(0),
  tax: z.number().int().min(0).default(0),
  /** 外部会计软件里的請求書编号 */
  externalNumber: z.string().trim().max(120).optional(),
  description: z.string().trim().max(200).optional(),
  dueAt: z.number().int().positive().optional(),
  applies: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("subscription"), plan: z.enum(["starter", "pro", "enterprise", "agency_client"]), interval: z.enum(["month", "year"]), seats: z.number().int().min(0).optional() }),
      z.object({ type: z.literal("credits"), pack: z.string().min(1).max(40) }),
      z.object({ type: z.literal("none") }),
    ])
    .default({ type: "none" }),
  reason: z.string().trim().min(1).max(200),
});

/**
 * 平台管理员登记一张线下账单（日本請求書 / 合同账单，决定 8：MVP 手工开）。不立即改订阅；「确认到账」时按 applies 生效
 * （套餐：周期从到账时算；积分包：发放加购积分）。金额由运营按外部請求書填写（含税额）。
 */
export async function registerManualInvoice(admin: Context, workspaceId: string, body: unknown): Promise<InvoiceView> {
  await requirePlatformAdminFor(admin);
  const b = parse(ManualInvoiceSchema, body) as z.output<typeof ManualInvoiceSchema>;
  if (!(await repo(Workspaces).exists({ where: { id: workspaceId } }))) fail(404, "工作空间不存在");
  const now = billingNow();
  let applies: InvoiceApplies = { type: "none" };
  if (b.applies.type === "subscription") {
    const def = await planAt(b.applies.plan);
    const included = def.entitlements.editorSeatsIncluded ?? 0;
    applies = { type: "subscription", plan: b.applies.plan, interval: b.applies.interval, planVersion: def.version, price: def.prices[b.currency]?.[b.applies.interval] ?? null, seats: Math.max(included, b.applies.seats ?? included), periodStart: now, periodEnd: addInterval(now, b.applies.interval), renewal: false };
  } else if (b.applies.type === "credits") {
    const pack = (await loadCatalog()).currentPacks.find((p) => p.id === (b.applies as { pack: string }).pack);
    if (!pack) fail(400, "没有这个积分包");
    applies = { type: "credits", pack: pack!.id, version: pack!.version, credits: pack!.credits, validDays: pack!.validDays };
  }
  const inv = await insertInvoice({
    workspaceId,
    kind: "manual",
    channel: "offline",
    status: "open",
    currency: b.currency,
    subtotal: b.subtotal,
    tax: b.tax,
    lines: [{ kind: "manual", description: b.description ?? "", quantity: 1, unitAmount: b.subtotal, amount: b.subtotal }],
    applies,
    reference: true,
    dueAt: b.dueAt ?? now + OFFLINE_INVOICE_VALID_DAYS * DAY_MS,
    channelRef: b.externalNumber ?? null,
    note: b.reason,
    createdBy: admin.userId,
    at: now,
  });
  await audit({ workspaceId, userId: admin.userId, role: "owner" }, "billing.invoice.create", inv.id, { number: inv.number, kind: "manual", total: Number(inv.total), currency: b.currency, externalNumber: b.externalNumber ?? null, reason: b.reason });
  return invoiceView(inv);
}

// ---------------------------------------------------------------- billingTick 的线下步骤

/** pending_payment 超过 14 天没到账：账单作废、订阅回到开通前（条件更新：只在仍是 pending_payment 时） */
export async function revertExpiredPending(now: number): Promise<number> {
  const due = await repo(BillingInvoices).find({ where: { channel: "offline", status: "open" }, take: 1000 });
  let n = 0;
  for (const inv of due) {
    if (inv.dueAt == null || Number(inv.dueAt) > now) continue;
    const applies = parseJson<InvoiceApplies>(inv.applies, { type: "none" });
    // 续费账单不在这里作废：到期没付由逾期步骤处理（付款通知书一直有效到降为免费版）
    if (applies.type === "subscription" && applies.renewal) continue;
    if (inv.kind === "manual") continue;
    const voided = await repo(BillingInvoices).update({ id: inv.id, status: "open" }, { status: "void", note: "14 天未到账，自动作废", updatedAt: now });
    if (!voided.affected) continue;
    n++;
    await audit(systemCtx(inv.workspaceId), "billing.invoice.void", inv.id, { number: inv.number, reason: "expired" });
    if (applies.type !== "subscription") continue;
    const sub = await repo(BillingSubscriptions).findOneBy({ workspaceId: inv.workspaceId });
    const prev = parseJson<PreviousState | null>(sub?.previous ?? null, null);
    if (!sub || sub.status !== "pending_payment" || !prev) continue;
    if (await transitionSubscription(sub, "pending_payment", { ...prev, previous: null }, now)) {
      await audit(systemCtx(inv.workspaceId), "billing.plan.change", inv.workspaceId, { from: sub.plan, to: prev.plan, reason: "offline_unpaid" });
      await notifyBillingOwners(inv.workspaceId, "invoice_overdue", { number: inv.number, reverted: true });
    }
  }
  return n;
}

/** 到期前 7 天生成下一期付款通知书并提醒（线下订阅，未取消、还没有未付的通知书）；逾期中的没有通知书时也补一张 */
export async function offlineRenewals(now: number): Promise<number> {
  const subs = await repo(BillingSubscriptions).find({ where: [{ channel: "offline", status: "active" }, { channel: "offline", status: "past_due" }], take: 1000 });
  let n = 0;
  for (const s of subs) {
    if (s.periodEnd == null || Number(s.periodEnd) - OFFLINE_RENEW_NOTICE_DAYS * DAY_MS > now) continue;
    if (s.interval !== "month" && s.interval !== "year") continue;
    const plan = planOfRow(s);
    const created = await transaction(async () => {
      await lockTree(s.workspaceId);
      if (await openOffline(s.workspaceId)) return null;
      const fresh = await repo(BillingSubscriptions).findOneBy({ id: s.id });
      if (!fresh || fresh.channel !== "offline" || !["active", "past_due"].includes(fresh.status)) return null;
      const interval = fresh.interval as "month" | "year";
      const c = await subscriptionCharge(plan, interval, fresh.currency as Currency, Number(fresh.seats) || 0);
      const periodStart = Number(fresh.periodEnd);
      const applies: SubApplies = { type: "subscription", plan, interval, planVersion: c.version, price: c.price, seats: c.seats, periodStart, periodEnd: addInterval(periodStart, interval), renewal: true };
      const details = parseJson<BillingDetails | null>(fresh.billingDetails, null);
      return insertInvoice({ workspaceId: s.workspaceId, kind: "subscription", channel: "offline", status: "open", currency: fresh.currency as Currency, subtotal: c.amount, tax: 0, lines: c.lines, applies, reference: true, dueAt: periodStart, details, createdBy: "system", at: now });
    });
    if (!created) continue;
    n++;
    await audit(systemCtx(s.workspaceId), "billing.invoice.create", created.id, { number: created.number, kind: "subscription", renewal: true, total: Number(created.total) });
    await notifyBillingOwners(s.workspaceId, "renewal_due", { number: created.number, reference: created.reference ?? created.number, date: new Date(Number(s.periodEnd)).toISOString().slice(0, 10) }, { mail: true });
  }
  return n;
}

/** 线下订阅到期没付（续费的付款通知书还开着）：active → past_due，pastDueSince = 到期时间 */
export async function offlineOverdue(now: number): Promise<number> {
  const subs = await repo(BillingSubscriptions).find({ where: { channel: "offline", status: "active" }, take: 1000 });
  let n = 0;
  for (const s of subs) {
    if (s.periodEnd == null || Number(s.periodEnd) > now) continue;
    if (!(await transitionSubscription(s, "active", { status: "past_due", pastDueSince: Number(s.periodEnd) }, now))) continue;
    n++;
    await audit(systemCtx(s.workspaceId), "billing.past_due", s.workspaceId, { channel: "offline" });
    await notifyBillingOwners(s.workspaceId, "invoice_overdue", {});
  }
  return n;
}
