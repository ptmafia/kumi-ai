/**
 * 字体资产的接口（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「字体」，存法见 server/fonts/service.ts）：
 *   POST /api/fonts?name=&family=&weight=&style=   上传一个字体文件（编辑者以上；正文是字体原始字节，≤ 20MB）→ StoredFont（同一个人同一份字节复用，reused: true）
 *                                                  family / weight / style 是上传对话框里用户确认（或改过）的元信息，不给按文件里解析的
 *   GET  /api/fonts                                调用人看得到的字体资产（字体选择器的「字体库」）
 *   正文读取与图片同一个接口：GET /api/files/:assetId/<sha>.<woff2|woff|ttf|otf>
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { fail, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { FONT_MAX_BYTES } from "../../shared/fonts/sfnt.ts";
import { listFonts, storeFont } from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void };

async function body(req: IncomingMessage): Promise<Uint8Array> {
  const tooLarge = () => fail(413, "字体文件不能超过 20MB", undefined, { code: "font_too_large" });
  if (Number(req.headers["content-length"]) > FONT_MAX_BYTES) tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > FONT_MAX_BYTES) tooLarge();
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function handleFontsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[0] !== "fonts" || parts.length !== 1) return false;
  const url = new URL(req.url ?? "/", "http://localhost");
  if (method === "GET") return h.send(res, { items: await listFonts(ctx, publicBaseUrl(req)) }), true;
  if (method === "POST") {
    if (ctx.role === "viewer") fail(403, "查看者不能上传字体");
    const weight = url.searchParams.get("weight");
    const style = url.searchParams.get("style");
    const out = await storeFont(ctx, {
      bytes: await body(req),
      name: (url.searchParams.get("name") ?? "").slice(0, 200) || undefined,
      override: {
        ...(url.searchParams.get("family") ? { family: url.searchParams.get("family")!.slice(0, 200) } : {}),
        ...(weight ? { weight: Number(weight) } : {}),
        ...(style === "italic" || style === "normal" ? { style } : {}),
      },
      base: publicBaseUrl(req),
    });
    return h.send(res, out, out.reused ? 200 : 201), true;
  }
  return false;
}
