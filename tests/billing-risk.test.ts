/**
 * 计费 B10「风控」（计划 B10；设计 6.6、8.2）与批 2 收尾：
 *   - 速度熔断：最近 1 小时 Kumi 模型 > 2,000 积分且 > 近 7 天小时均值 × 10 → 暂停（402 models_paused），通知所有者与平台管理员；
 *     平台管理员恢复后不因暂停前的那一小时再被停，之后再有异常照样停；没到线 / 平时就用得多 / 内部套餐不停；
 *   - 拒付：暂停 + 卡指纹进黑名单；黑名单里的卡在别的工作空间绑定 → 也暂停；首次绑卡记 card:<指纹>；
 *   - 对账告警：Σ 流水 = 余额、Σ 用量 = 扣减、加购批次 = 加购余额、已付积分包都发了积分；不一致写审计 + 通知平台管理员，同一处只报一次，不改数；
 *   - 时钟统一：canStart / ensurePeriod / balanceView / 计量不传 now 时读 billingNow()。
 * 三库同一套断言。
 */
delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.KUMI_REGION;
process.env.PLATFORM_ADMIN_USER_IDS = "u_rk_admin";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { countRows, findRow, findRows, insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

let C: typeof import("../server/billing/credits.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let R: typeof import("../server/billing/risk.ts");
let clock: typeof import("../server/billing/clock.ts");
let fake: typeof import("../server/billing/channels/stripe-fake.ts");
let webhooks: typeof import("../server/billing/webhooks.ts");
let meter: typeof import("../server/billing/meter.ts");

const M = 1000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
let NOW = Date.now();

before(async () => {
  await setupTestDb("billing-risk");
  C = await import("../server/billing/credits.ts");
  S = await import("../server/billing/subscriptions.ts");
  R = await import("../server/billing/risk.ts");
  clock = await import("../server/billing/clock.ts");
  fake = await import("../server/billing/channels/stripe-fake.ts");
  webhooks = await import("../server/billing/webhooks.ts");
  meter = await import("../server/billing/meter.ts");
  // 价目从测试时钟最早用到的时刻之前就生效（计量按用量发生时的生效价算）
  await meter.syncModelPrices({ now: Date.UTC(2026, 0, 1) });
  clock._setBillingClock(() => NOW);
  // 平台管理员：自己有一个工作空间（铃铛在那里），不是被暂停的工作空间的成员
  await seedWorkspace({ workspaceId: "ws_rk_admin", userId: "u_rk_admin" });
});
after(async () => {
  clock._setBillingClock(undefined);
  await teardownTestDb();
});

let seq = 0;
async function ws(plan: PlanId, o: { status?: string; pastDueSince?: number | null; periodStart?: number } = {}): Promise<Context> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_rk_${n}`, userId: `u_rk_${n}`, name: `风控 ${n}` });
  const start = o.periodStart ?? NOW;
  await insertRow("billing_subscriptions", {
    id: `bsub_rk_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: o.status ?? "active", interval: plan === "internal" || plan === "free" ? "none" : "month",
    currency: "USD", region: "global", seats: 1, price: null, overrides: null, periodStart: start, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null,
    channel: "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: o.pastDueSince ?? null, freeMailTrial: 0, createdAt: start, updatedAt: start,
  });
  S.invalidateEntitlements(ctx.workspaceId);
  return ctx;
}
let ue = 0;
const kumiUsage = (workspaceId: string, credits: number, at: number) =>
  insertRow("usage_events", {
    id: `ue_rk_${++ue}`, workspaceId, at, userId: "u", source: "conversation", sourceRef: null, runId: null, agentId: null, kind: "model", providerId: null, model: "deepseek-v4-flash",
    managed: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, minutes: 0, costMicros: 0, credits: credits * M,
  });
const is402 = (code: string) => (e: any) => {
  assert.equal(e.status, 402, `${e.status} ${e.code}: ${e.message}`);
  assert.equal(e.code, code);
  return true;
};
const ownerEvents = async (w: string) => (await findRows("notifications", { workspaceId: w, kind: "billing" })).map((n: any) => JSON.parse(n.data));
const adminNotes = async (w: string) => (await findRows("notifications", { workspaceId: "ws_rk_admin", userId: "u_rk_admin", kind: "billing" })).map((n: any) => JSON.parse(n.data)).filter((d: any) => d.workspaceId === w);
/** 平台管理员在「订阅」里恢复（B9 的按钮做的事：清 pausedAt、写审计） */
async function adminResume(w: string) {
  await updateRows("credit_balances", { workspaceId: w }, { pausedAt: null, pausedReason: null });
  await insertRow("audit", { id: `aud_rk_${++ue}`, workspaceId: w, userId: "u_rk_admin", action: "billing.models.resume", target: w, detail: "{}", createdAt: Date.now() });
}

test("速度熔断：最近 1 小时 2,500 积分、平时几乎不用 → 暂停 Kumi 模型（模型与平台托管沙箱都 402 models_paused），通知所有者与平台管理员；重复跑不再动", async () => {
  NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
  const ctx = await ws("pro", { periodStart: NOW - 10 * DAY });
  const w = ctx.workspaceId;
  // 近 7 天每天 24 积分（小时均值 1）
  for (let d = 1; d <= 7; d++) await kumiUsage(w, 24, NOW - d * DAY);
  await kumiUsage(w, 1500, NOW - 50 * 60_000);
  await kumiUsage(w, 1000, NOW - 10 * 60_000);
  await C.canStart(ctx, { managed: true, tier: "economy" });
  assert.equal(await R.velocityTick(NOW), 1);
  const b = await findRow("credit_balances", { workspaceId: w });
  assert.equal(Number(b.pausedAt), NOW);
  assert.equal(b.pausedReason, "velocity");
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "economy" }), is402("models_paused"));
  await assert.rejects(C.canStart(ctx, { managed: false, sandbox: true }), is402("models_paused"));
  await C.canStart(ctx, { managed: false });
  assert.deepEqual((await C.balanceView(w)).paused, { at: NOW, reason: "velocity" });
  const a = await findRow("audit", { workspaceId: w, action: "billing.models.pause" });
  assert.deepEqual(JSON.parse(a.detail), { reason: "velocity", at: NOW, lastHour: 2500, hourlyAvg: 1 });
  assert.deepEqual((await ownerEvents(w)).map((d) => [d.event, d.reason]), [["models_paused", "velocity"]]);
  const admin = await adminNotes(w);
  assert.equal(admin.length, 1);
  assert.equal(admin[0].event, "models_paused");
  assert.equal(admin[0].admin, true);
  assert.equal(admin[0].wsName, `风控 ${seq}`);
  // 已暂停：不重复暂停、不重复通知
  assert.equal(await R.velocityTick(NOW + HOUR / 2), 0);
  assert.equal(await countRows("audit", { workspaceId: w, action: "billing.models.pause" }), 1);

  // 平台管理员恢复：下一小时的检查不因暂停前那一小时再停
  await adminResume(w);
  await C.canStart(ctx, { managed: true, tier: "economy" });
  assert.equal(await R.velocityTick(NOW + HOUR / 2), 0);
  assert.equal(await R.velocityTick(NOW + HOUR - 1), 0);
  assert.equal((await findRow("credit_balances", { workspaceId: w })).pausedAt, null);
  // 恢复后又有异常：照样停
  await kumiUsage(w, 2100, NOW + HOUR + 60_000);
  assert.equal(await R.velocityTick(NOW + HOUR + 2 * 60_000), 1);
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "economy" }), is402("models_paused"));
});

test("速度熔断不误伤：没到 2,000 积分、平时就用得多（未超均值 10 倍）、内部套餐、自带 Key 的用量", async () => {
  NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
  const low = await ws("pro");
  await kumiUsage(low.workspaceId, 1900, NOW - 10 * 60_000);
  const busy = await ws("enterprise");
  for (let h = 2; h <= 7 * 24; h += 2) await kumiUsage(busy.workspaceId, 600, NOW - h * HOUR); // 小时均值 300 → 线在 3,000
  await kumiUsage(busy.workspaceId, 2900, NOW - 5 * 60_000);
  const internal = await ws("internal");
  await kumiUsage(internal.workspaceId, 50_000, NOW - 5 * 60_000);
  const byok = await ws("pro");
  await insertRow("usage_events", {
    id: `ue_rk_${++ue}`, workspaceId: byok.workspaceId, at: NOW - 60_000, userId: "u", source: "conversation", sourceRef: null, runId: null, agentId: null, kind: "model", providerId: "p", model: "gpt",
    managed: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, minutes: 0, costMicros: 0, credits: 0,
  });
  assert.equal(await R.velocityTick(NOW), 0);
  for (const c of [low, busy, internal, byok]) assert.equal((await findRow("credit_balances", { workspaceId: c.workspaceId }))?.pausedAt ?? null, null);
});

/** 一个用打桩 Stripe 订了入门版的工作空间（绑卡的指纹 fp） */
async function stripeWorkspace(fp: string): Promise<Context> {
  const ctx = await ws("free");
  fake._fakeStripe.setNextCardFingerprint(fp);
  const { url } = await fake.fakeStripeChannel.checkout({ workspaceId: ctx.workspaceId, kind: "subscription", plan: "starter", interval: "month", currency: "USD", returnUrl: "/#/settings/billing" });
  await fake.completeFakeCheckout(url.split("/").pop()!, "success");
  fake._fakeStripe.setNextCardFingerprint();
  S.invalidateEntitlements(ctx.workspaceId);
  return ctx;
}
async function dispute(o: Record<string, unknown>) {
  const raw = JSON.stringify({ id: `evt_rk_${++ue}`, object: "event", type: "charge.dispute.created", created: Math.floor(NOW / 1000), data: { object: { object: "dispute", amount: 15900, reason: "fraudulent", ...o } } });
  return webhooks.handleStripeWebhook(Buffer.from(raw), fake._fakeStripe.sign(raw));
}

test("拒付：首次绑卡记 card:<指纹>；拒付 → 暂停 Kumi 模型（原因 dispute）+ 卡进黑名单；黑名单里的卡在别的工作空间绑定 → 也暂停", async () => {
  NOW = Math.floor(Date.now() / 1000) * 1000;
  const a = await stripeWorkspace("fp_rk_stolen");
  const s = await findRow("billing_subscriptions", { workspaceId: a.workspaceId });
  assert.equal(s.plan, "starter");
  assert.equal((await findRow("trial_claims", { key: "card:fp_rk_stolen" })).workspaceId, a.workspaceId);
  await C.canStart(a, { managed: true, tier: "economy" });
  // 拒付事件（payment_method_details 带指纹）
  assert.deepEqual(await dispute({ id: "dp_rk_1", customer: s.customerRef, payment_method_details: { card: { fingerprint: "fp_rk_stolen" } } }), { handled: true });
  const b = await findRow("credit_balances", { workspaceId: a.workspaceId });
  assert.equal(b.pausedReason, "dispute");
  await assert.rejects(C.canStart(a, { managed: true, tier: "economy" }), is402("models_paused"));
  assert.equal((await C.balanceView(a.workspaceId)).paused?.reason, "dispute");
  assert.equal((await findRow("trial_claims", { key: "card_block:fp_rk_stolen" })).workspaceId, a.workspaceId);
  assert.ok(await findRow("audit", { workspaceId: a.workspaceId, action: "billing.dispute" }));
  assert.equal(JSON.parse((await findRow("audit", { workspaceId: a.workspaceId, action: "billing.models.pause" })).detail).reason, "dispute");
  assert.ok((await ownerEvents(a.workspaceId)).some((d) => d.event === "models_paused" && d.reason === "dispute"));
  assert.ok((await adminNotes(a.workspaceId)).some((d) => d.event === "models_paused" && d.reason === "dispute"));
  // 同一张卡在另一个工作空间绑定：首次绑卡的记录还是 a；b 被暂停
  const other = await stripeWorkspace("fp_rk_stolen");
  assert.equal((await findRow("trial_claims", { key: "card:fp_rk_stolen" })).workspaceId, a.workspaceId);
  assert.equal((await findRow("credit_balances", { workspaceId: other.workspaceId })).pausedReason, "dispute");
  // 正常的卡不受影响
  const clean = await stripeWorkspace("fp_rk_clean");
  await C.canStart(clean, { managed: true, tier: "economy" });
  // 拒付对象里没有指纹：用这个工作空间绑过的卡
  const c = await stripeWorkspace("fp_rk_third");
  const cs = await findRow("billing_subscriptions", { workspaceId: c.workspaceId });
  await dispute({ id: "dp_rk_2", customer: cs.customerRef });
  assert.ok(await findRow("trial_claims", { key: "card_block:fp_rk_third", workspaceId: c.workspaceId }));
  assert.equal((await findRow("credit_balances", { workspaceId: c.workspaceId })).pausedReason, "dispute");
});

test("对账告警：账目对得上时不报；余额被改、用量没扣、加购批次与余额不符、已付积分包没发积分 → 审计 billing.reconcile + 通知平台管理员，同一处只报一次，不改数", async () => {
  NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
  const ok = await ws("pro", { periodStart: NOW - DAY });
  await C.ensurePeriod(ok.workspaceId, NOW);
  await meter.meterModelUsage({ workspaceId: ok.workspaceId, userId: ok.userId, source: "conversation", providerId: "kumi", model: "deepseek-flash", managed: true, usage: { input: 2_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 }, at: NOW });
  await C.grantCredits(ok.workspaceId, { kind: "purchase", credits: 100, expiresAt: NOW + 365 * DAY, now: NOW });
  assert.ok(Number((await findRow("credit_balances", { workspaceId: ok.workspaceId })).usedThisPeriod) > 0, "确实扣了积分");
  const mine = async (w: string) => (await R.reconcile()).filter((p) => p.workspaceId === w);
  assert.deepEqual(await mine(ok.workspaceId), []);

  const bad = await ws("pro", { periodStart: NOW - DAY });
  await C.ensurePeriod(bad.workspaceId, NOW);
  // 1. 余额被直接改了（流水对不上）
  const b = await findRow("credit_balances", { workspaceId: bad.workspaceId });
  await updateRows("credit_balances", { workspaceId: bad.workspaceId }, { included: Number(b.included) + 5000 * M });
  // 2. 用量记了但没扣（扣减多次冲突时会这样）
  await kumiUsage(bad.workspaceId, 30, NOW);
  // 3. 已付的积分包账单没有发积分
  await insertRow("billing_invoices", {
    id: "inv_rk_1", workspaceId: bad.workspaceId, number: "KM-2610-RK01", kind: "credits", channel: "offline", status: "paid", currency: "USD", subtotal: 9900, tax: 0, total: 9900, lines: "[]", applies: "{}",
    reference: null, dueAt: null, paidAt: NOW, channelRef: null, hostedUrl: null, taxInvoice: null, note: null, createdBy: "u", createdAt: NOW, updatedAt: NOW,
  });
  const probs = await mine(bad.workspaceId);
  assert.deepEqual(probs.map((p) => p.check).sort(), ["invoice_credits", "ledger_balance", "usage_ledger"]);
  assert.deepEqual(probs.find((p) => p.check === "usage_ledger"), { workspaceId: bad.workspaceId, check: "usage_ledger", expected: 30 * M, actual: 0 });
  const before = await findRow("credit_balances", { workspaceId: bad.workspaceId });
  await R.reconcileTick(NOW);
  const audits = (await findRows("audit", { workspaceId: bad.workspaceId, action: "billing.reconcile" })).map((a: any) => JSON.parse(a.detail).check).sort();
  assert.deepEqual(audits, ["invoice_credits", "ledger_balance", "usage_ledger"]);
  const notes = await adminNotes(bad.workspaceId);
  assert.equal(notes.length, 3);
  assert.ok(notes.every((n) => n.event === "reconcile_mismatch" && n.admin === true));
  assert.equal(notes.find((n) => n.check === "ledger_balance").actual, Number(b.included) / M);
  // 不改数；再跑不重复报
  assert.deepEqual(await findRow("credit_balances", { workspaceId: bad.workspaceId }), before);
  await R.reconcileTick(NOW + HOUR);
  assert.equal(await countRows("audit", { workspaceId: bad.workspaceId, action: "billing.reconcile" }), 3);
  // 加购批次与余额不符（又一处新的不一致）：只报新的这一处
  await updateRows("credit_balances", { workspaceId: bad.workspaceId }, { purchased: 7 * M });
  await R.reconcileTick(NOW + 2 * HOUR);
  const after = (await findRows("audit", { workspaceId: bad.workspaceId, action: "billing.reconcile" })).map((a: any) => JSON.parse(a.detail).check);
  assert.ok(after.includes("grants_purchased"));
  // 对账接在 billingTick 上
  const tick = await import("../server/billing/tick.ts");
  await updateRows("credit_balances", { workspaceId: bad.workspaceId }, { included: 1 });
  await tick.billingTick(NOW + 3 * HOUR);
  assert.ok((await countRows("audit", { workspaceId: bad.workspaceId, action: "billing.reconcile" })) > after.length);
});

test("时钟统一：canStart / ensurePeriod / balanceView / 计量不传 now 时读 billingNow()（注入的测试时钟一处生效）", async () => {
  const FUTURE = Date.now() + 400 * DAY;
  NOW = FUTURE;
  // 逾期 15 天：按测试时钟算到了暂停线；按真实时间还没逾期
  const late = await ws("starter", { status: "past_due", pastDueSince: FUTURE - 15 * DAY, periodStart: FUTURE - 40 * DAY });
  await assert.rejects(C.canStart(late, { managed: true, tier: "economy" }), is402("payment_overdue"));
  // 余额周期按测试时钟结转：周期包含 FUTURE
  const fresh = await ws("free", { periodStart: Date.now() });
  const v = await C.balanceView(fresh.workspaceId);
  assert.ok(v.periodStart <= FUTURE && FUTURE < v.periodEnd, JSON.stringify(v));
  const b = await C.ensurePeriod(fresh.workspaceId);
  assert.equal(Number(b.periodStart), v.periodStart);
  // 计量：用量记在测试时钟的时刻
  const r = await meter.meterModelUsage({ workspaceId: fresh.workspaceId, userId: fresh.userId, source: "conversation", providerId: null, model: null, managed: false, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } });
  assert.equal(Number((await findRow("usage_events", { id: r.eventId })).at), FUTURE);
});
