/**
 * 字体文件 = `file` 资产（mime 为字体，设计 2026-11-19 §1「字体文件：同图片，file 资产」）的地址规则，服务端与编辑器共用。
 *
 * - 地址与图片同一个读接口：`<KUMI_PUBLIC_URL>/api/files/<字体资产 id>/<sha256>.<woff2|woff|ttf|otf>`。
 *   与图片不同的是要写成绝对 https 地址：编辑器包的字体声明只收 https 的 face 地址（上游校验），生产的 KUMI_PUBLIC_URL 一定是 https。
 * - 读权限与图片一样：能看这个字体资产，或能看任一引用它的资产（页面引用登记在 module_media，保存草稿时按源重算）。
 * - 发布：成品里的这些地址改写成 `fonts/<子集 sha>.woff2`（子集化失败时是原字体 `fonts/<sha>.<ext>`），字体文件随页面一起发出。
 */
import type { FontFormat } from "./declaration.ts";

export const FONT_EXT_OF_MIME: Record<string, FontFormat> = { "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "ttf", "font/otf": "otf" };
export const FONT_MIME_OF_EXT: Record<string, string> = Object.fromEntries(Object.entries(FONT_EXT_OF_MIME).map(([m, e]) => [e, m]));

// i18n-ignore-start：结构 · 字体文件名与地址格式（与语言无关）
/** 字体文件名：<sha256>.<扩展名> */
// i18n-ignore：结构 · 字体文件名（没命中就不是字体文件，404）
export const FONT_FILE_RE = /^([a-f0-9]{64})\.(woff2|woff|ttf|otf)$/;
// i18n-ignore：结构 · 字体资产地址（没命中就是没有引用字体）
const REF_SRC = String.raw`(?:https?://[^\s"'()<>]*?)?/api/files/([A-Za-z0-9_-]{1,80})/([a-f0-9]{64})\.(woff2|woff|ttf|otf)`;
// i18n-ignore-end

export type FontRefFile = { assetId: string; sha: string; ext: FontFormat };

/** 文本里出现的字体资产地址（按 资产 + 文件 去重） */
export function fontFileRefsIn(text: string): FontRefFile[] {
  const seen = new Map<string, FontRefFile>();
  for (const m of text.matchAll(new RegExp(REF_SRC, "g"))) seen.set(`${m[1]}/${m[2]}.${m[3]}`, { assetId: m[1]!, sha: m[2]!, ext: m[3] as FontFormat });
  return [...seen.values()];
}

/**
 * 草稿下发出口（编辑器拿到的草稿、Agent 读到的主题 / 片段）：文本里字体资产地址的主机部分换成当前的访问地址（base），路径不动；库里存的不改。
 * 换过 KUMI_PUBLIC_URL、或本地从 https 入口访问时，画布按当前地址加载字体（编辑器包只收 https 的字体地址）。
 */
export function rebaseFontUrls(text: string, base: string): string {
  if (!text.includes("/api/files/")) return text;
  const b = base.replace(/\/+$/, "");
  return text.replace(new RegExp(REF_SRC, "g"), (_m, id: string, sha: string, ext: string) => `${b}/api/files/${id}/${sha}.${ext}`);
}

/** 字体资产的地址（base = 当前访问地址：publicBaseUrl(req)） */
export const fontUrl = (base: string, assetId: string, sha: string, ext: string) => `${base.replace(/\/+$/, "")}/api/files/${encodeURIComponent(assetId)}/${sha}.${ext}`;

/** 发布产物里一个字体文件：src = 源里的字体字节 sha，file = 发出的文件名（子集是 <sha>.woff2，回退整字体是原 sha 与扩展名） */
export type PublishedFont = { src: string; file: string; subset: boolean; bytes: number };

/** 发布：成品里的字体资产地址改写成 `<prefix><文件>`，子集的格式改成 woff2；清单里没有的地址原样（发布前已经算好清单） */
export function rewriteFontsForPublish(html: string, fonts: PublishedFont[], prefix = "fonts/"): string {
  if (!fonts.length) return html;
  const bySha = new Map(fonts.map((f) => [f.src, f]));
  // url('…/api/files/<id>/<sha>.<ext>') format('<x>')：一起改，子集的 format 改成 woff2
  return html.replace(new RegExp(String.raw`url\((['"]?)(${REF_SRC})\1\)(\s*format\((['"]?)[a-z0-9]+\7\))?`, "g"), (m, q: string, _u: string, _id: string, sha: string, _ext: string, fmt: string | undefined) => {
    const f = bySha.get(sha);
    if (!f) return m;
    const format = f.subset ? " format('woff2')" : fmt ? ` ${fmt.trim()}` : "";
    return `url(${q}${prefix}${f.file}${q})${format}`;
  });
}
