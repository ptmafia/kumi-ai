/**
 * 托管授权 · Google（Google Ads、GA4）端到端（docs/superpowers/specs/2026-10-27-ho-design.md §2.2、§2.3、§2.5）：
 * 假 Google 授权服务 + 假广告平台，官方地址经 _setUrlRewriteForTests 改发到本机——绝不打真实平台。
 * - 连接状态：托管、未连接、不是「还没设置好」，Google Ads 不要求 developer-token；
 * - 发起：Kumi 的 Client ID、固定回调地址（KUMI_PUBLIC_URL，不随请求的 Host 变）、PKCE、state、能挑账号；
 * - 回调：用 Kumi 的 secret 换令牌、存进发起的工作空间；令牌响应缺 scope（同意页没勾）不存、写明修法；
 * - 调用：Google Ads 带 login-customer-id、不带 developer token（2026-09 起访问级别跟着 Cloud 项目走）；GA4 照常；
 * - 刷新：用 Kumi 的 secret；被撤销 → 需要重新授权；
 * - 隔离：两个工作空间各授权各的；secret 不出现在接口响应、审计、授权地址、错误里；
 * - 没配托管变量：行为不变（还是要先登记 OAuth 应用）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1,localhost";
process.env.INTEGRATION_TIMEOUT_MS = "3000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, updateRows } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { HOSTED_ENV, rewriteOfficial, startFakeGoogleOAuth } from "./helpers/fake-platform-oauth.ts";

await setupTestDb("ho-google-hosted");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, resource } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { standardIntegration } = await import("../shared/connect-first.ts");
const net = await import("../server/network.ts");

const platforms = await startFakePlatforms();
const google = await startFakeGoogleOAuth(platforms);
// 保存集成时的地址校验：官方主机一律解析成一个公网地址（不连外网）；真正发请求时改发到本机假服务
net._setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
net._setUrlRewriteForTests(rewriteOfficial(google, platforms));

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as any).port;
const base = "http://127.0.0.1:" + port;
// 对外地址故意写成 localhost：回调地址必须用它拼，不按请求的 Host（127.0.0.1）
const PUBLIC = "http://localhost:" + port;
Object.assign(process.env, HOSTED_ENV, { KUMI_PUBLIC_URL: PUBLIC });
after(async () => {
  net._setUrlRewriteForTests(undefined);
  net._setDnsLookupForTests(undefined);
  server.closeAllConnections();
  server.close();
  await google.close();
  await platforms.close();
  await teardownTestDb();
});

const WS_A = "ws_ho_a";
const WS_B = "ws_ho_b";
await seedWorkspace({ workspaceId: WS_A, userId: "u_ho_a", name: "A" });
await seedWorkspace({ workspaceId: WS_B, userId: "u_ho_b", name: "B" });
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const A = await cookieOf("u_ho_a");
const B = await cookieOf("u_ho_b");
const call = async (cookie: string, ws: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text, setCookie: r.headers.get("set-cookie") ?? "" };
};
let slugN = 0;
const make = async (cookie: string, ws: string, p: "google_ads" | "ga4") => {
  const { name, ...data } = standardIntegration(p)!;
  const r = await call(cookie, ws, "/resources", "POST", { kind: "integration", name: `${name} ${++slugN}`, data: { ...data, slug: `${data.slug}-${slugN}`, status: "draft" } });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const wsEnvelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};
/** 发起 → 「在 Google 同意页点允许」→ 回调（带发起时的 Cookie） */
const authorize = async (cookie: string, ws: string, id: string) => {
  const s = await call(cookie, ws, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(s.status, 200, s.text);
  const cb = new URL(google.approveGoogle(s.body.authorizeUrl));
  const r = await fetch(base + cb.pathname + cb.search, { redirect: "manual", headers: { cookie: s.setCookie.split(";")[0] } });
  return { start: s, status: r.status, page: await r.text(), authorizeUrl: new URL(s.body.authorizeUrl) };
};
const SECRETS = [HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET, HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET];
const noSecrets = (text: string, where: string) => {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${where} 里出现了托管 secret`);
};

let adsA = "";
test("连接状态：托管、未连接；不是「还没设置好」；不要求 developer-token；接口与定义里都没有 Kumi 的 Client ID / secret", async () => {
  adsA = await make(A, WS_A, "google_ads");
  const c = await call(A, WS_A, `/integrations/${adsA}/connection`);
  assert.equal(c.status, 200);
  assert.equal(c.body.hosted, true);
  assert.equal(c.body.connected, false);
  assert.equal(c.body.setupRequired, undefined);
  assert.equal(c.body.headers?.["developer-token"], undefined, "托管时 developer-token 由 Kumi 带，不是要填的请求头");
  const r = await call(A, WS_A, `/resources/${adsA}`);
  assert.equal(r.body.data.auth.oauth.clientId, "", "存下来的定义不变");
  noSecrets(c.text + r.text, "连接状态 / 资源");
  assert.ok(!r.text.includes(HOSTED_ENV.KUMI_GOOGLE_CLIENT_ID));
});

test("发起：Kumi 的 Client ID、固定回调地址（不随请求的 Host）、PKCE、state、能挑账号；授权地址里没有 secret", async () => {
  const s = await call(A, WS_A, `/integrations/${adsA}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(s.status, 200, s.text);
  const u = new URL(s.body.authorizeUrl);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const q = u.searchParams;
  assert.equal(q.get("client_id"), HOSTED_ENV.KUMI_GOOGLE_CLIENT_ID);
  assert.equal(q.get("redirect_uri"), PUBLIC + "/api/integrations/oauth/callback");
  assert.equal(q.get("scope"), "https://www.googleapis.com/auth/adwords");
  assert.equal(q.get("access_type"), "offline");
  assert.equal(q.get("prompt"), "select_account consent");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.ok((q.get("state") ?? "").length >= 20);
  noSecrets(s.text, "发起响应");
  const audit = await findRows("audit", { workspaceId: WS_A, action: "integration.authorize.start" });
  assert.ok(audit.some((a: any) => JSON.parse(a.detail).hosted === true), "审计记下是托管授权");
});

test("回调：用 Kumi 的 secret 换令牌、存进本工作空间；Google Ads 调用带 login-customer-id、不带 developer token", async () => {
  const before = google.calls.length;
  const r = await authorize(A, WS_A, adsA);
  assert.equal(r.status, 200, r.page);
  const tokenCall = google.calls[before];
  assert.equal(tokenCall.get("grant_type"), "authorization_code");
  assert.equal(tokenCall.get("client_secret"), HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET);
  assert.equal(tokenCall.get("redirect_uri"), PUBLIC + "/api/integrations/oauth/callback");
  noSecrets(r.page, "回调页");
  const env = await wsEnvelope(adsA);
  assert.match(env.oauth.accessToken, /^ya29\.hosted-/);
  assert.ok(env.oauth.refreshToken);
  assert.equal(env.clientSecret, undefined, "Kumi 的 secret 不存进工作空间的信封");
  const c = await call(A, WS_A, `/integrations/${adsA}/connection`);
  assert.equal(c.body.connected, true);
  // 经理账号代管：login-customer-id 照旧可以填（C 流的逻辑）
  const h = await call(A, WS_A, `/integrations/${adsA}/credentials/headers`, "PUT", { scope: "workspace", headers: { "login-customer-id": "1112223333" } });
  assert.equal(h.status, 200, h.text);
  const ctx = { workspaceId: WS_A, userId: "u_ho_a", role: "owner" as const };
  const integ = await resource(ctx, adsA, "integration");
  const out = await callIntegration(ctx, integ as any, "list_accessible_customers", {});
  assert.equal(out.ok, true, JSON.stringify(out.data));
  const sent = platforms.callsOf("google_ads").at(-1)!;
  assert.equal(sent.headers?.["developer-token"], undefined, "访问级别跟着 Kumi 的 Cloud 项目走，不带 developer token");
  assert.equal(sent.headers?.["login-customer-id"], "1112223333");
  assert.equal(sent.headers?.authorization, `Bearer ${env.oauth.accessToken}`);
  const audits = await findRows("audit", { workspaceId: WS_A });
  noSecrets(JSON.stringify(audits), "审计");
  assert.ok(!JSON.stringify(audits).includes(env.oauth.accessToken), "审计里没有令牌");
});

test("过期刷新用 Kumi 的 secret；refresh token 被撤销 → 需要重新授权", async () => {
  const ctx = { workspaceId: WS_A, userId: "u_ho_a", role: "owner" as const };
  const env = await wsEnvelope(adsA);
  const loc = (await findRow("assets", { id: adsA }))!.locatorId;
  const { encrypt } = await import("../server/store");
  await updateRows("asset_integrations", { id: loc }, { secret: encrypt(JSON.stringify({ ...env, oauth: { ...env.oauth, expiresAt: Date.now() - 1000 } })) });
  const before = google.calls.length;
  const out = await callIntegration(ctx, (await resource(ctx, adsA, "integration")) as any, "list_accessible_customers", {});
  assert.equal(out.ok, true);
  const refresh = google.calls.slice(before).find((f) => f.get("grant_type") === "refresh_token");
  assert.ok(refresh, "刷新了");
  assert.equal(refresh!.get("client_id"), HOSTED_ENV.KUMI_GOOGLE_CLIENT_ID);
  assert.equal(refresh!.get("client_secret"), HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET);
  // 用户在 Google 账号里移除了 Kumi：刷新被拒 → 需要重新授权
  const now = await wsEnvelope(adsA);
  google.revoked.add(now.oauth.refreshToken);
  await updateRows("asset_integrations", { id: loc }, { secret: encrypt(JSON.stringify({ ...now, oauth: { ...now.oauth, expiresAt: Date.now() - 1000 } })) });
  await assert.rejects(callIntegration(ctx, (await resource(ctx, adsA, "integration")) as any, "list_accessible_customers", {}), (e: any) => e.status === 409 && e.code === "integration_not_connected");
  const c = await call(A, WS_A, `/integrations/${adsA}/connection`);
  assert.equal(c.body.needsReauth, true);
  assert.equal(c.body.hosted, true);
  // 重新授权就好
  const again = await authorize(A, WS_A, adsA);
  assert.equal(again.status, 200);
  assert.equal((await call(A, WS_A, `/integrations/${adsA}/connection`)).body.connected, true);
});

test("隔离：B 空间自己授权、令牌互不相同；A 的调用只用 A 的令牌", async () => {
  const adsB = await make(B, WS_B, "google_ads");
  assert.equal((await call(B, WS_B, `/integrations/${adsB}/connection`)).body.connected, false, "A 授权过不影响 B");
  const r = await authorize(B, WS_B, adsB);
  assert.equal(r.status, 200);
  const ea = await wsEnvelope(adsA);
  const eb = await wsEnvelope(adsB);
  assert.notEqual(ea.oauth.accessToken, eb.oauth.accessToken);
  // B 看不到 A 的集成
  assert.equal((await call(B, WS_B, `/integrations/${adsA}/connection`)).status, 404);
  const ctx = { workspaceId: WS_A, userId: "u_ho_a", role: "owner" as const };
  await callIntegration(ctx, (await resource(ctx, adsA, "integration")) as any, "list_accessible_customers", {});
  assert.equal(platforms.callsOf("google_ads").at(-1)!.headers?.authorization, `Bearer ${ea.oauth.accessToken}`);
});

test("GA4：托管授权后报表照常取", async () => {
  const ga = await make(A, WS_A, "ga4");
  const c0 = await call(A, WS_A, `/integrations/${ga}/connection`);
  assert.equal(c0.body.hosted, true);
  const r = await authorize(A, WS_A, ga);
  assert.equal(r.status, 200, r.page);
  assert.equal(r.authorizeUrl.searchParams.get("scope"), "https://www.googleapis.com/auth/analytics.readonly");
  const ctx = { workspaceId: WS_A, userId: "u_ho_a", role: "owner" as const };
  const out = await callIntegration(ctx, (await resource(ctx, ga, "integration")) as any, "run_report", { property_id: FAKE_IDS.ga4Property, dateRanges: [{ startDate: "2026-11-01", endDate: "2026-11-02" }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }] });
  assert.equal(out.ok, true, JSON.stringify(out.data));
});

test("同意页没勾权限（令牌响应的 scope 里没有要的那个）：不存令牌，回调页写明重新授权并勾上", async () => {
  const ga = await make(A, WS_A, "ga4");
  google.grantedScope = "openid";
  try {
    const r = await authorize(A, WS_A, ga);
    assert.equal(r.status, 400);
    assert.match(r.page, /勾选/);
    assert.equal(await wsEnvelope(ga), null);
  } finally {
    google.grantedScope = undefined;
  }
});

test("改用自带凭据：填了 Client ID 就不再是托管；改回用 Kumi 的应用清空 Client ID 与凭据", async () => {
  const id = await make(A, WS_A, "ga4");
  await authorize(A, WS_A, id);
  const own = await call(A, WS_A, `/integrations/${id}/oauth-app`, "PUT", { clientId: "mine.apps.googleusercontent.com", clientSecret: "my-own-secret-123" });
  assert.equal(own.status, 200, own.text);
  assert.equal(own.body.hosted, undefined);
  assert.equal(own.body.hostedAvailable, true);
  assert.equal(own.body.connected, false, "换了应用，托管时的令牌清掉了");
  const s = await call(A, WS_A, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(new URL(s.body.authorizeUrl).searchParams.get("client_id"), "mine.apps.googleusercontent.com");
  const back = await call(A, WS_A, `/integrations/${id}/oauth-app`, "DELETE");
  assert.equal(back.status, 200, back.text);
  assert.equal(back.body.hosted, true);
  assert.equal(back.body.connected, false);
  assert.equal((await call(A, WS_A, `/resources/${id}`)).body.data.auth.oauth.clientId, "");
  assert.equal(await wsEnvelope(id), null, "自带的 Client Secret 也清掉");
});

test("没配托管变量：行为不变——还是要先登记 OAuth 应用", async () => {
  const saved = process.env.KUMI_GOOGLE_CLIENT_ID;
  delete process.env.KUMI_GOOGLE_CLIENT_ID;
  try {
    const id = await make(A, WS_A, "ga4");
    const c = await call(A, WS_A, `/integrations/${id}/connection`);
    assert.equal(c.body.setupRequired, true);
    assert.equal(c.body.hosted, undefined);
    assert.equal(c.body.hostedAvailable, undefined);
    const s = await call(A, WS_A, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
    assert.equal(s.status, 409);
  } finally {
    process.env.KUMI_GOOGLE_CLIENT_ID = saved;
  }
});

test("平台把 secret 回显在错误里：交回的结果与日志都脱敏", async () => {
  const ctx = { workspaceId: WS_A, userId: "u_ho_a", role: "owner" as const };
  platforms.fail.google_ads = { status: 400, times: 1, body: { error: { code: 400, message: `bad client ${HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET} / ${HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET}` } } };
  const out = await callIntegration(ctx, (await resource(ctx, adsA, "integration")) as any, "list_accessible_customers", {});
  assert.equal(out.ok, false);
  noSecrets(JSON.stringify(out.data), "平台错误");
  const { _maskLogTextForTests } = await import("../server/log.ts");
  noSecrets(_maskLogTextForTests(`x ${HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET} ${HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET}`), "日志");
  assert.ok(!_maskLogTextForTests(HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET).includes(HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET));
});

test("代码复核 I1：改定义让它不再走托管（加了自定义动作）时，Kumi 应用签发的令牌一并清掉，不挂在非托管的定义下继续用", async () => {
  const id = await make(A, WS_A, "ga4");
  await authorize(A, WS_A, id);
  assert.equal((await call(A, WS_A, `/integrations/${id}/connection`)).body.connected, true);
  const cur = (await call(A, WS_A, `/resources/${id}`)).body;
  const put = await call(A, WS_A, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: { ...cur.data, actions: [...cur.data.actions, { name: "admin_list", title: "x", description: "", method: "GET", path: "/properties", input: { type: "object", properties: {} }, effect: "read" }] } });
  assert.ok(put.status < 300, put.text);
  const c = (await call(A, WS_A, `/integrations/${id}/connection`)).body;
  assert.equal(c.hosted, undefined);
  assert.equal(await wsEnvelope(id), null, "托管令牌清掉了");
});
