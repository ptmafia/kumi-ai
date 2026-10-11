/**
 * 计费 B5 订阅与支付（Stripe 打桩）：没配 STRIPE_SECRET_KEY 时结账走 Kumi 的假结账页，「支付成功」后按 Stripe 的格式自签 webhook，
 * 与真 Stripe 走同一个处理函数。覆盖：入门版月付结账全流程（订阅、周期、价格快照、席位、账单镜像、积分）、支付失败不开通、
 * webhook 重放与乱序、签名错误、升级（立即补积分）、降级（期末生效）、取消与恢复、席位预览与加席位、续费失败 → 逾期 → 30 天降为免费版、
 * 积分包、中国区不走 Stripe、live 密钥启动检查、非所有者、转让所有者的席位检查。时钟可注入（server/billing/clock.ts）。三库同一套断言。
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { countRows, findRow, findRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";

let app: Server;
let base = "";
let clock: typeof import("../server/billing/clock.ts");
let fake: typeof import("../server/billing/channels/stripe-fake.ts");
let tick: typeof import("../server/billing/tick.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let sha: (s: string) => string;

const DAY = 86_400_000;
let NOW = Date.UTC(2026, 9, 11, 3, 0, 0);

before(async () => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.KUMI_REGION;
  await setupTestDb("billing-stripe-fake");
  const { handleApi } = await import("../server/api.ts");
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  clock = await import("../server/billing/clock.ts");
  fake = await import("../server/billing/channels/stripe-fake.ts");
  tick = await import("../server/billing/tick.ts");
  S = await import("../server/billing/subscriptions.ts");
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
  NOW = Date.UTC(2026, 9, 11, 3, 0, 0);
});

let seq = 0;
type W = { ctx: Context; cookie: string; ws: string };
/** 一个免费版工作空间（订阅行 + 余额行），返回所有者的登录 Cookie */
async function freeWorkspace(): Promise<W> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_sf_${n}`, userId: `u_sf_${n}`, name: `空间${n}` });
  await insertRow("billing_subscriptions", {
    id: `bsub_sf_${n}`, workspaceId: ctx.workspaceId, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency: "USD", region: "global", seats: 1,
    price: null, overrides: null, periodStart: NOW, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: "none", customerRef: null,
    subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: NOW, updatedAt: NOW,
  });
  await insertRow("credit_balances", {
    workspaceId: ctx.workspaceId, periodStart: NOW, periodEnd: NOW + 30 * DAY, monthly: 500_000, included: 500_000, purchased: 0, overdraftLimit: 200_000, usedThisPeriod: 0,
    notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: NOW,
  });
  await insertRow("auth_sessions", { token: sha("tok_" + ctx.userId), userId: ctx.userId, expiresAt: Date.now() + 3600_000 });
  return { ctx, cookie: `kumi_session=tok_${ctx.userId}`, ws: ctx.workspaceId };
}
async function call(w: W | null, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { "content-type": "application/json", origin: base, ...(w ? { cookie: w.cookie, "x-workspace-id": w.ws } : {}), ...headers };
  const r = await fetch(base + "/api" + path, { method, headers: h, redirect: "manual", ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* HTML */
  }
  return { status: r.status, json, text, headers: r.headers };
}
const sub = (ws: string) => findRow("billing_subscriptions", { workspaceId: ws });
const idOf = (url: string) => url.split("/").pop()!;

/** 结账并在假结账页点「支付成功」 */
async function subscribe(w: W, plan = "starter", interval = "month", currency = "USD") {
  const r = await call(w, "/billing/checkout", "POST", { plan, interval, currency });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.url, /^\/api\/billing\/fake-checkout\/cs_fake_/);
  const pay = await call(w, `/billing/fake-checkout/${idOf(r.json.url)}`, "POST", { result: "success" });
  assert.equal(pay.status, 200, pay.text);
  assert.match(pay.json.redirect, /#\/settings\/billing\?checkout=success$/);
  S.invalidateEntitlements(w.ws);
  return sub(w.ws);
}

test("入门版月付：假结账页 → 支付成功 → 订阅 active、周期、价格快照、席位、账单镜像、按比例补积分", async () => {
  const w = await freeWorkspace();
  const r = await call(w, "/billing/checkout", "POST", { plan: "starter", interval: "month", currency: "USD" });
  assert.equal(r.status, 200, r.text);
  // 假结账页（HTML）：金额、两个按钮
  const page = await call(w, r.json.url.slice(4));
  assert.equal(page.status, 200);
  assert.match(page.text, /data-amount="15900"/);
  assert.match(page.text, /value="success"/);
  assert.match(page.text, /value="fail"/);
  // 表单提交 → 303 跳回「套餐与账单」
  const form = await fetch(base + r.json.url, { method: "POST", headers: { cookie: w.cookie, origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "result=success", redirect: "manual" });
  assert.equal(form.status, 303);
  assert.match(form.headers.get("location")!, /#\/settings\/billing\?checkout=success$/);
  const s = await sub(w.ws);
  assert.equal(s.plan, "starter");
  assert.equal(s.status, "active");
  assert.equal(s.channel, "stripe");
  assert.equal(s.interval, "month");
  assert.equal(s.currency, "USD");
  assert.equal(s.planVersion, "2026-10");
  assert.deepEqual(JSON.parse(s.price), { currency: "USD", base: 15_900, extraSeat: 3_500 });
  assert.equal(Number(s.seats), 2);
  assert.equal(Number(s.periodStart), NOW);
  assert.equal(Number(s.periodEnd), Date.UTC(2026, 10, 11, 3, 0, 0));
  assert.match(s.customerRef, /^cus_fake_/);
  assert.match(s.subscriptionRef, /^sub_fake_/);
  assert.deepEqual(JSON.parse(s.paymentMethod), { brand: "visa", last4: "4242" });
  // 账单镜像：一张已付的订阅账单
  const invs = await findRows("billing_invoices", { workspaceId: w.ws });
  assert.equal(invs.length, 1);
  assert.equal(invs[0].status, "paid");
  assert.equal(invs[0].channel, "stripe");
  assert.equal(Number(invs[0].total), 15_900);
  assert.match(invs[0].number, /^KM-\d{4}-[A-Z0-9]{4}$/);
  // 积分：免费版 → 入门版是升级，按本周期剩余比例补差额（B3 applyPlanChangeCredits 记 ledger upgrade）
  assert.ok((await countRows("credit_ledger", { workspaceId: w.ws, reason: "upgrade" })) >= 1);
  // 审计
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.plan.change" }));
  // 权益立即按入门版
  assert.equal((await S.entitlements(w.ws)).apps, 5);
  // 再结账 → 409（改套餐走 /billing/change）
  assert.equal((await call(w, "/billing/checkout", "POST", { plan: "pro", interval: "month" })).status, 409);
  // 总览（所有者）
  const ov = await call(w, "/billing");
  assert.equal(ov.status, 200, ov.text);
  assert.equal(ov.json.subscription.plan, "starter");
  assert.equal(ov.json.subscription.channel, "stripe");
  assert.deepEqual(ov.json.currencies, ["USD"]);
  assert.equal(ov.json.invoices.length, 1);
  assert.ok(ov.json.plans.find((p: any) => p.id === "pro").prices.month.base === 49_900);
});

test("支付失败不开通；日元结账带 10% 消费税；付过款后币种不能改", async () => {
  const w = await freeWorkspace();
  const r = await call(w, "/billing/checkout", "POST", { plan: "pro", interval: "year", currency: "JPY" });
  const page = await call(w, r.json.url.slice(4));
  assert.match(page.text, /data-amount="855360"/); // 777,600 + 10%
  const pay = await call(w, `/billing/fake-checkout/${idOf(r.json.url)}`, "POST", { result: "fail" });
  assert.match(pay.json.redirect, /checkout=cancel$/);
  assert.equal((await sub(w.ws)).plan, "free");
  assert.equal(await countRows("billing_invoices", { workspaceId: w.ws }), 0);
  // 同一个会话不能再点
  assert.equal((await call(w, `/billing/fake-checkout/${idOf(r.json.url)}`, "POST", { result: "success" })).status, 409);
  const s = await subscribe(w, "starter", "month", "JPY");
  assert.equal(s.currency, "JPY");
  const inv = (await findRows("billing_invoices", { workspaceId: w.ws }))[0];
  assert.equal(Number(inv.tax), 2_480);
  assert.equal(Number(inv.total), 27_280);
  await call(w, "/billing/cancel", "POST", {});
  NOW += 40 * DAY;
  await tick.billingTick(NOW);
  assert.equal((await sub(w.ws)).plan, "free");
  // 付过款（有 Stripe 客户）后再结账：币种固定为日元
  assert.equal((await call(w, "/billing/checkout", "POST", { plan: "starter", interval: "month", currency: "USD" })).status, 400);
  assert.equal((await call(w, "/billing/checkout", "POST", { plan: "starter", interval: "month" })).status, 200);
});

test("webhook：同一事件重放只生效一次；签名错误 400；乱序（旧状态的事件晚到）以回读的最新状态为准", async () => {
  const w = await freeWorkspace();
  const s = await subscribe(w);
  // 重放最后一个事件（invoice.paid）：不再生成账单
  const events = fake._fakeStripe.events();
  const last = events[events.length - 1]!;
  const before = await countRows("billing_invoices", { workspaceId: w.ws });
  const again = await call(null, "/billing/stripe/webhook", "POST", last, { "stripe-signature": fake._fakeStripe.sign(last) });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.duplicate, true);
  assert.equal(await countRows("billing_invoices", { workspaceId: w.ws }), before);
  // 两个并发投递同一个新事件：只处理一次
  const evt = fake._fakeStripe.snapshotEvent(s.subscriptionRef)!;
  const [a, b] = await Promise.all([1, 2].map(() => call(null, "/billing/stripe/webhook", "POST", evt, { "stripe-signature": fake._fakeStripe.sign(evt) })));
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual([a.json.duplicate, b.json.duplicate].sort(), [false, true]);
  // 签名错误 / 过期 / 缺失
  assert.equal((await call(null, "/billing/stripe/webhook", "POST", evt, { "stripe-signature": "t=1,v1=deadbeef" })).status, 400);
  assert.equal((await call(null, "/billing/stripe/webhook", "POST", evt)).status, 400);
  // 乱序：先拿到「未取消」时的事件，取消之后才投递 → 仍是 canceled（处理时回读的是最新的订阅对象）
  const stale = fake._fakeStripe.snapshotEvent(s.subscriptionRef)!;
  assert.equal((await call(w, "/billing/cancel", "POST", {})).status, 200);
  assert.equal((await sub(w.ws)).status, "canceled");
  const late = await call(null, "/billing/stripe/webhook", "POST", stale, { "stripe-signature": fake._fakeStripe.sign(stale) });
  assert.equal(late.status, 200);
  assert.equal((await sub(w.ws)).status, "canceled");
  // 回读不到订阅对象（打桩重启后）时退回用事件里带的对象
  const orphan = JSON.stringify({ id: "evt_orphan_1", type: "customer.subscription.updated", created: Math.floor(NOW / 1000), data: { object: { id: "sub_unknown", status: "active", metadata: { workspaceId: "ws_nope" }, items: { data: [] } } } });
  assert.equal((await call(null, "/billing/stripe/webhook", "POST", orphan, { "stripe-signature": fake._fakeStripe.sign(orphan) })).status, 200);
});

test("升级立即生效并补积分；降级期末生效（billingTick 推到期末后换套餐）", async () => {
  const w = await freeWorkspace();
  const s0 = await subscribe(w, "starter");
  NOW += 10 * DAY;
  const upLedger = await countRows("credit_ledger", { workspaceId: w.ws, reason: "upgrade" });
  const up = await call(w, "/billing/change", "POST", { plan: "pro", interval: "month" });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.when, "now");
  const s1 = await sub(w.ws);
  assert.equal(s1.plan, "pro");
  assert.equal(Number(s1.seats), 5);
  assert.equal(Number(s1.periodEnd), Number(s0.periodEnd)); // 同一周期，按比例
  assert.ok((await countRows("credit_ledger", { workspaceId: w.ws, reason: "upgrade" })) > upLedger, "升级补积分");
  // 按比例的差价账单
  const prorations = (await findRows("billing_invoices", { workspaceId: w.ws })).filter((i: any) => JSON.parse(i.lines).some((l: any) => l.kind === "proration"));
  assert.equal(prorations.length, 1);
  assert.ok(Number(prorations[0].subtotal) > 0 && Number(prorations[0].subtotal) < 49_900 - 15_900);
  // 已经是这个套餐
  assert.equal((await call(w, "/billing/change", "POST", { plan: "pro", interval: "month" })).status, 400);
  // 降级：期末生效
  const down = await call(w, "/billing/change", "POST", { plan: "starter", interval: "month" });
  assert.equal(down.status, 200, down.text);
  assert.equal(down.json.when, "period_end");
  assert.equal(down.json.at, Number(s1.periodEnd));
  const s2 = await sub(w.ws);
  assert.equal(s2.plan, "pro");
  assert.deepEqual(JSON.parse(s2.scheduled), { plan: "starter", interval: "month", at: Number(s1.periodEnd) });
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.plan.schedule" }));
  // 期末之前 tick：不变
  await tick.billingTick(Number(s1.periodEnd) - 1);
  assert.equal((await sub(w.ws)).plan, "pro");
  // 期末之后：换成入门版、计划清掉、下一期开始
  NOW = Number(s1.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  const s3 = await sub(w.ws);
  assert.equal(s3.plan, "starter");
  assert.equal(s3.scheduled, null);
  assert.equal(Number(s3.periodStart), Number(s1.periodEnd));
  assert.equal(s3.status, "active");
  // 月付 → 年付：立即
  const yr = await call(w, "/billing/change", "POST", { plan: "starter", interval: "year" });
  assert.equal(yr.json.when, "now");
  assert.equal((await sub(w.ws)).interval, "year");
});

test("取消（期末）与恢复；取消到期转免费版，数据保留", async () => {
  const w = await freeWorkspace();
  const s = await subscribe(w);
  assert.equal((await call(w, "/billing/renew", "POST", {})).status, 409);
  assert.equal((await call(w, "/billing/cancel", "POST", {})).status, 200);
  let r = await sub(w.ws);
  assert.equal(r.status, "canceled");
  assert.equal(Number(r.cancelAt), Number(s.periodEnd));
  assert.equal((await call(w, "/billing/renew", "POST", {})).status, 200);
  r = await sub(w.ws);
  assert.equal(r.status, "active");
  assert.equal(r.cancelAt, null);
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.subscription.renew" }));
  await call(w, "/billing/cancel", "POST", {});
  NOW = Number(s.periodEnd) + 1000;
  const t = await tick.billingTick(NOW);
  assert.ok(t.transitions >= 1);
  r = await sub(w.ws);
  assert.equal(r.plan, "free");
  assert.equal(r.channel, "none");
  assert.equal(r.subscriptionRef, null);
  assert.equal(r.customerRef, s.customerRef, "保留 Stripe 客户（币种固定）");
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.downgrade" }));
  assert.ok(await findRow("notifications", { workspaceId: w.ws, kind: "billing" }));
});

test("席位：预览按比例金额、确认后增加；只能增加；免费版与非所有者不行", async () => {
  const w = await freeWorkspace();
  assert.equal((await call(w, "/billing/seats/preview?seats=2")).status, 400); // 还没有 Stripe 订阅
  const s = await subscribe(w);
  NOW += 15 * DAY;
  const p = await call(w, "/billing/seats/preview?seats=3");
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.currency, "USD");
  assert.equal(p.json.amountNext, 15_900 + 3_500);
  const total = Number(s.periodEnd) - Number(s.periodStart);
  assert.equal(p.json.amountNow, Math.round((3_500 * (Number(s.periodEnd) - NOW)) / total));
  const set = await call(w, "/billing/seats", "POST", { seats: 3 });
  assert.equal(set.status, 200, set.text);
  assert.equal(set.json.seats, 3);
  assert.equal(Number((await sub(w.ws)).seats), 3);
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.seats.change" }));
  assert.equal((await call(w, "/billing/seats", "POST", { seats: 2 })).status, 400);
  // 加了席位后，编辑者上限 = 3
  const { addMember } = await import("./helpers/apps.ts");
  const L0 = await import("../server/billing/limits.ts");
  await addMember(w.ws, `${w.ws}_e1`, "editor");
  await L0.checkEditorSeat(w.ws); // 2 位编辑者，第 3 位还有席位
  await addMember(w.ws, `${w.ws}_e2`, "editor");
  await assert.rejects(L0.checkEditorSeat(w.ws), (e: any) => e.status === 402 && e.code === "seat_required" && e.details.previewable === true);
});

test("续费扣款失败 → past_due 与通知；重新扣款成功恢复；逾期 30 天降为免费版", async () => {
  const w = await freeWorkspace();
  const s = await subscribe(w);
  fake._fakeStripe.failNextRenewal(s.subscriptionRef);
  NOW = Number(s.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  let r = await sub(w.ws);
  assert.equal(r.status, "past_due");
  assert.equal(Number(r.pastDueSince), NOW);
  const L = await import("../server/billing/lifecycle.ts");
  assert.equal(L.overdueStage(r, NOW + 1), "notice");
  assert.equal(L.overdueStage(r, NOW + 15 * DAY), "paused");
  const notes = (await findRows("notifications", { workspaceId: w.ws, kind: "billing" })).map((n: any) => JSON.parse(n.data).event);
  assert.deepEqual(notes.filter((e: string) => e === "payment_failed").length, 1, "只通知一次");
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.past_due" }));
  // 客户换卡后扣款成功
  await fake._fakeStripe.payPastDue(s.subscriptionRef);
  r = await sub(w.ws);
  assert.equal(r.status, "active");
  assert.equal(r.pastDueSince, null);
  // 再失败一次，30 天后降为免费版（Stripe 订阅同时取消）
  fake._fakeStripe.failNextRenewal(s.subscriptionRef);
  NOW = Number(r.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  assert.equal((await sub(w.ws)).status, "past_due");
  await tick.billingTick(NOW + 29 * DAY);
  assert.equal((await sub(w.ws)).status, "past_due");
  NOW += 30 * DAY + 1;
  const t = await tick.billingTick(NOW);
  assert.ok(t.transitions >= 1);
  r = await sub(w.ws);
  assert.equal(r.plan, "free");
  assert.equal(fake._fakeStripe.subscription(s.subscriptionRef)!.status, "canceled");
});

test("积分包：一次性付款、发放 12 个月有效的加购积分（重放不重复发）；免费版不能买", async () => {
  const w = await freeWorkspace();
  const no = await call(w, "/billing/credits/checkout", "POST", { pack: "pack_10k" });
  assert.equal(no.status, 402);
  assert.equal(no.json.code, "plan_required");
  await subscribe(w);
  const r = await call(w, "/billing/credits/checkout", "POST", { pack: "pack_10k" });
  assert.equal(r.status, 200, r.text);
  assert.equal((await call(w, "/billing/credits/checkout", "POST", { pack: "pack_nope" })).status, 400);
  const page = await call(w, r.json.url.slice(4));
  assert.match(page.text, /data-amount="6500"/);
  await call(w, `/billing/fake-checkout/${idOf(r.json.url)}`, "POST", { result: "success" });
  const grants = await findRows("credit_grants", { workspaceId: w.ws, kind: "purchase" });
  assert.equal(grants.length, 1);
  assert.equal(Number(grants[0].amount), 10_000_000);
  assert.equal(Number(grants[0].expiresAt), NOW + 365 * DAY);
  const inv = await findRow("billing_invoices", { id: grants[0].invoiceId });
  assert.equal(inv.kind, "credits");
  assert.equal(inv.status, "paid");
  // 重放 checkout.session.completed：不重复发
  const ev = fake._fakeStripe.events().find((e) => e.includes('"checkout.session.completed"') && e.includes('"payment"'))!;
  const re = await call(null, "/billing/stripe/webhook", "POST", ev, { "stripe-signature": fake._fakeStripe.sign(ev) });
  assert.equal(re.json.duplicate, true);
  assert.equal(await countRows("credit_grants", { workspaceId: w.ws, kind: "purchase" }), 1);
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.credits.purchase" }));
});

test("中国区不走 Stripe；非所有者看不到金额；Portal；sk_live_ 在非生产启动报错", async () => {
  const w = await freeWorkspace();
  process.env.KUMI_REGION = "cn";
  try {
    const r = await call(w, "/billing/checkout", "POST", { plan: "starter", interval: "month" });
    assert.equal(r.status, 400);
  } finally {
    delete process.env.KUMI_REGION;
  }
  const { addMember } = await import("./helpers/apps.ts");
  await addMember(w.ws, `${w.ws}_ed`, "editor");
  await insertRow("auth_sessions", { token: sha(`tok_${w.ws}_ed`), userId: `${w.ws}_ed`, expiresAt: Date.now() + 3600_000 });
  const ed: W = { ...w, cookie: `kumi_session=tok_${w.ws}_ed` };
  for (const [path, method] of [["/billing", "GET"], ["/billing/checkout", "POST"], ["/billing/seats/preview?seats=3", "GET"], ["/billing/portal", "POST"]] as const)
    assert.equal((await call(ed, path, method, method === "POST" ? { plan: "starter", interval: "month" } : undefined)).status, 403, path);
  // 所有角色都能读状态行
  assert.equal((await call(ed, "/billing/status")).status, 200);
  assert.equal((await call(w, "/billing/portal", "POST", {})).status, 400); // 还没绑卡
  await subscribe(w);
  const portal = await call(w, "/billing/portal", "POST", {});
  assert.equal(portal.status, 200);
  assert.match(portal.json.url, /#\/settings\/billing$/);
  const { stripeConfigErrors } = await import("../server/billing/stripe-config.ts");
  const { validateConfig } = await import("../server/config.ts");
  assert.equal(stripeConfigErrors({ STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_x", NODE_ENV: "development" }).length, 1);
  assert.equal(stripeConfigErrors({ STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_x", NODE_ENV: "production" }).length, 1);
  assert.equal(stripeConfigErrors({ STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_x", NODE_ENV: "production", BILLING_LIVE: "1" }).length, 0);
  assert.equal(stripeConfigErrors({ STRIPE_SECRET_KEY: "sk_test_x" }).length, 1, "真实模式要 webhook 密钥");
  assert.equal(stripeConfigErrors({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x" }).length, 0);
  assert.equal(stripeConfigErrors({}).length, 0);
  assert.ok(validateConfig({ STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_x" }).errors.some((e) => e.includes("live")));
});

test("转让所有者给成员 = 多一位编辑者：免费版 402 plan_required；席位用完 402 seat_required；转给编辑者不查席位", async () => {
  const { transferOwnership } = await import("../server/members.ts");
  const { addMember } = await import("./helpers/apps.ts");
  const w = await freeWorkspace();
  await addMember(w.ws, `${w.ws}_mem`, "member");
  await assert.rejects(transferOwnership(w.ctx, `${w.ws}_mem`, `空间${seq}`), (e: any) => e.status === 402 && e.code === "plan_required");
  assert.equal((await findRow("memberships", { workspaceId: w.ws, userId: `${w.ws}_mem` })).role, "member");
  const w2 = await freeWorkspace();
  const name2 = `空间${seq}`;
  await subscribe(w2); // 入门版 2 席
  await addMember(w2.ws, `${w2.ws}_ed`, "editor");
  await addMember(w2.ws, `${w2.ws}_mem`, "member");
  await assert.rejects(transferOwnership(w2.ctx, `${w2.ws}_mem`, name2), (e: any) => e.status === 402 && e.code === "seat_required" && e.details.previewable === true);
  // 转给已经是编辑者的人：编辑者人数不变
  await transferOwnership(w2.ctx, `${w2.ws}_ed`, name2);
  assert.equal((await findRow("memberships", { workspaceId: w2.ws, userId: `${w2.ws}_ed` })).role, "owner");
});

test("通知：订阅与支付的五种事件各一句话，点开去「套餐与账单」", async () => {
  const { notificationText, notificationTarget } = await import("../src/app/notifications.ts");
  const n = (event: string, extra: Record<string, unknown> = {}) => ({ kind: "billing" as const, actorName: "", data: { event, ...extra }, assetId: null, assetAvailable: false });
  assert.equal(notificationText(n("payment_failed")), "续费扣款没有成功，请更新付款方式");
  assert.equal(notificationText(n("renewal_due")), "下一期的付款通知书已生成，请在到期前完成对公转账");
  assert.equal(notificationText(n("invoice_overdue")), "套餐已到期但还没有收到付款，请尽快完成付款");
  assert.equal(notificationText(n("invoice_overdue", { reverted: true })), "付款通知书 14 天未到账，已回到原来的套餐");
  assert.equal(notificationText(n("payment_received")), "已确认收到付款");
  assert.equal(notificationText(n("downgraded")), "工作空间已改为免费版，数据都还在");
  assert.deepEqual(notificationTarget(n("payment_failed")), { name: "settings", tab: "billing" });
});
