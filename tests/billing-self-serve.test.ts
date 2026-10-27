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

// ---------------------------------------------------------------- 减少额外编辑者席位

/** 入门版（含 2 席）加到 seats 个席位 */
async function starterWithSeats(w: W, seats = 4) {
  const s = await subscribe(w);
  const r = await call(w, "/billing/seats", "POST", { seats });
  assert.equal(r.status, 200, r.text);
  return { ...s, seats };
}
const extraOf = (ref: string) => fake._fakeStripe.subscription(ref)!.items.filter((i) => i.lookupKey.includes("seat")).reduce((n, i) => n + i.quantity, 0);
/** 最近一张续费账单（subscription_cycle）的未税金额 */
const lastCycle = async (ws: string) => {
  const rows = (await findRows("billing_invoices", { workspaceId: ws, status: "paid" })).sort((a: any, b: any) => Number(b.createdAt) - Number(a.createdAt));
  return Number(rows[0].subtotal);
};

test("减少席位：下个周期生效，本期席位不变；续费按减少后的数量扣；新周期清掉安排", async () => {
  const w = await freeWorkspace();
  const s = await starterWithSeats(w, 4);
  const invoicesBefore = (await findRows("billing_invoices", { workspaceId: w.ws })).length;
  const r = await call(w, "/billing/seats/reduce", "POST", { seats: 2 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { seats: 4, seatsNext: 2, at: Number(s.periodEnd) });
  let row = await sub(w.ws);
  assert.equal(Number(row.seats), 4, "本期还能用 4 个");
  assert.equal(Number(row.seatsNext), 2);
  assert.equal(extraOf(s.subscriptionRef), 0, "付款平台那边下期不再收额外席位");
  const ov = await call(w, "/billing");
  assert.equal(ov.json.subscription.seats, 4);
  assert.equal(ov.json.subscription.seatsNext, 2);
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.seats.schedule" }));
  // 本期不退款：没有新的按比例账单
  assert.equal((await findRows("billing_invoices", { workspaceId: w.ws })).length, invoicesBefore);
  NOW = Number(s.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  row = await sub(w.ws);
  assert.equal(Number(row.seats), 2);
  assert.equal(row.seatsNext, null);
  assert.equal(await lastCycle(w.ws), 15_900, "续费只收套餐基础价");
});

test("撤回减少：席位保持、照原价续费；没有安排时撤回 409", async () => {
  const w = await freeWorkspace();
  const s = await starterWithSeats(w, 4);
  assert.equal((await call(w, "/billing/seats/reduce/undo", "POST", {})).status, 409);
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 3 })).status, 200);
  assert.equal(Number((await sub(w.ws)).seatsNext), 3);
  const u = await call(w, "/billing/seats/reduce/undo", "POST", {});
  assert.equal(u.status, 200, u.text);
  assert.equal(u.json.seats, 4);
  const row = await sub(w.ws);
  assert.equal(Number(row.seats), 4);
  assert.equal(row.seatsNext, null);
  assert.equal(extraOf(s.subscriptionRef), 2);
  assert.ok(await findRow("audit", { workspaceId: w.ws, action: "billing.seats.schedule.undo" }));
  NOW = Number(s.periodEnd) + 60_000;
  await tick.billingTick(NOW);
  assert.equal(await lastCycle(w.ws), 15_900 + 2 * 3_500);
});

test("减少席位的限制：不少于编辑者人数（含待接受邀请）与套餐包含；只能比现在少；已安排改套餐、对公转账、非所有者都不行", async () => {
  const { addMember } = await import("./helpers/apps.ts");
  const w = await freeWorkspace();
  await starterWithSeats(w, 4);
  await addMember(w.ws, `${w.ws}_e1`, "editor");
  await addMember(w.ws, `${w.ws}_e2`, "editor");
  // 编辑者 3 位（含所有者）
  const few = await call(w, "/billing/seats/reduce", "POST", { seats: 2 });
  assert.equal(few.status, 400);
  assert.match(few.json.error, /3 位编辑者/);
  assert.match(few.json.error, /成员或查看者/);
  // 待接受的编辑者邀请也占席位
  await insertRow("invites", { id: `inv_${w.ws}`, workspaceId: w.ws, email: "new@x.example", role: "editor", tokenHash: sha(`t_${w.ws}`), invitedBy: w.ctx.userId, createdAt: Date.now(), expiresAt: Date.now() + 7 * DAY, acceptedAt: null, acceptedBy: null, revokedAt: null });
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 3 })).status, 400);
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 4 })).status, 400, "不比现在少");
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 1.5 })).status, 400);
  // 套餐包含的不能减
  const w2 = await freeWorkspace();
  await starterWithSeats(w2, 3);
  const inc = await call(w2, "/billing/seats/reduce", "POST", { seats: 1 });
  assert.equal(inc.status, 400);
  assert.match(inc.json.error, /套餐含 2 个/);
  // 非所有者
  await addMember(w2.ws, `${w2.ws}_e`, "editor");
  await insertRow("auth_sessions", { token: sha(`tok_${w2.ws}_e`), userId: `${w2.ws}_e`, expiresAt: Date.now() + 3600_000 });
  assert.equal((await call(w2, "/billing/seats/reduce", "POST", { seats: 2 }, `kumi_session=tok_${w2.ws}_e`)).status, 403);
  // 已安排改套餐（专业版 → 入门版，期末）
  const w3 = await freeWorkspace();
  await subscribe(w3, "pro");
  assert.equal((await call(w3, "/billing/seats", "POST", { seats: 6 })).status, 200);
  assert.equal((await call(w3, "/billing/change", "POST", { plan: "starter", interval: "month" })).status, 200);
  const sch = await call(w3, "/billing/seats/reduce", "POST", { seats: 5 });
  assert.equal(sch.status, 409);
  assert.match(sch.json.error, /改套餐/);
  // 对公转账
  const w4 = await freeWorkspace();
  const { repo } = await import("../server/db/data-source.ts");
  const { BillingSubscriptions } = await import("../server/db/entities.ts");
  await repo(BillingSubscriptions).update({ workspaceId: w4.ws }, { plan: "starter", status: "active", interval: "month", channel: "offline", currency: "JPY", seats: 4, periodStart: NOW, periodEnd: NOW + 30 * DAY });
  S.invalidateEntitlements(w4.ws);
  const off = await call(w4, "/billing/seats/reduce", "POST", { seats: 2 });
  assert.equal(off.status, 400);
  assert.match(off.json.error, /联系我们/);
});

test("已安排减少后升级：升级后席位更多，本期按新套餐，安排随之结束", async () => {
  const w = await freeWorkspace();
  await starterWithSeats(w, 4);
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 3 })).status, 200);
  const r = await call(w, "/billing/change", "POST", { plan: "pro", interval: "month" });
  assert.equal(r.status, 200, r.text);
  const row = await sub(w.ws);
  assert.equal(row.plan, "pro");
  assert.equal(Number(row.seats), 6, "专业版含 5 个 + 下期保留的 1 个额外席位");
  assert.equal(row.seatsNext, null);
});

test("已安排减少期间：编辑者加到下期席位数为止；再多 409 提示撤回；不能再加席位", async () => {
  const { addMember } = await import("./helpers/apps.ts");
  const Lim = await import("../server/billing/limits.ts");
  const w = await freeWorkspace();
  await starterWithSeats(w, 5);
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 3 })).status, 200);
  await Lim.checkEditorSeat(w.ws); // 编辑者 1 位：第 2 位有席位
  await addMember(w.ws, `${w.ws}_e1`, "editor");
  await Lim.checkEditorSeat(w.ws); // 第 3 位：下期 3 个席位，还够
  await addMember(w.ws, `${w.ws}_e2`, "editor");
  await assert.rejects(Lim.checkEditorSeat(w.ws), (e: any) => e.status === 409 && /撤回减少/.test(e.message));
  const add = await call(w, "/billing/seats", "POST", { seats: 6 });
  assert.equal(add.status, 409);
  assert.match(add.json.error, /撤回减少/);
  // 撤回后照常：本期 5 个席位
  assert.equal((await call(w, "/billing/seats/reduce/undo", "POST", {})).status, 200);
  await Lim.checkEditorSeat(w.ws);
});

// ---------------------------------------------------------------- 复核修复（代码复核 I1–I4）

test("复核 I1：已安排改套餐（期末降级）后不能撤回减少——付款平台的下一段已按减少后的数量排好", async () => {
  const w = await freeWorkspace();
  await subscribe(w, "pro");
  assert.equal((await call(w, "/billing/seats", "POST", { seats: 7 })).status, 200);
  assert.equal((await call(w, "/billing/seats/reduce", "POST", { seats: 5 })).status, 200);
  assert.equal((await call(w, "/billing/change", "POST", { plan: "starter", interval: "month" })).status, 200);
  const u = await call(w, "/billing/seats/reduce/undo", "POST", {});
  assert.equal(u.status, 409);
  assert.match(u.json.error, /改套餐/);
  assert.equal(Number((await sub(w.ws)).seatsNext), 5);
});

test("复核 I2：减少与「改成编辑者」同时发生——付款平台改完后复查人数，超了就撤回安排并 409", async () => {
  const { addMember } = await import("./helpers/apps.ts");
  const w = await freeWorkspace();
  const s = await starterWithSeats(w, 4);
  await addMember(w.ws, `${w.ws}_e1`, "editor"); // 编辑者 2 位
  const ch = fake.fakeStripeChannel as any;
  const orig = ch.scheduleSeats;
  let first = true;
  ch.scheduleSeats = async function (row: any, seats: number) {
    if (first) {
      first = false;
      await addMember(w.ws, `${w.ws}_e2`, "editor"); // 另一位所有者同时把人改成编辑者：3 位
    }
    return orig.call(this, row, seats);
  };
  try {
    const r = await call(w, "/billing/seats/reduce", "POST", { seats: 2 });
    assert.equal(r.status, 409, r.text);
    assert.match(r.json.error, /3 位编辑者/);
  } finally {
    ch.scheduleSeats = orig;
  }
  const row = await sub(w.ws);
  assert.equal(row.seatsNext, null);
  assert.equal(Number(row.seats), 4);
  assert.equal(extraOf(s.subscriptionRef), 2, "付款平台那边恢复原数量");
});

test("复核 I3：减少前先和付款平台对齐周期（webhook 晚到、库里还是上一期时不按旧周期算）", async () => {
  const w = await freeWorkspace();
  const s = await starterWithSeats(w, 4);
  const { repo } = await import("../server/db/data-source.ts");
  const { BillingSubscriptions } = await import("../server/db/entities.ts");
  await repo(BillingSubscriptions).update({ workspaceId: w.ws }, { periodStart: Number(s.periodStart) - 31 * DAY, periodEnd: Number(s.periodStart) });
  const r = await call(w, "/billing/seats/reduce", "POST", { seats: 3 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.at, Number(s.periodEnd), "按付款平台的本期结束日");
  assert.equal(r.json.seats, 4);
  assert.equal(r.json.seatsNext, 3);
});

test("复核 I4：企业版 / 客户工作空间（合同）逾期时不能自助取消", async () => {
  const w = await freeWorkspace();
  const { repo } = await import("../server/db/data-source.ts");
  const { BillingSubscriptions } = await import("../server/db/entities.ts");
  await repo(BillingSubscriptions).update(
    { workspaceId: w.ws },
    { plan: "enterprise", status: "past_due", interval: "year", channel: "offline", currency: "JPY", seats: 15, periodStart: NOW - 400 * DAY, periodEnd: NOW - 35 * DAY, pastDueSince: NOW - 2 * DAY },
  );
  S.invalidateEntitlements(w.ws);
  const r = await call(w, "/billing/cancel", "POST", {});
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /合同/);
  assert.equal((await sub(w.ws)).plan, "enterprise");
});
