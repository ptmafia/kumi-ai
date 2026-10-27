/**
 * 服务端渲染的整页（OAuth 回调页 server/oauth-page.ts、MCP 授权出错页 server/oauth-server/authorize.ts）用的设计色值：
 * 浅色抄自 src/styles/tokens.css、暗色抄自 src/styles/tokens-dark.css（服务端打包后拿不到 src/；tests/oauth-page.test.ts 逐个核对）。
 * 跟着 Kumi 的外观（docs/superpowers/specs/2026-10-26-dk-design.md §五）：前端选了浅色 / 深色时写 cookie「kumi-theme」，
 * 页面按它在 <html> 上写 data-theme；没选（跟随系统）就按 prefers-color-scheme。
 * 色值字面量在 server/ 下只允许出现在这里（design-lint 规则 18.3）。
 */
import { normalizeThemePref, THEME_KEY } from "../shared/theme.ts";

export const PAGE_TOKENS = {
  "--canvas": "#faf8f4",
  "--surface": "#ffffff",
  "--surface-2": "#f3efe7",
  "--border-soft": "#ebe5da",
  "--ink": "#2b2926",
  "--ink-2": "#5f5a52",
  "--ink-3": "#736b60",
  "--ink-inverse": "#ffffff",
  "--accent-ink": "#3b5bdb",
  "--accent-ring": "rgb(59 91 219 / 0.16)",
  "--hover": "#f1ece3",
  "--ok-fg": "#2f6b3f",
  "--warn-bg": "#fbf1e1",
  "--warn-fg": "#94621a",
  "--err-bg": "#fbece8",
  "--err-fg": "#a33a2a",
  "--composer-shadow": "0 2px 10px rgb(80 60 30 / 0.07)",
} as const;

export const PAGE_TOKENS_DARK: Record<keyof typeof PAGE_TOKENS, string> = {
  "--canvas": "#1d1c1a",
  "--surface": "#252421",
  "--surface-2": "#2d2b27",
  "--border-soft": "#3b3832",
  "--ink": "#ede9e2",
  "--ink-2": "#cdc6bb",
  "--ink-3": "#a9a195",
  "--ink-inverse": "#1d1c1a",
  "--accent-ink": "#93a6f2",
  "--accent-ring": "rgb(147 166 242 / 0.3)",
  "--hover": "#312f2a",
  "--ok-fg": "#93cca2",
  "--warn-bg": "#3b2f1b",
  "--warn-fg": "#e6bb72",
  "--err-bg": "#3e2521",
  "--err-fg": "#f1a397",
  "--composer-shadow": "0 2px 10px rgb(0 0 0 / 0.32)",
};

/** cookie 里明确选了浅色 / 深色才返回；跟随系统、没有、不认识的值都是 undefined（页面按系统） */
export function pageThemeFromCookie(cookie: string | undefined): "light" | "dark" | undefined {
  const raw = cookie
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(THEME_KEY + "="))
    ?.slice(THEME_KEY.length + 1);
  const p = normalizeThemePref(raw);
  return p === "light" || p === "dark" ? p : undefined;
}

/** <html> 上的属性（前面带空格；跟随系统时为空） */
export const pageThemeAttr = (theme: "light" | "dark" | undefined) => (theme ? ` data-theme="${theme}"` : "");

const decls = (t: Record<string, string>) =>
  Object.entries(t)
    .map(([k, v]) => `${k}:${v}`)
    .join(";");

/**
 * 两套色值的 CSS：浅色是默认；系统深色且没明确选浅色时用暗色；明确选了深色时用暗色。
 * extra：页面自己的、两种外观不同的规则（例如标志换成浅色版）——给出暗色下要加的规则体。
 */
export function pageThemeCss(darkExtra = ""): string {
  const dark = decls(PAGE_TOKENS_DARK);
  return (
    `:root{${decls(PAGE_TOKENS)};color-scheme:light}` +
    `@media (prefers-color-scheme: dark){:root:not([data-theme=light]){${dark};color-scheme:dark}${darkExtra.replace(/:root /g, ":root:not([data-theme=light]) ")}}` +
    `:root[data-theme=dark]{${dark};color-scheme:dark}${darkExtra.replace(/:root /g, ":root[data-theme=dark] ")}`
  );
}
