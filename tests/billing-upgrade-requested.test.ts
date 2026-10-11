/**
 * 计费 B7「已通知所有者」的服务端一半（设计 5.4）：非所有者被计费 402 拦下 → 每位所有者一条 billing 通知（event = upgrade_requested，
 * reason = 402 的 code，feature = 哪项权益）；同一原因 24 小时内不再发（换人触发也不发）；换一个原因照发；所有者自己、API Key 不发。
 * 走真实 HTTP（统一错误处理里挂的钩子）。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { findRows, insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";

let app: Server;
let base = "";
let R: typeof import("../server/billing/upgrade-requests.ts");
const WS = "ws_upreq";
const T0 = Date.now();

before(async () => {
  await setupTestDb("billing-upgrade-requested");
  const { handleApi } = await import("../server/api.ts");
  R = await import("../server/billing/upgrade-requests.ts");
  const { sha } = await import("../server/store.ts");
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  await seedWorkspace({ workspaceId: WS, userId: "u_up_owner" });
  for (const [u, role] of [["u_up_owner2", "owner"], ["u_up_ed1", "editor"], ["u_up_ed2", "editor"]] as const) {
    await seedUser(u);
    await insertRow("memberships", { workspaceId: WS, userId: u, role });
  }
  for (const u of ["u_up_owner", "u_up_owner2", "u_up_ed1", "u_up_ed2"]) await insertRow("auth_sessions", { token: sha(`tok_${u}`), userId: u, expiresAt: Date.now() + 3600_000 });
  // 免费版：不含评估 → 发起评估 402 plan_required（feature = evals）
  await insertRow("billing_subscriptions", {
    id: "bsub_upreq", workspaceId: WS, plan: "free", planVersion: "2026-10", status: "active", interval: "none", currency: "CNY", region: "global", seats: 0,
    price: null, overrides: null, periodStart: T0, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: "none",
    customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: T0, updatedAt: T0,
  });
});
after(async () => {
  await new Promise<void>((r) => app.close(() => r()));
  await teardownTestDb();
});

async function startEval(user: string) {
  const r = await fetch(base + "/api/evals/runs", {
    method: "POST",
    headers: { cookie: `kumi_session=tok_${user}`, "x-workspace-id": WS, "content-type": "application/json", origin: base },
    body: JSON.stringify({ kind: "records", agentId: "agent_none" }),
  });
  return { status: r.status, body: (await r.json()) as { code?: string; details?: { feature?: string } } };
}
const requests = async (owner: string) =>
  (await findRows("notifications", { workspaceId: WS, userId: owner, kind: "billing" })).map((n: any) => ({ ...n, data: JSON.parse(n.data) })).filter((n) => n.data.event === "upgrade_requested");

test("成员被 402 拦下 → 每位所有者一条通知（谁、什么原因、哪项权益）", async () => {
  const r = await startEval("u_up_ed1");
  assert.equal(r.status, 402);
  assert.equal(r.body.code, "plan_required");
  assert.equal(r.body.details?.feature, "evals");
  for (const owner of ["u_up_owner", "u_up_owner2"]) {
    const got = await requests(owner);
    assert.equal(got.length, 1, owner);
    assert.equal(got[0].actorId, "u_up_ed1");
    assert.deepEqual(got[0].data, { event: "upgrade_requested", reason: "plan_required", feature: "evals" });
  }
});

test("24 小时内同一原因再触发（同一人或换人）不再发", async () => {
  assert.equal((await startEval("u_up_ed1")).status, 402);
  assert.equal((await startEval("u_up_ed2")).status, 402);
  assert.equal((await requests("u_up_owner")).length, 1);
  assert.equal((await requests("u_up_owner2")).length, 1);
});

test("所有者已读也算：24 小时内不重复", async () => {
  await updateRows("notifications", { workspaceId: WS, kind: "billing" }, { readAt: Date.now() });
  assert.equal((await startEval("u_up_ed2")).status, 402);
  assert.equal((await requests("u_up_owner")).length, 1);
});

test("所有者自己被拦不发（界面弹升级对话框）", async () => {
  assert.equal((await startEval("u_up_owner")).status, 402);
  assert.equal((await requests("u_up_owner2")).length, 1);
});

test("超过 24 小时再触发 → 再发一条", async () => {
  await updateRows("notifications", { workspaceId: WS, kind: "billing" }, { createdAt: Date.now() - R.UPGRADE_REQUEST_WINDOW_MS - 60_000 });
  assert.equal((await startEval("u_up_ed2")).status, 402);
  const got = await requests("u_up_owner");
  assert.equal(got.length, 2);
  assert.ok(got.some((n) => n.actorId === "u_up_ed2"));
});

test("换一个原因照发；API Key 与所有者不发；并发两次只发一次", async () => {
  const ctx = { workspaceId: WS, userId: "u_up_ed1", role: "editor" as const };
  const [a, b] = await Promise.all([R.requestUpgradeFromOwners(ctx, { code: "credits_exhausted" }), R.requestUpgradeFromOwners(ctx, { code: "credits_exhausted" })]);
  assert.equal(a + b, 2, "两位所有者各一条，并发的第二次不发");
  assert.equal(await R.requestUpgradeFromOwners(ctx, { code: "credits_exhausted" }), 0);
  assert.equal(await R.requestUpgradeFromOwners({ ...ctx, apiKeyId: "key_1" }, { code: "models_paused" }), 0);
  assert.equal(await R.requestUpgradeFromOwners({ ...ctx, role: "owner" }, { code: "models_paused" }), 0);
  const got = (await requests("u_up_owner")).filter((n) => n.data.reason === "credits_exhausted");
  assert.equal(got.length, 1);
  assert.equal(got[0].data.feature, undefined);
});

test("升级对话框切换币种：GET /billing?currency=JPY 按日元给价格；不在可选范围的忽略；salesEmail 来自 BILLING_SALES_EMAIL", async () => {
  delete process.env.KUMI_REGION;
  process.env.BILLING_SALES_EMAIL = "sales@example.com";
  const get = async (q: string) =>
    (await (await fetch(base + "/api/billing" + q, { headers: { cookie: "kumi_session=tok_u_up_owner", "x-workspace-id": WS, origin: base } })).json()) as {
      currency: string;
      currencies: string[];
      plans: { id: string; prices: { month?: { base: number } } }[];
      salesEmail: string | null;
    };
  try {
    const jpy = await get("?currency=JPY");
    assert.deepEqual(jpy.currencies, ["USD", "JPY"]);
    assert.equal(jpy.currency, "JPY");
    assert.equal(jpy.plans.find((p) => p.id === "starter")?.prices.month?.base, 24_800);
    assert.equal(jpy.salesEmail, "sales@example.com");
    const usd = await get("?currency=USD");
    assert.equal(usd.plans.find((p) => p.id === "starter")?.prices.month?.base, 15_900);
    assert.notEqual((await get("?currency=CNY")).currency, "CNY", "global 不能选人民币");
  } finally {
    delete process.env.BILLING_SALES_EMAIL;
  }
});
