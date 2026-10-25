/**
 * 首页「今天」的纯函数（node 测试直接加载）：现在该显示哪种状态、一条怎么写（shared/today.ts 的 todayView，用界面的 t）、点了去哪。
 */
import type { Route } from "@/app/routes";
import { locale, localeTag, t } from "@/lib/i18n";
import { pulseView, todayView, type PulseView, type TodayItem, type TodayPulse, type TodayResponse, type TodayRoute, type TodayView } from "../../../shared/today.ts";

/**
 * 这一块现在显示什么：
 *   loading 第一次还在取；pending 后台第一次在看（几秒后再取）；items 有值得看的；clear 看过了、今天一切正常；
 *   hidden 不显示（还没有本体、什么都检测不了）；error 取不到；offline 连接断开（有上次的结果时照常显示，另加一行提示）
 */
export type TodayState = "loading" | "pending" | "items" | "clear" | "hidden" | "error" | "offline" | "start";
/** start：还没接数据（没有看得到的已发布口径、也没有条目）时显示起步卡（h 流 2.4）；孵化格子期间由首页传 false（格子已经讲了） */
export function todayState(o: { data: TodayResponse | null; error: string; offline: boolean; shown: number; start?: boolean }): TodayState {
  if (!o.data) return o.offline ? "offline" : o.error ? "error" : "loading";
  if (o.shown === 0 && o.data.noData) return o.start ? "start" : "hidden";
  if (o.data.status === "pending") return o.data.hasData ? "pending" : "hidden";
  if (o.shown > 0) return "items";
  return o.data.hasData ? "clear" : "hidden";
}

/** 后台第一次在看：每 4 秒再取一次，最多 15 次（1 分钟）；之后写「还在看」，不再自动取 */
export const TODAY_POLL_MS = 4000;
export const TODAY_POLL_MAX = 15;

/** 一条怎么写（界面语言、浏览器时区） */
export const todayViewOf = (item: TodayItem, now = Date.now()): TodayView => todayView(item, { tr: t, locale: locale(), now });

/** 昨天的数的一格（界面语言） */
export const pulseViewOf = (p: TodayPulse): PulseView => pulseView(p, { tr: t, locale: locale() });

/** 「09:30 看过」：同一天只写时间，否则写日期 */
export function checkedText(at: number | null, now = Date.now()): string {
  if (!at) return "";
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  const time = new Intl.DateTimeFormat(localeTag(), { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));
  if (sameDay) return t("today::{time} 看过", { time });
  const day = new Intl.DateTimeFormat(localeTag(), { month: "numeric", day: "numeric" }).format(new Date(at));
  return t("today::{day} {time} 看过", { day, time });
}

/** 点了去哪 */
export function todayRoute(r: TodayRoute): Route {
  switch (r.name) {
    case "chat":
      return { name: "chat", sessionId: r.sessionId };
    case "review":
      return { name: "review", reviewId: r.reviewId };
    case "automation":
      return { name: "automation", id: r.id };
    case "automations":
      return { name: "automations", tab: "paused" };
    case "rules":
      // 与通知同一个去处：本体概览打开「自动规则」抽屉并定位到这条（公共本体按 id 打开时跳转保留参数）
      return { name: "ontologyScene", id: r.ontologyId, rules: r.ruleId };
    case "connection":
      return r.mcp ? { name: "connections", tab: "mcp", id: r.id } : { name: "connections", tab: "integrations", id: r.id };
  }
}

/** 网络断开（请求没有到服务端）：apiClient 换成的「网络连接失败」没有 status、不是超时 */
export const isOffline = (e: unknown): boolean => {
  const err = e as { status?: number; timeout?: boolean } | null;
  return !!err && err.status === undefined && !err.timeout;
};

/** 从首页「设置」点进「个性化」时，打开后滚到「首页「今天」」那一段并聚焦（只用一次） */
let focusSettings = false;
export const requestTodaySettingsFocus = () => {
  focusSettings = true;
};
export const takeTodaySettingsFocus = (): boolean => {
  const v = focusSettings;
  focusSettings = false;
  return v;
};
