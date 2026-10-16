// 两个营销起步模板共用的部分：营销活动（团队维护）、它和广告活动的关系与验证规则、改预算的动作、报表口径与回补窗口的说明。
import { msg } from "../../../shared/i18n/index.ts";
import type { ActionDef, ConstraintDef, GuidanceDef, LinkDef, ObjectTypeDef, SegmentDef } from "../../../shared/ontology/types.ts";
import { prop, type Tx } from "../packs/build.ts";
import type { PlatformRole, TemplateBuild } from "./types.ts";

/** 一个营销活动最多关联多少个广告活动（超过会被拒绝） */
export const MAX_CAMPAIGNS_PER_INITIATIVE = 200;

export function initiativeType(tx: Tx, b: TemplateBuild): ObjectTypeDef {
  return {
    name: "marketing_initiative",
    title: tx(msg("营销活动")),
    synonyms: ["营销活动", "大促", "活动主题", "marketing initiative", "promotion", "キャンペーン施策", "施策"],
    description: tx(msg("团队自己定的一次大促或主题投放，例如「双 11」「春季新品」。把各平台的广告活动归到它下面，就能按营销活动看花费和 ROAS。")),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["code"],
    titleProperty: "name",
    properties: [
      prop(tx, "code", "identifier", msg("活动编号"), msg("团队给营销活动起的简短编号，例如 2611 表示 2026 年双 11；广告活动名称常以它开头。"), { required: true }),
      prop(tx, "name", "text", msg("活动名称"), msg("营销活动的名字，例如「双 11」，问问题时就这样叫它。"), { required: true, index: true }),
      prop(tx, "start_date", "date", msg("开始日期"), msg("营销活动从哪一天开始。")),
      prop(tx, "end_date", "date", msg("结束日期"), msg("营销活动到哪一天结束；还没定可以先空着。")),
      prop(tx, "budget", "currency", msg("预算"), msg("这次营销活动计划花多少钱，按本体设置的币种。"), { currency: b.currency }),
      prop(tx, "owner", "user", msg("负责人"), msg("这次营销活动由谁负责；默认是建它的人，归到它下面的广告活动也归这个人管。")),
    ],
    // 负责人（P1 N2）：看「负责人」这一项；提醒发给他，「只看我负责的」按它筛
    owner: { property: "owner" },
  };
}

export function initiativeParts(tx: Tx, has: Record<PlatformRole, boolean>): { links: LinkDef[]; constraints: ConstraintDef[]; actions: ActionDef[] } {
  const links: LinkDef[] = has.ads
    ? [
        {
          name: "initiative_campaigns",
          from: "marketing_initiative",
          to: "campaign",
          title: tx(msg("link-verb::包含")),
          inverseTitle: tx(msg("link-verb::属于")),
          cardinality: "one_to_many",
          basis: "manual",
          description: tx(msg("团队把各平台的广告活动归到营销活动下面（手动关联，或按活动名称前缀自动归）；没归进去的广告活动不算进这次营销活动。")),
        },
      ]
    : [];
  const constraints: ConstraintDef[] = [
    {
      name: "initiative_dates",
      on: "marketing_initiative",
      check: "end_date == null || end_date >= start_date",
      severity: "error",
      message: tx(msg("结束日期不能早于开始日期")),
      description: tx(msg("营销活动的结束日期不能早于开始日期，填反了会被拒绝。")),
    },
    {
      name: "initiative_budget",
      on: "marketing_initiative",
      check: "budget == null || budget >= 0",
      severity: "error",
      message: tx(msg("预算不能是负数")),
      description: tx(msg("营销活动的预算不能是负数，填错会被拒绝。")),
    },
    ...(has.ads
      ? [
          {
            name: "initiative_campaign_limit",
            on: "marketing_initiative",
            check: `count(link.initiative_campaigns) <= ${MAX_CAMPAIGNS_PER_INITIATIVE}`,
            severity: "error" as const,
            message: tx(msg("一个营销活动最多包含 200 个广告活动")),
            description: tx(msg("一个营销活动最多包含 200 个广告活动，超过会被拒绝：多半是按名称归错了。")),
          },
        ]
      : []),
  ];
  const actions: ActionDef[] = [
    {
      name: "set_budget",
      title: tx(msg("改预算")),
      description: tx(msg("修改营销活动的预算。Agent 调用前会先给你确认。")),
      on: "marketing_initiative",
      kind: "internal",
      op: "update",
      parameters: { type: "object", properties: { amount: { type: "number", title: tx(msg("新预算")), minimum: 0 } }, required: ["amount"] },
      effects: [{ set: { budget: "{{params.amount}}" } }],
    },
  ];
  return { links, constraints, actions };
}

/** 报表口径、币种与回补窗口的说明（Agent 回答最近几天的数时会提醒） */
export function reportingGuidance(tx: Tx, has: Record<PlatformRole, boolean>, fallback?: string): GuidanceDef[] {
  // 挂在类型上、带触发词（P1 E3）：不进系统提示词，Agent 取数时问到这些词才随结果给。挂在哪个类型：有广告就挂广告花费，否则订单、访问，都没有用模板给的（B2B 是交易）
  const anchor = has.ads ? "ad_spend_daily" : has.shop ? "order" : has.analytics ? "site_visit_daily" : fallback;
  const at = (g: GuidanceDef): GuidanceDef => (anchor ? { ...g, on: anchor } : g);
  const out: GuidanceDef[] = [
    at({ name: "reporting_timezone", text: tx(msg("报表按本体设置里的时区切日期。广告账户、店铺、网站分析（Ptengine）的时区和它不一样时，同一天的数字会有出入，回答按天的数字时说明用的是哪个时区。")), triggers: ["时区", "按天", "每天", "对不上", "timezone", "daily", "タイムゾーン", "日別"] }),
    at({ name: "reporting_currency", text: tx(msg("金额不换算币种：不同币种的金额分开列，不加在一起。")), triggers: ["币种", "汇率", "换算", "美元", "日元", "currency", "exchange", "通貨"] }),
  ];
  if (has.ads || has.analytics)
    out.push(
      at({
        name: "backfill_window",
        text: tx(msg("最近几天的数字之后还会变：广告平台自报的转化按归因窗口回补（Meta 最多 28 天，Google Ads 到转化窗口，最长 90 天），网站分析今天的数还在增加。回答最近几天的数时提醒「之后还会变」。")),
        triggers: ["今天", "昨天", "最近", "这几天", "today", "yesterday", "recent", "昨日"],
      }),
    );
  if (has.ads && has.shop)
    out.push(
      at({
        name: "platform_vs_ours",
        text: tx(msg("平台口径和自有口径并列看、不相加：各广告平台自报的转化加起来会比店铺的实际订单多。问 ROAS 时没说口径就用平台口径，并写明「平台口径」。")),
        triggers: ["ROAS", "口径", "转化", "订单", "回报", "attribution", "conversion", "コンバージョン"],
      }),
    );
  return out;
}

/**
 * 起步就带的分群（P1 N1）：给自动规则的推荐用（N7）。只在接了广告平台时有（要用花费、平台口径 ROAS、营销活动与广告活动的关系）。
 * 不带「高潜活动」：那是每个团队自己的标准，留给用户说一句话定义。
 */
export function starterSegments(tx: Tx, has: Record<PlatformRole, boolean>): SegmentDef[] {
  if (!has.ads) return [];
  return [
    {
      name: "roas_slump",
      title: tx(msg("ROAS 连续走低")),
      synonyms: [tx(msg("ROAS 走低的活动"))],
      on: "campaign",
      description: tx(msg("还在投放、但平台口径 ROAS 连续 3 天低于 1 的广告活动：花的钱没赚回来，值得看看要不要调。")),
      where: "status in ['active', 'enabled'] && daysInRow('platform_roas', '<', 1) >= 3",
    },
    {
      name: "budget_80",
      title: tx(msg("本月预算快花完")),
      on: "marketing_initiative",
      description: tx(msg("本月花费已经到预算 80% 的营销活动。")),
      where: "budget > 0 && metric('spend', 'this_month') >= 0.8 * budget",
    },
    {
      name: "ungrouped",
      title: tx(msg("未归组的新活动")),
      on: "campaign",
      description: tx(msg("最近 7 天有花费、但还没归到任何营销活动的广告活动：不归组就算不进营销活动的花费和 ROAS。")),
      where: "metric('spend') > 0 && !exists(link.initiative_campaigns)",
      window: "last_7_days",
    },
  ];
}
