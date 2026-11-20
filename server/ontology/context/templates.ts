// 背景信息的内置示例模板（feat/ctx-inventory）：库存之外营销决策常用的定性信息——代言人、季节主题、本月主推、活动主推商品（对照表）、
// 目标与 KPI、策略与原则、利润与成本、竞品动态、决策记录。和用户随时新加的一类走同一套（define_context_type 的 template 参数）。
// 每类都是团队维护的对象类型（自动主键）+ context 说明；都带「来源」属性，引用时写出来。不含个人信息属性（代言人是公众人物的艺名）。
import { msg, type Locale } from "../../../shared/i18n/index.ts";
import { CONTEXT_SOURCE_PROP, type ContextSpec } from "../../../shared/ontology/context.ts";
import type { ObjectTypeDef, PropertyDef } from "../../../shared/ontology/types.ts";
import { prop, txOf, type Tx } from "../packs/build.ts";

export type ContextTemplate = {
  id: string;
  /** 类型名（建在公共本体里） */
  name: string;
  /** msg 源文案 */
  title: string;
  description: string;
  usage: string;
  synonyms: string[];
  kind: ContextSpec["kind"];
  /** 在 Kumi 里的角色（结构标记，审计 #60）：「主推」类写 featured */
  role?: ContextSpec["role"];
  titleProperty: string;
  properties: (tx: Tx) => PropertyDef[];
  time?: ContextSpec["time"];
  relates?: ContextSpec["relates"];
  goal?: ContextSpec["goal"];
};

const sourceProp = (tx: Tx) => prop(tx, CONTEXT_SOURCE_PROP, "text", msg("来源"), msg("这条是从哪来的：对话里录入、上传的哪个表格、同步的哪张表或哪一页；Kumi 引用时写出来。"));
const dates = (tx: Tx, from: string, to: string): PropertyDef[] => [
  prop(tx, "start_date", "date", from, msg("从哪一天开始。")),
  prop(tx, "end_date", "date", to, msg("到哪一天结束；还没定可以空着（一直有效）。")),
];
const PERIOD = { from: "start_date", to: "end_date" };

export const CONTEXT_TEMPLATES: ContextTemplate[] = [
  {
    id: "spokesperson",
    name: "spokesperson",
    title: msg("代言人"),
    description: msg("品牌的代言人与档期：谁、代言哪些商品或品类、从哪天到哪天、在哪些渠道露出。"),
    usage: msg("解释某段时间、某些商品或活动的效果为什么变了时，看那段时间有没有代言人档期开始或结束。"),
    synonyms: ["代言人", "代言", "明星", "KOL 代言", "spokesperson", "ambassador", "アンバサダー"],
    kind: "fact",
    titleProperty: "name",
    properties: (tx) => [
      prop(tx, "name", "text", msg("代言人"), msg("代言人的名字（公众人物的艺名）。"), { required: true }),
      prop(tx, "products", "text", msg("代言商品 / 品类"), msg("代言的商品或品类，几个用顿号隔开，例如「亚麻衬衫、真丝连衣裙」。")),
      ...dates(tx, msg("档期开始"), msg("档期结束")),
      prop(tx, "channels", "text", msg("渠道"), msg("在哪些渠道露出，例如「Meta、小红书、门店」。")),
      prop(tx, "note", "long_text", msg("备注"), msg("补充说明，例如合约限制、素材使用期限。")),
    ],
    time: PERIOD,
    relates: [{ property: "products", type: "product" }],
  },
  {
    id: "season_theme",
    name: "season_theme",
    title: msg("季节主题"),
    description: msg("每一季的主题与时尚导向：季节、主题、关键词、主推品类、起止日期。"),
    usage: msg("给投放、选品、素材建议时，先看当季主题和主推品类；解释某个品类卖得好不好时也看它。"),
    synonyms: ["季节主题", "时尚导向", "当季主题", "season theme", "trend", "シーズンテーマ"],
    kind: "fact",
    titleProperty: "theme",
    properties: (tx) => [
      prop(tx, "theme", "text", msg("主题"), msg("这一季的主题，例如「城市通勤的轻松感」。"), { required: true }),
      prop(tx, "season", "text", msg("季节"), msg("哪一季，例如「2026 秋冬」。")),
      prop(tx, "keywords", "text", msg("关键词"), msg("主题的关键词、风格词，几个用顿号隔开。")),
      prop(tx, "categories", "text", msg("主推品类"), msg("这一季主推的品类，几个用顿号隔开，例如「风衣、针织」。")),
      ...dates(tx, msg("开始日期"), msg("结束日期")),
      prop(tx, "note", "long_text", msg("备注"), msg("补充说明。")),
    ],
    time: PERIOD,
    relates: [{ property: "categories", type: "product", match: "category" }],
  },
  {
    id: "monthly_featured",
    name: "monthly_featured",
    title: msg("本月主推"),
    description: msg("一段时间里重点推的商品和理由。"),
    usage: msg("回答「该推什么」「为什么这个商品花费多」时引用；主推商品缺货时提醒。"),
    synonyms: ["本月主推", "主推", "主推款", "featured", "hero product", "今月の推し"],
    kind: "fact",
    role: "featured",
    titleProperty: "product",
    properties: (tx) => [
      prop(tx, "product", "text", msg("商品"), msg("主推的商品名称（或商品链接名）。"), { required: true }),
      prop(tx, "reason", "long_text", msg("理由"), msg("为什么主推它，例如「新品首发」「库存充足、毛利高」。")),
      ...dates(tx, msg("开始日期"), msg("结束日期")),
      prop(tx, "campaign", "text", msg("主推活动"), msg("推它的广告活动名称（可选）。")),
    ],
    time: PERIOD,
    relates: [
      { property: "product", type: "product" },
      { property: "campaign", type: "campaign" },
    ],
  },
  {
    id: "campaign_featured_product",
    name: "campaign_featured_product",
    title: msg("活动主推商品"),
    description: msg("广告活动推的是哪件商品的对照表：落地页不是商品页（活动页、首页）时在这里补上。"),
    usage: msg("看广告活动的主推商品有没有货时用：先按落地页对，对不上的按这张表。"),
    synonyms: ["活动主推商品", "活动对应商品", "campaign product", "キャンペーン商品"],
    kind: "mapping",
    role: "featured",
    titleProperty: "campaign",
    properties: (tx) => [
      prop(tx, "campaign", "text", msg("广告活动"), msg("广告活动的名称（或编号）。"), { required: true }),
      prop(tx, "product", "text", msg("商品"), msg("这个活动推的商品名称（或商品链接名）。"), { required: true }),
      prop(tx, "note", "text", msg("备注"), msg("补充说明。")),
    ],
    relates: [
      { property: "campaign", type: "campaign" },
      { property: "product", type: "product" },
    ],
  },
  {
    id: "goal",
    name: "goal",
    title: msg("目标与 KPI"),
    description: msg("季度 / 月度目标：目标 ROAS、CPA 上限、预算上限、销售目标，可以按渠道、品类、活动定。"),
    usage: msg("回答「离目标还差多少」、复盘、给调整建议时，拿实际值和目标比（达成率、差距）。"),
    synonyms: ["目标", "KPI", "指标目标", "target", "goal", "目標"],
    kind: "goal",
    titleProperty: "name",
    properties: (tx) => [
      prop(tx, "name", "text", msg("目标"), msg("目标的名字，例如「10 月 Meta ROAS」。"), { required: true }),
      prop(tx, "metric", "text", msg("指标"), msg("在哪个指标上定目标，写指标名，例如「ROAS（平台口径）」「花费」「订单金额」。"), { required: true }),
      prop(tx, "target_value", "number", msg("目标值"), msg("要达到的数：ROAS 写 3，预算写金额。"), { required: true }),
      prop(tx, "direction", "single_select", msg("方向"), msg("不低于（ROAS、销售额）还是不高于（CPA、预算）。"), {
        options: [
          { value: "at_least", label: tx(msg("不低于")) },
          { value: "at_most", label: tx(msg("不高于")) },
        ],
      }),
      ...dates(tx, msg("开始日期"), msg("结束日期")),
      prop(tx, "channel", "text", msg("渠道"), msg("只看哪个渠道，例如「Meta」；不写 = 全部渠道。")),
      prop(tx, "campaign", "text", msg("广告活动"), msg("只看哪个广告活动；不写 = 全部。")),
      prop(tx, "category", "text", msg("品类"), msg("只看哪个品类（备注用，按品类的实际值要看指标支不支持）。")),
      prop(tx, "note", "text", msg("备注"), msg("补充说明。")),
    ],
    time: PERIOD,
    relates: [{ property: "campaign", type: "campaign" }],
    goal: { metric: "metric", target: "target_value", direction: "direction", channel: "channel", campaign: "campaign", category: "category" },
  },
  {
    id: "strategy",
    name: "strategy",
    title: msg("策略与原则"),
    description: msg("品牌定位、目标人群、渠道策略与预算分配原则，例如「拉新优先」「Meta 占比不超过 60%」。"),
    usage: msg("给任何投放、预算建议前先看：建议必须符合这些原则；和原则冲突的要明确指出。"),
    synonyms: ["策略", "原则", "品牌定位", "目标人群", "预算分配", "strategy", "principle", "戦略"],
    kind: "strategy",
    titleProperty: "principle",
    properties: (tx) => [
      prop(tx, "principle", "text", msg("原则"), msg("一句话的原则，例如「Meta 花费占比不超过 60%」。"), { required: true }),
      prop(tx, "area", "single_select", msg("方面"), msg("属于哪一方面。"), {
        options: [
          { value: "brand", label: tx(msg("品牌定位")) },
          { value: "audience", label: tx(msg("目标人群")) },
          { value: "channel", label: tx(msg("渠道策略")) },
          { value: "budget", label: tx(msg("预算分配")) },
          { value: "other", label: tx(msg("其他")) },
        ],
      }),
      prop(tx, "detail", "long_text", msg("说明"), msg("为什么、怎么执行、有什么例外。")),
      ...dates(tx, msg("生效日期"), msg("失效日期")),
    ],
    time: PERIOD,
  },
  {
    id: "unit_economics",
    name: "unit_economics",
    title: msg("利润与成本"),
    description: msg("商品或品类的毛利率、成本价，用来算利润口径的 ROAS。"),
    usage: msg("回答「赚不赚钱」「按利润算 ROAS 是多少」时用；只看平台 ROAS 会高估。"),
    synonyms: ["毛利", "毛利率", "成本", "成本价", "margin", "COGS", "粗利"],
    kind: "fact",
    titleProperty: "item",
    properties: (tx) => [
      prop(tx, "item", "text", msg("商品或品类"), msg("商品名称、商品链接名或品类；写「全部」表示平均。"), { required: true }),
      prop(tx, "gross_margin", "percentage", msg("毛利率"), msg("（售价 − 成本）÷ 售价，例如 45%。")),
      prop(tx, "unit_cost", "currency", msg("成本价"), msg("一件的成本，按本体设置的币种。")),
      ...dates(tx, msg("生效日期"), msg("失效日期")),
      prop(tx, "note", "text", msg("备注"), msg("补充说明。")),
    ],
    time: PERIOD,
    relates: [{ property: "item", type: "product" }],
  },
  {
    id: "competitor",
    name: "competitor",
    title: msg("竞品动态"),
    description: msg("竞品的降价、上新、大促、投放变化等：哪天、谁、做了什么。"),
    usage: msg("解释某段时间转化、ROAS、点击为什么变了时，看那几天竞品有没有动作。"),
    synonyms: ["竞品", "竞品动态", "竞争对手", "competitor", "競合"],
    kind: "fact",
    titleProperty: "event",
    properties: (tx) => [
      prop(tx, "event", "text", msg("动态"), msg("一句话写发生了什么，例如「A 品牌风衣全场 7 折」。"), { required: true }),
      prop(tx, "competitor", "text", msg("竞品"), msg("哪个竞品。")),
      prop(tx, "event_date", "date", msg("日期"), msg("哪天发生（或开始）的。")),
      prop(tx, "end_date", "date", msg("结束日期"), msg("到哪天结束（可选）。")),
      prop(tx, "product", "text", msg("涉及商品 / 品类"), msg("和我们哪些商品或品类撞上。")),
      prop(tx, "detail", "long_text", msg("详情"), msg("价格、渠道、力度等。")),
    ],
    time: { from: "event_date", to: "end_date" },
    relates: [{ property: "product", type: "product" }],
  },
  {
    // 企划的前提信息「存回本体」（设计 2026-11-19 §5.4-7）：画像、竞品、渠道、转化目标、数据洞察记成这一类，成为别的企划与 Agent 的上下文
    id: "market_insight",
    name: "market_insight",
    title: msg("市场与受众洞察"),
    description: msg("用户画像、竞品、流量渠道、转化目标与数据洞察：谁会来、他们拿什么比、从哪来、要他们做什么、数据说明了什么。多来自企划的前提信息。"),
    usage: msg("做企划、写文案与落地页、解读投放与页面数据时，对照这些画像、竞品、渠道与转化目标；引用时写来源。"),
    synonyms: ["市场洞察", "受众洞察", "用户画像", "market insight", "audience insight", "市場インサイト", "ペルソナ"],
    kind: "fact",
    titleProperty: "insight",
    properties: (tx) => [
      prop(tx, "insight", "text", msg("洞察"), msg("一句话的结论，例如「久站的销售在傍晚最在意脚痛」。"), { required: true }),
      prop(tx, "aspect", "single_select", msg("方面"), msg("属于哪一方面。"), {
        options: [
          { value: "persona", label: tx(msg("用户画像")) },
          { value: "competitor", label: tx(msg("竞品")) },
          { value: "channel", label: tx(msg("流量渠道")) },
          { value: "goal", label: tx(msg("转化目标")) },
          { value: "data", label: tx(msg("数据洞察")) },
        ],
      }),
      prop(tx, "subject", "text", msg("对象"), msg("说的是谁或什么：画像名、竞品名、渠道名。")),
      prop(tx, "detail", "long_text", msg("详情"), msg("完整内容与出处。")),
      prop(tx, "plan_ref", "text", msg("来源企划"), msg("从哪份企划存回来的（企划的编号）；同一份企划再存时改写这几条，不重复记。")),
    ],
  },
  {
    id: "decision_log",
    name: "decision_log",
    title: msg("决策记录"),
    description: msg("团队做过的决定：哪天、决定了什么、为什么。"),
    usage: msg("解释「为什么当时这么做」「这次变化是不是因为之前的调整」时按时间引用。"),
    synonyms: ["决策", "决定", "决策记录", "decision", "決定事項"],
    kind: "fact",
    titleProperty: "decision",
    properties: (tx) => [
      prop(tx, "decision", "text", msg("决定"), msg("一句话写决定了什么，例如「双 11 预算从 Meta 挪 20% 到 Google」。"), { required: true }),
      prop(tx, "decision_date", "date", msg("日期"), msg("哪天定的（或从哪天执行）。")),
      prop(tx, "reason", "long_text", msg("原因"), msg("为什么这么定。")),
      prop(tx, "campaign", "text", msg("相关活动"), msg("和哪个广告活动有关（可选）。")),
    ],
    time: { from: "decision_date" },
    relates: [{ property: "campaign", type: "campaign" }],
  },
];

export const contextTemplateOf = (id: string) => CONTEXT_TEMPLATES.find((t) => t.id === id) ?? null;

/** 模板 → 对象类型（按语言写标题与说明）；relates 里本体还没有的类型去掉（例如没接 Shopify 时没有商品） */
export function contextTypeFromTemplate(tpl: ContextTemplate, o: { locale?: Locale; has: (type: string) => boolean; feeds?: ContextSpec["feeds"]; maintainer?: string; name?: string }): ObjectTypeDef {
  const tx = txOf(o.locale);
  const relates = (tpl.relates ?? []).filter((r) => o.has(r.type));
  return {
    name: o.name ?? tpl.name,
    title: tx(tpl.title),
    synonyms: tpl.synonyms,
    description: tx(tpl.description),
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["_auto"],
    titleProperty: tpl.titleProperty,
    properties: [...tpl.properties(tx), sourceProp(tx)],
    context: {
      kind: tpl.kind,
      ...(tpl.role ? { role: tpl.role } : {}),
      template: tpl.id,
      usage: tx(tpl.usage),
      ...(tpl.time ? { time: tpl.time } : {}),
      ...(relates.length ? { relates } : {}),
      feeds: o.feeds?.length ? o.feeds : ["chat", "upload", "sheets"],
      ...(o.maintainer ? { maintainer: o.maintainer } : {}),
      ...(tpl.goal ? { goal: tpl.goal } : {}),
    },
  };
}

export { sourceProp as contextSourceProp };
