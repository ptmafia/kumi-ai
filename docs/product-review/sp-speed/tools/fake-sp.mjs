// 流 sp 真实模型对照用假平台：门槛假平台（scripts/stability/fake.mjs）+ 3008 真实店的两处形状：
//  1. 日文名的商品「[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ」4 个颜色（同名、不同链接名），用户说「Regina Pro 短靴」；
//  2. 客户 25,000 个是两年前注册的（排在前面），近两周每天 12 个新客——customers 查询不认 created_at 时从最早的翻起。
import http from "node:http";
const W = process.env.WT;
const { startGateFakePlatforms } = await import(W + "/scripts/gate/fake-platforms.ts");
const fake = await startGateFakePlatforms();
const day = (n) => new Date(Date.parse(fake.today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
const colors = [["black", "黒"], ["brown", "ブラウン"], ["grey", "グレー"], ["navy", "ネイビー"]];
colors.forEach(([c, jp], i) => {
  const id = String(8100 + i), handle = `boots-reginapro-${c}`, title = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
  fake.shopify.products.push({ id: `gid://shopify/Product/${id}`, legacyResourceId: id, title, handle, status: "ACTIVE", productType: "ブーツ", vendor: "K", createdAt: `${day(40)}T08:00:00+08:00`, updatedAt: `${day(40)}T08:00:00+08:00`, totalInventory: 0 });
  [22, 23, 24].forEach((size, k) => {
    const vid = String(7100 + i * 10 + k), qty = (i * 7 + k * 5) % 13;
    fake.shopify.variants.push({ id: `gid://shopify/ProductVariant/${vid}`, legacyResourceId: vid, title: `${size}.0cm / ${jp}`, displayName: `${title} - ${size}.0cm / ${jp}`, sku: `${handle}-${size}`, price: "15800.00", availableForSale: qty > 0, inventoryQuantity: qty, product: { id: `gid://shopify/Product/${id}`, legacyResourceId: id, title, handle, status: "ACTIVE", productType: "ブーツ", tracksInventory: true, onlineStoreUrl: `https://fake-shop.example.com/products/${handle}`, featuredMedia: { preview: { image: { url: `https://cdn.example.com/${handle}.jpg` } } } } });
  });
});
const old = Array.from({ length: 25000 }, (_, i) => ({ id: `gid://shopify/Customer/${100000 + i}`, legacyResourceId: String(100000 + i), createdAt: "2024-06-01T08:00:00+08:00", updatedAt: "2024-06-01T08:00:00+08:00", state: "ENABLED", numberOfOrders: 1 + (i % 2), amountSpent: { amount: "500.00", currencyCode: "CNY" } }));
const fresh = Array.from({ length: 14 * 12 }, (_, i) => ({ id: `gid://shopify/Customer/${200000 + i}`, legacyResourceId: String(200000 + i), createdAt: `${day(1 + Math.floor(i / 12))}T1${i % 10}:00:00+08:00`, updatedAt: `${day(1)}T10:00:00+08:00`, state: "ENABLED", numberOfOrders: i % 5 === 0 ? 2 : 1, amountSpent: { amount: "300.00", currencyCode: "CNY" } }));
fake.shopify.customers.splice(0, Infinity, ...old, ...fresh);
const port = Number(process.env.FAKE_PORT || 0);
const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/__ctl/")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ today: fake.today, last30: fake.last30, inner: fake.url })); }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const target = new URL(fake.url);
  const p = http.request({ host: target.hostname, port: target.port, method: req.method, path: target.pathname.replace(/\/$/, "") + req.url, headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on("error", (e) => { res.writeHead(502); res.end(String(e)); });
  p.end(Buffer.concat(chunks));
});
await new Promise((r) => srv.listen(port, "127.0.0.1", r));
console.log(JSON.stringify({ url: `http://127.0.0.1:${srv.address().port}`, today: fake.today }));
