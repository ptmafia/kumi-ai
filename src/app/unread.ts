/**
 * 「有新结果」（docs/ui-patterns.md「运行中与等待」）：运行结束时你不在那个会话，侧栏「最近」与全部会话的那一行
 * 出现一个墨靛小点，打开会话就清掉。已读点记在服务端（session_reads，按人按会话），多个标签页与设备一致：
 * - 会话页打开时、运行结束时、等你处理时、页面回到前台时报告已读（POST /sessions/:id/read）；
 * - 同一浏览器的其他标签页经 BroadcastChannel 立即清掉那个点；其他设备在窗口重新获得焦点、或轮询到运行变化时取回。
 */
import { useEffect } from "react";
import { post } from "@/api";
import type { Bootstrap, Session } from "../../shared/types";
import { t } from "@/lib/i18n";

const CHANNEL = "kumi-session-read";
type Listener = (sessionId: string) => void;
const listeners = new Set<Listener>();
const activityListeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
function ensureChannel() {
  if (channel || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e) => {
    const d = e.data as { sessionId?: unknown; activity?: unknown } | null;
    if (typeof d?.sessionId === "string") for (const l of [...listeners]) l(d.sessionId);
    if (d?.activity) for (const l of [...activityListeners]) l();
  };
  return channel;
}

/**
 * 运行开始 / 结束、未读变化时告诉同一浏览器的其他标签页（它们可能停在首页、不知道有运行在跑，也就不会轮询）：
 * 收到的标签页在后台刷新一次。activityKey 相同（已经同步）就不再转告，不会来回打转。
 */
export function announceActivity(): void {
  ensureChannel()?.postMessage({ activity: true });
}
export function onPeerActivity(fn: () => void): () => void {
  ensureChannel();
  activityListeners.add(fn);
  return () => void activityListeners.delete(fn);
}
/** 侧栏状态的指纹：运行中的会话与状态、有新结果的会话 */
export function activityKey(b: Pick<Bootstrap, "activeSessions" | "recentSessions">): string {
  const active = b.activeSessions.map((s) => `${s.id}:${s.activeRun ?? ""}:${s.activeRunStatus ?? ""}`).sort().join(",");
  const unread = b.recentSessions.filter((s) => s.unread).map((s) => s.id).sort().join(",");
  return `${active}|${unread}`;
}

/** 订阅「某个会话已读」（本标签页与同一浏览器的其他标签页）；返回取消订阅 */
export function onSessionRead(fn: Listener): () => void {
  ensureChannel();
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** 报告已读：先在本页与其他标签页清掉圆点，再告诉服务端（失败只记日志，下次打开再报） */
export async function markSessionRead(sessionId: string): Promise<void> {
  for (const l of [...listeners]) l(sessionId);
  ensureChannel()?.postMessage({ sessionId });
  await post(`/sessions/${encodeURIComponent(sessionId)}/read`, {}).catch((e) => console.warn("已读没有报告成功：", e)); // i18n-ignore：开发者日志
}

/** bootstrap 里把一个会话标成已读：「最近」那一行去掉 unread，新结果数减一 */
export function applyRead(b: Bootstrap, sessionId: string): Bootstrap {
  const was = b.recentSessions.some((s) => s.id === sessionId && s.unread);
  if (!was) return b;
  return {
    ...b,
    recentSessions: b.recentSessions.map((s) => (s.id === sessionId ? { ...s, unread: undefined } : s)),
    unreadSessions: Math.max(0, (b.unreadSessions ?? 1) - 1),
  };
}

/** 会话行要不要显示未读点：正在看的那个不显示；等你处理的显示时钟标记，不叠加圆点 */
export function showUnread(s: Pick<Session, "id" | "unread" | "activeRun" | "activeRunStatus">, currentSessionId: string | null): boolean {
  if (!s.unread || s.id === currentSessionId) return false;
  return !(s.activeRun && s.activeRunStatus === "awaiting_approval");
}

/**
 * 浏览器标签标题的前缀（规则写在 docs/ui-patterns.md「运行中与等待」）：
 * 等你处理与新结果都有 →「（N 项等你处理 · M 个新结果）」；只有一种就只写那一种；都没有不加。
 * 等你处理的会话只算在「等你处理」里（新结果数由调用方去掉它们），正在看的会话不算新结果。
 */
export function titleWith(base: string, pending: number, unread: number): string {
  const parts = [pending > 0 ? t("{n} 项等你处理", { n: pending }) : "", unread > 0 ? t("{n} 个新结果", { n: unread }) : ""].filter(Boolean);
  return parts.length ? t("（{list}）", { list: parts.join(" · ") }) + base : base;
}

/**
 * 标题里的新结果数：服务端的数（unreadSessions，所有你看得到的真实会话）减去「最近」里不该算的——
 * 正在看的会话、在等你处理的会话（它们已经算在等你处理里）。
 */
export function unreadForTitle(b: Pick<Bootstrap, "unreadSessions" | "recentSessions" | "activeSessions">, currentSessionId: string | null): number {
  const active = new Map(b.activeSessions.map((s) => [s.id, s]));
  const excluded = b.recentSessions.filter((s) => s.unread && (s.id === currentSessionId || active.get(s.id)?.activeRunStatus === "awaiting_approval")).length;
  return Math.max(0, (b.unreadSessions ?? 0) - excluded);
}

/**
 * 会话页报告已读：数据载入后、signal 变化（运行开始 / 结束、等你处理的数变化）时、页面回到前台时，
 * 只在页面可见时报告（标签页在后台时运行结束 = 你没看到，应当留着圆点）。
 */
export function useMarkRead(sessionId: string, ready: boolean, signal: string) {
  useEffect(() => {
    if (!ready) return;
    const mark = () => document.visibilityState === "visible" && void markSessionRead(sessionId);
    const timer = setTimeout(mark, 300);
    const onVisible = () => document.visibilityState === "visible" && mark();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, ready, signal]);
}

/**
 * 收起的图标栏上「有新结果」的入口点了去哪（docs/ui-patterns.md「运行中与等待」）：「最近」里最新的一个有新结果、
 * 不是正在看、也不在等你处理的会话；「最近」里没有（新结果在更早的会话里）时返回 null，调用方去全部会话。
 */
export function nextUnreadSession(b: Pick<Bootstrap, "recentSessions">, currentSessionId: string | null): Session | null {
  return b.recentSessions.filter((s) => showUnread(s, currentSessionId)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}
