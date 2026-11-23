// 站内触达的创意接口（计划 2026-11-22-ptengine-native Task 27；契约见 shared/onsite/creative-api.ts）。读 = 对这条 view，写 = 编辑者以上 + 对这条 edit。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const saveBody = z
  .object({
    baseRev: z.number().int().min(0),
    source: z.string().min(1).max(512 * 1024),
    envelope: z.record(z.unknown()),
    backdrop: z.object({ image: z.string().max(400).nullable() }).strict().nullable().optional(),
    /** A/B「两版创意」的版本 B（Task 32） */
    variant: z.literal("b").optional(),
  })
  .strict();
const generateBody = z.object({ brief: z.string().trim().max(1000).optional(), baseRev: z.number().int().min(0) }).strict();

/** /api/onsite-messages/:id/{creative,backdrop,generate}…；不是这些返回 false */
export async function handleOnsiteCreativeApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const sub = parts[2];
  if (!parts[1] || (sub !== "creative" && sub !== "backdrop" && sub !== "generate")) return false;
  const id = decodeURIComponent(parts[1]);
  const ui = requestLocale(req);
  const C = await import("./creative.ts");
  if (sub === "creative" && parts.length === 3 && method === "GET") return h.send(res, await C.creativeView(ctx, id, ui)), true;
  if (sub === "creative" && parts.length === 3 && method === "PUT") return h.send(res, await C.saveCreative(ctx, id, parse(saveBody, await h.json(req, 640 * 1024)), ui)), true;
  // ?variant=b：A/B「两版创意」的版本 B 的发布前检查（编辑器看着版本 B 时）
  if (sub === "creative" && parts.length === 4 && parts[3] === "check" && method === "GET") return h.send(res, (await C.creativeEnvelope(ctx, id, { variant: new URL(req.url ?? "/", "http://x").searchParams.get("variant") === "b" })).check), true;
  if (sub === "creative" && parts.length === 4 && parts[3] === "envelope" && method === "GET") {
    const { ptengineOnsiteV5 } = await import("../config.ts");
    return h.send(res, await C.creativeEnvelope(ctx, id, { v5: ptengineOnsiteV5() })), true;
  }
  if (sub === "backdrop" && parts.length === 3 && method === "GET") return h.send(res, await C.creativeBackdrop(ctx, id)), true;
  if (sub === "generate" && parts.length === 3 && method === "POST") {
    const b = parse(generateBody, (await h.json(req, 8 * 1024)) ?? {});
    return h.send(res, await (await import("./generate.ts")).generateOnsiteDraft(ctx, id, b, ui)), true;
  }
  return false;
}
