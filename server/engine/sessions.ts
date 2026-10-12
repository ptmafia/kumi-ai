// 会话：新建（createSession）与删除正文（deleteSessionStorage）。
//
// 正文是 pi-durable 的会话存储（server/engine/durable/storage.ts）：session_meta（storageVersion = 2）+ session_commits 上的提交日志，
// 一个 Kumi 会话 = 一个 Storage，子 Agent、分支、压缩都是它里面的 conversation / 任务。会话第一次运行时由宿主
// （server/engine/durable/host.ts）建出存储；sessions 行只记元数据。旧格式正文（JSONL / db:// 旧提交日志 / messages 表）
// 由启动时的一次性迁移（durable/migrate-sessions.ts）迁成 durable 条目，旧数据保留到上线前（docs/LAUNCH-CHECKLIST.md）。
import { createAsset } from "../assets/repo";
import { fail, id, now, ownSession, resource, transaction, type Context } from "../store";
import type { SessionKind } from "../../shared/session-kind.ts";
import { repo as dbRepo } from "../db/data-source.ts";
import { SessionCommits, SessionMeta, SessionOwners, Sessions } from "../db/entities.ts";

/**
 * 删除一个会话的正文：durable 提交日志与 session_meta、所有权租约行，以及迁移前的旧格式正文（<id>~legacy 提交日志、JSONL 文件）。
 * 开着这个会话的宿主应先由调用方关掉（closeDurableSession），否则它之后的提交会因 fencing（所有者行已不在）被拒。
 * 必须在删除 sessions 行之前调用（旧正文的位置记在 sessions.storagePath）。
 */
export async function deleteSessionStorage(ctx: Context, sessionId: string): Promise<void> {
  const workspaceId = ctx.workspaceId;
  await dbRepo(SessionOwners).delete({ sessionId });
  await dbRepo(SessionCommits).delete({ sessionId, workspaceId });
  await dbRepo(SessionMeta).delete({ sessionId, workspaceId });
  const row = await dbRepo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, storagePath: true } });
  const { deleteLegacySessionData } = await import("./durable/migrate-sessions.ts");
  await deleteLegacySessionData(workspaceId, sessionId, row?.storagePath);
}

/**
 * 新建会话（会话页 POST /sessions、调试面板、评估、应用的 agents.chat、外部调用共用）；appRef = 由哪个应用发起。
 * kind = 会话类型（shared/session-kind.ts）：不传时带 appRef 的是 app，其余是 conversation。发起人 = 会话资产的所有者。
 */
export async function createSession(ctx: Context, agentId: string, name: string, o: { appRef?: string; appUserId?: string; kind?: SessionKind; approvalMode?: string | null } = {}) {
  const a = await resource(ctx, agentId, "agent"),
    sid = id("session");
  // 主助手 Kumi 的会话不能全自动（单一主助手设计 §3.1：写操作每次确认）
  if (o.approvalMode === "solo" && (a.data as { system?: unknown } | undefined)?.system === "kumi") fail(400, "Kumi 的写操作每次都要确认，不能用全自动");
  const kind: SessionKind = o.kind ?? (o.appRef ? "app" : "conversation");
  const createdBy = o.appUserId ?? ctx.userId ?? null;
  await transaction(async () => {
  await dbRepo(Sessions).insert({
    id: sid,
    workspaceId: ctx.workspaceId,
    agentId: a.id,
    name,
    archived: false,
    activeRun: null,
    createdAt: now(),
    updatedAt: now(),
    storagePath: null,
    activeBranch: null,
    lastPreview: null,
    needsResume: false,
    appRef: o.appRef ?? null,
    appUserId: o.appUserId ?? null,
    kind,
    createdBy,
    // 确认方式（shared/approval-mode.ts）：不传就跟随 Agent；能不能设由调用方（POST /sessions）检查
    approvalMode: o.approvalMode ?? null,
  });
  // 会话也是资产（docs/superpowers/specs/2026-10-07-asset-model-design.md）：默认私有，归创建者（应用发起的归使用者）
  await createAsset(ctx, "conversation", name, { agentId: a.id, appRef: o.appRef ?? "" }, { id: sid, locatorId: sid, ...(o.appUserId ? { ownerId: o.appUserId } : {}) });
  });
  return ownSession(ctx, sid);
}
