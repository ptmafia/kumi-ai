/**
 * 外观（暗色主题，docs/superpowers/specs/2026-10-26-dk-design.md）：跟随系统 / 浅色 / 深色。
 * 存在账号上（users.theme，换设备一致）；本机另记一份（localStorage「kumi-theme」）给首帧用，cookie「kumi-theme」给服务端渲染的页面用。
 */
export const THEME_PREFS = ["system", "light", "dark"] as const;
export type ThemePref = (typeof THEME_PREFS)[number];
export type ResolvedTheme = "light" | "dark";

/** 只认三种小写取值；其余（空、拼错、库里被改过的值）一律 null */
export function normalizeThemePref(v: unknown): ThemePref | null {
  return typeof v === "string" && (THEME_PREFS as readonly string[]).includes(v) ? (v as ThemePref) : null;
}

/** 本机记住的键与 cookie 名（同一个名字） */
export const THEME_KEY = "kumi-theme";
