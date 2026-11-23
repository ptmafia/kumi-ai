/**
 * A/B 测试结论回流：不是企划做成的页面，按投到这一页的广告活动找主推商品（计划 2026-11-22-ptengine-native Task 24 评审 M-6；server/abtests/learning.ts adProducts）。
 * 假 Meta / Shopify（tests/helpers/fake-ad-platforms.ts）+ DTC 模板的公共本体（活动、活动落地页、商品、款式）+「活动主推商品」对照表：
 *   - 活动落地页是商品页：按商品链接名找到主推商品（落地页带查询串也对得上）；
 *   - 不是商品页：按对照表找；几个活动投到同一页、几件商品：按活动顺序、去重（页面地址的结尾斜杠不影响）；
 *   - 没有活动投到这页 / Meta 取数出错：返回空；超时：到时返回空（默认 6 秒，这里用短的）；
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "3000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("abtests-learning-products");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { defineContextType } = await import("../server/ontology/context/tools.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const L = await import("../server/abtests/learning.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };

// 假平台：双 11 的 Meta 活动；m1 投商品页（带 utm）、m2 / m3 投同一个活动页（m3 的地址多一个结尾斜杠）
seedDouble11(fake);
const PRODUCT_PAGE = "https://shop.example.com/products/linen-shirt";
const EVENT_PAGE = "https://shop.example.com/pages/d11";
const LINK: Record<string, string> = { m1: `${PRODUCT_PAGE}?utm_campaign=d11`, m2: EVENT_PAGE, m3: `${EVENT_PAGE}/` };
for (const c of fake.meta.campaigns) {
  const k = Object.keys(LINK).find((x) => metaCampaignId(x) === c.id);
  Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), ...(k ? { ads: { data: [{ id: `${c.id}9`, creative: { object_story_spec: { link_data: { link: LINK[k] } } } }] } } : {}) });
}
const PRODUCTS = [
  { id: "8001", handle: "linen-shirt", title: "亚麻衬衫" },
  { id: "8002", handle: "wool-scarf", title: "羊毛围巾" },
  { id: "8003", handle: "silk-dress", title: "真丝连衣裙" },
];
fake.shopify.products.splice(0, Infinity, ...PRODUCTS.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: "服装", vendor: "K", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", totalInventory: 10 })) as never[]);
fake.shopify.variants.splice(0, Infinity, ...PRODUCTS.map((p) => ({ id: `gid://shopify/ProductVariant/${p.id}0`, legacyResourceId: `${p.id}0`, title: "款0", displayName: `${p.title} - 款0`, sku: null, price: "100.00", availableForSale: true, inventoryQuantity: 10, inventoryItem: { tracked: true }, product: { id: `gid://shopify/Product/${p.id}`, handle: p.handle, title: p.title } })) as never[]);

const defs = fake.integrations();
await addResource(ctx, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
{
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, locale: "zh", timezone: "Asia/Shanghai" } as never);
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
}
// 「活动主推商品」对照表：m2 推羊毛围巾；m3 推羊毛围巾和真丝连衣裙
{
  const r = await defineContextType({ ctx, sessionId: "", runId: "" } as never, { template: "campaign_featured_product" } as never);
  assert.equal(r.published, true, r.pendingNote);
  const irt = await loadInstanceRuntime(ws);
  await insertObject(ctx, irt as never, r.type.name, { campaign: "双11 Meta m2", product: "羊毛围巾" });
  await insertObject(ctx, irt as never, r.type.name, { campaign: "双11 Meta m3", product: "羊毛围巾、真丝连衣裙" });
}
const fresh = () => invalidateLiveCache(ws);

test("活动落地页是商品页：按商品链接名找到主推商品（落地页带查询串、页面地址带结尾斜杠都对得上）", async () => {
  fresh();
  assert.deepEqual(await L.adProducts(ws, me, PRODUCT_PAGE), ["亚麻衬衫"]);
  fresh();
  assert.deepEqual(await L.adProducts(ws, me, `${PRODUCT_PAGE}/?from=ab`), ["亚麻衬衫"]);
});

test("不是商品页：按「活动主推商品」对照表找；两个活动投到同一页、三条对照：按活动顺序去重，得到两件", async () => {
  fresh();
  assert.deepEqual(await L.adProducts(ws, me, EVENT_PAGE), ["羊毛围巾", "真丝连衣裙"]);
});

test("取不到返回空：没有活动投到这页、没有地址、Meta 取数出错", async () => {
  fresh();
  assert.deepEqual(await L.adProducts(ws, me, "https://shop.example.com/pages/other"), []);
  assert.deepEqual(await L.adProducts(ws, me, null), []);
  assert.deepEqual(await L.adProducts(ws, me, "不是网址"), []);
  fresh();
  fake.fail.meta = { status: 500, times: 20 };
  try {
    assert.deepEqual(await L.adProducts(ws, me, EVENT_PAGE), []);
  } finally {
    delete fake.fail.meta;
  }
});

test("超时返回空：默认等 6 秒；取数比时限慢时到点就返回空，不等它", async () => {
  assert.equal(L.AD_PRODUCTS_TIMEOUT_MS, 6_000);
  fresh();
  const t0 = Date.now();
  assert.deepEqual(await L.adProducts(ws, me, EVENT_PAGE, { timeoutMs: 1 }), []);
  assert.ok(Date.now() - t0 < 1_000, "到点就返回");
});
