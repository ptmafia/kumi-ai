/**
 * 落地页 v4 源的共用小件（服务端 server/landing-pages 与编辑器 src/features/landing-pages 共用；设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8）。
 *
 * - 空白页骨架照 frontend-base apps/x/src/views/landing-pages/v4/source/blankV4Html.ts：lpx-format=4 标记、@theme 块、root 节点，body 里带一个默认区块。
 * - 图片：编辑器与草稿里用 Kumi 同源地址 `/api/landing-pages/<页面>/media/<sha256>.<扩展名>`（登录可见）；
 *   发布时成品里的这些地址改写成相对路径 `img/<sha256>.<扩展名>`，图片随页面一起发出（rewriteMediaForPublish）。
 */

/** 与 lp-editor `freshPtId` 同格式：`pt-` + 8 位 `[a-z0-9]`。taken 里是文档里已占的 id，生成的会加进去 */
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export function freshPtId(taken: Set<string> = new Set()): string {
  for (;;) {
    let body = "";
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    for (const b of bytes) body += ID_ALPHABET[b % ID_ALPHABET.length];
    const id = `pt-${body}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/** 默认区块：与 lp-editor「插入 → 空白区块」同形——section 下一个 min-h-[120px] 的空容器 */
export function defaultSectionHtml(taken: Set<string> = new Set()): string {
  const sectionId = freshPtId(taken);
  const containerId = freshPtId(taken);
  return `<section data-pt-id="${sectionId}"><div data-pt-type="container" data-pt-id="${containerId}" class="min-h-[120px]"></div></section>`;
}

/** 一份新的空白 v4 页（每次调用 id 不同） */
export function blankV4Html(lang?: string): string {
  const langAttr = lang && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang) ? ` lang="${lang}"` : "";
  return (
    `<!DOCTYPE html><html${langAttr}><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="lpx-format" content="4">' +
    '<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style>' +
    `</head><body data-pt-id="root">${defaultSectionHtml(new Set(["root", "theme"]))}</body></html>`
  );
}

export const BLANK_V4_HTML = blankV4Html();

// ── 图片 ───────────────────────────────────────────────────────────────

/** 落地页能用的图片类型 → 扩展名 */
export const MEDIA_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
export const MEDIA_MIME: Record<string, string> = Object.fromEntries(Object.entries(MEDIA_EXT).map(([m, e]) => [e, m]));
/** 媒体文件名：<sha256>.<扩展名> */
// i18n-ignore：结构 · 文件名格式（与语言无关）；没命中就不是媒体文件（404）
export const MEDIA_FILE_RE = /^([a-f0-9]{64})\.(png|jpg|gif|webp|svg)$/;

export const mediaUrlFor = (pageId: string, sha: string, ext: string) => `/api/landing-pages/${encodeURIComponent(pageId)}/media/${sha}.${ext}`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 源里出现的这份页面的媒体地址（可以带 Kumi 的协议与主机前缀）；去重 */
export function mediaRefsIn(html: string, pageId: string): { sha: string; ext: string }[] {
  const re = new RegExp(`(?:https?://[^\\s"'()<>]*?)?/api/landing-pages/${escapeRe(encodeURIComponent(pageId))}/media/([a-f0-9]{64})\\.(png|jpg|gif|webp|svg)`, "g");
  const seen = new Map<string, { sha: string; ext: string }>();
  for (const m of html.matchAll(re)) seen.set(`${m[1]}.${m[2]}`, { sha: m[1]!, ext: m[2]! });
  return [...seen.values()];
}

/** 发布：成品里这份页面的媒体地址改写成相对路径 img/<sha>.<ext>（与 index.html 同一目录发出） */
export function rewriteMediaForPublish(html: string, pageId: string): string {
  const re = new RegExp(`(?:https?://[^\\s"'()<>]*?)?/api/landing-pages/${escapeRe(encodeURIComponent(pageId))}/media/([a-f0-9]{64}\\.(?:png|jpg|gif|webp|svg))`, "g");
  return html.replace(re, "img/$1");
}

// ── 地址 ───────────────────────────────────────────────────────────────

/** 地址标识：小写字母、数字、连字符，3–50 位，不以连字符开头或结尾（边缘发布的脚本名是 lp-<slug>，≤ 63） */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;
export const edgeScriptName = (slug: string) => `lp-${slug}`;
export const kumiHostedUrl = (base: string, slug: string) => `${base.replace(/\/+$/, "")}/s/${slug}/`;
