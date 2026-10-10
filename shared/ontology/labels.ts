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
};

/** 口径：平台口径 / 我方口径 / 「{场景}口径」（场景自己声明的我方口径）；带变体标签时加在后面 */
export function perspectiveLabel(p: Pick<MetricProvenance, "perspective" | "scope" | "scenarioTitle" | "variantLabel">, locale: Locale = "zh"): string {
  const base =
    p.perspective === "platform"
      ? translate(locale, msg("平台口径"))
      : p.scope !== "core" && p.scenarioTitle
        ? translate(locale, msg("{scenario}口径"), { scenario: p.scenarioTitle })
        : translate(locale, msg("我方口径"));
  return p.variantLabel ? `${base}（${p.variantLabel}）` : base;
}

/** 「ROAS · 平台口径 v1 · 实时 · 只含 Meta」；人工维护的数据写「人工维护」 */
export function metricSourceLabel(p: MetricProvenance, locale: Locale = "zh"): string {
  const mode = p.mode === "live" ? liveSourceLabel(p.platforms, locale) : translate(locale, msg("人工维护"));
  return [p.title, `${perspectiveLabel(p, locale)} v${p.version}`, mode].join(" · ");
}
