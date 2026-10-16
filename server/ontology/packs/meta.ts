// Meta 广告数据包（设计 §2.5；计划 M2-2）：广告账户、广告活动、每日广告花费（insights level=campaign、time_increment=1）。
// 官方文档：Marketing API Insights https://developers.facebook.com/docs/marketing-api/insights ，
// 币种与最小单位 https://developers.facebook.com/docs/marketing-api/currencies ，变更日志 https://developers.facebook.com/docs/graph-api/changelog
import { msg } from "../../../shared/i18n/index.ts";
import { minorFactor, standardAction, ZERO_DECIMAL_CURRENCIES } from "../../../shared/ontology/standard-actions.ts";
import type { MapExpr, SourceBinding } from "../../../shared/ontology/types.ts";
import { adFragment } from "./ads.ts";
import { prop, txOf, withPageSize } from "./build.ts";
import type { PlatformPack } from "./types.ts";

export const META_PACK_VERSION = "1";
const pack = { platform: "meta" as const, version: META_PACK_VERSION };
const page = standardAction("meta", "list_campaigns")!.page;
/** insights 按日期切块的天数（标准动作约定，依据见 shared/ontology/standard-actions.ts） */
const INSIGHTS_CHUNK_DAYS = standardAction("meta", "get_insights")!.rangeChunkDays;

/** Meta 预算的最小单位换算：这些币种的 offset 是 1（没有小数），其余是 100（https://developers.facebook.com/docs/marketing-api/currencies） */
export const META_ZERO_DECIMAL = ZERO_DECIMAL_CURRENCIES;
export const metaBudgetScale = (currency: string | undefined) => 1 / minorFactor(currency);

/**
 * 广告活动下前几条广告的创意（落地页链接、网址参数）：Graph API 的字段展开，跟着活动列表一起取，只在要「活动落地页」时请求
 * （是单独一个类型，查活动、花费时不带）。link_data / video_data 的行动号召 / 动态素材的网址都在里面，取值时在整段创意里按规律找
 */
export const META_LANDING_FIELDS = "id,account_id,name,status,ads.limit(10){creative{link_url,url_tags,object_story_spec{link_data{link},video_data{call_to_action{value{link}}}},asset_feed_spec{link_urls{website_url}}}}";
/** 每页活动数：每个活动带 10 条广告的创意，页小一些 */
const LANDING_PAGE_SIZE = 25;
/** 在整段创意（JSON）里找：第一个网址、商品页的链接名、网址参数 */
const LINK_RE = '"(?:link|link_url|website_url)":"(https?://[^"\\s]+)"';
export const PRODUCT_HANDLE_RE = "/products/([A-Za-z0-9][A-Za-z0-9_\\-.%]*)";
const URL_TAGS_RE = '"url_tags":"([^"]*)"';
const UTM_CAMPAIGN_RE = "utm_campaign=([^&\"#]+)";

const conversion = (pointer: string): MapExpr => ({ path: pointer, find: { where: { action_type: "{{setting.meta_conversion_action}}" }, path: "/value" }, scale: 1, default: 0 });

export const metaPack: PlatformPack = {
  platform: "meta",
  version: META_PACK_VERSION,
  apiVersion: "v26.0",
  verifiedAt: "2026-10-10",
  detect: () => 0, // index.ts 按地址与动作指纹填上
  requiredActions: [],
  scopes: ["ads_read"],
  settings: [
    {
      key: "meta_account_id",
      title: msg("Meta 广告账户"),
      help: msg("Meta 广告账户编号（act_ 开头）。可以从连接的账号能看到的广告账户里选。"),
      required: true,
      from: { action: "list_ad_accounts", items: "/data", value: "/id", label: "/name" },
      manual: { pattern: "^act_[0-9]{1,20}$", example: "act_1234567890", normalize: "meta_act", help: msg("在 Meta 广告管理工具（Ads Manager）左上角的账户名下面，或网址里的 act= 后面；只写数字也行，会自动补上 act_。用系统用户令牌时，要先在 Business Manager 里把这个广告账户分配给系统用户。") },
    },
    {
      key: "meta_conversion_action",
      title: msg("Meta 购买转化的统计口径"),
      help: msg("按哪一种购买算转化：全渠道购买（默认）、网站购买或 Pixel 购买。只能选一种，几种不能相加。"),
      required: true,
      default: "omni_purchase",
      metric: true,
      impact: msg("Meta 的转化数、转化价值和 ROAS（平台口径）都按新的口径算，以前的数字也会跟着变"),
      words: { omni_purchase: msg("全渠道购买"), purchase: msg("网站购买"), "offsite_conversion.fb_pixel_purchase": msg("Pixel 购买") },
    },
    {
      key: "meta_account_currency",
      title: msg("Meta 广告账户币种"),
      help: msg("广告账户的币种（例如 CNY、JPY）。日元、韩元等没有小数的币种，活动预算不用除以 100；不填按有小数的币种算。"),
      required: false,
      from: { action: "list_ad_accounts", items: "/data", value: "/currency", label: "/name" },
    },
  ],
  fragment(o) {
    const s = (x: Omit<SourceBinding, "integration" | "pack">): SourceBinding => ({ ...x, integration: o.integration, pack });
    const tx = txOf(o.locale);
    const def = adFragment("meta", o, {
      accounts: s({
        id: "meta_accounts",
        action: "list_ad_accounts",
        input: { fields: "id,account_id,name,currency,timezone_name,account_status", limit: "{{page.size}}" },
        items: "/data",
        // 主键用不带 act_ 的 account_id：活动与 insights 里的 account_id 也不带，外键才对得上
        map: { platform: { const: "meta" }, external_id: "/account_id", name: "/name", currency: "/currency", account_timezone: "/timezone_name" },
        page,
      }),
      campaigns: s({
        id: "meta_campaigns",
        action: "list_campaigns",
        input: { ad_account_id: "{{setting.meta_account_id}}", fields: "id,account_id,name,status,daily_budget", limit: "{{page.size}}" },
        items: "/data",
        map: {
          platform: { const: "meta" },
          external_id: "/id",
          account_id: "/account_id",
          name: "/name",
          status: { path: "/status", lower: true },
          daily_budget: { path: "/daily_budget", scale: metaBudgetScale(o.settings.meta_account_currency) },
        },
        page,
        filters: [{ property: "external_id", ops: ["in"], param: "/filtering", template: '[{"field":"id","operator":"IN","value":{{value}}}]' }],
      }),
      spend: s({
        id: "meta_insights",
        action: "get_insights",
        // 不传 action_attribution_windows：按每个广告组自己的归因设置；7d_view / 28d_view 自 2026-01-12 起只返回空
        // fields 只列映射用到的（官方最佳实践：只请求需要的指标）；action_breakdowns 不传，默认就是 action_type（映射按它找购买）
        input: {
          ad_account_id: "{{setting.meta_account_id}}",
          fields: "account_id,account_currency,campaign_id,campaign_name,date_start,spend,impressions,clicks,actions,action_values",
          level: "campaign",
          time_range: '{"since":"{{range.from}}","until":"{{range.to}}"}',
          time_increment: "1",
          limit: "{{page.size}}",
        },
        items: "/data",
        map: {
          platform: { const: "meta" },
          account_id: "/account_id",
          campaign_id: "/campaign_id",
          campaign_name: "/campaign_name",
          spend_date: { path: "/date_start", parseDate: "ymd" },
          spend: { path: "/spend", scale: 1 },
          impressions: { path: "/impressions", scale: 1, default: 0 },
          clicks: { path: "/clicks", scale: 1, default: 0 },
          conversions: conversion("/actions"),
          conversion_value: conversion("/action_values"),
          currency: "/account_currency",
        },
        page,
        rangeChunkDays: INSIGHTS_CHUNK_DAYS,
        filters: [{ property: "campaign_id", ops: ["in"], param: "/filtering", template: '[{"field":"campaign.id","operator":"IN","value":{{value}}}]' }],
      }),
    });
    // 活动落地页（主推商品靠它对上 Shopify 商品）：只读活动下前 10 条广告的创意，按需请求
    def.types.push({
      name: "campaign_landing",
      title: tx(msg("活动落地页")),
      synonyms: ["落地页", "广告落地页", "landing page", "ランディングページ"],
      description: tx(msg("Meta 广告活动里广告点进去的网页（取活动下前 10 条广告里第一个链接），以及从链接里认出的商品和网址参数。活动推的是哪件商品，先按它对到 Shopify 商品；对不上的用「活动主推商品」对照表补。")),
      kind: "entity",
      origin: "source",
      storage: "live",
      primaryKey: ["platform", "campaign_id"],
      titleProperty: "campaign_name",
      properties: [
        prop(tx, "platform", "single_select", msg("平台"), msg("这条落地页来自哪个广告平台。"), { options: [{ value: "meta", label: "Meta" }] }),
        prop(tx, "campaign_id", "identifier", msg("活动编号"), msg("广告平台给活动的编号，按它对到广告活动。")),
        prop(tx, "campaign_name", "text", msg("活动名称"), msg("在广告平台后台看到的活动名称。")),
        prop(tx, "landing_url", "link", msg("落地页"), msg("广告点进去的网址（活动下前 10 条广告里第一个链接）。")),
        prop(tx, "product_handle", "identifier", msg("商品链接名"), msg("落地页是商品页（网址里有 /products/…）时，那一段商品链接名；按它对到 Shopify 商品。不是商品页时是空的。")),
        prop(tx, "url_tags", "text", msg("网址参数"), msg("广告给落地页加的参数（例如 utm_source=facebook&utm_campaign=…）。")),
        prop(tx, "utm_campaign", "text", msg("活动参数（UTM）"), msg("网址参数里的 utm_campaign，可以拿来对店铺订单上的活动参数。")),
      ],
      sources: [
        s({
          id: "meta_campaign_landing",
          action: "list_campaigns",
          input: { ad_account_id: "{{setting.meta_account_id}}", fields: META_LANDING_FIELDS, limit: "{{page.size}}" },
          items: "/data",
          map: {
            platform: { const: "meta" },
            campaign_id: "/id",
            campaign_name: "/name",
            landing_url: { path: "/ads", regex: LINK_RE },
            product_handle: { path: "/ads", regex: PRODUCT_HANDLE_RE, lower: true },
            url_tags: { path: "/ads", regex: URL_TAGS_RE },
            utm_campaign: { path: "/ads", regex: UTM_CAMPAIGN_RE },
          },
          page: withPageSize(page, LANDING_PAGE_SIZE),
          filters: [{ property: "campaign_id", ops: ["in"], param: "/filtering", template: '[{"field":"id","operator":"IN","value":{{value}}}]' }],
        }),
      ],
    });
    def.links.push({
      name: "landing_campaign",
      from: "campaign_landing",
      to: "campaign",
      title: tx(msg("link-verb::属于")),
      inverseTitle: tx(msg("link-verb::有")),
      cardinality: "many_to_one",
      basis: "foreign_key",
      foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] },
      description: tx(msg("每条落地页按平台和活动编号自动对应到广告活动。")),
    });
    return def;
  },
  sampleChecks: [
    { source: "meta_accounts", items: "/data", required: ["/account_id", "/name", "/currency"], types: { "/account_id": "string", "/currency": "string" } },
    { source: "meta_campaigns", items: "/data", required: ["/id", "/name", "/status"], types: { "/id": "string" } },
    { source: "meta_campaign_landing", items: "/data", required: ["/id", "/name"], types: { "/id": "string" } },
    { source: "meta_insights", items: "/data", required: ["/campaign_id", "/date_start", "/spend", "/account_currency"], types: { "/spend": "string", "/date_start": "string" } },
  ],
  reconcile: [
    {
      measure: "spend",
      action: "get_insights",
      input: { ad_account_id: "{{setting.meta_account_id}}", fields: "spend,account_currency", level: "account", time_range: '{"since":"{{range.from}}","until":"{{range.to}}"}' },
      total: "/data/0/spend",
      tolerance: 0.01,
    },
  ],
  backfill: { days: 28, reason: msg("平台自报的转化按归因窗口回补，最近 28 天的转化数和转化价值还会变。") },
  pitfalls: [
    { id: "conversion_types", text: msg("purchase、omni_purchase、offsite_conversion.fb_pixel_purchase 是同一批购买的不同统计口径，不能相加；数据包只取一种（默认 omni_purchase，在本体设置「Meta 购买转化的统计口径」里改）。") },
    { id: "view_windows", text: msg("自 2026-01-12 起 7d_view、28d_view 归因窗口不再返回数据（不报错、只是空），数据包不请求它们，按每个广告组自己的归因设置取数。") },
    { id: "budget_minor_units", text: msg("活动的 daily_budget 是最小货币单位（分），数据包乘 0.01；日元、韩元等没有小数的币种不除，按本体设置「Meta 广告账户币种」判断。") },
    { id: "history", text: msg("多数细分最多回看 13 个月，更早的数据查不到。") },
    { id: "accounts_empty", text: msg("用系统用户 token 连接时，/me/adaccounts（list_ad_accounts）常常返回空列表：这不是没有账户，是这个 token 不按「我」列账户。列表是空的就请用户直接填广告账户编号（act_ 开头，在 Meta 商务管理平台的广告账户设置里能看到），写进本体设置「Meta 广告账户」。") },
  ],
  decisions: ["meta_conversion_action", "attribution_window"],
};
