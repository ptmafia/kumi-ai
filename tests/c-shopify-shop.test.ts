/**
 * C 成熟连接 Task 3（设计 §2.1、§4「抽屉 · 店铺地址」）：Shopify 内置模板没写店铺时用占位店铺，人在「去连接」第一步填店铺地址。
 * 店铺地址认 xxx、xxx.myshopify.com、带 https 的后台地址、admin.shopify.com/store/xxx；自定义域名给出要 myshopify.com 地址的说法。
 * PUT /integrations/:id/shop：编辑者以上、只认按 Shopify 内置模板建的集成，地址与令牌地址一起换（版本保留）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { normalizeShop } from "../shared/shopify-shop.ts";
import { standardIntegration } from "../shared/connect-first.ts";

await setupTestDb("c-shopify-shop");
const { _setDnsLookupForTests } = await import("../server/network.ts");
_setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
const app = await startApp();
after(async () => {
  _setDnsLookupForTests(undefined);
  await app.close();
  await teardownTestDb();
});

test("normalizeShop：各种写法认出店铺名；自定义域名、乱写给出原因", () => {
  for (const x of ["acme", "ACME.myshopify.com", " https://acme.myshopify.com/admin/orders ", "https://admin.shopify.com/store/acme/orders", "admin.shopify.com/store/acme"]) assert.deepEqual(normalizeShop(x), { shop: "acme" }, x);
  assert.deepEqual(normalizeShop("www.acme.com"), { error: "custom_domain" });
  assert.deepEqual(normalizeShop("https://shop.acme.co.jp"), { error: "custom_domain" });
  assert.deepEqual(normalizeShop("a b"), { error: "format" });
  assert.deepEqual(normalizeShop(""), { error: "format" });
});

test("PUT /integrations/:id/shop：换成真实店铺（地址与令牌地址一起换、版本不变）；查看者 403；不是 Shopify 模板 400；格式不对 400", async () => {
  const def = standardIntegration("shopify")!;
  const r = await app.request("/resources", "POST", { kind: "integration", name: def.name, data: { ...def, status: "draft" } });
  assert.equal(r.status, 201, r.text);
  const id = r.body.id as string;
  const ok = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "https://admin.shopify.com/store/acme" });
  assert.equal(ok.status, 200, ok.text);
  const full = (await app.request(`/resources/${id}`)).body as { data: { baseUrl: string; auth: { oauth: { tokenUrl: string } } } };
  assert.equal(full.data.baseUrl, "https://acme.myshopify.com/admin/api/2026-10");
  assert.equal(full.data.auth.oauth.tokenUrl, "https://acme.myshopify.com/admin/oauth/access_token");
  const bad = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "www.acme.com" });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /myshopify\.com/);
  const viewer = await app.addMember("viewer");
  const denied = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "other" }, viewer);
  assert.equal(denied.status, 403, denied.text);
  const meta = standardIntegration("meta")!;
  const m = await app.request("/resources", "POST", { kind: "integration", name: meta.name, data: { ...meta, status: "draft" } });
  const notShop = await app.request(`/integrations/${m.body.id}/shop`, "PUT", { shop: "acme" });
  assert.equal(notShop.status, 400, notShop.text);
});
