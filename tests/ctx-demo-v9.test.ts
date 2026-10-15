/**
 * 按演示空间的真实本体复现库存问题（10/16 真实复测会话 session_e20a…）：公共本体 v9 的已发布定义只读导出到
 * tests/fixtures/ontology/demo-core-v9.json（商品、商品款式、关系、指标、维度、背景信息类型原样）。
 * 假 Shopify：900 件商品、约 8100 个款式，其中同名的 Regina 五件（4 件在售、1 件草稿）排在后面；
 * 不带条件的款式请求每页慢 800ms（翻全店要一分多钟，和真实店一样会被 60 秒截止截断）。
 * 走真实会走的调用：resolve_entity → compute_metric(filters: { product: 对象编号 }) 能对上、只取这一件；
 * 按商品问库存时一次 Shopify 调用直接读（get_product_inventory：商品连同款式）；集成里没有这个动作时按商品编号下推款式；
 * 同一商品的三个库存指标只发一次请求；「主推商品」按本月主推的记录选定商品。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ctx-demo-v9");
const fake = await startFakePlatforms();
const app = await startApp();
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
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { resolveResult } = await import("../server/ontology/tools.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { fetchLive } = await import("../server/ontology/live.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

// ---------------------------------------------------------------- 店铺
const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
type P = { id: string; handle: string; title: string; status: string; qty: number[] };
const products: P[] = [];
for (let i = 0; i < 900; i++) products.push({ id: String(20000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 7, 3, 10, 20, 0, 6, 8, 9, 1] });
// 同名五件排在第 700 位以后（不在商品第一页）
const reginas: P[] = [
  { id: "9101", handle: "boots-reginapro-black", title: REGINA, status: "ACTIVE", qty: [1000, 1000, 583, 0, 0] },
  { id: "9102", handle: "boots-reginapro-blackrubyred", title: REGINA, status: "ACTIVE", qty: [600, 735, 2, 4] },
  { id: "9103", handle: "boots-reginapro-brown", title: REGINA, status: "ACTIVE", qty: [3, 50] },
  { id: "9104", handle: "boots-reginapro-beige", title: REGINA, status: "ACTIVE", qty: [5, 0, 70] },
  { id: "9105", handle: "boots-reginapro-richgreygreen", title: REGINA, status: "DRAFT", qty: [0, 0] },
];
products.splice(700, 0, ...reginas);
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${22 + i}cm`, displayName: `${p.title} - ${22 + i}cm`, sku: `${p.handle}-${i}`, price: "9900", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
assert.ok(fake.shopify.variants.length > 8000);
const SLOW = (c: { body?: { query?: unknown; variables?: { query?: unknown } } }) => (/productVariants\(/.test(String(c.body?.query ?? "")) && !String(c.body?.variables?.query ?? "").trim() ? 800 : 30);
fake.delayFn.shopify = SLOW;

// 集成：标识和演示空间一样（shopify、meta-ads-walkthrough8）
const defs = fake.integrations();
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, slug: "meta-ads-walkthrough8" }, defs.meta.secret);

// 公共本体：演示空间 v9 原样
{
  const def = JSON.parse(readFileSync(new URL("./fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
}
const coreId = (await getOntology(ctx, "core")).id;
const rt = await loadRuntime(ctx, { ids: [coreId] });
// 本月主推的记录（和演示空间的写法一样：名字后面括号里写颜色和链接名）
await insertObject(ctx, await loadInstanceRuntime(ws), "monthly_featured", { product: `${REGINA}（ブラック、リンク名 boots-reginapro-black）`, reason: "本月主推", start_date: "2026-10-01", end_date: "2026-10-31", source: "对话录入" });

const variantCalls = () => fake.callsOf("shopify").filter((c) => /productVariants\(/.test(String(c.body?.query ?? "")));
/** 按商品直接读库存的调用（variables.query） */
const inventoryCalls = () => fake.callsOf("shopify").filter((c) => /KumiGetProductInventory/.test(String(c.body?.query ?? ""))).map((c) => c.body.variables.query);
/** 这次所有 Shopify 调用：直接读写 inv:…，款式写 variants:…，商品写 products:… */
const shopifyCalls = () =>
  fake.callsOf("shopify").map((c) => {
    const q = String(c.body?.query ?? "");
    return `${/KumiGetProductInventory/.test(q) ? "inv" : /productVariants\(/.test(q) ? "variants" : /products\(/.test(q) ? "products" : "other"}:${String(c.body?.variables?.query ?? "")}`;
  });
const fullScans = () => variantCalls().filter((c) => !String(c.body?.variables?.query ?? "").trim());
const fresh = () => {
  fake.reset();
  invalidateLiveCache(ws);
  fake.delayFn.shopify = SLOW;
};
const PERIOD = { from: "2026-10-01", to: "2026-10-15" };
const three = async (filters: Record<string, unknown>) => {
  const out: Record<string, number | null> = {};
  for (const m of ["stock_units", "out_of_stock_variants", "low_stock_variants"]) {
    const r = await computeMetric(ctx, rt, { metric: m, period: PERIOD, filters });
    assert.equal(r.truncated, false, `${m} 不能被截断`);
    out[m] = r.total.value;
  }
  return out;
};

test("现象 1：resolve_entity 选定黑色 → compute_metric(filters: { product: 对象编号 }) 对得上，一次 Shopify 调用直接读这一件，三个指标共用，几秒内", async () => {
  fresh();
  const { out } = await resolveResult(ctx, rt, { text: REGINA, type: "product" });
  assert.equal(out.candidates.length, 5, JSON.stringify(out.candidates.map((c) => c.title)));
  const black = out.candidates.find((c) => c.detail?.["商品链接名"] === "boots-reginapro-black")!;
  assert.ok(black, JSON.stringify(out.candidates.map((c) => c.detail)));
  assert.equal(out.candidates.find((c) => c.detail?.["商品链接名"] === "boots-reginapro-richgreygreen")!.detail!["商品状态"], "草稿");
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    const t0 = Date.now();
    const v = await three({ product: black._oid });
    const ms = Date.now() - t0;
    // black：1000 + 1000 + 583 可售，两款缺货，没有低库存
    assert.deepEqual(v, { stock_units: 2583, out_of_stock_variants: 2, low_stock_variants: 0 });
    assert.ok(ms < 5000, `要几秒内：${ms}ms`);
    assert.equal(fullScans().length, 0, "不能翻全店");
    assert.deepEqual(shopifyCalls(), ["inv:handle:boots-reginapro-black"], "三个指标只发一次请求：按链接名直接读库存");
    // 真实会话的第 2、3 次：度量条件把记录都排除了（真是 0），不能说成「筛选值写法不对」
    const low = await computeMetric(ctx, rt, { metric: "low_stock_variants", period: PERIOD, filters: { product: black._oid } });
    assert.equal(low.total.value, 0);
    assert.ok(!JSON.stringify(low.warnings).includes("没对上"), JSON.stringify(low.warnings));
    // query_objects(where: { product: 对象编号 })：换成外键条件下推，只取这一件的款式
    const q = await fetchLive(ctx, rt, "product_variant", { where: { product: black._oid } });
    assert.deepEqual([...new Set(q.rows.map((r) => r.product_handle))], ["boots-reginapro-black"]);
    assert.equal(q.rows.length, 5);
    assert.equal(q.sources[0].via, "get_product_inventory");
    assert.equal(fullScans().length, 0);
    assert.equal(variantCalls().length, 0, "不翻款式");
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("现象 2：按商品名算——商品里按名称找出五件，再一次直接读这五件的库存（不翻全店款式），草稿不算；三个指标共用", async () => {
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    const t0 = Date.now();
    const v = await three({ product_title: REGINA });
    assert.ok(Date.now() - t0 < 8000, `要几秒内：${Date.now() - t0}ms`);
    // 在售四件：可售 2583 + 1341 + 53 + 75 = 4052；缺货 2 + 0 + 0 + 1 = 3；低库存 0 + 2（2、4）+ 1（3）+ 1（5）= 4
    assert.deepEqual(v, { stock_units: 4052, out_of_stock_variants: 3, low_stock_variants: 4 });
    assert.equal(fullScans().length, 0, "不能翻全店");
    assert.equal(variantCalls().length, 0, "不翻款式");
    // 商品按名称在商品里找（名称不下推：Shopify 的名称搜索按词匹配会漏），找到的五件按编号一次直接读
    assert.deepEqual(inventoryCalls(), ["(id:9101 OR id:9102 OR id:9103 OR id:9104 OR id:9105)"]);
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("现象 2（真实写法）：compute_metric(filters: { product: 商品名 })——按名称查出五件、按链接名下推；按商品分组时同名的几件带上链接名分得开", async () => {
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    const t0 = Date.now();
    const v = await three({ product: REGINA });
    assert.ok(Date.now() - t0 < 8000, `要几秒内：${Date.now() - t0}ms`);
    assert.deepEqual(v, { stock_units: 4052, out_of_stock_variants: 3, low_stock_variants: 4 });
    assert.equal(fullScans().length, 0, "不能翻全店");
    assert.equal(variantCalls().length, 0, "不翻款式");
    assert.equal(inventoryCalls().length, 1, "三个指标只发一次直接读");
    const g = await computeMetric(ctx, rt, { metric: "stock_units", period: PERIOD, filters: { product: REGINA }, groupBy: ["product"] });
    assert.deepEqual(Object.fromEntries(g.rows.map((r) => [(r.group.product as { title: string }).title, r.value])), {
      [`${REGINA}（boots-reginapro-beige）`]: 75,
      [`${REGINA}（boots-reginapro-black）`]: 2583,
      [`${REGINA}（boots-reginapro-blackrubyred）`]: 1341,
      [`${REGINA}（boots-reginapro-brown）`]: 53,
    });
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("现象 3：「主推商品「Regina…」现在库存怎么样」——同名五件，本月主推的记录写明 boots-reginapro-black，直接选它并说明依据，不再让用户选", async () => {
  fresh();
  const { out } = await resolveResult(ctx, rt, { text: REGINA, type: "product", context: `主推商品「${REGINA}」现在库存怎么样？` });
  assert.equal(out.coverage, "full", JSON.stringify(out));
  assert.equal(out.candidates[0].detail?.["商品链接名"], "boots-reginapro-black");
  assert.match(String(out.note), /本月主推/);
  // 没说「主推」时照旧让用户选（不擅自替用户定）
  const plain = await resolveResult(ctx, rt, { text: REGINA, type: "product", context: `「${REGINA}」现在库存怎么样？` });
  assert.equal(plain.out.coverage, "partial");
});

test("集成里没有 get_product_inventory（老集成）：按商品编号下推款式，照样不翻全店、数字一样；关掉直接读的开关也一样", async () => {
  const { resources: list, updateResource } = await import("../server/store.ts");
  const integ = (await list(ctx, "integration")).find((r) => (r.data as { slug?: string }).slug === "shopify")!;
  const data = integ.data as { actions: { name: string }[] };
  await updateResource(ctx, integ.id, integ.name, { ...data, actions: data.actions.filter((a) => a.name !== "get_product_inventory") });
  const { out } = await resolveResult(ctx, rt, { text: REGINA, type: "product" });
  const black = out.candidates.find((c) => c.detail?.["商品链接名"] === "boots-reginapro-black")!;
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    assert.deepEqual(await three({ product: black._oid }), { stock_units: 2583, out_of_stock_variants: 2, low_stock_variants: 0 });
    assert.equal(inventoryCalls().length, 0);
    assert.equal(fullScans().length, 0, "不能翻全店");
    assert.deepEqual(variantCalls().map((c) => c.body.variables.query), ["product_ids:9101"]);
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
    await updateResource(ctx, integ.id, integ.name, data);
  }
  fresh();
  process.env.ONTOLOGY_LIVE_DIRECT_INVENTORY = "0";
  try {
    const q = await fetchLive(ctx, rt, "product_variant", { where: { product_handle: "boots-reginapro-brown" } });
    assert.equal(q.rows.length, 2);
    assert.equal(inventoryCalls().length, 0);
    assert.deepEqual(shopifyCalls(), ["products:handle:boots-reginapro-brown", "variants:product_ids:9103"]);
  } finally {
    delete process.env.ONTOLOGY_LIVE_DIRECT_INVENTORY;
  }
});

test("直接读：一件商品款式超过 100 个时整次改走下推（不拼半截）；超过 5 件分批、每批一次", async () => {
  fresh();
  const big = { id: "9201", handle: "many-variants", title: "多款式商品" };
  const prod = { id: `gid://shopify/Product/${big.id}`, legacyResourceId: big.id, title: big.title, handle: big.handle, status: "ACTIVE", productType: "T", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null };
  fake.shopify.products.push({ ...prod, vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: 105 });
  const extra = Array.from({ length: 105 }, (_, i) => ({ id: `gid://shopify/ProductVariant/9201${i}`, legacyResourceId: `9201${i}`, title: `V${i}`, displayName: `多款式商品 - V${i}`, sku: `mv-${i}`, price: "1", availableForSale: true, inventoryQuantity: 1, product: prod }));
  fake.shopify.variants.push(...extra);
  try {
    const r = await fetchLive(ctx, rt, "product_variant", { where: { product_handle: big.handle }, engine: true });
    assert.equal(r.rows.length, 105);
    assert.deepEqual(shopifyCalls(), ["inv:handle:many-variants", "products:handle:many-variants", "variants:product_ids:9201", "variants:product_ids:9201"]);
    fresh();
    const handles = products.slice(0, 7).map((p) => p.handle);
    const r2 = await fetchLive(ctx, rt, "product_variant", { where: { product_handle: { in: handles } } });
    assert.equal(r2.rows.length, 7 * 9);
    assert.deepEqual(inventoryCalls(), [`handle:${handles.slice(0, 5).join(",")}`, `handle:${handles.slice(5).join(",")}`]);
    assert.equal(variantCalls().length, 0);
  } finally {
    fake.shopify.products.splice(fake.shopify.products.findIndex((p) => p.handle === big.handle), 1);
    fake.shopify.variants.splice(fake.shopify.variants.length - extra.length, extra.length);
  }
});
