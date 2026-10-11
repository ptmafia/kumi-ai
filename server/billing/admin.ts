// 平台管理「订阅」（计划 B9；设计 7.4）：平台管理员在一页里查、改订阅，发放 / 扣回积分，确认到账，登记线下账单与发票，恢复被暂停的 Kumi 模型。
// 价目（套餐与积分包的版本、上架 / 下架）的写侧在 catalog.ts；确认到账、登记线下账单在 offline.ts（B5），路由在 payment-routes.ts。
//
// 规则：
//   - 全部接口 requirePlatformAdminFor（API Key 一律 403）；
//   - 每个写操作原因必填，写审计；订阅、积分、账单的审计记在被操作的工作空间（操作人 = 平台管理员），价目记在操作人当前的工作空间；
//   - 改订阅是条件更新（updatedAt），改完 invalidateEntitlements，套餐变了再按 B3 的 applyPlanChangeCredits 调本周期积分；
//   - 正在用银行卡按期自动付款（Stripe 订阅）的工作空间，套餐 / 周期 / 席位以 Stripe 为准，这里只能改权益覆盖（否则下一次续费事件会改回去）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { In, IsNull, Like, Not } from "typeorm";
import { z } from "zod";
import { planFrom, UNLOCKED_PLANS, validateCatalogData, type CatalogKind } from "../../shared/billing/catalog.ts";
import { displayCredits } from "../../shared/billing/credits.ts";
import { GRANT_VALID_DAYS_DEFAULT, PLAN_IDS, type BalanceView, type Entitlements, type Interval, type PlanId, type SubscriptionStatus, type SubscriptionView } from "../../shared/billing/types.ts";
import { repo } from "../db/data-source.ts";
import { BillingInvoices, BillingSubscriptions, CreditBalances, CreditLedger, Memberships, TrialClaims, Users, Workspaces } from "../db/entities.ts";
import { requirePlatformAdminFor } from "../platform-admin.ts";
import { audit, fail, id, parse, type Context } from "../store.ts";
import { catalogListing, loadCatalog, planAt, saveCatalogVersion, setCatalogStatus } from "./catalog.ts";
import { billingNow } from "./clock.ts";
import { applyPlanChangeCredits, balanceView, clawbackCredits, grantCredits } from "./credits.ts";
import { invoiceView, parseJson, type InvoiceApplies, type InvoiceView } from "./invoices.ts";
import { subscriptionView, transitionSubscription, updateSubscription, type PreviousState } from "./lifecycle.ts";
import { entitlements, invalidateEntitlements, planOfRow, subscriptionOf, type SubscriptionRow } from "./subscriptions.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const DAY_MS = 86_400_000;
const LIST_LIMIT = 50;

/** 审计记在被操作的工作空间里，操作人是平台管理员 */
const targetCtx = (admin: Context, workspaceId: string): Context => ({ workspaceId, userId: admin.userId, role: "owner" });

/** 原因必填（去掉首尾空格后不为空，最多 200 字） */
function reasonOf(v: unknown): string {
  const r = typeof v === "string" ? v.trim() : "";
  if (!r) fail(400, "请填写原因");
  return r.slice(0, 200);
}

async function requireWorkspace(workspaceId: string): Promise<{ id: string; name: string; createdAt: number }> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true, createdAt: true } });
  if (!w) fail(404, "工作空间不存在");
  return { id: w!.id, name: w!.name, createdAt: Number(w!.createdAt) };
}

// ---------------------------------------------------------------- 列表

export type AdminFilter = "all" | "awaiting" | "past_due" | "paused";
export type AdminWorkspaceRow = {
  id: string;
  name: string;
  ownerEmail: string | null;
  plan: PlanId;
  status: SubscriptionStatus;
  /** 本周期已用（积分） */
  used: number;
  /** 本周期套餐积分（积分）；null = 不限（内部） */
  total: number | null;
  /** 有未确认到账的线下账单 */
  awaiting: boolean;
  pastDue: boolean;
  paused: boolean;
  createdAt: number;
};

/** 搜索的工作空间：名称包含（不区分大小写）、id 完全一致或包含、所有者邮箱包含 */
async function searchIds(q: string): Promise<string[]> {
  const like = `%${q.toLowerCase()}%`;
  const ws = await repo(Workspaces).createQueryBuilder("w").select(["w.id"]).where("LOWER(w.name) LIKE :like OR LOWER(w.id) LIKE :like", { like }).take(500).getMany();
  const users = await repo(Users).createQueryBuilder("u").select(["u.id"]).where("LOWER(u.email) LIKE :like", { like }).take(500).getMany();
  const owned = users.length ? await repo(Memberships).find({ where: { userId: In(users.map((u) => u.id)), role: "owner" }, select: { workspaceId: true } }) : [];
  return [...new Set([...ws.map((w) => w.id), ...owned.map((m) => m.workspaceId)])];
}

/** GET /api/admin/billing/workspaces?q=&filter=：搜索 + 四个筛选，最多 50 行（最近新建的在前） */
export async function listWorkspaces(admin: Context, o: { q?: string; filter?: string } = {}): Promise<AdminWorkspaceRow[]> {
  await requirePlatformAdminFor(admin);
  const filter: AdminFilter = (["awaiting", "past_due", "paused"] as const).find((f) => f === o.filter) ?? "all";
  let ids: string[] | null = null;
  if (filter === "awaiting") ids = [...new Set((await repo(BillingInvoices).find({ where: { channel: "offline", status: "open" }, select: { workspaceId: true }, take: 2000 })).map((r) => r.workspaceId))];
  else if (filter === "past_due") ids = (await repo(BillingSubscriptions).find({ where: { status: "past_due" }, select: { workspaceId: true }, take: 2000 })).map((r) => r.workspaceId);
  else if (filter === "paused") ids = (await repo(CreditBalances).find({ where: { pausedAt: Not(IsNull()) }, select: { workspaceId: true }, take: 2000 })).map((r) => r.workspaceId);
  const q = String(o.q ?? "").trim().slice(0, 200);
  if (q) {
    const found = new Set(await searchIds(q));
    ids = ids ? ids.filter((x) => found.has(x)) : [...found];
  }
  if (ids && !ids.length) return [];
  const wss = await repo(Workspaces).find({
    where: ids ? { id: In(ids.slice(0, 2000)) } : {},
    select: { id: true, name: true, createdAt: true },
    order: { createdAt: "DESC" },
    take: LIST_LIMIT,
  });
  if (!wss.length) return [];
  const wsIds = wss.map((w) => w.id);
  const owners = await repo(Memberships).find({ where: { workspaceId: In(wsIds), role: "owner" }, select: { workspaceId: true, userId: true } });
  const emails = new Map(
    owners.length ? (await repo(Users).find({ where: { id: In([...new Set(owners.map((m) => m.userId))]) }, select: { id: true, email: true } })).map((u) => [u.id, u.email]) : [],
  );
  const open = new Set((await repo(BillingInvoices).find({ where: { workspaceId: In(wsIds), channel: "offline", status: "open" }, select: { workspaceId: true } })).map((r) => r.workspaceId));
  const out: AdminWorkspaceRow[] = [];
  for (const w of wss) {
    const sub = await subscriptionOf(w.id);
    const [bal, ent] = await Promise.all([balanceView(w.id), entitlements(w.id)]);
    const owner = owners.find((m) => m.workspaceId === w.id);
    out.push({
      id: w.id,
      name: w.name,
      ownerEmail: owner ? (emails.get(owner.userId) ?? null) : null,
      plan: planOfRow(sub),
      status: sub.status as SubscriptionStatus,
      used: bal.usedThisPeriod,
      total: ent.monthlyCredits === null ? null : bal.monthly,
      awaiting: open.has(w.id),
      pastDue: sub.status === "past_due",
      paused: !!bal.paused,
      createdAt: Number(w.createdAt),
    });
  }
  return out;
}

// ---------------------------------------------------------------- 详情

export type AdminLedgerRow = { at: number; credits: number; reason: string; note: string | null; by: string | null };
export type AdminWorkspaceDetail = {
  workspace: { id: string; name: string; createdAt: number };
  owners: { id: string; email: string; name: string }[];
  subscription: SubscriptionView;
  /** 套餐本身的权益（不含覆盖），编辑权益覆盖时作对照 */
  planEntitlements: Entitlements;
  /** 企业合同等的个别值 */
  overrides: Partial<Entitlements>;
  balance: BalanceView;
  /** 本周期发放（不含使用）的积分：套餐、加购、平台发放、试用 */
  grantedThisPeriod: number;
  /** 最近的积分变动（不含每次使用的扣减） */
  ledger: AdminLedgerRow[];
  invoices: InvoiceView[];
  /** 付款卡（B10 的 trial_claims）：这个工作空间绑过的卡数（card:<指纹>）、因拒付列入黑名单的卡数（card_block:<指纹>，来源是这个工作空间） */
  cards: { bound: number; blocked: number };
};

function parseOverrides(s: string | null): Partial<Entitlements> {
  const v = parseJson<unknown>(s, null);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<Entitlements>) : {};
}

/** 订阅上的套餐本身的权益（付费套餐按订阅锁定的版本，内部 / 免费版按当前上架版本），不含覆盖 */
async function planEntitlementsOf(sub: SubscriptionRow): Promise<Entitlements> {
  const plan = planOfRow(sub);
  const c = await loadCatalog();
  try {
    return planFrom(c, plan, !UNLOCKED_PLANS.includes(plan) && sub.planVersion ? sub.planVersion : undefined).entitlements;
  } catch {
    return planFrom(c, plan).entitlements;
  }
}

/** GET /api/admin/billing/workspaces/:id */
export async function workspaceDetail(admin: Context, workspaceId: string): Promise<AdminWorkspaceDetail> {
  await requirePlatformAdminFor(admin);
  const workspace = await requireWorkspace(workspaceId);
  const ms = await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true } });
  const owners = ms.length ? await repo(Users).find({ where: { id: In(ms.map((m) => m.userId)) }, select: { id: true, email: true, name: true } }) : [];
  const sub = await subscriptionOf(workspaceId);
  const balance = await balanceView(workspaceId);
  const grants = await repo(CreditLedger)
    .createQueryBuilder("l")
    .where("l.workspaceId = :ws AND l.at >= :from AND l.delta > 0 AND l.reason IN (:...reasons)", { ws: workspaceId, from: balance.periodStart, reasons: ["period_reset", "purchase", "grant", "upgrade", "adjust"] })
    .getMany();
  const ledger = await repo(CreditLedger)
    .createQueryBuilder("l")
    .where("l.workspaceId = :ws AND l.reason <> :usage", { ws: workspaceId, usage: "usage" })
    .orderBy("l.at", "DESC")
    .take(20)
    .getMany();
  const invoices = await repo(BillingInvoices).find({ where: { workspaceId }, order: { createdAt: "DESC" }, take: 24 });
  return {
    workspace,
    owners: owners.map((u) => ({ id: u.id, email: u.email, name: u.name })),
    subscription: await subscriptionView(workspaceId),
    planEntitlements: await planEntitlementsOf(sub),
    overrides: parseOverrides(sub.overrides),
    balance,
    grantedThisPeriod: displayCredits(grants.reduce((s, l) => s + Number(l.delta), 0)),
    ledger: ledger.map((l) => ({ at: Number(l.at), credits: displayCredits(Number(l.delta)), reason: l.reason, note: l.note ?? null, by: l.by ?? null })),
    invoices: invoices.map(invoiceView),
    cards: {
      bound: await repo(TrialClaims).count({ where: { workspaceId, key: Like("card:%") } }),
      blocked: await repo(TrialClaims).count({ where: { workspaceId, key: Like("card_block:%") } }),
    },
  };
}

// ---------------------------------------------------------------- 改订阅

const planSchema = z.enum(PLAN_IDS as unknown as [PlanId, ...PlanId[]]);
export const AdminUpdateSchema = z.object({
  plan: planSchema,
  /** none = 不按期（内部、免费版、没有固定周期的合同） */
  interval: z.enum(["none", "month", "year"]).optional(),
  seats: z.number().int().min(0).max(100_000).optional(),
  /** 到期日（毫秒）；null = 没有到期日 */
  periodEnd: z.number().int().positive().nullable().optional(),
  /** 权益覆盖（企业合同）；null 或 {} = 清空 */
  overrides: z.record(z.string(), z.unknown()).nullable().optional(),
  reason: z.unknown().optional(),
});

/** 银行卡按期自动付款（Stripe 订阅还在）：套餐、周期、席位以 Stripe 为准 */
const stripeManaged = (sub: SubscriptionRow) => sub.channel === "stripe" && !!sub.subscriptionRef && ["active", "past_due", "canceled"].includes(sub.status);

/** 工作空间没有订阅行（迁移前、测试直接插表）：先按默认落一行再改 */
async function ensureSubscriptionRow(workspaceId: string): Promise<SubscriptionRow> {
  const sub = await subscriptionOf(workspaceId);
  if (sub.id) return sub;
  const at = billingNow();
  await repo(BillingSubscriptions)
    .insert({ ...sub, id: id("bsub"), periodStart: at, createdAt: at, updatedAt: at })
    .catch(() => undefined);
  return subscriptionOf(workspaceId);
}

/**
 * PUT /api/admin/billing/workspaces/:id：改套餐（可选「客户工作空间」「内部」）、周期、席位、到期日、权益覆盖，原因必填。
 * 套餐变了：状态 active（试用、等待到账、逾期、已取消的预约都清掉），由平台管理员直接管理（不再自动续费）；本周期积分按 applyPlanChangeCredits 调整
 * （改成内部 = 不限；从内部改成别的 = 新月积分 × 本周期剩余比例；升级补差额）。内部、免费版不按期、没有价格、没有到期日。
 */
export async function adminUpdateSubscription(admin: Context, workspaceId: string, body: unknown): Promise<AdminWorkspaceDetail> {
  await requirePlatformAdminFor(admin);
  const b = parse(AdminUpdateSchema, body);
  const reason = reasonOf(b.reason);
  await requireWorkspace(workspaceId);
  if (b.overrides) {
    const problems = validateCatalogData("plan", b.plan, { entitlements: b.overrides });
    if (problems.length) fail(400, "权益覆盖有 {n} 处需要修改", { n: problems.length }, { details: { problems } });
  }
  const sub = await ensureSubscriptionRow(workspaceId);
  if (!sub.id) fail(409, "这个工作空间还没有订阅记录，请刷新后重试");
  const from = planOfRow(sub);
  const planChanged = from !== b.plan;
  const fixedChanged = planChanged || (b.interval !== undefined && b.interval !== sub.interval) || (b.seats !== undefined && b.seats !== Number(sub.seats)) || (b.periodEnd !== undefined && (b.periodEnd ?? null) !== (sub.periodEnd == null ? null : Number(sub.periodEnd)));
  if (stripeManaged(sub) && fixedChanged) fail(409, "这个工作空间用银行卡按期自动付款：套餐、付款周期和席位请让所有者在「套餐与账单」里改（或先取消订阅），这里只能改权益覆盖");
  const def = await planAt(b.plan);
  const unlocked = UNLOCKED_PLANS.includes(b.plan);
  const interval: Interval = unlocked ? "none" : (b.interval ?? (planChanged ? (sub.interval === "none" ? "month" : (sub.interval as Interval)) : (sub.interval as Interval)));
  const seats = b.seats ?? (planChanged ? (def.entitlements.editorSeatsIncluded ?? 0) : Number(sub.seats) || 0);
  const periodEnd = unlocked ? null : b.periodEnd !== undefined ? b.periodEnd : planChanged ? null : sub.periodEnd == null ? null : Number(sub.periodEnd);
  const overrides = b.overrides === undefined ? sub.overrides : b.overrides && Object.keys(b.overrides).length ? JSON.stringify(b.overrides) : null;
  const now = billingNow();
  const patch: Partial<SubscriptionRow> = { overrides, seats, periodEnd, interval };
  if (planChanged || interval !== sub.interval) {
    const price = interval === "none" ? null : (def.prices[sub.currency as keyof typeof def.prices]?.[interval] ?? null);
    Object.assign(patch, { price: price ? JSON.stringify(price) : null });
  }
  if (planChanged)
    Object.assign(patch, {
      plan: b.plan,
      planVersion: def.version,
      status: "active",
      trialEndsAt: null,
      cancelAt: null,
      scheduled: null,
      previous: null,
      pastDueSince: null,
      channel: "none",
      subscriptionRef: null,
      paymentMethod: null,
    } satisfies Partial<SubscriptionRow>);
  if (!(await updateSubscription(sub, patch, now))) fail(409, "订阅刚刚有变化，请刷新后重试");
  invalidateEntitlements(workspaceId);
  if (planChanged) await applyPlanChangeCredits(workspaceId, from, b.plan, now);
  await audit(targetCtx(admin, workspaceId), "billing.subscription.admin_update", workspaceId, {
    from: { plan: sub.plan, status: sub.status, interval: sub.interval, seats: Number(sub.seats), periodEnd: sub.periodEnd == null ? null : Number(sub.periodEnd) },
    to: { plan: b.plan, interval, seats, periodEnd },
    overrides: parseOverrides(overrides),
    reason,
  });
  return workspaceDetail(admin, workspaceId);
}

// ---------------------------------------------------------------- 积分

export const GrantSchema = z.object({
  credits: z.number().int().positive().max(100_000_000),
  /** 有效期（天），默认 GRANT_VALID_DAYS_DEFAULT（12 个月） */
  validDays: z.number().int().min(1).max(3650).optional(),
  reason: z.unknown().optional(),
});

/** POST /api/admin/billing/workspaces/:id/grant：发放积分（进「加购」批次，到期作废），原因必填 */
export async function adminGrant(admin: Context, workspaceId: string, body: unknown): Promise<BalanceView> {
  await requirePlatformAdminFor(admin);
  const b = parse(GrantSchema, body);
  const reason = reasonOf(b.reason);
  await requireWorkspace(workspaceId);
  const now = billingNow();
  const expiresAt = now + (b.validDays ?? GRANT_VALID_DAYS_DEFAULT) * DAY_MS;
  await grantCredits(workspaceId, { kind: "grant", credits: b.credits, expiresAt, reason, by: admin.userId, now });
  await audit(targetCtx(admin, workspaceId), "billing.credits.grant", workspaceId, { credits: b.credits, expiresAt, reason });
  return balanceView(workspaceId);
}

export const ClawbackSchema = z.object({ credits: z.number().int().positive().max(100_000_000), reason: z.unknown().optional() });

/** POST /api/admin/billing/workspaces/:id/clawback：扣回积分（退款冲回、发错了），原因必填 */
export async function adminClawback(admin: Context, workspaceId: string, body: unknown): Promise<BalanceView> {
  await requirePlatformAdminFor(admin);
  const b = parse(ClawbackSchema, body);
  const reason = reasonOf(b.reason);
  await requireWorkspace(workspaceId);
  await clawbackCredits(workspaceId, b.credits, { reason, by: admin.userId, now: billingNow() });
  await audit(targetCtx(admin, workspaceId), "billing.credits.clawback", workspaceId, { credits: b.credits, reason });
  return balanceView(workspaceId);
}

// ---------------------------------------------------------------- 风控

/**
 * POST /api/admin/billing/workspaces/:id/resume-models：恢复被暂停的 Kumi 模型与平台托管沙箱（速度熔断、拒付），原因必填。
 * 清余额行的 pausedAt / pausedReason（版本号条件更新，和扣减不互相覆盖）。逾期的暂停不在这里（到账后自动解除）。
 */
export async function resumeModels(admin: Context, workspaceId: string, body: unknown): Promise<BalanceView> {
  await requirePlatformAdminFor(admin);
  const reason = reasonOf((body as { reason?: unknown } | null)?.reason);
  await requireWorkspace(workspaceId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await repo(CreditBalances).findOneBy({ workspaceId });
    if (!row || row.pausedAt == null) fail(409, "Kumi 模型没有被暂停");
    const version = Number(row!.version);
    const r = await repo(CreditBalances).update({ workspaceId, version }, { pausedAt: null, pausedReason: null, version: version + 1, updatedAt: billingNow() });
    if (!r.affected) continue;
    await audit(targetCtx(admin, workspaceId), "billing.models.resume", workspaceId, { pausedReason: row!.pausedReason ?? null, pausedAt: Number(row!.pausedAt), reason });
    return balanceView(workspaceId);
  }
  fail(409, "余额刚刚有变化，请重试");
}

// ---------------------------------------------------------------- 账单

/**
 * POST /api/admin/billing/invoices/:id/void：作废一张未付的账单，原因必填。付款通知书开通的套餐还在「等待到账」时，回到开通前的套餐。
 */
export async function voidInvoice(admin: Context, invoiceId: string, body: unknown): Promise<InvoiceView> {
  await requirePlatformAdminFor(admin);
  const reason = reasonOf((body as { reason?: unknown } | null)?.reason);
  const inv = await repo(BillingInvoices).findOneBy({ id: invoiceId });
  if (!inv) fail(404, "账单不存在");
  const now = billingNow();
  const r = await repo(BillingInvoices).update({ id: invoiceId, status: "open" }, { status: "void", note: reason, updatedAt: now });
  if (!r.affected) fail(409, "这张账单已经确认过或已作废");
  const ws = inv!.workspaceId;
  await audit(targetCtx(admin, ws), "billing.invoice.void", invoiceId, { number: inv!.number, reason });
  const applies = parseJson<InvoiceApplies>(inv!.applies, { type: "none" });
  if (applies.type === "subscription" && !applies.renewal) {
    const sub = await repo(BillingSubscriptions).findOneBy({ workspaceId: ws });
    const prev = parseJson<PreviousState | null>(sub?.previous ?? null, null);
    if (sub && sub.status === "pending_payment" && prev && (await transitionSubscription(sub, "pending_payment", { ...prev, previous: null }, now)))
      await audit(targetCtx(admin, ws), "billing.plan.change", ws, { from: sub.plan, to: prev.plan, reason: "invoice_void" });
  }
  return invoiceView((await repo(BillingInvoices).findOneBy({ id: invoiceId }))!);
}

export const TaxSchema = z.object({
  /** 发票号码（中国的增值税发票号、日本的請求書番号）；空 = 清除 */
  number: z.string().trim().max(120),
  issuedAt: z.number().int().positive().optional(),
  reason: z.unknown().optional(),
});

/** PUT /api/admin/billing/invoices/:id/tax：登记发票号码与开票日期（存在 taxInvoice 里，开票信息一起保留），原因必填 */
export async function setInvoiceTax(admin: Context, invoiceId: string, body: unknown): Promise<InvoiceView> {
  await requirePlatformAdminFor(admin);
  const b = parse(TaxSchema, body);
  const reason = reasonOf(b.reason);
  const inv = await repo(BillingInvoices).findOneBy({ id: invoiceId });
  if (!inv) fail(404, "账单不存在");
  const prev = parseJson<Record<string, unknown> | null>(inv!.taxInvoice, null) ?? {};
  const { number: _n, issuedAt: _i, ...rest } = prev;
  const next = b.number ? { ...rest, number: b.number, issuedAt: b.issuedAt ?? billingNow() } : rest;
  await repo(BillingInvoices).update({ id: invoiceId }, { taxInvoice: Object.keys(next).length ? JSON.stringify(next) : null, updatedAt: billingNow() });
  await audit(targetCtx(admin, inv!.workspaceId), "billing.invoice.tax", invoiceId, { number: inv!.number, taxNumber: b.number || null, reason });
  return invoiceView((await repo(BillingInvoices).findOneBy({ id: invoiceId }))!);
}

// ---------------------------------------------------------------- 路由

const CatalogSaveSchema = z.object({
  kind: z.enum(["plan", "pack"]),
  key: z.string().trim().min(1).max(40),
  version: z.string().trim().min(1).max(32),
  data: z.record(z.string(), z.unknown()),
  note: z.string().trim().max(200).optional(),
});
const CatalogStatusSchema = z.object({ status: z.enum(["active", "retired"]), reason: z.unknown().optional() });

/**
 * /api/admin/billing/*（B9 的部分；确认到账、登记线下账单、建 Stripe 价格在 payment-routes.ts）。parts 是去掉 /api 之后的路径段；处理了返回 true。
 * 先查平台管理员，再读请求体：不是平台管理员的请求一律 403，不会因为参数不对先拿到 400。
 */
export async function handleAdminBillingApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[0] !== "admin" || parts[1] !== "billing") return false;
  const [, , a, b, c] = parts;
  const n = parts.length;
  const route =
    (a === "workspaces" && n === 3 && method === "GET") ||
    (a === "workspaces" && b && n === 4 && (method === "GET" || method === "PUT")) ||
    (a === "workspaces" && b && n === 5 && method === "POST" && (c === "grant" || c === "clawback" || c === "resume-models")) ||
    (a === "invoices" && b && n === 5 && ((method === "POST" && c === "void") || (method === "PUT" && c === "tax"))) ||
    (a === "catalog" && n === 3 && (method === "GET" || method === "POST")) ||
    (a === "catalog" && b && c === "status" && n === 5 && method === "PUT");
  if (!route) return false;
  await requirePlatformAdminFor(ctx);
  if (a === "workspaces") {
    if (n === 3) return void h.send(res, await listWorkspaces(ctx, { q: url.searchParams.get("q") ?? "", filter: url.searchParams.get("filter") ?? "all" })), true;
    if (n === 4) return void h.send(res, method === "GET" ? await workspaceDetail(ctx, b!) : await adminUpdateSubscription(ctx, b!, await h.json(req, 20_000))), true;
    const body = await h.json(req, 5_000);
    if (c === "grant") return void h.send(res, await adminGrant(ctx, b!, body)), true;
    if (c === "clawback") return void h.send(res, await adminClawback(ctx, b!, body)), true;
    return void h.send(res, await resumeModels(ctx, b!, body)), true;
  }
  if (a === "invoices") {
    const body = await h.json(req, 5_000);
    return void h.send(res, c === "void" ? await voidInvoice(ctx, b!, body) : await setInvoiceTax(ctx, b!, body)), true;
  }
  if (n === 3 && method === "GET") return void h.send(res, await catalogListing(ctx)), true;
  if (n === 3) {
    const v = parse(CatalogSaveSchema, await h.json(req, 50_000));
    return void h.send(res, await saveCatalogVersion(ctx, { kind: v.kind as CatalogKind, key: v.key, version: v.version, data: v.data as never, note: v.note }), 201), true;
  }
  const s = parse(CatalogStatusSchema, await h.json(req, 5_000));
  h.send(res, await setCatalogStatus(ctx, decodeURIComponent(b!), s.status, s.reason as string));
  return true;
}
