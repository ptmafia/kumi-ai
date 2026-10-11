import type { Bootstrap, Session, SessionPage } from "../../shared/types";
import { activityChanged } from "./sessions";

/** GET /sessions/active 的返回：运行中的会话（带运行状态）、未读通知数与有新结果的会话数 */
export type Activity = { active: Session[]; unreadNotifications: number; unreadSessions?: number };

/**
 * 运行中轮询的一次（规模化审查 S-82）：别的会话在跑时，不再每 5 秒重拉整份 bootstrap，
 * 只拉轻量的运行状态并就地合并；运行中的会话有变化（开始、结束、等人确认）时，再取一次侧边栏「最近」
 * （运行结束会改最近活动时间、生成标题）。纯逻辑，依赖由 useBootstrap 注入。
 */
export async function pollActivity(deps: {
  current: () => Bootstrap | null;
  fetchActive: () => Promise<Activity>;
  fetchRecent: () => Promise<SessionPage>;
  patch: (fn: (b: Bootstrap) => Bootstrap) => void;
}): Promise<void> {
  const before = deps.current();
  if (!before) return;
  const r = await deps.fetchActive();
  const recent = activityChanged(before.activeSessions, r.active) ? (await deps.fetchRecent()).items : null;
  deps.patch((b) => ({ ...b, activeSessions: r.active, unreadNotifications: r.unreadNotifications, ...(r.unreadSessions !== undefined ? { unreadSessions: r.unreadSessions } : {}), ...(recent ? { recentSessions: recent } : {}) }));
}

/** 侧边栏「最近」的请求（与 bootstrap 的 recentSessions 同一口径：真实会话 + 自动规则建的会话） */
export const RECENT_PATH = "/sessions?kind=conversation,automation&archived=0&limit=30";
