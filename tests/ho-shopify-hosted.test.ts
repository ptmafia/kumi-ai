/**
 * 托管授权 · Shopify 公开应用的授权码流程（docs/superpowers/specs/2026-10-27-ho-design.md §2.3）：假 Shopify（假广告平台的令牌地址认 Kumi 的应用），
 * 官方店铺地址经 _setUrlRewriteForTests 改发到本机——绝不打真实平台。
 * 占位店铺不能发起；授权地址在店铺域名上、scope 逗号分隔、固定回调、state、不带 PKCE；回调 HMAC / 店铺 / 时间戳逐项校验，
 * 换令牌带 expiring=1；授予的权限少了不存（write_x 覆盖 read_x）；之后调用带 X-Shopify-Access-Token；过期刷新、refresh token 轮换。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1,localhost";
process.env.INTEGRATION_TIMEOUT_MS = "3000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, updateRows } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { HOSTED_ENV, approveShopify, rewriteOfficial, shopifyQueryHmac, startFakeGoogleOAuth } from "./helpers/fake-platform-oauth.ts";

await setupTestDb("ho-shopify-hosted");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, encrypt, resource } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { standardIntegration } = await import("../shared/connect-first.ts");
const { missingScopes } = await import("../server/integrations/oauth.ts");
const net = await import("../server/network.ts");

const platforms = await startFakePlatforms();
const google = await startFakeGoogleOAuth(platforms);
platforms.shopify.hosted = { clientId: HOSTED_ENV.KUMI_SHOPIFY_CLIENT_ID, secret: HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET, codes: new Set(), usedRefresh: new Set() };
net._setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
net._setUrlRewriteForTests(rewriteOfficial(google, platforms));

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
Object.assign(process.env, HOSTED_ENV, { KUMI_PUBLIC_URL: base });
after(async () => {
  net._setUrlRewriteForTests(undefined);
  net._setDnsLookupForTests(undefined);
  server.closeAllConnections();
  server.close();
  await google.close();
  await platforms.close();
  await teardownTestDb();
});

const WS = "ws_ho_shop";
await seedWorkspace({ workspaceId: WS, userId: "u_ho_s", name: "S" });
await insertRow("auth_sessions", { token: sha("tok_u_ho_s"), userId: "u_ho_s", expiresAt: Date.now() + 3600_000 });
const COOKIE = "kumi_session=tok_u_ho_s";
const ctx = { workspaceId: WS, userId: "u_ho_s", role: "owner" as const };
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: COOKIE, "x-workspace-id": WS, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text, setCookie: r.headers.get("set-cookie") ?? "" };
};
let n = 0;
const make = async (shop?: string) => {
  const { name, ...data } = standardIntegration("shopify", shop ? { shop } : {})!;
  const r = await call("/resources", "POST", { kind: "integration", name: `${name} ${++n}`, data: { ...data, slug: `shopify-${n}`, status: "draft" } });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const envelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};
const start = async (id: string) => {
  const s = await call(`/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(s.status, 200, s.text);
  return { url: s.body.authorizeUrl as string, cookie: s.setCookie.split(";")[0] };
};
const land = async (cb: string, cookie: string) => {
  const u = new URL(cb);
  const r = await fetch(base + u.pathname + u.search, { redirect: "manual", headers: { cookie } });
  return { status: r.status, page: await r.text() };
};

test("占位店铺：不能发起安装，先填店铺地址；连接状态照样是托管", async () => {
  const id = await make();
  const c = await call(`/integrations/${id}/connection`);
  assert.equal(c.body.hosted, true);
  assert.equal(c.body.setupRequired, undefined);
  const s = await call(`/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(s.status, 409);
  assert.match(s.body.error, /店铺地址/);
});

let shopId = "";
test("发起：授权地址在这家店上、scope 逗号分隔、固定回调、有 state、不带 PKCE；secret 不在里面", async () => {
  shopId = await make("kumi-test");
  const { url } = await start(shopId);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://kumi-test.myshopify.com/admin/oauth/authorize");
  assert.equal(u.searchParams.get("client_id"), HOSTED_ENV.KUMI_SHOPIFY_CLIENT_ID);
  assert.equal(u.searchParams.get("scope"), "read_orders,read_customers,read_products,read_inventory");
  assert.equal(u.searchParams.get("redirect_uri"), base + "/api/integrations/oauth/callback");
  assert.ok((u.searchParams.get("state") ?? "").length >= 20);
  assert.equal(u.searchParams.get("code_challenge"), null);
  assert.ok(!url.includes(HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET));
});

test("回调校验：HMAC 不对、店铺不是这家、店铺域名不合法、回执太旧——都不换令牌，各写修法", async () => {
  const cases: [string, Parameters<typeof approveShopify>[2], RegExp][] = [
    ["签名用错的 secret", { secret: "shpss_wrong" }, /签名校验/],
    ["签好后改了参数", { tamper: (p) => (p.code = p.code + "x") }, /签名校验/],
    ["缺 hmac", { tamper: (p) => delete p.hmac }, /签名校验/],
    ["装到了别的店", { shop: "other-shop.myshopify.com" }, /other-shop\.myshopify\.com.*kumi-test\.myshopify\.com/],
    ["店铺域名不合法", { shop: "kumi-test.evil.com" }, /签名校验/],
    ["回执太旧", { timestamp: Math.floor(Date.now() / 1000) - 3 * 86400 }, /过期/],
  ];
  for (const [why, o, re] of cases) {
    const { url, cookie } = await start(shopId);
    const r = await land(approveShopify(platforms, url, o), cookie);
    assert.equal(r.status, 400, why);
    assert.match(r.page, re, why);
    assert.equal(await envelope(shopId), null, `${why}：没存令牌`);
  }
});

test("正确的回调：换令牌带 expiring=1、存令牌与 refresh token；之后调用带 X-Shopify-Access-Token；同一个回执不能用两次", async () => {
  const before = platforms.calls.length;
  const { url, cookie } = await start(shopId);
  const cb = approveShopify(platforms, url);
  const r = await land(cb, cookie);
  assert.equal(r.status, 200, r.page);
  assert.match(r.page, /kumi-test\.myshopify\.com/, "回调页的账号写店铺");
  const tokenCall = platforms.calls.slice(before).find((c) => c.platform === "token")!;
  const form = new URLSearchParams(String(tokenCall.body ?? ""));
  assert.equal(form.get("expiring"), "1");
  assert.equal(form.get("client_secret"), HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET);
  const env = await envelope(shopId);
  assert.match(env.oauth.accessToken, /^shpat_hosted-/);
  assert.match(env.oauth.refreshToken, /^shprt_hosted-/);
  assert.ok(env.oauth.expiresAt > Date.now() + 50 * 60_000 && env.oauth.expiresAt <= Date.now() + 61 * 60_000, "1 小时过期");
  assert.equal((await call(`/integrations/${shopId}/connection`)).body.connected, true);
  const out = await callIntegration(ctx, (await resource(ctx, shopId, "integration")) as any, "get_shop", {});
  assert.equal(out.ok, true, JSON.stringify(out.data));
  assert.equal(platforms.callsOf("shopify").at(-1)!.headers?.["x-shopify-access-token"], env.oauth.accessToken);
  const again = await land(cb, cookie);
  assert.equal(again.status, 400, "state 只能兑现一次");
  const audits = JSON.stringify(await findRows("audit", { workspaceId: WS }));
  assert.ok(!audits.includes(HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET) && !audits.includes(env.oauth.accessToken));
});

test("1 小时后过期：用 refresh token 刷新、轮换（旧的作废），之后照常调用", async () => {
  const env = await envelope(shopId);
  const loc = (await findRow("assets", { id: shopId }))!.locatorId;
  await updateRows("asset_integrations", { id: loc }, { secret: encrypt(JSON.stringify({ ...env, oauth: { ...env.oauth, expiresAt: Date.now() - 1000 } })) });
  const out = await callIntegration(ctx, (await resource(ctx, shopId, "integration")) as any, "get_shop", {});
  assert.equal(out.ok, true, JSON.stringify(out.data));
  const next = await envelope(shopId);
  assert.notEqual(next.oauth.accessToken, env.oauth.accessToken);
  assert.notEqual(next.oauth.refreshToken, env.oauth.refreshToken, "refresh token 轮换了");
  assert.ok(platforms.shopify.hosted!.usedRefresh.has(env.oauth.refreshToken));
});

test("商家没同意全部权限：不存令牌、写明缺哪项；write_x 覆盖 read_x", async () => {
  const id = await make("kumi-scope");
  platforms.shopify.hosted!.grantedScope = "read_orders,read_products";
  try {
    const { url, cookie } = await start(id);
    const r = await land(approveShopify(platforms, url, { shop: "kumi-scope.myshopify.com" }), cookie);
    assert.equal(r.status, 400);
    assert.match(r.page, /read_customers, read_inventory/);
    assert.equal(await envelope(id), null);
  } finally {
    platforms.shopify.hosted!.grantedScope = undefined;
  }
  assert.deepEqual(missingScopes(["read_orders", "read_customers"], "write_orders,read_customers", true), []);
  assert.deepEqual(missingScopes(["https://www.googleapis.com/auth/adwords"], "openid email", false), ["https://www.googleapis.com/auth/adwords"]);
  assert.deepEqual(missingScopes(["x"], undefined, false), []);
});

test("HMAC 算法与 Shopify 一致（文档示例的排序与拼接）", () => {
  const p = { code: "0907a61c0c8d55e99db179b68161bc00", shop: "some-shop.myshopify.com", state: "0.6784241404160823", timestamp: "1337178173" };
  const h = shopifyQueryHmac(p, "hush");
  assert.equal(h, "700e2dadb827fcc8609e9d5ce208b2e9cdaab9df07390d2cbca10d7c328fc4bf");
});
