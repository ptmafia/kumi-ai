// Ptengine 数据包（营销起步模板的「网站分析」平台，取代 GA4；GA4 数据包保留，套用 / 从零搭建仍可用）。
// 来源优先是资产库里导入的 Ptengine 档案（设计 2026-11-19 §14、§15：经 Kumi 的 Ptengine 代理、用档案连接凭证，server/integrations/ptengine/source.ts）；
// 没导入档案时用 Ptengine 官方的 MCP 服务（https://mcp.ptengine.com/open-api/v1/mcp，OAuth 2.0 + PKCE，scope query:read）——两者在内存里都当成集成用
// （server/ontology/mcp-source.ts），动作名与参数相同（Run-Query 背后就是 Ptengine 的 /api/v1/data-query 场景），实时取数照旧走 live.ts（分块 / 缓存 / 限流 / 进度 / 截断标记）。
// 时间参数：Ptengine 11 月起所有入口（/api/v1、MCP、custom-app）只认 timeRange 对象（CalendarTimeRange：{ key: "custom", startTime, endTime } 含两端、
// { key: "lastDays", days }），旧的 customStart / customEnd / 预设串一律 INVALID_PARAMS（backend scenario-registry/param-normalize.ts），2026-11-22 按测试环境核对。
// 官方文档：https://helps.ptengine.com/en/ai/mcp ；工具与返回结构按 2026-10 真实调用核对（Run-Query traffic_insight：
// { title, columns, rows: [[…]], row_count, time_range: { start, endExclusive }, metadata }，一次只能按一个维度分组）。
// 写类能力（站内弹窗、A/B、个性化）Ptengine MCP 现在还没开放：数据包不预设动作；平台在 MCP 里加了写类工具后，
// 连接测试刷新出工具清单，就能用 ptengine.<工具名> 绑成本体动作（走确认卡，见 shared/ontology/standard-actions.ts mcpWriteRef）。
import { msg } from "../../../shared/i18n/index.ts";
import type { MapExpr, ObjectTypeDef, OntologyDef, PropertyDef, SourceBinding } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf, type Tx } from "./build.ts";
import type { PlatformPack } from "./types.ts";

export const PTENGINE_PACK_VERSION = "2";
const pack = { platform: "ptengine" as const, version: PTENGINE_PACK_VERSION };
const NONE = { style: "none" as const, param: "" };

/** 按一个维度分组的来源每天一块：日期取自返回的 time_range（这一块的第一天） */
const DAY_OF_CHUNK: MapExpr = { path: "/_top/time_range/start", regex: "^(\\d{4}-\\d{2}-\\d{2})", parseDate: "ymd" };
/** 维度值：平台对拿不到的（没带活动参数的访问）回空串——记成 (not set)，和 GA4 的写法一致，也是主键的一部分（不然整组被丢掉） */
const dimValue = (path: string): MapExpr => ({ path, regex: "^([\\s\\S]+)$", default: "(not set)" });
/** 每天每个维度最多取这么多组（平台默认 10,000；按访问次数排在前面的） */
const TOP_N = 500;

/** traffic_insight 的访问指标（按列名取；比例按访问次数折算成次数，合计时才能按访问加权） */
const visitMap: Record<string, MapExpr> = {
  sessions: "/sessions",
  visitors: "/user_count",
  bounced_sessions: { path: "/bounce_rate", times: "/sessions" },
  pageviews: "/page_view_count",
  clicks: "/page_click_count",
  duration_seconds: { path: "/avg_session_duration", scale: 0.001, times: "/sessions" },
};

const query = (params: Record<string, unknown>) => ({ queryType: "traffic_insight", profileId: "{{setting.ptengine_profile_id}}", params });
/** 本体取数的日期范围（含两端，按站点时区） */
const RANGE = { key: "custom", startTime: "{{range.from}}", endTime: "{{range.to}}" };
const byDay = (dimension: string, extra: Record<string, unknown> = {}) => query({ dimension, timeRange: RANGE, limit: TOP_N, ...extra });

function visitProps(tx: Tx): PropertyDef[] {
  return [
    prop(tx, "sessions", "number", msg("访问次数"), msg("这一天这一组的访问次数（会话数）。"), { synonyms: ["访问", "会话", "sessions", "visits", "セッション", "訪問"] }),
    prop(tx, "visitors", "number", msg("访客数"), msg("这一天这一组来了多少个不同的人（独立访客，UV）。")),
    prop(tx, "bounced_sessions", "number", msg("跳出的访问"), msg("只看了一个页面就离开的访问次数，按 Ptengine 的跳出率 × 访问次数折算。")),
    prop(tx, "pageviews", "number", msg("浏览量"), msg("页面被打开的总次数（PV）。")),
    prop(tx, "clicks", "number", msg("页面点击"), msg("访客在页面上点击的总次数。")),
    prop(tx, "duration_seconds", "number", msg("访问总时长（秒）"), msg("这些访问一共停留了多少秒，按平均访问时长 × 访问次数折算；除以访问次数就是平均访问时长。")),
  ];
}

export const ptenginePack: PlatformPack = {
  platform: "ptengine",
  version: PTENGINE_PACK_VERSION,
  apiVersion: "data-query scenarios (Kumi proxy / MCP)",
  verifiedAt: "2026-11-22",
  detect: () => 0,
  requiredActions: [],
  scopes: ["query:read"],
  settings: [
    {
      key: "ptengine_profile_id",
      title: msg("Ptengine 站点"),
      help: msg("要看哪个网站：Ptengine 里的站点（profile）。连接后可以直接从列表里选。"),
      required: true,
      from: { action: "List-Profiles", items: "/profiles", value: "/id", label: "/name" },
    },
    {
      key: "ptengine_site_domain",
      title: msg("Ptengine 站点域名"),
      help: msg("选好站点时自动带上，用来和广告落地页对上；不用填。"),
      required: false,
      siteDomain: true,
      from: { action: "List-Profiles", items: "/profiles", value: "/domain", label: "/name" },
    },
    {
      key: "ptengine_goal_id",
      title: msg("留资 / 转化目标"),
      help: msg("Ptengine 里哪个目标算留资或转化（例如提交表单、下单完成）。「留资数」「转化率」按它算；先选好站点，再从目标列表里选。"),
      required: false,
      metric: true,
      impact: msg("「留资数」「转化率」改按新的目标算"),
      from: { action: "List-Catalog", input: { kind: "goals", profileId: "{{setting.ptengine_profile_id}}" }, items: "/goals", value: "/goal_id", label: "/name" },
    },
  ],
  fragment(o): OntologyDef {
    const tx = txOf(o.locale);
    const s = (x: Omit<SourceBinding, "integration" | "pack" | "action" | "items" | "page">): SourceBinding => ({ ...x, action: "Run-Query", items: "/records", page: NONE, integration: o.integration, pack });
    const date = prop(tx, "visit_date", "date", msg("日期"), msg("访问发生在哪一天，按 Ptengine 站点的时区划分。"));
    const visits = visitProps(tx);
    const utm = () => prop(tx, "utm_campaign", "text", msg("活动参数（UTM）"), msg("访问带的 utm_campaign（广告给落地页加的活动参数）；没带参数的访问记为 (not set)。"), { synonyms: ["UTM", "utm_campaign", "活动参数", "キャンペーンパラメータ"] });
    const daily = (x: Omit<ObjectTypeDef, "kind" | "origin" | "storage" | "timeProperty">): ObjectTypeDef => ({ ...x, kind: "event", origin: "source", storage: "live", timeProperty: "visit_date" });
    const types: ObjectTypeDef[] = [
      daily({
        name: "site_visit_daily",
        title: tx(msg("网站每日访问")),
        synonyms: ["网站访问", "流量", "访问量", "PV", "UV", "traffic", "サイト訪問"],
        description: tx(msg("整个网站每天的访问次数、访客数、浏览量和跳出情况（来自 Ptengine）。看网站整体表现就用它。")),
        primaryKey: ["visit_date"],
        titleProperty: "visit_date",
        properties: [date, ...visits],
        sources: [s({ id: "ptengine_site_daily", input: query({ dimension: "date", timeRange: RANGE }), map: { visit_date: { path: "/date", parseDate: "ymd" }, ...visitMap } })],
      }),
      daily({
        name: "channel_visit_daily",
        title: tx(msg("每日来源访问")),
        synonyms: ["来源", "渠道", "流量来源", "traffic source", "channel", "流入元"],
        description: tx(msg("网站每天的访问按来源渠道分开（广告、搜索、直接访问、社交……）。看访问从哪里来就用它。")),
        primaryKey: ["visit_date", "source_channel"],
        titleProperty: "source_channel",
        properties: [
          date,
          prop(tx, "source_channel", "text", msg("来源渠道"), msg("Ptengine 认出的来源，例如「Campaign $$ facebook」（带活动参数的 Facebook 广告）、「Search $$ google」、「Direct」。")),
          prop(tx, "channel_type", "text", msg("渠道类型"), msg("来源渠道的前半段：Campaign（带活动参数的广告）、Search（搜索）、Direct（直接访问）、Referral（外链）、Social（社交）等。"), { synonyms: ["渠道类型", "channel type"] }),
          prop(tx, "source", "text", msg("来源"), msg("来源渠道的后半段，例如 facebook、google、line；直接访问没有。"), { synonyms: ["来源", "source"] }),
          ...visits,
        ],
        sources: [
          s({
            id: "ptengine_channel_daily",
            input: byDay("source_channel"),
            map: { visit_date: DAY_OF_CHUNK, source_channel: dimValue("/source_channel"), channel_type: { path: "/source_channel", split: { sep: " $$ ", index: 0 }, trim: true }, source: { path: "/source_channel", split: { sep: " $$ ", index: 1 }, trim: true }, ...visitMap },
            rangeChunkDays: 1,
          }),
        ],
      }),
      daily({
        name: "campaign_visit_daily",
        title: tx(msg("每日活动访问（UTM）")),
        synonyms: ["活动访问", "广告带来的访问", "UTM", "campaign traffic", "キャンペーン訪問"],
        description: tx(msg("网站每天的访问按活动参数（utm_campaign）分开。看哪个广告活动带来了多少访问、跳出多不多就用它；活动参数通常就是广告活动名称。")),
        primaryKey: ["visit_date", "utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [date, utm(), ...visits],
        sources: [s({ id: "ptengine_campaign_daily", input: byDay("campaign"), map: { visit_date: DAY_OF_CHUNK, utm_campaign: dimValue("/campaign"), ...visitMap }, rangeChunkDays: 1 })],
      }),
      daily({
        name: "landing_page_visit_daily",
        title: tx(msg("每日落地页访问")),
        synonyms: ["落地页", "着陆页", "landing page", "ランディングページ"],
        description: tx(msg("每个落地页（访问进入网站的第一个页面）每天的访问次数和跳出情况。看哪个页面接住了广告带来的流量就用它。")),
        primaryKey: ["visit_date", "landing_page"],
        titleProperty: "landing_page",
        properties: [
          date,
          prop(tx, "landing_page", "link", msg("落地页"), msg("访问进入网站的第一个页面（不带查询参数）；拿不到时是 (not set)。")),
          prop(tx, "product_handle", "identifier", msg("商品链接名"), msg("落地页是商品页（网址里有 /products/…）时，那一段商品链接名；接了 Shopify 时按它对到商品。不是商品页时是空的。")),
          ...visits,
        ],
        sources: [
          s({
            id: "ptengine_landing_daily",
            input: byDay("landing_page"),
            map: { visit_date: DAY_OF_CHUNK, landing_page: dimValue("/landing_page"), product_handle: { path: "/landing_page", regex: "/products/([^/?#]+)", lower: true }, ...visitMap },
            rangeChunkDays: 1,
          }),
        ],
      }),
      daily({
        name: "goal_conversion_daily",
        title: tx(msg("每日留资 / 转化")),
        synonyms: ["留资", "线索", "转化", "表单提交", "leads", "conversions", "コンバージョン", "リード"],
        description: tx(msg("每天完成「留资 / 转化目标」的人数，按活动参数（utm_campaign）分开；目标在本体设置「留资 / 转化目标」里选。看哪个广告活动带来的留资多就用它。")),
        primaryKey: ["visit_date", "utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [
          date,
          utm(),
          prop(tx, "converters", "number", msg("完成目标的人数"), msg("这一天这一组里完成了留资 / 转化目标的人数。"), { synonyms: ["留资数", "转化人数", "leads", "conversions"] }),
          prop(tx, "active_visitors", "number", msg("活跃访客"), msg("这一天这一组里来过网站的人数，算转化率的分母。")),
        ],
        sources: [
          s({
            id: "ptengine_goal_daily",
            input: byDay("campaign", { conversions: ["{{setting.ptengine_goal_id}}"] }),
            map: {
              visit_date: DAY_OF_CHUNK,
              utm_campaign: dimValue("/campaign"),
              converters: { path: "/_cells", find: { where: { name: "goal_{{setting.ptengine_goal_id}}_count" }, path: "/value" } },
              active_visitors: "/conversion_base",
            },
            rangeChunkDays: 1,
          }),
        ],
      }),
      {
        name: "campaign_param",
        title: tx(msg("活动参数（UTM）")),
        synonyms: ["UTM", "utm_campaign", "活动参数", "キャンペーンパラメータ"],
        description: tx(msg("网站最近 90 天出现过的活动参数（utm_campaign），每个一条。广告活动的落地页带的活动参数按它对上，就能从广告活动查到它带来的访问和留资。")),
        kind: "entity",
        origin: "source",
        storage: "live",
        primaryKey: ["utm_campaign"],
        titleProperty: "utm_campaign",
        properties: [utm(), prop(tx, "sessions_90d", "number", msg("近 90 天访问次数"), msg("最近 90 天带这个活动参数的访问次数。"))],
        sources: [s({ id: "ptengine_utm_campaigns", input: query({ dimension: "campaign", timeRange: { key: "lastDays", days: 90 }, limit: 1000 }), map: { utm_campaign: dimValue("/campaign"), sessions_90d: "/sessions" } })],
      },
    ];
    const daily_dims = (...xs: string[]) => [...xs, "date"];
    const ratio = (name: string, title: string, synonyms: string[], description: string, numerator: string, denominator: string, dimensions: string[], format: "percent" | "number" = "percent") =>
      metric(tx, o, { name, title, synonyms, description, type: "ratio", numerator, denominator, dimensions, perspective: "platform", format });
    const simple = (name: string, title: string, synonyms: string[], description: string, measure: string, dimensions: string[]) =>
      metric(tx, o, { name, title, synonyms, description, type: "simple", measure, dimensions, perspective: "platform", format: "number" });
    const site = daily_dims();
    const channel = daily_dims("channel_type", "source", "source_channel");
    const campaign = daily_dims("utm_campaign");
    const landing = daily_dims("landing_page");
    return {
      types,
      links: [
        {
          name: "campaign_visit_utm",
          from: "campaign_visit_daily",
          to: "campaign_param",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["utm_campaign"], to: ["utm_campaign"] },
          description: tx(msg("每天的活动访问按活动参数自动对应到活动参数（UTM）。")),
        },
        {
          name: "goal_conversion_utm",
          from: "goal_conversion_daily",
          to: "campaign_param",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["utm_campaign"], to: ["utm_campaign"] },
          description: tx(msg("每天的留资 / 转化按活动参数自动对应到活动参数（UTM）。")),
        },
      ],
      constraints: [],
      guidance: [
        {
          name: "ptengine_data_note",
          on: "site_visit_daily",
          text: tx(msg("Ptengine 今天的数还在增加；访客数按天相加，跨天来过几次的同一个人会算几次；跳出率和平均访问时长按访问次数加权折算，和 Ptengine 后台可能差 1% 左右。收入以店铺订单为准。")),
          triggers: ["访客", "UV", "跳出", "今天", "visitors", "bounce", "直帰"],
        },
        {
          name: "ptengine_utm_match",
          on: "campaign_visit_daily",
          text: tx(msg("活动参数（utm_campaign）通常就是广告活动名称，但要以广告落地页实际带的参数为准：Meta 的「活动落地页」里有它带的活动参数，对不上时说明是按名称对的。没带活动参数的访问不在任何活动下。")),
          triggers: ["UTM", "活动", "广告带来", "campaign", "キャンペーン"],
        },
      ],
      measures: [
        { name: "site_visits", on: "site_visit_daily", agg: "sum", property: "sessions", title: tx(msg("访问次数")) },
        { name: "site_visitors", on: "site_visit_daily", agg: "sum", property: "visitors", title: tx(msg("访客数")) },
        { name: "site_pageviews", on: "site_visit_daily", agg: "sum", property: "pageviews", title: tx(msg("浏览量")) },
        { name: "site_bounced", on: "site_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("跳出的访问")) },
        { name: "site_duration", on: "site_visit_daily", agg: "sum", property: "duration_seconds", title: tx(msg("访问总时长（秒）")) },
        { name: "channel_visits", on: "channel_visit_daily", agg: "sum", property: "sessions", title: tx(msg("来源访问次数")) },
        { name: "channel_bounced", on: "channel_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("来源跳出的访问")) },
        { name: "campaign_visits", on: "campaign_visit_daily", agg: "sum", property: "sessions", title: tx(msg("活动访问次数")) },
        { name: "campaign_bounced", on: "campaign_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("活动跳出的访问")) },
        { name: "landing_page_visits", on: "landing_page_visit_daily", agg: "sum", property: "sessions", title: tx(msg("落地页访问次数")) },
        { name: "landing_page_bounced", on: "landing_page_visit_daily", agg: "sum", property: "bounced_sessions", title: tx(msg("落地页跳出的访问")) },
        { name: "goal_converters", on: "goal_conversion_daily", agg: "sum", property: "converters", title: tx(msg("留资数")) },
        { name: "goal_active_visitors", on: "goal_conversion_daily", agg: "sum", property: "active_visitors", title: tx(msg("活跃访客")) },
      ],
      metrics: [
        simple("site_visits", msg("网站访问次数"), ["访问量", "访问次数", "会话数", "流量", "sessions", "visits", "セッション数", "訪問数"], msg("整个网站的访问次数（会话数），回答「网站来了多少访问」。"), "site_visits", site),
        simple("site_visitors", msg("网站访客数"), ["UV", "访客", "独立访客", "visitors", "ユーザー数"], msg("每天来网站的不同访客数相加；跨天来过几次的同一个人会算几次。"), "site_visitors", site),
        simple("site_pageviews", msg("网站浏览量"), ["PV", "页面浏览", "pageviews", "ページビュー"], msg("网站页面被打开的总次数。"), "site_pageviews", site),
        ratio("site_bounce_rate", msg("网站跳出率"), ["跳出率", "bounce rate", "直帰率"], msg("只看了一个页面就离开的访问占多少：跳出的访问 ÷ 访问次数（按访问次数加权）。"), "site_bounced", "site_visits", site),
        ratio("site_avg_visit_seconds", msg("平均访问时长（秒）"), ["停留时长", "访问时长", "average visit duration", "平均滞在時間"], msg("平均每次访问停留多少秒：访问总时长 ÷ 访问次数。"), "site_duration", "site_visits", site, "number"),
        simple("channel_visits", msg("来源访问次数"), ["渠道访问", "来源流量", "traffic by source", "流入数"], msg("按来源渠道分开的访问次数，回答「访问从哪里来」。"), "channel_visits", channel),
        ratio("channel_bounce_rate", msg("来源跳出率"), ["渠道跳出率", "bounce rate by source"], msg("每个来源渠道的访问里有多少只看了一个页面就走：跳出的访问 ÷ 访问次数。"), "channel_bounced", "channel_visits", channel),
        simple("campaign_visits", msg("活动访问次数"), ["广告带来的访问", "UTM 访问", "campaign sessions", "キャンペーン訪問数"], msg("按活动参数（utm_campaign）分开的访问次数，回答「哪个广告活动带来了多少访问」。"), "campaign_visits", campaign),
        ratio("campaign_bounce_rate", msg("活动跳出率"), ["广告流量跳出率", "campaign bounce rate"], msg("每个活动参数带来的访问里有多少只看了一个页面就走：跳出的访问 ÷ 访问次数。"), "campaign_bounced", "campaign_visits", campaign),
        simple("landing_page_visits", msg("落地页访问次数"), ["落地页流量", "landing page sessions", "LP 訪問数"], msg("按落地页分开的访问次数，回答「哪个页面来的人最多」。"), "landing_page_visits", landing),
        ratio("landing_page_bounce_rate", msg("落地页跳出率"), ["LP 跳出率", "landing page bounce rate", "LP 直帰率"], msg("每个落地页的访问里有多少只看了一个页面就走，回答「哪个页面没接住流量」。"), "landing_page_bounced", "landing_page_visits", landing),
        simple("goal_conversions", msg("留资数"), ["留资", "线索数", "转化人数", "表单提交数", "leads", "conversions", "リード数", "CV 数"], msg("完成「留资 / 转化目标」的人数（按天、按活动参数相加），回答「来了多少线索」。"), "goal_converters", campaign),
        ratio("goal_conversion_rate", msg("留资率"), ["转化率", "留资转化率", "lead rate", "conversion rate", "CVR", "CV 率"], msg("来过网站的人里有多少完成了留资 / 转化目标：留资数 ÷ 活跃访客。"), "goal_converters", "goal_active_visitors", campaign),
      ],
      actions: [],
    };
  },
  sampleChecks: [
    { source: "ptengine_site_daily", items: "/records", required: ["/date", "/sessions"], types: { "/date": "string", "/sessions": "number" } },
    { source: "ptengine_channel_daily", items: "/records", required: ["/source_channel", "/sessions"], types: { "/source_channel": "string" } },
    { source: "ptengine_campaign_daily", items: "/records", required: ["/campaign", "/sessions"], types: {} },
    { source: "ptengine_landing_daily", items: "/records", required: ["/landing_page", "/sessions"], types: {} },
    { source: "ptengine_goal_daily", items: "/records", required: ["/campaign", "/conversion_base"], types: {} },
  ],
  backfill: { days: 1, reason: msg("Ptengine 今天的数据还在增加。") },
  pitfalls: [
    { id: "one_dimension", text: msg("Run-Query 一次只能按一个维度分组：按来源、活动参数、落地页分开的来源每天取一次（日期取自返回的 time_range），天数多时调用次数多。") },
    { id: "profile_access", text: msg("Ptengine 的查询权限按站点逐个开通：没开通的站点连上、授权都成功，查出来也没有数，要请 Ptengine 客户经理开通。") },
    { id: "rates", text: msg("跳出率、平均访问时长按访问次数折算成次数再加总；Ptengine 返回的比例保留 4 位小数，合计和后台可能差 1% 左右。") },
    { id: "read_only", text: msg("Ptengine MCP 现在只开放读取（scope query:read），站内弹窗、A/B 测试、个性化这些还改不了；平台开放写类工具后在 MCP 连接里刷新工具清单就能绑成本体动作。") },
    { id: "profile_v5", text: msg("经导入的档案取数要求这个档案在 Ptengine 开通了新版数据（ptengineV5）：没开通时 Ptengine 回 PROFILE_NOT_AUTHORIZED，到 Ptengine 开通后再查。") },
  ],
  decisions: ["ptengine_goal"],
};
