// 库存与活动落地页（feat/ctx-inventory）：Shopify 数据包的商品 / 款式与库存、Meta 的活动落地页、可选动作不挡套用
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyPack, mapResponse, packOf, runSampleChecks } from "../server/ontology/packs/index.ts";
import { lowStockThreshold } from "../server/ontology/packs/shopify.ts";
import { STANDARD_ACTIONS, SHOPIFY_QUERIES } from "../shared/ontology/standard-actions.ts";
import { applyMapExpr } from "../shared/ontology/map-expr.ts";
import { validateDef as validateRaw } from "../shared/ontology/validate.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";
const validateDef = (d: OntologyDef) => validateRaw(d, { layer: "core", slug: "core", checkExpr: lintExpr as never });
import { templateCore, templateOf } from "../server/ontology/templates/index.ts";

const sample = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/ontology/packs/${f}`, import.meta.url), "utf8"));
const actionsOf = (names: string[]) => STANDARD_ACTIONS.filter((a) => a.platform === "shopify" && names.includes(a.name)).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "read" as const }));

test("Shopify 款式与库存：固定查询只读、带可售数量 / 能不能下单 / 跟踪库存 / 商品链接名 / 主图；样本取值正确", () => {
  const q = SHOPIFY_QUERIES.list_product_variants;
  assert.doesNotMatch(q, /\bmutation\b/);
  for (const f of ["inventoryQuantity", "availableForSale", "tracksInventory", "handle", "onlineStoreUrl", "featuredMedia"]) assert.match(q, new RegExp(`\\b${f}\\b`));
  // 款式上的 image 已弃用，不请求
  assert.doesNotMatch(q, /\bimage \{ url \} product/);
  const def = packOf("shopify").fragment({ integration: "shopify", settings: {} });
  const s = sample("shopify.json");
  const v = mapResponse(def, "shopify_variants", s.shopify_variants[0]);
  assert.equal(v.issues, 0);
  assert.deepEqual(
    v.rows.map((r) => [r.variant_id, r.available, r.available_for_sale, r.tracks_inventory, r.product_handle, r.product_status, r.product_type]),
    [
      ["7001", 0, false, true, "linen-shirt", "active", "衬衫"],
      ["7002", 42, true, true, "wool-scarf", "active", "配饰"],
    ],
  );
  assert.equal(v.rows[0].image_url, "https://cdn.shopify.com/linen.jpg");
  assert.equal(v.rows[1].image_url, null);
  const p = mapResponse(def, "shopify_products", s.shopify_products[0]);
  assert.deepEqual(p.rows.map((r) => [r.handle, r.title, r.status, r.total_inventory]), [["linen-shirt", "亚麻衬衫", "active", 0], ["wool-scarf", "羊毛围巾", "active", 42]]);
  for (const chk of packOf("shopify").sampleChecks) assert.deepEqual(runSampleChecks("shopify", chk.source, s[chk.source][0]), [], chk.source);
  assert.deepEqual(validateDef(def).filter((i) => i.severity === "error"), []);
});

test("低库存阈值：本体设置 shopify_low_stock_threshold（默认 5）写进「低库存款数」的条件；乱填按默认", () => {
  assert.equal(lowStockThreshold({}), 5);
  assert.equal(lowStockThreshold({ shopify_low_stock_threshold: "12" }), 12);
  assert.equal(lowStockThreshold({ shopify_low_stock_threshold: "abc" }), 5);
  assert.equal(lowStockThreshold({ shopify_low_stock_threshold: "-1" }), 5);
  const def = packOf("shopify").fragment({ integration: "shopify", settings: { shopify_low_stock_threshold: "12" } });
  const low = def.measures.find((m) => m.name === "low_stock_variants")!;
  assert.match(low.filter!, /available <= 12/);
  // 缺货、低库存只算在售、开了库存跟踪的款式
  for (const n of ["out_of_stock_variants", "low_stock_variants", "stock_units"]) assert.match(def.measures.find((m) => m.name === n)!.filter!, /product_status == 'active' && tracks_inventory == true/);
  assert.deepEqual(
    def.metrics.filter((m) => "name" in m && ["stock_units", "out_of_stock_variants", "low_stock_variants"].includes(m.name)).map((m) => ("name" in m ? m.name : "")),
    ["stock_units", "out_of_stock_variants", "low_stock_variants"],
  );
});

test("可选动作：老的 Shopify 集成只有订单 / 客户时照样套用（不报缺动作），片段里不带商品与库存；集成还没建时要建的动作带上它们", () => {
  const old = { id: "i1", name: "Shopify", data: { slug: "shopify", status: "ready", baseUrl: "https://x.myshopify.com/admin/api/2026-10", actions: actionsOf(["get_shop", "list_orders", "list_customers", "count_orders"]) } as never };
  const r = applyPack("shopify", old, {});
  assert.deepEqual(r.problems.map((p) => p.code), []);
  assert.deepEqual(r.optionalMissing, ["list_product_variants", "list_products"]);
  assert.deepEqual(r.fragment.types.map((t) => t.name).sort(), ["customer", "order", "shop"]);
  assert.ok(!r.fragment.links.some((l) => l.name === "variant_product"));
  assert.ok(!r.fragment.measures.some((m) => m.on === "product_variant"));
  assert.ok(!r.fragment.metrics.some((m) => "name" in m && m.name === "out_of_stock_variants"));
  assert.deepEqual(validateDef(r.fragment).filter((i) => i.severity === "error"), []);
  const full = applyPack("shopify", { ...old, data: { ...(old as { data: object }).data, actions: actionsOf(STANDARD_ACTIONS.filter((a) => a.platform === "shopify").map((a) => a.name)) } as never }, {});
  assert.deepEqual(full.optionalMissing, []);
  assert.ok(full.fragment.types.some((t) => t.name === "product_variant"));
  const none = applyPack("shopify", null, {});
  assert.deepEqual((none.problems[0].next as { actions: string[] }).actions.slice(-2), ["list_products", "list_product_variants"]);
});

test("Meta 活动落地页：在活动下几条广告的创意里找第一个链接、商品链接名、网址参数；视频广告、没有广告也不出错", () => {
  const def = packOf("meta").fragment({ integration: "meta-ads", settings: { meta_account_id: "act_1001" } });
  const t = def.types.find((x) => x.name === "campaign_landing")!;
  assert.equal(t.sources![0].action, "list_campaigns");
  assert.match(String(t.sources![0].input.fields), /ads\.limit\(10\)\{creative\{/);
  const r = mapResponse(def, "meta_campaign_landing", sample("meta.json").meta_campaign_landing[0]);
  assert.equal(r.issues, 0);
  assert.deepEqual(
    r.rows.map((x) => [x.campaign_id, x.landing_url, x.product_handle, x.utm_campaign]),
    [
      ["120210000000001", "https://shop.example.com/products/linen-shirt?variant=7001", "linen-shirt", "fall_linen"],
      ["120210000000002", "https://shop.example.com/pages/about", null, null],
      ["120210000000003", null, null, null],
    ],
  );
  assert.ok(def.links.some((l) => l.name === "landing_campaign" && l.foreignKey?.to.join() === "platform,external_id"));
  assert.deepEqual(validateDef(def).filter((i) => i.severity === "error"), []);
});

test("取值的正则：取到对象或数组时在它的 JSON 里找（原来是「[object Object]」，永远找不到）", () => {
  const rec = { ads: { data: [{ creative: { object_story_spec: { link_data: { link: "https://a.com/products/Red-Dress" } } } }] } };
  assert.equal(applyMapExpr(rec, { path: "/ads", regex: "/products/([A-Za-z0-9_\\-]+)", lower: true }), "red-dress");
  assert.equal(applyMapExpr({ s: "x/products/abc" }, { path: "/s", regex: "/products/(\\w+)" }), "abc");
});

test("DTC 模板：Meta 与 Shopify 都接了时，落地页按商品链接名对到商品（关系「推的是」）；只有 Google Ads 时不加", () => {
  const t = templateOf("dtc")!;
  const both = templateCore(t, { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: "act_1" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const l = both.links.find((x) => x.name === "landing_product")!;
  assert.deepEqual([l.from, l.to, l.foreignKey!.from[0], l.foreignKey!.to[0]], ["campaign_landing", "product", "product_handle", "handle"]);
  assert.deepEqual(validateDef(both).filter((i) => i.severity === "error"), []);
  const google = templateCore(t, { platforms: { google_ads: "google-ads", shopify: "shopify" }, settings: {}, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  assert.ok(!google.links.some((x) => x.name === "landing_product"));
  // 集成里没有商品动作：模板也不带商品、款式与那条关系
  const old = templateCore(t, { platforms: { meta: "meta-ads", shopify: "shopify" }, skipActions: { shopify: ["list_products", "list_product_variants"] }, settings: { meta_account_id: "act_1" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  assert.ok(!old.types.some((x) => x.name === "product"));
  assert.ok(!old.links.some((x) => x.name === "landing_product"));
});
