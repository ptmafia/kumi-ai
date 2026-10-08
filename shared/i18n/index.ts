// 国际化核心（docs/superpowers/specs/2026-10-07-i18n-design.md）：前后端共用。
// gettext 式：源文案（简体中文）就是键；英文、日文字典按模块放在 locales/<语言>/<模块>.ts；缺译回落中文原文。
import { DICTS } from "./locales/index.ts";

export type Locale = "zh" | "en" | "ja";
export const LOCALES: Locale[] = ["zh", "en", "ja"];
export const LOCALE_LABEL: Record<Locale, string> = { zh: "简体中文", en: "English", ja: "日本語" };
/** Intl / toLocaleString 用的语言标签 */
export const LOCALE_TAG: Record<Locale, string> = { zh: "zh-CN", en: "en-US", ja: "ja-JP" };

export type Params = Record<string, string | number | null | undefined>;

/** 任意语言字符串（zh-CN、en_US、ja……）→ 支持的语言；认不出返回 null */
export function normalizeLocale(s: string | null | undefined): Locale | null {
  const v = String(s ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith("zh")) return "zh";
  if (v.startsWith("ja")) return "ja";
  if (v.startsWith("en")) return "en";
  return null;
}

/** Accept-Language / navigator.languages 这类候选列表：第一个认得的；都不认得时是英文（面向全球的默认） */
export function pickLocale(candidates: (string | null | undefined)[], fallback: Locale = "en"): Locale {
  for (const c of candidates) {
    const l = normalizeLocale(c);
    if (l) return l;
  }
  return fallback;
}

/** Accept-Language 头 → 按权重排好的语言列表 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  return String(header ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...rest] = part.trim().split(";");
      const q = rest.map((r) => r.trim()).find((r) => r.startsWith("q="));
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) || 0 : 1 };
    })
    .filter((x) => x.tag && x.tag !== "*")
    .sort((a, b) => b.q - a.q)
    .map((x) => x.tag);
}

/** {name} 占位符替换；没给的参数原样保留，方便发现漏传 */
export function interpolate(s: string, params?: Params): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (params[k] === undefined || params[k] === null ? m : String(params[k])));
}

/**
 * 同一句中文在不同位置意思不同时（「工具」是导航标签 Tools，也是单个资产的类型 Tool），键前加语境：
 * `t("kind::工具")`。中文与缺译时显示 `::` 之后的部分。语境名只用小写英文字母与连字符。
 */
const CONTEXT = /^[a-z][a-z-]*::/;
export const stripContext = (source: string) => source.replace(CONTEXT, "");

/**
 * 日文界面里数字与后面的单位、助词之间的半角空格（docs/copy-style.md 日文第 9 条：「20 件」「1 ファイル」）换成不换行空格：
 * 空格本身是断行点，word-break: auto-phrase 管不到，窄一点的说明就会断成「最新の 20 / 件」。只在界面渲染时用，字典里仍写普通空格。
 */
export const keepNumberWithUnit = (s: string): string => s.replace(/(\d) (?=[\u3041-\u30fa\u30fc-\u30ff\u4e00-\u9fff])/g, "$1\u00a0");

/** 翻译一条源文案到指定语言 */
export function translate(locale: Locale, source: string, params?: Params): string {
  const hit = locale === "zh" ? undefined : DICTS[locale][source];
  return interpolate(hit ?? stripContext(source), params);
}

/** 字典里有没有这条（静态检查与服务端渲染错误时用） */
export const hasTranslation = (locale: Exclude<Locale, "zh">, source: string) => source in DICTS[locale];

/** 标记「这是要翻译的文案」但先不翻译（标签表、常量里用；渲染时再 t(x)）。静态检查据此收集键 */
export const msg = <S extends string>(s: S): S => s;

/** 一段文字是哪种语言（有假名是日文，有汉字是中文，其余英文）：给模型的提示、演示回复、标题长度跟着用户这句话走 */
export function detectTextLocale(text: string): Locale {
  if (/[\u3040-\u30ff]/.test(text)) return "ja";
  if (/[\u4e00-\u9fff]/.test(text)) return "zh";
  return /[a-z]/i.test(text) ? "en" : "zh";
}

/** 新建会话时的默认名字（按请求语言）；三种语言的都算「还没起名」，第一次运行时会被临时标题替换 */
export const NEW_SESSION_NAME = msg("新会话");
export const NEW_SESSION_NAMES: string[] = [NEW_SESSION_NAME, translate("en", NEW_SESSION_NAME), translate("ja", NEW_SESSION_NAME)];
