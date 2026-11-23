import { useEffect, useSyncExternalStore } from "react";
import type { Bootstrap } from "../../shared/types";
import { t } from "@/lib/i18n";
import { PLATFORM_LABEL, SETTINGS_LABEL } from "@/features/settings/nav";
import type { Route } from "./routes";
import { sessionDisplayName } from "./sessions";

/**
 * 浏览器标签页标题（2026-10-14 用户决定）：应用内是「<当前页面或对象名> · Kumi」，
 * 首页、登录、注册、未登录时是标语「Kumi · 让 AI 看懂你的业务」。等你处理 / 新结果的计数前缀由外壳加在前面（titleWith / titleWithPending）。
 * 页面名用界面上已有的显示名：对象详情（会话、资产、场景、应用、评估、评审单）用页头那个名字，
 * 名字还没加载出来时用这个页面的导航名（「资产库」「本体」……）。
 */
export const tagline = (): string => t("Kumi · 让 AI 看懂你的业务");

/** 名字 → 标签页标题（没有名字 = 标语） */
export const documentTitle = (name: string | null | undefined): string => {
  const n = name?.trim();
  return n ? `${n} · Kumi` : tagline();
};

/**
 * 只看路由与 bootstrap 能得出的页面名（首页、邀请、链接落地这些返回 null = 用标语）。
 * bootstrap 里有的对象（最近 / 运行中的会话、Agent、系统集成）直接取名字；其余对象由页面加载后用 usePageTitle 报上来。
 */
export function routeTitleName(route: Route, data: Pick<Bootstrap, "recentSessions" | "activeSessions" | "resources">): string | null {
  const resourceName = (id: string) => data.resources.find((r) => r.id === id)?.name;
  switch (route.name) {
    case "home":
    case "invite":
    case "verifyEmail":
    case "link":
    case "publicLink":
      return null;
    // 同意页、确认页在外壳外面，标题由页面自己设
    case "oauthConsent":
    case "mcpConfirm":
      return null;
    case "chat": {
      const s = data.activeSessions.find((x) => x.id === route.sessionId) ?? data.recentSessions.find((x) => x.id === route.sessionId);
      return s ? sessionDisplayName(s) : t("会话");
    }
    case "sessions":
      return t("全部会话");
    case "agent":
      return resourceName(route.agentId) ?? t("连接与能力");
    case "connections":
      return (route.id && resourceName(route.id)) || t("连接与能力");
    case "assets":
    case "asset":
      return t("资产库");
    case "images":
      return route.trash ? t("图片回收站") : t("图片");
    case "settings":
      return SETTINGS_LABEL[route.tab];
    case "apps":
    case "app":
    case "appSettings":
      return t("全部应用");
    case "appSettings":
      return t("应用设置");
    case "store":
      return PLATFORM_LABEL.store;
    case "subscriptions":
      return PLATFORM_LABEL.subscriptions;
    case "quality":
      return PLATFORM_LABEL.quality;
    case "pilot":
      return PLATFORM_LABEL.pilot;
    case "domainHealth":
      return PLATFORM_LABEL["domain-health"];
    case "evalRun":
      return t("评估任务");
    case "evalSet":
      return t("评估集");
    case "ontology":
    case "ontologyScene":
      return t("本体");
    case "ontologyCore":
      return t("公共本体");
    case "review":
      return t("评审单");
    case "automations":
    case "automation":
      return t("kind::自动化");
    case "decisions":
      return t("decisions::等你处理");
    case "forms":
    case "formNew":
    case "formEdit":
      return t("kind::表单");
    case "landingPages":
    case "landingPageNew":
    case "landingPageEdit":
      return t("kind::落地页");
    case "onsiteEdit":
      return t("kind::站内触达");
    case "plans":
    case "planNew":
    case "planEdit":
      return t("kind::企划");
  }
}

// 页面报上来的对象名（会话名、资产名……）：一个很小的外部 store，外壳订阅它
let published: { token: symbol; name: string } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const snapshot = () => published?.name ?? null;

/** 详情页：名字加载出来后报给标签页标题；离开页面（卸载）时撤回。name 为空 = 还没加载，用路由给的导航名 */
export function usePageTitle(name: string | null | undefined): void {
  const n = name?.trim() || null;
  useEffect(() => {
    if (!n) return;
    const token = Symbol("page-title");
    published = { token, name: n };
    emit();
    return () => {
      if (published?.token !== token) return;
      published = null;
      emit();
    };
  }, [n]);
}

/** 外壳读：当前页面报上来的名字（没有 = null） */
export const usePublishedTitle = (): string | null => useSyncExternalStore(subscribe, snapshot, snapshot);
