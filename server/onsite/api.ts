// 站内触达的管理接口（契约见 shared/onsite/api.ts 文件头；计划 2026-11-22-ptengine-native Task 26）。登录或 API Key + 工作空间；
// 读按这条自己的可见范围，写 = 编辑者以上 + 对这条 edit。回收站与彻底删除走资产接口。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { createOnsiteSchema } from "../../shared/onsite/schema.ts";
import { onsitePersonaBatchSchema, onsitePersonaLinkSchema, onsitePersonaSuggestSchema, onsiteTargetingSchema } from "../../shared/onsite/api.ts";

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
  // 人群与规则（Task 28）
  if (parts.length === 2 && parts[1] === "audiences" && method === "GET") {
    const profileId = url.searchParams.get("profileId");
    if (!profileId) fail(400, "要给 profileId", undefined, { code: "onsite_profile_required_param" });
    return send(res, await (await import("./audience.ts")).listProfileAudiences(ctx, profileId!, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "personas" && method === "POST") {
    const b = parse(onsitePersonaBatchSchema, await json(req, 16 * 1024));
    return send(res, await (await import("./rules.ts")).createForPersonas(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "persona-suggestions" && method === "POST") {
    const b = parse(onsitePersonaSuggestSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./audience.ts")).suggestPersonaAudiences(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "persona-link" && method === "POST") {
    const b = parse(onsitePersonaLinkSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./rules.ts")).linkPersonaSegment(ctx, b, requestLocale(req))), true;
  }
  if (!parts[1]) return false;
  // 创意、画布底图、AI 生成草稿（Task 27，server/onsite/creative-api.ts）
  if (await (await import("./creative-api.ts")).handleOnsiteCreativeApi(req, res, ctx, parts, method, h)) return true;
  const id = decodeURIComponent(parts[1]);
  if (parts.length === 2 && method === "GET") return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  if (parts.length === 3 && parts[2] === "prereq" && method === "GET") return send(res, await (await import("./prereq.ts")).onsitePrereq(ctx, id)), true;
  if (parts.length === 3 && parts[2] === "targeting" && method === "PUT") {
    const b = parse(onsiteTargetingSchema, await json(req, 64 * 1024));
    return send(res, await (await import("./rules.ts")).setOnsiteTargeting(ctx, id, b, requestLocale(req))), true;
  }
  if (parts.length === 3 && parts[2] === "site-check" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./sitecheck.ts")).checkOnsiteSite(ctx, id)), true;
  }
  if (parts.length === 4 && parts[2] === "site-check" && parts[3] === "manual" && method === "POST") {
    const b = parse(z.object({ installed: z.boolean() }).strict(), await json(req, 1024));
    return send(res, await (await import("./sitecheck.ts")).markOnsiteInstalled(ctx, id, b.installed)), true;
  }
  if (parts.length === 4 && parts[2] === "prereq" && parts[3] === "recheck" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./prereq.ts")).recheckOnsitePrereq(ctx, id)), true;
  }
  return false;
}
