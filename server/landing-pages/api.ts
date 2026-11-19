// 落地页的管理接口（契约见 shared/landing-pages/api.ts 文件头）。登录或 API Key + 工作空间；读按资产权限，写 = 编辑者以上。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { createPage, getPage, listPages, listVersions, loadPage, restoreVersion, saveDraft, saveVersion, updateSettings, versionHtml } from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const DRAFT_MAX = 3 * 1024 * 1024;
const MEDIA_BODY_MAX = 15 * 1024 * 1024;

async function rawBody(req: IncomingMessage, max: number): Promise<Buffer> {
  if (Number(req.headers["content-length"]) > max) fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, "图片不能超过 10MB", undefined, { code: "media_too_large" });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const versionParam = (s: string | null): number | null => {
  if (s === null || s === "") return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) fail(400, "版本号不对", undefined, { code: "invalid_version" });
  return n;
};

export async function handleLandingPagesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const base = publicBaseUrl(req);
  const ui = requestLocale(req);
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  if (parts.length === 1 && method === "GET") return send(res, { pages: await listPages(ctx) }), true;
  if (parts.length === 1 && method === "POST") {
    const b = parse(z.object({ name: z.string().max(200), source: z.string().max(DRAFT_MAX).optional(), lang: z.string().max(20).optional() }).strict(), await json(req, DRAFT_MAX + 4096));
    const r = await createPage(ctx, b, ui);
    return send(res, await getPage(ctx, r.id, base)), true;
  }
  if (!parts[1]) return false;
  const id = decodeURIComponent(parts[1]);
  const sub = parts[2];
  if (parts.length === 2 && method === "GET") return send(res, await getPage(ctx, id, base)), true;
  if (parts.length === 3 && sub === "draft" && method === "PUT") {
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), source: z.string().max(DRAFT_MAX) }).strict(), await json(req, DRAFT_MAX + 4096));
    return send(res, await saveDraft(ctx, id, b.baseRev, b.source, ui)), true;
  }
  if (parts.length === 3 && sub === "settings" && method === "PUT") {
    const b = parse(z.object({ settings: z.object({ goal: z.string().max(200), previewFrames: z.array(z.number().int()).max(6) }).partial().strict() }).strict(), await json(req, 8 * 1024));
    await updateSettings(ctx, id, b.settings);
    return send(res, await getPage(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "versions" && method === "POST") {
    const b = parse(z.object({ note: z.string().max(500).optional() }).strict(), (await json(req, 8 * 1024)) ?? {});
    return send(res, await saveVersion(ctx, id, b.note ?? null)), true;
  }
  if (parts.length === 3 && sub === "versions" && method === "GET") return send(res, { versions: await listVersions(ctx, id) }), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "html" && method === "GET") return send(res, await versionHtml(ctx, id, Number(parts[3]))), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "restore" && method === "POST") return send(res, await restoreVersion(ctx, id, Number(parts[3]), ui)), true;
  if (parts.length === 3 && sub === "check" && method === "GET") return send(res, await (await import("./service.ts")).checkPage(ctx, id, ui)), true;
  if (parts.length === 3 && sub === "publish" && method === "POST") {
    const b = parse(z.object({ version: z.number().int().positive().optional(), note: z.string().max(500).optional() }).strict(), (await json(req, 8 * 1024)) ?? {});
    return send(res, await (await import("./publish.ts")).publishPage(ctx, id, b, ui)), true;
  }
  if (parts.length === 3 && sub === "unpublish" && method === "POST") {
    await (await import("./publish.ts")).unpublishPage(ctx, id, ui);
    return send(res, await getPage(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "address" && method === "POST") {
    const b = parse(z.object({ slug: z.string().max(60) }).strict(), await json(req, 1024));
    await (await import("./publish.ts")).changeAddress(ctx, id, b.slug, ui);
    return send(res, await getPage(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "media" && method === "POST") {
    const { row } = await loadPage(ctx, id, "edit");
    const M = await import("./media.ts");
    const type = String(req.headers["content-type"] ?? "").toLowerCase();
    let bytes: Uint8Array;
    if (type.startsWith("application/json")) bytes = M.bytesOfDataUrl(parse(z.object({ dataUrl: z.string() }).strict(), await json(req, MEDIA_BODY_MAX)).dataUrl);
    else if (type.startsWith("multipart/form-data")) bytes = M.firstMultipartFile(await rawBody(req, MEDIA_BODY_MAX), String(req.headers["content-type"]));
    else bytes = new Uint8Array(await rawBody(req, M.MEDIA_MAX_BYTES));
    return send(res, await M.storeMedia(ctx, row.id, bytes), 201), true;
  }
  if (parts.length === 4 && sub === "media" && method === "GET") {
    const { row } = await loadPage(ctx, id);
    await (await import("./media.ts")).sendMedia(res, ctx, row.id, decodeURIComponent(parts[3]!));
    return true;
  }
  if (parts.length === 3 && sub === "zip" && method === "GET") {
    const E = await import("./exports.ts");
    const z2 = await E.zipOf(ctx, id, versionParam(query.get("version")));
    E.sendDownload(res, z2.bytes, "application/zip", z2.name, "zip");
    return true;
  }
  if (parts.length === 3 && sub === "copy-to-assets" && method === "POST") return send(res, await (await import("./exports.ts")).copyToAssets(ctx, id, versionParam(query.get("version")))), true;
  if (parts.length === 3 && sub === "stats" && method === "GET") return send(res, await (await import("./exports.ts")).pageStats(ctx, id, { from: query.get("from"), to: query.get("to") })), true;
  return false;
}
