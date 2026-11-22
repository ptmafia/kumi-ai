/**
 * 落地页 v4 源的共用小件（服务端 server/landing-pages 与编辑器 src/features/landing-pages 共用；设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8）。
 *
 * - 空白页骨架照 frontend-base apps/x/src/views/landing-pages/v4/source/blankV4Html.ts：lpx-format=4 标记、@theme 块、root 节点，body 里带一个默认区块。
 * - 图片是 file 资产，地址与页面无关、规则在 shared/images.ts（imageUrl、imageRefsIn、rewriteImagesForPublish）。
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

// ── 地址 ───────────────────────────────────────────────────────────────

/** 地址标识：小写字母、数字、连字符，3–50 位，不以连字符开头或结尾（应用发布地址里的名字是 lp-<slug>，≤ 63） */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;
/**
 * 应用发布地址里的名字：{name}.apps.<域名> / <分发 Worker>/{name}/ 的 {name} = lp-<slug>。它不是脚本名：分发 Worker 按边缘 KV 的
 * alias:<slug> 找到页面的脚本（改 slug 只改这条映射，不重新部署脚本）。
 */
export const appsAddressName = (slug: string) => `lp-${slug}`;
/** 落地页的边缘脚本名：按页面 id 稳定（lpp-<资产 id 的 32 位 hex>），换地址、改 slug、发到客户域名都是这一个脚本 */
export const PAGE_SCRIPT_RE = /^lpp-[0-9a-f]{32}$/;
const PAGE_ID_PREFIX = "landing_page_";
export function pageScriptName(pageId: string): string {
  const m = /^landing_page_([0-9a-f]{32})$/.exec(pageId);
  if (!m) throw new Error(`不是落地页 id：${pageId}`);
  return `lpp-${m[1]}`;
}
/** 脚本名 → 页面 id（对账时由 script: 键找回页面）；不是落地页脚本返回 null */
export const pageIdOfScript = (name: string): string | null => (PAGE_SCRIPT_RE.test(name) ? `${PAGE_ID_PREFIX}${name.slice(4)}` : null);
export const kumiHostedUrl = (base: string, slug: string) => `${base.replace(/\/+$/, "")}/s/${slug}/`;
