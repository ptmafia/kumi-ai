/**
 * 图片资产的接口（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3）：
 *   GET  /api/files/:assetId/<sha>.<ext>  图片正文。读权限 = 能看这张图片资产，或能看任一引用这份字节的资产（server/images/service.ts canReadImage）；
 *                                         sha 要是这张图当前或历史版本的、扩展名要和存下的类型一致；按存下的类型回、nosniff、长缓存（地址带内容哈希）。
 *   POST /api/images                      上传一张图成图片资产（编辑者以上）：图片原始字节、multipart（第一个文件）、{ dataUrl } 或 { url }（服务端下载）
 *                                         → StoredImage（同一用户同一张图复用已有的资产，reused: true）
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
import { IMAGE_MAX_BYTES, canReadImage, mimeOfImageSha, storeImage } from "./service.ts";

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

/** GET /api/files/:assetId/:file */
export async function sendImage(res: ServerResponse, ctx: Context, assetId: string, file: string): Promise<void> {
  const m = IMAGE_FILE_RE.exec(file);
  const gone = () => fail(404, "图片不存在");
  if (!m) gone();
  const row = await repo(Assets).findOne({ where: { id: assetId, workspaceId: ctx.workspaceId } });
  if (!row || row.kind !== "file") gone();
  const sha = m![1]!;
  const mime = await mimeOfImageSha(row!, sha);
  // 扩展名要和存下的类型一致（不按扩展名猜类型）；没权限与不存在一样回 404（不暴露存在性）
  if (!mime || IMAGE_EXT[mime] !== m![2] || !(await canReadImage(ctx, row!, sha))) gone();
  await assertBlobReadable(ctx.workspaceId, row!.id, sha);
  const bytes = await readStoredBytes(ctx, sha, msg("图片不存在"));
  res.writeHead(200, {
    "Content-Type": mime!,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(bytes);
}

export async function handleImagesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[0] === "files" && parts.length === 3 && (method === "GET" || method === "HEAD")) {
    let id = "", file = "";
    try {
      id = decodeURIComponent(parts[1]!);
      file = decodeURIComponent(parts[2]!);
    } catch {
      fail(404, "图片不存在");
    }
    await sendImage(res, ctx, id, file);
    return true;
  }
  if (parts[0] === "images" && parts.length === 1 && method === "POST") {
    if (ctx.role === "viewer") fail(403, "查看者不能上传图片");
    const body = await uploadOf(req, h.json);
    const out = "url" in body ? await storeImage(ctx, { url: body.url, origin: "paste" }) : await storeImage(ctx, { bytes: body.bytes, origin: "upload" });
    return h.send(res, out, out.reused ? 200 : 201), true;
  }
  return false;
}
