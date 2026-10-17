import { useRef, useState, type ReactNode } from "react";
import { Clock, Compass, MessagesSquare, MoreHorizontal, PanelLeftOpen, Search } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import { KumiMark } from "@/components/brand/KumiLogo";
import { PINNED_VISIBLE } from "@/features/apps/AppSidebarSection";
import { AppItemMenu, setAppPinned } from "@/features/apps/AppItemMenu";
import { appRouteRef, isMenuKey, pinnedInfo, useCurrentApp, type AppMenuInfo } from "@/features/apps/appMenu";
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
import { teamNav } from "./sidebarNav";
import { nextPendingSession, pendingApprovalCount } from "./sessions";
import { nextUnreadSession, unreadForTitle } from "./unread";
import { go } from "./useRoute";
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
}: {
  /**
   * 图标下面的一行小字（乔布斯评审 P2-11：1024 宽收成图标栏后，第一次用的人分不清「本体 / 资产库 / 自动化」的图标）：
   * 团队分组与「探索应用」带上，悬停提示照旧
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

/** 图标栏小字：比导航名短，窄栏里一行放得下（悬停提示与读屏仍是完整的导航名） */
const RAIL_CAPTION: Record<ReturnType<typeof teamNav>[number]["key"], () => string> = {
  ontology: () => t("rail::本体"),
  assets: () => t("rail::资产库"),
  automations: () => t("rail::自动化"),
  connections: () => t("rail::连接"),
};

const Divider = () => <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-border-strong" />;

/**
 * 收起后的 64px 图标栏（团队分组与「探索应用」图标下带一行小字）（不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件）。分组与展开的侧栏一致（feat/sidebar）：
 * 顶部（展开、通知铃铛、新会话、搜索）→ 团队（按角色裁剪）→ 应用（固定的应用、探索应用）→ 底部账号头像（账号菜单）。「最近」的会话收起时不显示。
 * 「等你处理」与「新结果」（第四轮走查）在搜索下面各占一个按钮，只在有的时候出现：图标上一个点（等你处理琥珀、新结果墨靛，
 * 与展开时会话行的标记同色），数量写在名字和悬停提示里（「N 项等你处理」「N 个新结果」）。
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
  const pending = pendingApprovalCount(data.activeSessions);
  const currentSessionId = route.name === "chat" ? route.sessionId : null;
  // 新结果数与标签页标题同一个口径（正在看的、在等你处理的不算）
  const unread = unreadForTitle(data, currentSessionId);
  const pinned = [...(data.apps?.pinned ?? [])].sort((a, b) => a.position - b.position);
  const current = useCurrentApp();
  const editor = canEdit(data.workspace.role);
  const openRef = appRouteRef(route);
  const temp = openRef && current && current.info.ref === openRef && !pinned.some((p) => p.ref === openRef) ? { ...current.info, pinned: false } : null;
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
      {pending > 0 && (
        <RailButton
          label={t("{n} 项等你处理", { n: pending })}
          onClick={() => {
            const s = nextPendingSession(data.activeSessions);
            if (s) go({ name: "chat", sessionId: s.id });
          }}
        >
          <Clock />
          {/* 数量在名字和悬停提示里（「N 项等你处理」），图标上只放一个点，与通知的未读点一致 */}
          <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-warn-fg" />
        </RailButton>
      )}
      {unread > 0 && (
        <RailButton
          label={t("{n} 个新结果", { n: unread })}
          onClick={() => {
            const s = nextUnreadSession(data, currentSessionId);
            go(s ? { name: "chat", sessionId: s.id } : { name: "sessions" });
          }}
        >
          <MessagesSquare />
          {/* 与会话行「有新结果」的墨靛小点同色；数量在名字和悬停提示里 */}
          <span aria-hidden data-rail-unread className="absolute top-1 right-1 size-2 rounded-full bg-accent-ink" />
        </RailButton>
      )}
      <Divider />
      {teamNav().map((item) => (
        <RailButton key={item.key} label={item.label} caption={RAIL_CAPTION[item.key]()} active={item.active(route)} onClick={() => go(item.route)}>
          <item.icon />
        </RailButton>
      ))}
      <Divider />
      {pinned.slice(0, PINNED_VISIBLE).map((p) => (
        <RailApp key={p.ref} app={pinnedInfo(p)} active={openRef === p.ref} canEditWorkspace={editor} refresh={refresh} />
      ))}
      {/* 正在看的未固定应用：和展开时一样临时出现（虚线框），离开就消失 */}
      {temp && <RailApp app={temp} active temp canEditWorkspace={editor} refresh={refresh} />}
      {pinned.length > PINNED_VISIBLE && (
        <RailButton label={t("更多应用（{n}）", { n: pinned.length - PINNED_VISIBLE })} onClick={() => go({ name: "apps", tab: "installed" })}>
          <MoreHorizontal />
        </RailButton>
      )}
      <RailButton label={t("探索应用")} caption={t("rail::应用")} active={route.name === "apps"} onClick={() => go({ name: "apps", tab: "discover" })}>
        <Compass />
      </RailButton>
      {/* 底部是账号头像（悬停提示名字与工作空间），点开就是展开时的账号菜单，向右弹出 */}
      <div className="mt-auto pt-1">
        <AccountMenu data={data} refresh={refresh} onSignedOut={onSignedOut} compact />
      </div>
    </aside>
  );
}

/** 图标栏里的一个应用：点开应用；右键、Shift+F10 / 菜单键打开与展开时同一个菜单（向右弹出） */
function RailApp({ app, active, temp = false, canEditWorkspace, refresh }: { app: AppMenuInfo; active: boolean; temp?: boolean; canEditWorkspace: boolean; refresh: () => Promise<void> }) {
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
        label={temp ? t("{name}（正在查看）", { name: app.name }) : app.name}
        active={active}
        keyshortcuts="Shift+F10 ContextMenu"
        onClick={() => go({ name: "app", ref: app.ref })}
        className={temp ? "border border-dashed border-ink-4/50" : undefined}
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
