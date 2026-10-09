// 会话已读点（运行状态，docs/superpowers/plans/2026-10-09-run-status.md §S）：
//   每人每个会话一行 session_reads；会话最近一次顶层运行结束（sessions.lastFinishedAt）在已读点之后 = 对这个人未读。
//   打开会话（POST /sessions/:id/read）与开始运行（发起人）把已读点推到现在。
//   没有已读记录 = 从没打开过（含分享给我、没看过的）：不算未读，迁移也就不用回填。
import { In, LessThan } from "typeorm";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { SessionReads, Sessions } from "../db/entities.ts";
import { now, type Context } from "../store";

/** 把 ctx.userId 在这个会话的已读点推到 max(现在, 最近一次运行结束, 已有的已读点)；只会往后推。没有用户（系统调用）时什么也不做 */
export async function markSessionRead(ctx: Context, sessionId: string): Promise<void> {
  const userId = ctx.userId;
  if (!userId) return;
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, lastFinishedAt: true } });
  if (!s) return;
  const at = Math.max(now(), Number(s.lastFinishedAt ?? 0));
  const where = { userId, sessionId };
  // 条件更新：只往后推（并发标记时先到的大值不会被小值覆盖）
  const bump = () => repo(SessionReads).update({ ...where, readAt: LessThan(at) }, { readAt: at });
  if (await repo(SessionReads).existsBy(where)) return void (await bump());
  try {
    await repo(SessionReads).insert({ ...where, workspaceId: ctx.workspaceId, readAt: at });
  } catch (e) {
    // 两个请求同时插入：输的一方改成条件更新
    if (!isUniqueViolation(e)) throw e;
    await bump();
  }
}

/** 这些会话里 userId 的已读点（没有记录的不在结果里） */
export async function readPoints(userId: string, sessionIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!userId || !sessionIds.length) return out;
  for (const r of await repo(SessionReads).find({ where: { userId, sessionId: In(sessionIds) }, select: { sessionId: true, readAt: true } }))
    out.set(r.sessionId, Number(r.readAt));
  return out;
}

/** 彻底删除会话时一起删掉所有人的已读点 */
export async function deleteSessionReads(sessionIds: string[]): Promise<void> {
  if (sessionIds.length) await repo(SessionReads).delete({ sessionId: In(sessionIds) });
}
