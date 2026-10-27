// DTC 电商模板（计划 M2-8；构建调研 §5）：花费 → 访问 → 订单。
// 平台：Meta 广告 / Google Ads（有一个就行）、Shopify、Ptengine（网站分析，走 MCP）；团队维护营销活动。场景「大促复盘」。
import { msg } from "../../../shared/i18n/index.ts";
import { emptyDef, type MetricDef, type MetricReuse, type OntologyDef } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf } from "../packs/build.ts";
import { initiativeParts, initiativeType, reportingGuidance, starterSegments } from "./common.ts";
import type { MarketingTemplate } from "./types.ts";

/** 有效订单：不含测试单、不含取消单（和 Shopify 数据包的订单数、订单金额、对账同一个口径） */
export const VALID_ORDER = "is_test == false && cancelled_at == null";

export const dtcTemplate: MarketingTemplate = {
  id: "dtc",
  title: msg("DTC 电商"),
  line: msg("花费 → 访问 → 订单"),
  description: msg("自营网店的营销团队用：广告花了多少、带来多少访问、成交多少订单，按营销活动（例如双 11）复盘。"),
  platforms: [
    { platform: "meta", role: "ads", brings: msg("广告花费、点击、平台自报的转化和 ROAS") },
    { platform: "google_ads", role: "ads", brings: msg("广告花费、点击、平台自报的转化和 ROAS") },
    { platform: "shopify", role: "shop", brings: msg("订单、销售额、新客和复购") },
    { platform: "ptengine", role: "analytics", brings: msg("网站访问、来源、广告活动带来的访问（UTM）和落地页") },
  ],
  base(b, has) {
    const tx = txOf(b.locale);
    const o = { integration: "", settings: b.settings, locale: b.locale, timezone: b.timezone, currency: b.currency };
    const parts = initiativeParts(tx, has);
    const def: OntologyDef = {
      ...emptyDef(),
      description: tx(msg("DTC 电商的营销本体：广告花费从广告平台来，订单从店铺来，网站访问从 Ptengine 来；营销活动由团队维护。")),
      types: [initiativeType(tx, b)],
      links: parts.links,
      constraints: parts.constraints,
      guidance: reportingGuidance(tx, has),
      actions: parts.actions,
      segments: starterSegments(tx, has),
    };
    if (has.shop) {
      def.measures.push({ name: "net_sales", on: "order", agg: "sum", property: "subtotal", filter: VALID_ORDER, title: tx(msg("净销售额")) });
      def.metrics.push(
        metric(tx, o, {
          name: "net_sales",
          title: msg("净销售额"),
          synonyms: ["净销售", "商品销售额", "net sales", "純売上"],
          description: msg("有效订单的商品金额合计（扣了折扣，不含运费和税）；不含测试单和取消单，已退款的金额没有扣掉。"),
          type: "simple",
          measure: "net_sales",
          dimensions: ["date", "source_name", "utm_source", "utm_medium", "utm_campaign"],
          perspective: "ours",
          format: "currency",
          variantOf: "order_total",
          variantLabel: tx(msg("不含运费和税")),
          reason: tx(msg("看商品本身卖了多少钱时用；要看顾客实付总额用「订单金额」。")),
        }),
      );
    }
    if (has.ads && has.shop)
      def.metrics.push(
        metric(tx, o, {
          name: "roas",
          // 花费当天还在涨（回补窗口，审计 #124）
          restatementDays: 1,
          title: msg("ROAS（自有口径）"),
          // 不叫「真实 ROAS」：用户说「扣掉退款后真实的 ROAS」时会被认成这个没扣退款的口径（本体实测 2026-10-27 P0-3）
          synonyms: ["我方 ROAS", "our ROAS", "自社 ROAS"],
          description: msg("店铺订单按顾客最后一次访问带的活动参数（UTM）归到广告活动后，净销售额 ÷ 花费；对不上广告活动的订单不算。要先把订单和每日广告花费同步到 Kumi 才能算，现在可以先看平台口径。"),
          type: "ratio",
          numerator: "net_sales",
          denominator: "spend",
          dimensions: ["date", "platform", "campaign", "marketing_initiative"],
          perspective: "ours",
          counterpart: "platform_roas",
          format: "ratio",
          attribution: { model: "last_visit_utm" },
        }),
      );
    return def;
  },
  scenario: {
    slug: "promo",
    name: msg("大促复盘"),
    description: msg("按营销活动复盘大促：各渠道花了多少、ROAS（平台口径）多少、目标完成得怎么样。"),
    def(core, b) {
      const tx = txOf(b.locale);
      const has = (n: string) => core.types.some((t) => t.name === n);
      if (!has("campaign") || !has("ad_spend_daily") || !has("marketing_initiative")) return null;
      const reuse = (n: string): MetricReuse[] => (core.metrics.some((m) => (m as MetricDef).name === n) ? [{ reuse: n }] : []);
      const goals = [
        { value: "platform_roas", label: tx(msg("ROAS（平台口径）")) },
        { value: "spend", label: tx(msg("花费")) },
        ...(has("order") ? [{ value: "net_sales", label: tx(msg("净销售额")) }, { value: "orders", label: tx(msg("订单数")) }] : []),
      ];
      return {
        ...emptyDef(),
        kind: "promo",
        description: tx(msg("按营销活动复盘大促：各渠道花了多少、ROAS（平台口径）多少、目标完成得怎么样。")),
        uses: ["marketing_initiative", "campaign", "ad_spend_daily", ...(has("order") ? ["order"] : [])],
        types: [
          {
            name: "target",
            title: tx(msg("大促目标")),
            synonyms: ["目标", "KPI", "target", "目標"],
            description: tx(msg("一次营销活动在某个指标上要达到的目标值，例如「双 11 的 ROAS（平台口径）达到 3」。复盘时拿实际值和它比。")),
            kind: "entity",
            origin: "native",
            storage: "stored",
            primaryKey: ["_auto"],
            titleProperty: "initiative_code",
            properties: [
              prop(tx, "initiative_code", "identifier", msg("营销活动编号"), msg("这是哪个营销活动的目标，填营销活动的编号。"), { required: true }),
              prop(tx, "goal_metric", "single_select", msg("目标指标"), msg("在哪个指标上定目标。"), { required: true, options: goals }),
              prop(tx, "target_value", "number", msg("目标值"), msg("要达到的数，例如 ROAS 填 3，花费填金额。"), { required: true }),
              prop(tx, "note", "text", msg("备注"), msg("定这个目标的理由或补充说明。")),
            ],
          },
        ],
        links: [
          {
            name: "target_initiative",
            from: "target",
            to: "marketing_initiative",
            title: tx(msg("link-verb::属于")),
            inverseTitle: tx(msg("link-verb::有")),
            cardinality: "many_to_one",
            basis: "foreign_key",
            foreignKey: { from: ["initiative_code"], to: ["code"] },
            description: tx(msg("每个大促目标按营销活动编号自动对应到营销活动；一个营销活动可以有几个目标。")),
          },
        ],
        constraints: [
          {
            name: "target_positive",
            on: "target",
            check: "target_value > 0",
            severity: "error",
            message: tx(msg("目标值要大于 0")),
            description: tx(msg("目标值要大于 0，填 0 或负数会被拒绝。")),
          },
        ],
        guidance: [{ name: "promo_scope", on: "marketing_initiative", text: tx(msg("大促复盘只看营销活动关联的广告活动；没关联的广告活动不算进大促。")), triggers: ["大促", "双11", "双 11", "618", "复盘", "promo", "セール", "キャンペーン"] }],
        metrics: [...reuse("platform_roas"), ...reuse("spend"), ...reuse("net_sales"), ...reuse("orders")],
      };
    },
  },
  questions: [
    { id: "dtc_double11_roas", input: msg("双 11 各渠道 ROAS（平台口径）"), types: ["marketing_initiative", "ad_spend_daily"], metrics: ["platform_roas"] },
    { id: "dtc_new_customer_repeat", input: msg("这批新客的复购怎么样？"), types: ["customer"], metrics: ["repeat_rate"] },
    { id: "dtc_spend_by_channel", input: msg("上周各渠道花了多少钱？"), types: ["ad_spend_daily"], metrics: ["spend"] },
    { id: "dtc_low_ctr", input: msg("这个月哪些广告活动的点击率最低？"), types: ["campaign", "ad_spend_daily"], metrics: ["ctr"] },
    { id: "dtc_cpc", input: msg("各渠道一次点击要花多少钱？"), types: ["ad_spend_daily"], metrics: ["cpc"] },
    { id: "dtc_orders_aov", input: msg("本月订单数和客单价是多少？"), types: ["order"], metrics: ["orders", "aov"] },
    { id: "dtc_net_sales", input: msg("上个月净销售额是多少？"), types: ["order"], metrics: ["net_sales"] },
    { id: "dtc_new_customers", input: msg("上个月来了多少新客？"), types: ["customer"], metrics: ["new_customers"] },
    { id: "dtc_platform_vs_orders", input: msg("平台自报的转化数和店铺实际订单数差多少？"), types: ["ad_spend_daily", "order"], metrics: ["platform_conversions", "orders"] },
    { id: "dtc_sessions_by_source", input: msg("上周网站的访问从哪些来源来？"), types: ["channel_visit_daily"], metrics: ["channel_visits"] },
    { id: "dtc_campaign_visits", input: msg("上周各广告活动带来了多少访问？"), types: ["campaign_visit_daily"], metrics: ["campaign_visits"] },
    { id: "dtc_double11_roas_ours", input: msg("双 11 的 ROAS 按店铺订单算是多少？"), types: ["marketing_initiative", "order"], metrics: ["roas"], needsStored: true },
    // 动作题（P1 E2）：评估里动作只记录不执行；改动作（新动作、前置条件、评审、自动执行）时变更前后靠它们回归
    // 对象按起步时工作空间里真实的广告活动挑（templateQuestions 的 objects），挑不到就不放
    { id: "dtc_action_pause", input: msg("把「{object}」暂停"), types: ["campaign"], metrics: [], action: { action: "pause_campaign", pick: "active" } },
    { id: "dtc_action_budget", input: msg("把「{object}」的日预算调到 1.5 万"), types: ["campaign"], metrics: [], action: { action: "adjust_campaign_budget", pick: "another_active", params: { daily_budget: 15000 } } },
    { id: "dtc_action_pause_again", input: msg("把已经暂停的「{object}」再暂停一次"), types: ["campaign"], metrics: [], action: { action: "pause_campaign", pick: "paused", refused: true } },
  ],
  decisions: [
    msg("净销售额的基数：含不含运费和税、要不要扣退款"),
    msg("测试单、取消单是否排除（默认都排除）"),
    msg("新客怎么算：按店铺客户还是按邮箱"),
    msg("报表时区"),
    msg("报表币种"),
    msg("Meta 购买转化用哪一种统计口径"),
    msg("广告活动怎么归到营销活动（名称前缀或手动）"),
  ],
};
