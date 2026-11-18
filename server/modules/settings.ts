/**
 * Kumi 官方模块的工作空间开关（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §4「隐藏」）：
 * 工作空间设置里每个模块一个开关，所有者可改，默认都开；存在 workspaces.settings.modules（{ form: false } 这样只记关掉的）。
 * 关掉后入口不出现、Agent 拿不到该模块的工具；已有资产保留，资产库里仍可见。
 *   GET /api/modules           → { modules: { id, enabled, count }[] }（count = 当前用户看得到的该类资产数）
 *   PUT /api/modules/:id       { enabled } 只有所有者
 *   GET /api/modules/:id/session?assetId=&new=1   编辑器 AI 面板绑定的会话（server/modules/session.ts）
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { repo } from "../db/data-source.ts";
import { Workspaces } from "../db/entities.ts";
import { audit, fail, parse, requireOwner, type Context } from "../store";
import { countVisible } from "../assets/query.ts";
import { MODULE_IDS, OFFICIAL_MODULES, type ModuleId } from "../../shared/modules/registry.ts";
import type { Locale } from "../../shared/i18n/index.ts";

async function settingsOf(workspaceId: string): Promise<Record<string, any>> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    return JSON.parse(row?.settings || "{}") ?? {};
  } catch {
    return {};
  }
}

/** 各模块是否启用（默认 true） */
export async function getModuleSettings(workspaceId: string): Promise<Record<ModuleId, boolean>> {
  const stored = (await settingsOf(workspaceId)).modules ?? {};
  return Object.fromEntries(MODULE_IDS.map((id) => [id, stored?.[id] !== false])) as Record<ModuleId, boolean>;
}

export const isModuleId = (v: string): v is ModuleId => (MODULE_IDS as readonly string[]).includes(v);

/** 开 / 关一个模块（只有所有者） */
export async function setModuleEnabled(ctx: Context, id: ModuleId, enabled: boolean): Promise<Record<ModuleId, boolean>> {
  requireOwner(ctx);
  if (!isModuleId(id)) fail(404, "没有这个模块");
  const prev = await settingsOf(ctx.workspaceId);
  const modules = { ...(prev.modules ?? {}) };
  if (enabled) delete modules[id];
  else modules[id] = false;
  await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...prev, modules }) });
  await audit(ctx, "settings.modules", id, { enabled });
  return getModuleSettings(ctx.workspaceId);
}

/** 模块清单：顺序同注册表；count 走资产库同一套权限 SQL */
export async function moduleList(ctx: Context): Promise<{ id: ModuleId; enabled: boolean; count: number }[]> {
  const on = await getModuleSettings(ctx.workspaceId);
  const out: { id: ModuleId; enabled: boolean; count: number }[] = [];
  for (const m of OFFICIAL_MODULES) out.push({ id: m.id, enabled: on[m.id], count: await countVisible({ ...ctx, trusted: false }, { kinds: [m.assetKind] }) });
  return out;
}

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

export async function handleModulesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers, url: URL, locale: Locale): Promise<boolean> {
  if (parts.length === 1 && method === "GET") return h.send(res, { modules: await moduleList(ctx) }), true;
  if (parts.length === 3 && parts[2] === "session" && method === "GET") {
    if (!isModuleId(parts[1])) fail(404, "没有这个模块");
    const assetId = url.searchParams.get("assetId") ?? "";
    if (!assetId || assetId.length > 80) fail(400, "缺少 assetId");
    const { moduleSession } = await import("./session.ts");
    return h.send(res, await moduleSession(ctx, parts[1], assetId, { fresh: url.searchParams.get("new") === "1", locale })), true;
  }
  if (parts.length === 2 && method === "PUT") {
    if (!isModuleId(parts[1])) fail(404, "没有这个模块");
    requireOwner(ctx);
    const b = parse(z.object({ enabled: z.boolean() }).strict(), await h.json(req, 1000));
    await setModuleEnabled(ctx, parts[1], b.enabled);
    return h.send(res, { modules: await moduleList(ctx) }), true;
  }
  return false;
}
