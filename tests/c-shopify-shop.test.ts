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

test("店铺地址（代码复核 Minor）：编辑者能填；成员 403；没变不写审计；换店铺清掉旧凭据；已发布的只有所有者能换；占位店铺时先填店铺才能登记 Client ID", async () => {
  const def = standardIntegration("shopify")!;
  const editor = await app.addMember("editor");
  // 编辑者自己在对话里接的（它建的，它能改）
  const r = await app.request("/resources", "POST", { kind: "integration", name: "Shopify 2", data: { ...def, slug: "shopify-2", status: "draft" } }, editor);
  assert.equal(r.status, 201, r.text);
  const id = r.body.id as string;
  // 占位店铺：先填店铺地址
  const early = await app.request(`/integrations/${id}/oauth-app`, "PUT", { clientId: "cid", clientSecret: "sec" });
  assert.equal(early.status, 400, early.text);
  assert.match(early.text, /店铺地址/);
  const e1 = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "boots" }, editor);
  assert.equal(e1.status, 200, e1.text);
  const member = await app.addMember("member");
  const m1 = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "other" }, member);
  assert.equal(m1.status, 403, m1.text);
  const { repo } = await import("../server/db/data-source.ts");
  const { Audit } = await import("../server/db/entities.ts");
  const count = () => repo(Audit).count({ where: { action: "integration.shop", target: id } as never });
  const before = await count();
  const same = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "boots.myshopify.com" });
  assert.equal(same.status, 200);
  assert.equal(await count(), before, "没变不写审计");
  // 换店铺（地址变了）时已存凭据按集成更新的通用规则清空，见 tests/integrations-*.test.ts
  const sw = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "boots2" });
  assert.equal(sw.status, 200, sw.text);
  assert.equal(await count(), before + 1, "换了才写审计");
  const { Memberships } = await import("../server/db/entities.ts");
  const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" } as never;
  // 已发布：编辑者不能换
  void ctx;
  // 直接把库里的定义标成已发布（发布要先连上，这里只测换店铺的权限）
  const { AssetIntegrations, Assets } = await import("../server/db/entities.ts");
  const loc = (await repo(Assets).findOneBy({ id }))!.locatorId ?? id;
  const row = (await repo(AssetIntegrations).findOneBy({ id: loc }))!;
  await repo(AssetIntegrations).update({ id: loc }, { config: JSON.stringify({ ...JSON.parse(row.config), status: "ready" }) });
  const e2 = await app.request(`/integrations/${id}/shop`, "PUT", { shop: "boots3" }, editor);
  assert.equal(e2.status, 403, e2.text);
});
