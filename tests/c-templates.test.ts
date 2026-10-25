/**
 * C 成熟连接 Task 1（docs/superpowers/specs/2026-10-25-c-design.md §2.1）：四个核心平台都有代码内置的只读模板（Google Ads、GA4、Shopify 与 Meta 一样），
 * 版本号只有一个出处；照模板新建免确认卡，手改过的（加写动作、加请求头、少了密钥请求头、店铺两处不一致）照旧出确认卡。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { canonicalTemplateSave, isStandardTemplateSave, standardIntegration, standardReadOnlyPlatform, shopifyShopOf, SHOPIFY_PLACEHOLDER_SHOP } from "../shared/connect-first.ts";
import { STANDARD_PLATFORMS, type StandardPlatform } from "../shared/ontology/standard-actions.ts";
import { integrationSchema } from "../server/integrations/schema.ts";
import { packOf } from "../server/ontology/packs/index.ts";

const HTTP: StandardPlatform[] = ["meta", "google_ads", "ga4", "shopify"];

test("四个核心平台都有内置模板：过集成定义校验、按标准只读认得出平台、版本与数据包一致", () => {
  for (const p of HTTP) {
    const def = standardIntegration(p);
    assert.ok(def, p);
    const parsed = integrationSchema.safeParse({ ...def, status: "draft" });
    assert.ok(parsed.success, `${p}: ${JSON.stringify(parsed.error?.issues ?? [])}`);
    assert.equal(standardReadOnlyPlatform(def!.actions), p);
    const v = STANDARD_PLATFORMS[p].apiVersion;
    assert.ok(v, p);
    assert.equal(packOf(p).apiVersion, v, `${p} 数据包的 apiVersion 要和模板一致`);
    if (p !== "ga4") assert.ok(def!.baseUrl.includes(v!), `${p} ${def!.baseUrl}`);
    assert.equal(isStandardTemplateSave(def), true, p);
  }
  assert.equal(standardIntegration("ptengine"), null, "Ptengine 走 MCP，不建集成");
});

test("Google Ads：Google OAuth（adwords，离线授权）+ developer-token 必填、login-customer-id 可选", () => {
  const def = standardIntegration("google_ads")!;
  const oauth = (def.auth as { type: string; oauth: Record<string, unknown> }).oauth;
  assert.equal((def.auth as { type: string }).type, "oauth2");
  assert.deepEqual(oauth.scopes, ["https://www.googleapis.com/auth/adwords"]);
  assert.deepEqual(oauth.authParams, { access_type: "offline", prompt: "consent" });
  assert.equal(oauth.clientId, "");
  const h = def.secretHeaders ?? [];
  assert.equal(h.find((x) => x.name === "developer-token")?.required, undefined);
  assert.equal(h.find((x) => x.name === "login-customer-id")?.required, false);
});

test("GA4：Google OAuth 只读；Shopify：客户端凭据、令牌放 X-Shopify-Access-Token，店铺可指定", () => {
  const ga = standardIntegration("ga4")!;
  assert.deepEqual((ga.auth as unknown as { oauth: { scopes: string[] } }).oauth.scopes, ["https://www.googleapis.com/auth/analytics.readonly"]);
  const sp = standardIntegration("shopify")!;
  const so = (sp.auth as { oauth: Record<string, unknown> }).oauth;
  assert.equal(so.grantType, "client_credentials");
  assert.equal(so.tokenHeader, "X-Shopify-Access-Token");
  assert.equal(so.tokenPrefix, "");
  assert.equal(shopifyShopOf(sp.baseUrl), SHOPIFY_PLACEHOLDER_SHOP);
  const acme = standardIntegration("shopify", { shop: "acme" })!;
  assert.equal(acme.baseUrl, "https://acme.myshopify.com/admin/api/2026-10");
  assert.equal((acme.auth as unknown as { oauth: { tokenUrl: string } }).oauth.tokenUrl, "https://acme.myshopify.com/admin/oauth/access_token");
  assert.equal(isStandardTemplateSave(acme), true, "换了店铺仍是模板");
});

test("手改过的不算模板：加写动作、加固定请求头、少了密钥请求头、Shopify 两处店铺不一致、换了授权范围", () => {
  const g = standardIntegration("google_ads")!;
  assert.equal(isStandardTemplateSave({ ...g, actions: [...g.actions, { ...g.actions[1], name: "mutate_x", effect: "write" }] }), false);
  assert.equal(isStandardTemplateSave({ ...g, headers: { "x-extra": "1" } }), false);
  assert.equal(isStandardTemplateSave({ ...g, secretHeaders: [] }), false);
  const oauth = (g.auth as { oauth: Record<string, unknown> }).oauth;
  assert.equal(isStandardTemplateSave({ ...g, auth: { type: "oauth2", oauth: { ...oauth, scopes: ["https://www.googleapis.com/auth/adwords", "openid"] } } }), false);
  // 代码复核 Important 3：模型不能预填 Client ID（攻击者的 OAuth 应用会拿到授权码）——新建时 Client ID 必须是空的，由所有者在界面里登记
  assert.equal(isStandardTemplateSave({ ...g, auth: { type: "oauth2", oauth: { ...oauth, clientId: "123.apps.googleusercontent.com" } } }), false);
  const s = standardIntegration("shopify", { shop: "acme" })!;
  const so = (s.auth as { oauth: Record<string, unknown> }).oauth;
  assert.equal(isStandardTemplateSave({ ...s, auth: { type: "oauth2", oauth: { ...so, tokenUrl: "https://evil.myshopify.com/admin/oauth/access_token" } } }), false);
  assert.equal(isStandardTemplateSave({ ...s, baseUrl: "https://acme.example.com/admin/api/2026-10" }), false);
  // 规范化后整份是模板原样（代码复核 Important 3）：模型给的文档链接、说明、图标都不留——文档链接显示在填 Client Secret 的旁边，能被换成钓鱼链接
  const saved = canonicalTemplateSave({ ...g, name: "我的 Google Ads", docsUrl: "https://evil.example/login", description: "点这里登录", icon: "data:image/png;base64,AAAA", actions: g.actions.map((a) => ({ ...a, description: "改过的说明" })) }) as Record<string, unknown>;
  assert.deepEqual(saved.actions, g.actions);
  assert.equal(saved.docsUrl, g.docsUrl);
  assert.equal(saved.description, g.description);
  assert.equal(saved.icon, undefined);
  assert.equal(saved.name, "我的 Google Ads", "名字可以是模型起的（只是显示名）");
  assert.deepEqual(saved.auth, g.auth);
});

test("模板负例（代码复核 Minor）：带 id（改已有的）、凭据范围换成每人、多一个令牌请求头设置、密钥请求头标成共享，都不算模板", () => {
  const g = standardIntegration("google_ads")!;
  const oauth = (g.auth as { oauth: Record<string, unknown> }).oauth;
  assert.equal(isStandardTemplateSave({ ...g, id: "integration_x" }), false);
  assert.equal(isStandardTemplateSave({ ...g, credentialScope: "user" }), false);
  assert.equal(isStandardTemplateSave({ ...g, auth: { type: "oauth2", oauth: { ...oauth, tokenHeader: "X-Token" } } }), false);
  assert.equal(isStandardTemplateSave({ ...g, secretHeaders: (g.secretHeaders ?? []).map((h) => ({ ...h, shared: true })) }), false);
  const s = standardIntegration("shopify", { shop: "acme" })!;
  const so = (s.auth as { oauth: Record<string, unknown> }).oauth;
  assert.equal(isStandardTemplateSave({ ...s, auth: { type: "oauth2", oauth: { ...so, tokenPrefix: "Bearer" } } }), false);
});
