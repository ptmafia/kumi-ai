/**
 * C 成熟连接 Task 4（设计 §1.3、§2.5）：长尾——不算错、说得出修法。
 *   - Shopify GraphQL 限流 / 没权限是 HTTP 200 + errors、没有记录：以前当成空页，订单数算成 0；现在限流退避重试、没权限写出缺哪个 scope；
 *     有记录又带 errors（例如受保护的客户字段）照常出数；
 *   - 平台错误 → 具体修法（platformFix）：Google Ads（developer token、经理账号、没启用 API）、GA4（没权限、没启用、编号不对）、Shopify（402 / 404 / 401）、
 *     Meta（令牌失效 190 在实时取数里也认、API 版本下线 2635）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import { platformFix, accountCheckError } from "../shared/ontology/platform-errors.ts";
import { msg } from "../shared/i18n/index.ts";

const gadsFailure = (status: number, code: Record<string, string>, message = "x", grpc = "PERMISSION_DENIED") => ({
  error: { code: status, message: "The caller does not have permission", status: grpc, details: [{ "@type": "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure", errors: [{ errorCode: code, message }], requestId: "r1" }] },
});
const disabled = (api: string) => ({
  error: { code: 403, message: `${api} has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/x/overview?project=123 then retry.`, status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED" }] },
});

test("platformFix：Google Ads 的几种开通问题各有修法", () => {
  const f = (b: unknown, s = 403) => platformFix("google_ads", s, b);
  assert.equal(f(gadsFailure(403, { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" }))?.key, msg("Google Ads 的 developer token 只有测试权限，只能读测试账号：在 Google Ads 经理账号的「工具 → API 中心」申请基本权限（Basic access），批下来后不用改任何设置"));
  assert.equal(f(gadsFailure(403, { authorizationError: "DEVELOPER_TOKEN_PROHIBITED" }))?.kind, "setup");
  assert.equal(f(gadsFailure(401, { authenticationError: "DEVELOPER_TOKEN_INVALID" }), 401)?.key, msg("Google Ads 不认这个 developer token：在 API 中心重新复制一份，填到集成「额外请求头」的 developer-token 里"));
  assert.equal(f(gadsFailure(403, { authorizationError: "USER_PERMISSION_DENIED" }))?.key, msg("授权的 Google 账号不能直接访问这个客户账号：经理账号代管时，在集成「额外请求头」的 login-customer-id 里填经理账号的 10 位编号；或者用能直接访问它的账号重新授权"));
  assert.equal(f(gadsFailure(400, { queryError: "REQUESTED_METRICS_FOR_MANAGER" }, "x", "INVALID_ARGUMENT"), 400)?.kind, "not_found");
  assert.equal(f(gadsFailure(403, { authenticationError: "NOT_ADS_USER" }))?.kind, "auth");
  const d = f(disabled("Google Ads API"));
  assert.equal(d?.key, msg("Google Cloud 项目里还没启用 {api}：到 Cloud Console「API 和服务 → 库」里启用它（几分钟后生效），再试一次"));
  assert.deepEqual(d?.params, { api: "Google Ads API" });
  assert.equal(f({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, 429)?.kind, "rate");
  assert.equal(f({ error: { code: 500, message: "internal" } }, 500), null, "平台临时出错不给修法");
});

test("platformFix：GA4、Shopify、Meta", () => {
  assert.equal(platformFix("ga4", 403, { error: { code: 403, message: "User does not have sufficient permissions for this property. To learn more about Property ID, see …", status: "PERMISSION_DENIED" } })?.kind, "setup");
  assert.deepEqual(platformFix("ga4", 403, disabled("Google Analytics Data API"))?.params, { api: "Google Analytics Data API" });
  assert.equal(platformFix("ga4", 400, { error: { code: 400, message: "Property 999 is not a valid property id", status: "INVALID_ARGUMENT" } })?.kind, "not_found");
  const scope = platformFix("shopify", 200, { errors: [{ message: "Access denied for orders field. Required access: `read_orders` access scope.", extensions: { code: "ACCESS_DENIED" } }], data: { orders: null } });
  assert.equal(scope?.kind, "setup");
  assert.deepEqual(scope?.params, { scope: "read_orders" });
  assert.equal(platformFix("shopify", 200, { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], data: null })?.kind, "rate");
  assert.equal(platformFix("shopify", 402, { errors: "Unavailable Shop" })?.kind, "setup");
  assert.equal(platformFix("shopify", 404, { errors: "Not Found" })?.kind, "not_found");
  assert.equal(platformFix("shopify", 401, { errors: "[API] Invalid API key or access token" })?.kind, "auth");
  assert.equal(platformFix("meta", 400, { error: { code: 190, message: "Error validating access token" } })?.kind, "auth");
  const v = platformFix("meta", 400, { error: { code: 2635, message: "(#2635) You are calling a deprecated version of the Ads API." } });
  assert.equal(v?.kind, "version");
  assert.equal(v?.params?.version, "v26.0");
  // 填编号验证：Google Ads / GA4 也说得出修法（不再是「这个令牌可能没有这个账户的权限」）
  assert.equal(accountCheckError("google_ads", 403, gadsFailure(403, { authorizationError: "USER_PERMISSION_DENIED" })).key, platformFix("google_ads", 403, gadsFailure(403, { authorizationError: "USER_PERMISSION_DENIED" }))!.key);
});

// ---------------------------------------------------------------- 实时取数
await setupTestDb("c-platform-errors");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
const { mergeDefs } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_c_errors", userId: "u_c_err", name: "C" });
await addFakeIntegrations(ctx, fake, ["shopify", "meta"]);
await ensureCore(ctx);
let def = emptyDef();
for (const [p, settings] of [["shopify", {}], ["meta", { meta_account_id: FAKE_IDS.metaAccount }]] as const) def = mergeDefs(def, (await applyPackFor(ctx, p, { settings, timezone: "Asia/Shanghai", currency: "CNY" })).fragment);
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
await publish(ctx, "core");
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
const order = (n: number) => ({
  id: `gid://shopify/Order/${n}`,
  legacyResourceId: String(n),
  name: `#${1000 + n}`,
  createdAt: "2026-10-02T03:00:00Z",
  processedAt: "2026-10-02T03:00:00Z",
  updatedAt: "2026-10-02T03:00:00Z",
  test: false,
  cancelledAt: null,
  currencyCode: "CNY",
  totalPriceSet: { shopMoney: { amount: "100.00", currencyCode: "CNY" } },
  currentTotalPriceSet: { shopMoney: { amount: "100.00", currencyCode: "CNY" } },
  customer: { id: `gid://shopify/Customer/${n}` },
});
fake.shopify.orders.splice(0, Infinity, order(1), order(2), order(3));
const RANGE = { from: "2026-10-01", to: "2026-10-05" };
const isOrders = (c: { body: unknown }) => /\borders\(/.test(String((c.body as { query?: string })?.query ?? ""));
beforeEach(() => {
  clearLiveCache();
  fake.reset();
});

test("Shopify 限流（HTTP 200 + errors THROTTLED、没有记录）：退避重试，3 张订单一张不少（以前算成 0）", async () => {
  fake.fail.shopify = { status: 200, times: 1, body: { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], data: null }, match: isOrders };
  const out = await fetchLive(ctx, rt, "order", { range: RANGE });
  assert.equal(out.rows.length, 3, JSON.stringify(out).slice(0, 400));
  assert.ok(fake.callsOf("shopify").filter(isOrders).length >= 2, "重试过");
});

test("Shopify 没有读订单的权限（200 + ACCESS_DENIED）：不当成 0 单，报权限问题、写出缺 read_orders、给去连接", async () => {
  fake.fail.shopify = { status: 200, body: { errors: [{ message: "Access denied for orders field. Required access: `read_orders` access scope.", extensions: { code: "ACCESS_DENIED" } }], data: { orders: null } }, match: isOrders };
  await assert.rejects(fetchLive(ctx, rt, "order", { range: RANGE }), (e: any) => {
    // 代码复核 Important 1：连接是好的、缺的是权限——不报成「还没连接」（integration_not_connected），报 setup_required，修法原文给出去
    assert.equal(e.code, "setup_required", e.code);
    const err = e.details.sources[0].error;
    assert.equal(err.code, "setup_required", JSON.stringify(err));
    assert.deepEqual(err.params?.scope, "read_orders");
    assert.equal(err.next?.kind, "connect");
    return true;
  });
});

test("Shopify 有记录又带 errors（受保护字段读不到）：照常出数", async () => {
  fake.fail.shopify = {
    status: 200,
    times: 1,
    body: { data: { orders: { nodes: [order(1)], pageInfo: { hasNextPage: false, endCursor: null } } }, errors: [{ message: "This app is not approved to access the Order object's email field.", extensions: { code: "ACCESS_DENIED" } }] },
    match: isOrders,
  };
  const out = await fetchLive(ctx, rt, "order", { range: RANGE });
  assert.equal(out.rows.length, 1);
});

test("Meta 令牌失效（HTTP 400 + code 190）：实时取数报凭据问题、给去连接（以前是「让 Kumi 检查这个动作」）", async () => {
  fake.fail.meta = { status: 400, body: { error: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190 } } };
  await assert.rejects(fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE }), (e: any) => {
    const err = e.details.sources[0].error;
    assert.equal(err.code, "auth_failed", JSON.stringify(err));
    assert.equal(err.next?.kind, "connect");
    return true;
  });
});

test("Meta 权限不足（#200，HTTP 400）：整次查询报 setup_required（不是「还没连接」），写出 ads_read 的修法（代码复核 Important 1）", async () => {
  fake.fail.meta = { status: 400, body: { error: { message: "(#200) Ad account owner has NOT grant ads_read", type: "OAuthException", code: 200 } } };
  await assert.rejects(fetchLive(ctx, rt, "ad_spend_daily", { range: RANGE }), (e: any) => {
    assert.equal(e.code, "setup_required");
    assert.match(e.source ?? e.message, /ads_read/);
    return true;
  });
});

test("compute_metric 工具：setup_required 时告诉模型「连接是好的，但…」加修法原文，不说「还没连接」（代码复核 Important 1）", async () => {
  const { explain } = await import("../server/ontology/tools.ts");
  const { ApiError } = await import("../server/store.ts");
  const e = new ApiError(409, "Shopify 应用缺少读取权限 {scope}：在开发者后台给应用的新版本勾上它，发布并重新安装到店铺", { params: { scope: "read_orders" }, code: "setup_required", details: { next: { kind: "connect", integrationId: "i", connectUrl: "#/x" } } });
  let msgText = "";
  try {
    explain(e);
  } catch (x) {
    msgText = (x as Error).message;
  }
  assert.match(msgText, /连接是好的/);
  assert.match(msgText, /read_orders/);
  assert.doesNotMatch(msgText, /还没有连接/);
});
