/**
 * pi-durable R5：运行外的模型调用（meteredStream）底层换成工作空间的 1.1 Models（server/engine/models.ts 的 workspaceModels）。
 *   - 计量只由 provider 层记：一次调用登记一个一次性的 provider sessionId，一次请求一行，不重复；调用结束后登记清掉；
 *   - Kumi 模型：provider 层记积分并扣减；余额为 0 时 provider 层的积分闸拦下（不发请求、stopReason error、不记账）；
 *   - 自带 Key 的连接：正常返回、credits 0；
 *   - 不在工作空间 Models 里的连接（没落库）走旧路径，照样记一行。
 * 上游是本地脚本化的假模型，不调真实模型。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { countRows, findRow, findRows, setupTestDb, stopInflightRuns, teardownTestDb, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("durable-metered-stream");
const model = await startScriptedModel();
const { _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog.ts");
_setUpstreamBaseUrlForTests("deepseek", model.base);
process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-test-platform-deepseek-r5";
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  await teardownTestDb();
});

const meter = await import("../server/billing/meter.ts");
const S = await import("../server/billing/subscriptions.ts");
const { modelFor } = await import("../server/runtime.ts");
const { workspaceModels } = await import("../server/engine/models.ts");
const { MANAGED_MODELS } = await import("../shared/billing/models.ts");
const { creditsMilliFromCost } = await import("../shared/billing/credits.ts");
await meter.syncModelPrices();

const FLASH = MANAGED_MODELS.find((m) => m.id === "deepseek-flash")!;
const UP = FLASH.upstreamModel;
const owner = (await app.request("/bootstrap")).body.user as { id: string };
const kumi = ((await app.request("/bootstrap")).body.resources as any[]).find((r) => r.kind === "provider" && r.data?.protocol === "kumi");
assert.ok(kumi, "工作空间有 Kumi 模型连接");
const byok = (await app.request("/resources", "POST", { kind: "provider", name: "自带 Key", data: { protocol: "openai", baseUrl: model.base, model: UP, contextWindow: 32000, maxRetries: 0 }, secret: "k-real" })).body;
assert.ok(byok.id);

model.setScript(UP, () => ({ text: "季度复盘", usage: 1000, outputTokens: 5, cacheRead: 7 }));

await updateRows("billing_subscriptions", { workspaceId: app.workspace }, { plan: "pro", planVersion: "2026-10", status: "active", pastDueSince: null });
S.invalidateEntitlements(app.workspace);
async function setBalance(included: number) {
  const now = Date.now();
  await updateRows("credit_balances", { workspaceId: app.workspace }, { periodStart: now - 86_400_000, periodEnd: now + 20 * 86_400_000, monthly: 500_000, included, purchased: 0, overdraftLimit: 200_000, usedThisPeriod: 0, notified: "{}", pausedAt: null, pausedReason: null });
}

const ws = await workspaceModels(app.workspace);
/** 记下 meteredStream 在 provider 层登记的一次性 sessionId */
const registered: { sid: string; params: any }[] = [];
const origSet = ws.params.set.bind(ws.params);
ws.params.set = (sid: string, params: any) => {
  registered.push({ sid, params });
  origSet(sid, params);
};

const context = { systemPrompt: "起一个标题", messages: [{ role: "user" as const, content: "帮我做季度复盘", timestamp: Date.now() }] };
const call = (provider: any, modelId: string, ref: string, options: Record<string, unknown> = {}) =>
  meter.meteredStream(provider, { workspaceId: app.workspace, userId: owner.id, source: "title", sourceRef: ref })(modelFor(provider, modelId, 64) as any, context as any, { maxTokens: 64, maxRetries: 0, ...options } as any).result();

test("自带 Key 的连接：经工作空间 Models 发请求，provider 层记一行（不重复）、credits 0；登记用完即清", async () => {
  const before = await countRows("usage_events", {});
  const reqs = model.bodies.length;
  registered.length = 0;
  const r = await call(byok, "", "ref_byok", { apiKey: "k-real" });
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal(model.bodies.length - reqs, 1);
  assert.equal(registered.length, 1, "登记了一个一次性的 provider sessionId");
  assert.equal(registered[0].params.meter.source, "title");
  assert.equal(ws.params.get(registered[0].sid), undefined, "result() 之后登记已清掉");
  await meter.meterIdle();
  assert.equal((await countRows("usage_events", {})) - before, 1, "一次请求只记一行");
  const rows = await findRows<any>("usage_events", { sourceRef: "ref_byok" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].providerId, byok.id);
  assert.equal(rows[0].model, UP);
  assert.equal(Number(rows[0].managed), 0);
  assert.equal(Number(rows[0].credits), 0);
  assert.equal(Number(rows[0].cacheReadTokens), 7);
  assert.equal(rows[0].runId, null);
});

test("Kumi 模型：provider 层记积分并扣减（一行）；余额为 0 时 provider 层积分闸拦下，不发请求、不记账", async () => {
  await setBalance(500_000);
  const reqs = model.bodies.length;
  registered.length = 0;
  const r = await call(kumi, FLASH.id, "ref_kumi");
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal(model.bodies.length - reqs, 1);
  assert.equal(model.bodies.at(-1).model, UP, "Kumi 模型按目录换成上游模型名");
  assert.equal(registered.length, 1);
  await meter.meterIdle();
  const rows = await findRows<any>("usage_events", { sourceRef: "ref_kumi" });
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].providerId, kumi.id);
  assert.equal(rows[0].model, FLASH.id);
  assert.equal(Number(rows[0].managed), 1);
  const expected = creditsMilliFromCost(meter.costMicros(FLASH.id, { input: Number(rows[0].inputTokens), output: 5, cacheRead: 7, cacheWrite: 0 }, Number(rows[0].at)));
  assert.ok(expected > 0);
  assert.equal(Number(rows[0].credits), expected);
  const bal = await findRow<any>("credit_balances", { workspaceId: app.workspace });
  assert.equal(Number(bal.included), 500_000 - expected, "扣减挂在同一事务里");

  // 余额 0：直接调 meteredStream（绕过调用方的 canStartWithProvider），provider 层的闸也会拦
  await setBalance(0);
  const reqs2 = model.bodies.length;
  const n = await countRows("usage_events", {});
  const denied = await call(kumi, FLASH.id, "ref_kumi_out");
  assert.equal(denied.stopReason, "error");
  assert.ok(denied.errorMessage, "带积分闸的文案");
  assert.equal(model.bodies.length, reqs2, "没发请求");
  await meter.meterIdle();
  assert.equal(await countRows("usage_events", {}), n);
  await setBalance(500_000);
});

test("不在工作空间 Models 里的连接（没落库）走旧路径，照样记一行", async () => {
  const ghost = { id: "prov_ghost_r5", kind: "provider", name: "临时", data: { protocol: "openai", baseUrl: model.base, model: UP, contextWindow: 32000 } } as any;
  registered.length = 0;
  const r = await call(ghost, "", "ref_ghost", { apiKey: "k" });
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal(registered.length, 0);
  await meter.meterIdle();
  const rows = await findRows<any>("usage_events", { sourceRef: "ref_ghost" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].providerId, "prov_ghost_r5");
});
