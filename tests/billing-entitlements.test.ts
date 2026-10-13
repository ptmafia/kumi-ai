/**
 * 计费 B4 套餐与权益（计划 B4；设计 5.1–5.4、6.4、9.8）：权益按订阅读（版本 + 覆盖 + 30 秒缓存）、价目表（上架新版本 / 改内部套餐）、
 * 六处固定配额改成按套餐（应用、场景、评估、API Key、起草、数据配额）、席位与成员上限、统一 402、降级只拦新建、新建工作空间的套餐、状态接口。
 * 「内部」套餐的配额等于环境变量现值（不 402）。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { deleteRows, findRow, insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

let S: typeof import("../server/billing/subscriptions.ts");
let L: typeof import("../server/billing/limits.ts");
let C: typeof import("../server/billing/catalog.ts");
let store: typeof import("../server/store.ts");
let plans: typeof import("../shared/billing/plans.ts");

before(async () => {
  await setupTestDb("billing-entitlements");
  S = await import("../server/billing/subscriptions.ts");
  L = await import("../server/billing/limits.ts");
  C = await import("../server/billing/catalog.ts");
  store = await import("../server/store.ts");
  plans = await import("../shared/billing/plans.ts");
});
after(teardownTestDb);

let seq = 0;
const T0 = Date.now();
async function ws(plan?: PlanId, o: { version?: string; overrides?: object; seats?: number; channel?: string; status?: string } = {}): Promise<Context> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_ent_${n}`, userId: `u_ent_${n}` });
  if (plan) await setPlan(ctx.workspaceId, plan, o);
  return ctx;
}
async function setPlan(workspaceId: string, plan: PlanId, o: { version?: string; overrides?: object; seats?: number; channel?: string; status?: string } = {}) {
  await deleteRows("billing_subscriptions", { workspaceId });
  await insertRow("billing_subscriptions", {
    id: `bsub_${workspaceId}`, workspaceId, plan, planVersion: o.version ?? "2026-10", status: o.status ?? "active", interval: plan === "internal" || plan === "free" ? "none" : "month",
    currency: "CNY", region: "global", seats: o.seats ?? 0, price: null, overrides: o.overrides ? JSON.stringify(o.overrides) : null, periodStart: T0, periodEnd: null,
    trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: o.channel ?? "none", customerRef: null, subscriptionRef: null, paymentMethod: null,
    billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: T0, updatedAt: T0,
  });
  S.invalidateEntitlements(workspaceId);
}
const is402 = (code: string, feature?: string, extra?: (d: any) => void) => (e: any) => {
  assert.equal(e.status, 402, `${e.status} ${e.code}: ${e.message}`);
  assert.equal(e.code, code);
  if (feature) assert.equal(e.details?.feature, feature);
  extra?.(e.details);
  return true;
};
const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};
async function addMember(workspaceId: string, userId: string, role: string) {
  await seedUser(userId);
  await insertRow("memberships", { workspaceId, userId, role });
}
async function addApp(ctx: Context, n: number) {
  for (let i = 0; i < n; i++)
    await insertRow("assets", {
      id: `artifact_${ctx.workspaceId}_${i}`, workspaceId: ctx.workspaceId, kind: "app", locatorId: null, parentId: null, name: `app ${i}`, description: "",
      ownerId: ctx.userId, visibility: "private", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: ctx.userId, updatedBy: ctx.userId,
      createdAt: T0, updatedAt: T0, deletedAt: null,
    });
}

test("六种套餐的权益 = 目录；overrides 逐项覆盖", async () => {
  for (const p of ["free", "starter", "pro", "enterprise", "agency_client", "internal"] as PlanId[]) {
    const ctx = await ws(p);
    assert.deepEqual(await S.entitlements(ctx.workspaceId), plans.planDef(p).entitlements, p);
  }
  const ctx = await ws("pro", { overrides: { apps: 99, apiKeys: false } });
  const e = await S.entitlements(ctx.workspaceId);
  assert.equal(e.apps, 99);
  assert.equal(e.apiKeys, false);
  assert.equal(e.editorSeatsIncluded, 5, "没覆盖的照目录");
});

test("没有订阅行：非生产默认 internal；KUMI_BILLING_DEFAULT_PLAN=free 时按 free（不落库）", async () => {
  const ctx = await ws();
  assert.equal((await S.subscriptionOf(ctx.workspaceId)).plan, "internal");
  assert.deepEqual(await S.entitlements(ctx.workspaceId), plans.planDef("internal").entitlements);
  await withEnv({ KUMI_BILLING_DEFAULT_PLAN: "free" }, async () => {
    S.invalidateEntitlements(ctx.workspaceId);
    assert.equal((await S.entitlements(ctx.workspaceId)).apps, 2);
  });
  S.invalidateEntitlements(ctx.workspaceId);
  assert.equal(await findRow("billing_subscriptions", { workspaceId: ctx.workspaceId }), null);
});

test("缓存：30 秒内读旧值；invalidateEntitlements 后读新值；过了 30 秒自己过期", async () => {
  const ctx = await ws("pro");
  assert.equal((await S.entitlements(ctx.workspaceId)).apps, 20);
  await updateRows("billing_subscriptions", { workspaceId: ctx.workspaceId }, { plan: "free" });
  assert.equal((await S.entitlements(ctx.workspaceId)).apps, 20, "缓存里的旧值");
  S.invalidateEntitlements(ctx.workspaceId);
  assert.equal((await S.entitlements(ctx.workspaceId)).apps, 2);
  await updateRows("billing_subscriptions", { workspaceId: ctx.workspaceId }, { plan: "starter" });
  const realNow = Date.now;
  Date.now = () => realNow() + 31_000;
  try {
    assert.equal((await S.entitlements(ctx.workspaceId)).apps, 5, "过期后重读");
  } finally {
    Date.now = realNow;
  }
});

test("价目：上架新版本的专业版 → 新订阅读新版本、老订阅（2026-10）不变；改内部套餐清缓存后立即生效", async () => {
  assert.equal((await C.loadCatalog()).currentPlan.pro, "2026-10", "库里没有价目：代码默认");
  assert.deepEqual((await C.creditPacks("JPY")).map((p) => p.prices.JPY), [9_800, 88_000]);
  const old = await ws("pro");
  assert.equal((await S.entitlements(old.workspaceId)).apps, 20);
  const internal = await ws("internal");
  const free = await ws("free");
  assert.equal((await S.entitlements(internal.workspaceId)).apps, null);
  const base = { createdBy: "u_admin", createdAt: T0, updatedAt: T0, note: null };
  await insertRow("billing_catalog", { id: "cat_pro_1", kind: "plan", key: "pro", version: "2026-12", status: "active", activatedAt: T0, data: JSON.stringify({ entitlements: { apps: 30 } }), ...base });
  await insertRow("billing_catalog", { id: "cat_int_1", kind: "plan", key: "internal", version: "2026-11", status: "active", activatedAt: T0, data: JSON.stringify({ entitlements: { apps: 7 } }), ...base });
  await insertRow("billing_catalog", { id: "cat_free_1", kind: "plan", key: "free", version: "2026-11", status: "active", activatedAt: T0, data: JSON.stringify({ entitlements: { apps: 3 } }), ...base });
  assert.equal((await S.entitlements(internal.workspaceId)).apps, null, "价目缓存 30 秒内读旧值");
  C.invalidateCatalog();
  assert.equal((await C.planAt("pro")).version, "2026-12");
  assert.equal((await C.priceSnapshotFor("pro", "month", "CNY")).version, "2026-12");
  assert.deepEqual((await C.priceSnapshotFor("pro", "month", "CNY")).price, plans.planDef("pro").prices.CNY!.month);
  assert.equal((await C.priceSnapshotFor("enterprise", "month", "CNY")).price, null);
  assert.equal((await S.entitlements(old.workspaceId)).apps, 20, "老订阅锁在 2026-10");
  const fresh = await ws("pro", { version: "2026-12" });
  assert.equal((await S.entitlements(fresh.workspaceId)).apps, 30);
  assert.equal((await S.entitlements(internal.workspaceId)).apps, 7, "internal 不锁版本：立即按新配额");
  assert.equal((await S.entitlements(free.workspaceId)).apps, 3, "free 不锁版本");
  // 收尾：删掉价目，别影响后面的用例
  for (const id of ["cat_pro_1", "cat_int_1", "cat_free_1"]) await deleteRows("billing_catalog", { id });
  C.invalidateCatalog();
});

test("应用：免费版第 3 个应用 402（新建与发布前的检查）；internal 不限", async () => {
  const ctx = await ws("free");
  await addApp(ctx, 2);
  await assert.rejects(store.addResource(ctx, "artifact", "第三个", { format: "app", content: "" }), is402("plan_required", "apps", (d) => {
    assert.equal(d.limit, 2);
    assert.equal(d.used, 2);
    assert.equal(d.current, "free");
    assert.equal(d.plan, "starter");
  }));
  const { planAppPublish } = await import("../server/engine/cloudflare-publish.ts");
  await assert.rejects(planAppPublish(ctx, "third-app", {}), is402("plan_required", "apps"));
  const inner = await ws("internal");
  await addApp(inner, 30);
  assert.equal((await planAppPublish(inner, "another-app", {})).mode, "create");
});

test("应用：免费版应用数满了，进入「做应用」搭建（新建入口、start_build）就 402；改已有应用不拦", async () => {
  const ctx = await ws("free");
  await addApp(ctx, 2);
  const BM = await import("../server/engine/build-modes.ts");
  await assert.rejects(BM.startBuild(ctx, "session_none", "app"), is402("plan_required", "apps"));
  await assert.rejects(BM.startBuild(ctx, "session_none", "app", { name: "周报收集" }), is402("plan_required", "apps"));
  // 改已有应用（target.id）：不是新建，不查应用数（之后的前置条件照常检查）
  await assert.rejects(BM.startBuild(ctx, "session_none", "app", { id: `artifact_${ctx.workspaceId}_0` }), (e: any) => e.status !== 402);
});

test("402 的提示写套餐名与上限，套餐名按语言翻译", async () => {
  const ctx = await ws("free");
  const e: any = await L.planLimitError(ctx.workspaceId, "apps", { limit: 2, used: 2 });
  assert.equal(e.message, "免费版最多 2 个应用：现有的照常使用，要新建请升级套餐");
  assert.match(e.localized("en"), /Free/);
  assert.match(e.localized("en"), /2/);
  assert.match(e.localized("ja"), /フリー/);
});

test("场景本体：免费版第 2 个场景 402", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const ctx = await ws("free");
  await createScenario(ctx, { name: "大促", slug: "promo" });
  await assert.rejects(createScenario(ctx, { name: "复盘", slug: "review" }), is402("plan_required", "ontologyScenarios", (d) => assert.equal(d.limit, 1)));
  const inner = await ws("internal");
  await createScenario(inner, { name: "大促", slug: "promo" });
  await createScenario(inner, { name: "复盘", slug: "review" });
});

test("评估：免费版发起评估、打开自动评估 402", async () => {
  const E = await import("../server/evals/service.ts");
  const ctx = await ws("free");
  await assert.rejects(E.createEvalRun(ctx, { kind: "dataset", agentId: "agent_x", setId: "set_x" }), is402("plan_required", "evals", (d) => assert.equal(d.plan, "starter")));
  await assert.rejects(E.savePolicy(ctx, "agent_x", { enabled: true, samplePercent: 20 }), is402("plan_required", "evals"));
});

test("API Key：免费版、入门版 402；专业版可以建", async () => {
  for (const p of ["free", "starter"] as PlanId[]) {
    const ctx = await ws(p);
    await assert.rejects(store.createApiKey(ctx, "k", "member", [], null), is402("plan_required", "apiKeys", (d) => assert.equal(d.plan, "pro")));
  }
  const ctx = await ws("pro");
  assert.ok((await store.createApiKey(ctx, "k", "member", [], null)).key);
});

test("起草：免费版当天第 21 次 402（按 usage_events 计数）；internal 不按套餐计", async () => {
  const D = await import("../server/engine/agent-draft.ts");
  const provider = async () => ({ id: "prov_missing", name: "x", kind: "provider", data: { protocol: "openai", model: "m" } }) as any;
  const events = async (workspaceId: string, n: number, at = Date.now()) => {
    for (let i = 0; i < n; i++)
      await insertRow("usage_events", {
        id: `ue_${workspaceId}_${i}_${at}`, workspaceId, at, userId: "u", source: "draft", sourceRef: null, runId: null, agentId: null, kind: "model", providerId: null, model: "m",
        managed: 0, inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, minutes: 0, costMicros: 0, credits: 0,
      });
  };
  const ctx = await ws("free");
  await events(ctx.workspaceId, 5, Date.now() - 25 * 3600_000); // 昨天的不算
  await events(ctx.workspaceId, 20);
  D.resetDraftLimits();
  await assert.rejects(D.draftAgent(ctx, { description: "写一个周报助手" }, "zh", { provider }), is402("plan_required", "draftsPerDay", (d) => {
    assert.equal(d.limit, 20);
    assert.equal(d.used, 20);
  }));
  const inner = await ws("internal");
  await events(inner.workspaceId, 25);
  D.resetDraftLimits();
  await assert.rejects(D.draftAgent(inner, { description: "写一个周报助手" }, "zh", { provider }), (e: any) => e.status !== 402);
  const ok = await ws("free");
  await events(ok.workspaceId, 19);
  D.resetDraftLimits();
  await assert.rejects(D.draftAgent(ok, { description: "写一个周报助手" }, "zh", { provider }), (e: any) => e.status !== 402, "第 20 次放行（之后因为没有连接失败）");
});

test("成员：免费版第 6 位成员 / 查看者 402；所有者不算", async () => {
  const I = await import("../server/invites.ts");
  const ctx = await ws("free");
  for (let i = 0; i < 4; i++) await addMember(ctx.workspaceId, `u_m_${ctx.workspaceId}_${i}`, i % 2 ? "member" : "viewer");
  await I.createInvite(ctx, { email: `fifth_${ctx.workspaceId}@example.com`, role: "member" });
  await assert.rejects(I.createInvite(ctx, { email: `sixth_${ctx.workspaceId}@example.com`, role: "viewer" }), is402("plan_required", "membersMax", (d) => {
    assert.equal(d.limit, 5);
    assert.equal(d.used, 5);
  }));
  // 同一个邮箱重新邀请（旧邀请会作废）不多占名额
  await I.createInvite(ctx, { email: `fifth_${ctx.workspaceId}@example.com`, role: "viewer" });
});

test("编辑者：免费版第 2 位编辑者 402 plan_required（改角色、邀请）", async () => {
  const I = await import("../server/invites.ts");
  const M = await import("../server/members.ts");
  const ctx = await ws("free");
  await addMember(ctx.workspaceId, `u_e_${ctx.workspaceId}`, "member");
  await assert.rejects(M.changeMemberRole(ctx, `u_e_${ctx.workspaceId}`, "editor"), is402("plan_required", "editorSeatsIncluded", (d) => assert.equal(d.limit, 1)));
  await assert.rejects(I.createInvite(ctx, { email: `ed_${ctx.workspaceId}@example.com`, role: "editor" }), is402("plan_required", "editorSeatsIncluded"));
  // 降为查看者不受席位限制
  assert.equal((await M.changeMemberRole(ctx, `u_e_${ctx.workspaceId}`, "viewer")).role, "viewer");
});

test("席位：付费套餐超出已购席位 402 seat_required；Stripe 订阅 previewable，线下付款不能自助加", async () => {
  const I = await import("../server/invites.ts");
  const ctx = await ws("starter", { seats: 2, channel: "stripe" });
  await addMember(ctx.workspaceId, `u_s_${ctx.workspaceId}`, "editor");
  await assert.rejects(I.createInvite(ctx, { email: `s3_${ctx.workspaceId}@example.com`, role: "editor" }), is402("seat_required", "editorSeatsIncluded", (d) => {
    assert.equal(d.previewable, true);
    assert.equal(d.limit, 2);
    assert.equal(d.used, 2);
  }));
  await setPlan(ctx.workspaceId, "starter", { seats: 2, channel: "offline" });
  await assert.rejects(I.createInvite(ctx, { email: `s3_${ctx.workspaceId}@example.com`, role: "editor" }), is402("seat_required", undefined, (d) => assert.equal(d.previewable, false)));
  // 已购 3 个席位：可以邀请第 3 位
  await setPlan(ctx.workspaceId, "starter", { seats: 3, channel: "stripe" });
  await I.createInvite(ctx, { email: `s3_${ctx.workspaceId}@example.com`, role: "editor" });
  // 待接受的编辑者邀请占席位
  await assert.rejects(I.createInvite(ctx, { email: `s4_${ctx.workspaceId}@example.com`, role: "editor" }), is402("seat_required"));
});

test("接受邀请：邀请后降级、席位不够 → 402；套餐够时照常加入", async () => {
  const I = await import("../server/invites.ts");
  const ctx = await ws("pro");
  const { token } = await I.createInvite(ctx, { email: `late_${ctx.workspaceId}@example.com`, role: "editor" });
  await setPlan(ctx.workspaceId, "free");
  await seedUser(`u_late_${ctx.workspaceId}`, `late_${ctx.workspaceId}@example.com`);
  await assert.rejects(I.acceptInvite(token, { userId: `u_late_${ctx.workspaceId}` }), is402("plan_required", "editorSeatsIncluded"));
  await setPlan(ctx.workspaceId, "pro");
  assert.equal((await I.acceptInvite(token, { userId: `u_late_${ctx.workspaceId}` })).workspaceId, ctx.workspaceId);
});

test("数据配额：套餐值比环境变量小 → 402；internal = 环境变量现值（413 照旧）", async () => {
  const Q = await import("../server/ontology/quota.ts");
  const Tb = await import("../server/engine/tables/store.ts");
  const free = await ws("free");
  assert.equal(await Q.maxObjects(free.workspaceId), 50_000);
  assert.equal(await Q.maxLinks(free.workspaceId), 100_000);
  assert.equal(await Tb.maxRows(free.workspaceId), 10_000);
  assert.equal(await Tb.totalMax(free.workspaceId), 5 * 1024 * 1024);
  const inner = await ws("internal");
  assert.equal(await Q.maxObjects(inner.workspaceId), 2_000_000);
  assert.equal(await Tb.maxRows(inner.workspaceId), 50_000);
  await withEnv({ ONTOLOGY_MAX_OBJECTS: "30000", APP_TABLE_MAX_ROWS: "300" }, async () => {
    assert.equal(await Q.maxObjects(inner.workspaceId), 30_000);
    assert.equal(await Q.maxObjects(free.workspaceId), 30_000, "环境变量是全局上限");
    assert.equal(await Tb.maxRows(free.workspaceId), 300);
  });
  const tiny = await ws("starter", { overrides: { ontologyMaxObjects: 0, ontologyMaxLinks: 0 } });
  await assert.rejects(Q.checkObjectQuota(tiny.workspaceId), is402("plan_required", "ontologyMaxObjects"));
  await assert.rejects(Q.checkLinkQuota(tiny.workspaceId), is402("plan_required", "ontologyMaxLinks"));
  await withEnv({ ONTOLOGY_MAX_OBJECTS: "1" }, async () => {
    await assert.rejects(Q.checkObjectQuota(inner.workspaceId, 2), (e: any) => e.status === 413 && e.code === "quota_exceeded");
  });
});

test("降级后已有资源照常读写，只拦新建；超出配额列出来", async () => {
  const { createScenario, listOntologies } = await import("../server/ontology/defs.ts");
  const ctx = await ws("pro");
  await createScenario(ctx, { name: "一", slug: "one" });
  await createScenario(ctx, { name: "二", slug: "two" });
  await addApp(ctx, 3);
  const { record } = await store.createApiKey(ctx, "k", "member", [], null);
  await addMember(ctx.workspaceId, `u_d_${ctx.workspaceId}`, "editor");
  for (let i = 0; i < 6; i++) await addMember(ctx.workspaceId, `u_dm_${ctx.workspaceId}_${i}`, "member");
  await setPlan(ctx.workspaceId, "free");
  assert.equal((await listOntologies(ctx)).scenarios.length, 2, "已有场景照常读");
  assert.equal((await store.apiKeys(ctx))[0].id, record.id, "已有 API Key 照常列出");
  await store.revokeApiKey(ctx, record.id);
  await assert.rejects(createScenario(ctx, { name: "三", slug: "three" }), is402("plan_required", "ontologyScenarios"));
  const over = await L.overQuota(ctx.workspaceId);
  assert.deepEqual(
    over.map((o) => [o.key, o.used, o.limit]),
    [
      ["apps", 3, 2],
      ["ontologyScenarios", 2, 1],
      ["editorSeatsIncluded", 2, 1],
      ["membersMax", 6, 5],
    ],
  );
  assert.deepEqual(await L.overQuota((await ws("internal")).workspaceId), []);
});

test("新建工作空间：默认套餐建订阅与余额；o.plan = internal 只对平台管理员生效", async () => {
  const { createWorkspace } = await import("../server/seed.ts");
  await seedUser("u_new_ws", "new@example.com");
  await seedUser("u_new_admin", "boss@example.com");
  await withEnv({ KUMI_BILLING_DEFAULT_PLAN: "free", PLATFORM_ADMIN_USER_IDS: "u_new_admin" }, async () => {
    const a = await createWorkspace("u_new_ws", "A", "zh", false, { plan: "internal" });
    const sa = await findRow("billing_subscriptions", { workspaceId: a.id });
    assert.equal(sa.plan, "free", "非平台管理员传 internal 被忽略");
    assert.equal(sa.planVersion, "2026-10");
    assert.equal(Number(sa.seats), 1);
    const ba = await findRow("credit_balances", { workspaceId: a.id });
    assert.equal(Number(ba.monthly), 500_000);
    assert.equal(Number(ba.included), 500_000);
    assert.equal(Number(ba.overdraftLimit), 200_000);
    const b = await createWorkspace("u_new_admin", "B", "ja", false, { plan: "internal" });
    const sb = await findRow("billing_subscriptions", { workspaceId: b.id });
    assert.equal(sb.plan, "internal");
    assert.equal(sb.currency, "JPY");
    assert.equal(Number((await findRow("credit_balances", { workspaceId: b.id })).monthly), 0);
  });
  // 没设置（非生产）→ internal
  const c = await createWorkspace("u_new_ws", "C", "en", false);
  assert.equal((await findRow("billing_subscriptions", { workspaceId: c.id })).plan, "internal");
});

test("状态（账号菜单那一行）：套餐、状态、试用到期、可用积分；internal 不限额度为 null", async () => {
  const free = await ws("free");
  // 周期还没过（B3 起读余额会顺带结转：过了期的周期会按套餐重发）
  await insertRow("credit_balances", { workspaceId: free.workspaceId, periodStart: T0, periodEnd: Date.now() + 20 * 86_400_000, monthly: 500_000, included: 120_400, purchased: 1_000, overdraftLimit: 200_000, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: T0 });
  assert.deepEqual(await L.billingStatus(free), { plan: "free", status: "active", trialEndsAt: null, available: 122 });
  const inner = await ws("internal");
  assert.deepEqual(await L.billingStatus({ ...inner, role: "viewer" }), { plan: "internal", status: "active", trialEndsAt: null, available: null });
});

test("HTTP：GET /api/billing/status 所有角色可读；402 带 code 与 details，提示按语言；POST /workspaces 的 plan 只对平台管理员生效", async () => {
  const { createServer } = await import("node:http");
  const { handleApi } = await import("../server/api.ts");
  const app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (app.address() as any).port;
  try {
    const ctx = await ws("free");
    const viewer = `u_view_${ctx.workspaceId}`;
    await addMember(ctx.workspaceId, viewer, "viewer");
    const cookies = new Map<string, string>();
    const cookieOf = async (userId: string) => {
      if (!cookies.has(userId)) {
        await insertRow("auth_sessions", { token: store.sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
        cookies.set(userId, `kumi_session=tok_${userId}`);
      }
      return cookies.get(userId)!;
    };
    const call = async (userId: string, path: string, method = "GET", body?: unknown, lang = "zh") => {
      const r = await fetch(base + "/api" + path, {
        method,
        headers: { "content-type": "application/json", origin: base, "x-workspace-id": ctx.workspaceId, cookie: await cookieOf(userId), "accept-language": lang },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, body: await r.json() };
    };
    const st = await call(viewer, "/billing/status");
    assert.equal(st.status, 200);
    // 没有余额行的工作空间：B3 读余额时按套餐建一行（免费版 500 积分）
    assert.deepEqual(st.body, { plan: "free", status: "active", trialEndsAt: null, available: 500 });
    const k = await call(ctx.userId, "/api-keys", "POST", { name: "k", role: "member", agentIds: [] }, "en");
    assert.equal(k.status, 402);
    assert.equal(k.body.code, "plan_required");
    assert.deepEqual(k.body.details, { feature: "apiKeys", plan: "pro", current: "free" });
    assert.match(k.body.error, /^The Free plan/);
    const w = await call(ctx.userId, "/workspaces", "POST", { name: "新空间", plan: "internal" });
    assert.equal(w.status, 201);
    await withEnv({ KUMI_BILLING_DEFAULT_PLAN: "free" }, async () => {
      const w2 = await call(ctx.userId, "/workspaces", "POST", { name: "新空间 2", plan: "internal" });
      assert.equal((await findRow("billing_subscriptions", { workspaceId: w2.body.id })).plan, "free");
      await withEnv({ PLATFORM_ADMIN_USER_IDS: ctx.userId }, async () => {
        const w3 = await call(ctx.userId, "/workspaces", "POST", { name: "新空间 3", plan: "internal" });
        assert.equal((await findRow("billing_subscriptions", { workspaceId: w3.body.id })).plan, "internal");
      });
    });
  } finally {
    app.closeAllConnections();
    app.close();
  }
});
