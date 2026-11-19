// 落地页的管理接口（契约见 shared/landing-pages/api.ts 文件头）。登录或 API Key + 工作空间；读按资产权限，写 = 编辑者以上。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { log } from "../log";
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
  if (parts.length === 2 && method === "GET") {
    const page = await getPage(ctx, id, base);
    // 类型在页面发布之后才进本体时：打开这页就在后台补写「落地页」对象与每日数据（失败只记日志，不挡读取）
    if (page.status === "published")
      void import("./ontology.ts")
        .then((O) => O.catchUpOntology(ctx.workspaceId, page.id, ctx))
        .catch((e) => log.warn("[landing-pages] 补写本体失败", { err: e instanceof Error ? e.message : String(e) }));
    return send(res, page), true;
  }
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
    if (type.startsWith("application/json")) {
      const b = parse(z.union([z.object({ dataUrl: z.string() }).strict(), z.object({ url: z.string().max(2048) }).strict()]), await json(req, MEDIA_BODY_MAX));
      if ("url" in b) return send(res, await M.storeMediaFromUrl(ctx, row.id, b.url), 201), true;
      bytes = M.bytesOfDataUrl(b.dataUrl);
    }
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
  if (parts.length === 3 && sub === "components" && method === "GET") {
    // 编辑器的库组件目录（R1 onLibraryComponentsNeeded → R2 provideLibraryComponents）：按调用者可见性，取不到的记进 missing
    await loadPage(ctx, id);
    const ids = (query.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
    return send(res, await (await import("./components.ts")).catalogFor(ctx, ids)), true;
  }
  if (parts.length === 3 && sub === "stats" && method === "GET") return send(res, await (await import("./exports.ts")).pageStats(ctx, id, { from: query.get("from"), to: query.get("to"), days: query.has("days") ? Number(query.get("days")) : null })), true;
  return false;
}

const componentBody = z
  .object({ name: z.string().max(120), html: z.string().max(220 * 1024), css: z.string().max(220 * 1024).optional(), js: z.string().max(220 * 1024).optional(), settings: z.array(z.unknown()).max(50).optional(), defaultSettings: z.record(z.string(), z.unknown()).optional() })
  .strict();

/**
 * 落地页组件（资产 lp_component，设计 §16；server/landing-pages/components.ts）：
 *   GET /api/lp-components?q=   → { components }（看得到的，按名字 / 说明搜）
 *   POST /api/lp-components     { name, html, css?, js?, settings?, defaultSettings? } → { id }
 *   GET /api/lp-components/:id  → 组件详情（含 usedBy：用到它的、你看得到的落地页）
 *   PUT /api/lp-components/:id  同 POST 的正文 → { id, version? }（改 = 新版本）
 */
export async function handleLpComponentsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const C = await import("./components.ts");
  if (parts.length === 1 && method === "GET") return send(res, { components: await C.listComponents(ctx, new URL(req.url || "/", "http://localhost").searchParams.get("q")) }), true;
  if (parts.length === 1 && method === "POST") return send(res, await C.saveComponent(ctx, parse(componentBody, await json(req, 800 * 1024)))), true;
  if (parts.length !== 2) return false;
  const id = decodeURIComponent(parts[1]!);
  if (method === "GET") return send(res, await C.getComponent(ctx, id)), true;
  if (method === "PUT") return send(res, await C.saveComponent(ctx, { ...parse(componentBody, await json(req, 800 * 1024)), id })), true;
  return false;
}
