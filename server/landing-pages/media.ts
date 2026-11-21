/**
 * 落地页的图片（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「图片」；2026-11-19 起图片是 file 资产，
 * docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3，通用部分在 server/images/service.ts）。控制者裁定：主应用 CSP 不放宽。
 *
 * - 上传（POST /api/landing-pages/:id/media）：存成上传人的图片资产（≤ 10MB；png / jpeg / gif / webp / avif，SVG 不收）并登记「这份页面引用这张图」；
 *   地址是与页面无关的 /api/files/<图片资产>/<sha>.<ext>。
 * - 外链图片：保存草稿、应用 AI 改动时，**新出现的** https 图片（和改之前的草稿比）由服务端下载存成图片资产（origin url，归页面所有者，转 WebP），
 *   地址改写成图片资产地址。一次最多 40 张、总共最多约 6 秒（不拖住自动保存）；下载失败的地址 10 分钟内不再试。
 *   没下成的保持原样，页面检查里提醒（IMAGE_EXTERNAL）。
 * - 读：GET /api/files/:assetId/:file（server/images/api.ts）。
 */
import type { Context } from "../store";
import type { LandingPageMedia } from "../../shared/landing-pages/api.ts";
import type { ImageOrigin } from "../../shared/images.ts";
import { ExpiringMap } from "../rate-window.ts";
import { IMAGE_MAX_BYTES, fetchImageBytes, storeImage } from "../images/service.ts";
import { core } from "./core.ts";

export const MEDIA_MAX_BYTES = IMAGE_MAX_BYTES;
/** 一次保存 / 一笔 AI 改动最多下载几张外链图片（多的保持原样） */
const DOWNLOADS_PER_CALL = 40;
/** 一次保存 / 一笔 AI 改动下载外链图片的总时长上限 */
const DOWNLOAD_BUDGET_MS = 6_000;
/** 下载失败的地址多久内不再试 */
const FAILED_TTL_MS = 10 * 60_000;
const failed = new ExpiringMap<{ until: number }>((v) => v.until);

const mediaOf = (r: Awaited<ReturnType<typeof storeImage>>): LandingPageMedia => ({ url: r.url, sha: r.sha, mime: r.mime, bytes: r.bytes, assetId: r.assetId });

/** 存一张图成图片资产并登记到这份页面名下（来源默认是上传） */
export async function storeMedia(ctx: Context, pageId: string, bytes: Uint8Array, origin: ImageOrigin = "upload", name?: string): Promise<LandingPageMedia> {
  return mediaOf(await storeImage(ctx, { bytes, origin, ownerAssetId: pageId, ...(name ? { name } : {}) }));
}

/** 下载一张外链图片存进媒体库；失败（不是图片、太大、连不上、超时）返回 null 并记下 10 分钟内不再试 */
async function download(ctx: Context, pageId: string, url: string, timeoutMs: number): Promise<string | null> {
  const fkey = `${ctx.workspaceId}\n${url}`;
  if (failed.get(fkey)) return null;
  try {
    return (await storeMedia(ctx, pageId, await fetchImageBytes(url, timeoutMs), "url")).url;
  } catch {
    failed.set(fkey, { until: Date.now() + FAILED_TTL_MS });
    return null;
  }
}

/**
 * 编辑器里贴图片地址（POST …/media { url }）：先由服务端下载存成图片资产（粘贴人的，转 WebP），编辑器再插入图片资产地址（插入是一步撤销，之后不再改写）。
 * 只收 https；类型与大小规则同上传；连不上 / 不是图片 → 400 media_fetch_failed。
 */
export async function storeMediaFromUrl(ctx: Context, pageId: string, url: string): Promise<LandingPageMedia> {
  return mediaOf(await storeImage(ctx, { url, origin: "paste", ownerAssetId: pageId }));
}

/** 测试用：忘掉下载失败的地址 */
export function resetMediaFailures(): void {
  failed.clear();
}

const IMG_ATTRS = ["src", "srcset", "poster"];
const isHttps = (u: string) => /^https:\/\/[^\s]+$/i.test(u);

/** srcset / src 里的每个地址 */
const urlsOfAttr = (name: string, v: string) => (name === "srcset" ? v.split(",").map((c) => c.trim().split(/\s+/)[0] ?? "") : [v.trim()]).filter(isHttps);

function collect(root: ParentNode, into: Set<string>): void {
  for (const el of Array.from(root.querySelectorAll("img,source,video"))) for (const a of IMG_ATTRS) for (const u of urlsOfAttr(a, el.getAttribute(a) ?? "")) into.add(u);
}

/** 一份源里的外链图片地址 */
function urlsInSource(source: string | undefined): Set<string> {
  const out = new Set<string>();
  if (source && source.includes("https://")) collect(core.parse(source), out);
  return out;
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

/** 一组外链地址下载进媒体库：原地址 → 同源地址（失败的、超出时长预算的不在里面）。known 里的（改之前就在）不下 */
async function localizeUrls(ctx: Context, pageId: string, urls: Set<string>, known: Set<string>): Promise<Map<string, string>> {
  const list = [...urls].filter((u) => !known.has(u)).slice(0, DOWNLOADS_PER_CALL);
  const out = new Map<string, string>();
  const deadline = Date.now() + DOWNLOAD_BUDGET_MS;
  for (let i = 0; i < list.length; i += 4) {
    const left = deadline - Date.now();
    if (left < 500) break;
    await Promise.all(
      list.slice(i, i + 4).map(async (u) => {
        const local = await download(ctx, pageId, u, Math.min(5_000, left));
        if (local) out.set(u, local);
      }),
    );
  }
  return out;
}

/** 整份源里新出现的外链图片（previous 里没有的）存进媒体库并改写地址；没有可改的原样返回 */
export async function localizeSource(ctx: Context, pageId: string, source: string, previous?: string): Promise<{ source: string; changed: boolean }> {
  if (!source.includes("https://")) return { source, changed: false };
  const doc = core.parse(source);
  const urls = new Set<string>();
  collect(doc, urls);
  if (!urls.size) return { source, changed: false };
  const map = await localizeUrls(ctx, pageId, urls, urlsInSource(previous));
  if (!map.size || !rewrite(doc, map)) return { source, changed: false };
  return { source: core.serialize(doc), changed: true };
}

/** AI 改动里新出现的外链图片（insert / replace 的片段、set 的 text 与 src / srcset / poster 属性；current 里已有的不下）存进媒体库并改写地址 */
export async function localizeOps(ctx: Context, pageId: string, ops: unknown, current?: string): Promise<unknown> {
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
  const map = await localizeUrls(ctx, pageId, urls, urlsInSource(current));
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
