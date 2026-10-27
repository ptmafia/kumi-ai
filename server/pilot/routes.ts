// 试点的 HTTP 接口（server/pilot/service.ts）：平台管理 · 试点（只读，只有平台管理员）、回答下面的「这条回答不对」
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "../store.ts";

type Helpers = { send: (res: ServerResponse, body: unknown, status?: number) => unknown; json: (req: IncomingMessage, limit?: number) => Promise<unknown> };

export async function handlePilotApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[0] === "admin" && parts[1] === "pilot" && parts.length === 2 && method === "GET") {
    const { requirePlatformAdminFor } = await import("../platform-admin.ts");
    await requirePlatformAdminFor(ctx);
    const { pilotStats } = await import("./service.ts");
    h.send(res, await pilotStats(ctx.userId, Number(url.searchParams.get("days")) || 14));
    return true;
  }
  if (parts[0] === "feedback" && parts.length === 1 && method === "POST") {
    const { sendFeedback } = await import("./service.ts");
    h.send(res, await sendFeedback(ctx, ((await h.json(req, 16 * 1024)) ?? {}) as Record<string, unknown>), 201);
    return true;
  }
  return false;
}
