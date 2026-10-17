import type { Session } from "../../shared/types";
import type { Role } from "./permissions";
import { localeTag, t } from "@/lib/i18n";
import { plainTitle } from "../../shared/session-title.ts";
import { DEBUG_SESSION_SOURCE, sessionKind } from "../../shared/session-kind.ts";

/** 显示用的会话名：以前存下的带 Markdown 符号的名字（「## 结论」）也显示成纯文本（走查 K-41）；去完是空的就原样 */
export const sessionDisplayName = (s: Pick<Session, "name">): string => plainTitle(s.name) || s.name;

/** 调试会话的默认名称前缀（只是名字；类型看 kind，见 shared/session-kind.ts）。 */
export const DEBUG_PREFIX = t(DEBUG_SESSION_SOURCE);

export type SessionGroup = { label: string; items: Session[] };

/**
 * 同名会话的区分（乔布斯评审 P1-10：「主推商品库存现状」「Regina Pro…」在侧栏里一模一样出现好几条）：列表里名字相同的会话
 * 各给一个开始时间——今天的写「09:38」，更早的写「10/16 09:38」；名字不重复的不给。纯函数（now 可指定，测试用）。
 */
export function sameNameHints(sessions: readonly Pick<Session, "id" | "name" | "createdAt">[], now = Date.now()): Map<string, string> {
  const count = new Map<string, number>();
  for (const s of sessions) count.set(sessionDisplayName(s), (count.get(sessionDisplayName(s)) ?? 0) + 1);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const tag = localeTag();
  const time = (at: number, seconds = false) =>
    at >= today.getTime()
      ? new Date(at).toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false })
      : new Date(at).toLocaleString(tag, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
  const dup = sessions.filter((s) => (count.get(sessionDisplayName(s)) ?? 0) > 1);
  // 同名、又在同一分钟开始的：精确到秒才分得开
  const seen = new Map<string, number>();
  for (const s of dup) seen.set(`${sessionDisplayName(s)}\u0000${time(s.createdAt)}`, (seen.get(`${sessionDisplayName(s)}\u0000${time(s.createdAt)}`) ?? 0) + 1);
  return new Map(dup.map((s) => [s.id, time(s.createdAt, (seen.get(`${sessionDisplayName(s)}\u0000${time(s.createdAt)}`) ?? 0) > 1)] as const));
}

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

/** automation：自动规则建的会话（本体 P1 N7，「自动规则」标记；不是的时候不带这个键） */
export type SessionBadges = { running: boolean; awaitingApproval: boolean; debug: boolean; unread: boolean; automation?: boolean };

/**
 * 运行中 / 等人确认看列表接口给的运行状态（activeRunStatus），调试看类型；
 * 有新结果看 unread（正在看的会话不显示，等你处理的显示时钟标记、不叠加圆点，见 unread.ts showUnread）
 */
export function sessionBadges(s: Session, currentSessionId: string | null = null): SessionBadges {
  const awaitingApproval = !!s.activeRun && s.activeRunStatus === "awaiting_approval";
  return {
    running: !!s.activeRun,
    awaitingApproval,
    debug: sessionKind(s) === "debug",
    unread: !!s.unread && s.id !== currentSessionId && !awaitingApproval,
    ...(sessionKind(s) === "automation" ? { automation: true } : {}),
  };
}

/** 在等我处理：运行在等人，且不是在等别人（别人发起的运行，服务端给 pendingCount 0，安全复审 K） */
const waiting = (s: Pick<Session, "activeRun" | "activeRunStatus"> & { pendingCount?: number }) => !!s.activeRun && s.activeRunStatus === "awaiting_approval" && s.pendingCount !== 0;
/**
 * 等你处理的确认与提问总数（K-31：浏览器标签标题上提醒，离开页面也看得到；侧栏「等你处理 N」）：在等人的会话各自的 pendingCount 加起来，
 * 与会话里运行状态条的「N 项等你处理」是同一个口径。服务端还没给出数（旧数据、刚变成等人）时这个会话按 1 算。
 */
export const pendingApprovalCount = (active: Pick<Session, "activeRun" | "activeRunStatus" | "pendingCount">[]) =>
  active.filter(waiting).reduce((n, s) => n + Math.max(1, s.pendingCount ?? 0), 0);
/** 「等你处理」点了去哪：最近一个在等人的会话（调试会话也算——它不在「最近」里，更需要这个入口） */
export function nextPendingSession(active: Session[]): Session | null {
  return active.filter(waiting).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}
/** 只有等你处理时的标题前缀；同时有新结果时用 unread.ts 的 titleWith（规则见 docs/ui-patterns.md「运行中与等待」） */
export const titleWithPending = (base: string, n: number) => (n > 0 ? t("（{n} 项等你处理）", { n }) + base : base);

/** 当前正在看的会话走 SSE；只有别的会话有运行时，才需要轮询运行状态（spec §5.4，轻量接口 GET /sessions/active）。 */
export function shouldPoll(active: Pick<Session, "id" | "activeRun">[], currentSessionId: string | null): boolean {
  return active.some((s) => !!s.activeRun && s.id !== currentSessionId);
}

/** 两次轮询之间运行中的会话有没有变化（增减、换了运行、状态变了）：变了才刷新「最近」等 */
export function activityChanged(
  prev: Pick<Session, "id" | "activeRun" | "activeRunStatus" | "pendingCount">[],
  next: Pick<Session, "id" | "activeRun" | "activeRunStatus" | "pendingCount">[],
): boolean {
  const key = (l: typeof prev) => l.map((s) => `${s.id}:${s.activeRun ?? ""}:${s.activeRunStatus ?? ""}:${s.pendingCount ?? ""}`).sort().join("|");
  return key(prev) !== key(next);
}

export type SessionAction = "rename" | "export" | "archive" | "unarchive" | "delete";

/** 「导出 JSON」只给编辑者以上（一致性审查附录 A-23：面向开发者的原始数据，不常驻在每个人的菜单里） */
export function sessionMenuActions(s: Session, role: Role): SessionAction[] {
  if (role === "viewer") return [];
  return ["rename", ...(role === "owner" || role === "editor" ? (["export"] as const) : []), s.archived ? "unarchive" : "archive", "delete"];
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
