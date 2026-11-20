/**
 * 构成的「方法」（ノウハウ / Playbook，设计 §5.4-8；概念 §2.5）：内置的 16 个行业预设（照 mastra presets/data/methodology.{zh,ja}.ts，
 * 正文在内置技能 plan-outline 的 references/methodology/<zh|ja>/<slug>.md，英文页面也读中日原文、按产物语言写），
 * 或团队自己的「方法」背景记录（methodology = "object:<oid>"）；不选 = 交给 AI 判断。
 * 企划里存的值：preset:<slug> / object:<oid> / null。名字经 t() 显示（中文原文在这里，英日译文在 locales/*\/plans.ts）。
 */
import { msg } from "../i18n/index.ts";

export const METHODOLOGY_PRESETS = [
  { slug: "functional-goods", name: msg("plan-method::机能性商品") },
  { slug: "fashion-apparel", name: msg("plan-method::时尚服饰") },
  { slug: "life-services", name: msg("plan-method::生活服务") },
  { slug: "education", name: msg("plan-method::教育培训") },
  { slug: "travel-entertainment", name: msg("plan-method::旅行娱乐") },
  { slug: "real-estate", name: msg("plan-method::不动产") },
  { slug: "automotive", name: msg("plan-method::汽车") },
  { slug: "btob-saas", name: msg("plan-method::BtoB SaaS") },
  { slug: "skincare-cosmetics", name: msg("plan-method::护肤") },
  { slug: "medical-beauty", name: msg("plan-method::医疗美容") },
  { slug: "functional-apparel", name: msg("plan-method::机能性服饰") },
  { slug: "consumer-finance", name: msg("plan-method::消费金融") },
  { slug: "food-beverage-d2c", name: msg("plan-method::食品饮料 D2C") },
  { slug: "insurance", name: msg("plan-method::保险") },
  { slug: "health-supplements", name: msg("plan-method::健康食品") },
  { slug: "recruiting", name: msg("plan-method::人才招聘") },
] as const;

export type MethodologyRef = { kind: "preset"; slug: string } | { kind: "object"; oid: string } | null;

export function parseMethodology(v: string | null | undefined): MethodologyRef {
  const s = String(v ?? "").trim();
  if (s.startsWith("preset:")) {
    const slug = s.slice(7);
    return METHODOLOGY_PRESETS.some((p) => p.slug === slug) ? { kind: "preset", slug } : null;
  }
  if (s.startsWith("object:") && s.length > 7) return { kind: "object", oid: s.slice(7) };
  return null;
}

/** 预设正文在技能里的路径（中文页面读中文版，其余读日文版——日本 LP 制作的原始写法） */
export const methodologyFile = (slug: string, lang: string) => `references/methodology/${lang === "zh" ? "zh" : "ja"}/${slug}.md`;
