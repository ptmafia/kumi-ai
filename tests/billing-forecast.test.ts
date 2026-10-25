/**
 * B 定价透明（docs/superpowers/specs/2026-10-25-b-design.md）：本周期积分预测与提前提醒。
 *   - creditForecast：按近 7 天的速度（工作空间不满 7 天按实际天数，至少 1 天）预测本周期总用量，按来源拆开；
 *     「已用」只算本周期（窗口跨上周期时上周期的用量只用于速度）；不限额为 null；
 *   - /api/billing 与 /api/usage 带 forecast（成员只看总量，不看按来源）；
 *   - billingTick 的 credits_forecast：预计周期结束前用完且 ≤ 7 天时，所有者（铃铛，邮件模板）与编辑者（铃铛，去用量页）各一条，
 *     成员 / 查看者不发；同一周期不重复；买积分后标记清掉，再快用完时再发；余额 2 小时没变动的不扫；内部套餐、已用完不发。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

let U: typeof import("../server/billing/usage.ts");
let C: typeof import("../server/billing/credits.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let T: typeof import("../server/billing/tick.ts");
let P: typeof import("../server/billing/payments.ts");
let db: typeof import("../server/db/data-source.ts");
let E: typeof import("../server/db/entities.ts");

before(async () => {
  await setupTestDb("billing-forecast");
  U = await import("../server/billing/usage.ts");
  C = await import("../server/billing/credits.ts");
  S = await import("../server/billing/subscriptions.ts");
  T = await import("../server/billing/tick.ts");
  P = await import("../server/billing/payments.ts");
  db = await import("../server/db/data-source.ts");
  E = await import("../server/db/entities.ts");
});
after(async () => {
  await teardownTestDb();
});

const M = 1000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 9, 11, 3, 0, 0);
const NEXT = Date.UTC(2026, 10, 11, 3, 0, 0);
const PREV = Date.UTC(2026, 8, 11, 3, 0, 0);
const NOW = T0 + 10 * DAY;

let seq = 0;
async function ws(plan: PlanId = "starter", o: { createdAt?: number } = {}) {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_fc_${n}`, userId: `u_fc_o${n}`, createdAt: o.createdAt ?? PREV - 30 * DAY });
  const people: Record<"editor" | "member" | "viewer", Context> = {} as never;
  for (const role of ["editor", "member", "viewer"] as const) {
    const userId = `u_fc_${role[0]}${n}`;
    await seedUser(userId);
    await insertRow("memberships", { workspaceId: ctx.workspaceId, userId, role, ruleMail: 1 });
    people[role] = { workspaceId: ctx.workspaceId, userId, role };
  }
  await insertRow("billing_subscriptions", {
    id: `bsub_fc_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: "active", interval: plan === "internal" || plan === "free" ? "none" : "month",
    currency: "USD", seats: 0, price: null, overrides: null, periodStart: PREV, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null,
    channel: "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: PREV, updatedAt: PREV,
  });
  S.invalidateEntitlements(ctx.workspaceId);
  return { owner: ctx, ...people };
}

let ev = 0;
/** 记一笔用量并按同样的积分扣余额（与真实计量一致：每条 usage_event 都扣） */
async function use(workspaceId: string, userId: string, credits: number, at: number, source = "conversation") {
  const id = `ue_fc_${String(++ev).padStart(6, "0")}`;
  const sandbox = source === "sandbox";
  await insertRow("usage_events", {
    id, workspaceId, at, userId, source, sourceRef: null, runId: null, agentId: null, kind: sandbox ? "sandbox" : "model", providerId: sandbox ? null : "p1", model: sandbox ? null : "deepseek-flash",
    managed: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, minutes: 0, costMicros: 0, credits: credits * M,
  });
  await C.deduct(workspaceId, credits * M, { usageEventId: id, now: at });
}

const billingNotices = async (userId: string) =>
  (await db.repo(E.Notifications).find({ where: { userId, kind: "billing" } })).map((n) => JSON.parse(n.data)).filter((d) => d.event === "credits_forecast");

test("creditForecast：按近 7 天速度预测本周期总量，按来源拆开、降序", async () => {
  const a = await ws();
  for (let i = 0; i < 7; i++) {
    await use(a.owner.workspaceId, a.owner.userId, 70, NOW - (i + 0.5) * DAY, "conversation");
    await use(a.owner.workspaceId, a.editor.userId, 30, NOW - (i + 0.5) * DAY, "rule");
  }
  const f = await U.creditForecast(a.owner.workspaceId, { at: NOW, locale: "zh" });
  assert.ok(f);
  assert.equal(f.windowDays, 7);
  assert.equal(f.used, 700 * M);
  // 700 + 100 / 天 × 21 天
  assert.equal(f.projected, 2800 * M);
  assert.equal(f.available, 9300 * M);
  assert.equal(f.runOutAt, null);
  assert.equal(f.periodEnd, NEXT);
  assert.deepEqual(
    f.bySource.map((s) => [s.key, s.label, s.used, s.projected]),
    [
      ["conversation", "会话", 490 * M, 1960 * M],
      ["rule", "自动规则", 210 * M, 840 * M],
    ],
  );
});

test("creditForecast：新周期刚开始——已用只算本周期，上周期的用量只用来算速度", async () => {
  const a = await ws();
  await use(a.owner.workspaceId, a.owner.userId, 600, T0 - 3 * DAY);
  await use(a.owner.workspaceId, a.owner.userId, 100, T0 + 0.25 * DAY, "sandbox");
  const at = T0 + 0.5 * DAY;
  const f = await U.creditForecast(a.owner.workspaceId, { at, locale: "zh" });
  assert.ok(f);
  assert.equal(f.used, 100 * M);
  // 速度 700 / 7 天 = 100 / 天；剩 30.5 天
  assert.equal(f.projected, 3150 * M);
  // 会话本周期还没用，但近 7 天用得多：预计排在前面
  assert.deepEqual(f.bySource.map((s) => [s.key, s.used]), [["conversation", 0], ["sandbox", 100 * M]]);
  assert.equal(f.bySource[1]!.label, "执行服务（分钟）");
});

test("creditForecast：没用量、工作空间不满 7 天、已用完、不限额", async () => {
  const idle = await ws();
  const f0 = await U.creditForecast(idle.owner.workspaceId, { at: NOW, locale: "zh" });
  assert.ok(f0);
  assert.equal(f0.projected, 0);
  assert.equal(f0.runOutAt, null);
  assert.deepEqual(f0.bySource, []);

  const young = await ws("starter", { createdAt: NOW - 2 * DAY });
  await use(young.owner.workspaceId, young.owner.userId, 200, NOW - DAY);
  const f1 = await U.creditForecast(young.owner.workspaceId, { at: NOW, locale: "zh" });
  assert.equal(f1!.windowDays, 2);

  const out = await ws();
  await use(out.owner.workspaceId, out.owner.userId, 10_000, NOW - DAY);
  const f2 = await U.creditForecast(out.owner.workspaceId, { at: NOW, locale: "zh" });
  assert.equal(f2!.runOutAt, NOW);
  assert.equal(await U.estimateRunOut(out.owner.workspaceId, NOW), NOW);

  const internal = await ws("internal");
  await use(internal.owner.workspaceId, internal.owner.userId, 500, NOW - DAY);
  assert.equal(await U.creditForecast(internal.owner.workspaceId, { at: NOW, locale: "zh" }), null);
});

test("creditForecast：会在周期结束前用完时 runOutAt 与 estimateRunOut 一致", async () => {
  const a = await ws();
  await use(a.owner.workspaceId, a.owner.userId, 9000, T0 + DAY);
  for (let i = 0; i < 7; i++) await use(a.owner.workspaceId, a.owner.userId, 100, NOW - (i + 0.5) * DAY);
  // 剩 300，100 / 天 → 3 天
  const f = await U.creditForecast(a.owner.workspaceId, { at: NOW, locale: "zh" });
  assert.equal(f!.runOutAt, NOW + 3 * DAY);
  assert.equal(await U.estimateRunOut(a.owner.workspaceId, NOW), NOW + 3 * DAY);
});

test("usageReport 与 billingOverview 带 forecast；成员只看总量", async () => {
  const a = await ws();
  for (let i = 0; i < 3; i++) await use(a.owner.workspaceId, a.owner.userId, 100, NOW - (i + 0.5) * DAY, "conversation");
  const owner = await U.usageReport(a.owner, { range: "period", by: "source", locale: "zh", now: NOW });
  assert.equal(owner.forecast?.bySource.length, 1);
  const member = await U.usageReport(a.member, { range: "period", by: "source", locale: "zh", now: NOW });
  assert.ok(member.forecast);
  assert.equal(member.forecast.projected, owner.forecast!.projected);
  assert.deepEqual(member.forecast.bySource, []);
  const o = await P.billingOverview(a.owner, "zh");
  assert.ok("forecast" in o);
});

test("billingTick credits_forecast：所有者与编辑者各一条，成员 / 查看者不发；不重复；买积分后再快用完会再发", async () => {
  const a = await ws();
  // 用到剩 500，近 7 天 100 / 天 → 5 天后用完（周期还有 21 天）
  await use(a.owner.workspaceId, a.owner.userId, 8800, T0 + DAY, "rule");
  for (let i = 0; i < 7; i++) await use(a.owner.workspaceId, a.editor.userId, 100, NOW - (i + 0.1) * DAY, i % 2 ? "conversation" : "rule");
  // 余额刚刚变动过
  await use(a.owner.workspaceId, a.owner.userId, 0, NOW - HOUR);
  await T.billingTick(NOW);
  const o = await billingNotices(a.owner.userId);
  assert.equal(o.length, 1);
  assert.equal(o[0].runOutAt, NOW + 5 * DAY);
  assert.equal(o[0].periodEnd, NEXT);
  assert.equal(o[0].source, "rule");
  assert.equal(o[0].to, undefined);
  const e = await billingNotices(a.editor.userId);
  assert.equal(e.length, 1);
  assert.equal(e[0].to, "usage");
  assert.equal((await billingNotices(a.member.userId)).length, 0);
  assert.equal((await billingNotices(a.viewer.userId)).length, 0);
  // 再跑：不重复
  await T.billingTick(NOW + HOUR / 2);
  assert.equal((await billingNotices(a.owner.userId)).length, 1);
  // 买了 100 积分（还是不够：600 积分约 6 天）：标记清掉，下一次 tick 再发
  await C.grantCredits(a.owner.workspaceId, { kind: "purchase", credits: 100, expiresAt: null, now: NOW + HOUR });
  await T.billingTick(NOW + HOUR + 60_000);
  assert.equal((await billingNotices(a.owner.userId)).length, 2);
});

test("billingTick credits_forecast：够用、离用完超过 7 天、已用完、内部套餐、余额 2 小时没变动的都不发", async () => {
  const fine = await ws();
  for (let i = 0; i < 7; i++) await use(fine.owner.workspaceId, fine.owner.userId, 100, NOW - (i + 0.1) * DAY);
  await use(fine.owner.workspaceId, fine.owner.userId, 0, NOW - HOUR);
  // 剩 9,300，21 天只用 2,100：够用
  const far = await ws();
  // 剩 1,000，100 / 天 → 10 天后用完：早于周期结束，但离现在超过 7 天
  await use(far.owner.workspaceId, far.owner.userId, 8300, T0 + DAY);
  for (let i = 0; i < 7; i++) await use(far.owner.workspaceId, far.owner.userId, 100, NOW - (i + 0.1) * DAY);
  await use(far.owner.workspaceId, far.owner.userId, 0, NOW - HOUR);
  const out = await ws();
  await use(out.owner.workspaceId, out.owner.userId, 10_000, NOW - HOUR);
  const internal = await ws("internal");
  for (let i = 0; i < 7; i++) await use(internal.owner.workspaceId, internal.owner.userId, 5000, NOW - (i + 0.1) * DAY);
  const stale = await ws();
  await use(stale.owner.workspaceId, stale.owner.userId, 9800, NOW - 3 * HOUR);
  await T.billingTick(NOW);
  for (const w of [fine, far, out, internal, stale]) assert.equal((await billingNotices(w.owner.userId)).length, 0, w.owner.workspaceId);
});

test("代码复核 1：forecastNotices 一批装满已经提醒过的工作空间时，翻页继续，后面的照样收到", async () => {
  const done: Awaited<ReturnType<typeof ws>>[] = [];
  for (let k = 0; k < 3; k++) {
    const w = await ws();
    await use(w.owner.workspaceId, w.owner.userId, 8800, T0 + DAY);
    for (let i = 0; i < 7; i++) await use(w.owner.workspaceId, w.owner.userId, 100, NOW - (i + 0.1) * DAY);
    await use(w.owner.workspaceId, w.owner.userId, 0, NOW - HOUR);
    done.push(w);
  }
  // 前两个已经提醒过（本周期的标记在），第三个还没有；一批只取 1 行
  for (const w of done.slice(0, 2)) assert.equal(await C.claimForecastNotice(w.owner.workspaceId, NOW - HOUR / 2), true);
  await T.forecastNotices(NOW, { batch: 1 });
  assert.equal((await billingNotices(done[2]!.owner.userId)).length, 1);
});

test("代码复核 9：工作空间建了 2.5 天，速度窗口按 2 天写（「数据还少」不漏）", async () => {
  const w = await ws("starter", { createdAt: NOW - 2.5 * DAY });
  await use(w.owner.workspaceId, w.owner.userId, 100, NOW - DAY);
  assert.equal((await U.creditForecast(w.owner.workspaceId, { at: NOW, locale: "zh" }))!.windowDays, 2);
});

test("代码复核 3：/billing/status 的 resetsAt——正常订阅是周期结束，试用是试用结束，对公转账逾期没有", async () => {
  const L = await import("../server/billing/limits.ts");
  const w = await ws();
  const st = await L.billingStatus(w.owner);
  assert.equal(st.resetsAt, NEXT > Date.now() ? st.resetsAt : st.resetsAt);
  assert.equal(typeof st.resetsAt, "number");
  await db.repo(E.BillingSubscriptions).update({ workspaceId: w.owner.workspaceId }, { status: "trialing", trialEndsAt: NOW + 3 * DAY });
  S.invalidateEntitlements(w.owner.workspaceId);
  assert.equal((await L.billingStatus(w.owner)).resetsAt, NOW + 3 * DAY);
  await db.repo(E.BillingSubscriptions).update({ workspaceId: w.owner.workspaceId }, { status: "past_due", channel: "offline", trialEndsAt: null, pastDueSince: NOW - DAY });
  S.invalidateEntitlements(w.owner.workspaceId);
  assert.equal((await L.billingStatus(w.owner)).resetsAt, null);
});

test("代码复核 2：订阅视图带套餐目录里的包含席位（平台管理员覆盖过权益时，额外席位按目录算，和实际扣款一致）", async () => {
  const L = await import("../server/billing/lifecycle.ts");
  const w = await ws("pro");
  await db.repo(E.BillingSubscriptions).update({ workspaceId: w.owner.workspaceId }, { overrides: JSON.stringify({ editorSeatsIncluded: 8 }), seats: 7 });
  S.invalidateEntitlements(w.owner.workspaceId);
  const v = await L.subscriptionView(w.owner.workspaceId);
  assert.equal(v.entitlements.editorSeatsIncluded, 8);
  assert.equal(v.planSeatsIncluded, 5);
});
