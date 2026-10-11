/**
 * 计费 B10「试用」（计划 B10；设计 8.1）：新建工作空间按规则自动进专业版试用（KUMI_BILLING_DEFAULT_PLAN=trial）；
 * 一次的判定（邮箱、企业域名）；免费邮箱降档（只有经济 / 标准档、每天 500 积分）；第 11 天提醒、第 14 天转免费版、试用积分作废；
 * 并发注册同一域名只有一个试用；试用中付费（打桩 Stripe 结账）试用积分作废、按新套餐发。测试时钟（server/billing/clock.ts）。三库同一套断言。
 */
process.env.KUMI_BILLING_DEFAULT_PLAN = "trial";
delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.KUMI_REGION;
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { countRows, findRow, findRows, insertRow, seedUser, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";

let seed: typeof import("../server/seed.ts");
let trial: typeof import("../server/billing/trial.ts");
let C: typeof import("../server/billing/credits.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let clock: typeof import("../server/billing/clock.ts");
let tick: typeof import("../server/billing/tick.ts");
let fake: typeof import("../server/billing/channels/stripe-fake.ts");
let mail: typeof import("../server/mail.ts");

const M = 1000;
const DAY = 86_400_000;
let NOW = Date.now();
const mails: { to: string; subject: string; text: string }[] = [];

before(async () => {
  await setupTestDb("billing-trial");
  seed = await import("../server/seed.ts");
  trial = await import("../server/billing/trial.ts");
  C = await import("../server/billing/credits.ts");
  S = await import("../server/billing/subscriptions.ts");
  clock = await import("../server/billing/clock.ts");
  tick = await import("../server/billing/tick.ts");
  fake = await import("../server/billing/channels/stripe-fake.ts");
  mail = await import("../server/mail.ts");
  await import("../server/billing/risk.ts");
  clock._setBillingClock(() => NOW);
  mail._setMailSenderForTests({ name: "fake", sendInvite: async () => ({ sent: false }), sendNotice: async (m) => (mails.push(m), { sent: true }) });
});
after(async () => {
  clock._setBillingClock(undefined);
  mail._setMailSenderForTests(undefined);
  await teardownTestDb();
});

let seq = 0;
/** 一个用户（指定邮箱）新建一个工作空间，返回所有者上下文 */
async function signup(email: string, userId = `u_tr_${++seq}`): Promise<Context> {
  if (!(await findRow("users", { id: userId }))) await seedUser(userId, email);
  const ws = await seed.createWorkspace(userId, `空间 ${seq}`, "zh", false);
  return { workspaceId: ws.id, userId, role: "owner" };
}
const sub = (ws: string) => findRow("billing_subscriptions", { workspaceId: ws });
const bal = async (ws: string) => {
  const b = await findRow("credit_balances", { workspaceId: ws });
  return { monthly: Number(b.monthly), included: Number(b.included), purchased: Number(b.purchased), overdraft: Number(b.overdraftLimit) };
};
const ledgerSum = async (ws: string) => (await findRows("credit_ledger", { workspaceId: ws })).reduce((s: number, r: any) => s + Number(r.delta), 0);
const events = async (ws: string) => (await findRows("notifications", { workspaceId: ws, kind: "billing" })).map((n: any) => JSON.parse(n.data).event);
const is402 = (code: string, check?: (e: any) => void) => (e: any) => {
  assert.equal(e.status, 402, `${e.status} ${e.code}: ${e.message}`);
  assert.equal(e.code, code);
  check?.(e);
  return true;
};
let ue = 0;
/** 记一笔 Kumi 模型用量（直接插 usage_events：免费邮箱每天上限、速度熔断读它） */
const kumiUsage = (ws: string, credits: number, at: number) =>
  insertRow("usage_events", {
    id: `ue_tr_${++ue}`, workspaceId: ws, at, userId: "u", source: "conversation", sourceRef: null, runId: null, agentId: null, kind: "model", providerId: null, model: "deepseek-v4-flash",
    managed: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, minutes: 0, costMicros: 0, credits: credits * M,
  });

test("规范化邮箱与免费邮箱域名", () => {
  assert.equal(trial.normalizeEmail(" Alice+news@ACME.com "), "alice@acme.com");
  assert.equal(trial.normalizeEmail("j.o.e+x@googlemail.com"), "joe@gmail.com");
  assert.equal(trial.emailDomain("bob@Sub.Acme.co.jp"), "sub.acme.co.jp");
  assert.ok(trial.isFreeMailDomain("gmail.com"));
  assert.ok(trial.isFreeMailDomain("qq.com"));
  assert.ok(trial.isFreeMailDomain("yahoo.co.jp"));
  assert.ok(!trial.isFreeMailDomain("acme.com"));
});

test("企业邮箱第一次建工作空间：专业版试用 14 天、2,000 积分（试用批次，14 天后作废）、不要付款方式；邮箱与域名各占一个名额", async () => {
  NOW = Date.now();
  assert.deepEqual(await trial.trialEligibility({ email: "alice@acme-trial.com" }), { eligible: true, freeMail: false, keys: ["email:alice@acme-trial.com", "domain:acme-trial.com"], reason: null });
  const ctx = await signup("alice@acme-trial.com");
  const s = await sub(ctx.workspaceId);
  assert.equal(s.plan, "pro");
  assert.equal(s.status, "trialing");
  assert.equal(s.channel, "none");
  assert.equal(s.paymentMethod, null);
  assert.equal(Number(s.freeMailTrial), 0);
  assert.equal(Number(s.trialEndsAt), Number(s.createdAt) + 14 * DAY);
  // 余额：每月积分 0，试用积分 2,000 在加购批次里
  assert.deepEqual(await bal(ctx.workspaceId), { monthly: 0, included: 0, purchased: 2000 * M, overdraft: 200 * M });
  const g = await findRow("credit_grants", { workspaceId: ctx.workspaceId, kind: "trial" });
  assert.equal(Number(g.amount), 2000 * M);
  assert.equal(Number(g.expiresAt), Number(s.trialEndsAt));
  assert.equal(await ledgerSum(ctx.workspaceId), 2000 * M);
  assert.equal((await C.balanceView(ctx.workspaceId)).available, 2000);
  assert.ok(await findRow("audit", { workspaceId: ctx.workspaceId, action: "billing.trial.start" }));
  assert.ok(await findRow("trial_claims", { key: "email:alice@acme-trial.com", workspaceId: ctx.workspaceId }));
  assert.ok(await findRow("trial_claims", { key: "domain:acme-trial.com", workspaceId: ctx.workspaceId }));
  // 专业版权益：高级档能用
  await C.canStart(ctx, { managed: true, tier: "premium" });

  // 同一个人建第二个工作空间 → 免费版（换个 +后缀也算同一个邮箱）
  assert.equal((await trial.trialEligibility({ email: "Alice+2@acme-trial.com" })).reason, "email");
  const second = await signup("alice@acme-trial.com", ctx.userId);
  const s2 = await sub(second.workspaceId);
  assert.equal(s2.plan, "free");
  assert.equal(s2.status, "active");
  assert.equal(await countRows("credit_grants", { workspaceId: second.workspaceId, kind: "trial" }), 0);
  // 同一企业域名的另一个人 → 免费版
  assert.equal((await trial.trialEligibility({ email: "bob@acme-trial.com" })).reason, "domain");
  const bob = await signup("bob@acme-trial.com");
  assert.equal((await sub(bob.workspaceId)).plan, "free");
  assert.equal((await bal(bob.workspaceId)).monthly, 500 * M);
  // bob 没占到名额：邮箱名额也不算用掉
  assert.equal(await findRow("trial_claims", { key: "email:bob@acme-trial.com" }), null);
});

test("免费邮箱：各自都能试用，但降档——旗舰 / 高级 402，经济 / 标准能用；Kumi 模型每天最多 500 积分，第二天恢复", async () => {
  NOW = Date.now();
  const carol = await signup("carol@gmail.com");
  const dave = await signup("dave@gmail.com");
  for (const c of [carol, dave]) {
    const s = await sub(c.workspaceId);
    assert.equal(s.status, "trialing");
    assert.equal(Number(s.freeMailTrial), 1);
  }
  // gmail.com 不占域名名额
  assert.equal(await findRow("trial_claims", { key: "domain:gmail.com" }), null);
  await assert.rejects(C.canStart(carol, { managed: true, tier: "flagship" }), is402("plan_required", (e) => assert.match(e.message, /个人邮箱/)));
  await assert.rejects(C.canStart(carol, { managed: true, tier: "premium" }), is402("plan_required", (e) => assert.equal(e.details.feature, "model_tier")));
  await C.canStart(carol, { managed: true, tier: "economy" });
  await C.canStart(carol, { managed: true, tier: "standard" });
  // 每天上限：今天（UTC 自然日）已用 500 积分 → 402；自带 Key 不受影响
  const day = Math.floor(NOW / DAY) * DAY;
  NOW = day + 10 * 3_600_000;
  await kumiUsage(carol.workspaceId, 300, day + 3_600_000);
  await C.canStart(carol, { managed: true, tier: "economy" });
  await kumiUsage(carol.workspaceId, 200, day + 2 * 3_600_000);
  await assert.rejects(C.canStart(carol, { managed: true, tier: "economy" }), is402("credits_exhausted", (e) => assert.match(e.message, /每天最多用 500 积分/)));
  await C.canStart(carol, { managed: false });
  // 昨天的不算：第二天又能用
  NOW = day + DAY + 60_000;
  await C.canStart(carol, { managed: true, tier: "economy" });
  // 别人的用量不影响 dave
  NOW = day + 10 * 3_600_000;
  await C.canStart(dave, { managed: true, tier: "economy" });
});

test("到期前 3 天通知 + 邮件（只发一次）；第 14 天转免费版：试用剩余积分作废（流水 expire）、按免费版重开积分周期；重复跑不再动", async () => {
  NOW = Date.now();
  const ctx = await signup("erin@ending-co.com");
  const ws = ctx.workspaceId;
  const s0 = await sub(ws);
  const end = Number(s0.trialEndsAt);
  // 用掉一些试用积分
  await C.deduct(ws, 300 * M, { usageEventId: "ue_trial_use", now: Number(s0.createdAt) + DAY });
  // 第 10 天：还没到提醒的时候
  NOW = Number(s0.createdAt) + 10 * DAY;
  await trial.trialTick(NOW);
  assert.deepEqual(await events(ws), []);
  // 第 11 天：提醒，两次 tick 只发一次
  NOW = Number(s0.createdAt) + 11 * DAY + 60_000;
  mails.length = 0;
  await tick.billingTick(NOW);
  await tick.billingTick(NOW + 3_600_000);
  assert.deepEqual(await events(ws), ["trial_ending"]);
  const note = await findRow("notifications", { workspaceId: ws, kind: "billing" });
  assert.equal(JSON.parse(note.data).days, 3);
  const mine = mails.filter((m) => m.to === "erin@ending-co.com");
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.subject, "Kumi：专业版试用即将结束");
  assert.match(mine[0]!.text, new RegExp(new Date(end).toISOString().slice(0, 10)));
  // 第 14 天：转免费版
  NOW = end + 60_000;
  const r = await tick.billingTick(NOW);
  assert.ok(r.transitions >= 1);
  const s = await sub(ws);
  assert.equal(s.plan, "free");
  assert.equal(s.status, "active");
  assert.equal(s.trialEndsAt, null);
  assert.equal(Number(s.periodStart), NOW);
  // 试用积分作废：剩下的 1,700 记 expire；免费版本周期 500 积分
  const g = await findRow("credit_grants", { workspaceId: ws, kind: "trial" });
  assert.equal(Number(g.remaining), 0);
  const expired = (await findRows("credit_ledger", { workspaceId: ws, reason: "expire" })).reduce((a: number, x: any) => a + Number(x.delta), 0);
  assert.equal(expired, -1700 * M);
  assert.deepEqual(await bal(ws), { monthly: 500 * M, included: 500 * M, purchased: 0, overdraft: 200 * M });
  assert.equal(await ledgerSum(ws), 500 * M);
  assert.equal((await C.balanceView(ws)).available, 500);
  // 免费版：只剩经济档
  S.invalidateEntitlements(ws);
  await assert.rejects(C.canStart(ctx, { managed: true, tier: "standard" }), is402("plan_required"));
  assert.ok((await events(ws)).includes("trial_ended"));
  const a = await findRow("audit", { workspaceId: ws, action: "billing.trial.end" });
  assert.equal(JSON.parse(a.detail).to, "free");
  // 再跑一次：不再迁移
  assert.equal(await trial.trialTick(NOW + 3_600_000), 0);
  assert.equal(await trial.endTrial(ws, NOW + 3_600_000), false);
});

test("并发：同一企业域名的两个人同时注册，只有一个拿到试用", async () => {
  NOW = Date.now();
  await seedUser("u_tr_race_a", "a@race-co.com");
  await seedUser("u_tr_race_b", "b@race-co.com");
  const [a, b] = await Promise.all([seed.createWorkspace("u_tr_race_a", "A", "zh", false), seed.createWorkspace("u_tr_race_b", "B", "zh", false)]);
  const plans = [(await sub(a.id)).status, (await sub(b.id)).status].sort();
  assert.deepEqual(plans, ["active", "trialing"]);
  const winner = (await sub(a.id)).status === "trialing" ? a.id : b.id;
  assert.equal((await findRow("trial_claims", { key: "domain:race-co.com" })).workspaceId, winner);
  // 输的那一个没有留下邮箱名额
  assert.equal(await countRows("trial_claims", { key: "email:a@race-co.com" }) + (await countRows("trial_claims", { key: "email:b@race-co.com" })), 1);
});

test("试用中付费（打桩 Stripe 结账入门版）：立即转正式，试用积分作废，按新套餐本周期剩余比例发（新周期从付款时起 = 全额）", async () => {
  // Stripe 的周期按秒记：取整秒，新周期正好从这一刻开始
  NOW = Math.floor(Date.now() / 1000) * 1000;
  const ctx = await signup("frank@paying-co.com");
  const ws = ctx.workspaceId;
  await C.deduct(ws, 100 * M, { usageEventId: "ue_trial_pay", now: NOW });
  const { url } = await fake.fakeStripeChannel.checkout({ workspaceId: ws, kind: "subscription", plan: "starter", interval: "month", currency: "USD", returnUrl: "/#/settings/billing" });
  await fake.completeFakeCheckout(url.split("/").pop()!, "success");
  S.invalidateEntitlements(ws);
  const s = await sub(ws);
  assert.equal(s.plan, "starter");
  assert.equal(s.status, "active");
  assert.equal(s.trialEndsAt, null);
  const g = await findRow("credit_grants", { workspaceId: ws, kind: "trial" });
  assert.equal(Number(g.remaining), 0);
  const b = await bal(ws);
  const starterMonthly = (await S.entitlements(ws)).monthlyCredits! * M;
  assert.equal(b.purchased, 0);
  assert.equal(b.monthly, starterMonthly);
  assert.equal(b.included, starterMonthly);
  assert.equal(await ledgerSum(ws), b.included + b.purchased);
  const a = (await findRows("audit", { workspaceId: ws, action: "billing.trial.end" })).map((x: any) => JSON.parse(x.detail));
  assert.deepEqual(a.map((d: any) => [d.to, d.converted]), [["starter", true]]);
  // 不再是试用：tick 不会把它转成免费版
  NOW += 15 * DAY;
  await trial.trialTick(NOW);
  assert.equal((await sub(ws)).plan, "starter");
});

test("没有邮箱的账号、KUMI_BILLING_DEFAULT_PLAN=free 时不给试用", async () => {
  NOW = Date.now();
  assert.equal((await trial.trialEligibility({ email: "" })).reason, "no_email");
  process.env.KUMI_BILLING_DEFAULT_PLAN = "free";
  try {
    const c = await signup("gina@free-setting.com");
    assert.equal((await sub(c.workspaceId)).plan, "free");
    assert.equal(await findRow("trial_claims", { key: "email:gina@free-setting.com" }), null);
  } finally {
    process.env.KUMI_BILLING_DEFAULT_PLAN = "trial";
  }
});
