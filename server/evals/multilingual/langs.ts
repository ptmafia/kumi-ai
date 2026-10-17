// 多语言评估集的语言（设计 docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md §6.1）：
// 11 种单语 + 4 种混写。混写 = 品牌名、指标缩写用英文，句子主干用本地语言（Kumi 用户最常见的写法）。
// decimalComma：样本里至少 30% 的数字用小数逗号、日期用日 / 月顺序（§6.1「地区格式变体」）。
// uiLocale：稳定性用例登录时带的界面语言（界面只有 zh / en / ja；其他语言的用户用英文界面）。

export const MONO = ["zh", "en", "ja", "ko", "es", "de", "fr", "pt-BR", "th", "vi", "id"] as const;
export const MIXED = ["zh-en", "ja-en", "ko-en", "es-en"] as const;
export const LANGS = [...MONO, ...MIXED] as const;
export type Lang = (typeof LANGS)[number];
export type MonoLang = (typeof MONO)[number];

export type LangInfo = { name: string; base: MonoLang; decimalComma: boolean; uiLocale: "zh" | "en" | "ja"; mixed: boolean };

export const LANG_INFO: Record<Lang, LangInfo> = {
  zh: { name: "Simplified Chinese", base: "zh", decimalComma: false, uiLocale: "zh", mixed: false },
  en: { name: "English", base: "en", decimalComma: false, uiLocale: "en", mixed: false },
  ja: { name: "Japanese", base: "ja", decimalComma: false, uiLocale: "ja", mixed: false },
  ko: { name: "Korean", base: "ko", decimalComma: false, uiLocale: "en", mixed: false },
  es: { name: "Spanish (Latin America)", base: "es", decimalComma: true, uiLocale: "en", mixed: false },
  de: { name: "German", base: "de", decimalComma: true, uiLocale: "en", mixed: false },
  fr: { name: "French", base: "fr", decimalComma: true, uiLocale: "en", mixed: false },
  "pt-BR": { name: "Portuguese (Brazil)", base: "pt-BR", decimalComma: true, uiLocale: "en", mixed: false },
  th: { name: "Thai", base: "th", decimalComma: false, uiLocale: "en", mixed: false },
  vi: { name: "Vietnamese", base: "vi", decimalComma: true, uiLocale: "en", mixed: false },
  id: { name: "Indonesian", base: "id", decimalComma: true, uiLocale: "en", mixed: false },
  "zh-en": { name: "Chinese-English code-mixed (Chinese base, English brand names / metric terms / some phrases)", base: "zh", decimalComma: false, uiLocale: "zh", mixed: true },
  "ja-en": { name: "Japanese-English code-mixed (Japanese base, English business terms)", base: "ja", decimalComma: false, uiLocale: "ja", mixed: true },
  "ko-en": { name: "Korean-English code-mixed (Korean base, English business terms)", base: "ko", decimalComma: false, uiLocale: "en", mixed: true },
  "es-en": { name: "Spanish-English code-mixed (Spanish base, English business terms, 'Spanglish')", base: "es", decimalComma: true, uiLocale: "en", mixed: true },
};

export const isLang = (s: unknown): s is Lang => typeof s === "string" && (LANGS as readonly string[]).includes(s);
