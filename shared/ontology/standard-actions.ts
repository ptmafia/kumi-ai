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
};

export const STANDARD_PLATFORMS: Record<StandardPlatform, { slug: string; baseUrl: string }> = {
  meta: { slug: "meta-ads", baseUrl: "https://graph.facebook.com/v{N}" },
  google_ads: { slug: "google-ads", baseUrl: "https://googleads.googleapis.com/v{N}" },
  shopify: { slug: "shopify", baseUrl: "https://{shop}.myshopify.com/admin/api/{YYYY-MM}" },
  ga4: { slug: "ga4", baseUrl: "https://analyticsdata.googleapis.com/v1beta" },
};

const NONE: PageSpec = { style: "none", param: "" };
const metaCursor: PageSpec = { style: "cursor", param: "/after", next: "/paging/cursors/after", hasNext: "/paging/next", size: { param: "/limit", value: 500 } };
const shopifyCursor = (field: string): PageSpec => ({
  style: "cursor",
  param: "/variables/after",
  next: `/data/${field}/pageInfo/endCursor`,
  hasNext: `/data/${field}/pageInfo/hasNextPage`,
  size: { param: "/variables/first", value: 250 },
});
const shopify = (name: string, field: string | null): StandardActionSpec => ({
  platform: "shopify",
  name,
  method: "POST",
  path: "/graphql.json",
  inputs: ["query (const)", "variables"],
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
    page: { style: "offset", param: "/offset", total: "/rowCount", size: { param: "/limit", value: 10000 } },
  },
];

export const standardAction = (platform: Platform, name: string) => STANDARD_ACTIONS.find((a) => a.platform === platform && a.name === name);
export const standardActionNames = (platform: Platform) => STANDARD_ACTIONS.filter((a) => a.platform === platform).map((a) => a.name);
