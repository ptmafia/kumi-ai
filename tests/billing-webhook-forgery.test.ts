// 安全审计 2026-10-16（可直接利用 · 高）：没配 Stripe 时 webhook 签名密钥退回公开常量 whsec_fake，
// 任何人不登录就能自签 checkout.session.completed / customer.subscription.updated 给任意工作空间加积分、开企业版。
// 修法：打桩模式的签名密钥改成进程内随机值（打桩渠道在进程内自签，不受影响）；生产环境（NODE_ENV=production）没配 Stripe 时
// 不开放打桩：webhook 接口与模拟付款页 404、发起付款报「线上付款未开通」（BILLING_FAKE_ALLOWED=1 可在预发环境显式打开）。
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { webhookSecret, stripeMode, fakeBillingAllowed } from "../server/billing/stripe-config.ts";

test("打桩模式的 webhook 签名密钥不是公开常量，且同一进程内稳定", () => {
  const env = {};
  assert.equal(stripeMode(env), "fake");
  const s = webhookSecret(env);
  assert.notEqual(s, "whsec_fake");
  assert.ok(s.length >= 32);
  assert.equal(webhookSecret(env), s);
});

test("配了 STRIPE_WEBHOOK_SECRET 时照旧用它", () => {
  assert.equal(webhookSecret({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_real" }), "whsec_real");
});

test("生产环境没配 Stripe：不允许打桩付款；非生产或显式打开时允许", () => {
  assert.equal(fakeBillingAllowed({ NODE_ENV: "production" }), false);
  assert.equal(fakeBillingAllowed({ NODE_ENV: "production", BILLING_FAKE_ALLOWED: "1" }), true);
  assert.equal(fakeBillingAllowed({ NODE_ENV: "development" }), true);
  assert.equal(fakeBillingAllowed({}), true);
});

test("用公开常量 whsec_fake 自签的事件被拒（400），积分不变", async () => {
  const { handleStripeWebhook } = await import("../server/billing/webhooks.ts");
  const raw = JSON.stringify({ id: "evt_forged_1", type: "checkout.session.completed", created: Math.floor(Date.now() / 1000), data: { object: { id: "cs_x", mode: "payment", metadata: { workspaceId: "ws_victim", pack: "pack_100k" } } } });
  const t = Math.floor(Date.now() / 1000);
  const sig = `t=${t},v1=${createHmac("sha256", "whsec_fake").update(`${t}.${raw}`).digest("hex")}`;
  await assert.rejects(() => handleStripeWebhook(Buffer.from(raw), sig), (e: { status?: number }) => e.status === 400);
});
