/**
 * B2 计费自助（docs/superpowers/specs/2026-10-26-b2-design.md）：付款逾期时自助取消（立即转免费版、不再扣款）、
 * 自助减少额外编辑者席位（下个周期生效、本期不退、生效前可撤回、不能少于编辑者人数）。
 * Stripe 一律打桩（没配 STRIPE_SECRET_KEY 时的 stripe-fake），时钟可注入。
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { findRow, findRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";

let app: Server;
let base = "";
let clock: typeof import("../server/billing/clock.ts");
let fake: typeof import("../server/billing/channels/stripe-fake.ts");
let tick: typeof import("../server/billing/tick.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let L: typeof import("../server/billing/lifecycle.ts");
let sha: (s: string) => string;

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 11, 3, 0, 0);
let NOW = T0;

before(async () => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  await setupTestDb("billing-self-serve");
  const { handleApi } = await import("../server/api.ts");
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  clock = await import("../server/billing/clock.ts");
  fake = await import("../server/billing/channels/stripe-fake.ts");
  tick = await import("../server/billing/tick.ts");
  S = await import("../server/billing/subscriptions.ts");
  L = await import("../server/billing/lifecycle.ts");
  sha = (await import("../server/store.ts")).sha;
  clock._setBillingClock(() => NOW);
});
after(async () => {
  clock._setBillingClock(undefined);
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
beforeEach(() => {
  NOW = T0;
});

let seq = 0;
type W = { ctx: Context; cookie: string; ws: string };
async function freeWorkspace(): Promise<W> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_ss_${n}`, userId: `u_ss_${n}`, name: `空间${n}` });
  await insertRow("billing_subscriptions", {
    id: `bsub_ss_${n}`, workspaceId: ctx.workspaceId, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency: "USD", seats: 1,
    price: null, overrides: null, periodStart: NOW, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "none", customerRef: null,
    subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: NOW, updatedAt: NOW,
  });
  await insertRow("credit_balances", {
    workspaceId: ctx.workspaceId, periodStart: NOW, periodEnd: NOW + 30 * DAY, monthly: 500_000, included: 500_000, purchased: 0, overdraftLimit: 200_000, usedThisPeriod: 0,
    notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: NOW,
  });
  await insertRow("auth_sessions", { token: sha("tok_" + ctx.userId), userId: ctx.userId, expiresAt: Date.now() + 3600_000 });
  return { ctx, cookie: `kumi_session=tok_${ctx.userId}`, ws: ctx.workspaceId };
}
async function call(w: W, path: string, method = "GET", body?: unknown, cookie = w.cookie) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": w.ws },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, json, text };
}
const sub = (ws: string) => findRow("billing_subscriptions", { workspaceId: ws });
const idOf = (url: string) => url.split("/").pop()!;
async function subscribe(w: W, plan = "starter", interval = "month") {
  const r = await call(w, "/billing/checkout", "POST", { plan, interval, currency: "USD" });
  assert.equal(r.status, 200, r.text);
  const pay = await call(w, `/billing/fake-checkout/${idOf(r.json.url)}`, "POST", { result: "success" });
  assert.equal(pay.status, 200, pay.text);
  S.invalidateEntitlements(w.ws);
  return sub(w.ws);
}
/** 订阅后续费扣款失败，进入逾期 */
async function pastDue(w: W) {
  const s = await subscribe(w);
  fake._fakeStripe.failNextRenewal(s.subscriptionRef);
  NOW = Number(s.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  const r = await sub(w.ws);
  assert.equal(r.status, "past_due");
  return r;
}

// ---------------------------------------------------------------- 逾期时取消

test("逾期（银行卡）取消：立即改为免费版，付款平台的订阅被取消，之后不再扣款", async () => {
  const w = await freeWorkspace();
  const pd = await pastDue(w);
  const r = await call(w, "/billing/cancel", "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.when, "now");
  assert.equal(r.json.at, NOW);
  const s = await sub(w.ws);
  assert.equal(s.plan, "free");
  assert.equal(s.status, "active");
  assert.equal(s.channel, "none");
  assert.equal(s.pastDueSince, null);
  assert.equal(fake._fakeStripe.subscription(pd.subscriptionRef)!.status, "canceled");
  const a = await findRow("audit", { workspaceId: w.ws, action: "billing.subscription.cancel" });
  assert.equal(JSON.parse(a.detail).immediate, true);
  // 之后的续费任务不再扣款：没有新的账单
  const before = (await findRows("billing_invoices", { workspaceId: w.ws })).length;
  NOW += 40 * DAY;
  await tick.billingTick(NOW);
  assert.equal((await findRows("billing_invoices", { workspaceId: w.ws })).length, before);
  assert.equal((await sub(w.ws)).plan, "free");
});

test("逾期满 14 天（Kumi 模型已暂停）取消后不再暂停", async () => {
  const w = await freeWorkspace();
  await pastDue(w);
  NOW += 15 * DAY;
  assert.equal(L.overdueStage(await sub(w.ws), NOW), "paused");
  assert.equal((await call(w, "/billing/cancel", "POST", {})).status, 200);
  assert.equal(L.overdueStage(await sub(w.ws), NOW), "none");
});

test("逾期（对公转账）取消：立即改为免费版，未付的付款通知书作废", async () => {
  const w = await freeWorkspace();
  const end = NOW + 5 * DAY;
  const { repo } = await import("../server/db/data-source.ts");
  const { BillingSubscriptions } = await import("../server/db/entities.ts");
  await repo(BillingSubscriptions).update(
    { workspaceId: w.ws },
    { plan: "starter", status: "active", interval: "month", channel: "offline", currency: "JPY", seats: 2, periodStart: NOW - 25 * DAY, periodEnd: end, price: JSON.stringify({ currency: "JPY", base: 24_800, extraSeat: 4_980 }) },
  );
  S.invalidateEntitlements(w.ws);
  await tick.billingTick(NOW); // 到期前 7 天内：生成下一期付款通知书
  assert.equal((await findRows("billing_invoices", { workspaceId: w.ws, status: "open" })).length, 1);
  NOW = end + 60_000;
  await tick.billingTick(NOW); // 到期没付：逾期
  assert.equal((await sub(w.ws)).status, "past_due");
  const r = await call(w, "/billing/cancel", "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.when, "now");
  const s = await sub(w.ws);
  assert.equal(s.plan, "free");
  assert.equal(s.channel, "none");
  assert.equal((await findRows("billing_invoices", { workspaceId: w.ws, status: "open" })).length, 0);
  assert.equal((await findRows("billing_invoices", { workspaceId: w.ws, status: "void" })).length, 1);
});

test("正常订阅取消仍是期末生效（可以恢复）", async () => {
  const w = await freeWorkspace();
  const s0 = await subscribe(w);
  const r = await call(w, "/billing/cancel", "POST", {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.when, "period_end");
  assert.equal(r.json.at, Number(s0.periodEnd));
  const s = await sub(w.ws);
  assert.equal(s.status, "canceled");
  assert.equal(s.plan, "starter");
});
