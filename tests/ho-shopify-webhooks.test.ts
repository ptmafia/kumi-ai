/**
 * 托管 Shopify 应用的 webhook 与 App URL（docs/superpowers/specs/2026-10-27-ho-design.md §2.4）：
 * 一个地址收 app/uninstalled 与三个强制合规主题；先用原始请求体验 X-Shopify-Hmac-Sha256（不过 401）；
 * 只动所有工作空间里「走托管、店铺是这一家」的 Shopify 集成——别的店、自带凭据的不碰。
 * App URL：HMAC 对 → 跳回 Kumi；不对 → 400。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1,localhost";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, countRows } from "./helpers/db.ts";
import { HOSTED_ENV, shopifyBodyHmac, shopifyQueryHmac } from "./helpers/fake-platform-oauth.ts";

await setupTestDb("ho-shopify-webhooks");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { encrypt, decrypt, addResource } = await import("../server/store");
const { standardIntegration } = await import("../shared/connect-first.ts");
const net = await import("../server/network.ts");
net._setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
Object.assign(process.env, HOSTED_ENV, { KUMI_PUBLIC_URL: base });
after(async () => {
  net._setDnsLookupForTests(undefined);
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const W1 = "ws_hook_1";
const W2 = "ws_hook_2";
const W3 = "ws_hook_3";
for (const [ws, u] of [[W1, "u_hook_1"], [W2, "u_hook_2"], [W3, "u_hook_3"]]) await seedWorkspace({ workspaceId: ws, userId: u, name: ws });
const ctxOf = (ws: string, u: string) => ({ workspaceId: ws, userId: u, role: "owner" as const });
const TOKENS = { oauth: { accessToken: "shpat_live-1", refreshToken: "shprt_live-1", expiresAt: Date.now() + 3600_000 } };
/** 授权成功时写进信封的店铺记号（只有这样的集成才算这家店的安装） */
const tokensFor = (shop: string) => ({ ...TOKENS, hostedShop: shop });
const make = async (ws: string, u: string, shop: string, o: { own?: boolean } = {}) => {
  const { name, ...data } = standardIntegration("shopify", { shop })!;
  if (o.own) (data.auth.oauth as any).clientId = "merchant-own-app";
  const r = await addResource(ctxOf(ws, u), "integration", `${name} ${shop}`, { ...data, slug: `shopify-${shop}`, status: "ready" } as any, JSON.stringify(o.own ? { clientSecret: "own-secret-123", ...TOKENS } : tokensFor(shop)));
  return r.id as string;
};
const envelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};
const hosted1 = await make(W1, "u_hook_1", "acme");
const hosted2 = await make(W2, "u_hook_2", "acme");
const otherShop = await make(W1, "u_hook_1", "beta-shop");
const ownApp = await make(W3, "u_hook_3", "acme", { own: true });

/** 同步下来的记录（S 按需同步存成本体对象，origin = sync） */
let seq = 0;
const synced = async (ws: string, type: string, value: Record<string, unknown>, source = "shopify_orders") => {
  const id = `obj_${++seq}`.padEnd(24, "0").slice(0, 24);
  await insertRow("onto_objects", { id, workspaceId: ws, ontologyId: "core", type, key: String(++seq), value: JSON.stringify(value), sealed: null, valueHash: "h" + seq, origin: "sync", sources: JSON.stringify([{ source, fetchedAt: 1 }]), version: 1, createdAt: 1, updatedAt: 1, sourceUpdatedAt: null, syncedAt: 1, createdBy: "system", updatedBy: "system", deletedAt: null, deletedReason: null, expiresAt: null });
  return id;
};
const cust777 = await synced(W1, "customer", { customer_id: "777", orders_count: 3 }, "shopify_customers");
const cust888 = await synced(W1, "customer", { customer_id: "888", orders_count: 1 }, "shopify_customers");
const order1 = await synced(W1, "order", { order_id: "5001", customer_id: "777", total: 10 });
const order2 = await synced(W1, "order", { order_id: "5002", customer_id: "888", total: 20 });
const metaRow = await synced(W1, "campaign", { campaign_id: "777" }, "meta_campaigns");
const w3Cust = await synced(W3, "customer", { customer_id: "777" }, "shopify_customers");

const hook = async (topic: string, payload: unknown, o: { shop?: string; hmac?: string } = {}) => {
  const body = JSON.stringify(payload);
  const r = await fetch(base + "/api/integrations/shopify/webhooks", {
    method: "POST",
    headers: { "content-type": "application/json", "x-shopify-topic": topic, "x-shopify-shop-domain": o.shop ?? "acme.myshopify.com", "x-shopify-hmac-sha256": o.hmac ?? shopifyBodyHmac(body), "x-shopify-webhook-id": `wh-${Math.random()}` },
    body,
  });
  return { status: r.status, text: await r.text() };
};

test("签名不对 / 没签 / 店铺域名不合法：401 / 400，什么都不动", async () => {
  assert.equal((await hook("app/uninstalled", { myshopify_domain: "acme.myshopify.com" }, { hmac: shopifyBodyHmac("{}") })).status, 401);
  assert.equal((await hook("app/uninstalled", { myshopify_domain: "acme.myshopify.com" }, { hmac: "" })).status, 401);
  assert.equal((await hook("app/uninstalled", {}, { shop: "acme.evil.com" })).status, 400);
  assert.ok((await envelope(hosted1)).oauth, "令牌还在");
});

test("customers/data_request：给这家店（托管）所在工作空间的所有者发通知、记审计；别的空间不发", async () => {
  const r = await hook("customers/data_request", { shop_id: 1, shop_domain: "acme.myshopify.com", customer: { id: 777, email: "a@b.c", phone: "123" }, orders_requested: [5001], data_request: { id: 9 } });
  assert.equal(r.status, 200, r.text);
  const n1 = await findRows("notifications", { workspaceId: W1, userId: "u_hook_1", kind: "shopify_privacy" });
  assert.equal(n1.length, 1);
  const d = JSON.parse(n1[0].data);
  assert.equal(d.topic, "data_request");
  assert.equal(d.shop, "acme.myshopify.com");
  assert.equal(d.customer, "777");
  assert.ok(!n1[0].data.includes("a@b.c"), "通知里不放客户邮箱");
  assert.equal((await findRows("notifications", { workspaceId: W2, kind: "shopify_privacy" })).length, 1);
  assert.equal((await findRows("notifications", { workspaceId: W3, kind: "shopify_privacy" })).length, 0, "自带凭据的不是 Kumi 应用的数据");
  const a = await findRows("audit", { workspaceId: W1, action: "shopify.privacy.data_request" });
  assert.equal(a.length, 1);
  assert.ok(!a[0].detail.includes("a@b.c"));
});

test("customers/redact：删掉这个客户同步下来的记录与要抹掉的订单；别的客户、别的平台、自带凭据空间不动", async () => {
  const r = await hook("customers/redact", { shop_id: 1, shop_domain: "acme.myshopify.com", customer: { id: 777, email: "a@b.c" }, orders_to_redact: [5001] });
  assert.equal(r.status, 200, r.text);
  assert.equal(await findRow("onto_objects", { id: cust777 }), null);
  assert.equal(await findRow("onto_objects", { id: order1 }), null);
  assert.ok(await findRow("onto_objects", { id: cust888 }));
  assert.ok(await findRow("onto_objects", { id: order2 }));
  assert.ok(await findRow("onto_objects", { id: metaRow }), "Meta 的同一个编号不动");
  assert.ok(await findRow("onto_objects", { id: w3Cust }), "自带凭据的空间不动");
  assert.equal((await findRows("audit", { workspaceId: W1, action: "shopify.privacy.customers_redact" })).length, 1);
  // 重发一次（Shopify 会重试）：照样 200
  assert.equal((await hook("customers/redact", { shop_domain: "acme.myshopify.com", customer: { id: 777 }, orders_to_redact: [5001] })).status, 200);
});

test("app/uninstalled：这家店的托管集成（两个工作空间）令牌删掉、需要重新授权，所有者收到通知；别的店、自带凭据的不动", async () => {
  const r = await hook("app/uninstalled", { id: 1, myshopify_domain: "acme.myshopify.com" });
  assert.equal(r.status, 200, r.text);
  for (const id of [hosted1, hosted2]) {
    const env = await envelope(id);
    assert.equal(env.oauth, undefined);
    assert.equal(env.needsReauth, true);
  }
  assert.ok((await envelope(otherShop)).oauth, "别的店不动");
  assert.ok((await envelope(ownApp)).oauth, "商家自己的应用不动");
  const n = await findRows("notifications", { workspaceId: W1, kind: "shopify_privacy" });
  assert.ok(n.some((x: any) => JSON.parse(x.data).topic === "uninstalled"));
});

test("shop/redact：删掉这家店（托管）所在空间同步下来的 Shopify 记录与凭据；别的平台的记录不动", async () => {
  const r = await hook("shop/redact", { shop_id: 1, shop_domain: "acme.myshopify.com" });
  assert.equal(r.status, 200, r.text);
  assert.equal(await findRow("onto_objects", { id: cust888 }), null);
  assert.equal(await findRow("onto_objects", { id: order2 }), null);
  assert.ok(await findRow("onto_objects", { id: metaRow }));
  assert.ok(await findRow("onto_objects", { id: w3Cust }));
  assert.equal(await envelope(hosted1), null, "凭据整份清掉");
  assert.equal((await findRows("audit", { workspaceId: W1, action: "shopify.privacy.shop_redact" })).length, 1);
});

test("没配 Kumi 的 Shopify 应用：webhook 地址 404", async () => {
  const saved = process.env.KUMI_SHOPIFY_CLIENT_SECRET;
  delete process.env.KUMI_SHOPIFY_CLIENT_SECRET;
  try {
    assert.equal((await hook("shop/redact", { shop_domain: "acme.myshopify.com" })).status, 404);
  } finally {
    process.env.KUMI_SHOPIFY_CLIENT_SECRET = saved;
  }
});

test("App URL：HMAC 对 → 跳回 Kumi 的连接页；不对 → 400", async () => {
  const p: Record<string, string> = { host: "YWRtaW4", shop: "acme.myshopify.com", timestamp: String(Math.floor(Date.now() / 1000)) };
  p.hmac = shopifyQueryHmac(p, HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET);
  const ok = await fetch(base + "/api/integrations/shopify/launch?" + new URLSearchParams(p), { redirect: "manual" });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get("location"), base + "/#/connections/integrations");
  const bad = await fetch(base + "/api/integrations/shopify/launch?" + new URLSearchParams({ ...p, hmac: "0".repeat(64) }), { redirect: "manual" });
  assert.equal(bad.status, 400);
  assert.equal(await countRows("audit", { action: "integration.authorize.complete" }), 0, "App URL 不改任何状态");
});

test("安全复核 H1：请求体不是 JSON、请求体里的店铺和请求头不一致、主题不认识——都 400，什么都不动（借查询签名换编码伪造请求体不行）", async () => {
  const id = await make(W2, "u_hook_2", "victim-shop");
  const before = await envelope(id);
  // 攻击者在自己店铺走一次安装拿到的查询签名：消息是 k=v&… 串，十六进制 → base64 就能当请求体签名
  const p: Record<string, string> = { code: "x", host: "aA", shop: "attacker.myshopify.com", state: "s", timestamp: String(Math.floor(Date.now() / 1000)) };
  const msg = Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join("&");
  const forged = Buffer.from(shopifyQueryHmac(p, HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET), "hex").toString("base64");
  const r1 = await fetch(base + "/api/integrations/shopify/webhooks", { method: "POST", headers: { "x-shopify-topic": "shop/redact", "x-shopify-shop-domain": "victim-shop.myshopify.com", "x-shopify-hmac-sha256": forged }, body: msg });
  assert.equal(r1.status, 400, "请求体不是 JSON");
  assert.equal((await hook("shop/redact", { shop_domain: "attacker.myshopify.com" }, { shop: "victim-shop.myshopify.com" })).status, 400, "请求体的店铺与请求头不一致");
  assert.equal((await hook("app/uninstalled", { myshopify_domain: "attacker.myshopify.com" }, { shop: "victim-shop.myshopify.com" })).status, 400);
  assert.equal((await hook("shop/redact", {}, { shop: "victim-shop.myshopify.com" })).status, 400, "缺店铺字段");
  assert.equal((await hook("orders/create", { shop_domain: "victim-shop.myshopify.com" }, { shop: "victim-shop.myshopify.com" })).status, 400, "不认识的主题");
  assert.deepEqual(await envelope(id), before, "受害店铺的凭据没动");
});

test("安全复核 M1：只授权过这家店（信封里记了店铺）的工作空间才算：只填了店铺名、没授权过的收不到通知、也不被动", async () => {
  const lurker = await make(W3, "u_hook_3", "gamma-shop");
  const real = await make(W1, "u_hook_1", "gamma-shop");
  const { encrypt: enc } = await import("../server/store");
  const { updateRows } = await import("./helpers/db.ts");
  // 授权成功时写进信封的店铺记号（真实店铺）；W3 那个从没授权过：信封里没有
  const loc = (await findRow("assets", { id: real }))!.locatorId;
  await updateRows("asset_integrations", { id: loc }, { secret: enc(JSON.stringify({ ...TOKENS, hostedShop: "gamma-shop" })) });
  const lloc = (await findRow("assets", { id: lurker }))!.locatorId;
  await updateRows("asset_integrations", { id: lloc }, { secret: null });
  const n3 = (await findRows("notifications", { workspaceId: W3, kind: "shopify_privacy" })).length;
  const r = await hook("customers/data_request", { shop_domain: "gamma-shop.myshopify.com", customer: { id: 5 } }, { shop: "gamma-shop.myshopify.com" });
  assert.equal(r.status, 200);
  assert.equal((await findRows("notifications", { workspaceId: W3, kind: "shopify_privacy" })).length, n3, "没授权过的空间收不到");
  assert.ok((await findRows("notifications", { workspaceId: W1, kind: "shopify_privacy" })).some((x: any) => JSON.parse(x.data).shop === "gamma-shop.myshopify.com"));
});
