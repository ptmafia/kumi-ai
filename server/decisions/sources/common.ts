/**
 * 「等你处理」来源共用：我在等的会话里的确认 / 提问（会话里那张卡，不是自动规则挂起的那种）、会话名与原话。
 * 只给运行发起人（与侧栏计数、decideApproval / answerQuestion 的权限同一口径：别人发起的运行只有他能处理）。
 */
import { In, MoreThan } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs, Sessions, type ActionRow } from "../../db/entities.ts";
import type { Context } from "../../store.ts";
import { sessionPreview } from "../../../shared/session-preview.ts";

const DAY = 86_400_000;
/** 只看最近 7 天里还在等的（更早的运行早就超时了） */
export const WAITING_LOOKBACK_MS = 7 * DAY;

export type Waiting = { row: ActionRow; sessionId: string; sessionName: string; lastWords: string | null };

/** 我发起的、还在等人的会话卡片：approval = 等确认，question = 等回答。最早的在前 */
export async function myWaitingActions(ctx: Context, now: number, kind: "approval" | "question"): Promise<Waiting[]> {
  const rows = await repo(Actions).find({
    where: { workspaceId: ctx.workspaceId, kind, status: kind === "approval" ? "awaiting_approval" : "awaiting_input", createdAt: MoreThan(now - WAITING_LOOKBACK_MS) },
    // 最新的在前取（忙的工作空间里不把自己的新卡截掉），再按先后排
    order: { createdAt: "DESC" },
    take: 300,
  });
  const live = rows.filter((r) => !r.detached).reverse();
  if (!live.length) return [];
  const runs = new Map((await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(live.map((r) => r.runId))]) }, select: { id: true, sessionId: true, status: true } })).map((r) => [r.id, r]));
  const sessionIds = [...new Set([...runs.values()].map((r) => r.sessionId))];
  const sessions = new Map(
    (sessionIds.length ? await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, id: In(sessionIds) }, select: { id: true, name: true, archived: true, lastPreview: true } }) : []).map((s) => [s.id, s]),
  );
  const { runInitiator } = await import("../../engine/approval.ts");
  const { workspaceRedactor } = await import("../../redact.ts");
  const hide = await workspaceRedactor(ctx.workspaceId);
  const out: Waiting[] = [];
  const initiators = new Map<string, string | null>();
  for (const row of live) {
    const run = runs.get(row.runId);
    if (!run || (run.status !== "running" && run.status !== "awaiting_approval")) continue;
    const s = sessions.get(run.sessionId);
    if (!s || s.archived) continue;
    if (!initiators.has(row.runId)) initiators.set(row.runId, await runInitiator(ctx.workspaceId, row.runId).catch(() => null));
    if (initiators.get(row.runId) !== ctx.userId) continue;
    const words = s.lastPreview ? String(hide(sessionPreview(s.lastPreview, 60))) : "";
    out.push({ row, sessionId: s.id, sessionName: s.name, lastWords: words || null });
  }
  return out;
}

export const json = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
