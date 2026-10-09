/**
 * 应用的默认图标（docs/brand.md「应用图标」，用户决定 2026-10-09）：应用没有自己的图标时，Kumi 画「名字首字 + 底色」，
 * 与 Agent 默认头像同一套规则（首字见 shared/agent-avatar.ts 的 avatarInitial，色板是 Agent 标识色 blue / violet / teal）。
 * 底色按名字确定地取：同一个应用在侧栏、探索、商店、应用页颜色一致。
 */
export const APP_ICON_TONES = ["blue", "violet", "teal"] as const;
export type AppIconTone = (typeof APP_ICON_TONES)[number];

/** FNV-1a（32 位）：按名字（去掉首尾空白）选底色 */
export function appIconTone(name: string | null | undefined): AppIconTone {
  let h = 0x811c9dc5;
  for (const ch of String(name ?? "").trim()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return APP_ICON_TONES[h % APP_ICON_TONES.length];
}

/**
 * app-creator 模板自带的 public/icon.svg 是中性占位，根元素带这个属性。发布时认出它就不内联成应用图标，
 * 没换图标的应用由 Kumi 画首字 + 底色（server/engine/cloudflare-publish.ts 的 iconDataOf）。
 */
export const APP_ICON_PLACEHOLDER_ATTR = "data-kumi-placeholder";

export function isPlaceholderIcon(content: string | Uint8Array): boolean {
  const text = typeof content === "string" ? content : new TextDecoder().decode(content.subarray(0, 4096));
  return /^\s*(?:<\?xml[^>]*>\s*)?<svg\b[^>]*\sdata-kumi-placeholder\b/.test(text);
}
