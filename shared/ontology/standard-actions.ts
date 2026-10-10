/**
 * 标准读动作约定（计划 §A.9）——唯一出处。integration-creator 的 references、平台映射包、list_sources 的平台识别、
 * M1 的测试夹具都引用这里。映射包只引用这里的动作名，用 JSON Pointer 把平台原始响应映射到核心属性。
 * Shopify 不提供通用的 graphql 读动作：mutation 会借一个 read 动作绕过确认。
 */
import type { PageSpec, Platform } from "./types.ts";

export type StandardPlatform = Exclude<Platform, "unknown" | "hubspot">;

export type StandardActionSpec = {
  platform: StandardPlatform;
  name: string;
  method: "GET" | "POST";
  /** 相对 baseUrl；{x} 是路径参数 */
  path: string;
  /** 关键入参（? 结尾 = 可选） */
  inputs: string[];
  page: PageSpec;
  /** 建议按日期切块（每块算一页） */
  rangeChunkDays?: number;
  note?: string;
  /** 参数 JSON Schema 片段（与 integration-creator 参考文件里的示例定义一致，去掉 description）；模块加载时从 STANDARD_INPUTS 填上 */
  input?: JsonSchemaFragment;
};

/** 参数 JSON Schema 的片段（只用到 type / properties / required / const / default / enum / pattern / 上下限 / items） */
export type JsonSchemaFragment = { type?: string; properties?: Record<string, JsonSchemaFragment>; required?: string[]; items?: JsonSchemaFragment; [k: string]: unknown };

export const STANDARD_PLATFORMS: Record<StandardPlatform, { slug: string; baseUrl: string }> = {
  meta: { slug: "meta-ads", baseUrl: "https://graph.facebook.com/v{N}" },
  google_ads: { slug: "google-ads", baseUrl: "https://googleads.googleapis.com/v{N}" },
  shopify: { slug: "shopify", baseUrl: "https://{shop}.myshopify.com/admin/api/{YYYY-MM}" },
  ga4: { slug: "ga4", baseUrl: "https://analyticsdata.googleapis.com/v1beta" },
};

const NONE: PageSpec = { style: "none", param: "" };
const metaCursor: PageSpec = { style: "cursor", param: "/after", next: "/paging/cursors/after", hasNext: "/paging/next", size: { param: "/limit", value: 100 } };
// 页大小：Graph API 与 GA4 单次响应读到 256 KB 为止（每行带 actions 数组时 100 行约几十 KB）；
// Shopify 单次查询成本不能超过 1,000 点（列表按 first 乘）——订单每条约 21 点，最多 40 条；客户约 3 点、商品约 1 点，250 条
const SHOPIFY_PAGE: Record<string, number> = { orders: 40, customers: 250, products: 250 };
const shopifyCursor = (field: string): PageSpec => ({
  style: "cursor",
  param: "/variables/after",
  next: `/data/${field}/pageInfo/endCursor`,
  hasNext: `/data/${field}/pageInfo/hasNextPage`,
  size: { param: "/variables/first", value: SHOPIFY_PAGE[field] ?? 40 },
});
const shopify = (name: string, field: string | null): StandardActionSpec => ({
  platform: "shopify",
  name,
  method: "POST",
  path: "/graphql.json",
  inputs: name === "get_shop" ? ["query (const)"] : ["query (const)", "variables"],
  page: field ? shopifyCursor(field) : NONE,
  note: "query 在 input schema 里写成 const（固定查询），variables: { first, after, query }",
});

export const STANDARD_ACTIONS: StandardActionSpec[] = [
  { platform: "meta", name: "list_ad_accounts", method: "GET", path: "/me/adaccounts", inputs: ["fields", "limit", "after"], page: metaCursor },
  { platform: "meta", name: "list_campaigns", method: "GET", path: "/{ad_account_id}/campaigns", inputs: ["ad_account_id", "fields", "limit", "after", "filtering?"], page: metaCursor, note: "ad_account_id 带 act_ 前缀" },
  {
    platform: "meta",
    name: "get_insights",
    method: "GET",
    path: "/{ad_account_id}/insights",
    inputs: ["ad_account_id", "fields", "level", "time_range", "time_increment", "limit", "after", "filtering?"],
    page: metaCursor,
    note: "time_range 是 JSON 串 {\"since\":\"YYYY-MM-DD\",\"until\":\"YYYY-MM-DD\"}",
  },
  { platform: "google_ads", name: "list_accessible_customers", method: "GET", path: "/customers:listAccessibleCustomers", inputs: [], page: NONE },
  {
    platform: "google_ads",
    name: "search",
    method: "POST",
    path: "/customers/{customer_id}/googleAds:search",
    inputs: ["customer_id", "query", "pageToken"],
    page: { style: "cursor", param: "/pageToken", next: "/nextPageToken", hasNext: "/nextPageToken" },
    rangeChunkDays: 7,
    note: "query 是 GAQL；每页固定 10,000 行，按 7 天切块避免超过 256 KB",
  },
  shopify("list_orders", "orders"),
  shopify("list_customers", "customers"),
  shopify("list_products", "products"),
  shopify("get_shop", null),
  shopify("count_orders", null),
  {
    platform: "ga4",
    name: "run_report",
    method: "POST",
    path: "/properties/{property_id}:runReport",
    inputs: ["property_id", "dateRanges", "dimensions", "metrics", "limit", "offset", "dimensionFilter?"],
    page: { style: "offset", param: "/offset", total: "/rowCount", size: { param: "/limit", value: 1000 } },
  },
];

export const standardAction = (platform: Platform, name: string) => STANDARD_ACTIONS.find((a) => a.platform === platform && a.name === name);
export const standardActionNames = (platform: Platform) => STANDARD_ACTIONS.filter((a) => a.platform === platform).map((a) => a.name);

/** Shopify 五个标准动作的固定查询（input 里 query 的 const；与 references/shopify.md 的原文一致，经 Shopify 官方 schema 校验） */
export const SHOPIFY_QUERIES = {
  get_shop: "query KumiGetShop { shop { id name myshopifyDomain ianaTimezone currencyCode } }",
  list_orders: "query KumiListOrders($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) { nodes { id legacyResourceId name createdAt processedAt updatedAt test cancelledAt currencyCode presentmentCurrencyCode sourceName email totalPriceSet { shopMoney { amount currencyCode } } currentTotalPriceSet { shopMoney { amount currencyCode } } subtotalPriceSet { shopMoney { amount currencyCode } } totalTaxSet { shopMoney { amount currencyCode } } totalShippingPriceSet { shopMoney { amount currencyCode } } totalDiscountsSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount currencyCode } } customer { id } customerJourneySummary { ready customerOrderIndex daysToConversion firstVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } lastVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } } } pageInfo { hasNextPage endCursor } } }",
  list_customers: "query KumiListCustomers($first: Int!, $after: String, $query: String) { customers(first: $first, after: $after, query: $query) { nodes { id legacyResourceId createdAt updatedAt state numberOfOrders amountSpent { amount currencyCode } defaultEmailAddress { emailAddress } } pageInfo { hasNextPage endCursor } } }",
  list_products: "query KumiListProducts($first: Int!, $after: String, $query: String) { products(first: $first, after: $after, query: $query) { nodes { id legacyResourceId title handle status productType vendor createdAt updatedAt totalInventory } pageInfo { hasNextPage endCursor } } }",
  count_orders: "query KumiCountOrders($query: String) { ordersCount(query: $query, limit: null) { count precision } }",
} as const;

/**
 * 每个标准动作的参数 JSON Schema 片段（`<platform>.<name>`）：与 integration-creator 参考文件里示例定义的 input 一致（去掉 description）。
 * 给 list_sources 的平台识别、映射包「缺少 / 不符合标准动作」的检查与 lint 用。
 */
export const STANDARD_INPUTS: Record<string, JsonSchemaFragment> = {
  "meta.list_ad_accounts": {
    type: "object",
    properties: {
      fields: { type: "string", default: "id,account_id,name,currency,timezone_name,account_status" },
      limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
      after: { type: "string" },
    },
  },
  "meta.list_campaigns": {
    type: "object",
    properties: {
      ad_account_id: { type: "string", pattern: "^act_[0-9]+$" },
      fields: { type: "string", default: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,created_time,updated_time" },
      limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
      after: { type: "string" },
      filtering: { type: "string" },
    },
    required: ["ad_account_id"],
  },
  "meta.get_insights": {
    type: "object",
    properties: {
      ad_account_id: { type: "string", pattern: "^act_[0-9]+$" },
      fields: { type: "string", default: "account_id,account_currency,campaign_id,campaign_name,date_start,date_stop,spend,impressions,clicks,actions,action_values" },
      level: { type: "string", enum: ["account", "campaign", "adset", "ad"], default: "campaign" },
      time_range: { type: "string" },
      time_increment: { type: "string", default: "1" },
      limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
      after: { type: "string" },
      filtering: { type: "string" },
    },
    required: ["ad_account_id", "time_range"],
  },
  "google_ads.list_accessible_customers": {
    type: "object",
    properties: {},
  },
  "google_ads.search": {
    type: "object",
    properties: {
      customer_id: { type: "string", pattern: "^[0-9]{10}$" },
      query: { type: "string" },
      pageToken: { type: "string" },
    },
    required: ["customer_id", "query"],
  },
  "shopify.get_shop": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.get_shop },
    },
  },
  "shopify.list_orders": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.list_orders },
      variables: { type: "object", properties: { first: { type: "integer", minimum: 1, maximum: 40, default: 40 }, after: { type: "string" }, query: { type: "string" } }, required: ["first"] },
    },
    required: ["variables"],
  },
  "shopify.list_customers": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.list_customers },
      variables: { type: "object", properties: { first: { type: "integer", minimum: 1, maximum: 250, default: 250 }, after: { type: "string" }, query: { type: "string" } }, required: ["first"] },
    },
    required: ["variables"],
  },
  "shopify.list_products": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.list_products },
      variables: { type: "object", properties: { first: { type: "integer", minimum: 1, maximum: 250, default: 250 }, after: { type: "string" }, query: { type: "string" } }, required: ["first"] },
    },
    required: ["variables"],
  },
  "shopify.count_orders": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.count_orders },
      variables: { type: "object", properties: { query: { type: "string" } } },
    },
  },
  "ga4.run_report": {
    type: "object",
    properties: {
      property_id: { type: "string", pattern: "^[0-9]+$" },
      dateRanges: { type: "array", items: { type: "object", properties: { startDate: { type: "string" }, endDate: { type: "string" } }, required: ["startDate", "endDate"] }, minItems: 1, maxItems: 4 },
      dimensions: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, maxItems: 9 },
      metrics: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, minItems: 1, maxItems: 10 },
      limit: { type: "integer", minimum: 1, maximum: 250000, default: 1000 },
      offset: { type: "integer", minimum: 0, default: 0 },
      dimensionFilter: { type: "object" },
      keepEmptyRows: { type: "boolean" },
      returnPropertyQuota: { type: "boolean" },
    },
    required: ["property_id", "dateRanges", "metrics"],
  },
};

for (const a of STANDARD_ACTIONS) a.input = STANDARD_INPUTS[`${a.platform}.${a.name}`];

/** 一个集成动作的最小形状（IntegrationAction 的子集；shared 不引用 server） */
export type ActionLike = { name: string; method: string; path: string; effect?: string; input?: unknown };
export type StandardMismatch = { name: string; reason: "method" | "path" | "effect" | "input" | "query" };

/**
 * 按标准读动作检查一个集成的动作：缺哪些（missing），哪些同名但不符合约定（mismatched：方法、路径、不是读操作、少了标准参数、
 * Shopify 的 query 不是同一个固定查询）。给映射包「缺少标准动作」的问题、list_sources 的平台识别与 lint 用；reason 是机器码，文案由调用方给。
 */
export function checkStandardActions(platform: Platform, actions: ActionLike[]): { missing: string[]; mismatched: StandardMismatch[] } {
  const missing: string[] = [];
  const mismatched: StandardMismatch[] = [];
  for (const spec of STANDARD_ACTIONS.filter((a) => a.platform === platform)) {
    const a = actions.find((x) => x.name === spec.name);
    if (!a) {
      missing.push(spec.name);
      continue;
    }
    const props = ((a.input as JsonSchemaFragment | undefined)?.properties ?? {}) as Record<string, JsonSchemaFragment>;
    const reason: StandardMismatch["reason"] | null =
      a.method.toUpperCase() !== spec.method
        ? "method"
        : a.path !== spec.path
          ? "path"
          : a.effect !== undefined && a.effect !== "read"
            ? "effect"
            : Object.keys(spec.input?.properties ?? {}).some((k) => !props[k])
              ? "input"
              : platform === "shopify" && props.query?.const !== (SHOPIFY_QUERIES as Record<string, string>)[spec.name]
                ? "query"
                : null;
    if (reason) mismatched.push({ name: spec.name, reason });
  }
  return { missing, mismatched };
}

/** 来源绑定的平台：映射包里写了平台的用它，否则按集成标识对上标准平台（meta-ads → meta），都对不上是 unknown（前后端共用） */
export function sourcePlatform(s: { integration: string; pack?: { platform: Platform } }): Platform {
  if (s.pack?.platform) return s.pack.platform;
  const hit = (Object.entries(STANDARD_PLATFORMS) as [Platform, { slug: string }][]).find(([, v]) => v.slug === s.integration);
  return hit ? hit[0] : "unknown";
}
