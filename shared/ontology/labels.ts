/**
 * 本体结果的来源标签（计划 §0 第 14 条、M1-6 / M1-8；设计 §2.4、§4.5）：纯函数，前后端共用。
 * - live 指标的出处：「实时 · 只含 Meta」（一个来源）/「实时 · 含 Meta、Google Ads」（多个来源）；
 * - 卡片底部「来源：」：「ROAS · 平台口径 v1 · 实时 · 只含 Meta」。
 * 文案是 msg() 源文案，按 locale 翻译；M1-7 / M1-8 的步骤名等在这里接着加。
 */
import { msg, translate, type Locale } from "../i18n/index.ts";
import type { Platform } from "./types.ts";

export const PLATFORM_LABELS: Record<Platform, string> = {
  meta: "Meta",
  google_ads: "Google Ads",
  shopify: "Shopify",
  ga4: "GA4",
  ptengine: "Ptengine",
  hubspot: "HubSpot",
  unknown: "",
};

/** 平台的显示名（不认识的返回 fallback） */
export const platformLabel = (p: Platform | string | undefined, fallback = "") => (p && PLATFORM_LABELS[p as Platform]) || fallback;

const LIST_SEP: Record<Locale, string> = { zh: "、", ja: "、", en: ", " };

/** live 数据的范围：一个来源「实时 · 只含 X」，多个「实时 · 含 X、Y」，没有来源「实时」 */
export function liveSourceLabel(platforms: string[], locale: Locale = "zh"): string {
  const list = [...new Set(platforms.filter(Boolean))];
  if (!list.length) return translate(locale, msg("实时"));
  if (list.length === 1) return translate(locale, msg("实时 · 只含 {sources}"), { sources: list[0] });
  return translate(locale, msg("实时 · 含 {sources}"), { sources: list.join(LIST_SEP[locale]) });
}

/** 同步到 Kumi 的数据（S 按需同步）：一个来源「已同步 · 只含 X」，多个「已同步 · 含 X、Y」 */
export function syncedSourceLabel(platforms: string[], locale: Locale = "zh"): string {
  const list = [...new Set(platforms.filter(Boolean))];
  if (!list.length) return translate(locale, msg("已同步"));
  if (list.length === 1) return translate(locale, msg("已同步 · 只含 {sources}"), { sources: list[0] });
  return translate(locale, msg("已同步 · 含 {sources}"), { sources: list.join(LIST_SEP[locale]) });
}

/** 跨平台口径的出处：「已同步：花费、点击来自 Meta；活动访问次数来自 Ptengine」（一段，不含「 · 」，结果的 sourceLabel 取最后一段） */
function partsSourceLabel(p: Pick<MetricProvenance, "mode" | "synced" | "parts">, locale: Locale): string {
  const mode = p.mode === "live" ? translate(locale, msg("实时")) : p.synced ? translate(locale, msg("已同步")) : translate(locale, msg("团队维护"));
  const parts = (p.parts ?? []).map((x) => translate(locale, msg("{what}来自 {platforms}"), { what: x.what.join(LIST_SEP[locale]), platforms: x.platforms.join(LIST_SEP[locale]) }));
  return translate(locale, msg("{mode}：{parts}"), { mode, parts: parts.join(locale === "en" ? "; " : "；") });
}

/** 指标结果的出处（computeMetric 的 provenance；M1-8 卡片「来源：」用） */
export type MetricProvenance = {
  title: string;
  perspective: "ours" | "platform";
  version: number;
  /** "core" 或场景标识 */
  scope: string;
  scenarioTitle?: string;
  /** label：指标的口径变体标签（variantLabel，例如「老板版」） */
  variantLabel?: string;
  mode: "live" | "stored";
  asOf?: number;
  fetchedAt?: number;
  /** 实际取到数据的来源（显示名），例如 ["Meta", "Google Ads"] */
  platforms: string[];
  /** 只算了某个分群（P1 N1）：v 是分群所在本体的版本 */
  segment?: { name: string; title: string; v: number };
  /** 公共本体还是数据包的默认口径、没人确认过（先答后建，OntologySettings.defaultBasis）：出处写「默认口径」 */
  defaultBasis?: true;
  /** 读的是同步到 Kumi 的来源数据（S 按需同步）：出处写「已同步 · 含 Shopify、Meta」 */
  synced?: true;
  /**
   * 跨平台的口径（P 流：花费来自广告平台、访问来自 Ptengine）：每一边用了哪些量、来自哪里（量的名字是本体里的叫法）。
   * 两边以上才有；出处写「已同步：花费、点击来自 Meta；活动访问次数来自 Ptengine」
   */
  parts?: { what: string[]; platforms: string[] }[];
};

/** 口径：平台口径 / 自有口径 / 「{场景}口径」（场景自己声明的自有口径）；带变体标签时加在后面 */
export function perspectiveLabel(p: Pick<MetricProvenance, "perspective" | "scope" | "scenarioTitle" | "variantLabel">, locale: Locale = "zh"): string {
  const base =
    p.perspective === "platform"
      ? translate(locale, msg("平台口径"))
      : p.scope !== "core" && p.scenarioTitle
        ? translate(locale, msg("{scenario}口径"), { scenario: p.scenarioTitle })
        : translate(locale, msg("自有口径"));
  return p.variantLabel ? `${base}（${p.variantLabel}）` : base;
}

/** 出处里「还没确认的默认口径」的标记（先答后建） */
export const DEFAULT_BASIS_TAG = msg("默认口径");

/**
 * 「ROAS · 平台口径 · 实时 · 只含 Meta」；默认本体还没确认时在口径后加「默认口径」；团队维护的数据写「团队维护」；只算某个分群时加「分群：高潜活动」。
 * 版本号（口径 v1、分群 v2）默认不写——普通人看不懂，只放进「怎么算的」的技术细节；给模型的结果也不写，免得回答里念出来（乔布斯评审 P2-3 / P0-3）。
 * o.versions = true 时照旧写版本号。标题里已经写了口径（「ROAS（平台口径）」）就不再重复。
 */
export function metricSourceLabel(p: MetricProvenance, locale: Locale = "zh", o: { versions?: boolean } = {}): string {
  const versions = o.versions === true;
  const mode = p.parts && p.parts.length > 1 ? partsSourceLabel(p, locale) : p.mode === "live" ? liveSourceLabel(p.platforms, locale) : p.synced ? syncedSourceLabel(p.platforms, locale) : translate(locale, msg("团队维护"));
  const segment = p.segment ? [versions ? translate(locale, msg("分群：{title} v{v}"), { title: p.segment.title, v: p.segment.v }) : translate(locale, msg("分群：{title}"), { title: p.segment.title })] : [];
  const basis = p.defaultBasis ? [translate(locale, DEFAULT_BASIS_TAG)] : [];
  const persp = perspectiveLabel(p, locale);
  const perspective = versions ? [`${persp} v${p.version}`] : p.title.includes(persp) ? [] : [persp];
  return [p.title, ...perspective, ...basis, ...segment, mode].join(" · ");
}

// ---------------------------------------------------------------- 会话里的步骤名（计划 M1-7）

/** Agent 的本体读工具 */
export const ONTOLOGY_STEP_TOOLS = ["describe_ontology", "resolve_entity", "query_objects", "compute_metric"] as const;
export const isOntologyStepTool = (name: string) => (ONTOLOGY_STEP_TOOLS as readonly string[]).includes(name);

/** 指标维度的内置叫法（步骤名「按渠道」用；结果里有 groupByTitles 时先用它） */
const DIMENSION_LABELS: Record<string, string> = {
  platform: msg("ontology-dim::渠道"),
  campaign: msg("ontology-dim::广告活动"),
  "campaign.platform": msg("ontology-dim::渠道"),
  marketing_initiative: msg("ontology-dim::营销活动"),
};
const GRAIN_LABELS: Record<string, string> = { day: msg("按天"), week: msg("按周"), month: msg("按月") };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
function parseJson(result: string | undefined): Record<string, any> | null {
  if (!result) return null;
  try {
    const v = JSON.parse(result.replace(/^\[step:[^\]]+\]\s*/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 本体工具的步骤名：没有结果时按参数写「计算 ROAS」，有结果时写做了什么、得到什么——
 * 「查找了「双 11」· 1 个营销活动」「查询了 广告活动 · 14 条 · 实时」「计算了 ROAS（平台口径 v1）· 按渠道」。
 * 不是本体工具返回 null。
 */
export function ontologyStepName(toolName: string, args: Record<string, unknown>, result: string | undefined, locale: Locale = "zh"): string | null {
  if (isOntologyActionTool(toolName)) return actionStepName(toolName, result, locale);
  if (!isOntologyStepTool(toolName)) return null;
  const tr = (s: string, p?: Record<string, string | number>) => translate(locale, s, p);
  const r = parseJson(result);
  const sep = LIST_SEP[locale];
  if (toolName === "describe_ontology") {
    const what = str(args?.type) || str(args?.metric) || str(args?.link) || str(args?.action);
    const title = str(r?.type?.title) || str(r?.metric?.title) || str(r?.link?.title) || str(r?.action?.title) || what;
    return title ? tr(msg("查看「{name}」的定义"), { name: title }) : tr(msg("查看本体定义"));
  }
  if (toolName === "resolve_entity") {
    const text = str(args?.text);
    if (!r || !Array.isArray(r.candidates)) return text ? tr(msg("查找「{text}」"), { text }) : tr(msg("查找对象"));
    const list = r.candidates as { typeTitle?: string }[];
    if (!list.length) return tr(msg("查找了「{text}」 · 没有找到"), { text });
    // 唯一精确命中：Agent 直接用第一个，步骤名写选了哪个
    const top = list[0] as { typeTitle?: string; title?: string };
    if (r.confident === true && str(top.title)) return tr(msg("查找了「{text}」· {type}「{title}」"), { text, type: str(top.typeTitle), title: str(top.title) });
    const types = [...new Set(list.map((c) => str(c.typeTitle)).filter(Boolean))];
    return types.length === 1
      ? tr(msg("查找了「{text}」· {n} 个{type}"), { text, n: list.length, type: types[0] })
      : tr(msg("查找了「{text}」· {n} 个候选"), { text, n: list.length });
  }
  if (toolName === "query_objects") {
    const type = str(r?.typeTitle) || str(args?.type);
    if (!r || !Array.isArray(r.rows)) return type ? tr(msg("查询 {type}"), { type }) : tr(msg("查询对象"));
    const parts = [tr(msg("查询了 {type}"), { type }), r.rows.length === 1 ? tr(msg("ontology-step::1 条")) : tr(msg("ontology-step::{n} 条"), { n: r.rows.length }), r.mode === "live" ? tr(msg("实时")) : tr(msg("团队维护"))];
    if (r.truncated) parts.push(tr(msg("已截断")));
    return parts.join(" · ");
  }
  // compute_metric
  const metric = r?.metric as { title?: string; version?: number; perspective?: "ours" | "platform"; scope?: string; scenarioTitle?: string; variantLabel?: string } | undefined;
  // 还没出结果：参数里是标题就写标题；是本体里的名字（platform_roas）时不露名字（运行中的事件已换成标题，见 kumi-run withMetricTitle）
  if (!metric?.title) return str(args?.metric) && !/^[a-z][a-z0-9_.]*$/.test(str(args?.metric)) ? tr(msg("计算 {metric}"), { metric: str(args?.metric) }) : tr(msg("计算指标"));
  const persp = perspectiveLabel({ perspective: metric.perspective ?? "ours", scope: metric.scope ?? "core", scenarioTitle: metric.scenarioTitle, variantLabel: metric.variantLabel }, locale);
  // 标题里已经写了口径（「ROAS（平台口径）」）就只补版本
  const head = metric.title.includes(persp) ? `${metric.title} v${metric.version ?? 1}` : tr(msg("{title}（{perspective} v{v}）"), { title: metric.title, perspective: persp, v: metric.version ?? 1 });
  const parts = [tr(msg("计算了 {metric}"), { metric: head })];
  const groupBy = (Array.isArray(r?.groupBy) ? r!.groupBy : Array.isArray(args?.groupBy) ? (args.groupBy as unknown[]) : []).map(String);
  // 维度叫法：结果里的 groupByTitles（类型 / 属性的标题）→ 内置叫法；都没有的不写（不露 community、store.city 这类字段名，走查 6a）
  const titles = (r?.groupByTitles && typeof r.groupByTitles === "object" ? r.groupByTitles : {}) as Record<string, unknown>;
  const dimTitle = (g: string) => {
    const own = str(titles[g]);
    return own && own !== g ? own : DIMENSION_LABELS[g] ? tr(DIMENSION_LABELS[g]) : "";
  };
  const dims = groupBy
    .map((g) => (g === "date" ? tr(GRAIN_LABELS[String(r?.grain ?? args?.grain ?? "day")] ?? msg("按天")) : dimTitle(g) ? tr(msg("按{dim}"), { dim: dimTitle(g) }) : ""))
    .filter(Boolean);
  if (dims.length) parts.push(dims.join(sep));
  if (r?.truncated) parts.push(tr(msg("已截断")));
  return parts.join(" · ");
}

// ---------------------------------------------------------------- 本体动作（计划 M1-8）

/** Agent 的本体动作工具：onto_<动作全名，点换成下划线>（server/ontology/action-tools.ts） */
export const isOntologyActionTool = (name: string) => name.startsWith("onto_");

/**
 * 本体动作的步骤名：执行前「执行本体动作」；执行后「执行了「改预算」· 双 11 · 改了 1 项」/「… · 关联了 3 个」。
 */
function actionStepName(_toolName: string, result: string | undefined, locale: Locale): string {
  const tr = (s: string, p?: Record<string, string | number>) => translate(locale, s, p);
  const r = parseJson(result);
  const title = str(r?.title);
  if (!r || !title) return tr(msg("执行本体动作"));
  const parts = [tr(msg("执行了「{title}」"), { title })];
  if (str(r.objectTitle)) parts.push(str(r.objectTitle));
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  if (r.op === "create") parts.push(tr(msg("ontology-action::新建")));
  else if (r.op === "delete") parts.push(tr(msg("ontology-action::已删除")));
  else if (r.op === "link") parts.push(tr(msg("关联了 {n} 个"), { n: n(r.linksAdded) }));
  else if (r.op === "unlink") parts.push(tr(msg("解除了 {n} 个"), { n: n(r.linksRemoved) }));
  else parts.push(tr(msg("改了 {n} 项"), { n: n(r.changes) }));
  return parts.join(" · ");
}
