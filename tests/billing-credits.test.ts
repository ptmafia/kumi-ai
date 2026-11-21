/**
 * 计费 B3「积分池」（计划 B3；设计第 3 节）：余额原子扣减、用到时结转、开始前检查、透支到线、三档提醒、发放与扣回。
 * 测试时钟：每个用例自己给 now（ensurePeriod / deduct / grantCredits 的 now 参数），不等真实时间。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { countRows, findRow, findRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

let C: typeof import("../server/billing/credits.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let meter: typeof import("../server/billing/meter.ts");
let mail: typeof import("../server/mail.ts");

before(async () => {
  await setupTestDb("billing-credits");
  C = await import("../server/billing/credits.ts");
  S = await import("../server/billing/subscriptions.ts");
  meter = await import("../server/billing/meter.ts");
  mail = await import("../server/mail.ts");
  await meter.syncModelPrices();
});
after(async () => {
  mail._setMailSenderForTests(undefined);
  await teardownTestDb();
});

const M = 1000;
const DAY = 86_400_000;
/**
 * 测试时钟的起点：订阅 / 积分周期从这一刻开始。按当前时间取「最近一个已过去的每月 11 日 03:00（UTC）」，
 * 保证现在落在 [T0, NEXT) 这一期里——没传时间的调用（grantCredits、balanceView）用的是真实时钟，写死日期过了这一期就会跨期
 */
const NOW0 = new Date();
const M0 = NOW0.getUTCMonth() - (NOW0.getTime() < Date.UTC(NOW0.getUTCFullYear(), NOW0.getUTCMonth(), 11, 3) ? 1 : 0);
const monthAt = (k: number, day = 11, hour = 3) => Date.UTC(NOW0.getUTCFullYear(), M0 + k, day, hour);
const T0 = monthAt(0);
const NEXT = monthAt(1);

let seq = 0;
async function ws(plan: PlanId, o: { status?: string; channel?: string; pastDueSince?: number | null } = {}): Promise<Context> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_cr_${n}`, userId: `u_cr_${n}` });
  await insertRow("billing_subscriptions", {
    id: `bsub_cr_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: o.status ?? "active", interval: plan === "internal" || plan === "free" ? "none" : "month",
    currency: "USD", seats: 0, price: null, overrides: null, periodStart: T0, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null,
    channel: o.channel ?? "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: o.pastDueSince ?? null, freeMailTrial: 0, createdAt: T0, updatedAt: T0,
  });
  S.invalidateEntitlements(ctx.workspaceId);
  return ctx;
}
const bal = async (workspaceId: string) => {
  const b = await findRow("credit_balances", { workspaceId });
  return { included: Number(b.included), purchased: Number(b.purchased), used: Number(b.usedThisPeriod), monthly: Number(b.monthly), overdraft: Number(b.overdraftLimit), periodStart: Number(b.periodStart), periodEnd: Number(b.periodEnd), notified: JSON.parse(b.notified || "{}") };
};
const ledgerOf = async (workspaceId: string) => (await findRows("credit_ledger", { workspaceId })).map((r: any) => ({ ...r, delta: Number(r.delta), balanceAfter: Number(r.balanceAfter), at: Number(r.at) }));
const ledgerSum = async (workspaceId: string) => (await ledgerOf(workspaceId)).reduce((s, r) => s + r.delta, 0);
let ue = 0;
const take = (workspaceId: string, milli: number, now = T0 + 1000) => C.deduct(workspaceId, milli, { usageEventId: `ue_t_${++ue}`, now });
const is402 = (code: string, check?: (e: any) => void) => (e: any) => {
  assert.equal(e.status, 402, `${e.status} ${e.code}: ${e.message}`);
  assert.equal(e.code, code);
  check?.(e);
  return true;
};

test("没有余额行时按套餐建：免费版 500 积分、透支额度 200 积分、周期按订阅开始日每月同日；补一笔 open 流水（Σ 流水 = 余额）", async () => {
  const ctx = await ws("free");
  const b = await C.ensurePeriod(ctx.workspaceId, T0 + 5 * DAY);
  assert.equal(Number(b.monthly), 500 * M);
  assert.equal(Number(b.included), 500 * M);
  assert.equal(Number(b.overdraftLimit), 200 * M);
  assert.equal(Number(b.periodStart), T0);
  assert.equal(Number(b.periodEnd), NEXT);
  assert.equal(await ledgerSum(ctx.workspaceId), 500 * M);
  // 专业版：40,000 积分的 10% = 4,000 > 200
  const pro = await ws("pro");
  assert.equal(Number((await C.ensurePeriod(pro.workspaceId, T0 + 1)).overdraftLimit), 4000 * M);
});

test("周期：31 日开始的在小月取月末；跨几个月没用直接落到当前周期", () => {
  const jan31 = Date.UTC(2027, 0, 31, 8);
  assert.equal(C.addMonths(jan31, 1), Date.UTC(2027, 1, 28, 8));
  assert.equal(C.addMonths(jan31, 2), Date.UTC(2027, 2, 31, 8));
  assert.deepEqual(C.periodAt(jan31, Date.UTC(2027, 2, 1)), { start: Date.UTC(2027, 1, 28, 8), end: Date.UTC(2027, 2, 31, 8) });
  assert.deepEqual(C.periodAt(T0, monthAt(6, 20, 0)), { start: monthAt(6), end: monthAt(7) });
});

test("扣减顺序：套餐包含 → 加购（先到期先扣）→ 透支；balanceAfter 与流水一致", async () => {
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  await C.ensurePeriod(w, T0 + 1);
  await C.grantCredits(w, { kind: "purchase", credits: 100, expiresAt: T0 + 300 * DAY, now: T0 + 2 });
  await C.grantCredits(w, { kind: "grant", credits: 50, expiresAt: T0 + 100 * DAY, reason: "补偿", by: "admin", now: T0 + 3 });
  let r = await take(w, 400 * M);
  assert.deepEqual(r, { balanceAfter: 250 * M, out: false });
  assert.deepEqual((await bal(w)).included, 100 * M);
  // 200：先扣完套餐包含的 100，再从先到期的「发放」50、后到期的「加购」50
  r = await take(w, 200 * M);
  assert.equal(r.balanceAfter, 50 * M);
  const grants = await findRows("credit_grants", { workspaceId: w });
  const rem = Object.fromEntries(grants.map((g: any) => [g.kind, Number(g.remaining)]));
  assert.deepEqual(rem, { purchase: 50 * M, grant: 0 });
  // 300：加购剩下的 50 + 透支 250（≤ −200，透支用光）
  r = await take(w, 300 * M);
  assert.deepEqual(r, { balanceAfter: -250 * M, out: true });
  const b = await bal(w);
  assert.equal(b.included, -250 * M);
  assert.equal(b.purchased, 0);
  assert.equal(b.used, 900 * M);
  const rows = await ledgerOf(w);
  assert.equal(rows.filter((x) => x.reason === "usage").reduce((s, x) => s + x.delta, 0), -900 * M);
  assert.equal(await ledgerSum(w), b.included + b.purchased, "Σ 流水 = 余额");
  const last = rows.sort((a, b) => a.balanceAfter - b.balanceAfter)[0];
  assert.equal(last.balanceAfter, -250 * M);
  // 用到加购批次的流水带批次 id
  assert.ok(rows.some((x) => x.reason === "usage" && x.bucket === "purchased" && x.grantId));
});

test("并发：两个实例同时各扣 100 次，余额、批次剩余与流水精确相等", async () => {
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  await C.ensurePeriod(w, T0 + 1);
  await C.grantCredits(w, { kind: "purchase", credits: 50, expiresAt: T0 + 365 * DAY, now: T0 + 2 });
  const before = await ledgerSum(w);
  // 每次 3,001 毫积分：200 次 = 600,200，跨过套餐包含（500,000）、加购（50,000），透支 50,200
  const one = (i: number) => C.deduct(w, 3001, { usageEventId: `ue_conc_${i}`, now: T0 + 10 + i });
  await Promise.all([Promise.all(Array.from({ length: 100 }, (_, i) => one(i))), Promise.all(Array.from({ length: 100 }, (_, i) => one(100 + i)))]);
  const b = await bal(w);
  assert.equal(b.used, 200 * 3001);
  assert.equal(b.included + b.purchased, 550 * M - 200 * 3001);
  assert.equal(b.purchased, 0);
  assert.equal(Number((await findRow("credit_grants", { workspaceId: w })).remaining), 0);
  const rows = await ledgerOf(w);
  assert.equal(rows.filter((x) => x.reason === "usage").reduce((s, x) => s + x.delta, 0), -200 * 3001);
  assert.equal(await ledgerSum(w), before - 200 * 3001);
  assert.equal(await ledgerSum(w), b.included + b.purchased);
  assert.equal(new Set(rows.filter((x) => x.reason === "usage").map((x) => x.usageEventId)).size, 200, "每次扣减都有流水");
});

test("结转：跨月第一次调用推进周期，上期透支清零、过期加购清零、提醒重置；两个实例同时结转只结转一次", async () => {
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  await C.ensurePeriod(w, T0 + 1);
  await C.grantCredits(w, { kind: "purchase", credits: 30, expiresAt: T0 + 10 * DAY, now: T0 + 2 });
  await C.grantCredits(w, { kind: "purchase", credits: 20, expiresAt: T0 + 400 * DAY, now: T0 + 3 });
  await take(w, 500 * M, T0 + 4);
  await take(w, 100 * M, T0 + 5); // 先到期的 30 扣光、后到期的扣 20 → 加购 0；透支 50
  await C.grantCredits(w, { kind: "purchase", credits: 40, expiresAt: T0 + 20 * DAY, now: T0 + 6 });
  assert.equal((await bal(w)).included, -50 * M);
  const t1 = NEXT + 3600_000;
  const [a, b2] = await Promise.all([C.ensurePeriod(w, t1), C.ensurePeriod(w, t1)]);
  assert.equal(Number(a.included), 500 * M);
  assert.equal(Number(b2.included), 500 * M);
  const b = await bal(w);
  assert.equal(b.included, 500 * M, "上期透支清零");
  assert.equal(b.purchased, 0, "过期的加购清零");
  assert.equal(b.used, 0);
  assert.deepEqual(b.notified, {});
  assert.equal(b.periodStart, NEXT);
  assert.equal(b.periodEnd, monthAt(2));
  const rows = await ledgerOf(w);
  assert.equal(rows.filter((x) => x.reason === "period_reset" && x.note !== "open").length, 1, "只结转一次");
  assert.equal(rows.filter((x) => x.reason === "expire").length, 1);
  assert.equal(rows.find((x) => x.reason === "expire")!.delta, -40 * M);
  assert.equal(await ledgerSum(w), 500 * M);
});

test("加购在周期中途到期：下次读余额时清零（流水 expire）", async () => {
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  await C.grantCredits(w, { kind: "purchase", credits: 70, expiresAt: T0 + 3 * DAY, now: T0 + 1 });
  assert.equal((await bal(w)).purchased, 70 * M);
  await C.ensurePeriod(w, T0 + 4 * DAY);
  assert.equal((await bal(w)).purchased, 0);
  assert.equal((await ledgerOf(w)).filter((x) => x.reason === "expire").length, 1);
});

test("canStart：档位 / 暂停 / 逾期 / 余额四种拒绝与放行；自带 Key 放行；平台托管沙箱被拦；内部套餐不拦", async () => {
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  const now = T0 + DAY;
  await C.canStart(ctx, { managed: true, tier: "economy", now });
  // 免费版只有经济档
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "premium", now }), is402("plan_required", (e) => {
    assert.equal(e.details.feature, "model_tier");
    assert.equal(e.details.plan, "starter");
    assert.equal(e.localized("en"), "The Free plan doesn't include Premium Kumi models. Pick another model, or upgrade your plan");
  }));
  // 被风控暂停
  await updateRows("credit_balances", { workspaceId: w }, { pausedAt: now, pausedReason: "velocity" });
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "economy", now }), is402("models_paused"));
  assert.deepEqual((await C.balanceView(w)).paused, { at: now, reason: "velocity" });
  await updateRows("credit_balances", { workspaceId: w }, { pausedAt: null, pausedReason: null });
  // 余额为 0
  await take(w, 500 * M, now);
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "economy", now }), is402("credits_exhausted"));
  // 自带 Key：余额为负照常；平台托管沙箱被拦
  await take(w, 10 * M, now);
  await C.canStart(ctx, { managed: false, now });
  await assert.rejects(C.canStart(ctx, { managed: false, sandbox: true, now }), is402("credits_exhausted", (e) => assert.match(e.message, /执行服务暂停/)));
  // 逾期 14 天以上：Kumi 模型暂停；3 天：照常（余额先补上）
  const late = await ws("starter", { status: "past_due", pastDueSince: now - 15 * DAY });
  await assert.rejects(C.canStart(late, { managed: true, tier: "standard", now }), is402("payment_overdue"));
  await C.canStart(late, { managed: false, now });
  const early = await ws("starter", { status: "past_due", pastDueSince: now - 3 * DAY });
  await C.canStart(early, { managed: true, tier: "standard", now });
  // 内部套餐：余额再负也不拦
  const internal = await ws("internal");
  await take(internal.workspaceId, 10_000_000 * M, now);
  await C.canStart(internal, { managed: true, tier: "flagship", now });
  await C.canStart(internal, { managed: false, sandbox: true, now });
});

test("自带 Key 不扣；Kumi 模型扣并记流水；内部套餐照记流水但不透支收尾", async () => {
  const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
  const flash = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;
  const ctx = await ws("free");
  const w = ctx.workspaceId;
  await C.ensurePeriod(w);
  const base = { workspaceId: w, userId: ctx.userId, source: "conversation" as const, providerId: "p1", model: flash.id, usage: { input: 2_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 } };
  const byok = await meter.meterModelUsage({ ...base, managed: false });
  assert.equal(byok.credits, 0);
  assert.equal((await bal(w)).used, 0);
  assert.equal((await ledgerOf(w)).filter((x) => x.reason === "usage").length, 0);
  const kumi = await meter.meterModelUsage({ ...base, managed: true });
  assert.ok(kumi.credits > 0);
  assert.equal((await bal(w)).used, kumi.credits);
  const row = (await ledgerOf(w)).find((x) => x.reason === "usage")!;
  assert.equal(row.usageEventId, kumi.eventId);
  assert.equal(row.delta, -kumi.credits);
  // 内部套餐：照常记账，透支多少都不算用光
  const internal = await ws("internal");
  const big = await meter.meterModelUsage({ ...base, workspaceId: internal.workspaceId, userId: internal.userId, managed: true, usage: { input: 500_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } });
  assert.equal(big.out, false);
  assert.ok((await bal(internal.workspaceId)).included < 0);
  assert.equal((await ledgerOf(internal.workspaceId)).filter((x) => x.reason === "usage").length, 1);
});

test("提醒：用到 80%、100%、透支用光各发一次（并发两次跨线也只一条）；100% 与透支用光给所有者发邮件；买了积分再用完会再提醒", async () => {
  const got: { to: string; subject: string; text: string }[] = [];
  mail._setMailSenderForTests({ name: "fake", sendInvite: async () => ({ sent: false }), sendNotice: async (m) => (got.push(m), { sent: true }) });
  try {
    const ctx = await ws("free");
    const w = ctx.workspaceId;
    const events = async () => (await findRows("notifications", { workspaceId: w, kind: "billing" })).map((n: any) => JSON.parse(n.data).event).sort();
    await C.ensurePeriod(w, T0 + 1);
    await take(w, 399 * M);
    await C.creditsNoticesIdle();
    assert.deepEqual(await events(), []);
    await take(w, 1 * M);
    await take(w, 1 * M);
    await C.creditsNoticesIdle();
    assert.deepEqual(await events(), ["credits_80"]);
    // 两个同时跨过 100%
    await Promise.all([take(w, 60 * M), take(w, 60 * M)]);
    await C.creditsNoticesIdle();
    assert.deepEqual(await events(), ["credits_100", "credits_80"]);
    await Promise.all([take(w, 150 * M), take(w, 150 * M)]);
    await C.creditsNoticesIdle();
    assert.deepEqual(await events(), ["credits_100", "credits_80", "credits_out"]);
    const rows = await findRows("notifications", { workspaceId: w, kind: "billing" });
    assert.ok(rows.every((n: any) => n.userId === ctx.userId && n.actorId === "system"));
    assert.deepEqual(got.map((m) => m.subject).sort(), ["Kumi · 本月积分已用完", "Kumi · 积分已用完，运行已进入收尾"].sort());
    assert.ok(got.every((m) => m.to === `${ctx.userId}@example.com` && m.text.includes("#/settings/billing")));
    // 买了积分：再次用完会再提醒
    await C.grantCredits(w, { kind: "purchase", credits: 1000, expiresAt: T0 + 365 * DAY });
    assert.deepEqual((await bal(w)).notified, {});
    await take(w, 1000 * M);
    await C.creditsNoticesIdle();
    // 678 积分扣 1,000：直接越过 100% 到透支用光，只发最高的一档
    assert.equal((await events()).filter((e) => e === "credits_out").length, 2);
  } finally {
    mail._setMailSenderForTests(undefined);
  }
});

test("发放与扣回：period 进套餐包含、其余进加购；扣回先扣加购（后到期的先扣）再扣套餐包含；都有流水", async () => {
  const ctx = await ws("starter", { channel: "offline", status: "past_due" });
  const w = ctx.workspaceId;
  // 线下付款逾期（新周期的积分等到账再发）：本周期每月积分 0
  assert.equal(Number((await C.ensurePeriod(w, T0 + 1)).included), 0);
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "economy", now: T0 + 2 }), is402("credits_exhausted"));
  await C.grantCredits(w, { kind: "period", credits: 10_000, expiresAt: null, reason: "到账", by: "admin", invoiceId: "inv_1", now: T0 + 3 });
  let b = await bal(w);
  assert.equal(b.included, 10_000 * M);
  assert.equal(b.monthly, 10_000 * M);
  assert.equal(b.overdraft, 1000 * M);
  await C.grantCredits(w, { kind: "purchase", credits: 100, expiresAt: T0 + 30 * DAY, now: T0 + 4 });
  await C.grantCredits(w, { kind: "grant", credits: 100, expiresAt: T0 + 60 * DAY, now: T0 + 5 });
  await C.clawbackCredits(w, 150, { reason: "退款", by: "admin", now: T0 + 6 });
  const grants = Object.fromEntries((await findRows("credit_grants", { workspaceId: w })).map((g: any) => [g.kind, Number(g.remaining)]));
  assert.deepEqual(grants, { period: 0, purchase: 50 * M, grant: 0 });
  await C.clawbackCredits(w, 100, { reason: "退款", by: "admin", now: T0 + 7 });
  b = await bal(w);
  assert.equal(b.purchased, 0);
  assert.equal(b.included, 9950 * M);
  const rows = await ledgerOf(w);
  assert.deepEqual(rows.filter((x) => x.reason === "clawback").map((x) => x.delta).sort((a, b) => a - b), [-100 * M, -50 * M, -50 * M, -50 * M]);
  assert.ok(rows.every((x) => x.reason !== "clawback" || x.by === "admin"));
  assert.equal(await ledgerSum(w), b.included + b.purchased);
  await assert.rejects(C.grantCredits(w, { kind: "grant", credits: 0, expiresAt: null }));
});

test("balanceView：积分向上取整；内部套餐透支额度记 0", async () => {
  const ctx = await ws("free");
  await C.ensurePeriod(ctx.workspaceId, T0 + 1);
  await take(ctx.workspaceId, 1500);
  const v = await C.balanceView(ctx.workspaceId);
  assert.deepEqual({ monthly: v.monthly, included: v.included, purchased: v.purchased, available: v.available, overdraftLimit: v.overdraftLimit, used: v.usedThisPeriod, paused: v.paused }, { monthly: 500, included: 499, purchased: 0, available: 499, overdraftLimit: 200, used: 2, paused: null });
  const internal = await ws("internal");
  assert.equal((await C.balanceView(internal.workspaceId)).overdraftLimit, 0);
});

test("换套餐：升级按本周期剩余比例补差额（流水 upgrade）；降级不动；换成内部不设限", async () => {
  const ctx = await ws("starter");
  const w = ctx.workspaceId;
  await C.ensurePeriod(w, T0 + 1);
  await take(w, 4000 * M, T0 + 2);
  // 周期过了一半：补 (40,000 − 10,000) × 剩余比例
  const half = T0 + (NEXT - T0) / 2;
  await C.applyPlanChangeCredits(w, "starter", "pro", half);
  const b = await bal(w);
  assert.equal(b.included, 6000 * M + 15_000 * M);
  assert.equal(b.monthly, 40_000 * M);
  assert.equal(b.overdraft, 4000 * M);
  assert.equal((await ledgerOf(w)).filter((x) => x.reason === "upgrade").length, 1);
  await C.applyPlanChangeCredits(w, "pro", "starter", half + 1);
  assert.equal((await bal(w)).included, 21_000 * M, "降级本周期不动");
  await C.applyPlanChangeCredits(w, "starter", "internal", half + 2);
  assert.ok((await bal(w)).overdraft >= C.UNLIMITED_MILLI);
  assert.equal(await countRows("credit_ledger", { workspaceId: w, reason: "adjust" }), 0);
});
