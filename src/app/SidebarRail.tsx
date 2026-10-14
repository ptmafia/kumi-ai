import type { ReactNode } from "react";
import { Clock, Compass, MessagesSquare, MoreHorizontal, PanelLeftOpen, Search } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import { KumiMark } from "@/components/brand/KumiLogo";
import { PINNED_VISIBLE } from "@/features/apps/AppSidebarSection";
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
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  keyshortcuts?: string;
  hint?: string;
  active?: boolean;
  /** 展开 / 收起切换按钮（SidebarFrame 切换后把焦点交给它） */
  toggle?: boolean;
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
          className={cn("relative", active && "bg-selected text-ink hover:bg-selected")}
        >
          {children}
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
 * 收起后的 48px 图标栏（不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件）。分组与展开的侧栏一致（feat/sidebar）：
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
  return (
    <aside className="flex h-full w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto bg-surface-2 py-2.5">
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
        <RailButton key={item.key} label={item.label} active={item.active(route)} onClick={() => go(item.route)}>
          <item.icon />
        </RailButton>
      ))}
      <Divider />
      {pinned.slice(0, PINNED_VISIBLE).map((p) => (
        <RailButton key={p.ref} label={p.name} active={(route.name === "app" || route.name === "appSettings") && route.ref === p.ref} onClick={() => go({ name: "app", ref: p.ref })}>
          <AppIcon name={p.name} iconUrl={p.iconUrl} className="size-4" />
        </RailButton>
      ))}
      {pinned.length > PINNED_VISIBLE && (
        <RailButton label={t("更多应用（{n}）", { n: pinned.length - PINNED_VISIBLE })} onClick={() => go({ name: "apps", tab: "installed" })}>
          <MoreHorizontal />
        </RailButton>
      )}
      <RailButton label={t("探索应用")} active={route.name === "apps"} onClick={() => go({ name: "apps", tab: "discover" })}>
        <Compass />
      </RailButton>
      {/* 底部是账号头像（悬停提示名字与工作空间），点开就是展开时的账号菜单，向右弹出 */}
      <div className="mt-auto pt-1">
        <AccountMenu data={data} refresh={refresh} onSignedOut={onSignedOut} compact />
      </div>
    </aside>
  );
}
