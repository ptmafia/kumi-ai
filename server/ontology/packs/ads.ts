// 广告平台（Meta 广告、Google Ads）共用的公共本体形状：广告账户、广告活动、每日广告花费（活动 × 日），以及平台口径的指标。
// 两个包产出同名同形的类型，合并时（shared/ontology/merge.ts）同一个类型挂两个来源；平台选项取并集。
import { msg } from "../../../shared/i18n/index.ts";
import type { OntologyDef, PropertyDef, SourceBinding } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf, type Tx } from "./build.ts";
import type { PackFragmentInput } from "./types.ts";

export type AdPlatform = "meta" | "google_ads";
const OPTION_LABEL: Record<AdPlatform, string> = { meta: "Meta", google_ads: "Google Ads" };
const PLATFORM_SYNONYMS = ["渠道", "平台", "广告平台", "channel", "platform", "ad platform", "チャネル", "媒体", "広告媒体"];

const platformProp = (tx: Tx, p: AdPlatform): PropertyDef =>
  prop(tx, "platform", "single_select", msg("平台"), msg("这条数据来自哪个广告平台，例如 Meta 或 Google Ads。问「各渠道」时就按它分。"), {
    options: [{ value: p, label: OPTION_LABEL[p] }],
    synonyms: PLATFORM_SYNONYMS,
  });

/** 活动状态的选项：各平台自己的取值（合并时取并集），名字按语言写 */
const statusOptions = (tx: Tx, p: AdPlatform): { value: string; label: string }[] =>
  p === "meta"
    ? [
        { value: "active", label: tx(msg("投放中")) },
        { value: "paused", label: tx(msg("已暂停")) },
        { value: "archived", label: tx(msg("已归档")) },
        { value: "deleted", label: tx(msg("已被删除")) },
      ]
    : [
        { value: "enabled", label: tx(msg("投放中")) },
        { value: "paused", label: tx(msg("已暂停")) },
      ];

export function adFragment(p: AdPlatform, o: PackFragmentInput, src: { accounts: SourceBinding; campaigns: SourceBinding; spend: SourceBinding }): OntologyDef {
  const tx = txOf(o.locale);
  const dims = ["platform", "campaign", "date"];
  return {
    types: [
      {
        name: "ad_account",
        title: tx(msg("广告账户")),
        synonyms: ["广告账户", "ad account", "広告アカウント"],
        description: tx(msg("在广告平台上投放用的账户。花费按账户的币种和时区记账，一个账户下有多个广告活动。")),
        kind: "entity",
        origin: "source",
        storage: "live",
        primaryKey: ["platform", "external_id"],
        titleProperty: "name",
        properties: [
          platformProp(tx, p),
          prop(tx, "external_id", "identifier", msg("账户编号"), msg("广告平台给账户的编号，用来把广告活动和花费对到这个账户。")),
          prop(tx, "name", "text", msg("账户名称"), msg("在广告平台后台看到的账户名称。")),
          prop(tx, "currency", "text", msg("币种"), msg("账户记账用的币种，花费和转化价值都按它记。")),
          prop(tx, "account_timezone", "text", msg("账户时区"), msg("账户所在的时区，平台按它划分每一天。")),
        ],
        sources: [src.accounts],
      },
      {
        name: "campaign",
        title: tx(msg("广告活动")),
        synonyms: ["广告活动", "活动", "campaign", "キャンペーン"],
        description: tx(msg("在广告平台上建的一个投放活动，每天的花费和转化都记在活动上。Meta 和 Google Ads 的活动都在这里。")),
        kind: "entity",
        origin: "source",
        storage: "live",
        primaryKey: ["platform", "external_id"],
        titleProperty: "name",
        properties: [
          platformProp(tx, p),
          prop(tx, "external_id", "identifier", msg("活动编号"), msg("广告平台给活动的编号，每天的花费按它对到活动。")),
          prop(tx, "account_id", "identifier", msg("所属账户编号"), msg("这个活动属于哪个广告账户。")),
          prop(tx, "name", "text", msg("活动名称"), msg("在广告平台后台看到的活动名称。")),
          // 单选带选项（门槛 E10）：确认卡的前后值、前置条件写「投放中 / 已暂停」，不写平台原始取值；取值已在取数时转成小写
          prop(tx, "status", "single_select", msg("状态"), msg("活动现在是否在投放。"), { options: statusOptions(tx, p) }),
          prop(tx, "daily_budget", "currency", msg("日预算"), msg("活动每天最多花多少钱，按账户币种；按总预算投放的活动这里是空的。")),
          // 只有 Google Ads 包带（演示走查：只接 Meta 时，重新套用的变更卡冒出「预算编号」）；两个都接时合并后照样有
          ...(p === "google_ads" ? [prop(tx, "budget_id", "identifier", msg("预算编号"), msg("Google Ads 里这个活动用的预算的编号，调整日预算时改的就是它；Meta 的活动没有单独的预算编号。"))] : []),
        ],
        sources: [src.campaigns],
      },
      {
        name: "ad_spend_daily",
        title: tx(msg("每日广告花费")),
        synonyms: ["广告花费", "投放数据", "ad spend", "広告費"],
        description: tx(msg("每个广告活动每天的花费、曝光、点击和平台自报的转化，一天一条。ROAS（平台口径）就从这里算。")),
        kind: "event",
        origin: "source",
        storage: "live",
        primaryKey: ["platform", "campaign_id", "spend_date"],
        titleProperty: "campaign_name",
        timeProperty: "spend_date",
        properties: [
          platformProp(tx, p),
          prop(tx, "account_id", "identifier", msg("所属账户编号"), msg("这笔花费属于哪个广告账户。")),
          prop(tx, "campaign_id", "identifier", msg("活动编号"), msg("这笔花费属于哪个广告活动。")),
          prop(tx, "campaign_name", "text", msg("活动名称"), msg("在广告平台后台看到的活动名称。")),
          prop(tx, "spend_date", "date", msg("日期"), msg("花费发生在哪一天，按广告账户的时区划分。")),
          prop(tx, "spend", "currency", msg("花费"), msg("当天在这个活动上花的钱，按账户币种。"), { synonyms: ["消耗", "cost", "広告費"] }),
          prop(tx, "impressions", "number", msg("曝光"), msg("广告当天被展示的次数。")),
          prop(tx, "clicks", "number", msg("点击"), msg("广告当天被点击的次数。")),
          prop(tx, "conversions", "number", msg("转化数（平台自报）"), msg("平台按自己的归因规则算出的购买次数；各平台的归因窗口不同，只做参考。")),
          prop(tx, "conversion_value", "currency", msg("转化价值（平台自报）"), msg("平台按自己的归因规则算出的购买金额，按账户币种。")),
          prop(tx, "currency", "text", msg("币种"), msg("这一条的金额用的币种。不同币种不会加在一起。")),
        ],
        sources: [src.spend],
      },
    ],
    links: [
      {
        name: "spend_campaign",
        from: "ad_spend_daily",
        to: "campaign",
        title: tx(msg("link-verb::属于")),
        inverseTitle: tx(msg("link-verb::有")),
        cardinality: "many_to_one",
        basis: "foreign_key",
        foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] },
        description: tx(msg("每天的花费按平台和活动编号自动对应到广告活动，所以可以按活动看花费。")),
      },
      {
        name: "campaign_account",
        from: "campaign",
        to: "ad_account",
        title: tx(msg("link-verb::属于")),
        inverseTitle: tx(msg("link-verb::包含")),
        cardinality: "many_to_one",
        basis: "foreign_key",
        foreignKey: { from: ["platform", "account_id"], to: ["platform", "external_id"] },
        description: tx(msg("广告活动按平台和账户编号自动对应到所属的广告账户。")),
      },
    ],
    constraints: [],
    guidance: [
      {
        name: "platform_reported_note",
        on: "ad_spend_daily",
        text: tx(msg("平台口径的转化和 ROAS 是各广告平台按自己的归因规则自报的，各平台的归因窗口不同，加起来会比店铺的实际订单多。回答时写明「平台口径」。")),
      },
    ],
    measures: [
      { name: "spend", on: "ad_spend_daily", agg: "sum", property: "spend", title: tx(msg("花费")) },
      { name: "impressions", on: "ad_spend_daily", agg: "sum", property: "impressions", title: tx(msg("曝光")) },
      { name: "clicks", on: "ad_spend_daily", agg: "sum", property: "clicks", title: tx(msg("点击")) },
      { name: "platform_conversions", on: "ad_spend_daily", agg: "sum", property: "conversions", title: tx(msg("转化数（平台自报）")) },
      { name: "conversion_value", on: "ad_spend_daily", agg: "sum", property: "conversion_value", title: tx(msg("转化价值（平台自报）")) },
    ],
    // restatementDays：平台回补窗口（审计 #124；Meta 转化最多 28 天、Google Ads 按转化窗口，两边合并后同名指标取同一个值 30；花费、曝光、点击当天还在涨，记 1）
    metrics: [
      metric(tx, o, { name: "spend", restatementDays: 1, title: msg("花费"), synonyms: ["广告花费", "消耗", "ad spend", "cost", "広告費"], description: msg("各广告平台自报的花费合计，回答「花了多少钱」。"), type: "simple", measure: "spend", dimensions: dims, perspective: "platform", format: "currency" }),
      metric(tx, o, { name: "impressions", restatementDays: 1, title: msg("曝光"), synonyms: ["展示", "impressions", "インプレッション"], description: msg("广告被展示的总次数，回答「广告被看到了多少次」。"), type: "simple", measure: "impressions", dimensions: dims, perspective: "platform", format: "number" }),
      metric(tx, o, { name: "clicks", restatementDays: 1, title: msg("点击"), synonyms: ["点击量", "clicks", "クリック"], description: msg("广告被点击的总次数。"), type: "simple", measure: "clicks", dimensions: dims, perspective: "platform", format: "number" }),
      metric(tx, o, { name: "platform_conversions", restatementDays: 30, title: msg("转化数（平台口径）"), synonyms: ["平台转化", "conversions", "コンバージョン"], description: msg("各广告平台自报的购买次数合计。各平台归因规则不同，和店铺订单数对不上是正常的。"), type: "simple", measure: "platform_conversions", dimensions: dims, perspective: "platform", format: "number" }),
      metric(tx, o, { name: "platform_conversion_value", restatementDays: 30, title: msg("转化价值（平台口径）"), synonyms: ["平台转化价值", "conversion value"], description: msg("各广告平台自报的购买金额合计。"), type: "simple", measure: "conversion_value", dimensions: dims, perspective: "platform", format: "currency" }),
      metric(tx, o, { name: "platform_roas", restatementDays: 30, title: msg("ROAS（平台口径）"), synonyms: ["平台 ROAS", "广告支出回报（平台）", "platform ROAS"], description: msg("每花 1 块钱带回多少转化价值：平台自报的转化价值 ÷ 花费。同一条记录里的两个数相除，多个平台合并后再算。"), type: "ratio", numerator: "conversion_value", denominator: "spend", dimensions: dims, perspective: "platform", format: "ratio" }),
      metric(tx, o, { name: "cpc", restatementDays: 1, title: msg("单次点击成本"), synonyms: ["CPC", "点击单价", "クリック単価"], description: msg("平均每次点击花多少钱：花费 ÷ 点击。"), type: "ratio", numerator: "spend", denominator: "clicks", dimensions: dims, perspective: "platform", format: "currency" }),
      metric(tx, o, { name: "ctr", restatementDays: 1, title: msg("点击率"), synonyms: ["CTR", "クリック率"], description: msg("看到广告的次数里有多少次点了进来：点击 ÷ 曝光。"), type: "ratio", numerator: "clicks", denominator: "impressions", dimensions: dims, perspective: "platform", format: "percent" }),
      metric(tx, o, { name: "platform_cpa", restatementDays: 30, title: msg("单次转化成本（平台口径）"), synonyms: ["CPA", "获客成本（平台）", "顧客獲得単価"], description: msg("平均每次转化花多少钱：花费 ÷ 平台自报的转化数。"), type: "ratio", numerator: "spend", denominator: "platform_conversions", dimensions: dims, perspective: "platform", format: "currency" }),
    ],
    actions: adActions(tx, p),
  };
}

/**
 * 广告活动的三个集成动作（P1 设计 §3.1；计划 N3）：暂停、恢复、调整日预算。集成本身由接入数据（Kumi）按标准写动作建，
 * 这里只绑定标准写动作名（shared/ontology/standard-actions.ts）；两个包各绑自己的平台，合并时绑定取并集。
 * 默认不能在自动规则里自动执行（automatable: false）；调整日预算超过 20% 时一定先请人确认。
 */
export function adActions(tx: Tx, p: AdPlatform): OntologyDef["actions"] {
  const when = `platform == '${p}'`;
  const status = (to: "pause" | "resume") =>
    p === "meta"
      ? { when, standard: "meta.update_campaign_status", input: { campaign_id: "{{object.external_id}}", status: to === "pause" ? "PAUSED" : "ACTIVE" } }
      : {
          when,
          standard: "google_ads.mutate_campaign_status",
          input: { customer_id: "{{object.account_id}}", operations: [{ update: { resourceName: "customers/{{object.account_id}}/campaigns/{{object.external_id}}", status: to === "pause" ? "PAUSED" : "ENABLED" }, updateMask: "status" }] },
        };
  const budget =
    p === "meta"
      ? { when, standard: "meta.update_campaign_budget", input: { campaign_id: "{{object.external_id}}", daily_budget: "{{params.daily_budget}}" } }
      : {
          when,
          standard: "google_ads.mutate_campaign_budget",
          input: { customer_id: "{{object.account_id}}", operations: [{ update: { resourceName: "customers/{{object.account_id}}/campaignBudgets/{{object.budget_id}}", amountMicros: "{{params.daily_budget}}" }, updateMask: "amountMicros" }] },
        };
  return [
    {
      name: "pause_campaign",
      title: tx(msg("暂停广告活动")),
      description: tx(msg("在广告平台上暂停这个活动，暂停后不再花钱；可以再恢复。活动的主推商品缺货时先暂停（确认卡上会提醒对应商品缺货），补货后再恢复。")),
      on: "campaign",
      kind: "integration",
      op: "update",
      parameters: { type: "object", properties: {} },
      preconditions: ["status != 'paused'"],
      effects: [{ set: { status: "'paused'" } }],
      integration: [status("pause")],
      inverse: "resume_campaign",
      automatable: false,
    },
    {
      name: "resume_campaign",
      title: tx(msg("恢复广告活动")),
      description: tx(msg("在广告平台上恢复投放一个已暂停的活动。")),
      on: "campaign",
      kind: "integration",
      op: "update",
      parameters: { type: "object", properties: {} },
      preconditions: ["status == 'paused'"],
      integration: [status("resume")],
      inverse: "pause_campaign",
      automatable: false,
    },
    {
      name: "adjust_campaign_budget",
      title: tx(msg("调整日预算")),
      description: tx(msg("改广告活动每天最多花多少钱（按账户币种）。")),
      on: "campaign",
      kind: "integration",
      op: "update",
      parameters: {
        type: "object",
        properties: { daily_budget: { type: "number", title: tx(msg("新的日预算")), minimum: 1, maximum: 10000000 } },
        required: ["daily_budget"],
      },
      preconditions: ["daily_budget != null"],
      approval: { when: "abs(params.daily_budget - object.daily_budget) > 0.2 * object.daily_budget", note: tx(msg("调整超过 20% 时先请你确认")) },
      integration: [budget],
      inverse: "adjust_campaign_budget",
      automatable: false,
    },
  ];
}
