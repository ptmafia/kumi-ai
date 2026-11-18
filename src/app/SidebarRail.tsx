import { useRef, useState, type ReactNode } from "react";
import { Clock, MessagesSquare, PanelLeftOpen, Search } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import { KumiMark } from "@/components/brand/KumiLogo";
import { AppItemMenu, setAppPinned } from "@/features/apps/AppItemMenu";
import { homeOf } from "@/features/apps/appMenu";
import { appRouteRef, isMenuKey, useCurrentApp, type AppMenuInfo } from "@/features/apps/appMenu";
import { canEdit } from "./permissions";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { AccountMenu } from "./AccountMenu";
import { NewConversationButton } from "./NewConversationButton";
import { NotificationBell } from "./NotificationsPopover";
import { searchShortcut } from "./search";
import { workspaceMenuModel } from "./sidebarNav";
import { WorkspaceRailButton } from "./WorkspaceMenu";
import { useDecisionBadge } from "@/features/decisions/badge";
import { badgeLabel } from "@/features/decisions/model";
import { nextUnreadSession, unreadForTitle } from "./unread";
import { go } from "./useRoute";
import { promotedActive, promotedItems, promotedRoute, type PromotedItem } from "@/features/ui-config/model";
import { enabledModuleIds } from "@/features/modules/entries";
import { useModules } from "@/features/modules/useModules";
import { useIsNew } from "@/features/ui-config/live";
import type { Route } from "./routes";

export function RailButton({
  label,
  onClick,
  children,
  keyshortcuts,
  hint,
  active = false,
  toggle = false,
  className,
  caption,
  uiNew = false,
}: {
  /** 界面配置里刚加上 / 刚挪过（短暂高亮，src/features/ui-config/live.ts） */
  uiNew?: boolean;
  /**
   * 图标下面的一行小字（乔布斯评审 P2-11：1024 宽收成图标栏后，第一次用的人分不清「本体 / 资产库 / 自动化」的图标）：
   * 「对话」「工作空间」带上，悬停提示照旧
   */
  caption?: string;
  label: string;
  onClick: () => void;
  children: ReactNode;
  keyshortcuts?: string;
  hint?: string;
  active?: boolean;
  /** 展开 / 收起切换按钮（SidebarFrame 切换后把焦点交给它） */
  toggle?: boolean;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-current={active ? "page" : undefined}
          aria-keyshortcuts={keyshortcuts}
          data-sidebar-toggle={toggle || undefined}
          onClick={onClick}
          data-rail-caption={caption ? "" : undefined}
          data-ui-new={uiNew ? "" : undefined}
          className={cn("relative", caption && "h-auto w-15 flex-col gap-0.5 px-0.5 py-1", active && "bg-selected text-ink hover:bg-selected", className)}
        >
          {children}
          {caption && (
            <span aria-hidden className="w-full truncate text-center text-micro font-normal">
              {caption}
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        {label}
        {hint && <kbd className="ml-2 font-sans opacity-70">{hint}</kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

const Divider = () => <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-border-strong" />;

/**
 * 收起后的 64px 图标栏（不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件），与展开的侧栏同一套（方案 D）：
 * 展开、通知铃铛、新会话、搜索 →「等你处理」（只在有的时候出现）→「对话」（去全部会话；有新结果时图标上一个墨靛点，
 * 点了去最新的那个）→ 底部「工作空间」（同一个菜单，向右弹出）→ 账号头像。
 * 在应用页上，「工作空间」上面多一个当前应用的图标（高亮，右键 / Shift+F10 打开应用菜单——应用页没有外框条）。
 */
export function SidebarRail({
  data,
  route,
  refresh,
  onExpand,
  onSearch,
  onSignedOut = () => {},
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onExpand: () => void;
  onSearch: () => void;
  onSignedOut?: () => void;
}) {
  const shortcut = searchShortcut();
  const decisions = useDecisionBadge(data);
  const currentSessionId = route.name === "chat" ? route.sessionId : null;
  // 新结果数与标签页标题同一个口径（正在看的、在等你处理的不算）
  const unread = unreadForTitle(data, currentSessionId);
  const current = useCurrentApp();
  const model = workspaceMenuModel(route, data.apps?.pinned ?? [], current?.info ?? null);
  const openRef = appRouteRef(route);
  const app = openRef ? (model.apps.find((a) => a.ref === openRef) ?? null) : null;
  const modulesOn = enabledModuleIds(useModules(data.workspace.id));
  return (
    <aside className="flex h-full w-16 shrink-0 flex-col items-center gap-1 overflow-y-auto bg-surface-2 py-2.5">
      {/* 收起时只放标志（展开时是标志 + 字标） */}
      <span className="flex size-8 shrink-0 items-center justify-center">
        <KumiMark size={20} title="Kumi" />
      </span>
      <RailButton label={t("展开侧栏")} onClick={onExpand} toggle>
        <PanelLeftOpen />
      </RailButton>
      {/* 与展开时标题栏的铃铛一致：红点带数量，点开就地弹出通知面板 */}
      <NotificationBell unread={data.unreadNotifications ?? 0} refresh={refresh} side="right" />
      <NewConversationButton role={data.workspace.role} variant="icon" />
      <RailButton label={t("搜索")} hint={shortcut.hint} keyshortcuts={shortcut.aria} onClick={onSearch}>
        <Search />
      </RailButton>
      {(decisions.show || route.name === "decisions") && (
        <RailButton label={badgeLabel(decisions)} onClick={() => go({ name: "decisions" })}>
          <Clock />
          {/* 数量在名字和悬停提示里（「N 项等你处理」），图标上只放一个点，与通知的未读点一致；只剩不急的不放点 */}
          {!!decisions.text && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-warn-fg" />}
        </RailButton>
      )}
      {/* 「对话」入口：展开时的对话列表收起后就是它。有新结果时名字写数量、图标上一个墨靛点（与会话行「有新结果」同色），点了去最新的那个 */}
      {unread > 0 ? (
        <RailButton
          label={t("{n} 个新结果", { n: unread })}
          caption={t("rail::会话")}
          onClick={() => {
            const s = nextUnreadSession(data, currentSessionId);
            go(s ? { name: "chat", sessionId: s.id } : { name: "sessions" });
          }}
        >
          <MessagesSquare />
          <span aria-hidden data-rail-unread className="absolute top-1 right-3 size-2 rounded-full bg-accent-ink" />
        </RailButton>
      ) : (
        <RailButton label={t("全部会话")} caption={t("rail::会话")} active={route.name === "sessions"} onClick={() => go({ name: "sessions" })}>
          <MessagesSquare />
        </RailButton>
      )}
      {/* 界面配置资产：提到侧栏的入口与应用（与展开时同一组、同一顺序；刚加上的短暂高亮） */}
      {promotedItems(data, modulesOn).map((item) => (
        <RailPromoted key={item.id} item={item} route={route} />
      ))}
      <div className="mt-auto flex flex-col items-center gap-1 pt-1">
        {app && <RailApp app={{ ...app, pinned: !app.temp, onHome: homeOf(data, app.ref) }} active canEditWorkspace={canEdit(data.workspace.role)} refresh={refresh} />}
        <WorkspaceRailButton data={data} route={route} />
        <Divider />
        {/* 底部是账号头像（悬停提示名字与工作空间），点开就是展开时的账号菜单，向右弹出 */}
        <AccountMenu data={data} refresh={refresh} onSignedOut={onSignedOut} compact />
      </div>
    </aside>
  );
}

/** 图标栏里提到侧栏的一项：图标下一行小字是名字（与「会话」「工作空间」一致） */
function RailPromoted({ item, route }: { item: PromotedItem; route: Route }) {
  const isNew = useIsNew(item.id);
  const label = item.kind === "nav" ? item.nav.label : item.name;
  return (
    <RailButton label={label} caption={label} active={promotedActive(item, route)} onClick={() => go(promotedRoute(item))} uiNew={isNew}>
      {item.kind === "nav" ? <item.nav.icon /> : <AppIcon name={item.name} iconUrl={item.iconUrl} className="size-4" />}
    </RailButton>
  );
}

/** 图标栏里的一个应用：点开应用；右键、Shift+F10 / 菜单键打开与展开时同一个菜单（向右弹出） */
function RailApp({ app, active, canEditWorkspace, refresh }: { app: AppMenuInfo; active: boolean; canEditWorkspace: boolean; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={wrap}
      className="relative"
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(true);
      }}
      onKeyDown={(e) => {
        if (!isMenuKey(e)) return;
        e.preventDefault();
        setOpen(true);
      }}
    >
      <RailButton
        label={app.pinned ? app.name : t("{name}（正在查看）", { name: app.name })}
        active={active}
        keyshortcuts="Shift+F10 ContextMenu"
        onClick={() => go({ name: "app", ref: app.ref })}
        className={app.pinned ? undefined : "border border-dashed border-ink-4/50"}
      >
        <AppIcon name={app.name} iconUrl={app.iconUrl} className="size-4" />
      </RailButton>
      <AppItemMenu
        app={app}
        canEditWorkspace={canEditWorkspace}
        open={open}
        onOpenChange={setOpen}
        side="right"
        onPin={(v) => void setAppPinned(app.ref, v, refresh)}
        returnFocus={() => wrap.current?.querySelector("button") ?? null}
      >
        <span aria-hidden className="pointer-events-none absolute top-0 right-0 size-0" />
      </AppItemMenu>
    </div>
  );
}
