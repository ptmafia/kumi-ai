/**
 * 新工作空间里的示例内容（server/seed.ts 写入）：按创建者的界面语言写入。团队里用别的语言的人看时（走查 K-50），
 * 前端用 localizeExamples 按看的人的语言显示——只换没被改过的字段（值仍等于某种语言的示例原文），改过的照存的显示。
 * 源文案只在这里写一份，seed 写入与前端识别共用。
 */
import { LOCALES, msg, translate, type Locale } from "./i18n/index.ts";
import type { Resource } from "./types.ts";

export const EXAMPLE_AGENT = {
  name: msg("落地页诊断助手"),
  description: msg("分析转化漏斗与流量质量，给出有依据、可验证的优化建议。"),
  starters: [msg("诊断本周落地页的转化漏斗"), msg("对比移动端和桌面端的转化率")],
};
/** 示例工具按内置工具类型（data.builtin）识别 */
export const EXAMPLE_TOOLS: Record<string, { name: string; description: string }> = {
  metrics_demo: { name: msg("示例营销指标"), description: msg("返回明确标注为示例的落地页与渠道数据，用来验证工具调用流程。") },
  calculator: { name: msg("指标计算器"), description: msg("计算加减乘除、转化率和变化率。") },
};
/** 示例技能的标识与各语言的说明（SKILL.md 的 description，技能说明不走字典） */
export const EXAMPLE_SKILL_NAME = "landing-page-diagnosis";
export const EXAMPLE_SKILL_DESCRIPTION: Record<Locale, string> = {
  zh: "分析落地页转化下降、广告流量质量与漏斗问题。当用户询问转化率、页面效果或营销优化时使用。",
  en: "Analyze landing page conversion drops, ad traffic quality and funnel issues. Use when the user asks about conversion rates, page performance or marketing optimization.",
  ja: "ランディングページのコンバージョン低下、広告流入の質、ファネルの問題を分析する。コンバージョン率、ページの成果、マーケティング改善について聞かれたときに使う。",
};

/** value 是不是某种语言的 source 原文（没被改过）：是就换成 locale 的译文，否则原样 */
const swap = (value: string, source: string, locale: Locale): string => (LOCALES.some((l) => translate(l, source) === value) ? translate(locale, source) : value);

export function localizeExamples<T extends Resource>(resources: T[], locale: Locale): T[] {
  return resources.map((r) => {
    const d = (r.data ?? {}) as Record<string, any>;
    if (r.kind === "agent" && LOCALES.some((l) => translate(l, EXAMPLE_AGENT.name) === r.name || translate(l, EXAMPLE_AGENT.description) === d.description)) {
      const starters = Array.isArray(d.starters) ? d.starters.map((s: string) => EXAMPLE_AGENT.starters.reduce((v, src) => swap(v, src, locale), s)) : d.starters;
      return { ...r, name: swap(r.name, EXAMPLE_AGENT.name, locale), data: { ...d, description: swap(String(d.description ?? ""), EXAMPLE_AGENT.description, locale), starters } };
    }
    if (r.kind === "tool" && EXAMPLE_TOOLS[d.builtin]) {
      const ex = EXAMPLE_TOOLS[d.builtin];
      return { ...r, name: swap(r.name, ex.name, locale), data: { ...d, description: swap(String(d.description ?? ""), ex.description, locale) } };
    }
    if (r.kind === "skill" && r.name === EXAMPLE_SKILL_NAME && Object.values(EXAMPLE_SKILL_DESCRIPTION).includes(d.description))
      return { ...r, data: { ...d, description: EXAMPLE_SKILL_DESCRIPTION[locale] } };
    return r;
  });
}
