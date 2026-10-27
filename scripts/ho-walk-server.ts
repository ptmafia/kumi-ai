// HO 托管授权走查（scripts/ho-walkthrough.mjs）用的服务启动器：同一进程里先起假平台（Google Ads / GA4 / Shopify 接口）与假 Google 授权服务，
// 把官方地址（oauth2.googleapis.com、googleads.googleapis.com、analyticsdata.googleapis.com、<店>.myshopify.com）改发到它们
// （server/network.ts _setUrlRewriteForTests），再加载真正的服务。绝不打真实平台。
// 浏览器里「Google 同意页 / Shopify 安装页」由走查脚本拦下，问这里的控制口要回调地址（WALK_CTRL）：
//   POST /google/approve {authorizeUrl} → {callback}；POST /shopify/approve {authorizeUrl} → {callback}；POST /mode {notAdsUser?: boolean}
// 意图答案来自 WALK_INTENTS（同 scripts/c-walk-server.ts）。用法：由走查 spawn：node --import tsx scripts/ho-walk-server.ts --production
import { createServer } from "node:http";
import { useFakeIntent } from "../tests/helpers/fake-intent.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { HOSTED_ENV, approveShopify, rewriteOfficial, startFakeGoogleOAuth } from "../tests/helpers/fake-platform-oauth.ts";

const fi = await useFakeIntent();
for (const [message, probs] of Object.entries(JSON.parse(process.env.WALK_INTENTS || "{}") as Record<string, Record<string, number>>)) fi.set(message, probs);

const TZ = process.env.TZ || "Asia/Shanghai";
const ymd = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000));
const fake = await startFakePlatforms();
fake.google.campaigns.splice(0, Infinity, { campaign: { id: "9001", name: "品牌词搜索", status: "ENABLED" } }, { campaign: { id: "9002", name: "秋季新品购物", status: "ENABLED" } });
for (let d = -14; d <= -1; d++)
  for (const [id, name, cost] of [["9001", "品牌词搜索", 820], ["9002", "秋季新品购物", 1460]] as const)
    fake.google.rows.push({ campaign: { id, name }, segments: { date: ymd(d) }, metrics: { costMicros: String(Math.round(cost * (d === -1 ? 1.12 : 1) * 1e6)), conversionsValue: cost * 3 }, customer: { currencyCode: "CNY" } });
for (let d = -14; d <= -1; d++)
  for (let k = 0; k < 3 + (d === -1 ? 2 : 0); k++) {
    const n = 3000 + (d + 14) * 10 + k;
    fake.shopify.orders.push({ id: `gid://shopify/Order/${n}`, legacyResourceId: String(n), name: `#${n}`, createdAt: `${ymd(d)}T0${2 + k}:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: "199.00", currencyCode: "CNY" } }, subtotalPriceSet: { shopMoney: { amount: "179.00", currencyCode: "CNY" } }, customer: { id: `gid://shopify/Customer/${900 + k}` }, customerJourneySummary: { customerOrderIndex: 1 } });
  }
fake.shopify.hosted = { clientId: HOSTED_ENV.KUMI_SHOPIFY_CLIENT_ID, secret: HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET, codes: new Set(), usedRefresh: new Set() };
const google = await startFakeGoogleOAuth(fake);
const net = await import("../server/network.ts");
net._setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
net._setUrlRewriteForTests(rewriteOfficial(google, fake));

let notAdsUser = false;
const NOT_ADS = { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure", errors: [{ errorCode: { authorizationError: "NOT_ADS_USER" }, message: "User in the cookie is not a valid Ads user." }] }] } };
const ctrl = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    const send = (v: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.url === "/google/approve") return send({ callback: google.approveGoogle(body.authorizeUrl) });
    if (req.url === "/shopify/approve") return send({ callback: approveShopify(fake, body.authorizeUrl) });
    if (req.url === "/mode") {
      notAdsUser = !!body.notAdsUser;
      fake.fail.google_ads = notAdsUser ? { status: 403, body: NOT_ADS } : undefined;
      return send({ ok: true });
    }
    res.writeHead(404);
    res.end();
  });
});
await new Promise<void>((r) => ctrl.listen(0, "127.0.0.1", r));
console.log(`WALK_CTRL=http://127.0.0.1:${(ctrl.address() as { port: number }).port}`);
void FAKE_IDS;
Object.assign(process.env, HOSTED_ENV);
await import("../server/index.ts");
