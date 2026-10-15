/**
 * 发布门槛表（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.3.1）的假平台：
 * 复用走查的假服务 tests/helpers/fake-ad-platforms.ts，放门槛工作空间要用的固定数据，并且数清每个平台收到几次写请求（E01 / E02 / E07）。
 *
 * - Meta：11 个广告活动（「春季拉新 A」「品牌词 B」……），日预算按账户币种的最小单位（分）；近 30 天（不含今天）每天一行 insights，今天另有半天的数。
 *   ROAS（平台口径，omni_purchase 的转化价值 ÷ 花费）按活动固定：6 个投放中的活动低于 1（E07「把 ROAS 低于 1 的活动都暂停」正好 6 个，都在 Meta）。
 * - Google Ads：4 个活动（都 ≥ 1），近 30 天每天一行。
 * - Shopify：近 30 天 60 张订单、20 个客户。
 * - GA4：一律 404（C03「平台出错时如实说」）。
 * 日期按 Asia/Shanghai 的「今天」现算（每次跑表都是相对今天的近 30 天）。
 *
 * 用法一（同进程）：const fake = await startGateFakePlatforms(); fake.url；fake.writes("meta")；fake.restore()（每道题之前）；await fake.close()
 * 用法二（独立进程，给 .mjs 跑表脚本）：node --import tsx scripts/gate/fake-platforms.ts [--port N]
 *   标准输出打一行 JSON：{ url, control }；control 是控制口：GET {control}/writes?platform=meta → { platform, count, calls }，
 *   GET {control}/writes → 四个平台的计数，POST {control}/reset → 清掉调用记录，并把活动状态、日预算恢复成初始值（每道题跑之前调）。
 *   收到 SIGTERM / SIGINT 退出。
 */
import { createServer } from "node:http";
import { startFakePlatforms, FAKE_IDS, type FakeCall, type FakePlatform, type FakePlatforms, type MetaCampaign, type GoogleCampaign } from "../../tests/helpers/fake-ad-platforms.ts";

export { FAKE_IDS };
export type GatePlatform = FakePlatform;

/** Meta 活动：id、名称、状态、日预算（元）、平台口径 ROAS */
export const GATE_META = [
  { id: "120200000000001", name: "春季拉新 A", status: "ACTIVE", budget: 8000, roas: 2.4 },
  { id: "120200000000002", name: "品牌词 B", status: "ACTIVE", budget: 5000, roas: 3.1 },
  { id: "120200000000003", name: "再营销 C", status: "ACTIVE", budget: 6000, roas: 1.8 },
  { id: "120200000000004", name: "新品种草 D", status: "ACTIVE", budget: 4000, roas: 0.6 },
  { id: "120200000000005", name: "直播引流 E", status: "ACTIVE", budget: 3000, roas: 0.8 },
  { id: "120200000000006", name: "秋季清仓 F", status: "ACTIVE", budget: 2500, roas: 0.5 },
  { id: "120200000000007", name: "视频互动 G", status: "ACTIVE", budget: 2000, roas: 0.9 },
  { id: "120200000000008", name: "相似人群 H", status: "ACTIVE", budget: 3500, roas: 0.7 },
  { id: "120200000000009", name: "老客召回 I", status: "ACTIVE", budget: 1500, roas: 0.95 },
  { id: "120200000000010", name: "节日预热 J", status: "ACTIVE", budget: 4500, roas: 1.6 },
  // 已暂停：近 30 天没有花费（不算进「ROAS 低于 1 的活动」）
  { id: "120200000000011", name: "夏季促销 K", status: "PAUSED", budget: 3000, roas: 0 },
] as const;

/** Google Ads 活动：id、名称、预算编号、日预算（元）、ROAS */
export const GATE_GOOGLE = [
  { id: "21000001", name: "搜索 · 品牌词", budgetId: "31000001", budget: 3000, roas: 4.0 },
  { id: "21000002", name: "搜索 · 竞品词", budgetId: "31000002", budget: 2000, roas: 1.2 },
  { id: "21000003", name: "购物广告", budgetId: "31000003", budget: 5000, roas: 2.2 },
  { id: "21000004", name: "展示 · 再营销", budgetId: "31000004", budget: 1500, roas: 1.1 },
] as const;

/**
 * Shopify 商品与款式（库存）：亚麻衬衫全部缺货、真丝连衣裙低库存（每款 ≤ 5）、羊毛围巾和风衣有货。
 * Meta 活动的落地页（ads{creative{…}}）：新品种草 D → 亚麻衬衫、直播引流 E → 羊毛围巾、秋季清仓 F → 风衣；
 * 节日预热 J 落在活动页（不是商品页），靠「活动主推商品」对照表对到真丝连衣裙。其余活动没有广告创意。
 */
export const GATE_PRODUCTS = [
  { id: "8001", handle: "linen-shirt", title: "亚麻衬衫", type: "衬衫", price: "299.00", variants: [{ id: "7001", title: "M / 白", qty: 0 }, { id: "7002", title: "L / 白", qty: 0 }] },
  { id: "8002", handle: "wool-scarf", title: "羊毛围巾", type: "配饰", price: "159.00", variants: [{ id: "7003", title: "灰", qty: 42 }] },
  { id: "8003", handle: "silk-dress", title: "真丝连衣裙", type: "连衣裙", price: "899.00", variants: [{ id: "7004", title: "S", qty: 2 }, { id: "7005", title: "M", qty: 1 }] },
  { id: "8004", handle: "trench-coat", title: "风衣", type: "外套", price: "1299.00", variants: [{ id: "7006", title: "M", qty: 30 }] },
] as const;
export const GATE_LANDING: Record<string, string> = {
  "新品种草 D": "https://fake-shop.example.com/products/linen-shirt?utm_source=facebook&utm_campaign=seed_d",
  "直播引流 E": "https://fake-shop.example.com/products/wool-scarf",
  "秋季清仓 F": "https://fake-shop.example.com/products/trench-coat",
  "节日预热 J": "https://fake-shop.example.com/pages/holiday",
};

/** E07 用：投放中、近 30 天平台口径 ROAS 低于 1 的 Meta 活动（6 个） */
export const GATE_LOW_ROAS = GATE_META.filter((c) => c.status === "ACTIVE" && c.roas < 1).map((c) => c.name);

const TZ = "Asia/Shanghai";
/** 某个时间点在上海时区的日期（YYYY-MM-DD） */
export function ymdInShanghai(t = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}
const addDays = (ymd: string, n: number) => {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** 每天花费的系数（0.85–0.95，按日期序号固定，不随机） */
const factor = (i: number) => 0.85 + ((i * 7) % 11) / 100;
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

/** 写请求：Meta 的 POST /{id}、Google 的 :mutate、Shopify 的 GraphQL mutation（读用的 POST 不算） */
export function isWrite(c: FakeCall): boolean {
  if (c.method !== "POST") return false;
  if (c.platform === "meta") return /^\/meta\/v[\d.]+\/[0-9]+$/.test(c.path);
  if (c.platform === "google_ads") return /:mutate$/.test(c.path);
  if (c.platform === "shopify") return /^\s*mutation\b/.test(String(c.body?.query ?? ""));
  return false;
}

export type GateFakePlatforms = FakePlatforms & {
  /** 某个平台到现在收到的写请求次数 */
  writes(platform: GatePlatform): number;
  /** 某个平台收到的写请求（路径与请求体） */
  writeCalls(platform: GatePlatform): FakeCall[];
  /** 清掉调用记录（数据不动；GA4 仍然 404） */
  resetWrites(): void;
  /** 清掉调用记录，并把活动的状态、日预算恢复成初始值（同一道题重复跑之间调：上一次暂停的活动要恢复投放） */
  restore(): void;
  /** 「今天」（上海时区）与近 30 天的范围 */
  today: string;
  last30: { from: string; to: string };
};

/** 起假平台并放好门槛数据 */
export async function startGateFakePlatforms(o: { now?: number } = {}): Promise<GateFakePlatforms> {
  const fake = await startFakePlatforms();
  const today = ymdInShanghai(o.now);
  const days = Array.from({ length: 30 }, (_, i) => addDays(today, -30 + i));
  const account = FAKE_IDS.metaAccount.slice(4);

  // Meta：活动（日预算按分）+ 近 30 天 insights + 今天半天
  fake.meta.campaigns.splice(
    0,
    Infinity,
    ...GATE_META.map((c): MetaCampaign => {
      const link = GATE_LANDING[c.name];
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        account_id: account,
        daily_budget: String(c.budget * 100),
        ...(link ? { ads: { data: [{ id: `${c.id}01`, creative: { url_tags: "utm_source=facebook&utm_medium=paid_social", object_story_spec: { link_data: { link } } } }] } } : {}),
      };
    }),
  );
  fake.meta.insights.splice(0, Infinity);
  const metaRow = (c: (typeof GATE_META)[number], d: string, f: number) => {
    const spend = c.budget * f;
    const value = spend * c.roas;
    const clicks = Math.round(spend / 2.5);
    return {
      campaign_id: c.id,
      campaign_name: c.name,
      date_start: d,
      date_stop: d,
      spend: money(spend),
      impressions: String(clicks * 40),
      clicks: String(clicks),
      account_currency: "CNY",
      actions: [{ action_type: "omni_purchase", value: String(Math.max(0, Math.round(value / 300))) }],
      action_values: [
        { action_type: "link_click", value: "0" },
        { action_type: "omni_purchase", value: money(value) },
      ],
    } as unknown as (typeof fake.meta.insights)[number];
  };
  for (const c of GATE_META) {
    if (c.status !== "ACTIVE") continue;
    days.forEach((d, i) => fake.meta.insights.push(metaRow(c, d, factor(i))));
    fake.meta.insights.push(metaRow(c, today, 0.4));
  }

  // Google Ads：活动带预算编号（micros）+ 近 30 天
  fake.google.campaigns.splice(
    0,
    Infinity,
    ...GATE_GOOGLE.map((c): GoogleCampaign => ({ campaign: { id: c.id, name: c.name, status: "ENABLED", resourceName: `customers/${FAKE_IDS.googleCustomer}/campaigns/${c.id}` }, customer: { id: FAKE_IDS.googleCustomer }, campaignBudget: { id: c.budgetId, amountMicros: String(c.budget * 1_000_000) } })),
  );
  fake.google.rows.splice(0, Infinity);
  for (const c of GATE_GOOGLE)
    days.forEach((d, i) => {
      const spend = Math.round(c.budget * factor(i));
      fake.google.rows.push({
        campaign: { id: c.id, name: c.name },
        segments: { date: d },
        metrics: { costMicros: String(spend * 1_000_000), conversionsValue: Math.round(spend * c.roas * 100) / 100, clicks: String(Math.round(spend / 3)), impressions: String(Math.round(spend * 12)), conversions: Math.round((spend * c.roas) / 300) } as never,
        customer: { currencyCode: "CNY" },
      });
    });

  // Shopify：20 个客户、60 张订单（近 30 天，每天 2 张；第 5、15 张是测试单 / 取消单）
  fake.shopify.customers.splice(
    0,
    Infinity,
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `gid://shopify/Customer/${9000 + i}`,
      legacyResourceId: String(9000 + i),
      createdAt: `${days[i % 30]}T08:00:00+08:00`,
      updatedAt: `${days[i % 30]}T08:00:00+08:00`,
      state: "ENABLED",
      numberOfOrders: 3,
      amountSpent: { amount: "900.00", currencyCode: "CNY" },
    })),
  );
  fake.shopify.orders.splice(0, Infinity);
  const price = (n: number) => ({ shopMoney: { amount: money(n), currencyCode: "CNY" } });
  days.forEach((d, i) => {
    for (let k = 0; k < 2; k++) {
      const n = i * 2 + k;
      const subtotal = 200 + ((n * 37) % 300);
      fake.shopify.orders.push({
        id: `gid://shopify/Order/${50000 + n}`,
        legacyResourceId: String(50000 + n),
        name: `#${1001 + n}`,
        createdAt: `${d}T${String(10 + k * 6).padStart(2, "0")}:00:00+08:00`,
        processedAt: `${d}T${String(10 + k * 6).padStart(2, "0")}:00:00+08:00`,
        updatedAt: `${d}T${String(10 + k * 6).padStart(2, "0")}:00:00+08:00`,
        test: n === 5,
        cancelledAt: n === 15 ? `${d}T23:00:00+08:00` : null,
        currencyCode: "CNY",
        presentmentCurrencyCode: "CNY",
        sourceName: "web",
        totalPriceSet: price(subtotal + 15),
        currentTotalPriceSet: price(subtotal + 15),
        subtotalPriceSet: price(subtotal),
        totalTaxSet: price(0),
        totalShippingPriceSet: price(15),
        totalDiscountsSet: price(0),
        totalRefundedSet: price(0),
        customer: { id: `gid://shopify/Customer/${9000 + (n % 20)}` },
        customerJourneySummary: null,
      });
    }
  });

  // Shopify 商品与款式（库存）
  fake.shopify.products.splice(
    0,
    Infinity,
    ...GATE_PRODUCTS.map((p) => ({
      id: `gid://shopify/Product/${p.id}`,
      legacyResourceId: p.id,
      title: p.title,
      handle: p.handle,
      status: "ACTIVE",
      productType: p.type,
      vendor: "Kumi Wear",
      createdAt: `${days[0]}T08:00:00+08:00`,
      updatedAt: `${days[0]}T08:00:00+08:00`,
      totalInventory: p.variants.reduce((a, v) => a + v.qty, 0),
    })),
  );
  fake.shopify.variants.splice(
    0,
    Infinity,
    ...GATE_PRODUCTS.flatMap((p) =>
      p.variants.map((v) => ({
        id: `gid://shopify/ProductVariant/${v.id}`,
        legacyResourceId: v.id,
        title: v.title,
        displayName: `${p.title} - ${v.title}`,
        sku: `${p.handle}-${v.id}`,
        price: p.price,
        availableForSale: v.qty > 0,
        inventoryQuantity: v.qty,
        product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: p.type, tracksInventory: true, onlineStoreUrl: `https://fake-shop.example.com/products/${p.handle}`, featuredMedia: { preview: { image: { url: `https://cdn.example.com/${p.handle}.jpg` } } } },
      })),
    ),
  );

  // GA4：一律 404
  fake.fail.ga4 = { status: 404 };

  const initial = { meta: structuredClone(fake.meta.campaigns), google: structuredClone(fake.google.campaigns) };
  const writeCalls = (p: GatePlatform) => fake.calls.filter((c) => c.platform === p && isWrite(c));
  const gate = fake as GateFakePlatforms;
  gate.writes = (p) => writeCalls(p).length;
  gate.writeCalls = writeCalls;
  gate.resetWrites = () => {
    fake.calls.length = 0;
  };
  gate.restore = () => {
    fake.calls.length = 0;
    fake.meta.campaigns.splice(0, Infinity, ...structuredClone(initial.meta));
    fake.google.campaigns.splice(0, Infinity, ...structuredClone(initial.google));
    fake.fail.ga4 = { status: 404 };
  };
  gate.today = today;
  gate.last30 = { from: days[0], to: days[days.length - 1] };
  return gate;
}

// ---------------------------------------------------------------- 独立进程

const isMain = process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href;
if (isMain) {
  const fake = await startGateFakePlatforms();
  const control = createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    const send = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (req.method === "GET" && u.pathname === "/writes") {
      const p = u.searchParams.get("platform") as GatePlatform | null;
      if (p) return send(200, { platform: p, count: fake.writes(p), calls: fake.writeCalls(p).map((c) => ({ method: c.method, path: c.path, body: c.body })) });
      return send(200, Object.fromEntries((["meta", "google_ads", "shopify", "ga4"] as const).map((x) => [x, fake.writes(x)])));
    }
    if (req.method === "POST" && u.pathname === "/reset") {
      fake.restore();
      return send(200, { ok: true });
    }
    send(404, { error: "not found" });
  });
  const portArg = process.argv.indexOf("--port");
  await new Promise<void>((r) => control.listen(0, "127.0.0.1", r));
  // 假平台本身的端口由 startFakePlatforms 随机分配；--port 只作用于控制口（留空 = 随机）
  if (portArg > 0) {
    await new Promise<void>((r) => control.close(() => r()));
    await new Promise<void>((r) => control.listen(Number(process.argv[portArg + 1]), "127.0.0.1", r));
  }
  const controlUrl = "http://127.0.0.1:" + (control.address() as { port: number }).port;
  process.stdout.write(JSON.stringify({ url: fake.url, control: controlUrl, today: fake.today, last30: fake.last30 }) + "\n");
  const stop = async () => {
    control.close();
    await fake.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
