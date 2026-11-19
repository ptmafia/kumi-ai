import { AlarmClock, ClipboardList, FileCode, LayoutPanelTop, Lightbulb, Network, Plug, type LucideIcon } from "lucide-react";
import type { PinnedApp } from "../../shared/types";
import { appRouteRef, pinnedInfo, type AppMenuInfo } from "@/features/apps/appMenu";
import { t } from "@/lib/i18n";
import type { Route } from "./routes";
import type { ModuleId } from "../../shared/modules/registry.ts";

/**
 * 侧栏（方案 D，2026-10-24）：侧栏只放每天要用的——新会话 + 搜索、「等你处理」（有事时才出现）、对话列表；
 * 搭建类入口（本体、资产库、自动化、连接与能力）和应用收进底部一行「工作空间」，点开是一个菜单（WorkspaceMenu）。
 * 应用另有两条直达路：⌘K 按名字打开、在对话里让 Kumi 打开（它回一个可点的应用链接）。
 * 展开的侧栏、窄屏抽屉、收起后的图标栏共用这里的表与判断。
 */
export type TeamNavItem = { key: "ontology" | "assets" | "automations" | "connections" | ModuleNavKey; label: string; icon: LucideIcon; route: Route; active: (r: Route) => boolean };
/** Kumi 自带模块的入口键（与 shared/ui-config.ts UI_NAV_KEYS 同名，界面配置能把它们提到侧栏） */
export type ModuleNavKey = "landingPages" | "forms" | "plans";

/**
 * 「工作空间」菜单的前四项（单一主助手设计 §4.5）：本体、资产库、自动化、连接与能力。所有角色一样：
 * - 「自动化」：按时间的自动化与本体自动规则的统一列表，名字后面是数量（不是待办角标）；
 * - Agent 编辑页（#/agents/:id）归在「连接与能力」下；
 * - 「连接与能力」「本体」对成员、查看者也可见，编辑按钮在各页里按角色显示。
 */
export function teamNav(): TeamNavItem[] {
  return [
    { key: "ontology", label: t("本体"), icon: Network, route: { name: "ontology" }, active: (r) => r.name === "ontology" || r.name === "ontologyCore" || r.name === "ontologyScene" },
    { key: "assets", label: t("资产库"), icon: FileCode, route: { name: "assets" }, active: (r) => r.name === "assets" || r.name === "asset" || r.name === "images" },
    { key: "automations", label: t("kind::自动化"), icon: AlarmClock, route: { name: "automations" }, active: (r) => r.name === "automations" || r.name === "automation" },
    { key: "connections", label: t("连接与能力"), icon: Plug, route: { name: "connections", tab: "integrations" }, active: (r) => r.name === "connections" || r.name === "agent" },
  ];
}

/**
 * 「工作空间」菜单「Kumi 自带」组的各项（静态稿 01，在「固定的应用」上面）：落地页、表单、企划（顺序同 shared/modules/registry.ts）。菜单里只列开着的（src/features/modules/entries.ts），
 * 这张表给界面配置（提到侧栏）、页名、当前页判断用。module 是对应的模块 id（关掉的模块提到侧栏的也不显示）。
 */
export function moduleNav(): (TeamNavItem & { key: ModuleNavKey; module: ModuleId })[] {
  return [
    { key: "landingPages", module: "landing_page", label: t("kind::落地页"), icon: LayoutPanelTop, route: { name: "landingPages" }, active: (r) => r.name === "landingPages" || r.name === "landingPageNew" || r.name === "landingPageEdit" },
    { key: "forms", module: "form", label: t("kind::表单"), icon: ClipboardList, route: { name: "forms" }, active: (r) => r.name === "forms" || r.name === "formNew" || r.name === "formEdit" },
    { key: "plans", module: "plan", label: t("kind::企划"), icon: Lightbulb, route: { name: "plans" }, active: (r) => r.name === "plans" || r.name === "planNew" || r.name === "planEdit" },
  ];
}

/** 所有能提到侧栏的入口（界面配置按键找名字、图标、路由） */
export const allNavItems = (): TeamNavItem[] => [...teamNav(), ...moduleNav()];

/** 「工作空间」菜单里直接列几个固定的应用（按固定顺序）；其余在「全部应用 → 已安装」 */
export const WORKSPACE_PINNED_VISIBLE = 3;

/** 「全部应用」（原「探索应用」页）在当前页上：应用目录、商店 */
export const isAppsPage = (r: Route) => r.name === "apps" || r.name === "store";

export type WorkspaceMenuModel = {
  /** 菜单里列的应用：前 WORKSPACE_PINNED_VISIBLE 个固定的应用；正在看的应用不在里面时（没固定，或固定在第 4 个以后）接在后面，temp 标出没固定的那个 */
  apps: (AppMenuInfo & { temp?: true })[];
  /** 当前页属于工作空间里的哪一项（给「工作空间」行高亮、副标题写「工作空间 · 本体」）；不属于时 null */
  current: { key: TeamNavItem["key"] | "apps" | "app"; label: string } | null;
};

/**
 * 「工作空间」菜单与那一行的状态（纯函数，侧栏、图标栏、测试共用）。
 * openApp：应用页登记的当前应用（useCurrentApp）；详情还没加载完时是 null，这时从固定的应用里找名字。
 */
export function workspaceMenuModel(route: Route, pinned: PinnedApp[], openApp: AppMenuInfo | null): WorkspaceMenuModel {
  const sorted = [...pinned].sort((a, b) => a.position - b.position);
  const apps: WorkspaceMenuModel["apps"] = sorted.slice(0, WORKSPACE_PINNED_VISIBLE).map(pinnedInfo);
  const ref = appRouteRef(route);
  let current: WorkspaceMenuModel["current"] = null;
  // Kumi 自带模块的页面（列表、新建、编辑器）也属于工作空间：「工作空间 · 表单」
  const team = allNavItems().find((i) => i.active(route));
  if (team) current = { key: team.key, label: team.label };
  else if (isAppsPage(route)) current = { key: "apps", label: t("全部应用") };
  else if (ref) {
    const pin = sorted.find((p) => p.ref === ref);
    const info = pin ? pinnedInfo(pin) : openApp?.ref === ref ? { ...openApp, pinned: false } : null;
    if (info && !apps.some((a) => a.ref === ref)) apps.push(pin ? info : { ...info, temp: true });
    current = { key: "app", label: info?.name ?? t("nav::应用") };
  }
  return { apps, current };
}
