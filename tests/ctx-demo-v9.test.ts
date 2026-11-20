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
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ctx-demo-v9");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const fake = await startFakePlatforms();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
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
  { id: "9101", handle: "boots-reginapro-black", title: REGINA, status: "ACTIVE", qty: [1000, 1000, 583] },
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
// 本月主推的记录（和演示空间的写法一样：名字后面括号里写颜色和链接名）。
// 起止日期跟着当月走（本体时区 Asia/Shanghai 的当月 1 号到最后一天）：写死日期过了那个月，「本月主推」就找不到它了
const [thisYear, thisMonth] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" }).format(new Date()).split("-").map(Number) as [number, number];
const monthStart = `${thisYear}-${String(thisMonth).padStart(2, "0")}-01`;
const monthEnd = `${thisYear}-${String(thisMonth).padStart(2, "0")}-${String(new Date(Date.UTC(thisYear, thisMonth, 0)).getUTCDate()).padStart(2, "0")}`;
await insertObject(ctx, await loadInstanceRuntime(ws), "monthly_featured", { product: `${REGINA}（ブラック、リンク名 boots-reginapro-black）`, reason: "本月主推", start_date: monthStart, end_date: monthEnd, source: "对话录入" });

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
    // black（和演示空间一样）：1000 + 1000 + 583 可售，没有缺货、没有低库存
    assert.deepEqual(v, { stock_units: 2583, out_of_stock_variants: 0, low_stock_variants: 0 });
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
    assert.equal(q.rows.length, 3);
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
    // 在售四件：可售 2583 + 1341 + 53 + 75 = 4052；缺货 0 + 0 + 0 + 1 = 1；低库存 0 + 2（2、4）+ 1（3）+ 1（5）= 4
    assert.deepEqual(v, { stock_units: 4052, out_of_stock_variants: 1, low_stock_variants: 4 });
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
    assert.deepEqual(v, { stock_units: 4052, out_of_stock_variants: 1, low_stock_variants: 4 });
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

test("现象 3：「主推商品「Regina…」现在库存怎么样」（声明 featured: true）——同名五件，本月主推的记录写明 boots-reginapro-black，直接选它并说明依据，不再让用户选", async () => {
  fresh();
  const { out } = await resolveResult(ctx, rt, { text: REGINA, type: "product", featured: true, context: `주력 상품「${REGINA}」재고는?` });
  assert.equal(out.coverage, "full", JSON.stringify(out));
  assert.equal(out.candidates[0].detail?.["商品链接名"], "boots-reginapro-black");
  assert.match(String(out.note), /本月主推/);
  // 没声明 featured 时照旧让用户选（不擅自替用户定；原话里写了「主推」也不猜）
  const plain = await resolveResult(ctx, rt, { text: REGINA, type: "product", context: `主推商品「${REGINA}」现在库存怎么样？` });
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
    assert.deepEqual(await three({ product: black._oid }), { stock_units: 2583, out_of_stock_variants: 0, low_stock_variants: 0 });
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

// ---------------------------------------------------------------- 只说「主推商品」：脚本化模型按真实复测里的几条路径走
const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "v9-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "库存助手", { prompt: "你是投放与库存助手", providerId: provider.id, model: "v9-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));
const QUESTION = "主推商品现在库存怎么样？";
const P = { from: "2026-10-01", to: "2026-10-15" };
const THREE = ["stock_units", "out_of_stock_variants", "low_stock_variants"];

/** 跑一轮：steps 每一步按前面的工具结果给出要调的工具（一步一个），返回每步的结果 */
async function run(steps: ((prev: any[]) => { name: string; args: Record<string, unknown> })[]) {
  const results: any[] = [];
  model.setScript("v9-model", (i: ScriptInput) => {
    results.splice(0, Infinity, ...i.toolResults.map((r) => jsonOf(r.content)));
    const n = i.toolResults.length;
    if (n < steps.length) {
      const c = steps[n](results);
      return { calls: [{ id: `c${n}`, name: c.name, args: c.args }] };
    }
    return { text: "好的" };
  });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const t0 = Date.now();
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: QUESTION });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  return { results, ms: Date.now() - t0 };
}
const totals = (rs: any[]) => Object.fromEntries(rs.map((r) => [r.metric.name, r.total.value]));

test("只说「主推商品」：resolve_entity(「主推商品」) 按本月主推记录直接给出黑色那件（链接名 / 状态 / 库存），三个指标按它算——共 2 次 Shopify 调用、不翻全店，2583 / 0 / 0", async () => {
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    const oid = (prev: any[]) => prev[0].candidates[0]._oid;
    const { results, ms } = await run([
      () => ({ name: "resolve_entity", args: { text: "主推商品", featured: true, context: QUESTION } }),
      ...THREE.map((m) => (prev: any[]) => ({ name: "compute_metric", args: { metric: m, periodKind: "calendar", period: P, filters: { product: oid(prev) } } })),
    ]);
    const res = results[0];
    assert.equal(res.coverage, "full", JSON.stringify(res));
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].type, "product");
    assert.equal(res.candidates[0].matchedBy, "context");
    assert.equal(res.candidates[0].detail["商品链接名"], "boots-reginapro-black");
    assert.equal(res.candidates[0].detail["商品状态"], "在售");
    assert.ok(Object.values(res.candidates[0].detail).includes(2583), JSON.stringify(res.candidates[0].detail));
    assert.match(res.note, /本月主推/);
    assert.deepEqual(totals(results.slice(1)), { stock_units: 2583, out_of_stock_variants: 0, low_stock_variants: 0 });
    assert.deepEqual(shopifyCalls(), ["products:handle:boots-reginapro-black", "inv:handle:boots-reginapro-black"]);
    assert.equal(fullScans().length, 0);
    assert.ok(ms < 10000, `${ms}ms`);
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("真实复测的弯路也都快速收敛：按链接名找商品、按「本月主推商品」找主推记录、按主推记录筛、声明 featured 直接算——每条都对上黑色那件，不翻全店", async () => {
  fresh();
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "60000";
  try {
    const { results } = await run([
      // 1. 链接名是商品主键：按主键一次取到
      () => ({ name: "resolve_entity", args: { text: "boots-reginapro-black", type: "product" } }),
      // 2. 限定主推记录类型：同样给出记录关联的商品
      () => ({ name: "resolve_entity", args: { text: "本月主推商品", type: "monthly_featured" } }),
      // 3. 不限类型按链接名：商品本身排第一
      () => ({ name: "resolve_entity", args: { text: "boots-reginapro-black" } }),
      // 4. 按主推记录筛：换成按它关联的商品
      () => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: P, filters: { monthly_featured: "本月" } } }),
      // 5. 声明主推（filters.featured，任何语言由模型写）：按主推那件算，不算全店
      () => ({ name: "compute_metric", args: { metric: "out_of_stock_variants", periodKind: "calendar", period: P, filters: { featured: true } } }),
      () => ({ name: "compute_metric", args: { metric: "low_stock_variants", periodKind: "calendar", period: P, filters: { featured: true } } }),
    ]);
    const [byHandle, byRecord, untyped, viaRecord, auto1, auto2] = results;
    assert.equal(byHandle.coverage, "full", JSON.stringify(byHandle));
    assert.equal(byHandle.candidates[0].title, REGINA);
    assert.equal(byHandle.candidates[0].matchedBy, "identifier");
    assert.equal(byRecord.coverage, "full", JSON.stringify(byRecord));
    assert.equal(byRecord.candidates[0]._oid, byHandle.candidates[0]._oid);
    assert.equal(untyped.coverage, "full", JSON.stringify(untyped.candidates.map((c: any) => [c.type, c.title, c.exact])));
    assert.equal(untyped.candidates[0]._oid, byHandle.candidates[0]._oid);
    assert.equal(viaRecord.total.value, 2583, JSON.stringify(viaRecord));
    assert.ok(JSON.stringify(viaRecord.warnings).includes("boots-reginapro-black") || JSON.stringify(viaRecord.warnings).includes("本月主推"), JSON.stringify(viaRecord.warnings));
    assert.equal(auto1.total.value, 0);
    assert.equal(auto2.total.value, 0);
    assert.ok(auto1.answerNotes.some((x: string) => /主推/.test(x)), JSON.stringify(auto1.answerNotes));
    assert.equal(fullScans().length, 0, "不能翻全店款式：" + JSON.stringify(shopifyCalls()));
    assert.ok(inventoryCalls().every((q) => q === "handle:boots-reginapro-black"), JSON.stringify(shopifyCalls()));
    assert.ok(fake.callsOf("shopify").length <= 8, JSON.stringify(shopifyCalls()));
  } finally {
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("没声明 featured 就算全店（原话里说了「主推」也不改筛选，审计 #10）；声明 featured（이번 달 주력 상품 / producto estrella / Hauptprodukt）按主推那件算；scope: all_variants 同名几件都算上（审计 #29）", async () => {
  const { metricResult } = await import("../server/ontology/tools.ts");
  fresh();
  fake.delayFn.shopify = () => 0;
  const all = await metricResult(ctx, rt, { metric: "out_of_stock_variants", period: P } as never, { userText: "主推商品缺货款数是多少？" });
  assert.ok((all.total.value ?? 0) > 10);
  assert.ok(!all.answerNotes.some((x: string) => /主推/.test(x)));
  fresh();
  const one = await metricResult(ctx, rt, { metric: "stock_units", period: P, filters: { featured: true } } as never, { userText: "이번 달 주력 상품 재고" });
  assert.equal(one.total.value, 2583);
  assert.ok(one.answerNotes.some((x: string) => /the featured item/.test(x)), JSON.stringify(one.answerNotes));
  fresh();
  const colors = await metricResult(ctx, rt, { metric: "stock_units", period: P, filters: { featured: true }, scope: "all_variants" } as never, { userText: "Bestand aller Farben zusammen" });
  assert.equal(colors.total.value, 4052, "在售四件：2583 + 1341 + 53 + 75");
  assert.ok(colors.answerNotes.some((x: string) => /the 5 same-name items/.test(x)), JSON.stringify(colors.answerNotes));
  // scope 不配 featured：退回（不悄悄只算一件）
  await assert.rejects(metricResult(ctx, rt, { metric: "stock_units", period: P, scope: "all_variants" } as never, {}), /scope \(mismatch\)/);
});


test("「如果主推商品「Regina…」缺货了就提醒我」：规则只盯黑色那件（type product、按链接名），确认卡写明盯的是哪件、链接名与现在库存；确认后只在这件缺货时提醒，别的商品缺货不提醒", async () => {
  await import("../server/ontology/instance-hooks.ts");
  const { OntoRules, Notifications } = await import("../server/db/entities.ts");
  const R = await import("../server/ontology/rules.ts");
  const { msgSay } = await import("../shared/ontology/readable.ts");
  fresh();
  let ruleResult: any = null;
  model.setScript("v9-model", (i: ScriptInput) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "r0", name: "resolve_entity", args: { text: "主推商品", featured: true, context: i.lastUser } }] };
    if (n === 1) {
      const handle = jsonOf(i.toolResults[0].content).candidates[0].detail["商品链接名"];
      return { calls: [{ id: "r1", name: "create_rule", args: { when: { type: "product", where: `handle == '${handle}' && stock() <= 0` } } }] };
    }
    ruleResult = jsonOf(i.toolResults[1].content);
    return { text: "好的，已经开始盯着了。" };
  });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: `如果主推商品「${REGINA}」缺货了就提醒我` });
  assert.equal(r.status, 201, r.text);
  const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  assert.equal(w.status, "awaiting_approval", w.error);
  const d = w.actions[0].preview.data;
  assert.match(msgSay(d.sentence, "zh"), /这件商品现在的可售库存/, msgSay(d.sentence, "zh"));
  assert.deepEqual(d.watching, [{ type: "商品", title: REGINA, key: "boots-reginapro-black", stock: 2583 }]);
  assert.equal(d.current.count, 0, "现在有货：没有符合的");
  // 库存只有当前值：不按历史回测，写现在的状态
  assert.ok(d.backtest && "currentOnly" in d.backtest, JSON.stringify(d.backtest));
  assert.equal(msgSay(d.backtest.currentOnly, "zh"), "库存只有当前值，没法按历史回测；现在可售 2,583 件，不满足条件");
  const { backtestLine } = await import("../src/features/cards/bodies/ontologyRuleModel.ts");
  assert.doesNotMatch(backtestLine(d.backtest)!.text, /一次也不会提醒/);
  assert.equal(fullScans().length, 0, "不翻全店款式：" + JSON.stringify(shopifyCalls()));
  assert.ok(fake.callsOf("shopify").every((c) => /handle:boots-reginapro-black/.test(String(c.body?.variables?.query ?? ""))), JSON.stringify(shopifyCalls()));
  const ok = await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await app.waitRun(r.body.runId)).status, "completed");
  assert.match(ruleResult.next, /已生效并开始运行/);
  assert.match(ruleResult.next, /不要再说「等你确认后生效」/);
  const rule = (await repo(OntoRules).find({ where: { workspaceId: ws } })).map(R.ruleRecordOf).find((x) => "where" in x.when && x.when.type === "product")!;
  assert.ok(rule, "建好了只盯商品的规则");
  // 改阈值、暂停：确认后的结果写明已经生效（回答不能再说「确认后生效」）
  let upd: any = null;
  let paused: any = null;
  model.setScript("v9-model", (i: ScriptInput) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "u0", name: "update_rule", args: { id: rule.id, when: { type: "product", where: "handle == 'boots-reginapro-black' && stock() <= 10" } } }] };
    if (n === 1) {
      upd = jsonOf(i.toolResults[0].content);
      return { calls: [{ id: "u1", name: "pause_rule", args: { id: rule.id } }] };
    }
    paused = jsonOf(i.toolResults[1].content);
    return { text: "好的。" };
  });
  const r2 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "阈值改成 10 件，然后先暂停" });
  const w1 = await app.waitRun(r2.body.runId, (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status));
  assert.equal(w1.status, "awaiting_approval", w1.error);
  assert.ok("currentOnly" in w1.actions[0].preview.data.backtest, "改规则的卡也不按历史回测");
  await app.request(`/actions/${w1.actions[0].id}/decision`, "POST", { approved: true });
  const w2 = await app.waitRun(r2.body.runId, (x: any) => (x.status === "awaiting_approval" && x.actions.some((a: any) => a.id !== w1.actions[0].id)) || !["running", "awaiting_approval"].includes(x.status));
  const pending = w2.actions.find((a: any) => a.id !== w1.actions[0].id);
  assert.ok(pending, JSON.stringify(w2));
  await app.request(`/actions/${pending.id}/decision`, "POST", { approved: true });
  assert.equal((await app.waitRun(r2.body.runId)).status, "completed");
  assert.match(upd.next, /已生效/);
  assert.match(upd.next, /不要再说/);
  assert.match(paused.next, /已生效/);
  await app.request(`/ontology/rules/${rule.id}`, "PATCH", { status: "active" });
  // 别的商品缺货（棕色两款都 0）：不提醒；黑色全卖完：提醒这一件
  const setQty = (pid: string, q: number) => fake.shopify.variants.filter((v) => v.product.legacyResourceId === pid).forEach((v) => Object.assign(v, { inventoryQuantity: q, availableForSale: q > 0 }));
  const sys = { workspaceId: ws, userId: "system", role: "owner" as const, system: true };
  setQty("9103", 0);
  invalidateLiveCache(ws);
  let clock = Date.now() + 86_400_000;
  await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: clock });
  assert.equal((await R.checkDueRules(sys, coreId, clock)).fired, 0, "别的商品缺货不提醒");
  setQty("9101", 0);
  invalidateLiveCache(ws);
  clock += 86_400_000;
  await repo(OntoRules).update({ id: rule.id }, { nextCheckAt: clock });
  assert.equal((await R.checkDueRules(sys, coreId, clock)).fired, 1);
  const notes = (await repo(Notifications).find({ where: { workspaceId: ws, kind: "ontology_rule" } })).map((n) => JSON.parse(n.data));
  assert.deepEqual(notes.at(-1).items.map((x: any) => x.title), [REGINA]);
  setQty("9101", 1000);
  setQty("9103", 3);
});

test("本轮的确认卡已经确认，回答却说「确认后生效」「核对一下就能生效」：运行保护请它改写；没确认过卡时不管", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  assert.ok(lg.claimsPendingConfirm("规则阈值已经改成 10 件了，你在确认卡上核对一下就能生效。"));
  assert.ok(lg.claimsPendingConfirm("等你确认后，这条规则就会开始运行。"));
  assert.ok(lg.claimsPendingConfirm("It will take effect once you confirm."));
  assert.ok(lg.claimsPendingConfirm("確認後に有効になります。"));
  assert.ok(!lg.claimsPendingConfirm("你已经确认，规则已生效，明天 9:00 第一次检查。"));
  assert.ok(!lg.claimsPendingConfirm("阈值改成 10 件了，已生效。"));
  const mk = (id: string) => ({ runId: id, tc: { labels: new Map([["update_rule", "x"]]), approvalPolicy: new Map([["update_rule", () => true]]), showCard: true, askUser: "on" }, locale: "zh" }) as never;
  const msgs = [{ role: "user", content: "阈值改成 10" }, { role: "assistant", content: [{ type: "text", text: "阈值已改成 10 件，你在确认卡上核对一下就能生效。" }], stopReason: "stop" }] as never;
  const rec = mk("r-confirmed");
  lg.guardOf(rec).approved.add("call-1");
  const n = lg.askNudgeFor(rec, msgs);
  assert.equal(n?.kind, "confirmedCard");
  assert.match(n!.content, /already approved this turn.s confirmation card/, "中性英文的提醒（fix/reply-language）");
  const { isRewriteNudgeText } = await import("../server/engine/durable/run-state.ts");
  assert.ok(isRewriteNudgeText(n!.content));
  const { guardNotices, NOTICE_REWRITE } = await import("../shared/run-guard.ts");
  assert.deepEqual(guardNotices({ toolNudged: "confirmedCard" }), [NOTICE_REWRITE]);
  // 这一轮没有确认过卡：不按这条提醒
  assert.notEqual(lg.askNudgeFor(mk("r-none"), msgs)?.kind, "confirmedCard");
});
