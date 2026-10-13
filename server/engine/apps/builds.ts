// 应用「制作中」记录（docs/superpowers/specs/2026-10-07-app-creation-design.md §4）：从创建入口发起、或在会话里显式调用 app-creator 时登记，
// publish_app 发布后写上应用 id 与发布时间。只依赖数据库，tools.ts / api.ts 都能直接引用。
import { In, IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AppBuilds, Assets, Sessions } from "../../db/entities.ts";
import { now, type Context } from "../../store";

export type BuildMode = "describe" | "template" | "iterate";
export type AppBuild = { sessionId: string; title: string; mode: BuildMode; appId: string | null; running: boolean; createdAt: number; updatedAt: number };

/** 登记「制作中」（同一个会话只登记一次；再次登记只刷新时间） */
/** reopen：回到已发布过的会话接着迭代——重新算「制作中」（归当前用户，直到再次发布） */
export async function registerBuild(ctx: Context, o: { sessionId: string; title: string; mode: BuildMode; appId?: string | null; reopen?: boolean }): Promise<void> {
  const t = now();
  const done = await repo(AppBuilds).update(
    { sessionId: o.sessionId, workspaceId: ctx.workspaceId },
    o.reopen ? { updatedAt: t, publishedAt: null, mode: o.mode, userId: ctx.userId, ...(o.appId ? { appId: o.appId } : {}) } : { updatedAt: t },
  );
  if (done.affected) return;
  await repo(AppBuilds)
    .insert({ sessionId: o.sessionId, workspaceId: ctx.workspaceId, userId: ctx.userId, title: o.title.slice(0, 120), mode: o.mode, appId: o.appId ?? null, publishedAt: null, createdAt: t, updatedAt: t })
    .catch(async (e) => {
      // 并发登记撞主键：已经有了就行
      if (!(await repo(AppBuilds).existsBy({ sessionId: o.sessionId }))) throw e;
    });
}

/** publish_app 发布成功后：这个会话的制作记录写上应用 id 与发布时间（不在制作中了） */
export async function markBuildPublished(ctx: Context, sessionId: string | undefined, appId: string): Promise<void> {
  if (!sessionId) return;
  const t = now();
  await repo(AppBuilds).update({ sessionId, workspaceId: ctx.workspaceId }, { appId, publishedAt: t, updatedAt: t });
}

/** 我的制作中：还没发布、会话还在（没删、没归档）的，新的在前 */
export async function listBuilds(ctx: Context): Promise<AppBuild[]> {
  const pending = await repo(AppBuilds).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, publishedAt: IsNull() }, order: { updatedAt: "DESC" }, take: 100 });
  if (!pending.length) return [];
  const ids = pending.map((r) => r.sessionId);
  const sessions = new Map((await repo(Sessions).find({ where: { id: In(ids), workspaceId: ctx.workspaceId }, select: { id: true, archived: true, activeRun: true } })).map((s) => [s.id, s]));
  const alive = new Set((await repo(Assets).find({ where: { id: In(ids), workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } })).filter((a) => !a.deletedAt).map((a) => a.id));
  return pending
    .filter((r) => sessions.has(r.sessionId) && !sessions.get(r.sessionId)!.archived && alive.has(r.sessionId))
    .slice(0, 30)
    .map((r) => ({ sessionId: r.sessionId, title: r.title, mode: r.mode as BuildMode, appId: r.appId, running: !!sessions.get(r.sessionId)!.activeRun, createdAt: r.createdAt, updatedAt: r.updatedAt }));
}

/** 从「制作中」移除（只是不再列出，会话不动） */
export async function dismissBuild(ctx: Context, sessionId: string): Promise<void> {
  await repo(AppBuilds).delete({ sessionId, workspaceId: ctx.workspaceId, userId: ctx.userId });
}

/**
 * 应用搭建里的会话发出消息（首页「新建应用」建的会话、会话页「+ → 做应用」、模型 start_build("app")）：登记「制作中」。
 * 名字是要做的应用：标记里已有名字就用它，否则取这条消息去掉入口预填后的短标题（「帮我新建一个应用：团队周报收集页」→「团队周报收集页」），
 * 并写回标记（页头、会话名、侧栏「搭建 · X」跟着用它）。不在应用搭建里时什么也不做。
 */
export async function registerAppBuildOnSend(ctx: Context, sessionId: string, sessionName: string, input: string): Promise<void> {
  const { readSessionBuild, setBuildTarget } = await import("../build-modes.ts");
  const b = await readSessionBuild(ctx.workspaceId, sessionId);
  if (!b?.active || b.kind !== "app") return;
  const { appBuildTitle, buildRequestTitle } = await import("../../../shared/session-title.ts");
  const asked = buildRequestTitle(input);
  const title = b.target?.name || (asked ? appBuildTitle(asked) : "") || sessionName;
  if (!b.target?.name && title) await setBuildTarget(ctx, sessionId, "app", { name: title });
  await registerBuild(ctx, { sessionId, title, mode: b.target?.id ? "iterate" : "describe", appId: b.target?.id ?? null });
}
