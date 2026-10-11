/**
 * 会话消息里的站内链接（走查 8：助手把 `#/connections/integrations?id=…` 写成行内代码，用户点不了，去了也回不来）。
 * - inAppCodeHref：行内代码的内容是一个站内地址（#/ 开头、没有空白、不太长）时，渲染成链接；
 * - withBack：去集成页（#/connections/…）的链接带上当前地址 back，集成抽屉里给「回到对话」。
 */
const IN_APP = /^#\/[A-Za-z0-9_\-./?=&%~:+,]*$/;

export function inAppCodeHref(text: string): string | null {
  const s = text.trim();
  return s.length <= 300 && IN_APP.test(s) ? s : null;
}

export function withBack(href: string, current: string): string {
  if (!href.startsWith("#/connections") || !current.startsWith("#/") || current.startsWith("#/connections")) return href;
  if (/[?&]back=/.test(href)) return href;
  return `${href}${href.includes("?") ? "&" : "?"}back=${encodeURIComponent(current)}`;
}

/** 当前地址（服务端渲染、测试里没有 location 时是空串） */
export const currentHash = () => (typeof location === "undefined" ? "" : location.hash);
