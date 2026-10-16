// B2B 模板（计划 M2-8；构建调研 §5）：花费 → 线索 → 交易。
// 平台：Meta 广告 / Google Ads、Ptengine（网站分析，走 MCP）；公司与交易先由团队维护（上传表格或在 Kumi 里新建），HubSpot 数据包随后提供。
import { msg } from "../../../shared/i18n/index.ts";
import { emptyDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { metric, prop, txOf } from "../packs/build.ts";
import { initiativeParts, initiativeType, reportingGuidance, starterSegments } from "./common.ts";
import type { MarketingTemplate } from "./types.ts";

const OPEN = 'stage != "won" && stage != "lost"';

export const b2bTemplate: MarketingTemplate = {
  id: "b2b",
  title: msg("B2B"),
  line: msg("花费 → 线索 → 交易"),
  description: msg("做企业客户生意的营销团队用：广告花了多少、网站来了多少线索、管道里有多少交易、赢了多少。公司和交易先由团队维护，HubSpot 数据包随后提供。"),
  platforms: [
    { platform: "meta", role: "ads", brings: msg("广告花费、点击、平台自报的转化和 ROAS") },
    { platform: "google_ads", role: "ads", brings: msg("广告花费、点击、平台自报的转化和 ROAS") },
    { platform: "ptengine", role: "analytics", brings: msg("网站访问、来源、落地页，以及各广告活动带来的留资") },
  ],
  base(b, has) {
    const tx = txOf(b.locale);
    const o = { integration: "", settings: b.settings, locale: b.locale, timezone: b.timezone, currency: b.currency };
    const parts = initiativeParts(tx, has);
    const stages = [
      { value: "lead", label: tx(msg("新线索")) },
      { value: "qualified", label: tx(msg("已确认需求")) },
      { value: "proposal", label: tx(msg("方案报价")) },
      { value: "won", label: tx(msg("赢单")) },
      { value: "lost", label: tx(msg("输单")) },
    ];
    const dealDims = ["date", "stage", "source", "company"];
    const def: OntologyDef = {
      ...emptyDef(),
      description: tx(msg("B2B 的营销本体：广告花费从广告平台来，网站访问和留资从 Ptengine 来；公司、交易和营销活动由团队维护（HubSpot 数据包随后提供）。")),
      types: [
        initiativeType(tx, b),
        {
          name: "company",
          title: tx(msg("公司")),
          synonyms: ["公司", "客户公司", "企业", "account", "company", "企業"],
          description: tx(msg("你们在跟进或已成交的客户公司。先由团队维护（上传表格或在 Kumi 里新建）；接入 HubSpot 后可以直接从那里来。")),
          kind: "entity",
          origin: "native",
          storage: "stored",
          primaryKey: ["domain"],
          titleProperty: "name",
          properties: [
            prop(tx, "domain", "identifier", msg("公司网址"), msg("公司官网的域名，例如 example.com，用来区分同名公司。"), { required: true }),
            prop(tx, "name", "text", msg("公司名称"), msg("公司的名字。"), { required: true, index: true }),
            prop(tx, "industry", "text", msg("行业"), msg("公司所在的行业，例如制造、零售。")),
            prop(tx, "size", "text", msg("规模"), msg("公司规模，例如 50–200 人。")),
            prop(tx, "region", "text", msg("地区"), msg("公司所在的国家或地区。")),
          ],
        },
        {
          name: "deal",
          title: tx(msg("交易")),
          synonyms: ["交易", "商机", "机会", "deal", "opportunity", "商談"],
          description: tx(msg("和一家公司正在谈或已经谈完的一笔生意。阶段由销售更新，赢单金额和管道金额都从这里算。")),
          kind: "event",
          origin: "native",
          storage: "stored",
          primaryKey: ["_auto"],
          titleProperty: "name",
          timeProperty: "created_date",
          properties: [
            prop(tx, "name", "text", msg("交易名称"), msg("这笔交易的名字，例如「某某公司 2027 年度合同」。"), { required: true }),
            prop(tx, "company_domain", "identifier", msg("公司网址"), msg("这笔交易是和哪家公司谈的，填公司官网的域名。")),
            prop(tx, "stage", "single_select", msg("阶段"), msg("交易谈到哪一步：新线索、已确认需求、方案报价、赢单或输单。"), { required: true, options: stages, synonyms: ["阶段", "stage", "ステージ"] }),
            prop(tx, "amount", "currency", msg("金额"), msg("这笔交易预计或实际的金额，按本体设置的币种。"), { currency: b.currency }),
            prop(tx, "created_date", "date", msg("创建日期"), msg("这笔交易是哪天建的，「本月新增交易」按它算。"), { required: true }),
            prop(tx, "close_date", "date", msg("成交日期"), msg("赢单或输单的日期；还在谈的先空着。")),
            prop(tx, "source", "text", msg("来源"), msg("这笔交易最早从哪里来，例如 google / cpc、展会、老客户介绍。"), { synonyms: ["渠道", "source"] }),
          ],
        },
      ],
      links: [
        ...parts.links,
        {
          name: "deal_company",
          from: "deal",
          to: "company",
          title: tx(msg("link-verb::属于")),
          inverseTitle: tx(msg("link-verb::有")),
          cardinality: "many_to_one",
          basis: "foreign_key",
          foreignKey: { from: ["company_domain"], to: ["domain"] },
          description: tx(msg("每笔交易按公司网址自动对应到公司；一家公司可以有好几笔交易。")),
        },
      ],
      constraints: [
        ...parts.constraints,
        {
          name: "deal_amount",
          on: "deal",
          check: "amount == null || amount >= 0",
          severity: "error",
          message: tx(msg("交易金额不能是负数")),
          description: tx(msg("交易金额不能是负数，填错会被拒绝。")),
        },
        {
          name: "deal_closed_date",
          on: "deal",
          check: 'close_date != null || (stage != "won" && stage != "lost")',
          severity: "warn",
          message: tx(msg("赢单或输单的交易要填成交日期")),
          description: tx(msg("赢单或输单的交易要填成交日期，不然「本季度赢单」算不进去；只提醒，不拒绝。")),
        },
      ],
      guidance: [
        ...reportingGuidance(tx, has, "deal"),
        { name: "hubspot_later", on: "deal", text: tx(msg("公司和交易现在由团队维护；HubSpot 数据包随后提供，接入后交易阶段按 HubSpot 的管道读取。")) },
      ],
      measures: [
        { name: "deals", on: "deal", agg: "count", title: tx(msg("交易数")) },
        { name: "pipeline_amount", on: "deal", agg: "sum", property: "amount", filter: OPEN, title: tx(msg("管道金额")) },
        { name: "won_deals", on: "deal", agg: "count", filter: 'stage == "won"', title: tx(msg("赢单数")) },
        { name: "won_amount", on: "deal", agg: "sum", property: "amount", filter: 'stage == "won"', title: tx(msg("赢单金额")) },
        { name: "closed_deals", on: "deal", agg: "count", filter: 'stage == "won" || stage == "lost"', title: tx(msg("已结束的交易数")) },
      ],
      metrics: [
        metric(tx, o, { name: "deals", title: msg("新增交易数"), synonyms: ["新交易", "商机数", "new deals", "新規商談"], description: msg("期间里新建的交易有多少笔，看拉来了多少生意机会。"), type: "simple", measure: "deals", dimensions: dealDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "pipeline_value", title: msg("管道金额"), synonyms: ["管道", "在谈金额", "pipeline", "パイプライン"], description: msg("还在谈（没赢单也没输单）的交易金额合计，回答「手上还有多少生意在谈」。"), type: "simple", measure: "pipeline_amount", dimensions: dealDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "won_deals", title: msg("赢单数"), synonyms: ["成交数", "won deals", "受注数"], description: msg("期间里新建、已经赢单的交易笔数。"), type: "simple", measure: "won_deals", dimensions: dealDims, perspective: "ours", format: "number" }),
        metric(tx, o, { name: "won_revenue", title: msg("赢单金额"), synonyms: ["成交金额", "won revenue", "受注金額"], description: msg("期间里新建、已经赢单的交易金额合计。"), type: "simple", measure: "won_amount", dimensions: dealDims, perspective: "ours", format: "currency" }),
        metric(tx, o, { name: "win_rate", title: msg("赢单率"), synonyms: ["成交率", "win rate", "受注率"], description: msg("已经谈完的交易里赢了多少：赢单数 ÷（赢单数 + 输单数）。"), type: "ratio", numerator: "won_deals", denominator: "closed_deals", dimensions: dealDims, perspective: "ours", format: "percent" }),
      ],
      actions: parts.actions,
      segments: starterSegments(tx, has),
    };
    return def;
  },
  questions: [
    { id: "b2b_spend_by_channel", input: msg("上个月各渠道花了多少钱？"), types: ["ad_spend_daily"], metrics: ["spend"] },
    { id: "b2b_ctr", input: msg("各渠道的点击率是多少？"), types: ["ad_spend_daily"], metrics: ["ctr"] },
    { id: "b2b_cpc_campaigns", input: msg("哪些广告活动一次点击最贵？"), types: ["campaign", "ad_spend_daily"], metrics: ["cpc"] },
    { id: "b2b_platform_cpa", input: msg("各平台自报的一次转化要花多少钱？"), types: ["ad_spend_daily"], metrics: ["platform_cpa"] },
    { id: "b2b_initiative_spend", input: msg("春季发布会各渠道花了多少钱？"), types: ["marketing_initiative", "ad_spend_daily"], metrics: ["spend"] },
    { id: "b2b_sessions", input: msg("上周网站来了多少访问，从哪些来源来？"), types: ["channel_visit_daily"], metrics: ["channel_visits"] },
    { id: "b2b_leads_by_campaign", input: msg("哪个广告活动带来的留资最多？"), types: ["goal_conversion_daily"], metrics: ["goal_conversions"] },
    { id: "b2b_landing_bounce", input: msg("哪个落地页的跳出率最高？"), types: ["landing_page_visit_daily"], metrics: ["landing_page_bounce_rate"] },
    { id: "b2b_new_deals", input: msg("本月新增了几个交易？"), types: ["deal"], metrics: ["deals"] },
    { id: "b2b_pipeline", input: msg("现在管道里还有多少金额在谈？"), types: ["deal"], metrics: ["pipeline_value"] },
    { id: "b2b_won", input: msg("本季度赢单金额是多少？"), types: ["deal"], metrics: ["won_revenue"] },
    { id: "b2b_win_rate", input: msg("最近三个月的赢单率是多少？"), types: ["deal"], metrics: ["win_rate"] },
    { id: "b2b_deals_by_source", input: msg("哪个来源带来的交易最多？"), types: ["deal"], metrics: ["deals"] },
  ],
  decisions: [
    msg("交易阶段怎么划分（新线索、已确认需求、方案报价、赢单、输单）"),
    msg("留资按 Ptengine 里的哪个目标算（例如提交表单）"),
    msg("赢单金额按创建日期还是成交日期算"),
    msg("报表时区"),
    msg("报表币种"),
    msg("Meta 购买转化用哪一种统计口径"),
    msg("广告活动怎么归到营销活动（名称前缀或手动）"),
  ],
};
