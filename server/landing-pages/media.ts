/**
 * 落地页的图片（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「图片」；控制者裁定：主应用 CSP 不放宽）。
 *
 * - 上传（POST /api/landing-pages/:id/media）：≤ 10MB；按文件头认 png / jpeg / gif / webp。SVG 一律不收（能带脚本，靠黑名单过滤不可靠）。
 *   字节存 storeAssetBytes（内容寻址），module_media 记「这份页面用这张图」；地址是同源的 /api/landing-pages/:id/media/<sha>.<ext>。
 * - 外链图片：保存草稿、应用 AI 改动时，**新出现的** https 图片（和改之前的草稿比）由服务端下载进媒体库（safeFetch：不连内网、不跟随跳转；
 *   只收上面四种图片、≤ 10MB），地址改写成同源地址。一次最多 40 张、总共最多约 6 秒（不拖住自动保存）；下载失败的地址 10 分钟内不再试。
 *   没下成的保持原样，页面检查里提醒（IMAGE_EXTERNAL）。
 * - 读（GET …/media/:file）：登录且能查看这份页面；这张图要登记在这份页面名下，扩展名要和存下的类型一致，按存下的类型回。
 */
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { ModuleMedia } from "../db/entities.ts";
import { readStoredBytes, storeAssetBytes } from "../engine/assets.ts";
import { fail, now, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { MEDIA_EXT, MEDIA_FILE_RE, mediaUrlFor } from "../../shared/landing-pages/source.ts";
import type { LandingPageMedia } from "../../shared/landing-pages/api.ts";
import { ExpiringMap } from "../rate-window.ts";
import { core } from "./core.ts";

export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
/** 一次保存 / 一笔 AI 改动最多下载几张外链图片（多的保持原样） */
const DOWNLOADS_PER_CALL = 40;
/** 一次保存 / 一笔 AI 改动下载外链图片的总时长上限 */
const DOWNLOAD_BUDGET_MS = 6_000;
/** 下载失败的地址多久内不再试 */
const FAILED_TTL_MS = 10 * 60_000;
const failed = new ExpiringMap<{ until: number }>((v) => v.until);

/** 按文件头认图片类型（png / jpeg / gif / webp）；都不是返回 null */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

/** 按键串行执行（同一进程内）：前一个跑完再跑下一个，跑完的键自动清掉 */
const registering = new Map<string, Promise<void>>();
async function registerOnce(key: string, fn: () => Promise<void>): Promise<void> {
  const prev = registering.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  registering.set(key, next);
  try {
    await next;
  } finally {
    if (registering.get(key) === next) registering.delete(key);
  }
}

/** 存一张图（已校验大小与类型）并登记到这份页面名下；同一张图只登记一次 */
export async function storeMedia(ctx: Context, pageId: string, bytes: Uint8Array): Promise<LandingPageMedia> {
  if (bytes.byteLength > MEDIA_MAX_BYTES) fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
  if (!bytes.byteLength) fail(400, "图片是空的", undefined, { code: "media_invalid" });
  const mime = sniffImage(bytes);
  if (!mime) fail(415, "只支持 PNG、JPEG、GIF、WebP 图片", undefined, { code: "media_type" });
  const sha = await storeAssetBytes(ctx, bytes);
  // 同一份页面的同一张图并发存（Figma 一次导出多张、多进程部署）：(ownerAssetId, sha256) 唯一索引兜底，冲突时忽略；
  // 进程内再按 (页面, sha) 串行，省掉同一进程里注定冲突的插入
  await registerOnce(`${ctx.workspaceId}\n${pageId}\n${sha}`, async () => {
    const exists = await repo(ModuleMedia).exists({ where: { workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: sha } });
    if (exists) return;
    await repo(ModuleMedia)
      .createQueryBuilder()
      .insert()
      .values({ id: `mm_${randomUUID()}`, workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: sha, mime: mime!, bytes: bytes.byteLength, createdAt: now() })
      .orIgnore()
      .execute();
    // 别的进程抢先登记了：确认那一行在（唯一索引保证只有一行）
    if (!(await repo(ModuleMedia).exists({ where: { ownerAssetId: pageId, sha256: sha } }))) fail(500, "图片登记失败，请重试");
  });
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

/** 取一张外链图片的字节（只走 safeFetch：不连内网；超过 10MB 中止）；失败抛出 */
async function fetchImageBytes(url: string, timeoutMs: number): Promise<Uint8Array> {
  const { safeFetch } = await import("../network.ts");
  const res = await safeFetch(url, { timeoutMs, headers: { accept: "image/png,image/jpeg,image/gif,image/webp" } });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${res.status}`);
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
      fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** 下载一张外链图片存进媒体库；失败（不是图片、太大、连不上、超时）返回 null 并记下 10 分钟内不再试 */
async function download(ctx: Context, pageId: string, url: string, timeoutMs: number): Promise<string | null> {
  const fkey = `${ctx.workspaceId}\n${url}`;
  if (failed.get(fkey)) return null;
  try {
    return (await storeMedia(ctx, pageId, await fetchImageBytes(url, timeoutMs))).url;
  } catch {
    failed.set(fkey, { until: Date.now() + FAILED_TTL_MS });
    return null;
  }
}

/**
 * 编辑器里贴图片地址（POST …/media { url }）：先由服务端下载存进媒体库，编辑器再插入同源地址（插入是一步撤销，之后不再改写）。
 * 只收 https；类型与大小规则同上传（png / jpeg / gif / webp、≤ 10MB、SVG 不收）；连不上 / 不是图片 → 400 media_fetch_failed。
 */
export async function storeMediaFromUrl(ctx: Context, pageId: string, url: string): Promise<LandingPageMedia> {
  if (!isHttps(url)) fail(400, "图片地址要以 https:// 开头", undefined, { code: "media_invalid" });
  let bytes: Uint8Array;
  try {
    bytes = await fetchImageBytes(url, 8_000);
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    fail(400, "没能取到这张图片，换个地址或者下载后上传", undefined, { code: "media_fetch_failed" });
  }
  return storeMedia(ctx, pageId, bytes!);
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

/** GET …/media/:file：这份页面名下的图（调用方已按资产权限取过页面） */
export async function sendMedia(res: ServerResponse, ctx: Context, pageId: string, file: string): Promise<void> {
  const m = MEDIA_FILE_RE.exec(file);
  if (!m) fail(404, "图片不存在");
  const row = await repo(ModuleMedia).findOne({ where: { workspaceId: ctx.workspaceId, ownerAssetId: pageId, sha256: m![1]! } });
  // 扩展名要和存下的类型一致（不按扩展名猜类型）
  if (!row || MEDIA_EXT[row.mime] !== m![2]) fail(404, "图片不存在");
  const bytes = await readStoredBytes(ctx, row!.sha256, msg("图片不存在"));
  res.writeHead(200, {
    "Content-Type": row!.mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(bytes);
}
