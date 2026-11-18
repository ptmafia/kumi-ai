/**
 * 编辑器右侧 AI 面板绑定的 Kumi 会话（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1）：
 *   GET /api/modules/:module/session?assetId=<id>[&new=1]
 *     → { sessionId, created, sessions: { id, name, updatedAt }[] }
 * 打开编辑器时：有这份资产最近的搭建会话（这个人自己的、没归档、不在回收站）就接着用，否则新开一个（标题「改「名称」」）；
 * new=1（面板「新开」）总是新开。sessions 是这个人在这份资产上的搭建会话（新的在前，面板「历史」）。
 * 每个人各自一个：一个人的面板不会打开别人的对话。新开走与 POST /sessions 带 build 同一条路（createSession → startBuildOrDiscard）。
 */
import { In, IsNull, Like } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Sessions } from "../db/entities.ts";
import { fail, requireAgentScope, requireRun, type Context } from "../store";
import { getAsset } from "../assets/repo.ts";
import { parseSessionBuild } from "../../shared/assistant.ts";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { msg } from "../../shared/i18n/index.ts";
import { getModuleSettings } from "./settings.ts";
import type { ModuleId } from "../../shared/modules/registry.ts";

/** 面板「历史」最多列几个 */
const HISTORY_MAX = 20;
const SESSION_NAME = msg("改「{name}」");

export type ModuleSessionView = { sessionId: string; created: boolean; sessions: { id: string; name: string; updatedAt: number }[] };

/** 这个人在这份资产上的搭建会话（新的在前） */
async function boundSessions(ctx: Context, module: ModuleId, assetId: string): Promise<{ id: string; name: string; updatedAt: number }[]> {
  if (!ctx.userId) return [];
  // build 是 JSON 文本：先按 id 粗筛，再逐个解析核对种类与目标
  const rows = await repo(Sessions).find({
    where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, kind: "conversation", archived: false, build: Like(`%${assetId}%`) } as never,
    select: { id: true, name: true, updatedAt: true, build: true } as never,
    order: { updatedAt: "DESC" },
    take: HISTORY_MAX * 2,
  });
  const bound = rows.filter((r) => {
    const b = parseSessionBuild((r as { build?: string | null }).build ?? null);
    return b?.kind === module && b.target?.id === assetId;
  });
  if (!bound.length) return [];
  // 会话也是资产：在回收站里的不算
  const live = new Set((await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(bound.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
  return bound.filter((r) => live.has(r.id)).slice(0, HISTORY_MAX).map((r) => ({ id: r.id, name: r.name, updatedAt: Number(r.updatedAt) }));
}

export async function moduleSession(ctx: Context, module: ModuleId, assetId: string, o: { fresh?: boolean; locale: Locale }): Promise<ModuleSessionView> {
  requireRun(ctx);
  if (ctx.role === "viewer" || ctx.role === "member") fail(403, "搭建要编辑者及以上权限，请联系工作空间所有者");
  if (!(await getModuleSettings(ctx.workspaceId))[module]) fail(403, "这个模块已在工作空间设置里关闭，请所有者打开后再用", undefined, { code: "module_disabled", details: { module } });
  const asset = await getAsset({ ...ctx, trusted: false }, assetId, { need: "edit", kinds: [module], withData: false });
  let sessions = await boundSessions(ctx, module, asset.id);
  if (!o.fresh && sessions.length) return { sessionId: sessions[0].id, created: false, sessions };
  const { kumiAgentId } = await import("../engine/kumi.ts");
  const { createSession } = await import("../engine/sessions.ts");
  const { startBuildOrDiscard } = await import("../engine/build-modes.ts");
  const agentId = await kumiAgentId(ctx, o.locale);
  requireAgentScope(ctx, agentId);
  const created = await createSession(ctx, agentId, translate(o.locale, SESSION_NAME, { name: asset.name }).slice(0, 120), { kind: "conversation", approvalMode: null });
  await startBuildOrDiscard(ctx, created.id, module, { id: asset.id });
  sessions = await boundSessions(ctx, module, asset.id);
  return { sessionId: created.id, created: true, sessions };
}
