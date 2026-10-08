import type { ReactNode } from "react";
import { Bell, Clock, Compass, MoreHorizontal, PanelLeftOpen, Search, Settings } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import { PINNED_VISIBLE } from "@/features/apps/AppSidebarSection";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY, settingsEntryVisible } from "@/features/settings/nav";
import { NewConversationButton } from "./NewConversationButton";
import { NotificationsPopover } from "./NotificationsPopover";
import { searchShortcut } from "./search";
import { teamNav } from "./sidebarNav";
import { nextPendingSession, pendingApprovalCount } from "./sessions";
import { go } from "./useRoute";
import type { Route } from "./routes";

export function RailButton({
  label,
  onClick,
  children,
  keyshortcuts,
  hint,
  active = false,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  keyshortcuts?: string;
  hint?: string;
  active?: boolean;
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
 * 顶部（展开、新会话、搜索、通知）→ 团队（按角色裁剪）→ 应用（固定的应用、探索应用）→ 底部「设置」。「最近」的会话收起时不显示。
 */
export function SidebarRail({
  data,
  route,
  refresh,
  onExpand,
  onSearch,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onExpand: () => void;
  onSearch: () => void;
}) {
  const shortcut = searchShortcut();
  const pending = pendingApprovalCount(data.sessions, data.runs);
  const pinned = [...(data.apps?.pinned ?? [])].sort((a, b) => a.position - b.position);
  return (
    <aside className="flex h-full w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto bg-surface-2 py-2.5">
      <RailButton label={t("展开侧栏")} onClick={onExpand}>
        <PanelLeftOpen />
      </RailButton>
      <NewConversationButton role={data.workspace.role} variant="icon" />
      <RailButton label={t("搜索")} hint={shortcut.hint} keyshortcuts={shortcut.aria} onClick={onSearch}>
        <Search />
      </RailButton>
      <NotificationsPopover unread={data.unreadNotifications ?? 0} refresh={refresh}>
        {(n) => (
          <Button variant="ghost" size="icon-sm" className="relative" aria-label={n > 0 ? t("通知（{n} 条未读）", { n }) : t("通知")}>
            <Bell />
            {n > 0 && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-accent-ink" />}
          </Button>
        )}
      </NotificationsPopover>
      {pending > 0 && (
        <RailButton
          label={t("{n} 项待确认", { n: pending })}
          onClick={() => {
            const s = nextPendingSession(data.sessions, data.runs);
            if (s) go({ name: "chat", sessionId: s.id });
          }}
        >
          <Clock />
          {/* 数量在名字和悬停提示里（「N 项待确认」），图标上只放一个点，与通知的未读点一致 */}
          <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-warn-fg" />
        </RailButton>
      )}
      <Divider />
      {teamNav(data.workspace.role).map((item) => (
        <RailButton key={item.key} label={item.label} active={item.active(route)} onClick={() => go(item.route)}>
          <item.icon />
        </RailButton>
      ))}
      <Divider />
      {pinned.slice(0, PINNED_VISIBLE).map((p) => (
        <RailButton key={p.ref} label={p.name} active={route.name === "app" && route.ref === p.ref} onClick={() => go({ name: "app", ref: p.ref })}>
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
      {settingsEntryVisible(data.workspace.role, !!data.isPlatformAdmin) && (
        <div className="mt-auto pt-1">
          <RailButton label={SETTINGS_ENTRY} active={route.name === "settings" || route.name === "store"} onClick={() => go({ name: "settings", tab: "models" })}>
            <Settings />
          </RailButton>
        </div>
      )}
    </aside>
  );
}
