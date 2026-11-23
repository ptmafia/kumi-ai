/**
 * Kumi 托管的落地页（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」、§9）：没开通应用发布时，发布的页面由 Kumi 自己出。
 *
 *   GET /s/:slug/            线上那一版的成品（图片相对路径、信标已注入）；/s/:slug 跳到带斜杠的地址（相对路径的图片要靠它）
 *   GET /s/:slug/img/:file   页面用到的图片
 *   GET /s/:slug/fonts/:file 页面用到的字体（线上那一版发布时子集化的 WOFF2，或回退的整字体；server/fonts/publish.ts 记在版本行的清单里才出）
 *   GET /s/:slug/favicon-32.png、/s/:slug/apple-touch-icon.png   线上那一版的网站图标两档（版本里生成的 PNG）
 *
 * - 只出 host = kumi、已发布、资产没进回收站的页面；别的一律 404。
 * - 出过的页面按地址在进程内缓存 1 分钟：发布 / 下线 / 改地址 / 进回收站经跨节点失效通道（server/cluster/invalidate.ts，通道 lp）让所有节点立刻丢掉。
 * - 发布的页面默认要被搜索引擎收录：不发 noindex（SEO 设置里关闭了收录的那一版带 X-Robots-Tag: noindex）；不设 X-Frame-Options（可以被嵌入）；有缓存头。
 * - head 按版本里的 SEO 快照注入（compile.ts finalizeHtml → seo.ts injectSeo；og:image、canonical 按这个托管地址绝对化）。
 * - 和 Kumi 应用同域：CSP 带 sandbox（不给 allow-same-origin）——页面跑在不透明源里，读不到也发不出 Kumi 的 Cookie；
 *   脚本只认成品里那几段（组件脚本 + 平台信标）的哈希，外加 Kumi 自己的源（表单内嵌）。
 * - 代码标签（文件夹继承 + 页面自己的，code.ts）在出页时注入，改了即时生效、不用重新发布；有代码标签的页面 CSP 放开 https 脚本（pageCsp relaxed，仍在沙箱里）。
 *   第三方代码跑在不透明源里，读写 Cookie / localStorage 会失败（统计类脚本可能计不全）；以后落地页走客户自己的域名（设计 §15）就没有这个限制。
 * - 页面发到了客户自定义域名（设计 2026-11-22-domains.md §3.3「旧地址」）：/s/<slug>/ 与它下面的图片、字体、图标一律 301 到客户地址（带上查询串），
 *   物料上印过的链接不失效；换回 Kumi 默认地址后照常出页（301 只缓存 5 分钟）。发布 / 改地址时经 lp 通道失效。
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { repo } from "../db/data-source.ts";
import { Assets, LandingPages, LandingPageVersions, ModuleMedia } from "../db/entities.ts";
import { readStoredBytes } from "../engine/assets.ts";
import { BlobMissingError, getBlobText } from "../blobs/store.ts";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { pageThemeCss } from "../page-tokens.ts";
import type { Context } from "../store";
import { msg, translate } from "../../shared/i18n/index.ts";
import { kumiHostedUrl, SLUG_RE } from "../../shared/landing-pages/source.ts";
import { IMAGE_EXT, IMAGE_FILE_RE } from "../../shared/images.ts";
import { FONT_FILE_RE, FONT_MIME_OF_EXT } from "../../shared/fonts/files.ts";
import { finalizeHtml } from "./compile.ts";
import { ICON_FILES, versionSnapshot } from "./seo.ts";
import { invalidate, onInvalidate } from "../cluster/invalidate.ts";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type Hosted = { pageId: string; workspaceId: string; version: number; html: string; csp: string; noIndex: boolean; icons: { s32: string; s180: string } | null; until: number };
/** 出过的页面（按 slug + 对外地址缓存 1 分钟，最多 500 份）；发布、下线、改地址、进回收站时清掉 */
const cache = new Map<string, Hosted>();
const CACHE_MAX = 500;

function forgetLocal(pageId: string | null): void {
  if (pageId === null) return cache.clear();
  for (const [k, v] of cache) if (v.pageId === pageId) cache.delete(k);
}
onInvalidate("lp", forgetLocal);

/** 这一页变了（发布、下线、改地址、进回收站）：本节点立即丢掉缓存，别的节点经广播丢掉；等广播发出再返回 */
export function forgetHosted(pageId: string): Promise<void> {
  return invalidate("lp", pageId);
}

function cached(key: string): Hosted | undefined {
  const v = cache.get(key);
  if (v && v.until <= Date.now()) cache.delete(key);
  return v && v.until > Date.now() ? v : undefined;
}

function remember(key: string, v: Hosted): void {
  cache.delete(key);
  cache.set(key, v);
  for (const k of cache.keys()) {
    if (cache.size <= CACHE_MAX) break;
    cache.delete(k);
  }
}

/** 内联脚本的 sha256（CSP 用） */
function scriptHashes(html: string): string[] {
  const out = new Set<string>();
  // i18n-ignore：结构 · 成品 HTML 里的内联 <script>（没有 src 的），与语言无关；没命中就是没有脚本
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) out.add(`'sha256-${createHash("sha256").update(m[1]!, "utf8").digest("base64")}'`);
  return [...out];
}

/**
 * 托管页的 CSP。relaxed：页面有代码标签（GTM / 自定义代码，code.ts）时第三方脚本要能跑——放开 https 脚本与它们动态插入的内联脚本
 * （'unsafe-inline' 与哈希不能并存，有哈希时浏览器忽略它）、上报请求（connect-src https:）；仍带 sandbox（不透明源，读不到也发不出 Kumi 的 Cookie）。
 * 没有代码标签时照旧只认成品里那几段脚本的哈希。
 */
export function pageCsp(html: string, origin: string, relaxed = false): string {
  return [
    "default-src 'none'",
    relaxed ? `script-src 'unsafe-inline' 'unsafe-eval' https: ${origin}` : `script-src ${[...scriptHashes(html), origin].join(" ")}`,
    "style-src 'unsafe-inline' https:",
    `img-src 'self' ${origin} https: data: blob:`,
    `font-src 'self' ${origin} https: data:`,
    `media-src 'self' ${origin} https:`,
    relaxed ? `connect-src ${origin} https:` : `connect-src ${origin}`,
    `frame-src ${origin} https:`,
    "form-action https:",
    "base-uri 'none'",
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation",
  ].join("; ");
}

/** 线上的那一份（host = kumi、已发布、资产在）；没有时 null */
async function hostedRow(slug: string) {
  if (!SLUG_RE.test(slug)) return null;
  const row = await repo(LandingPages).findOneBy({ slug });
  if (!row || !row.publishedVersion || row.host !== "kumi") return null;
  const a = await repo(Assets).findOne({ where: { id: row.id }, select: { id: true, deletedAt: true } });
  if (!a || (a.deletedAt !== null && a.deletedAt !== undefined)) return null;
  return row;
}

/** 发到了客户域名的页面（已发布、资产在）：返回客户地址；否则 null */
async function movedUrl(slug: string): Promise<string | null> {
  if (!SLUG_RE.test(slug)) return null;
  const row = await repo(LandingPages).findOne({ where: { slug }, select: { id: true, publishedVersion: true, publishedUrl: true, domainId: true } });
  if (!row?.publishedVersion || !row.domainId || !row.publishedUrl) return null;
  const a = await repo(Assets).findOne({ where: { id: row.id }, select: { id: true, deletedAt: true } });
  if (!a || (a.deletedAt !== null && a.deletedAt !== undefined)) return null;
  return row.publishedUrl;
}

/** /s/<slug>/<suffix> → 客户地址 + suffix（带查询串）；不是发到客户域名的页面返回 false */
async function redirectIfMoved(req: IncomingMessage, res: ServerResponse, slug: string, suffix: string): Promise<boolean> {
  const url = await movedUrl(slug);
  if (!url) return false;
  const q = (req.url ?? "").indexOf("?");
  res.writeHead(301, { Location: `${url}${suffix}${q >= 0 ? (req.url ?? "").slice(q) : ""}`, "Cache-Control": "public, max-age=300", "X-Robots-Tag": "noindex" });
  res.end();
  return true;
}

function notFound(req: IncomingMessage, res: ServerResponse): void {
  const ui = requestLocale(req);
  const title = translate(ui, msg("找不到这个页面"));
  const text = translate(ui, msg("地址可能已失效，或者页面已经下线。"));
  res.writeHead(404, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  });
  res.end(
    req.method === "HEAD"
      ? undefined
      : `<!doctype html><html lang="${ui}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>` +
          `<style>${pageThemeCss()}body{margin:0;background:var(--canvas);color:var(--ink-2);font-family:system-ui,sans-serif}main{max-width:480px;margin:15vh auto;padding:0 20px;text-align:center}h1{font-size:20px;color:var(--ink)}</style></head>` +
          `<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></body></html>`,
  );
}

/** GET /s/:slug（不带斜杠）→ 301 /s/:slug/ */
export function handleHostedRedirect(req: IncomingMessage, res: ServerResponse, slug: string): void {
  const q = (req.url ?? "").indexOf("?");
  res.writeHead(301, { Location: `/s/${encodeURIComponent(slug)}/${q >= 0 ? (req.url ?? "").slice(q) : ""}`, "Cache-Control": "public, max-age=3600" });
  res.end();
}

/** GET /s/:slug/ */
export async function handleHostedPage(req: IncomingMessage, res: ServerResponse, slug: string): Promise<void> {
  const base = publicBaseUrl(req);
  const key = `${slug}\n${base}`;
  let hit = cached(key);
  if (!hit) {
    const row = await hostedRow(slug);
    if (!row && (await redirectIfMoved(req, res, slug, ""))) return;
    const v = row ? await repo(LandingPageVersions).findOneBy({ pageId: row.id, version: row.publishedVersion! }) : null;
    if (!row || !v) return notFound(req, res);
    // 版本里存下的成品原样出（读的时候从不重编）
    // 成品在对象存储里（按 sha 有进程内缓存）；这里另有按地址的托管缓存
    // 成品在存储里丢了（不该发生）：按找不到页面出 404，不是 500
    const compiled = v.compiledSha
      ? await getBlobText(v.workspaceId, v.compiledSha).catch((e) => {
          if (e instanceof BlobMissingError) return null;
          throw e;
        })
      : null;
    if (!compiled) return notFound(req, res);
    const snapshot = await versionSnapshot(v);
    const icons = v.icon32Sha && v.icon180Sha ? { s32: v.icon32Sha, s180: v.icon180Sha } : null;
    // 字体按版本行里记下的清单（发布时算好的子集）改写；老版本没记过就不改（发布时会算）
    const fonts = (await import("../fonts/publish.ts")).versionFonts(v) ?? [];
    // 代码标签（文件夹继承 + 页面自己的）按现在的设置在出页时注入：改了不用重新发布（改动经失效通道清掉这里的缓存）
    const code = await (await import("./code.ts")).effectiveCodeFor(row.workspaceId, row);
    const html = finalizeHtml(compiled, row.id, base, await (await import("../images/service.ts")).altsOf(row.workspaceId, row.id), { snapshot, pageUrl: kumiHostedUrl(base, row.slug), icons }, fonts, code.any ? code.parts : null);
    hit = { pageId: row.id, workspaceId: row.workspaceId, version: v.version, html, csp: pageCsp(html, new URL(base).origin, code.any), noIndex: !!snapshot?.seo.noIndex, icons, until: Date.now() + 60_000 };
    remember(key, hit);
  }
  // 可以被嵌进别的网站：去掉全站的 X-Frame-Options
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=60",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": hit.csp,
    // 关闭了收录：响应头也带上（与页面里的 robots meta 一致）
    ...(hit.noIndex ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
  });
  res.end(req.method === "HEAD" ? undefined : hit.html);
}

/** GET /s/:slug/favicon-32.png、/s/:slug/apple-touch-icon.png：线上那一版的网站图标两档 */
export async function handleHostedIcon(req: IncomingMessage, res: ServerResponse, slug: string, file: string): Promise<void> {
  const which = file === ICON_FILES.s32 ? "icon32Sha" : file === ICON_FILES.s180 ? "icon180Sha" : null;
  const row = which ? await hostedRow(slug) : null;
  if (which && !row && (await redirectIfMoved(req, res, slug, file))) return;
  const v = row ? await repo(LandingPageVersions).findOne({ where: { pageId: row.id, version: row.publishedVersion! }, select: { pageId: true, version: true, icon32Sha: true, icon180Sha: true } }) : null;
  const sha = v ? v[which!] : null;
  const bytes = sha ? await readStoredBytes({ workspaceId: row!.workspaceId } as Context, sha).catch(() => null) : null;
  if (!bytes) return notFound(req, res);
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": "image/png",
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

/** GET /s/:slug/img/:file */
export async function handleHostedImage(req: IncomingMessage, res: ServerResponse, slug: string, file: string): Promise<void> {
  const m = IMAGE_FILE_RE.exec(file);
  const row = m ? await hostedRow(slug) : null;
  if (m && !row && (await redirectIfMoved(req, res, slug, `img/${file}`))) return;
  const found = row ? await repo(ModuleMedia).findOne({ where: { workspaceId: row.workspaceId, ownerAssetId: row.id, sha256: m![1]! } }) : null;
  // 扩展名要和存下的类型一致，按存下的类型回
  const media = found && IMAGE_EXT[found.mime] === m![2] ? found : null;
  const bytes = media ? await readStoredBytes({ workspaceId: row!.workspaceId } as Context, media.sha256).catch(() => null) : null;
  if (!bytes) return notFound(req, res);
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": media!.mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

/**
 * GET /s/:slug/fonts/:file：线上那一版字体清单里的文件。页面跑在不透明源里（CSP sandbox），字体请求是跨源的 CORS 请求：带 Access-Control-Allow-Origin *
 * （字体是公开发布物，不带凭据）。地址带内容哈希，长缓存。
 */
export async function handleHostedFont(req: IncomingMessage, res: ServerResponse, slug: string, file: string): Promise<void> {
  const m = FONT_FILE_RE.exec(file);
  const row = m ? await hostedRow(slug) : null;
  if (m && !row && (await redirectIfMoved(req, res, slug, `fonts/${file}`))) return;
  const v = row ? await repo(LandingPageVersions).findOne({ where: { pageId: row.id, version: row.publishedVersion! }, select: { pageId: true, version: true, fonts: true } }) : null;
  const listed = v ? ((await import("../fonts/publish.ts")).versionFonts(v) ?? []).some((f) => f.file === file) : false;
  const bytes = listed ? await readStoredBytes({ workspaceId: row!.workspaceId } as Context, m![1]!).catch(() => null) : null;
  if (!bytes) return notFound(req, res);
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": FONT_MIME_OF_EXT[m![2]!]!,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

/** /s/ 下别的地址 */
export function handleHostedNotFound(req: IncomingMessage, res: ServerResponse): void {
  notFound(req, res);
}
