/**
 * 落地页的图片（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「图片」；控制者裁定：主应用 CSP 不放宽）。
 *
 * - 上传（POST /api/landing-pages/:id/media）：≤ 10MB；按文件头认 png / jpeg / gif / webp，svg 按文本认且拒收脚本、事件属性、可执行地址、
 *   foreignObject、实体声明。字节存 storeAssetBytes（内容寻址），module_media 记「这份页面用这张图」；地址是同源的 /api/landing-pages/:id/media/<sha>.<ext>。
 * - 外链图片：保存草稿、应用 AI 改动时，源里 / 改动里的 https 图片由服务端下载进媒体库（safeFetch：不连内网、不跟随跳转；只收图片、≤ 10MB），
 *   地址改写成同源地址。下载失败的保持原样，页面检查里提醒（IMAGE_EXTERNAL）。
 * - 读（GET …/media/:file）：登录且能查看这份页面；这张图要登记在这份页面名下。
 */
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { ModuleMedia } from "../db/entities.ts";
import { readStoredBytes, storeAssetBytes } from "../engine/assets.ts";
import { fail, now, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { MEDIA_EXT, MEDIA_FILE_RE, MEDIA_MIME, mediaUrlFor } from "../../shared/landing-pages/source.ts";
import type { LandingPageMedia } from "../../shared/landing-pages/api.ts";
import { core } from "./core.ts";

export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
/** 一次保存 / 一笔 AI 改动最多下载几张外链图片（多的保持原样） */
const DOWNLOADS_PER_CALL = 40;

/** 按文件头认图片类型；svg 按文本认。都不是返回 null */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  const head = Buffer.from(b.subarray(0, 2048)).toString("utf8").replace(/^﻿/, "").trimStart();
  // i18n-ignore：结构 · svg 文本的开头（xml 声明、注释、doctype 之后是 <svg）；没命中就不是 svg
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

// i18n-ignore：结构 · svg 里能执行代码或引外部文档的写法（标签、事件属性、可执行地址、实体声明）；命中就拒收，没命中照常收
const SVG_UNSAFE = /<script|<foreignObject|<iframe|<embed|<object|<!ENTITY|\son[a-z]+\s*=|(?:href|src)\s*=\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i;

export function assertSafeSvg(bytes: Uint8Array): void {
  if (SVG_UNSAFE.test(Buffer.from(bytes).toString("utf8"))) fail(400, "这张 SVG 里有脚本或事件，不能用在落地页上", undefined, { code: "svg_unsafe" });
}

/** 存一张图（已校验大小与类型）并登记到这份页面名下；同一张图只登记一次 */
export async function storeMedia(ctx: Context, pageId: string, bytes: Uint8Array): Promise<LandingPageMedia> {
  if (bytes.byteLength > MEDIA_MAX_BYTES) fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
  if (!bytes.byteLength) fail(400, "图片是空的", undefined, { code: "media_invalid" });
  const mime = sniffImage(bytes);
  if (!mime) fail(415, "只支持 PNG、JPEG、GIF、WebP、SVG 图片", undefined, { code: "media_type" });
  if (mime === "image/svg+xml") assertSafeSvg(bytes);
  const sha = await storeAssetBytes(ctx, bytes);
  const exists = await repo(ModuleMedia).exists({ where: { workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: sha } });
  if (!exists) await repo(ModuleMedia).insert({ id: `mm_${randomUUID()}`, workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: sha, mime: mime!, bytes: bytes.byteLength, createdAt: now() });
  return { url: mediaUrlFor(pageId, sha, MEDIA_EXT[mime!]!), sha, mime: mime!, bytes: bytes.byteLength };
}

/** { dataUrl } → 字节 */
export function bytesOfDataUrl(dataUrl: unknown): Uint8Array {
  const m = typeof dataUrl === "string" ? /^data:([\w.+/-]*)(;[\w=.+-]+)*;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl) : null;
  if (!m) fail(400, "图片格式不对", undefined, { code: "media_invalid" });
  if (m![3]!.length > Math.ceil((MEDIA_MAX_BYTES * 4) / 3) + 8) fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
  return new Uint8Array(Buffer.from(m![3]!, "base64"));
}

/** multipart/form-data 里的第一个文件 */
export function firstMultipartFile(body: Buffer, contentType: string): Uint8Array {
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!boundary) fail(400, "图片格式不对", undefined, { code: "media_invalid" });
  const sep = Buffer.from(`--${boundary![1] ?? boundary![2]}`);
  let at = body.indexOf(sep);
  while (at >= 0) {
    const headEnd = body.indexOf("\r\n\r\n", at);
    if (headEnd < 0) break;
    const head = body.subarray(at + sep.length, headEnd).toString("utf8");
    const next = body.indexOf(sep, headEnd);
    if (next < 0) break;
    if (/filename=/i.test(head)) return new Uint8Array(body.subarray(headEnd + 4, next - 2));
    at = next;
  }
  fail(400, "图片格式不对", undefined, { code: "media_invalid" });
}

/** 下载一张外链图片存进媒体库；失败（不是图片、太大、连不上、不安全的 svg）返回 null */
async function download(ctx: Context, pageId: string, url: string): Promise<string | null> {
  try {
    const { safeFetch } = await import("../network.ts");
    const res = await safeFetch(url, { timeoutMs: 15_000, headers: { accept: "image/*" } });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MEDIA_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return (await storeMedia(ctx, pageId, new Uint8Array(Buffer.concat(chunks)))).url;
  } catch {
    return null;
  }
}

const IMG_ATTRS = ["src", "srcset", "poster"];
const isHttps = (u: string) => /^https:\/\/[^\s]+$/i.test(u);

/** srcset / src 里的每个地址 */
const urlsOfAttr = (name: string, v: string) => (name === "srcset" ? v.split(",").map((c) => c.trim().split(/\s+/)[0] ?? "") : [v.trim()]).filter(isHttps);

function collect(root: ParentNode, into: Set<string>): void {
  for (const el of Array.from(root.querySelectorAll("img,source,video"))) for (const a of IMG_ATTRS) for (const u of urlsOfAttr(a, el.getAttribute(a) ?? "")) into.add(u);
}

function rewrite(root: ParentNode, map: Map<string, string>): boolean {
  let changed = false;
  for (const el of Array.from(root.querySelectorAll("img,source,video")))
    for (const a of IMG_ATTRS) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const next = a === "srcset" ? v.split(",").map((c) => c.trim().replace(/^(\S+)/, (u) => map.get(u) ?? u)).join(", ") : (map.get(v.trim()) ?? v);
      if (next !== v) {
        el.setAttribute(a, next);
        changed = true;
      }
    }
  return changed;
}

/** 一组外链地址下载进媒体库：原地址 → 同源地址（失败的不在里面） */
async function localizeUrls(ctx: Context, pageId: string, urls: Set<string>): Promise<Map<string, string>> {
  const list = [...urls].slice(0, DOWNLOADS_PER_CALL);
  const out = new Map<string, string>();
  for (let i = 0; i < list.length; i += 4)
    await Promise.all(
      list.slice(i, i + 4).map(async (u) => {
        const local = await download(ctx, pageId, u);
        if (local) out.set(u, local);
      }),
    );
  return out;
}

/** 整份源里的外链图片存进媒体库并改写地址；没有可改的原样返回 */
export async function localizeSource(ctx: Context, pageId: string, source: string): Promise<{ source: string; changed: boolean }> {
  if (!source.includes("https://")) return { source, changed: false };
  const doc = core.parse(source);
  const urls = new Set<string>();
  collect(doc, urls);
  if (!urls.size) return { source, changed: false };
  const map = await localizeUrls(ctx, pageId, urls);
  if (!map.size || !rewrite(doc, map)) return { source, changed: false };
  return { source: core.serialize(doc), changed: true };
}

/** AI 改动里的外链图片（insert / replace 的片段、set 的 text 与 src / srcset / poster 属性）存进媒体库并改写地址 */
export async function localizeOps(ctx: Context, pageId: string, ops: unknown): Promise<unknown> {
  if (!Array.isArray(ops) || !JSON.stringify(ops).includes("https://")) return ops;
  const scratch = core.parse("<!DOCTYPE html><html><head></head><body></body></html>");
  const urls = new Set<string>();
  const htmlOf = (o: Record<string, unknown>) => (o.op === "insert" || o.op === "replace" ? o.html : o.op === "set" ? o.text : undefined);
  for (const o of ops) {
    if (!o || typeof o !== "object") continue;
    const r = o as Record<string, unknown>;
    const html = htmlOf(r);
    if (typeof html === "string" && html.includes("https://")) collect(core.parseFragment(scratch, html), urls);
    if (r.op === "set" && r.attrs && typeof r.attrs === "object") for (const a of IMG_ATTRS) for (const u of urlsOfAttr(a, String((r.attrs as Record<string, unknown>)[a] ?? ""))) urls.add(u);
  }
  if (!urls.size) return ops;
  const map = await localizeUrls(ctx, pageId, urls);
  if (!map.size) return ops;
  return ops.map((o) => {
    if (!o || typeof o !== "object") return o;
    const r = { ...(o as Record<string, unknown>) };
    const html = htmlOf(r);
    if (typeof html === "string" && html.includes("https://")) {
      const frag = core.parseFragment(scratch, html);
      if (rewrite(frag, map)) r[r.op === "set" ? "text" : "html"] = core.serialize(frag);
    }
    if (r.op === "set" && r.attrs && typeof r.attrs === "object") {
      const attrs = { ...(r.attrs as Record<string, unknown>) };
      for (const a of IMG_ATTRS) {
        const v = attrs[a];
        if (typeof v !== "string") continue;
        attrs[a] = a === "srcset" ? v.split(",").map((c) => c.trim().replace(/^(\S+)/, (u) => map.get(u) ?? u)).join(", ") : (map.get(v.trim()) ?? v);
      }
      r.attrs = attrs;
    }
    return r;
  });
}

/** GET …/media/:file：这份页面名下的图（调用方已按资产权限取过页面） */
export async function sendMedia(res: ServerResponse, ctx: Context, pageId: string, file: string): Promise<void> {
  const m = MEDIA_FILE_RE.exec(file);
  if (!m) fail(404, "图片不存在");
  const row = await repo(ModuleMedia).findOne({ where: { workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: m![1]! } });
  if (!row) fail(404, "图片不存在");
  const bytes = await readStoredBytes(ctx, row!.sha256, msg("图片不存在"));
  res.writeHead(200, {
    "Content-Type": MEDIA_MIME[m![2]!] ?? row!.mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(bytes);
}
