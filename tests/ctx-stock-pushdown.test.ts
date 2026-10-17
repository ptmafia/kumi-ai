/**
 * 库存按商品查要快、要对（演示缺陷 10/15）：真实店铺 1000+ 款式时，按商品问库存不能翻全店。
 * - 按商品问库存一次 Shopify 调用直接读（get_product_inventory：handle:a,b 或 (id:1 OR id:2)，商品连同款式）；按商品名先在商品里找到这几件再直接读；
 *   集成里没有这个动作时款式按商品编号下推（product_ids:1,2，见 ctx-demo-v9.test.ts）；
 * - 同名商品三件（在售 / 在售 / 草稿）：按名称算只算在售的两件；按其中一件（链接名、编号、商品 _oid）算只算那一件；
 * - 筛选属性写成标题或同义词（product_name、商品名）也认；商品编号写成数字或 gid 也认；
 * - 同名候选带区分字段（链接名、编号、状态、库存）；stock() 与主推商品库存只取相关商品的款式。
 * 假平台：每个不带条件的款式请求慢 800ms（模拟大店翻页），带条件的 50ms。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ctx-stock-pushdown");
const fake = await startFakePlatforms();
after(async () => {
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
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { resolveEntity } = await import("../server/ontology/resolve.ts");
const { campaignStock } = await import("../server/ontology/context/stock.ts");
const { campaignActionWarnings } = await import("../server/ontology/context/attach.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const app = await startApp();
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

// ---------------------------------------------------------------- 店铺：400 件商品各 3 款 + 同名的三件 Regina
const REGINA = "[Regina Pro] スクエアトゥ ロングブーツ";
const products: { id: string; handle: string; title: string; status: string; qty: number[] }[] = [
  { id: "9101", handle: "boots-reginapro-black", title: REGINA, status: "ACTIVE", qty: [1000, 1000, 583] },
  { id: "9102", handle: "boots-reginapro-blackrubyred", title: REGINA, status: "ACTIVE", qty: [600, 735] },
  { id: "9103", handle: "boots-reginapro-richgreygreen", title: REGINA, status: "DRAFT", qty: [0, 0] },
];
for (let i = 0; i < 400; i++) products.push({ id: String(10000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 7, 3, 10] });
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "靴", vendor: "K", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `款${i}`, displayName: `${p.title} - 款${i}`, sku: `${p.handle}-${i}`, price: "100.00", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "靴", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
// 不带条件的款式请求（翻全店）每页慢 800ms，带条件的 50ms
fake.delayFn.shopify = (c) => (/productVariants\(/.test(String(c.body?.query ?? "")) && !String(c.body?.variables?.query ?? "").trim() ? 800 : 50);
seedDouble11(fake);
const LINK: Record<string, string> = { m1: "https://shop.example.com/products/boots-reginapro-black" };
for (const c of fake.meta.campaigns) {
  const k = Object.keys(LINK).find((x) => metaCampaignId(x) === c.id);
  Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), ...(k ? { ads: { data: [{ id: "a1", creative: { object_story_spec: { link_data: { link: LINK[k] } } } }] } } : {}) });
}

const defs = fake.integrations();
await addResource(ctx, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
{
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
}
const coreId = (await getOntology(ctx, "core")).id;
const rt = await loadRuntime(ctx, { ids: [coreId] });

const variantCalls = () => fake.callsOf("shopify").filter((c) => /productVariants\(/.test(String(c.body?.query ?? "")));
const isInventory = (c: { body?: { query?: unknown } }) => /KumiGetProductInventory/.test(String(c.body?.query ?? ""));
const productCalls = () => fake.callsOf("shopify").filter((c) => /\bproducts\(/.test(String(c.body?.query ?? "")) && !isInventory(c));
/** 按商品直接读库存（variables.query） */
const inventoryCalls = () => fake.callsOf("shopify").filter(isInventory).map((c) => c.body.variables.query);
const fresh = () => {
  fake.reset();
  invalidateLiveCache(ws);
  fake.delayFn.shopify = (c) => (/productVariants\(/.test(String(c.body?.query ?? "")) && !String(c.body?.variables?.query ?? "").trim() ? 800 : 50);
};
const PERIOD = { from: "2026-10-01", to: "2026-10-15" };
const stock = async (filters: Record<string, unknown>) => (await computeMetric(ctx, rt, { metric: "stock_units", period: PERIOD, filters })).total.value;

test("按商品链接名算库存：一次调用直接读这一件（handle:…），不查商品编号、不翻款式；几百毫秒内完成，数对（2583）", async () => {
  fresh();
  const t0 = Date.now();
  assert.equal(await stock({ product_handle: "boots-reginapro-black" }), 2583);
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `按商品查要快：${ms}ms`);
  assert.deepEqual(inventoryCalls(), ["handle:boots-reginapro-black"]);
  assert.equal(productCalls().length + variantCalls().length, 0);
});

test("按商品编号（数字、gid 都认）直接读；同一批的三个库存指标共用一次取数（第二、三个命中缓存）", async () => {
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    assert.equal(await stock({ product_id: 9102 }), 1335);
    assert.equal(await stock({ product_id: "gid://shopify/Product/9102" }), 1335);
    assert.deepEqual([...new Set(inventoryCalls())], ["(id:9102)"]);
    assert.equal(variantCalls().length, 0);
    // 同一个商品的三个库存指标：第一个取数，另外两个命中缓存
    fresh();
    const f = { product_id: "9102" };
    assert.equal(await stock(f), 1335);
    assert.equal((await computeMetric(ctx, rt, { metric: "out_of_stock_variants", period: PERIOD, filters: f })).total.value, 0);
    assert.equal((await computeMetric(ctx, rt, { metric: "low_stock_variants", period: PERIOD, filters: f })).total.value, 0);
    assert.equal(inventoryCalls().length, 1, "同样的条件只取一次");
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("同名商品三件：按名称算只算在售的两件（2583 + 1335）、草稿不算；按其中一件（商品 _oid）算只算那一件", async () => {
  fresh();
  assert.equal(await stock({ product_title: REGINA }), 3918);
  // 商品名不下推（Shopify 按词匹配可能漏）：商品取回来精确筛，找到的三件一次直接读
  assert.deepEqual(inventoryCalls(), ["(id:9101 OR id:9102 OR id:9103)"]);
  assert.equal(variantCalls().length, 0);
  const status = await computeMetric(ctx, rt, { metric: "stock_units", period: PERIOD, filters: { product_title: REGINA }, groupBy: ["product_handle", "product_status"] });
  assert.deepEqual(
    status.rows.map((r) => [r.group.product_handle, r.group.product_status, r.value]).sort(),
    [
      ["boots-reginapro-black", "active", 2583],
      ["boots-reginapro-blackrubyred", "active", 1335],
    ],
  );
  fresh();
  const oid = objectId(ws, "product", "boots-reginapro-blackrubyred");
  assert.equal(await stock({ product: oid }), 1335);
  assert.equal(variantCalls().length, 0, "没有翻全店");
  assert.equal(inventoryCalls().length, 1);
});

test("真实复测 r3 q4b：按商品名「包含」算库存（按商品、商品名称分组）——先在商品里找到这几件再直接读，不翻全店款式、不判成没取全", async () => {
  fresh();
  const r = await computeMetric(ctx, rt, { metric: "stock_units", period: PERIOD, filters: { product_title: { contains: "Regina Pro" } }, groupBy: ["product", "product_title"] });
  assert.equal(r.total.value, 3918);
  assert.equal(r.truncated, false);
  assert.equal(r.rows.length, 2, "草稿那件不算");
  assert.deepEqual(inventoryCalls(), ["(id:9101 OR id:9102 OR id:9103)"]);
  assert.equal(variantCalls().length, 0, "没有翻全店款式");
  // 名称里只差大小写也认（包含不分大小写）；一个字的「包含」不先查（太宽）
  fresh();
  assert.equal((await computeMetric(ctx, rt, { metric: "stock_units", period: PERIOD, filters: { product_title: { contains: "regina pro" } } })).total.value, 3918);
  assert.equal(variantCalls().length, 0);
});

test("筛选属性写成标题或同义词（product_name、商品名）也认；写错了报错里列出能用的属性", async () => {
  fresh();
  const r = await fetchLive(ctx, rt, "product_variant", { where: { product_name: REGINA } });
  assert.equal(new Set(r.rows.map((x) => x.product_handle)).size, 3);
  const r2 = await fetchLive(ctx, rt, "product_variant", { where: { 商品名: REGINA, product_status: "active" } });
  assert.equal(new Set(r2.rows.map((x) => x.product_handle)).size, 2);
  // 商品状态在读回来的款式上筛（直接读按商品取全部款式）
  assert.equal(inventoryCalls().at(-1), "(id:9101 OR id:9102 OR id:9103)");
  assert.equal(variantCalls().length, 0);
  await assert.rejects(() => fetchLive(ctx, rt, "product_variant", { where: { colour: "红" } }), (e: { params?: Record<string, string> }) => /product_handle/.test(String(e.params?.names)));
});

test("同名候选带区分字段：链接名、状态、库存（提问卡照写，用户选了按那个 _oid 算）", async () => {
  fresh();
  const res = await resolveEntity(ctx, rt, { text: REGINA, type: "product" });
  assert.equal(res.candidates.length, 3);
  assert.equal(res.ambiguous, true);
  const d = Object.fromEntries(res.candidates.map((c) => [String(c.detail?.["商品链接名"]), c.detail]));
  assert.equal(d["boots-reginapro-black"]?.["商品状态"], "在售");
  assert.equal(d["boots-reginapro-richgreygreen"]?.["商品状态"], "草稿");
  assert.equal(d["boots-reginapro-blackrubyred"]?.["库存合计"], 1335);
});

test("主推商品库存（stock() 与回答附带共用）：落地页对上的那一件一次直接读，不另取商品、不翻全店", async () => {
  fresh();
  const t0 = Date.now();
  const r = await campaignStock(ctx, rt, [{ name: "双11 Meta m1", id: metaCampaignId("m1") }]);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(r.items[0].products[0]?.handle, "boots-reginapro-black");
  assert.equal(r.items[0].products[0]?.available, 2583);
  assert.equal(r.items[0].products[0]?.title, REGINA);
  assert.deepEqual(inventoryCalls(), ["handle:boots-reginapro-black"]);
  assert.equal(productCalls().length + variantCalls().length, 0, "商品从直接读的结果拼，不另取");
});

test("大店整店的数照样对（不按商品筛时才翻全店）", async () => {
  fresh();
  fake.delayFn.shopify = () => 0;
  const all = await computeMetric(ctx, rt, { metric: "out_of_stock_variants", period: PERIOD });
  // 400 件里 i % 7 == 0 的第一款缺货：58 件；Regina 草稿那件不算
  assert.equal(all.total.value, 58);
  assert.equal(all.truncated, false);
});

test("确认卡的库存提醒限时到了：返回空，底层取数跟着中止（到平台的请求在 1 秒内断开，不在后台接着跑完）", async () => {
  fresh();
  fake.delayFn.meta = () => 5000;
  const t0 = Date.now();
  assert.deepEqual(await campaignActionWarnings(ctx, rt, "pause_campaign", "anything", { timeoutMs: 300 }), []);
  assert.ok(Date.now() - t0 < 1000, "到时就返回");
  const metaCall = fake.callsOf("meta")[0];
  assert.ok(metaCall, "取数已经发出");
  for (let i = 0; i < 20 && !metaCall.abortedAt; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(metaCall.abortedAt && metaCall.abortedAt - t0 < 300 + 1000, "到平台的请求在限时后 1 秒内断开");
});
