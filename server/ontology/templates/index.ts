/**
 * 营销起步模板入口（计划 M2-8）：TEMPLATES、按已就绪的平台拼出公共本体草稿片段（纯函数）、默认基准问题、场景定义。
 * 服务端的「一键起步」（读平台接入情况、写草稿 / 设置 / 基准问题 / 场景）在 ./apply.ts。
 *
 * 拼法：先合并已就绪平台的数据包片段（以 campaign 为公共类型，Meta 与 Google Ads 是同一个类型的两个来源），
 * 再合并模板自己的部分（营销活动、关系、验证规则、说明、动作、自有口径的指标）；广告平台的指标加上「按营销活动」分组。
 * 没就绪的平台不放进公共本体：它们的集成还不存在，放进去发布检查会拦住；界面在「数据接入」里写接通后能多回答哪些问题。
 */
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { txOf } from "../packs/build.ts";
import { mergeDefs } from "../../../shared/ontology/merge.ts";
import type { StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import { emptyDef, isMetricReuse, type MetricDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { packOf, withoutActions } from "../packs/index.ts";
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
  return withSiteLinks(withLandingProduct(withCampaignOwner(withInitiativeDimension(def)), b.locale), b.locale);
}

/**
 * 网站分析（Ptengine）和别的平台之间的关系（两边都接了才有）：
 * - 落地页访问 → Shopify 商品：落地页是商品页时按商品链接名对上（哪个商品页接住了流量、有没有货）；
 * - 广告活动的落地页 → 活动参数（UTM）：Meta 活动落地页带的 utm_campaign 对上网站上的活动参数，从广告活动就能查到它带来的访问和留资。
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
