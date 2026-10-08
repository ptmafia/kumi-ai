import type { Run, Session } from "../../shared/types";
import type { Role } from "./permissions";
import { t } from "@/lib/i18n";
import { plainTitle } from "../../shared/session-title.ts";
import { DEBUG_SESSION_SOURCE, isDebugSessionName, sessionKind } from "../../shared/session-kind.ts";

/** 显示用的会话名：以前存下的带 Markdown 符号的名字（「## 结论」）也显示成纯文本（走查 K-41）；去完是空的就原样 */
export const sessionDisplayName = (s: Pick<Session, "name">): string => plainTitle(s.name) || s.name;

/** 调试会话的命名约定（spec §15.3）：名称以此开头即视为调试会话（识别见 shared/session-kind.ts，认三种语言的前缀）。 */
export const DEBUG_PREFIX = t(DEBUG_SESSION_SOURCE);

/** 侧边栏「最近」只列真实会话：调试、评估、应用发起的会话不列（调试会话在 Agent 编辑页的调试面板和「全部会话 → 调试」里） */
export const recentSessions = (sessions: Session[]): Session[] => sessions.filter((s) => sessionKind(s) === "chat");

export type SessionGroup = { label: string; items: Session[] };

export function groupSessionsByDate(sessions: Session[], now: number, limit = 30): SessionGroup[] {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const weekStart = todayStart - 6 * 86400000;
  const groups: SessionGroup[] = [
    { label: t("今天"), items: [] },
    { label: t("近 7 天"), items: [] },
    { label: t("更早"), items: [] },
  ];
  const list = sessions
    .filter((s) => !s.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
  for (const s of list) groups[s.updatedAt >= todayStart ? 0 : s.updatedAt >= weekStart ? 1 : 2].items.push(s);
  return groups.filter((g) => g.items.length > 0);
}

export type SessionBadges = { running: boolean; awaitingApproval: boolean; debug: boolean };

export function sessionBadges(s: Session, runs: Run[]): SessionBadges {
  const run = s.activeRun ? runs.find((r) => r.id === s.activeRun) : undefined;
  return {
    running: !!s.activeRun,
    awaitingApproval: run?.status === "awaiting_approval",
    debug: isDebugSessionName(s.name),
  };
}

/** 正在等人确认的会话数（K-31：浏览器标签标题上提醒，离开页面也看得到） */
export const pendingApprovalCount = (sessions: Pick<Session, "activeRun">[], runs: Pick<Run, "id" | "status">[]) =>
  sessions.filter((s) => s.activeRun && runs.find((r) => r.id === s.activeRun)?.status === "awaiting_approval").length;
/** 「待确认」点了去哪：最近一个在等人确认的会话（调试会话也算——它不在「最近」里，更需要这个入口） */
export function nextPendingSession(sessions: Session[], runs: Pick<Run, "id" | "status">[]): Session | null {
  const waiting = sessions.filter((s) => s.activeRun && runs.find((r) => r.id === s.activeRun)?.status === "awaiting_approval");
  return waiting.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}
export const titleWithPending = (base: string, n: number) => (n > 0 ? t("（{n} 项待确认）", { n }) + base : base);

/** 当前正在看的会话走 SSE；只有别的会话有运行时，才需要靠轮询 bootstrap 更新侧栏状态（spec §5.4）。 */
export function shouldPoll(sessions: Session[], currentSessionId: string | null): boolean {
  return sessions.some((s) => !!s.activeRun && s.id !== currentSessionId);
}

export type SessionAction = "rename" | "export" | "archive" | "unarchive" | "delete";

export function sessionMenuActions(s: Session, role: Role): SessionAction[] {
  if (role === "viewer") return ["export"];
  return ["rename", "export", s.archived ? "unarchive" : "archive", "delete"];
}

/** 服务端对运行中的会话，归档和删除都会返回 409；前端提前禁用，并说明原因（spec §14.1 规则 2）。 */
export function sessionActionDisabledReason(action: SessionAction, s: Session): string | null {
  if ((action === "archive" || action === "delete") && s.activeRun) return t("会话正在运行，请先停止运行");
  return null;
}

/**
 * 菜单里每一项的禁用原因，以及那行小字写在哪一项下面（noteUnder）：同一句原因只在最后一个用到它的项下面写一次，
 * 运行中「归档」「删除」都禁用时不重复两遍；前面的项用 aria-describedby 指向同一行，读屏照样听得到原因。
 */
export function sessionMenuReasons(
  actions: SessionAction[],
  s: Session,
): { action: SessionAction; reason: string | null; noteUnder: SessionAction | null }[] {
  const reasons = actions.map((a) => sessionActionDisabledReason(a, s));
  return actions.map((action, i) => {
    const reason = reasons[i];
    return { action, reason, noteUnder: reason === null ? null : actions[reasons.lastIndexOf(reason)] };
  });
}
