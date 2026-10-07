// 前端的国际化入口（docs/superpowers/specs/2026-10-07-i18n-design.md）：启动时定下语言，之后整页只用这一种；
// 切换语言 = 记下选择再整页刷新（模块级常量、已缓存的文案一次换掉）。
// node 测试里没有 window / navigator：语言是 zh，t() 原样返回中文，渲染测试不受影响。
import { LOCALE_TAG, normalizeLocale, pickLocale, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { readStorage, writeStorage } from "./storage";

export type { Locale };
export const LOCALE_KEY = "pi-locale";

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

/** 翻译：源文案是简体中文，{name} 占位符用 params 替换 */
export const t = (source: string, params?: Params): string => translate(current, source, params);

/** 账号上存的语言（bootstrap 带回来）与本机不一致时以账号为准：换设备也是同一种语言 */
export function adoptAccountLocale(l: string | null | undefined): void {
  const want = normalizeLocale(l);
  if (!want || want === current) return;
  writeStorage(LOCALE_KEY, want);
  if (typeof window !== "undefined") window.location.reload();
}

/** 只在本机记下并刷新（登录前、或已经同步到账号之后） */
export function applyLocale(l: Locale): void {
  writeStorage(LOCALE_KEY, l);
  if (typeof window !== "undefined") window.location.reload();
}
