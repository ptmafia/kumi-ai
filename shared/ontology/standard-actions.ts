/**
 * 标准读动作约定（计划 §A.9）——唯一出处。integration-creator 的 references、平台数据包、list_sources 的平台识别、
 * M1 的测试夹具都引用这里。数据包只引用这里的动作名，用 JSON Pointer 把平台原始响应映射到公共属性。
 * Shopify 不提供通用的 graphql 读动作：mutation 会借一个 read 动作绕过确认。
 */
import type { PageSpec, Platform } from "./types.ts";

export type StandardPlatform = Exclude<Platform, "unknown" | "hubspot">;

export type StandardActionSpec = {
  platform: StandardPlatform;
  name: string;
  /** MCP：平台走 MCP 服务（Ptengine），name 就是 MCP 工具名，没有路径（path 为空） */
  method: "GET" | "POST" | "MCP";
  /** 相对 baseUrl；{x} 是路径参数（MCP 工具为空） */
  path: string;
  /** 关键入参（? 结尾 = 可选） */
  inputs: string[];
  page: PageSpec;
  /** 建议按日期切块（每块算一页） */
  rangeChunkDays?: number;
  /**
   * 只要合计、不要按天拆时（指标不按日期分组、度量都是求和），把这个参数改成这个值，平台直接按整段日期汇总（复测 P2：30 天按活动
   * 按天取约 1 万行、60 秒只取到 11%；按整段汇总是每个活动一行）。param 是 input 里的 JSON Pointer
   */
  aggregate?: { param: string; value: string; /** 汇总取数时的页大小（每行小，一页多取一些） */ pageSize?: number };
  /** 实时取数时同一个来源最多同时取几块日期（不写 = 全局上限 ONTOLOGY_LIVE_CONCURRENCY）：按平台限流定 */
  concurrency?: number;
  /**
   * 逗号分隔的字段列表在 input 的哪里（例如 Meta 的 /fields）：实时取数只请求这次用得到的字段（server/ontology/live.ts pruneFields）。
   * 只给「字段多少不改变返回哪些行」的动作写（Meta insights 按投放对象与日期出行；GAQL、GA4 会省略所选指标全为 0 的行，不写）
   */
  fieldsParam?: string;
  /**
   * 动作接受的最大页大小：按日期逐日取数时用它，一块日期尽量一页取完——按「要几页」切块，不按天切（server/ontology/live.ts）。
   * 不写 = 按页大小约定，切块按并发
   */
  pageMax?: number;
  /**
   * 请求里带这些「重字段」时（例如 Meta insights 的 actions / action_values：每行一串数组，平台按天、按活动逐个算），按页数切块的页大小上限
   * 降到 pageMax（不写 = 用上面的 pageMax）。3008 真实 Meta：活动级 + 按天 + actions/action_values 时 limit=500 30 秒超时或回 400，
   * limit=250 正常；只取花费等轻字段时 500 没问题。实时取数按实际请求的字段（字段按需之后）判断，见 pageMaxFor
   */
  heavyFields?: { fields: string[]; pageMax: number };
  /**
   * 一次调用就能取完整段日期（不翻页、每块最多一页）：不为了并行把日期切细（切细只会多出调用）。按天分组的来源照样按 rangeChunkDays 切块
   */
  wholeRange?: true;
  note?: string;
  /** 参数 JSON Schema 片段（与 integration-creator 参考文件里的示例定义一致，去掉 description）；模块加载时从 STANDARD_INPUTS 填上 */
  input?: JsonSchemaFragment;
};

/** 参数 JSON Schema 的片段（只用到 type / properties / required / const / default / enum / pattern / 上下限 / items） */
export type JsonSchemaFragment = { type?: string; properties?: Record<string, JsonSchemaFragment>; required?: string[]; items?: JsonSchemaFragment; [k: string]: unknown };

/**
 * 标准平台：建议标识与地址。transport = "mcp" 的平台（Ptengine）不建系统集成，接的是平台官方的 MCP 服务（OAuth 授权）：
 * baseUrl 是 MCP 地址，工作空间里地址的主机对得上的 MCP 连接就是这个平台的来源（server/ontology/mcp-source.ts），标识按 slug 认。
 */
/**
 * apiVersion：内置模板（shared/connect-first.ts standardIntegration）用的 API 版本——唯一出处，数据包的 apiVersion 必须与它一致（tests/c-templates.test.ts）。
 * 升版本：按官方文档核过数据包后改这里与数据包的 verifiedAt（docs/ARCHITECTURE.md「平台数据包 · 维护节奏」）。
 */
export const STANDARD_PLATFORMS: Record<StandardPlatform, { slug: string; baseUrl: string; apiVersion?: string; transport?: "mcp"; auth?: "oauth"; docsUrl?: string }> = {
  meta: { slug: "meta-ads", baseUrl: "https://graph.facebook.com/v{N}", apiVersion: "v26.0" },
  google_ads: { slug: "google-ads", baseUrl: "https://googleads.googleapis.com/v{N}", apiVersion: "v25" },
  shopify: { slug: "shopify", baseUrl: "https://{shop}.myshopify.com/admin/api/{YYYY-MM}", apiVersion: "2026-10" },
  ga4: { slug: "ga4", baseUrl: "https://analyticsdata.googleapis.com/v1beta", apiVersion: "v1beta" },
  ptengine: { slug: "ptengine", baseUrl: "https://mcp.ptengine.com/open-api/v1/mcp", transport: "mcp", auth: "oauth", docsUrl: "https://helps.ptengine.com/en/ai/mcp" },
};

/** 走 MCP 的标准平台 */
export const isMcpPlatform = (p: string | undefined): boolean => !!p && STANDARD_PLATFORMS[p as StandardPlatform]?.transport === "mcp";

/**
 * MCP 连接是哪个标准平台的（不看连接名）：地址的主机对得上；或者工具清单里带齐这个平台数据包的全部读工具（工具指纹，
 * 与系统集成按动作指纹认平台同一个思路：本地假服务、平台换了域名也认得出）。认不出 null
 */
export function mcpPlatformOf(cfg: { url?: unknown; tools?: unknown }): StandardPlatform | null {
  let host = "";
  try {
    host = new URL(String(cfg.url ?? "")).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const names = new Set((Array.isArray(cfg.tools) ? cfg.tools : []).map((t) => String((t as { name?: unknown })?.name ?? "")));
  for (const [p, v] of Object.entries(STANDARD_PLATFORMS) as [StandardPlatform, (typeof STANDARD_PLATFORMS)[StandardPlatform]][]) {
    if (v.transport !== "mcp") continue;
    if (host && new URL(v.baseUrl).hostname.toLowerCase() === host) return p;
    const reads = STANDARD_ACTIONS.filter((a) => a.platform === p && a.method === "MCP").map((a) => a.name);
    if (reads.length && reads.every((n) => names.has(n))) return p;
  }
  return null;
}

const NONE: PageSpec = { style: "none", param: "" };
const metaCursor: PageSpec = { style: "cursor", param: "/after", next: "/paging/cursors/after", hasNext: "/paging/next", size: { param: "/limit", value: 100 } };
// 页大小：本体取数单次响应最多读 8 MB（server/integrations/engine.ts engineMaxResponseBytes；每行带很长的 actions 数组时 100 行可达几百 KB），
// 仍然过大时 live 自动把日期二分、再把页大小减半（server/ontology/live.ts）；
// Shopify 单次查询成本不能超过 1,000 点（列表按 first 乘）——订单每条约 21 点，最多 40 条；客户约 3 点、商品约 1 点，250 条；
// 商品款式每条约 5 点（款式、所属商品、主图三层），100 条
const SHOPIFY_PAGE: Record<string, number> = { orders: 40, customers: 250, products: 250, productVariants: 100 };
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
  // 单次查询成本接近 1,000 点、桶按秒回补：并行取会被限流（THROTTLED），一块一块取
  concurrency: 1,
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
    // 官方最佳实践（https://developers.facebook.com/docs/marketing-api/insights/best-practices ）：单次数据量有上限（code 100 / subcode 1487534，
    // 按响应行数与算合计要用的数据点数），超时或超限时按日期范围拆小。一个月一块：长范围（例如 13 个月回看）不会一次要太多；
    // 再小会让每块都不满一页、白占实时查询的调用次数（每块至少一次）
    rangeChunkDays: 31,
    aggregate: { param: "/time_increment", value: "all_days", pageSize: 500 },
    fieldsParam: "/fields",
    pageMax: 500,
    heavyFields: { fields: ["actions", "action_values", "conversions", "conversion_values", "cost_per_action_type", "cost_per_conversion", "purchase_roas", "website_purchase_roas", "video_play_actions"], pageMax: 100 },
    note: "time_range 是 JSON 串 {\"since\":\"YYYY-MM-DD\",\"until\":\"YYYY-MM-DD\"}；按 31 天切块",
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
    note: "query 是 GAQL；每页固定 10,000 行、不能改页大小，按 7 天切块避免单次响应过大",
  },
  shopify("list_orders", "orders"),
  shopify("list_customers", "customers"),
  shopify("list_products", "products"),
  shopify("list_product_variants", "productVariants"),
  // 按商品直接读库存：一次调用取几件商品（按链接名 / 编号）连同它们的款式与可售数量，不翻全店款式
  { ...shopify("get_product_inventory", null), inputs: ["query (const)", "variables"], note: "variables: { first（≤ 5）, query（handle:a,b 或 (id:1 OR id:2)）}；每件商品最多 100 个款式" },
  shopify("get_shop", null),
  shopify("count_orders", null),
  // Ptengine（导入的档案经 Kumi 代理，或官方 MCP；只读）：Run-Query 按 queryType 分派，一次只能按一个维度分组；
  // 返回 { title, columns, rows: [[…]], time_range, metadata }，取数时由 server/ontology/mcp-source.ts 把 rows 摊成 records（按列名取值）。
  // 不翻页（一次最多 limit 行，默认 10,000）；按一个维度分组又要按天时，来源按单日切块（rangeChunkDays: 1，每块一天），日期取自 time_range
  {
    platform: "ptengine",
    name: "Run-Query",
    method: "MCP",
    path: "",
    inputs: ["queryType", "params", "profileId"],
    page: NONE,
    rangeChunkDays: 31,
    wholeRange: true,
    // 平台限流没有公开：同一来源最多同时 2 块
    concurrency: 2,
    note: "params.timeRange 写对象：{ key: \"custom\", startTime, endTime }（YYYY-MM-DD，含两端）或 { key: \"lastDays\", days }（旧的 customStart / customEnd、预设串已不收）；dimension 只能一个",
  },
  { platform: "ptengine", name: "List-Profiles", method: "MCP", path: "", inputs: [], page: NONE, note: "返回 { profiles: [{ id, name, domain }] }" },
  { platform: "ptengine", name: "List-Catalog", method: "MCP", path: "", inputs: ["kind", "profileId", "params?"], page: NONE, note: "kind: pages / events / goals / experiences …；返回形状随 kind 不同（goals → { goals: [{ goal_id, name, … }] }）" },
  {
    platform: "ga4",
    name: "run_report",
    method: "POST",
    path: "/properties/{property_id}:runReport",
    inputs: ["property_id", "dateRanges", "dimensions", "metrics", "limit", "offset", "dimensionFilter?"],
    page: { style: "offset", param: "/offset", total: "/rowCount", size: { param: "/limit", value: 1000 } },
  },
];

/**
 * 这次请求按页数切块时页大小最多放到多少：fields 是实际请求的字段列表（逗号分隔；不是字符串或带模板时按重字段算，宁可小页）。
 * heavyMax 覆盖重字段时的上限（ONTOLOGY_LIVE_HEAVY_PAGE_MAX）。没声明 pageMax 时返回 undefined
 */
export function pageMaxFor(spec: Pick<StandardActionSpec, "pageMax" | "heavyFields"> | undefined, fields: unknown, heavyMax?: number): number | undefined {
  if (!spec?.pageMax) return undefined;
  const h = spec.heavyFields;
  if (!h) return spec.pageMax;
  const list = typeof fields === "string" && !fields.includes("{{") ? fields.split(",").map((x) => x.trim()) : null;
  const isHeavy = !list || list.some((f) => h.fields.includes(f));
  return isHeavy ? Math.min(spec.pageMax, heavyMax && heavyMax > 0 ? heavyMax : h.pageMax) : spec.pageMax;
}

export const standardAction = (platform: Platform, name: string) => STANDARD_ACTIONS.find((a) => a.platform === platform && a.name === name);
export const standardActionNames = (platform: Platform) => STANDARD_ACTIONS.filter((a) => a.platform === platform).map((a) => a.name);

/** Shopify 七个标准动作的固定查询（input 里 query 的 const；与 references/shopify.md 的原文一致，经 Shopify 官方 schema 校验） */
export const SHOPIFY_QUERIES = {
  get_shop: "query KumiGetShop { shop { id name myshopifyDomain ianaTimezone currencyCode } }",
  list_orders: "query KumiListOrders($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) { nodes { id legacyResourceId name createdAt processedAt updatedAt test cancelledAt currencyCode presentmentCurrencyCode sourceName email totalPriceSet { shopMoney { amount currencyCode } } currentTotalPriceSet { shopMoney { amount currencyCode } } subtotalPriceSet { shopMoney { amount currencyCode } } totalTaxSet { shopMoney { amount currencyCode } } totalShippingPriceSet { shopMoney { amount currencyCode } } totalDiscountsSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount currencyCode } } customer { id } customerJourneySummary { ready customerOrderIndex daysToConversion firstVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } lastVisit { source landingPage occurredAt utmParameters { source medium campaign content term } } } } pageInfo { hasNextPage endCursor } } }",
  list_customers: "query KumiListCustomers($first: Int!, $after: String, $query: String) { customers(first: $first, after: $after, query: $query) { nodes { id legacyResourceId createdAt updatedAt state numberOfOrders amountSpent { amount currencyCode } defaultEmailAddress { emailAddress } } pageInfo { hasNextPage endCursor } } }",
  list_products: "query KumiListProducts($first: Int!, $after: String, $query: String) { products(first: $first, after: $after, query: $query) { nodes { id legacyResourceId title handle status productType vendor createdAt updatedAt totalInventory } pageInfo { hasNextPage endCursor } } }",
  // 商品款式与库存（inventoryQuantity = 各地点可售数量合计）；主图用商品的 featuredMedia（款式上的 image 已弃用）
  list_product_variants:
    "query KumiListProductVariants($first: Int!, $after: String, $query: String) { productVariants(first: $first, after: $after, query: $query) { nodes { id legacyResourceId title displayName sku price availableForSale inventoryQuantity product { id legacyResourceId title handle status productType tracksInventory onlineStoreUrl featuredMedia { preview { image { url } } } } } pageInfo { hasNextPage endCursor } } }",
  // 按商品读库存：一页最多 5 件商品、每件 100 个款式（查询成本约 5 ×（100 + 5）点，在 1,000 点以内）；款式超过 100 个时 hasNextPage 为 true，调用方改走逐页
  get_product_inventory:
    "query KumiGetProductInventory($first: Int!, $query: String!) { products(first: $first, query: $query) { nodes { id legacyResourceId title handle status productType tracksInventory totalInventory onlineStoreUrl featuredMedia { preview { image { url } } } variants(first: 100) { nodes { id legacyResourceId title displayName sku price availableForSale inventoryQuantity inventoryPolicy } pageInfo { hasNextPage } } } } }",
  count_orders: "query KumiCountOrders($query: String) { ordersCount(query: $query, limit: null) { count precision } }",
} as const;

/**
 * 每个标准动作的参数 JSON Schema 片段（`<platform>.<name>`）：与 integration-creator 参考文件里示例定义的 input 一致（去掉 description）。
 * 给 list_sources 的平台识别、数据包「缺少 / 不符合标准动作」的检查与 lint 用。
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
  "shopify.list_product_variants": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.list_product_variants },
      variables: { type: "object", properties: { first: { type: "integer", minimum: 1, maximum: 100, default: 100 }, after: { type: "string" }, query: { type: "string" } }, required: ["first"] },
    },
    required: ["variables"],
  },
  "shopify.get_product_inventory": {
    type: "object",
    properties: {
      query: { type: "string", const: SHOPIFY_QUERIES.get_product_inventory },
      variables: { type: "object", properties: { first: { type: "integer", minimum: 1, maximum: 5, default: 5 }, query: { type: "string" } }, required: ["first", "query"] },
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
  // Ptengine MCP 的工具参数（与 mcp.ptengine.com tools/list 的 inputSchema 一致，只列本体要用的）
  "ptengine.Run-Query": {
    type: "object",
    properties: { queryType: { type: "string" }, params: { type: "object" }, profileId: { type: "string" } },
    required: ["queryType", "params"],
  },
  "ptengine.List-Profiles": { type: "object", properties: {} },
  "ptengine.List-Catalog": {
    type: "object",
    properties: { kind: { type: "string" }, profileId: { type: "string" }, params: { type: "object" } },
    required: ["kind"],
  },
};

for (const a of STANDARD_ACTIONS) a.input = STANDARD_INPUTS[`${a.platform}.${a.name}`];

/** 一个集成动作的最小形状（IntegrationAction 的子集；shared 不引用 server） */
export type ActionLike = { name: string; method: string; path: string; effect?: string; input?: unknown };
export type StandardMismatch = { name: string; reason: "method" | "path" | "effect" | "input" | "query" };

/**
 * 按标准读动作检查一个集成的动作：缺哪些（missing），哪些同名但不符合约定（mismatched：方法、路径、不是读操作、少了标准参数、
 * Shopify 的 query 不是同一个固定查询）。给数据包「缺少标准动作」的问题、list_sources 的平台识别与 lint 用；reason 是机器码，文案由调用方给。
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

// ---------------------------------------------------------------- 标准写动作（P1 §A.4，N3）

/**
 * 金额参数的单位换算：本体里的金额都是主单位（元），平台要的是
 * - minor：账户币种的最小单位（Meta 的 daily_budget，分；日元、韩元等没有小数的币种不换算），整数；
 * - micros：百万分之一（Google Ads 的 amountMicros），int64 写成字符串。
 * 换算在本体动作渲染入参之后做（server/ontology/actions.ts），集成动作只认平台单位。
 */
export type AmountUnit = "minor" | "micros";

export type StandardWriteSpec = {
  platform: "meta" | "google_ads";
  name: string;
  method: "POST";
  path: string;
  /** 关键入参 */
  inputs: string[];
  /** 参数 JSON Schema（与 integration-creator 参考文件里的示例定义一致，去掉 description） */
  input: JsonSchemaFragment;
  write: true;
  /** 平台不保证幂等：从不自动重试 */
  idempotentHint: false;
  /** 入参里哪些位置是金额（JSON Pointer），本体按主单位填、这里换算成平台单位 */
  amounts?: { pointer: string; unit: AmountUnit }[];
  /** 写操作要的授权范围（OAuth scope）；集成用 OAuth 且 scopes 里没有时判为「能读，不能改」 */
  scopes?: string[];
  note?: string;
};

/** Meta 预算的最小单位：这些币种的 offset 是 1（没有小数），其余是 100（https://developers.facebook.com/docs/marketing-api/currencies） */
export const ZERO_DECIMAL_CURRENCIES = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
/** 主单位 → 最小单位的倍数 */
export const minorFactor = (currency: string | undefined | null) => (currency && ZERO_DECIMAL_CURRENCIES.has(currency.trim().toUpperCase()) ? 1 : 100);

/** 主单位 → 平台单位；不是有限数字时原样返回（交给平台或参数校验报错） */
export function toPlatformAmount(v: unknown, unit: AmountUnit, currency?: string | null): unknown {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return v;
  if (unit === "minor") return Math.round(n * minorFactor(currency));
  return String(Math.round(n * 100) * 10_000);
}

const META_WRITE_SCOPES = ["ads_management"];
const GOOGLE_ADS_SCOPES = ["https://www.googleapis.com/auth/adwords"];

export const STANDARD_WRITE_ACTIONS: StandardWriteSpec[] = [
  {
    platform: "meta",
    name: "update_campaign_status",
    method: "POST",
    path: "/{campaign_id}",
    inputs: ["campaign_id", "status"],
    input: {
      type: "object",
      properties: { campaign_id: { type: "string", pattern: "^[0-9]+$" }, status: { type: "string", enum: ["ACTIVE", "PAUSED"] } },
      required: ["campaign_id", "status"],
    },
    write: true,
    idempotentHint: false,
    scopes: META_WRITE_SCOPES,
    note: "请求体 { status }；成功返回 { success: true }",
  },
  {
    platform: "meta",
    name: "update_campaign_budget",
    method: "POST",
    path: "/{campaign_id}",
    inputs: ["campaign_id", "daily_budget"],
    input: {
      type: "object",
      properties: { campaign_id: { type: "string", pattern: "^[0-9]+$" }, daily_budget: { type: "integer", minimum: 1 } },
      required: ["campaign_id", "daily_budget"],
    },
    write: true,
    idempotentHint: false,
    amounts: [{ pointer: "/daily_budget", unit: "minor" }],
    scopes: META_WRITE_SCOPES,
    note: "daily_budget 是账户币种的最小单位（整数）；只有用广告系列预算（Advantage+ 预算）的活动才有活动级日预算",
  },
  {
    platform: "google_ads",
    name: "mutate_campaign_status",
    method: "POST",
    path: "/customers/{customer_id}/campaigns:mutate",
    inputs: ["customer_id", "operations"],
    input: {
      type: "object",
      properties: {
        customer_id: { type: "string", pattern: "^[0-9]{10}$" },
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 1,
          items: {
            type: "object",
            properties: {
              update: { type: "object", properties: { resourceName: { type: "string" }, status: { type: "string", enum: ["ENABLED", "PAUSED"] } }, required: ["resourceName", "status"] },
              updateMask: { type: "string", const: "status" },
            },
            required: ["update", "updateMask"],
          },
        },
      },
      required: ["customer_id", "operations"],
    },
    write: true,
    idempotentHint: false,
    scopes: GOOGLE_ADS_SCOPES,
    note: "resourceName = customers/{customer_id}/campaigns/{campaign_id}",
  },
  {
    platform: "google_ads",
    name: "mutate_campaign_budget",
    method: "POST",
    path: "/customers/{customer_id}/campaignBudgets:mutate",
    inputs: ["customer_id", "operations"],
    input: {
      type: "object",
      properties: {
        customer_id: { type: "string", pattern: "^[0-9]{10}$" },
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 1,
          items: {
            type: "object",
            properties: {
              update: { type: "object", properties: { resourceName: { type: "string" }, amountMicros: { type: "string", pattern: "^[0-9]+$" } }, required: ["resourceName", "amountMicros"] },
              updateMask: { type: "string", const: "amountMicros" },
            },
            required: ["update", "updateMask"],
          },
        },
      },
      required: ["customer_id", "operations"],
    },
    write: true,
    idempotentHint: false,
    amounts: [{ pointer: "/operations/0/update/amountMicros", unit: "micros" }],
    scopes: GOOGLE_ADS_SCOPES,
    note: "resourceName = customers/{customer_id}/campaignBudgets/{budget_id}；共享预算会同时改到其他活动",
  },
];

/** 标准写动作："<platform>.<name>" → 约定；不认识返回 undefined */
export function standardWriteAction(ref: string): StandardWriteSpec | undefined {
  const dot = ref.indexOf(".");
  if (dot < 0) return undefined;
  const platform = ref.slice(0, dot);
  const name = ref.slice(dot + 1);
  return STANDARD_WRITE_ACTIONS.find((a) => a.platform === platform && a.name === name);
}

/**
 * 走 MCP 的平台（Ptengine）的写类能力：绑定写成 "<platform>.<MCP 工具名>"（例如 ptengine.Pause-Experience），不预先约定——
 * 平台在 MCP 里新加了写类工具，连接「连接测试」刷新出工具清单后就能绑（数据包里的读工具不算写动作）。不是 MCP 平台、名字不像工具名时 null。
 */
export function mcpWriteRef(ref: string): { platform: StandardPlatform; tool: string } | null {
  const dot = ref.indexOf(".");
  if (dot < 0) return null;
  const platform = ref.slice(0, dot) as StandardPlatform;
  const tool = ref.slice(dot + 1);
  if (!isMcpPlatform(platform) || !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,79}$/.test(tool)) return null;
  if (STANDARD_ACTIONS.some((a) => a.platform === platform && a.name === tool)) return null;
  return { platform, tool };
}

/**
 * 集成里有没有按约定建的标准写动作：同名、POST、同路径、标成写操作、标准参数都在。
 * 不符合约定（例如标成了读操作）按缺少算——写动作绕过确认是更大的问题。
 */
export function hasStandardWriteAction(spec: StandardWriteSpec, actions: ActionLike[]): boolean {
  const a = actions.find((x) => x.name === spec.name);
  if (!a || a.method.toUpperCase() !== spec.method || a.path !== spec.path || a.effect !== "write") return false;
  const props = ((a.input as JsonSchemaFragment | undefined)?.properties ?? {}) as Record<string, JsonSchemaFragment>;
  return Object.keys(spec.input.properties ?? {}).every((k) => !!props[k]);
}

/** OAuth 集成的授权范围里有没有写权限（非 OAuth 的令牌看不出来，按有算） */
export function writeScopeGranted(spec: StandardWriteSpec, auth: { type: string; oauth?: { scopes?: string[] } }): boolean {
  if (auth.type !== "oauth2" || !spec.scopes?.length) return true;
  const have = new Set(auth.oauth?.scopes ?? []);
  return spec.scopes.some((s) => have.has(s));
}

/** 来源绑定的平台：数据包里写了平台的用它，否则按集成标识对上标准平台（meta-ads → meta），都对不上是 unknown（前后端共用） */
export function sourcePlatform(s: { integration: string; pack?: { platform: Platform } }): Platform {
  if (s.pack?.platform) return s.pack.platform;
  const hit = (Object.entries(STANDARD_PLATFORMS) as [Platform, { slug: string }][]).find(([, v]) => v.slug === s.integration);
  return hit ? hit[0] : "unknown";
}
