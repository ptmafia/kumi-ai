/**
 * 编辑器右侧 AI 面板绑定的 Kumi 会话（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1）：
 *   GET /api/modules/:module/session?assetId=<id>
 *     → { session: { id, name, updatedAt } | null, sessions: { id, name, updatedAt }[] }
 * 只读：有这份资产最近的搭建会话（这个人自己的、没归档、不在回收站）就返回它，没有返回 null——打开编辑器不建会话
 * （免得会话列表堆满空会话）；面板在第一次发送时走 POST /sessions 带 build { kind, target: { id } } 新建（同一条路）。
 * sessions 是这个人在这份资产上的搭建会话（新的在前，面板「历史」）。每个人各自的：一个人的面板不会打开别人的对话。
 */
import { In, IsNull, Like } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Sessions } from "../db/entities.ts";
import { fail, requireRun, type Context } from "../store";
import { getAsset } from "../assets/repo.ts";
import { parseSessionBuild } from "../../shared/assistant.ts";
import { getModuleSettings } from "./settings.ts";
import { assetKindsOf, type ModuleId } from "../../shared/modules/registry.ts";

/** 面板「历史」最多列几个 */
const HISTORY_MAX = 20;

type SessionItem = { id: string; name: string; updatedAt: number };
export type ModuleSessionView = { session: SessionItem | null; sessions: SessionItem[] };

/** 这个人在这份资产上的搭建会话（新的在前） */
async function boundSessions(ctx: Context, module: ModuleId, assetId: string): Promise<SessionItem[]> {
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

export async function moduleSession(ctx: Context, module: ModuleId, assetId: string): Promise<ModuleSessionView> {
  requireRun(ctx);
  if (ctx.role === "viewer" || ctx.role === "member") fail(403, "搭建要编辑者及以上权限，请联系工作空间所有者");
  if (!(await getModuleSettings(ctx.workspaceId))[module]) fail(403, "这个模块已在工作空间设置里关闭，请所有者打开后再用", undefined, { code: "module_disabled", details: { module } });
  // 模块自己的资产，或模块的另一种文档（落地页模块的站内触达创意，shared/modules/registry.ts documentKinds）
  const asset = await getAsset({ ...ctx, trusted: false }, assetId, { need: "edit", kinds: assetKindsOf(module), withData: false });
  const sessions = await boundSessions(ctx, module, asset.id);
  return { session: sessions[0] ?? null, sessions };
}
