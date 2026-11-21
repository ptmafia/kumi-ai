// 设计规范的接口（契约见 shared/design-spec/api.ts 文件头）。登录或 API Key + 工作空间；读按资产权限，写 = 编辑者以上。
// 删除、分享、移动、重命名、版本列表走通用资产接口（DELETE /api/assets/:id、GET /api/resources/:id/versions …）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { createSpec, getSpec, latestSpecId, listSpecs, restoreSpec, saveSpec, startParse } from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const createBody = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("blank"), name: z.string().max(200).optional(), parentId: z.string().max(80).nullable().optional() }).strict(),
  z.object({ mode: z.literal("url"), url: z.string().min(1).max(600), name: z.string().max(200).optional(), parentId: z.string().max(80).nullable().optional() }).strict(),
  z
    .object({
      mode: z.literal("file"),
      fileName: z.string().min(1).max(200),
      // 浏览器端从 PDF 抽出的文字（src/features/design-spec/pdf.ts）；图片手册没有
      text: z.string().max(200_000).optional(),
      imageAssetIds: z.array(z.string().max(80)).max(6),
      name: z.string().max(200).optional(),
      parentId: z.string().max(80).nullable().optional(),
    })
    .strict(),
]);

export async function handleDesignSpecsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const ui = requestLocale(req);
  if (parts.length === 1 && method === "GET") {
    const specs = await listSpecs(ctx);
    return send(res, { specs, latestId: await latestSpecId(ctx) }), true;
  }
  if (parts.length === 1 && method === "POST") {
    const b = parse(createBody, await json(req, 260 * 1024));
    return send(res, await createSpec(ctx, b, ui), 201), true;
  }
  if (!parts[1]) return false;
  const id = decodeURIComponent(parts[1]);
  if (parts.length === 2 && method === "GET") return send(res, await getSpec(ctx, id, ui)), true;
  if (parts.length === 2 && method === "PUT") {
    const b = parse(z.object({ name: z.string().max(200), data: z.record(z.string(), z.unknown()), expectedVersion: z.number().int().nonnegative() }).strict(), await json(req, 64 * 1024));
    return send(res, await saveSpec(ctx, id, b, ui)), true;
  }
  if (parts.length === 3 && parts[2] === "parse" && method === "POST") {
    const b = parse(z.object({ url: z.string().min(1).max(600).optional() }).strict(), await json(req, 4096));
    return send(res, await startParse(ctx, id, b, ui), 202), true;
  }
  if (parts.length === 3 && parts[2] === "restore" && method === "POST") {
    const b = parse(z.object({ version: z.number().int().min(1), expectedVersion: z.number().int().nonnegative() }).strict(), await json(req, 4096));
    return send(res, await restoreSpec(ctx, id, b.version, b.expectedVersion, ui)), true;
  }
  return false;
}
