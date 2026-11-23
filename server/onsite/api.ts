// 站内触达的管理接口（契约见 shared/onsite/api.ts 文件头；计划 2026-11-22-ptengine-native Task 26）。登录或 API Key + 工作空间；
// 读按这条自己的可见范围，写 = 编辑者以上 + 对这条 edit。回收站与彻底删除走资产接口。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { createOnsiteSchema } from "../../shared/onsite/schema.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** /api/onsite-messages… */
export async function handleOnsiteApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const S = await import("./service.ts");
  if (parts.length === 1 && method === "POST") {
    const b = parse(createOnsiteSchema, await json(req, 16 * 1024));
    return send(res, await S.createOnsiteDraft(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "profile-for" && method === "GET") {
    const pageId = url.searchParams.get("pageId");
    const site = url.searchParams.get("url");
    if (!pageId === !site) fail(400, "要给 pageId 或 url 其中一个", undefined, { code: "onsite_target_required" });
    return send(res, await S.onsiteProfileFor(ctx, pageId ? { pageId } : { url: site! })), true;
  }
  if (!parts[1]) return false;
  const id = decodeURIComponent(parts[1]);
  if (parts.length === 2 && method === "GET") return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  if (parts.length === 3 && parts[2] === "prereq" && method === "GET") return send(res, await (await import("./prereq.ts")).onsitePrereq(ctx, id)), true;
  if (parts.length === 4 && parts[2] === "prereq" && parts[3] === "recheck" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./prereq.ts")).recheckOnsitePrereq(ctx, id)), true;
  }
  return false;
}
