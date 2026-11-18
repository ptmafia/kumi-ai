import { useEffect, useRef, useState } from "react";
import { Check, ChevronsUpDown, Compass, LayoutGrid, MoreHorizontal } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AppIcon } from "@/features/apps/AppIcon";
import { AppItemMenu, setAppPinned } from "@/features/apps/AppItemMenu";
import { homeOf } from "@/features/apps/appMenu";
import { appRouteRef, isMenuKey, useCurrentApp } from "@/features/apps/appMenu";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { canEdit } from "./permissions";
import { isAppsPage, teamNav, workspaceMenuModel, type WorkspaceMenuModel } from "./sidebarNav";
import { MODULE_ICON, moduleOfRoute, workspaceModuleItems } from "@/features/modules/entries";
import { refreshModules, useModules } from "@/features/modules/useModules";
import { go } from "./useRoute";
import type { Route } from "./routes";

/** 「工作空间」这一行的名字：在工作空间里的某一页时写「工作空间 · 本体」，不让人迷路 */
export const workspaceRowLabel = (current: WorkspaceMenuModel["current"]) => (current ? t("工作空间 · {name}", { name: current.label }) : t("nav::工作空间"));

/**
 * 「工作空间」菜单的内容（方案 D）：本体、资产库、自动化（数量）、连接与能力 → 分隔线 →「Kumi 自带」（开着的官方模块：落地页、表单，带数量；静态稿 01）
 * →「固定的应用」（最多 3 个，按固定顺序；
 * 正在看的应用不在里面时接在后面，没固定的标「正在查看」）→「全部应用」（原「探索应用」页）。当前页那一项打勾、aria-current。
 * 键盘：Radix 菜单——打开后焦点在第一项，↑↓ 移动、首字母跳转、Enter 打开、Esc 关闭并把焦点还给「工作空间」行。
 */
export function WorkspaceMenuItems({ data, route, model }: { data: Bootstrap; route: Route; model: WorkspaceMenuModel }) {
  const openRef = appRouteRef(route);
  const mark = (active: boolean) => (active ? { "aria-current": "page" as const, "data-current": "" } : {});
  const item = "gap-2.5 data-[current]:font-medium";
  const tick = (active: boolean) => <Check aria-hidden className={cn("size-3.5 text-ink-2", active ? "visible" : "invisible")} />;
  // 菜单每次打开时重取一次模块清单：数量随新建 / 删除变，所有者刚在设置里开关过也能马上看到
  const ws = data.workspace.id;
  useEffect(() => void refreshModules(ws), [ws]);
  const modules = workspaceModuleItems(useModules(ws));
  const currentModule = moduleOfRoute(route);
  return (
    <>
      {teamNav().map((nav) => {
        const active = nav.active(route);
        const count = nav.key === "automations" ? (data.automations ?? 0) : 0;
        return (
          <DropdownMenuItem key={nav.key} data-nav={nav.key} {...mark(active)} className={item} onSelect={() => go(nav.route)}>
            <nav.icon className="text-ink-3" />
            <span className="min-w-0 flex-1 truncate">{nav.label}</span>
            {count > 0 && <span className="text-caption text-ink-4 tabular-nums">{count}</span>}
            {tick(active)}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
      {modules.length > 0 && <DropdownMenuLabel className="pt-1 pb-0.5 text-micro">{t("Kumi 自带")}</DropdownMenuLabel>}
      {modules.map((m) => {
        const active = currentModule === m.id;
        const Icon = MODULE_ICON[m.id];
        return (
          <DropdownMenuItem key={m.id} data-module={m.id} {...mark(active)} className={item} onSelect={() => go(m.route)}>
            <Icon className="text-accent-ink" />
            <span className="min-w-0 flex-1 truncate">{m.label}</span>
            {m.count > 0 && <span className="text-caption text-ink-4 tabular-nums">{m.count}</span>}
            {tick(active)}
          </DropdownMenuItem>
        );
      })}
      {model.apps.length > 0 && <DropdownMenuLabel className="pt-1 pb-0.5 text-micro">{t("固定的应用")}</DropdownMenuLabel>}
      {model.apps.map((app) => {
        const active = openRef === app.ref;
        return (
          <DropdownMenuItem key={app.ref} data-app={app.ref} {...mark(active)} className={item} onSelect={() => go({ name: "app", ref: app.ref })}>
            <AppIcon name={app.name} iconUrl={app.iconUrl} />
            <span className="min-w-0 flex-1 truncate">{app.name}</span>
            {app.temp && <span className="shrink-0 text-micro text-ink-3">{t("正在查看")}</span>}
            {!app.available && <span className="shrink-0 text-micro text-ink-3">{app.unavailable === "offline" ? t("已停用") : t("不可用")}</span>}
            {tick(active)}
          </DropdownMenuItem>
        );
      })}
      {/* 有「Kumi 自带」组时「全部应用」单独隔开（静态稿 01），不像是模块组里的一项 */}
      {modules.length > 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem data-nav="apps" {...mark(isAppsPage(route))} className={item} onSelect={() => go({ name: "apps", tab: "discover" })}>
        <Compass className="text-ink-3" />
        <span className="min-w-0 flex-1 truncate">{t("全部应用")}</span>
        {tick(isAppsPage(route))}
      </DropdownMenuItem>
    </>
  );
}

const ROW =
  "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus data-[state=open]:bg-selected [&>svg]:size-4 [&>svg]:shrink-0";
const ACTIVE_ROW = "bg-selected font-medium text-ink hover:bg-selected before:absolute before:inset-y-2 before:-left-2.5 before:w-[3px] before:rounded-r-full before:bg-accent-ink";

/**
 * 展开侧栏（和窄屏抽屉）底部、账号行上方的「工作空间」一行：点开向上弹出菜单。
 * 在应用页上，行尾有当前应用的 ⋯（接着改、固定、分享、版本、新窗口、设置——应用页没有外框条，这些只在这里和 ⌘K），
 * 右键、Shift+F10 / 菜单键在这一行上也打开它。
 */
export function WorkspaceRow({ data, route, refresh }: { data: Bootstrap; route: Route; refresh: () => Promise<void> }) {
  const open = useCurrentApp();
  const model = workspaceMenuModel(route, data.apps?.pinned ?? [], open?.info ?? null);
  const openRef = appRouteRef(route);
  const app = openRef ? (model.apps.find((a) => a.ref === openRef) ?? null) : null;
  const [appMenu, setAppMenu] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const fromRow = useRef(false);
  const openAppMenu = () => {
    fromRow.current = true;
    setAppMenu(true);
  };
  return (
    <div className="group relative">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            ref={row}
            type="button"
            data-workspace-row
            aria-keyshortcuts={app ? "Shift+F10 ContextMenu" : undefined}
            onContextMenu={(e) => {
              if (!app) return;
              e.preventDefault();
              openAppMenu();
            }}
            onKeyDown={(e) => {
              if (!app || !isMenuKey(e)) return;
              e.preventDefault();
              openAppMenu();
            }}
            className={cn(ROW, model.current && ACTIVE_ROW, app && "pr-9")}
          >
            <LayoutGrid />
            {/* 主名不截断（日文「ワークスペース」较长，走查：曾被截成「ワー…」）；放不下时截断的是后面的当前页名或小字 */}
            <span className="shrink-0">{t("nav::工作空间")}</span>
            {model.current ? (
              <span className="-ml-1.5 min-w-0 flex-1 truncate font-normal text-ink-2">{`· ${model.current.label}`}</span>
            ) : (
              /* 没在工作空间里的页面时，一行小字告诉第一次用的人里面有什么（靠右，贴着箭头） */
              <span className="min-w-0 flex-1 truncate text-right text-micro text-ink-4">{t("nav::本体 · 应用 · 自动化")}</span>
            )}
            {!app && <ChevronsUpDown aria-hidden className="size-3.5! text-ink-3" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" collisionPadding={8} className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
          <WorkspaceMenuItems data={data} route={route} model={model} />
        </DropdownMenuContent>
      </DropdownMenu>
      {app && (
        <AppItemMenu
          app={{ ...app, pinned: !app.temp, onHome: homeOf(data, app.ref) }}
          canEditWorkspace={canEdit(data.workspace.role)}
          open={appMenu}
          onOpenChange={setAppMenu}
          align="end"
          onPin={(v) => void setAppPinned(app.ref, v, refresh)}
          returnFocus={() => {
            const r = fromRow.current;
            fromRow.current = false;
            return r ? row.current : null;
          }}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("应用操作 · {name}", { name: app.name })}
            className="absolute top-0.5 right-0.5 size-7 data-[state=open]:bg-surface data-[state=open]:ring-1 data-[state=open]:ring-border-strong"
          >
            <MoreHorizontal />
          </Button>
        </AppItemMenu>
      )}
    </div>
  );
}

/**
 * 收起的图标栏里的「工作空间」按钮（图标下一行小字）：同一个菜单，向右弹出。当前页在工作空间里时高亮，
 * 悬停提示与读屏写「工作空间 · 本体」。
 */
export function WorkspaceRailButton({ data, route }: { data: Bootstrap; route: Route }) {
  const open = useCurrentApp();
  const model = workspaceMenuModel(route, data.apps?.pinned ?? [], open?.info ?? null);
  const label = workspaceRowLabel(model.current);
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              data-rail-caption=""
              data-workspace-row
              className={cn("relative h-auto w-15 flex-col gap-0.5 px-0 py-1 data-[state=open]:bg-selected", model.current && "bg-selected text-ink hover:bg-selected")}
            >
              <LayoutGrid />
              <span aria-hidden className="w-full truncate text-center text-micro font-normal">
                {t("rail::工作空间")}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" collisionPadding={8} className="w-60">
        <WorkspaceMenuItems data={data} route={route} model={model} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
