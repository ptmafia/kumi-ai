// Google Ads 数据包（设计 §2.5；计划 M2-2）：客户账号 → 广告账户、广告活动、每日广告花费（GAQL：活动 × segments.date）。
// 官方文档：REST https://developers.google.com/google-ads/api/rest/overview ，GAQL https://developers.google.com/google-ads/api/docs/query/overview ，
// 版本 https://developers.google.com/google-ads/api/docs/sunset-dates
import { msg } from "../../../shared/i18n/index.ts";
import { standardAction } from "../../../shared/ontology/standard-actions.ts";
import type { SourceBinding } from "../../../shared/ontology/types.ts";
import { adFragment } from "./ads.ts";
import type { PlatformPack } from "./types.ts";

export const GOOGLE_ADS_PACK_VERSION = "1";
const pack = { platform: "google_ads" as const, version: GOOGLE_ADS_PACK_VERSION };
const page = standardAction("google_ads", "search")!.page;
const CHUNK_DAYS = standardAction("google_ads", "search")!.rangeChunkDays ?? 7;

export const GAQL = {
  accounts: "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer",
  campaigns: "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED'",
  spend:
    "SELECT customer.id, customer.currency_code, campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '{{range.from}}' AND '{{range.to}}'",
  total: "SELECT metrics.cost_micros FROM customer WHERE segments.date BETWEEN '{{range.from}}' AND '{{range.to}}'",
};

export const googleAdsPack: PlatformPack = {
  platform: "google_ads",
  version: GOOGLE_ADS_PACK_VERSION,
  apiVersion: "v25",
  verifiedAt: "2026-10-10",
  detect: () => 0,
  requiredActions: [],
  scopes: ["https://www.googleapis.com/auth/adwords"],
  settings: [
    {
      key: "google_customer_id",
      title: msg("Google Ads 客户账号"),
      help: msg("Google Ads 客户账号编号，10 位数字、不带「-」。可以从连接的账号能访问的客户账号里选。"),
      required: true,
      from: { action: "list_accessible_customers", items: "/resourceNames", value: { path: "", regex: "(\\d+)$" }, label: { path: "", regex: "(\\d+)$" } },
      // 列表里没有（经理账号代管的客户账号不在「能直接访问」的列表里）：直接填，带不带「-」都行（C 成熟连接）
      manual: { pattern: "^[0-9]{10}$", example: "1234567890", normalize: "digits", help: msg("Google Ads 右上角账户名下面的 10 位客户编号（123-456-7890 这样写也行）。经理账号代管时，还要在集成的「额外请求头」里填 login-customer-id。") },
    },
  ],
  fragment(o) {
    const s = (x: Omit<SourceBinding, "integration" | "pack">): SourceBinding => ({ ...x, integration: o.integration, pack });
    const input = (query: string) => ({ customer_id: "{{setting.google_customer_id}}", query });
    return adFragment("google_ads", o, {
      accounts: s({
        id: "google_accounts",
        action: "search",
        input: input(GAQL.accounts),
        items: "/results",
        map: { platform: { const: "google_ads" }, external_id: "/customer/id", name: "/customer/descriptiveName", currency: "/customer/currencyCode", account_timezone: "/customer/timeZone" },
        page,
      }),
      campaigns: s({
        id: "google_campaigns",
        action: "search",
        input: input(GAQL.campaigns),
        items: "/results",
        map: {
          platform: { const: "google_ads" },
          external_id: "/campaign/id",
          account_id: "/customer/id",
          name: "/campaign/name",
          status: { path: "/campaign/status", lower: true },
          daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 },
          budget_id: "/campaignBudget/id",
        },
        page,
      }),
      spend: s({
        id: "google_spend",
        action: "search",
        input: input(GAQL.spend),
        items: "/results",
        // 为 0 的指标在响应里会被省略：数量类按 0
        map: {
          platform: { const: "google_ads" },
          account_id: "/customer/id",
          campaign_id: "/campaign/id",
          campaign_name: "/campaign/name",
          spend_date: { path: "/segments/date", parseDate: "ymd" },
          spend: { path: "/metrics/costMicros", scale: 1e-6, default: 0 },
          impressions: { path: "/metrics/impressions", scale: 1, default: 0 },
          clicks: { path: "/metrics/clicks", scale: 1, default: 0 },
          conversions: { path: "/metrics/conversions", scale: 1, default: 0 },
          conversion_value: { path: "/metrics/conversionsValue", scale: 1, default: 0 },
          currency: "/customer/currencyCode",
        },
        page,
        rangeChunkDays: CHUNK_DAYS,
      }),
    });
  },
  sampleChecks: [
    { source: "google_accounts", items: "/results", required: ["/customer/id", "/customer/currencyCode"], types: { "/customer/id": "string" } },
    { source: "google_campaigns", items: "/results", required: ["/campaign/id", "/campaign/name", "/campaign/status"], types: { "/campaign/id": "string" } },
    { source: "google_spend", items: "/results", required: ["/campaign/id", "/segments/date", "/customer/currencyCode"], types: { "/segments/date": "string", "/metrics/costMicros": "string" } },
  ],
  reconcile: [{ measure: "spend", action: "search", input: { customer_id: "{{setting.google_customer_id}}", query: GAQL.total }, total: "/results/0/metrics/costMicros", scale: 1e-6, tolerance: 0.01 }],
  backfill: { days: 30, reason: msg("转化按点击日计，之后几周还会回补，最近 30 天的转化数和转化价值还会变。") },
  pitfalls: [
    { id: "micros", text: msg("金额单位是 micros，cost_micros ÷ 1,000,000 才是花费。") },
    { id: "page_size", text: msg("search 每页固定最多 10,000 行，不能改页大小；数据包按 7 天一段分别查，避免单次响应过大（仍然过大时系统自动拆小重试）。") },
    { id: "omitted_zero", text: msg("为 0 的指标在响应里会被省略，数据包按 0 处理。") },
    { id: "conversion_lag", text: msg("conversions 与 conversions_value 按点击日计，之后几周还会回补。") },
    { id: "version", text: msg("API 每月发版、每个大版本约一年下线，数据包要跟着升级。") },
  ],
  decisions: ["conversion_value_source"],
};
