/**
 * 计费 B5 线下付款（KUMI_REGION=cn 对公转账；日本請求書登记）：付款通知书（收款账户、金额、识别码、14 天有效，每个工作空间同时只能一张）→
 * 立即开通（pending_payment，本期积分不发）→ 平台管理员确认到账 → 发本期积分、active；14 天没到账回到原套餐；到期前 7 天生成下一期并提醒；
 * 到期没付进入逾期，14 天 payment_overdue（Kumi 模型暂停）、30 天降为免费版；两个实例同时 billingTick 只迁移一次。时钟可注入。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { countRows, findRow, findRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";

let app: Server;
let base = "";
let clock: typeof import("../server/billing/clock.ts");
let O: typeof import("../server/billing/offline.ts");
let tick: typeof import("../server/billing/tick.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let C: typeof import("../server/billing/credits.ts");
let sha: (s: string) => string;

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 11, 3, 0, 0);
let NOW = T0;
const ADMIN = "u_off_admin";
const ADMIN_CTX: Context = { workspaceId: "ws_off_admin", userId: ADMIN, role: "owner" };
const BANK = { name: "某某科技有限公司", bank: "招商银行上海分行", account: "6214 0000 0000 0000" };

before(async () => {
  process.env.KUMI_REGION = "cn";
  process.env.PLATFORM_ADMIN_USER_IDS = ADMIN;
  process.env.BILLING_BANK_ACCOUNT_CN = JSON.stringify(BANK);
  delete process.env.STRIPE_SECRET_KEY;
  await setupTestDb("billing-offline");
  const { handleApi } = await import("../server/api.ts");
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  clock = await import("../server/billing/clock.ts");
  O = await import("../server/billing/offline.ts");
  tick = await import("../server/billing/tick.ts");
  S = await import("../server/billing/subscriptions.ts");
  C = await import("../server/billing/credits.ts");
  sha = (await import("../server/store.ts")).sha;
  clock._setBillingClock(() => NOW);
  await seedWorkspace({ workspaceId: ADMIN_CTX.workspaceId, userId: ADMIN });
  await insertRow("auth_sessions", { token: sha("tok_" + ADMIN), userId: ADMIN, expiresAt: Date.now() + 3600_000 });
});
after(async () => {
  clock._setBillingClock(undefined);
  delete process.env.KUMI_REGION;
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  delete process.env.BILLING_BANK_ACCOUNT_CN;
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});

let seq = 0;
type W = { ctx: Context; cookie: string; ws: string };
async function freeWorkspace(currency = "CNY", region = "cn"): Promise<W> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_off_${n}`, userId: `u_off_${n}`, name: `空间${n}` });
  await insertRow("billing_subscriptions", {
    id: `bsub_off_${n}`, workspaceId: ctx.workspaceId, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency, region, seats: 1,
    price: null, overrides: null, periodStart: NOW, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: "none", customerRef: null,
    subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: NOW, updatedAt: NOW,
  });
  await insertRow("credit_balances", {
    workspaceId: ctx.workspaceId, periodStart: NOW, periodEnd: NOW + 31 * DAY, monthly: 500_000, included: 500_000, purchased: 0, overdraftLimit: 200_000, usedThisPeriod: 0,
    notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: NOW,
  });
  await insertRow("auth_sessions", { token: sha("tok_" + ctx.userId), userId: ctx.userId, expiresAt: Date.now() + 3600_000 });
  return { ctx, cookie: `kumi_session=tok_${ctx.userId}`, ws: ctx.workspaceId };
}
async function call(cookie: string, ws: string, path: string, method = "GET", body?: unknown) {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* */
  }
  return { status: r.status, json, text };
}
const sub = (ws: string) => findRow("billing_subscriptions", { workspaceId: ws });
const DETAILS = { name: "上海某某贸易有限公司", taxId: "91310000XXXXXXXX", address: "上海市浦东新区", phone: "021-00000000" };
const events = async (ws: string) => (await findRows("notifications", { workspaceId: ws, kind: "billing" })).map((n: any) => JSON.parse(n.data).event);
const adminCookie = () => `kumi_session=tok_${ADMIN}`;

/** 生成入门版月付的付款通知书并由平台管理员确认到账，返回付款时间 */
async function paidStarter(w: W): Promise<void> {
  const inv = await O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "starter", interval: "month", details: DETAILS });
  await O.markInvoicePaid(ADMIN_CTX, inv.id, {});
  S.invalidateEntitlements(w.ws);
}

test("付款通知书：收款账户、金额、识别码、14 天有效；立即开通（pending_payment，本期积分不发）；已有未付的 → 409", async () => {
  const w = await freeWorkspace();
  const r = await call(w.cookie, w.ws, "/billing/offline-invoice", "POST", { kind: "subscription", plan: "starter", interval: "month", details: DETAILS });
  assert.equal(r.status, 201, r.text);
  const v = r.json;
  assert.deepEqual(v.payee, BANK);
  assert.equal(v.invoice.total, 79_900);
  assert.equal(v.invoice.currency, "CNY");
  assert.equal(v.invoice.status, "open");
  assert.equal(v.invoice.reference, v.invoice.number);
  assert.match(v.invoice.number, /^KM-2610-[A-Z0-9]{4}$/);
  assert.equal(v.invoice.dueAt, NOW + 14 * DAY);
  assert.equal(v.details.name, DETAILS.name);
  assert.equal(v.invoice.applies.type, "subscription");
  assert.equal(v.invoice.applies.renewal, false);
  const s = await sub(w.ws);
  assert.equal(s.status, "pending_payment");
  assert.equal(s.plan, "starter");
  assert.equal(s.channel, "offline");
  assert.equal(Number(s.periodStart), NOW);
  assert.equal(JSON.parse(s.previous).plan, "free");
  assert.deepEqual(JSON.parse(s.price), { currency: "CNY", base: 79_900, extraSeat: 19_900 });
  // 功能立即按入门版
  assert.equal((await S.entitlements(w.ws)).apps, 5);
  // 本期积分不发
  assert.equal(await countRows("credit_grants", { workspaceId: w.ws }), 0);
  // 第二张 → 409
  const again = await call(w.cookie, w.ws, "/billing/offline-invoice", "POST", { kind: "subscription", plan: "pro", interval: "year", details: DETAILS });
  assert.equal(again.status, 409);
  // 所有者读付款通知书
  const read = await call(w.cookie, w.ws, `/billing/invoices/${v.invoice.id}`);
  assert.equal(read.status, 200);
  assert.deepEqual(read.json.payee, BANK);
  // 总览：付款方式是对公转账、只有人民币
  const ov = await call(w.cookie, w.ws, "/billing");
  assert.equal(ov.json.payment, "bank_transfer");
  assert.deepEqual(ov.json.currencies, ["CNY"]);
  assert.deepEqual(ov.json.subscription.paymentMethod, { kind: "bank_transfer" });
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.invoice.create" }));
});

test("并发生成两张：只成功一张", async () => {
  const w = await freeWorkspace();
  const rs = await Promise.allSettled([1, 2].map(() => O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "pro", interval: "month", details: DETAILS })));
  assert.equal(rs.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((rs.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.status, 409);
  assert.equal(await countRows("billing_invoices", { workspaceId: w.ws, status: "open" }), 1);
});

test("确认到账：只有平台管理员；发本期积分、active；重复确认 409；所有者收到通知", async () => {
  const w = await freeWorkspace();
  const inv = await O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "starter", interval: "month", details: DETAILS });
  assert.equal((await call(w.cookie, w.ws, `/admin/billing/invoices/${inv.id}/paid`, "POST", {})).status, 403);
  await assert.rejects(O.markInvoicePaid(w.ctx, inv.id, {}), (e: any) => e.status === 403);
  NOW += 3 * DAY;
  const r = await call(adminCookie(), ADMIN_CTX.workspaceId, `/admin/billing/invoices/${inv.id}/paid`, "POST", { channelRef: "银行流水 20261014-001" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, "paid");
  assert.equal(r.json.paidAt, NOW);
  const s = await sub(w.ws);
  assert.equal(s.status, "active");
  assert.equal(s.previous, null);
  const grants = await findRows("credit_grants", { workspaceId: w.ws, kind: "period" });
  assert.equal(grants.length, 1);
  assert.equal(Number(grants[0].amount), 10_000_000);
  assert.equal(grants[0].invoiceId, inv.id);
  assert.ok((await C.balanceView(w.ws)).available >= 10_000);
  assert.equal((await call(adminCookie(), ADMIN_CTX.workspaceId, `/admin/billing/invoices/${inv.id}/paid`, "POST", {})).status, 409);
  const a = await findRow("audit", { workspaceId: w.ws, action: "billing.invoice.paid" });
  assert.equal(a.userId, ADMIN);
  assert.ok((await events(w.ws)).includes("payment_received"));
  // 并发确认两次：只生效一次
  const w2 = await freeWorkspace();
  const inv2 = await O.createOfflineInvoice(w2.ctx, { kind: "subscription", plan: "pro", interval: "month", details: DETAILS });
  const rs = await Promise.allSettled([1, 2].map(() => O.markInvoicePaid(ADMIN_CTX, inv2.id, {})));
  assert.equal(rs.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(await countRows("credit_grants", { workspaceId: w2.ws, kind: "period" }), 1);
});

test("14 天没到账：通知书作废、回到原套餐；作废后再确认 409", async () => {
  const w = await freeWorkspace();
  const inv = await O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "pro", interval: "year", details: DETAILS });
  assert.equal((await sub(w.ws)).plan, "pro");
  await tick.billingTick(NOW + 14 * DAY - 1);
  assert.equal((await sub(w.ws)).status, "pending_payment");
  NOW += 14 * DAY + 1;
  await tick.billingTick(NOW);
  const s = await sub(w.ws);
  assert.equal(s.plan, "free");
  assert.equal(s.status, "active");
  assert.equal(s.channel, "none");
  assert.equal(s.previous, null);
  assert.equal((await findRow("billing_invoices", { id: inv.id })).status, "void");
  S.invalidateEntitlements(w.ws);
  assert.equal((await S.entitlements(w.ws)).apps, 2);
  assert.ok((await events(w.ws)).includes("invoice_overdue"));
  await assert.rejects(O.markInvoicePaid(ADMIN_CTX, inv.id, {}), (e: any) => e.status === 409);
  // 作废后可以再生成
  await O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "starter", interval: "month", details: DETAILS });
  NOW = T0;
});

test("续费：到期前 7 天生成下一期并提醒（两个实例同时 tick 只生成一张）；到期没付逾期；14 天 payment_overdue；逾期中付款补本期积分", async () => {
  NOW = T0;
  const w = await freeWorkspace();
  await paidStarter(w);
  const s0 = await sub(w.ws);
  const end = Number(s0.periodEnd);
  await tick.billingTick(end - 8 * DAY);
  assert.equal(await countRows("billing_invoices", { workspaceId: w.ws, status: "open" }), 0);
  const at = end - 7 * DAY + 1;
  NOW = at;
  const [a, b] = await Promise.all([tick.billingTick(at), tick.billingTick(at)]);
  assert.ok(a.transitions + b.transitions >= 1);
  const open = await findRows("billing_invoices", { workspaceId: w.ws, status: "open" });
  assert.equal(open.length, 1);
  const ap = JSON.parse(open[0].applies);
  assert.equal(ap.renewal, true);
  assert.equal(ap.periodStart, end);
  assert.equal(Number(open[0].dueAt), end);
  assert.equal((await events(w.ws)).filter((e: string) => e === "renewal_due").length, 1);
  // 到期没付：逾期（两个实例同时只迁移一次）
  NOW = end + 1;
  const ts = await Promise.all([tick.billingTick(NOW), tick.billingTick(NOW)]);
  assert.equal((await sub(w.ws)).status, "past_due");
  assert.equal(Number((await sub(w.ws)).pastDueSince), end);
  assert.equal((await findRows("audit", { workspaceId: w.ws, action: "billing.past_due" })).length, 1);
  assert.ok(ts.length === 2);
  // 14 天内：不是「逾期暂停」（只是新周期的积分等到账才发：本期积分为 0 → credits_exhausted）；超过 14 天：402 payment_overdue
  await assert.rejects(C.canStart(w.ctx, { managed: true, tier: "economy", now: end + 13 * DAY }), (e: any) => e.status === 402 && e.code === "credits_exhausted");
  await assert.rejects(C.canStart(w.ctx, { managed: true, tier: "economy", now: end + 15 * DAY }), (e: any) => e.status === 402 && e.code === "payment_overdue");
  // 自带 Key 照常
  await C.canStart(w.ctx, { managed: false, now: end + 15 * DAY });
  // 逾期第 16 天到账：active、周期推进到这一期、补发本期积分
  NOW = end + 16 * DAY;
  const before = await countRows("credit_grants", { workspaceId: w.ws, kind: "period" });
  await O.markInvoicePaid(ADMIN_CTX, open[0].id, {});
  const s1 = await sub(w.ws);
  assert.equal(s1.status, "active");
  assert.equal(s1.pastDueSince, null);
  assert.equal(Number(s1.periodStart), end);
  assert.equal(Number(s1.periodEnd), ap.periodEnd);
  assert.equal(await countRows("credit_grants", { workspaceId: w.ws, kind: "period" }), before + 1);
  await C.canStart(w.ctx, { managed: true, tier: "economy", now: NOW });
  NOW = T0;
});

test("逾期 30 天降为免费版（未付的通知书作废）；取消的线下订阅到期转免费版、不再生成下一期", async () => {
  NOW = T0;
  const w = await freeWorkspace();
  await paidStarter(w);
  const end = Number((await sub(w.ws)).periodEnd);
  await tick.billingTick(end - 3 * DAY);
  await tick.billingTick(end + 1);
  assert.equal((await sub(w.ws)).status, "past_due");
  await tick.billingTick(end + 29 * DAY);
  assert.equal((await sub(w.ws)).status, "past_due");
  NOW = end + 30 * DAY;
  await tick.billingTick(NOW);
  const s = await sub(w.ws);
  assert.equal(s.plan, "free");
  assert.equal(s.channel, "none");
  assert.equal(await countRows("billing_invoices", { workspaceId: w.ws, status: "open" }), 0);
  assert.ok((await events(w.ws)).includes("downgraded"));
  // 取消
  NOW = T0;
  const w2 = await freeWorkspace();
  await paidStarter(w2);
  const end2 = Number((await sub(w2.ws)).periodEnd);
  assert.equal((await call(w2.cookie, w2.ws, "/billing/cancel", "POST", {})).status, 200);
  assert.equal((await sub(w2.ws)).status, "canceled");
  await tick.billingTick(end2 - 3 * DAY);
  assert.equal(await countRows("billing_invoices", { workspaceId: w2.ws, status: "open" }), 0, "取消后不生成下一期");
  NOW = end2 + 1;
  await tick.billingTick(NOW);
  assert.equal((await sub(w2.ws)).plan, "free");
  NOW = T0;
});

test("积分包：付款通知书 → 到账后发 12 个月有效的加购积分；免费版不能买", async () => {
  NOW = T0;
  const free = await freeWorkspace();
  await assert.rejects(O.createOfflineInvoice(free.ctx, { kind: "credits", pack: "pack_10k", details: DETAILS }), (e: any) => e.status === 402 && e.code === "plan_required");
  const w = await freeWorkspace();
  await paidStarter(w);
  const inv = await O.createOfflineInvoice(w.ctx, { kind: "credits", pack: "pack_10k", details: DETAILS });
  assert.equal(Number(inv.total), 45_000);
  assert.equal((await sub(w.ws)).status, "active", "买积分不改订阅");
  NOW += DAY;
  await O.markInvoicePaid(ADMIN_CTX, inv.id, {});
  const g = await findRow("credit_grants", { workspaceId: w.ws, kind: "purchase" });
  assert.equal(Number(g.amount), 10_000_000);
  assert.equal(Number(g.expiresAt), NOW + 365 * DAY);
  NOW = T0;
});

test("日本請求書：平台管理员登记线下账单（不立即改订阅），确认到账后按套餐开通；非平台管理员 403；海外不能自助生成付款通知书", async () => {
  NOW = T0;
  process.env.KUMI_REGION = "global";
  try {
    const w = await freeWorkspace("JPY", "global");
    await assert.rejects(O.createOfflineInvoice(w.ctx, { kind: "subscription", plan: "pro", interval: "year", details: DETAILS }), (e: any) => e.status === 400);
    const body = { currency: "JPY", subtotal: 777_600, tax: 77_760, externalNumber: "INV-2026-0042", applies: { type: "subscription", plan: "pro", interval: "year" }, reason: "年契約（請求書払い）" };
    assert.equal((await call(w.cookie, w.ws, `/admin/billing/workspaces/${w.ws}/invoices`, "POST", body)).status, 403);
    const r = await call(adminCookie(), ADMIN_CTX.workspaceId, `/admin/billing/workspaces/${w.ws}/invoices`, "POST", body);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.kind, "manual");
    assert.equal(r.json.total, 855_360);
    assert.equal((await sub(w.ws)).plan, "free");
    assert.equal((await call(adminCookie(), ADMIN_CTX.workspaceId, `/admin/billing/workspaces/${w.ws}/invoices`, "POST", { ...body, reason: "" })).status, 400);
    NOW += 5 * DAY;
    await O.markInvoicePaid(ADMIN_CTX, r.json.id, { channelRef: "振込 2026-10-16" });
    const s = await sub(w.ws);
    assert.equal(s.plan, "pro");
    assert.equal(s.status, "active");
    assert.equal(s.interval, "year");
    assert.equal(s.currency, "JPY");
    assert.equal(s.channel, "offline");
    assert.equal(Number(s.periodStart), NOW);
    assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.invoice.create" }));
    // 登記した請求書は 14 天回退的对象外（不改订阅）
    const r2 = await call(adminCookie(), ADMIN_CTX.workspaceId, `/admin/billing/workspaces/${w.ws}/invoices`, "POST", { ...body, applies: { type: "none" } });
    await tick.billingTick(NOW + 20 * DAY);
    assert.equal((await findRow("billing_invoices", { id: r2.json.id })).status, "open");
  } finally {
    process.env.KUMI_REGION = "cn";
    NOW = T0;
  }
});
