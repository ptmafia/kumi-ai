// 个人记忆的 HTTP 接口（docs/API.md「个性化」）：只给登录的本人（API Key 一律 403）。
//   GET    /api/me/memory                          { settings, items }：开关与「关于你」列表（带来源对话）
//   PATCH  /api/me/memory/settings                 { memory?, chatHistory? }：改自己的开关（审计记切换）
//   POST   /api/me/memory                          { content, sessionId? }：自己存一条（对话里纠正后「存成我的记忆」，T 可信与可控）
//   PATCH  /api/me/memory/:id                      { content?, category? }：改一条
//   DELETE /api/me/memory/:id                      删一条
//   DELETE /api/me/memory?confirm=1                清空全部（审计记条数）
//   GET    /api/me/memory/export                   导出（JSON 附件）
//   GET    /api/me/memory/notice?sessionId=        这段对话有没有「已更新记忆」的提示
//   POST   /api/me/memory/notice/dismiss           { sessionId }：看过了
//   PATCH  /api/settings/personal-memory           { enabled }：工作空间所有者整体打开 / 关闭（审计）
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, requireInteractive, type Context } from "../store";
import { MEMORY_CATEGORIES, MEMORY_CONTENT_MAX } from "../../shared/personal-memory.ts";
import { addOwnMemory, clearMemories, deleteMemory, dismissMemoryNotice, exportMemories, listMemories, memoryNotice, memorySettings, setMemorySettings, setWorkspaceMemoryEnabled, updateMemory } from "./store";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** parts 是去掉 /api 之后的路径段；处理了返回 true */
export async function handleMemoryApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[0] === "settings" && parts[1] === "personal-memory" && parts.length === 2 && method === "PATCH") {
    const b = parse(z.object({ enabled: z.boolean() }), await h.json(req, 1000));
    h.send(res, await setWorkspaceMemoryEnabled(ctx, b.enabled));
    return true;
  }
  if (parts[0] !== "me" || parts[1] !== "memory") return false;
  requireInteractive(ctx);
  if (method === "GET" && parts.length === 2) {
    h.send(res, { settings: await memorySettings(ctx), items: await listMemories(ctx) });
    return true;
  }
  if (method === "POST" && parts.length === 2) {
    const b = parse(z.object({ content: z.string().max(MEMORY_CONTENT_MAX * 2), sessionId: z.string().max(120).optional() }).strict(), await h.json(req, 5000));
    h.send(res, await addOwnMemory(ctx, b.content, b.sessionId ?? null, Date.now()), 201);
    return true;
  }
  if (method === "PATCH" && parts[2] === "settings" && parts.length === 3) {
    const b = parse(z.object({ memory: z.boolean().optional(), chatHistory: z.boolean().optional() }), await h.json(req, 1000));
    h.send(res, await setMemorySettings(ctx, b));
    return true;
  }
  if (method === "GET" && parts[2] === "export" && parts.length === 3) {
    const body = JSON.stringify(await exportMemories(ctx), null, 2);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="kumi-memory.json"`, "Cache-Control": "no-store" });
    res.end(body);
    return true;
  }
  if (method === "GET" && parts[2] === "notice" && parts.length === 3) {
    h.send(res, { notice: await memoryNotice(ctx, url.searchParams.get("sessionId") ?? "") });
    return true;
  }
  if (method === "POST" && parts[2] === "notice" && parts[3] === "dismiss" && parts.length === 4) {
    const b = parse(z.object({ sessionId: z.string().max(120) }), await h.json(req, 1000));
    await dismissMemoryNotice(ctx, b.sessionId);
    h.send(res, { ok: true });
    return true;
  }
  if (method === "DELETE" && parts.length === 2) {
    if (url.searchParams.get("confirm") !== "1") fail(400, "清空全部记忆需要确认");
    h.send(res, await clearMemories(ctx));
    return true;
  }
  if (method === "PATCH" && parts[2] && parts.length === 3) {
    const b = parse(z.object({ content: z.string().max(MEMORY_CONTENT_MAX * 2).optional(), category: z.enum(MEMORY_CATEGORIES).optional() }), await h.json(req, 5000));
    const row = await updateMemory(ctx, parts[2], b, Date.now());
    h.send(res, { id: row.id, content: row.content, category: row.category });
    return true;
  }
  if (method === "DELETE" && parts[2] && parts.length === 3) {
    if (!(await deleteMemory(ctx, parts[2]))) fail(404, "这条记忆不存在");
    h.send(res, { ok: true });
    return true;
  }
  return false;
}
