/**
 * 计费 B5：Stripe test mode 的真实请求（计划 B5 / §M.4）。只在设置了 STRIPE_TEST_SECRET_KEY 且以 sk_test_ 开头时运行，否则跳过——
 * 子代理、CI、全量回归都不设这个变量（不发任何外部请求）。live 密钥永远不在这里用。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { insertRow, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";

const KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const enabled = KEY.startsWith("sk_test_");

before(async () => {
  if (!enabled) return;
  await setupTestDb("billing-stripe-live");
});
after(async () => {
  if (enabled) await teardownTestDb();
});

test("test mode：建价格、Checkout Session 与 Customer Portal Session 都能拿到 URL", { skip: !enabled && "没有设置 STRIPE_TEST_SECRET_KEY（sk_test_…）" }, async () => {
  const { realStripeChannel } = await import("../server/billing/channels/stripe.ts");
  const { planPriceSpecs } = await import("../server/billing/stripe-keys.ts");
  const { planAt } = await import("../server/billing/catalog.ts");
  const ch = realStripeChannel(KEY, "test");
  const specs = planPriceSpecs(await planAt("starter")).filter((s) => s.currency === "USD" && s.interval === "month");
  assert.equal((await ch.ensurePrices(specs)).length, specs.length);
  // 测试客户（Portal 要一个已有客户）
  const cust = await fetch("https://api.stripe.com/v1/customers", { method: "POST", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/x-www-form-urlencoded" }, body: "description=kumi-billing-live-test" }).then((r) => r.json() as Promise<{ id: string }>);
  const { ctx } = await seedWorkspace({ workspaceId: "ws_live", userId: "u_live" });
  const t = Date.now();
  await insertRow("billing_subscriptions", {
    id: "bsub_live", workspaceId: ctx.workspaceId, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency: "USD", region: "global", seats: 1, price: null, overrides: null,
    periodStart: t, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: "none", customerRef: cust.id, subscriptionRef: null, paymentMethod: null,
    billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: t, updatedAt: t,
  });
  const co = await ch.checkout({ workspaceId: ctx.workspaceId, kind: "subscription", plan: "starter", interval: "month", seats: 2, currency: "USD", returnUrl: "http://localhost:3000/#/settings/billing" });
  assert.match(co.url, /^https:\/\/checkout\.stripe\.com\//);
  const portal = await ch.portal(ctx.workspaceId, "http://localhost:3000/#/settings/billing");
  assert.match(portal.url, /^https:\/\/billing\.stripe\.com\//);
});
