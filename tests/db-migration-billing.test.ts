/**
 * 计费迁移（1758000050000-Billing，计划 docs/superpowers/plans/2026-10-11-billing.md §A.4）：8 张表三方言建好；
 * runs 加 cacheReadTokens / cacheWriteTokens / credits（默认 0）；已有工作空间各补一行 internal 订阅与一行余额；
 * 保留字列名（interval、key、number、by）能读写；BIGINT 列读回 number；唯一索引生效；可重复执行；up → down → up。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("billing-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo, isUniqueViolation } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { Billing1758000050000, BILLING_TABLES } = await import("../server/db/migrations/1758000050000-Billing.ts");
// 之后的迁移给 usage_events 加了幂等键列（1758000059050）、删了 billing_subscriptions 的 region / previous（1758000077500）：
// 这里退回再重建计费表后跟着补上，实体才对得上
const { UsageMeterKey1758000059050 } = await import("../server/db/migrations/1758000059050-UsageMeterKey.ts");
const { BillingGlobalOnly1758000077500 } = await import("../server/db/migrations/1758000077500-BillingGlobalOnly.ts");
// 1758000079650 给 billing_subscriptions 加了 seatsNext（B2 自助减少席位）
const { SeatsNext1758000079650 } = await import("../server/db/migrations/1758000079650-SeatsNext.ts");
const t0 = 1_760_000_000_000;

const rejectsUnique = async (p: Promise<unknown>, label: string) => {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}：应当撞唯一索引`);
  assert.ok(isUniqueViolation(err), `${label}：应当被识别为唯一冲突，实际 ${String((err as any)?.message)}`);
};

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};

const hasColumn = (t: string, c: string) =>
  withRunner(async (q) =>
    q.connection.options.type === "better-sqlite3"
      ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c)
      : await q.hasColumn(t, c),
  );

const sub = (o: Record<string, unknown>) => ({
  plan: "pro", planVersion: "2026-10", status: "active", interval: "month", currency: "JPY", seats: 5,
  price: null, overrides: null, periodStart: t0, periodEnd: t0 + 30 * 86_400_000, trialEndsAt: null, cancelAt: null, scheduled: null,
  channel: "offline", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0,
  createdAt: t0, updatedAt: t0, ...o,
});

test("9 张表都建好了；runs 有三列新列，users 有 emailVerifiedAt；billing_subscriptions 没有 region / previous", async () => {
  assert.deepEqual([...BILLING_TABLES].sort(), ["billing_catalog", "billing_invoices", "billing_subscriptions", "credit_balances", "credit_grants", "credit_ledger", "model_prices", "trial_claims", "usage_events"]);
  await withRunner(async (q) => {
    for (const t of BILLING_TABLES) assert.ok(await q.hasTable(t), `缺表 ${t}`);
  });
  for (const c of ["cacheReadTokens", "cacheWriteTokens", "credits"]) assert.ok(await hasColumn("runs", c), `runs 缺列 ${c}`);
  for (const c of ["region", "previous"]) assert.equal(await hasColumn("billing_subscriptions", c), false, `billing_subscriptions.${c} 已由 1758000077500-BillingGlobalOnly 删除`);
  assert.ok(await hasColumn("users", "emailVerifiedAt"));
});

test("已有工作空间：迁移给每个补一行 internal 订阅与一行余额；新列默认 0；重复执行不重复插", async () => {
  // 测试库是先迁移再种数据的：种两个工作空间与一条运行，退回去（删掉计费表与 runs 的新列）、再执行 up，模拟「存量库升级」
  await seedWorkspace({ workspaceId: "ws_bm_a", userId: "u_bm_a", createdAt: t0 });
  await seedWorkspace({ workspaceId: "ws_bm_b", userId: "u_bm_b", createdAt: t0 + 1 });
  await insertRow("sessions", { id: "s_bm", workspaceId: "ws_bm_a", agentId: "a", name: "s", createdAt: t0, updatedAt: t0 });
  await insertRow("runs", { id: "run_bm_1", workspaceId: "ws_bm_a", sessionId: "s_bm", status: "completed", mode: "live", snapshot: "{}", createdAt: t0 });
  await withRunner((q) => new Billing1758000050000().down(q));
  const before = Date.now();
  await withRunner((q) => new Billing1758000050000().up(q));
  await withRunner((q) => new Billing1758000050000().up(q)); // 再来一次：幂等
  await withRunner((q) => new UsageMeterKey1758000059050().up(q));
  await withRunner((q) => new BillingGlobalOnly1758000077500().up(q));
  await withRunner((q) => new SeatsNext1758000079650().up(q));
  await withRunner((q) => new SeatsNext1758000079650().up(q)); // 再来一次：幂等
  for (const ws of ["ws_bm_a", "ws_bm_b"]) {
    const subs = await repo(E.BillingSubscriptions).find({ where: { workspaceId: ws } });
    assert.equal(subs.length, 1, `${ws} 一行订阅`);
    const s = subs[0];
    assert.equal(s.plan, "internal");
    assert.equal(s.status, "active");
    assert.equal(s.interval, "none");
    assert.equal(s.channel, "none");
    assert.equal(s.seats, 0);
    assert.equal(s.freeMailTrial, 0);
    assert.equal(typeof s.periodStart, "number");
    assert.ok(s.periodStart >= before - 1000, "periodStart = 迁移时间");
    assert.equal(s.periodEnd, null);
    const bals = await repo(E.CreditBalances).find({ where: { workspaceId: ws } });
    assert.equal(bals.length, 1, `${ws} 一行余额`);
    const b = bals[0];
    assert.equal(b.monthly, 0);
    assert.equal(b.included, 0);
    assert.equal(b.purchased, 0);
    assert.equal(b.usedThisPeriod, 0);
    assert.equal(b.version, 0);
    assert.equal(typeof b.periodEnd, "number");
    assert.ok(b.periodEnd > b.periodStart, "一个月周期");
    assert.equal(b.periodStart, s.periodStart);
  }
  const run = await repo(E.Runs).findOneByOrFail({ id: "run_bm_1" });
  assert.equal(run.cacheReadTokens, 0);
  assert.equal(run.cacheWriteTokens, 0);
  assert.equal(run.credits, 0);
  await repo(E.Runs).update({ id: "run_bm_1" }, { cacheReadTokens: 12, cacheWriteTokens: 3, credits: 9_007_199_254 });
  const run2 = await repo(E.Runs).findOneByOrFail({ id: "run_bm_1" });
  assert.equal(run2.credits, 9_007_199_254, "credits 是 BIGINT，读回 number");
  assert.equal(run2.cacheReadTokens, 12);
});

test("billing_subscriptions：每个工作空间一行（唯一）；保留字列 interval 能读写；大 JSON 列能存超过 64 KB", async () => {
  const r = repo(E.BillingSubscriptions);
  await r.insert(sub({ id: "bs_1", workspaceId: "ws_bm_c", interval: "year", subscriptionRef: "sub_123" }));
  await rejectsUnique(r.insert(sub({ id: "bs_2", workspaceId: "ws_bm_c" })), "同一工作空间第二行订阅");
  const big = JSON.stringify({ pad: "x".repeat(70_000) });
  await r.update({ id: "bs_1" }, { billingDetails: big, price: JSON.stringify({ currency: "JPY", base: 79_800, extraSeat: 4_980 }) });
  const row = await r.findOneByOrFail({ subscriptionRef: "sub_123" });
  assert.equal(row.interval, "year");
  assert.equal(row.billingDetails?.length, big.length);
  assert.equal(typeof row.periodEnd, "number");
  const byStatus = await r.createQueryBuilder("s").where("s.status = :st AND s.periodEnd < :t", { st: "active", t: t0 + 31 * 86_400_000 }).andWhere("s.interval = :i", { i: "year" }).getMany();
  assert.deepEqual(byStatus.map((x) => x.id), ["bs_1"], "保留字列名能出现在查询条件里");
});

test("credit_balances / credit_grants / credit_ledger：BIGINT 读回 number；条件更新按 version 乐观锁", async () => {
  const bal = repo(E.CreditBalances);
  await bal.insert({ workspaceId: "ws_bm_c", periodStart: t0, periodEnd: t0 + 1, monthly: 40_000_000, included: 40_000_000, purchased: 10_000_000_000, overdraftLimit: 4_000_000, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: t0 });
  const res = await bal.update({ workspaceId: "ws_bm_c", version: 0 }, { included: 39_998_700, usedThisPeriod: 1300, version: 1 });
  assert.equal(Number(res.affected), 1);
  const stale = await bal.update({ workspaceId: "ws_bm_c", version: 0 }, { included: 0, version: 1 });
  assert.equal(Number(stale.affected ?? 0), 0, "旧版本号更新不到");
  const b = await bal.findOneByOrFail({ workspaceId: "ws_bm_c" });
  assert.equal(b.purchased, 10_000_000_000);
  assert.equal(typeof b.included, "number");

  await repo(E.CreditGrants).insert({ id: "cg_1", workspaceId: "ws_bm_c", kind: "purchase", amount: 10_000_000, remaining: 10_000_000, expiresAt: t0 + 365 * 86_400_000, invoiceId: "inv_1", reason: null, by: "u_admin", createdAt: t0 });
  const g = await repo(E.CreditGrants).findOneByOrFail({ id: "cg_1" });
  assert.equal(g.by, "u_admin", "保留字列 by");
  assert.equal(g.remaining, 10_000_000);

  await repo(E.CreditLedger).insert({ id: "cl_1", workspaceId: "ws_bm_c", at: t0, delta: -1300, bucket: "included", reason: "usage", grantId: null, usageEventId: "ue_1", by: null, note: null, balanceAfter: 39_998_700 });
  const l = await repo(E.CreditLedger).findOneByOrFail({ id: "cl_1" });
  assert.equal(l.delta, -1300);
  assert.equal(l.balanceAfter, 39_998_700);
});

test("usage_events：tokens、分钟、成本（微美元）与毫积分都读回 number", async () => {
  await repo(E.UsageEvents).insert({ id: "ue_1", workspaceId: "ws_bm_c", at: t0, userId: "u_bm_a", source: "conversation", sourceRef: "sess_1", runId: "run_bm_1", agentId: "agent_1", kind: "model", providerId: "provider_kumi", model: "deepseek-flash", managed: 1, inputTokens: 1000, cacheReadTokens: 200, cacheWriteTokens: 0, outputTokens: 300, minutes: 0, costMicros: 666, credits: 174 });
  const e = await repo(E.UsageEvents).findOneByOrFail({ id: "ue_1" });
  assert.equal(e.costMicros, 666);
  assert.equal(e.credits, 174);
  assert.equal(e.managed, 1);
  assert.equal(e.at, t0);
});

test("model_prices（全局）：同一模型同一生效时间唯一", async () => {
  const p = { model: "deepseek-flash", tier: "economy", input: 300_000, cacheRead: 6_000, cacheWrite: 300_000, output: 1_200_000, createdAt: t0 };
  await repo(E.ModelPrices).insert({ ...p, id: "mp_1", effectiveFrom: t0 });
  await repo(E.ModelPrices).insert({ ...p, id: "mp_2", effectiveFrom: t0 + 1 });
  await rejectsUnique(repo(E.ModelPrices).insert({ ...p, id: "mp_3", effectiveFrom: t0 }), "同一模型同一生效时间");
  assert.equal((await repo(E.ModelPrices).findOneByOrFail({ id: "mp_2" })).output, 1_200_000);
});

test("billing_invoices：编号全局唯一；保留字列 number；hostedUrl 是长文本", async () => {
  const inv = (o: Record<string, unknown>) => ({
    workspaceId: "ws_bm_c", kind: "subscription", channel: "offline", status: "open", currency: "JPY", subtotal: 79_800, tax: 0, total: 79_800,
    lines: "[]", applies: "{}", reference: null, dueAt: t0 + 14 * 86_400_000, paidAt: null, channelRef: null, hostedUrl: null, taxInvoice: null, note: null,
    createdBy: "u_bm_a", createdAt: t0, updatedAt: t0, ...o,
  });
  await repo(E.BillingInvoices).insert(inv({ id: "inv_1", number: "KM-2610-AB12", reference: "KM-2610-AB12", hostedUrl: `https://invoice.stripe.com/${"a".repeat(600)}` }));
  await rejectsUnique(repo(E.BillingInvoices).insert(inv({ id: "inv_2", number: "KM-2610-AB12", workspaceId: "ws_other" })), "重复账单编号");
  const row = await repo(E.BillingInvoices).findOneByOrFail({ number: "KM-2610-AB12" });
  assert.equal(row.total, 79_800);
  assert.equal(row.hostedUrl?.length, 627);
  assert.equal(typeof row.dueAt, "number");
});

test("trial_claims：key 是主键（保留字列名），同一个键只能占一次", async () => {
  await repo(E.TrialClaims).insert({ key: "domain:acme.com", workspaceId: "ws_bm_a", userId: "u_bm_a", at: t0 });
  await rejectsUnique(repo(E.TrialClaims).insert({ key: "domain:acme.com", workspaceId: "ws_bm_b", userId: "u_bm_b", at: t0 }), "同一域名第二次试用");
  await repo(E.TrialClaims).insert({ key: `email:${"a".repeat(240)}@x.com`, workspaceId: "ws_bm_b", userId: "u_bm_b", at: t0 });
  assert.equal((await repo(E.TrialClaims).findOneByOrFail({ key: "domain:acme.com" })).workspaceId, "ws_bm_a");
});

test("billing_catalog（全局）：同一 kind + key + version 唯一；保留字列 key；data 能存超过 64 KB；users.emailVerifiedAt 读回 number", async () => {
  const row = (o: Record<string, unknown>) => ({ kind: "plan", key: "pro", version: "2026-12", status: "draft", data: "{}", note: null, createdBy: "u_admin", createdAt: t0, updatedAt: t0, activatedAt: null, ...o });
  await repo(E.BillingCatalog).insert(row({ id: "bc_1" }));
  await repo(E.BillingCatalog).insert(row({ id: "bc_2", kind: "pack", key: "pro" }));
  await rejectsUnique(repo(E.BillingCatalog).insert(row({ id: "bc_3" })), "同一版本两行");
  const big = JSON.stringify({ pad: "x".repeat(70_000) });
  const res = await repo(E.BillingCatalog).update({ id: "bc_1", status: "draft" }, { status: "active", activatedAt: t0 + 1, data: big });
  assert.equal(Number(res.affected), 1);
  const got = await repo(E.BillingCatalog).findOneByOrFail({ kind: "plan", key: "pro", status: "active" });
  assert.equal(got.data.length, big.length);
  assert.equal(got.activatedAt, t0 + 1);
  await repo(E.Users).update({ id: "u_bm_a" }, { emailVerifiedAt: t0 });
  assert.equal((await repo(E.Users).findOneByOrFail({ id: "u_bm_a" })).emailVerifiedAt, t0);
});

test("down 删掉 9 张表与 runs / users 的新列，再 up 能重建", async () => {
  await withRunner(async (q) => {
    await new Billing1758000050000().down(q);
    for (const t of BILLING_TABLES) assert.ok(!(await q.hasTable(t)), `down 后还在：${t}`);
  });
  for (const c of ["cacheReadTokens", "cacheWriteTokens", "credits"]) assert.ok(!(await hasColumn("runs", c)), `down 后 runs 还有 ${c}`);
  assert.ok(!(await hasColumn("users", "emailVerifiedAt")), "down 后 users 还有 emailVerifiedAt");
  await withRunner(async (q) => {
    await new Billing1758000050000().up(q);
    for (const t of BILLING_TABLES) assert.ok(await q.hasTable(t), `重建后缺：${t}`);
    await new UsageMeterKey1758000059050().up(q);
    await new BillingGlobalOnly1758000077500().up(q);
    await new SeatsNext1758000079650().up(q);
  });
  assert.equal(await repo(E.BillingSubscriptions).count({ where: { workspaceId: "ws_bm_a" } }), 1, "重建时已有工作空间又补了订阅");
  await repo(E.TrialClaims).insert({ key: "domain:acme.com", workspaceId: "ws_bm_a", userId: "u_bm_a", at: t0 });
  await rejectsUnique(repo(E.TrialClaims).insert({ key: "domain:acme.com", workspaceId: "ws_bm_b", userId: "u_bm_b", at: t0 }), "重建后的主键");
});
