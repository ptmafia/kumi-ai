/**
 * 托管授权的配置与生效配置（docs/superpowers/specs/2026-10-27-ho-design.md §2.2）：没配不变；配齐了哪些平台走托管；
 * 定义改过任何一处（地址、scope、Client ID、凭据范围）就不走；生效配置里没有 secret，Google Ads 不再要 developer-token 请求头，
 * Shopify 换成授权码。
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { standardIntegration } from "../shared/connect-first.ts";
import { hostedEligible, hostedPlatformOf, hostedPlatforms, hostedRedirectUri, hostedSecret, hostedView, hostedOfView } from "../server/integrations/hosted.ts";

const VARS = ["KUMI_PUBLIC_URL", "KUMI_GOOGLE_CLIENT_ID", "KUMI_GOOGLE_CLIENT_SECRET", "KUMI_GOOGLE_ADS_DEVELOPER_TOKEN", "KUMI_SHOPIFY_CLIENT_ID", "KUMI_SHOPIFY_CLIENT_SECRET"];
const setAll = () =>
  Object.assign(process.env, {
    KUMI_PUBLIC_URL: "https://kumi.example.com",
    KUMI_GOOGLE_CLIENT_ID: "kumi-google-client.apps.googleusercontent.com",
    KUMI_GOOGLE_CLIENT_SECRET: "GOCSPX-kumi-hosted-secret",
    KUMI_SHOPIFY_CLIENT_ID: "kumi-shopify-client",
    KUMI_SHOPIFY_CLIENT_SECRET: "shpss_kumi-hosted-secret",
  });
beforeEach(() => {
  for (const k of VARS) delete process.env[k];
});

const cfgOf = (p: "google_ads" | "ga4" | "shopify" | "meta", shop?: string) => structuredClone(standardIntegration(p, shop ? { shop } : {})!) as any;
const res = (data: any) => ({ id: "int_1", name: "x", kind: "integration", data }) as any;

test("没配托管变量：任何集成都不走托管，生效配置就是原对象", () => {
  const r = res(cfgOf("google_ads"));
  assert.equal(hostedPlatformOf(r.data), null);
  assert.equal(hostedView(r), r);
  assert.deepEqual(hostedPlatforms(), []);
  assert.equal(hostedRedirectUri(), null);
});

test("只配 Google 客户端：Google Ads 与 GA4 都走托管（2026-09 起 Google Ads 不再要 developer token）；Shopify 不走", () => {
  setAll();
  delete process.env.KUMI_SHOPIFY_CLIENT_ID;
  assert.equal(hostedPlatformOf(cfgOf("ga4")), "ga4");
  assert.equal(hostedPlatformOf(cfgOf("google_ads")), "google_ads");
  assert.equal(hostedPlatformOf(cfgOf("shopify", "kumi-test")), null);
  assert.deepEqual(hostedPlatforms(), ["google_ads", "ga4"]);
  delete process.env.KUMI_GOOGLE_CLIENT_SECRET;
  assert.deepEqual(hostedPlatforms(), [], "Client ID 与 Secret 要一起配");
});

test("没配 KUMI_PUBLIC_URL 或它不是 https：托管不开（回调地址只能是登记过的那一个）", () => {
  setAll();
  delete process.env.KUMI_PUBLIC_URL;
  assert.equal(hostedPlatformOf(cfgOf("ga4")), null);
  process.env.KUMI_PUBLIC_URL = "http://kumi.example.com";
  assert.equal(hostedPlatformOf(cfgOf("ga4")), null);
  process.env.KUMI_PUBLIC_URL = "http://127.0.0.1:4100/";
  assert.equal(hostedPlatformOf(cfgOf("ga4")), "ga4");
  assert.equal(hostedRedirectUri(), "http://127.0.0.1:4100/api/integrations/oauth/callback");
});

test("全配齐：三个平台都走托管；Meta 不走", () => {
  setAll();
  assert.equal(hostedPlatformOf(cfgOf("google_ads")), "google_ads");
  assert.equal(hostedPlatformOf(cfgOf("ga4")), "ga4");
  assert.equal(hostedPlatformOf(cfgOf("shopify", "kumi-test")), "shopify");
  assert.equal(hostedPlatformOf(cfgOf("shopify")), "shopify", "占位店铺也算托管（界面照样显示托管，发起安装前先填店铺）");
  assert.equal(hostedPlatformOf(cfgOf("meta")), null);
  assert.deepEqual(hostedPlatforms(), ["google_ads", "ga4", "shopify"]);
  assert.equal(hostedRedirectUri(), "https://kumi.example.com/api/integrations/oauth/callback");
});

test("定义改过任何一处就不走托管：Client ID、基础地址、授权 / 令牌地址、scope、授权参数、凭据范围", () => {
  setAll();
  const cases: [string, (c: any) => void][] = [
    ["自带 Client ID", (c) => (c.auth.oauth.clientId = "mine.apps.googleusercontent.com")],
    ["基础地址", (c) => (c.baseUrl = "https://evil.example.com/v25")],
    ["授权地址", (c) => (c.auth.oauth.authorizeUrl = "https://evil.example.com/auth")],
    ["令牌地址", (c) => (c.auth.oauth.tokenUrl = "https://evil.example.com/token")],
    ["多要一个 scope", (c) => c.auth.oauth.scopes.push("https://www.googleapis.com/auth/drive")],
    ["授权参数", (c) => (c.auth.oauth.authParams = { access_type: "online" })],
    ["每个人自己的凭据", (c) => (c.credentialScope = "user")],
    ["认证方式", (c) => (c.auth = { type: "bearer" })],
    ["动作不是模板的", (c) => (c.actions = [])],
  ];
  for (const [why, change] of cases) {
    const c = cfgOf("google_ads");
    change(c);
    assert.equal(hostedPlatformOf(c), null, why);
  }
  // 自带 Client ID：托管「可用」（界面给「改回用 Kumi 的应用」），但现在不走
  const mine = cfgOf("google_ads");
  mine.auth.oauth.clientId = "mine";
  assert.equal(hostedEligible(mine), "google_ads");
  const shop = cfgOf("shopify", "kumi-test");
  shop.auth.oauth.tokenUrl = "https://other-shop.myshopify.com/admin/oauth/access_token";
  assert.equal(hostedPlatformOf(shop), null, "Shopify 的地址与令牌地址不是同一家店");
});

test("Google Ads 生效配置：Kumi 的 Client ID、能挑账号、不再要 developer-token；secret 不在里面", () => {
  setAll();
  const r = res(cfgOf("google_ads"));
  const v = hostedView(r);
  assert.notEqual(v, r);
  assert.equal(v.data.auth.oauth.clientId, "kumi-google-client.apps.googleusercontent.com");
  assert.equal(v.data.auth.oauth.authParams.prompt, "select_account consent");
  assert.equal(v.data.auth.oauth.authParams.access_type, "offline");
  assert.deepEqual(v.data.secretHeaders.map((h: any) => h.name), ["login-customer-id"]);
  assert.equal(r.data.auth.oauth.clientId, "", "原定义不动");
  assert.ok(!JSON.stringify(v).includes("GOCSPX-kumi-hosted-secret"));
  assert.equal(hostedOfView(v.data), "google_ads");
  assert.equal(hostedView(v), v, "再过一次原样返回");
  assert.equal(hostedSecret("google_ads"), "GOCSPX-kumi-hosted-secret");
});

test("Shopify 生效配置：授权码、只读四项、同一家店", () => {
  setAll();
  const v = hostedView(res(cfgOf("shopify", "kumi-test")));
  const o = v.data.auth.oauth;
  assert.equal(o.grantType, "authorization_code");
  assert.equal(o.authorizeUrl, "https://kumi-test.myshopify.com/admin/oauth/authorize");
  assert.equal(o.tokenUrl, "https://kumi-test.myshopify.com/admin/oauth/access_token");
  assert.deepEqual(o.scopes, ["read_orders", "read_customers", "read_products", "read_inventory"]);
  assert.equal(o.clientId, "kumi-shopify-client");
  assert.equal(o.tokenHeader, "X-Shopify-Access-Token");
  assert.equal(o.tokenPrefix, "");
  assert.equal(hostedSecret("shopify"), "shpss_kumi-hosted-secret");
});

test("代码复核 I1：基础地址只差 API 版本号仍走托管（升版本不让已有的托管连接掉进死胡同）；换了主机或路径不行", () => {
  setAll();
  const g = cfgOf("google_ads");
  g.baseUrl = g.baseUrl.replace(/\/v\d+$/, "/v24");
  assert.equal(hostedPlatformOf(g), "google_ads");
  const s = cfgOf("shopify", "kumi-test");
  s.baseUrl = s.baseUrl.replace(/\d{4}-\d{2}$/, "2026-07");
  assert.equal(hostedPlatformOf(s), "shopify");
  const bad = cfgOf("google_ads");
  bad.baseUrl = "https://googleads.googleapis.com/v25/extra";
  assert.equal(hostedPlatformOf(bad), null);
});

test("安全复核 M2：托管集成多了非标准动作就不走托管；Google Ads 的标准写动作（改状态 / 预算，执行前过确认卡）可以", async () => {
  setAll();
  const { STANDARD_WRITE_ACTIONS } = await import("../shared/ontology/standard-actions.ts");
  const s = cfgOf("shopify", "kumi-test");
  s.actions.push({ name: "create_webhook", title: "x", description: "", method: "POST", path: "/graphql.json", input: { type: "object", properties: { query: { type: "string" } } }, effect: "write" });
  assert.equal(hostedPlatformOf(s), null);
  const g = cfgOf("google_ads");
  const w = STANDARD_WRITE_ACTIONS.find((a) => a.name === "mutate_campaign_status")!;
  g.actions.push({ name: w.name, title: "改状态", description: "", method: w.method, path: w.path, input: w.input, effect: "write" });
  assert.equal(hostedPlatformOf(g), "google_ads");
  g.actions.push({ name: "raw_mutate", title: "x", description: "", method: "POST", path: "/customers/{customer_id}/googleAds:mutate", input: { type: "object", properties: {} }, effect: "write" });
  assert.equal(hostedPlatformOf(g), null);
});
