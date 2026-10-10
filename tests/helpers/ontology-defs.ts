/**
 * 本体模型测试用的小定义：一个 DTC 风格的共享核心（广告活动、每日花费、营销活动）与一个大促场景。
 * 每次调用都返回新对象，测试可以随便改。
 */
import type { MetricDef, ObjectTypeDef, OntologyDef, PropertyDef } from "../../shared/ontology/types.ts";

export const prop = (name: string, type: PropertyDef["type"], extra: Partial<PropertyDef> = {}): PropertyDef => ({ name, title: name, type, ...extra });
const opts = (...vs: string[]) => vs.map((value) => ({ value }));

export function campaignType(): ObjectTypeDef {
  return {
    name: "campaign",
    title: "广告活动",
    synonyms: ["投放计划"],
    kind: "entity",
    origin: "source",
    primaryKey: ["platform", "external_id"],
    titleProperty: "name",
    properties: [
      prop("platform", "single_select", { required: true, options: opts("meta", "google_ads"), synonyms: ["渠道"] }),
      prop("external_id", "identifier", { required: true }),
      prop("name", "text", { required: true, index: true }),
      prop("status", "single_select", { options: opts("active", "paused", "archived"), index: true }),
      prop("utm_campaign", "text", { index: true }),
    ],
    sources: [
      {
        id: "meta_campaigns",
        integration: "meta-ads",
        action: "list_campaigns",
        input: { ad_account_id: "{{setting.meta_account_id}}", fields: "id,name,status", limit: "{{page.size}}" },
        items: "/data",
        map: { platform: { const: "meta" }, external_id: "/id", name: "/name", status: { path: "/status", lower: true } },
        page: { style: "cursor", param: "/after", next: "/paging/cursors/after", hasNext: "/paging/next" },
        pack: { platform: "meta", version: "1" },
      },
    ],
    storage: "live",
  };
}

export function spendType(): ObjectTypeDef {
  return {
    name: "ad_spend_daily",
    title: "每日花费",
    kind: "event",
    origin: "source",
    primaryKey: ["platform", "campaign_id", "date"],
    titleProperty: "campaign_id",
    timeProperty: "date",
    properties: [
      prop("platform", "single_select", { required: true, options: opts("meta", "google_ads") }),
      prop("campaign_id", "identifier", { required: true }),
      prop("date", "date", { required: true }),
      prop("spend", "currency", { currency: "CNY" }),
      prop("conversion_value", "currency", { currency: "CNY" }),
    ],
    sources: [
      {
        id: "meta_insights",
        integration: "meta-ads",
        action: "get_insights",
        input: { level: "campaign", time_range: '{"since":"{{range.from}}","until":"{{range.to}}"}' },
        items: "/data",
        map: {
          platform: { const: "meta" },
          campaign_id: "/campaign_id",
          date: { path: "/date_start", parseDate: "ymd" },
          spend: "/spend",
          conversion_value: { path: "/action_values", find: { where: { action_type: "purchase" }, path: "/value" }, default: 0 },
        },
      },
    ],
    storage: "live",
  };
}

export function initiativeType(): ObjectTypeDef {
  return {
    name: "marketing_initiative",
    title: "营销活动",
    kind: "entity",
    origin: "native",
    primaryKey: ["key"],
    titleProperty: "name",
    properties: [prop("key", "text", { required: true }), prop("name", "text", { required: true }), prop("start_date", "date"), prop("end_date", "date")],
    storage: "stored",
  };
}

export function roasMetric(): MetricDef {
  return {
    name: "platform_roas",
    title: "ROAS（平台口径）",
    synonyms: ["投产比"],
    description: "平台自报转化价值 ÷ 花费",
    type: "ratio",
    numerator: "conversion_value",
    denominator: "spend",
    dimensions: ["platform", "campaign", "campaign.platform", "marketing_initiative", "date"],
    grains: ["day", "week"],
    timezone: "Asia/Shanghai",
    perspective: "platform",
    format: "ratio",
  };
}

export function coreDef(): OntologyDef {
  return {
    description: "DTC 营销",
    types: [campaignType(), spendType(), initiativeType()],
    links: [
      {
        name: "spend_campaign",
        from: "ad_spend_daily",
        to: "campaign",
        title: "属于",
        inverseTitle: "每日花费",
        cardinality: "many_to_one",
        basis: "foreign_key",
        foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] },
      },
      { name: "initiative_campaigns", from: "marketing_initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual" },
    ],
    constraints: [{ name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期" }],
    guidance: [{ name: "jpy", text: "日本市场的金额单位是 JPY，不要换算" }],
    measures: [
      { name: "spend", on: "ad_spend_daily", agg: "sum", property: "spend", title: "花费" },
      { name: "conversion_value", on: "ad_spend_daily", agg: "sum", property: "conversion_value", title: "转化价值" },
    ],
    metrics: [
      roasMetric(),
      { name: "spend_total", title: "花费", description: "广告花费", type: "simple", measure: "spend", dimensions: ["platform", "date"], grains: ["day"], timezone: "Asia/Shanghai", currency: "CNY", perspective: "platform", format: "currency" },
    ],
    actions: [{ name: "create_initiative", title: "新建营销活动", on: "marketing_initiative", kind: "internal", op: "create", parameters: { type: "object", properties: {} } }],
    groupingRules: [{ name: "by_prefix", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "double11" }, match: { property: "name", prefix: "1111_" } }],
  };
}

export function scenarioDef(): OntologyDef {
  return {
    types: [
      {
        name: "big_promo.target",
        title: "大促目标",
        kind: "entity",
        origin: "native",
        primaryKey: ["_auto"],
        titleProperty: "label",
        properties: [prop("label", "text", { required: true }), prop("amount", "currency", { currency: "CNY" })],
        storage: "stored",
      },
    ],
    links: [{ name: "target_campaigns", from: "big_promo.target", to: "campaign", title: "覆盖", inverseTitle: "大促目标", cardinality: "one_to_many", basis: "manual" }],
    constraints: [{ name: "tier_set", on: "campaign", check: "promo_tier != null", severity: "warn", message: "大促分层要填" }],
    guidance: [],
    measures: [],
    metrics: [{ reuse: "platform_roas" }],
    actions: [],
    uses: ["campaign"],
    extends: { campaign: { properties: [prop("promo_tier", "single_select", { options: opts("a", "b") })] } },
  };
}

/** 深拷贝后改一下 */
export const mut = <T>(v: T, fn: (x: T) => void): T => {
  const c = structuredClone(v);
  fn(c);
  return c;
};
