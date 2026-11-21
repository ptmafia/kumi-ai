/**
 * 图片资产的接口（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3）：
 *   GET  /api/files/:assetId/<sha>.<ext>  图片正文（字体文件同一个接口：<sha>.<woff2|woff|ttf|otf>，server/fonts/service.ts）。读权限 = 能看这张图片资产，或能看任一引用这份字节的资产（server/images/service.ts canReadImage）；
 *                                         sha 要是这张图当前或历史版本的、扩展名要和存下的类型一致；按存下的类型回、nosniff、长缓存（地址带内容哈希）。
 *   POST /api/images                      上传一张图成图片资产（编辑者以上）：图片原始字节、multipart（第一个文件）、{ dataUrl } 或 { url }（服务端下载）
 *                                         → StoredImage（同一用户同一张图复用已有的资产，reused: true）。?name= 原文件名、?originalBytes= 浏览器压缩前的大小
 *   资产库「图片」视图（server/images/library.ts）：
 *   GET   /api/images?scope=&q=&source=&usedBy=&cursor=&limit=&sort=   一页图片（第一页带各来源的数量）
 *   GET   /api/images/groups?scope=&q=&source=                         按引用分组
 *   GET   /api/images/:id                                              详情 + 每处引用的状态
 *   PATCH /api/images/:id { alt?, tags? }                              改替代文字、标签
 *   POST  /api/images/:id/replace { with, dryRun? }                    整体替换（dryRun 只回影响清单）
 *   POST  /api/images/replace/undo { items: [{ id, rev }] }            撤回整体替换
 *   出图（server/images/generate.ts，设计 §6）：
 *   GET   /api/images/generate                                         { available }：调用人有没有能出图的模型连接
 *   POST  /api/images/generate { prompt, count, aspect, reference?, products?, style?, designSpecId?, ownerAssetId? }  发起，202 + 任务
 *   GET   /api/images/generate/:taskId                                 任务状态（每格 pending / done / failed；只给发起人）
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { repo } from "../db/data-source.ts";
import { Assets } from "../db/entities.ts";
import { readStoredBytes } from "../engine/assets.ts";
import { assertBlobReadable } from "../assets/blobs.ts";
import { fail, parse, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { IMAGE_EXT, IMAGE_FILE_RE } from "../../shared/images.ts";
import { FONT_EXT_OF_MIME, FONT_FILE_RE } from "../../shared/fonts/files.ts";
import { mimeOfFontSha } from "../fonts/service.ts";
import { IMAGE_MAX_BYTES, canReadImage, mimeOfImageSha, storeImage } from "./service.ts";
import { requestLocale } from "../locale.ts";
import { authorize } from "../store";
import { IMAGE_SOURCES, type ImageSource } from "../../shared/images.ts";
import { LIST_SORTS, type ListSort } from "../assets/query.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const BODY_MAX = 15 * 1024 * 1024;
const tooLarge = () => fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });

export async function rawBody(req: IncomingMessage, max: number): Promise<Buffer> {
  if (Number(req.headers["content-length"]) > max) tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) tooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** { dataUrl } → 字节 */
export function bytesOfDataUrl(dataUrl: unknown): Uint8Array {
  const m = typeof dataUrl === "string" ? /^data:([\w.+/-]*)(;[\w=.+-]+)*;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl) : null;
  if (!m) fail(400, "图片格式不对", undefined, { code: "media_invalid" });
  if (m![3]!.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 8) tooLarge();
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

/** 上传请求的正文：原始字节 / multipart / { dataUrl } / { url }（url 由调用方交给服务端下载） */
export async function uploadOf(req: IncomingMessage, json: Helpers["json"]): Promise<{ bytes: Uint8Array } | { url: string }> {
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (type.startsWith("application/json")) {
    const b = parse(z.union([z.object({ dataUrl: z.string() }).strict(), z.object({ url: z.string().max(2048) }).strict()]), await json(req, BODY_MAX));
    return "url" in b ? { url: b.url } : { bytes: bytesOfDataUrl(b.dataUrl) };
  }
  if (type.startsWith("multipart/form-data")) return { bytes: firstMultipartFile(await rawBody(req, BODY_MAX), String(req.headers["content-type"])) };
  return { bytes: new Uint8Array(await rawBody(req, IMAGE_MAX_BYTES)) };
}

/** GET /api/files/:assetId/:file：图片，或字体文件（字体资产与图片同一套读权限，server/fonts/service.ts） */
export async function sendImage(res: ServerResponse, ctx: Context, assetId: string, file: string): Promise<void> {
  const fm = FONT_FILE_RE.exec(file);
  const m = fm ?? IMAGE_FILE_RE.exec(file);
  const gone = () => (fm ? fail(404, "字体不存在") : fail(404, "图片不存在"));
  if (!m) gone();
  const row = await repo(Assets).findOne({ where: { id: assetId, workspaceId: ctx.workspaceId } });
  if (!row || row.kind !== "file") gone();
  const sha = m![1]!;
  const mime = fm ? await mimeOfFontSha(row!, sha) : await mimeOfImageSha(row!, sha);
  // 扩展名要和存下的类型一致（不按扩展名猜类型）；没权限与不存在一样回 404（不暴露存在性）
  if (!mime || (fm ? FONT_EXT_OF_MIME[mime] : IMAGE_EXT[mime]) !== m![2] || !(await canReadImage(ctx, row!, sha))) gone();
  await assertBlobReadable(ctx.workspaceId, row!.id, sha);
  const bytes = await readStoredBytes(ctx, sha, fm ? msg("字体不存在") : msg("图片不存在"));
  res.writeHead(200, {
    "Content-Type": mime!,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(bytes);
}

/**
 * <img> 取图带不了 x-workspace-id：登录用户属于多个工作空间时，按图片资产所在的工作空间认（要是那里的成员）；
 * API Key 不切换。不是成员 / 不存在都当没有（404）
 */
async function contextForFile(ctx: Context, assetId: string): Promise<Context> {
  if (ctx.apiKeyId || !ctx.userId || ctx.system) return ctx;
  const row = await repo(Assets).findOne({ where: { id: assetId }, select: { id: true, workspaceId: true } });
  if (!row || row.workspaceId === ctx.workspaceId) return ctx;
  try {
    return await authorize(ctx.userId, row.workspaceId);
  } catch {
    return ctx;
  }
}

const listInput = (url: URL) => {
  const scope = url.searchParams.get("scope");
  const source = url.searchParams.get("source");
  const sort = url.searchParams.get("sort");
  return {
    scope: (["all", "mine", "shared", "trash"].includes(scope ?? "") ? scope : "all") as "all" | "mine" | "shared" | "trash",
    q: (url.searchParams.get("q") ?? "").slice(0, 200),
    source: ((IMAGE_SOURCES as readonly string[]).includes(source ?? "") ? source : "all") as ImageSource,
    sort: ((LIST_SORTS as readonly string[]).includes(sort ?? "") ? sort : "updated") as ListSort,
    ...(url.searchParams.get("usedBy") ? { usedBy: url.searchParams.get("usedBy")!.slice(0, 80) } : {}),
    cursor: url.searchParams.get("cursor"),
    limit: Number(url.searchParams.get("limit")) || 60,
  };
};

export async function handleImagesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[0] === "files" && parts.length === 3 && (method === "GET" || method === "HEAD")) {
    let id = "", file = "";
    try {
      id = decodeURIComponent(parts[1]!);
      file = decodeURIComponent(parts[2]!);
    } catch {
      fail(404, "图片不存在");
    }
    await sendImage(res, await contextForFile(ctx, id), id, file);
    return true;
  }
  if (parts[0] !== "images") return false;
  const url = new URL(req.url ?? "/", "http://localhost");
  const L = () => import("./library.ts");
  if (parts.length === 1 && method === "POST") {
    if (ctx.role === "viewer") fail(403, "查看者不能上传图片");
    const body = await uploadOf(req, h.json);
    const name = (url.searchParams.get("name") ?? "").slice(0, 200) || undefined;
    const originalBytes = Number(url.searchParams.get("originalBytes")) || undefined;
    const out = "url" in body ? await storeImage(ctx, { url: body.url, origin: "paste" }) : await storeImage(ctx, { bytes: body.bytes, origin: "upload", ...(name ? { name } : {}), ...(originalBytes ? { originalBytes } : {}) });
    return h.send(res, out, out.reused ? 200 : 201), true;
  }
  if (parts.length === 1 && method === "GET") return h.send(res, await (await L()).listImages(ctx, listInput(url))), true;
  // 出图（server/images/generate.ts）：能力、发起（后台任务，202）、任务状态
  if (parts[1] === "generate") {
    const G = await import("./generate.ts");
    if (parts.length === 2 && method === "GET") return h.send(res, await G.imageGenCapability(ctx)), true;
    if (parts.length === 2 && method === "POST") return h.send(res, await G.startImageGen(ctx, parse(G.generateInput, await h.json(req, 64 * 1024)), requestLocale(req)), 202), true;
    if (parts.length === 3 && method === "GET") return h.send(res, await G.imageGenState(ctx, decodeURIComponent(parts[2]!).slice(0, 80), requestLocale(req))), true;
    return false;
  }
  if (parts.length === 2 && parts[1] === "groups" && method === "GET") return h.send(res, await (await L()).imageGroups(ctx, listInput(url))), true;
  if (parts.length === 3 && parts[1] === "replace" && parts[2] === "undo" && method === "POST") {
    const b = parse(z.object({ items: z.array(z.object({ id: z.string().min(1).max(80), rev: z.number().int().positive() })).min(1).max(200) }), await h.json(req, 64 * 1024));
    return h.send(res, await (await L()).undoReplace(ctx, b.items, requestLocale(req))), true;
  }
  const id = parts[1] ?? "";
  if (parts.length === 2 && method === "GET") return h.send(res, await (await L()).imageDetail(ctx, id)), true;
  if (parts.length === 2 && method === "PATCH") {
    const b = parse(z.object({ alt: z.string().max(1000).optional(), tags: z.array(z.string().max(100)).max(50).optional() }).strict(), await h.json(req, 64 * 1024));
    return h.send(res, await (await L()).updateImage(ctx, id, b)), true;
  }
  if (parts.length === 3 && parts[2] === "replace" && method === "POST") {
    const b = parse(z.object({ with: z.string().min(1).max(80), dryRun: z.boolean().optional() }).strict(), await h.json(req, 16 * 1024));
    return h.send(res, await (await L()).replaceImage(ctx, id, b.with, { dryRun: b.dryRun, ui: requestLocale(req) })), true;
  }
  return false;
}
