/**
 * 营销起步模板入口（计划 M2-8）：TEMPLATES、按已就绪的平台拼出公共本体草稿片段（纯函数）、默认基准问题、场景定义。
 * 服务端的「一键起步」（读平台接入情况、写草稿 / 设置 / 基准问题 / 场景）在 ./apply.ts。
 *
 * 拼法：先合并已就绪平台的数据包片段（以 campaign 为公共类型，Meta 与 Google Ads 是同一个类型的两个来源），
 * 再合并模板自己的部分（营销活动、关系、验证规则、说明、动作、自有口径的指标）；广告平台的指标加上「按营销活动」分组。
 * 没就绪的平台不放进公共本体：它们的集成还不存在，放进去发布检查会拦住；界面在「数据接入」里写接通后能多回答哪些问题。
 */
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { metric, txOf } from "../packs/build.ts";
import { mergeDefs } from "../../../shared/ontology/merge.ts";
import type { StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import { emptyDef, isMetricReuse, type MetricDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { referencedMetrics } from "../../../shared/ontology/version.ts";
import { packOf, withoutActions } from "../packs/index.ts";
import { AB_PAGE_LINK, AB_TEST_TYPE, abTestPageLink, BLOCK_PAGE_LINK, BLOCK_TYPE, blockPageLink, ONSITE_PAGE_LINK, ONSITE_TYPE, onsitePageLink } from "../packs/ptengine.ts";
import { b2bTemplate } from "./b2b.ts";
import { dtcTemplate } from "./dtc.ts";
import type { ActionPick, MarketingTemplate, PlatformRole, TemplateBuild, TemplateId, TemplateObject, TemplateQuestion } from "./types.ts";

export type { MarketingTemplate, TemplateBuild, TemplateId, TemplateQuestion, PlatformRole, TemplatePlatform } from "./types.ts";

export const TEMPLATES: MarketingTemplate[] = [dtcTemplate, b2bTemplate];

export const isTemplateId = (s: string): s is TemplateId => TEMPLATES.some((t) => t.id === s);

export function templateOf(id: string): MarketingTemplate {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`no template ${id}`);
  return t;
}

/** 已就绪的平台有哪些角色 */
export function rolesOf(t: MarketingTemplate, platforms: StandardPlatform[]): Record<PlatformRole, boolean> {
  const has = (r: PlatformRole) => t.platforms.some((p) => p.role === r && platforms.includes(p.platform));
  return { ads: has("ads"), shop: has("shop"), analytics: has("analytics") };
}

/** 广告平台的指标可以按营销活动分组（「双 11 各渠道 ROAS」） */
function withInitiativeDimension(def: OntologyDef): OntologyDef {
  if (!def.links.some((l) => l.name === "initiative_campaigns")) return def;
  const adMeasures = new Set(def.measures.filter((m) => m.on === "ad_spend_daily").map((m) => m.name));
  for (const m of def.metrics) {
    if (isMetricReuse(m)) continue;
    const md = m as MetricDef;
    const uses = [md.measure, md.numerator, md.denominator].filter(Boolean) as string[];
    if (uses.length && uses.every((u) => adMeasures.has(u)) && !md.dimensions.includes("marketing_initiative")) {
      const i = md.dimensions.indexOf("date");
      md.dimensions = i < 0 ? [...md.dimensions, "marketing_initiative"] : [...md.dimensions.slice(0, i), "marketing_initiative", ...md.dimensions.slice(i)];
    }
  }
  return def;
}

/** 模板的公共本体片段：已就绪平台的数据包 + 模板自己的部分（纯函数） */
export function templateCore(t: MarketingTemplate, b: TemplateBuild): OntologyDef {
  const platforms = t.platforms.map((p) => p.platform).filter((p) => b.platforms[p]);
  let def = emptyDef();
  for (const p of platforms) def = mergeDefs(def, withoutActions(packOf(p).fragment({ integration: b.platforms[p]!, settings: b.settings, locale: b.locale, timezone: b.timezone, currency: b.currency }), b.skipActions?.[p] ?? []));
  const base = t.base(b, rolesOf(t, platforms));
  def = mergeDefs(def, base);
  def.description = base.description;
  const io = { locale: b.locale, timezone: b.timezone, currency: b.currency };
  return withSiteMetrics(withStoreMetrics(withSiteLinks(withLandingProduct(withCampaignOwner(withInitiativeDimension(def)), b.locale), b.locale), io), io);
}

/** 有效订单（与 Shopify 数据包、DTC 模板同一个口径） */
const VALID_ORDER = "is_test == false && cancelled_at == null";

/**
 * 订单的退款与订单 × 花费的指标（S 按需同步，设计 §2「同步什么」）：已有同名的不动（DTC 模板自己写了净销售额、自有口径 ROAS）。
 * - 有订单（带商品小计、已退款）：净销售额、净销售额（扣退款）——同一类型，实时就能算；
 * - 订单与每日广告花费都在：MER（扣退款）= 净销售额（扣退款）÷ 花费；ROAS（自有口径）= 按订单的活动参数归因到广告活动的净销售额 ÷ 花费。
 *   两个都跨类型，要先把订单和每日广告花费同步到 Kumi 才能算（发布时标「要先把数据同步到 Kumi 才能算」）。
 */
export function withStoreMetrics(def: OntologyDef, o: { locale?: Locale; timezone?: string; currency?: string }): OntologyDef {
  return withRefundPremises(storeMetrics(def, o), o);
}

/**
 * 没扣退款的金额类指标各挂一条前提（本体实测 2026-10-27 P0-3：没扣退款的 1.66 被说成「扣除退款后的真实 ROAS」）：
 * 指标最终用到订单上的金额合计（商品小计 / 实付金额）、却没用到退款金额的（订单金额、客单价、净销售额、自有口径 ROAS），
 * 挂一条「已退款的金额没有扣掉」——compute_metric 把挂在指标上的说明当成必述前提（mustState），「我替你做了这些选择」常显。
 * 用到退款金额的（净销售额（扣退款）、MER）不挂。按结构判断，不看名字和说明文字；已有同名说明的不动。
 */
export function withRefundPremises(def: OntologyDef, o: { locale?: Locale }): OntologyDef {
  const order = def.types.find((t) => t.name === "order");
  if (!order || !order.properties.some((p) => p.name === "refunded")) return def;
  const tx = txOf(o.locale);
  const measures = new Map(def.measures.map((m) => [m.name, m]));
  const metrics = new Map(def.metrics.filter((m) => !isMetricReuse(m)).map((m) => [(m as MetricDef).name, m as MetricDef]));
  // 指标最终用到的度量（派生的按表达式里引用的指标展开）
  const usedMeasures = (m: MetricDef, seen = new Set<string>()): string[] => {
    if (seen.has(m.name)) return [];
    seen.add(m.name);
    if (m.type === "derived" && m.expr) return referencedMetrics(m.expr, def).flatMap((n) => (metrics.get(n) ? usedMeasures(metrics.get(n)!, seen) : []));
    return [m.measure, m.numerator, m.denominator].filter((x): x is string => !!x);
  };
  const isRefunds = (n: string) => measures.get(n)?.on === "order" && measures.get(n)?.property === "refunded";
  const isSales = (n: string) => measures.get(n)?.on === "order" && measures.get(n)?.agg === "sum" && ["subtotal", "total"].includes(String(measures.get(n)?.property));
  const guidance = [...(def.guidance ?? [])];
  for (const m of metrics.values()) {
    const used = usedMeasures(m);
    if (!used.some(isSales) || used.some(isRefunds)) continue;
    const name = `${m.name}_refund_note`;
    if (guidance.some((g) => g.name === name)) continue;
    guidance.push({ name, metric: m.name, text: tx(msg("已退款的金额没有扣掉（这个数含后来退了款的订单）；要扣掉退款看「净销售额（扣退款）」")) });
  }
  return { ...def, guidance };
}

function storeMetrics(def: OntologyDef, o: { locale?: Locale; timezone?: string; currency?: string }): OntologyDef {
  const order = def.types.find((t) => t.name === "order");
  const props = new Set(order?.properties.map((p) => p.name) ?? []);
  if (!order || !props.has("subtotal") || !props.has("refunded")) return def;
  const tx = txOf(o.locale);
  const io = { integration: "", settings: {}, locale: o.locale, timezone: o.timezone ?? "UTC", currency: o.currency ?? "USD" };
  const hasMeasure = (n: string) => def.measures.some((m) => m.name === n);
  const hasMetric = (n: string) => def.metrics.some((m) => !isMetricReuse(m) && (m as MetricDef).name === n);
  const orderDims = ["date", "source_name", "utm_source", "utm_medium", "utm_campaign"].filter((d) => d === "date" || props.has(d));
  if (!hasMeasure("net_sales")) def.measures.push({ name: "net_sales", on: "order", agg: "sum", property: "subtotal", filter: VALID_ORDER, title: tx(msg("净销售额")) });
  if (!hasMeasure("refunds")) def.measures.push({ name: "refunds", on: "order", agg: "sum", property: "refunded", filter: VALID_ORDER, title: tx(msg("退款金额")) });
  if (!hasMetric("refunds"))
    def.metrics.push(metric(tx, io, { name: "refunds", title: msg("退款金额"), synonyms: ["退款", "refunds", "返金額"], description: msg("期间里下单的有效订单，到现在一共退给顾客多少钱（按下单日期算，不是退款发生的日期）。"), type: "simple", measure: "refunds", dimensions: orderDims, perspective: "ours", format: "currency" }));
  if (!hasMetric("net_sales"))
    def.metrics.push(
      metric(tx, io, {
        name: "net_sales",
        title: msg("净销售额"),
        synonyms: ["净销售", "商品销售额", "net sales", "純売上"],
        description: msg("有效订单的商品金额合计（扣了折扣，不含运费和税）；不含测试单和取消单，已退款的金额没有扣掉。"),
        type: "simple",
        measure: "net_sales",
        dimensions: orderDims,
        perspective: "ours",
        format: "currency",
      }),
    );
  if (!hasMetric("net_sales_after_refunds"))
    def.metrics.push(
      metric(tx, io, {
        name: "net_sales_after_refunds",
        title: msg("净销售额（扣退款）"),
        synonyms: ["扣退款销售额", "退款后销售额", "net sales after refunds", "返金控除後売上"],
        description: msg("净销售额减去这些订单到现在已退款的金额（按下单日期算；退款里含退回的运费和税时会多扣一点）。"),
        type: "derived",
        expr: "net_sales - refunds",
        dimensions: ["date"],
        perspective: "ours",
        format: "currency",
      }),
    );
  const spend = def.metrics.some((m) => !isMetricReuse(m) && (m as MetricDef).name === "spend") && def.measures.some((m) => m.name === "spend" && m.on === "ad_spend_daily");
  if (!spend) return def;
  if (!hasMetric("mer"))
    def.metrics.push(
      metric(tx, io, {
        name: "mer",
        title: msg("MER（扣退款）"),
        synonyms: ["MER", "营销效率", "销售额与花费比", "退款后销售额 ÷ 花费", "blended ROAS", "marketing efficiency ratio", "全体 ROAS", "MER（返金控除）"],
        description: msg("整体营销效率：净销售额（扣退款）÷ 全部广告花费，不分订单是不是广告带来的。要先把订单和每日广告花费同步到 Kumi 才能算。"),
        type: "derived",
        expr: "net_sales_after_refunds / spend",
        dimensions: ["date"],
        perspective: "ours",
        format: "ratio",
      }),
    );
  if (!hasMetric("roas") && props.has("utm_campaign"))
    def.metrics.push(
      metric(tx, io, {
        name: "roas",
        restatementDays: 1,
        title: msg("ROAS（自有口径）"),
        // 不叫「真实 ROAS」：用户说「扣掉退款后真实的 ROAS」时会被认成这个没扣退款的口径（本体实测 2026-10-27 P0-3）
        synonyms: ["我方 ROAS", "our ROAS", "自社 ROAS"],
        description: msg("店铺订单按顾客最后一次访问带的活动参数（UTM）归到广告活动后，净销售额 ÷ 花费；对不上广告活动的订单不算。要先把订单和每日广告花费同步到 Kumi 才能算，现在可以先看平台口径。"),
        type: "ratio",
        numerator: "net_sales",
        denominator: "spend",
        dimensions: ["date", "platform", "campaign", ...(def.types.some((t) => t.name === "marketing_initiative") ? ["marketing_initiative"] : [])],
        perspective: "ours",
        ...(def.metrics.some((m) => !isMetricReuse(m) && (m as MetricDef).name === "platform_roas") ? { counterpart: "platform_roas" } : {}),
        format: "ratio",
        attribution: { model: "last_visit_utm" },
      }),
    );
  return def;
}

/**
 * 广告 × 网站的跨平台口径（P 流设计 §二 E；接 S 按需同步，docs/superpowers/specs/2026-10-25-s-design.md §8）：广告平台与 Ptengine 都接了才有。
 * 网站上按活动参数（utm_campaign）记到的访问、留资，用 S 的归因（attribution）对到同期花费里的广告活动名称或编号：
 * - 点击到站率 = 访问 ÷ 点击、点击留资率 = 留资 ÷ 点击（带归因的比率：分子在网站，分母在广告）；
 * - 每次到站访问成本 = 单次点击成本 ÷ 点击到站率、每个留资成本（网站口径）= 单次点击成本 ÷ 点击留资率（按广告活动 = 花费 ÷ 归到它的访问 / 留资）。
 * 跨了两个来源类型，发布时标「要先把数据同步到 Kumi 才能算」；用户在对话里确认同步后就能算。已有同名的不动。
 */
export function withSiteMetrics(def: OntologyDef, o: { locale?: Locale; timezone?: string; currency?: string }): OntologyDef {
  const hasMeasure = (n: string, on: string) => def.measures.some((m) => m.name === n && m.on === on);
  const hasMetric = (n: string) => def.metrics.some((m) => !isMetricReuse(m) && (m as MetricDef).name === n);
  if (!hasMeasure("clicks", "ad_spend_daily") || !hasMetric("cpc")) return def;
  const tx = txOf(o.locale);
  const io = { integration: "", settings: {}, locale: o.locale, timezone: o.timezone ?? "UTC", currency: o.currency ?? "USD" };
  const dims = ["date", "platform", "campaign"];
  const attribution = { model: "utm_campaign", property: "utm_campaign" };
  if (hasMeasure("campaign_visits", "campaign_visit_daily")) {
    if (!hasMetric("click_to_visit_rate"))
      def.metrics.push(
        metric(tx, io, {
          name: "click_to_visit_rate",
          // 点击当天还在涨、Ptengine 今天的数还在增加（回补 1 天）
          restatementDays: 1,
          title: msg("点击到站率"),
          synonyms: ["到站率", "点击到达率", "落地率", "click to visit rate", "landing rate", "到達率"],
          description: msg("广告点击了，有多少真的到了网站：网站上按活动参数（utm_campaign）记到这个广告活动的访问次数 ÷ 广告点击。活动参数对不上广告活动名称或编号的访问不算进分子。要先把每日广告花费和每日活动访问同步到 Kumi 才能算。"),
          type: "ratio",
          numerator: "campaign_visits",
          denominator: "clicks",
          dimensions: dims,
          perspective: "ours",
          format: "percent",
          attribution,
        }),
      );
    if (!hasMetric("cost_per_site_visit"))
      def.metrics.push(
        metric(tx, io, {
          name: "cost_per_site_visit",
          title: msg("每次到站访问成本"),
          synonyms: ["到站成本", "每次访问成本", "访问成本", "cost per site visit", "cost per visit", "訪問単価"],
          description: msg("广告每带来一次网站访问花多少钱：单次点击成本 ÷ 点击到站率，按广告活动就是花费 ÷ 网站上归到这个活动的访问。要先把每日广告花费和每日活动访问同步到 Kumi 才能算。"),
          type: "derived",
          expr: "cpc / click_to_visit_rate",
          dimensions: dims,
          perspective: "ours",
          format: "currency",
        }),
      );
  }
  if (hasMeasure("goal_converters", "goal_conversion_daily")) {
    if (!hasMetric("click_to_lead_rate"))
      def.metrics.push(
        metric(tx, io, {
          name: "click_to_lead_rate",
          // 点击当天还在涨、Ptengine 今天的数还在增加（回补 1 天）
          restatementDays: 1,
          title: msg("点击留资率"),
          synonyms: ["点击转化率（网站）", "click to lead rate", "クリック CV 率"],
          description: msg("广告点击里有多少在网站上完成了留资 / 转化目标：网站上按活动参数记到这个广告活动的留资数 ÷ 广告点击。要先把每日广告花费和每日留资同步到 Kumi 才能算。"),
          type: "ratio",
          numerator: "goal_converters",
          denominator: "clicks",
          dimensions: dims,
          perspective: "ours",
          format: "percent",
          attribution,
        }),
      );
    if (!hasMetric("cost_per_site_lead"))
      def.metrics.push(
        metric(tx, io, {
          name: "cost_per_site_lead",
          title: msg("每个留资成本（网站口径）"),
          synonyms: ["留资成本", "线索成本", "获客成本（网站）", "CPL", "cost per lead", "リード単価"],
          description: msg("广告每带来一个网站上的留资花多少钱：单次点击成本 ÷ 点击留资率，按广告活动就是花费 ÷ 网站上归到这个活动的留资。和平台自报的单次转化成本不是一个口径。要先把每日广告花费和每日留资同步到 Kumi 才能算。"),
          type: "derived",
          expr: "cpc / click_to_lead_rate",
          dimensions: dims,
          perspective: "ours",
          format: "currency",
          ...(hasMetric("platform_cpa") ? { counterpart: "platform_cpa" } : {}),
        }),
      );
  }
  return def;
}

/**
 * 网站分析（Ptengine）和别的平台之间的关系（两边都接了才有）：
 * - 落地页访问 → Shopify 商品：落地页是商品页时按商品链接名对上（哪个商品页接住了流量、有没有货）；
 * - 广告活动的落地页 → 活动参数（UTM）：Meta 活动落地页带的 utm_campaign 对上网站上的活动参数，从广告活动就能查到它带来的访问和留资。
 * - 落地页区块 → 落地页（Kumi 官方模块的原生类型）：从落地页就能看到它的各个区块和区块数据。
 */
export function withSiteLinks(def: OntologyDef, locale?: Locale): OntologyDef {
  const has = (n: string) => def.types.some((t) => t.name === n);
  const tx = txOf(locale);
  if (has("landing_page_visit_daily") && has("product") && !def.links.some((l) => l.name === "landing_visit_product"))
    def.links.push({
      name: "landing_visit_product",
      from: "landing_page_visit_daily",
      to: "product",
      title: tx(msg("link-verb::推的是")),
      inverseTitle: tx(msg("link-verb::被推广于")),
      cardinality: "many_to_one",
      basis: "foreign_key",
      foreignKey: { from: ["product_handle"], to: ["handle"] },
      description: tx(msg("落地页是商品页时，按网址里的商品链接名自动对应到 Shopify 商品；这样就知道哪个商品页接住了流量、现在有没有货。")),
    });
  if (has("campaign_landing") && has("campaign_param") && !def.links.some((l) => l.name === "landing_campaign_param"))
    def.links.push({
      name: "landing_campaign_param",
      from: "campaign_landing",
      to: "campaign_param",
      title: tx(msg("link-verb::属于")),
      inverseTitle: tx(msg("link-verb::有")),
      cardinality: "many_to_one",
      basis: "foreign_key",
      foreignKey: { from: ["utm_campaign"], to: ["utm_campaign"] },
      description: tx(msg("广告活动的落地页带的活动参数（utm_campaign）自动对应到网站上的活动参数；从广告活动就能查到它带来的访问和留资。")),
    });
  // 落地页区块（Ptengine 数据包 v3）→ Kumi 落地页（发布页面时建的原生类型）
  if (has(BLOCK_TYPE) && has("landing_page") && !def.links.some((l) => l.name === BLOCK_PAGE_LINK)) def.links.push(blockPageLink(tx));
  // A/B 测试（Ptengine 数据包 v4）→ Kumi 落地页
  if (has(AB_TEST_TYPE) && has("landing_page") && !def.links.some((l) => l.name === AB_PAGE_LINK)) def.links.push(abTestPageLink(tx));
  if (has(ONSITE_TYPE) && has("landing_page") && !def.links.some((l) => l.name === ONSITE_PAGE_LINK)) def.links.push(onsitePageLink(tx));
  return def;
}

/** 广告落地页 → Shopify 商品（两个平台都接了才有）：落地页是商品页时按商品链接名对上，活动推的是哪件商品、有没有货就看得到 */
export function withLandingProduct(def: OntologyDef, locale?: Locale): OntologyDef {
  const has = (n: string) => def.types.some((t) => t.name === n);
  if (!has("campaign_landing") || !has("product") || def.links.some((l) => l.name === "landing_product")) return def;
  const tx = txOf(locale);
  def.links.push({
    name: "landing_product",
    from: "campaign_landing",
    to: "product",
    title: tx(msg("link-verb::推的是")),
    inverseTitle: tx(msg("link-verb::被推广于")),
    cardinality: "many_to_one",
    basis: "foreign_key",
    foreignKey: { from: ["product_handle"], to: ["handle"] },
    description: tx(msg("落地页是商品页时，按网址里的商品链接名自动对应到 Shopify 商品；这样就知道广告活动推的是哪件商品、现在有没有货。")),
  });
  return def;
}

/** 负责人（P1 N2）：广告活动默认跟着所属营销活动的负责人（营销活动的负责人默认是建它的人），用户什么都不用做 */
function withCampaignOwner(def: OntologyDef): OntologyDef {
  const campaign = def.types.find((t) => t.name === "campaign");
  if (campaign && !campaign.owner && def.links.some((l) => l.name === "initiative_campaigns")) campaign.owner = { from: "link.initiative_campaigns.owner" };
  return def;
}

const ACTIVE = /^(active|enabled|live|running)$/i;
const PAUSED = /^(paused|inactive|disabled|campaign_paused)$/i;

/** 动作题挑哪个对象：在投的第一个 / 在投的第二个 / 已暂停的第一个；挑不到 null */
function pickObject(objects: TemplateObject[], pick: ActionPick): TemplateObject | null {
  const active = objects.filter((o) => o.title && ACTIVE.test(o.status ?? ""));
  if (pick === "active") return active[0] ?? null;
  if (pick === "another_active") return active[1] ?? null;
  return objects.find((o) => o.title && PAUSED.test(o.status ?? "")) ?? null;
}

/**
 * 默认基准问题（题目按语言写；要用的类型 / 指标原样）；evalCaseSchema 的形状。
 * 动作题按 objects（起步时工作空间里真实的广告活动）生成，题目里写真实的名字；没给 objects 或挑不到对应的对象时不放。
 */
export function templateQuestions(t: MarketingTemplate, locale: Locale, objects: TemplateObject[] = []) {
  return t.questions.flatMap((q) => {
    const obj = q.action?.pick ? pickObject(objects, q.action.pick) : null;
    if (q.action?.pick && !obj) return [];
    const { pick: _p, ...action } = q.action ?? ({} as NonNullable<TemplateQuestion["action"]>);
    return [
      {
        id: q.id,
        input: translate(locale, q.input, obj ? { object: obj.title } : undefined),
        ontologyRefs: { types: [...q.types], metrics: [...q.metrics] },
        ...(q.needsStored ? { needsStored: true } : {}),
        ...(q.action ? { expectedAction: { ...action, ...(obj ? { object: obj.title } : {}) } } : {}),
      },
    ];
  });
}

/** 一道题要用到哪些平台的数据（看它要用的类型来自哪个平台的数据包）；只用团队维护的类型时是空的 */
export function questionPlatforms(t: MarketingTemplate, types: string[], metrics: string[], full: OntologyDef): StandardPlatform[] {
  const out = new Set<StandardPlatform>();
  const typesOfMetric = (name: string): string[] => {
    const m = full.metrics.find((x) => !isMetricReuse(x) && (x as MetricDef).name === name) as MetricDef | undefined;
    if (!m) return [];
    return [m.measure, m.numerator, m.denominator].filter(Boolean).flatMap((n) => full.measures.filter((x) => x.name === n).map((x) => x.on));
  };
  for (const ty of [...types, ...metrics.flatMap(typesOfMetric)]) {
    const def = full.types.find((x) => x.name === ty);
    for (const s of def?.sources ?? []) if (s.pack?.platform && s.pack.platform !== "unknown" && s.pack.platform !== "hubspot") out.add(s.pack.platform as StandardPlatform);
  }
  return [...out].filter((p) => t.platforms.some((x) => x.platform === p));
}
