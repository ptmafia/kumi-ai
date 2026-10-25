/**
 * 应用的「⋯」菜单与应用页外框（docs/ui-patterns.md「应用页与应用菜单」）：应用页没有 Kumi 的外框条，
 * 应用自己的页头（SDK 的标准页头）占满内容区；原来外框条上的操作都在侧边栏应用条目的 ⋯ / 右键菜单里，
 * 「接着改」另有快捷键 E 和 ⌘K。这里是纯逻辑（菜单项按权限显隐、可见范围的短标签、快捷键判断）和
 * 「当前打开的应用」的小仓库：应用页把详情与处理函数登记进来，侧边栏（临时条目、菜单）与 ⌘K 读它。
 * 「分享与可见范围」「版本历史」「应用设置与权限」去应用设置页（#/apps/<ref>/settings，锚点 sharing / versions / permissions）；
 * 「接着改」打开应用页上的同一个「接着改」对话框。
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AppDetail, AppRef, Bootstrap, PinnedApp } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { toHash, type AppSettingsSection, type Route } from "@/app/routes";
import { t } from "@/lib/i18n";

/** 菜单要的应用信息：侧边栏固定的应用（bootstrap）或当前打开的应用（应用页的详情）都能给 */
export type AppMenuInfo = Pick<PinnedApp, "ref" | "name" | "iconUrl" | "source" | "version" | "visibility" | "canEdit" | "mine" | "available" | "unavailable"> & {
  /** 装了才有固定 / 取消固定、权限（没装的在授权页里） */
  installed: boolean;
  pinned: boolean;
  /** 放在了首页（界面资产的 home.pins，h 流 2.5）；不给 = 这里不提供「放到首页」（查看者、没有首页的地方） */
  onHome?: boolean;
};

export type AppMenuAction = "iterate" | "pin" | "unpin" | "home-add" | "home-remove" | "share" | "versions" | "open-window" | "settings";
export type AppMenuItem = { action: AppMenuAction; label: string; /** 右侧的补充：快捷键、当前范围、版本号 */ hint?: string; /** 分隔线后（设置一组） */ separated?: boolean };

/** 可见范围的短标签（菜单右侧、设置对话框） */
export function scopeShortLabel(visibility: AppMenuInfo["visibility"]): string {
  if (visibility === "workspace") return t("app-scope::工作空间");
  if (visibility === "folder") return t("app-scope::跟随目录");
  if (visibility === "store") return t("app-scope::应用商店");
  return t("app-scope::仅自己");
}

/** 这个应用放没放在首页（查看者没有首页输入框与「今天」：undefined，菜单里不出现「放到首页」） */
export const homeOf = (data: Pick<Bootstrap, "workspace" | "ui">, ref: string): boolean | undefined => (data.workspace.role === "viewer" ? undefined : (data.ui?.home ?? []).some((x) => x.ref === ref));

/** 能「接着改」：本空间的应用、对它有编辑权、工作空间角色不是查看者（查看者不能发起会话） */
export const canIterate = (app: Pick<AppMenuInfo, "source" | "canEdit">, canEditWorkspace: boolean) => app.source === "workspace" && app.canEdit && canEditWorkspace;

/**
 * ⋯ 菜单的条目（顺序固定，没有权限的不显示、不置灰）：
 * 接着改（E）→ 固定 / 取消固定 → 分享与可见范围（作者）→ 版本历史（空间应用）→ 在新窗口打开 → 分隔线 → 应用设置与权限。
 * 设置一组：有编辑权的人是「应用设置与权限」（名称、地址、模板、上架、权限、卸载）；装了但不能编辑的人只有「应用权限」
 * （撤销 / 恢复权限、给 Agent 的工具、卸载——这些是安装者自己的，不能因为没有编辑权就丢掉）。
 */
export function appMenuItems(app: AppMenuInfo, opts: { canEditWorkspace: boolean }): AppMenuItem[] {
  const out: AppMenuItem[] = [];
  if (canIterate(app, opts.canEditWorkspace)) out.push({ action: "iterate", label: t("接着改"), hint: "E" });
  if (app.installed) out.push(app.pinned ? { action: "unpin", label: t("取消固定") } : { action: "pin", label: t("固定") });
  // 放到首页（「今天」下面，每天打开就能看）：打得开的应用才有
  if (app.onHome !== undefined && app.available) out.push(app.onHome ? { action: "home-remove", label: t("从首页拿掉") } : { action: "home-add", label: t("放到首页") });
  if (app.source === "workspace" && app.mine) out.push({ action: "share", label: t("分享与可见范围"), hint: scopeShortLabel(app.visibility) });
  if (app.source === "workspace") out.push({ action: "versions", label: t("版本历史"), hint: `v${app.version}` });
  out.push({ action: "open-window", label: t("在新窗口打开") });
  if (app.installed && app.canEdit && app.source === "workspace") out.push({ action: "settings", label: t("应用设置与权限"), separated: true });
  else if (app.installed) out.push({ action: "settings", label: t("应用权限"), separated: true });
  return out;
}

/** 菜单项去哪：分享、版本、设置都是应用设置页（带锚点）；没装的人的「应用权限」也在那里 */
export function menuRoute(app: Pick<AppMenuInfo, "ref" | "canEdit" | "source">, action: "share" | "versions" | "settings"): Route {
  const section: AppSettingsSection | undefined = action === "share" ? "sharing" : action === "versions" ? "versions" : app.canEdit && app.source === "workspace" ? undefined : "permissions";
  return { name: "appSettings", ref: app.ref, ...(section ? { section } : {}) };
}

/** 应用页的详情 → 菜单信息（当前打开的应用、临时条目用） */
export const detailInfo = (d: AppDetail): AppMenuInfo => ({
  ref: d.ref,
  name: d.name,
  ...(d.iconUrl ? { iconUrl: d.iconUrl } : {}),
  source: d.source,
  version: d.version,
  visibility: d.visibility,
  canEdit: d.canEdit,
  mine: d.mine,
  available: d.available,
  ...(d.unavailable ? { unavailable: d.unavailable } : {}),
  installed: d.install.installed,
  pinned: d.install.pinned,
});

/** 固定的应用 → 菜单信息 */
export const pinnedInfo = (p: PinnedApp): AppMenuInfo => ({ ...p, installed: true, pinned: true });

// ---------- 当前打开的应用（应用页登记） ----------

/** 应用页能就地做的事：「接着改」对话框在应用页里 */
export type AppPageHandlers = { iterate?: () => void };
type Current = { info: AppMenuInfo; handlers: AppPageHandlers } | null;

let current: Current = null;
let pending: { ref: AppRef; action: keyof AppPageHandlers } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** 应用页加载完详情后登记；离开（卸载）时传 null。登记时如果有等着这个应用的操作（从侧边栏 / ⌘K 点进来的），马上执行 */
export function setCurrentApp(next: Current): void {
  current = next;
  emit();
  if (next && pending?.ref === next.info.ref) {
    const run = next.handlers[pending.action];
    pending = null;
    run?.();
  }
}
export const currentApp = (): Current => current;
/** 侧边栏、⌘K 读当前打开的应用 */
export const useCurrentApp = (): Current => useSyncExternalStore(subscribe, currentApp, currentApp);

/**
 * 在某个应用上「接着改」（菜单、⌘K、快捷键 E 都走这里）：正打开着它就直接打开对话框；
 * 否则先打开它的应用页，详情加载完由 setCurrentApp 接着做——和应用页上的同一个入口、同一个对话框。
 */
export function requestAppAction(ref: AppRef, action: keyof AppPageHandlers): void {
  const c = current;
  if (c && c.info.ref === ref && c.handlers[action]) {
    c.handlers[action]!();
    return;
  }
  pending = { ref, action };
  go({ name: "app", ref });
}

/** 在新窗口打开 Kumi 里的这个应用页（应用自己的地址离开 Kumi 连不上，所以开的是 Kumi 的应用页） */
export function openAppInNewWindow(ref: AppRef): void {
  window.open(`${location.origin}${location.pathname}${toHash({ name: "app", ref })}`, "_blank", "noopener");
}

// ---------- 快捷键 ----------

export type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean; isComposing?: boolean; repeat?: boolean };
export type TargetLike = { tagName?: string; isContentEditable?: boolean; closest?: (sel: string) => unknown } | null;

/**
 * 应用页上按 E = 接着改：不带修饰键；焦点在输入框 / 文本框 / 下拉 / 可编辑区域里不算（在打字）；
 * 焦点在应用的 iframe 里时按键本来就到不了 Kumi；有对话框或菜单开着时也不算（那里的 E 属于它们）。
 */
export function isIterateShortcut(e: KeyLike, target: TargetLike): boolean {
  if (e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== "e") return false;
  if (!target) return true;
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|IFRAME)$/i.test(target.tagName ?? "")) return false;
  if (target.closest?.('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return false;
  return true;
}

/** 打开条目菜单的键：Shift+F10、菜单键（ContextMenu） */
export const isMenuKey = (e: Pick<KeyLike, "key" | "shiftKey">) => e.key === "ContextMenu" || (e.key === "F10" && !!e.shiftKey);

/**
 * 应用页登记自己（详情加载完）：侧边栏的临时条目与菜单、⌘K 读它；能接着改时登记处理函数并接上快捷键 E。
 * 离开应用页（卸载）时清掉。iterate 不给 = 现在不能接着改（没权限、授权页上、不可用）。
 */
export function useAppPageChrome(detail: AppDetail | null, iterate: (() => void) | undefined): void {
  const run = useRef(iterate);
  run.current = iterate;
  const info = detail ? detailInfo(detail) : null;
  const key = info ? JSON.stringify(info) : "";
  const can = !!iterate;
  useEffect(() => {
    if (!key) return;
    setCurrentApp({ info: JSON.parse(key) as AppMenuInfo, handlers: can ? { iterate: () => run.current?.() } : {} });
  }, [key, can]);
  useEffect(() => () => setCurrentApp(null), []);
  useEffect(() => {
    if (!can) return;
    const onKey = (e: KeyboardEvent) => {
      // 焦点在应用的 iframe 里时按键到不了这里；activeElement 是 iframe 时（刚点过应用）也不算
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (document.activeElement?.tagName === "IFRAME" || !isIterateShortcut(e, target)) return;
      e.preventDefault();
      run.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [can]);
}

/** 路由在哪个应用上（应用页或它的设置）：侧边栏高亮、临时条目用 */
export const appRouteRef = (route: Route): AppRef | null => (route.name === "app" || route.name === "appSettings" ? route.ref : null);
