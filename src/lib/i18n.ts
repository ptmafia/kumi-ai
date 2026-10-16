// 前端的国际化入口（docs/superpowers/specs/2026-10-07-i18n-design.md）：启动时定下语言，之后整页只用这一种；
// 切换语言 = 记下选择再整页刷新（模块级常量、已缓存的文案一次换掉）。
// node 测试里没有 window / navigator：语言是 zh，t() 原样返回中文，渲染测试不受影响。
import { keepNumberWithUnit, LOCALE_TAG, normalizeLocale, pickLocale, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { readStorage, removeStorage, writeStorage } from "./storage";

export type { Locale };
export const LOCALE_KEY = "kumi-locale";

function detect(): Locale {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "zh";
  const saved = normalizeLocale(readStorage(LOCALE_KEY));
  if (saved) return saved;
  return pickLocale([...(navigator.languages ?? []), navigator.language]);
}

let current: Locale = detect();
if (typeof document !== "undefined") document.documentElement.lang = LOCALE_TAG[current];

export const locale = (): Locale => current;
/** Intl 用的语言标签 */
export const localeTag = (): string => LOCALE_TAG[current];

/** 翻译：源文案是简体中文，{name} 占位符用 params 替换。日文里「20 件」这类数字与单位不在空格处断开 */
export const t = (source: string, params?: Params): string =>
  current === "ja" ? keepNumberWithUnit(translate(current, source, params)) : translate(current, source, params);

/** 登录前在登录页选过语言：登录后写回账号，而不是被账号上的旧选择盖掉 */
const EXPLICIT_KEY = "kumi-locale-explicit";
let adopted = false;

/**
 * 页面加载后第一次拿到 bootstrap 时调用一次（之后的后台刷新不再处理，免得在编辑中途整页刷新丢掉草稿）：
 *   - 登录页刚选过语言：把它存到账号上（savePreference），不刷新；
 *   - 账号上的语言与本机不同：以账号为准，记下并整页刷新——本机存不下（存储被禁、满了）时不刷新，避免无限刷新。
 */
export function adoptAccountLocale(l: string | null | undefined, savePreference?: (l: Locale) => Promise<unknown>): void {
  if (adopted) return;
  adopted = true;
  if (readStorage(EXPLICIT_KEY)) {
    removeStorage(EXPLICIT_KEY);
    if (normalizeLocale(l) !== current) void savePreference?.(current)?.catch(() => undefined);
    return;
  }
  const want = normalizeLocale(l);
  if (!want || want === current) return;
  writeStorage(LOCALE_KEY, want);
  if (normalizeLocale(readStorage(LOCALE_KEY)) !== want) return;
  if (typeof window !== "undefined") window.location.reload();
}

/** 记下语言并整页刷新。explicit：用户在登录前亲手选的（登录后写回账号） */
export function applyLocale(l: Locale, o: { explicit?: boolean } = {}): void {
  writeStorage(LOCALE_KEY, l);
  if (o.explicit) writeStorage(EXPLICIT_KEY, "1");
  if (typeof window !== "undefined") window.location.reload();
}

/**
 * 不整页刷新地换语言：只给 MCP Apps 确认卡用（src/mcp-app/confirm/）——语言由宿主在握手后才告诉，卡片自己重新渲染；
 * 应用本体仍是「记下再整页刷新」（applyLocale），因为模块顶层有已求值的文案常量。
 */
export function setLocaleInPlace(l: Locale): void {
  current = l;
  if (typeof document !== "undefined") document.documentElement.lang = LOCALE_TAG[l];
}

/** 并列项的分隔：中文、日文用顿号，英文用逗号 */
export const joinList = (items: string[]): string => items.join(current === "en" ? ", " : "、");
