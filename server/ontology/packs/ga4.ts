// GA4 数据包（设计 §2.5；计划 M2-2）：每日访问（日期 × 来源 / 媒介 × 活动名称）、每日落地页访问（日期 × 落地页）。
// 官方文档：runReport https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport ，
// 维度与指标 https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema
import { msg } from "../../../shared/i18n/index.ts";
import { standardAction } from "../../../shared/ontology/standard-actions.ts";
import type { OntologyDef, SourceBinding } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf, withPageSize } from "./build.ts";
import type { PlatformPack } from "./types.ts";

export const GA4_PACK_VERSION = "1";
const pack = { platform: "ga4" as const, version: GA4_PACK_VERSION };
/** 每页 250 行（官方默认 10,000）：一次实时查询最多 1,000 行，按 250 一页才翻得了页、每页也很小 */
const page = withPageSize(standardAction("ga4", "run_report")!.page, 250);
const METRICS = [{ name: "sessions" }, { name: "engagedSessions" }, { name: "keyEvents" }];
const metricMap = { sessions: { path: "/metricValues/0/value", scale: 1 }, engaged_sessions: { path: "/metricValues/1/value", scale: 1 }, key_events: { path: "/metricValues/2/value", scale: 1 } };

export const ga4Pack: PlatformPack = {
  platform: "ga4",
  version: GA4_PACK_VERSION,
  apiVersion: "v1beta",
  verifiedAt: "2026-10-10",
  detect: () => 0,
  requiredActions: [],
  scopes: ["https://www.googleapis.com/auth/analytics.readonly"],
  settings: [
    {
      key: "ga4_property_id",
      title: msg("GA4 媒体资源编号"),
      help: msg("GA4 媒体资源编号（纯数字），在 GA4「管理 → 媒体资源设置」里，不是 G- 开头的衡量 ID。"),
      required: true,
      // 列不出候选（Data API 没有列媒体资源的接口）：在卡片上直接填，格式校验 + 只读试调用验证（C 成熟连接）
      manual: { pattern: "^[0-9]{4,15}$", example: "123456789", help: msg("在 GA4「管理 → 媒体资源设置」里，纯数字的「媒体资源 ID」；不是 G- 开头的衡量 ID。") },
    },
  ],
  fragment(o): OntologyDef {
    const tx = txOf(o.locale);
    const s = (x: Omit<SourceBinding, "integration" | "pack">): SourceBinding => ({ ...x, integration: o.integration, pack });
    const report = (dimensions: string[]) => ({
      property_id: "{{setting.ga4_property_id}}",
      dateRanges: [{ startDate: "{{range.from}}", endDate: "{{range.to}}" }],
      dimensions: dimensions.map((name) => ({ name })),
      metrics: METRICS,
      limit: "{{page.size}}",
    });
    const date = prop(tx, "session_date", "date", msg("日期"), msg("访问发生在哪一天，按 GA4 媒体资源的时区划分。"));
    const counts = [
      prop(tx, "sessions", "number", msg("访问次数"), msg("这一天这一组的访问次数（会话数）。"), { synonyms: ["会话", "访问", "sessions", "セッション"] }),
      prop(tx, "engaged_sessions", "number", msg("有效访问"), msg("停留超过 10 秒、看了 2 个以上页面或完成了关键事件的访问次数。")),
      prop(tx, "key_events", "number", msg("关键事件"), msg("访问里完成关键事件（例如购买、留资）的次数。")),
    ];
    const sessionDims = ["source", "medium", "source_medium", "campaign_name", "date"];
    return {
      types: [
        {
          name: "session_daily",
          title: tx(msg("每日访问")),
          synonyms: ["访问", "流量", "sessions", "traffic", "セッション"],
          description: tx(msg("网站每天的访问次数，按来源 / 媒介和活动名称分开。看广告带来了多少访问就用它。")),
          kind: "event",
          origin: "source",
          storage: "live",
          primaryKey: ["session_date", "source_medium", "campaign_name"],
          titleProperty: "source_medium",
          timeProperty: "session_date",
          properties: [
            date,
            prop(tx, "source_medium", "text", msg("来源 / 媒介"), msg("访问从哪里来，例如 google / cpc、facebook / paid_social。")),
            prop(tx, "source", "text", msg("来源"), msg("来源 / 媒介的前半段，例如 google、facebook、(direct)。"), { synonyms: ["渠道", "source"] }),
            prop(tx, "medium", "text", msg("媒介"), msg("来源 / 媒介的后半段，例如 cpc、paid_social、(none)。")),
            prop(tx, "campaign_name", "text", msg("活动名称"), msg("访问带的活动名称（utm_campaign 或 Google Ads 自动标记）；拿不到时是 (not set)。")),
            ...counts,
          ],
          sources: [
            s({
              id: "ga4_sessions",
              action: "run_report",
              // 维度顺序就是映射里的位置，不要改
              input: report(["date", "sessionSourceMedium", "sessionCampaignName"]),
              items: "/rows",
              map: {
                session_date: { path: "/dimensionValues/0/value", parseDate: "ymd" },
                source_medium: "/dimensionValues/1/value",
                source: { path: "/dimensionValues/1/value", split: { sep: " / ", index: 0 } },
                medium: { path: "/dimensionValues/1/value", split: { sep: " / ", index: 1 } },
                campaign_name: "/dimensionValues/2/value",
                ...metricMap,
              },
              page,
            }),
          ],
        },
        {
          name: "landing_page_daily",
          title: tx(msg("每日落地页访问")),
          synonyms: ["落地页", "landing page", "ランディングページ"],
          description: tx(msg("每个落地页每天被访问的次数。看哪个页面接住了广告带来的流量就用它。")),
          kind: "event",
          origin: "source",
          storage: "live",
          primaryKey: ["session_date", "landing_page"],
          titleProperty: "landing_page",
          timeProperty: "session_date",
          properties: [date, prop(tx, "landing_page", "text", msg("落地页"), msg("访问进入网站的第一个页面路径，不带查询参数；拿不到时是 (not set)。")), ...counts],
          sources: [
            s({
              id: "ga4_landing_pages",
              action: "run_report",
              input: report(["date", "landingPage"]),
              items: "/rows",
              map: { session_date: { path: "/dimensionValues/0/value", parseDate: "ymd" }, landing_page: "/dimensionValues/1/value", ...metricMap },
              page,
            }),
          ],
        },
      ],
      links: [],
      constraints: [],
      guidance: [
        { name: "ga4_data_note", on: "session_daily", text: tx(msg("GA4 的数据在 24–48 小时内还会变，最近两天的数不要当最终值；开了 Google 信号时人数少的行会被隐藏，合计可能偏小。收入以店铺订单为准。")) },
      ],
      measures: [
        { name: "sessions", on: "session_daily", agg: "sum", property: "sessions", title: tx(msg("访问次数")) },
        { name: "engaged_sessions", on: "session_daily", agg: "sum", property: "engaged_sessions", title: tx(msg("有效访问")) },
        { name: "key_events", on: "session_daily", agg: "sum", property: "key_events", title: tx(msg("关键事件")) },
        { name: "landing_page_sessions", on: "landing_page_daily", agg: "sum", property: "sessions", title: tx(msg("落地页访问次数")) },
        { name: "landing_page_key_events", on: "landing_page_daily", agg: "sum", property: "key_events", title: tx(msg("落地页关键事件")) },
      ],
      metrics: [
        metric(tx, o, { name: "sessions", restatementDays: 2, title: msg("访问次数"), synonyms: ["会话数", "访问量", "流量", "sessions", "セッション数"], description: msg("网站的访问次数（会话数），回答「来了多少访问」。"), type: "simple", measure: "sessions", dimensions: sessionDims, perspective: "platform", format: "number" }),
        metric(tx, o, { name: "engagement_rate", restatementDays: 2, title: msg("有效访问率"), synonyms: ["互动率", "engagement rate", "エンゲージメント率"], description: msg("访问里有多少是有效访问：有效访问 ÷ 访问次数。"), type: "ratio", numerator: "engaged_sessions", denominator: "sessions", dimensions: sessionDims, perspective: "platform", format: "percent" }),
        metric(tx, o, { name: "key_events", restatementDays: 2, title: msg("关键事件数"), synonyms: ["转化（GA4）", "key events", "キーイベント"], description: msg("访问里完成关键事件（例如购买、留资）的次数。"), type: "simple", measure: "key_events", dimensions: sessionDims, perspective: "platform", format: "number" }),
        metric(tx, o, { name: "key_event_rate", restatementDays: 2, title: msg("关键事件率"), synonyms: ["转化率（GA4）", "key event rate"], description: msg("平均每次访问完成多少次关键事件：关键事件数 ÷ 访问次数。"), type: "ratio", numerator: "key_events", denominator: "sessions", dimensions: sessionDims, perspective: "platform", format: "ratio" }),
        metric(tx, o, { name: "landing_page_sessions", restatementDays: 2, title: msg("落地页访问次数"), synonyms: ["落地页流量", "landing page sessions"], description: msg("按落地页统计的访问次数，回答「哪个页面来的人最多」。"), type: "simple", measure: "landing_page_sessions", dimensions: ["landing_page", "date"], perspective: "platform", format: "number" }),
        metric(tx, o, { name: "landing_page_key_event_rate", restatementDays: 2, title: msg("落地页关键事件率"), synonyms: ["落地页转化率"], description: msg("每个落地页平均每次访问完成多少次关键事件，回答「哪个页面转化最好」。"), type: "ratio", numerator: "landing_page_key_events", denominator: "landing_page_sessions", dimensions: ["landing_page", "date"], perspective: "platform", format: "ratio" }),
      ],
      actions: [],
    };
  },
  sampleChecks: [
    { source: "ga4_sessions", items: "/rows", required: ["/dimensionValues/0/value", "/dimensionValues/1/value", "/metricValues/0/value"], types: { "/dimensionValues/0/value": "string", "/metricValues/0/value": "string" } },
    { source: "ga4_landing_pages", items: "/rows", required: ["/dimensionValues/0/value", "/dimensionValues/1/value", "/metricValues/0/value"], types: { "/metricValues/0/value": "string" } },
  ],
  backfill: { days: 2, reason: msg("GA4 的数据在 24–48 小时内还会变。") },
  pitfalls: [
    { id: "not_set", text: msg("(not set) 是拿不到来源或活动时的正常取值；比例高说明 UTM 或自动标记有问题。") },
    { id: "thresholding", text: msg("开了 Google 信号等情况下，人数少的行会被隐藏（阈值处理），合计会偏小。") },
    { id: "latency", text: msg("数据在 24–48 小时内还会变，最近两天的数不要当最终值。") },
    { id: "key_events", text: msg("「转化」在 2024-03 改名「关键事件」；把一个事件标成关键事件不追溯以前的数据。") },
  ],
  decisions: ["ga4_key_events"],
};
