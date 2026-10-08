import { type ComponentProps, type ReactNode } from "react";
import { Bell, Clock, PanelLeftClose, Search, Settings } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BrandMark } from "./Brand";
import { NewConversationButton } from "./NewConversationButton";
import { searchShortcut } from "./search";
import { SessionList } from "./SessionList";
import { UserMenu } from "./UserMenu";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { patch, put } from "@/api";
import { toast } from "sonner";
import { AppSidebarSection } from "@/features/apps/AppSidebarSection";
import { go } from "./useRoute";
import { badgeText } from "./notifications";
import { nextPendingSession, pendingApprovalCount } from "./sessions";
import { NotificationsPopover } from "./NotificationsPopover";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY, settingsEntryVisible } from "@/features/settings/nav";
import { TEAM_SECTION, teamNav } from "./sidebarNav";

function NavItem({
  active,
  icon,
  children,
  badge,
  badgeTone = "accent",
  hint,
  ...rest
}: { active: boolean; icon: ReactNode; children: ReactNode; badge?: string; badgeTone?: "accent" | "warn"; hint?: string } & Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      {...rest}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus [&>svg]:size-4 [&>svg]:shrink-0",
        active &&
          "bg-selected font-medium text-ink hover:bg-selected before:absolute before:inset-y-2 before:-left-2.5 before:w-[3px] before:rounded-r-full before:bg-accent-ink",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {/* 快捷键提示只给看的人；读屏从 aria-keyshortcuts 读，不把「⌘K」拼进按钮名字 */}
      {hint && (
        <kbd aria-hidden className="font-sans text-micro text-ink-3">
          {hint}
        </kbd>
      )}
      {badge && (
        <span
          className={cn(
            "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-micro font-medium",
            badgeTone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-accent-ink text-ink-inverse",
          )}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

export function Sidebar({
  data,
  route,
  refresh,
  onCollapse,
  onSignedOut,
  onSearch,
  collapseLabel = t("收起侧栏"),
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onCollapse: () => void;
  onSignedOut: () => void;
  /** 打开搜索（对话框在 Shell 里：⌘K / Ctrl+K 在侧栏收起、窄屏时也要能用） */
  onSearch: () => void;
  /** 窄屏抽屉里这个按钮是「关闭菜单」 */
  collapseLabel?: string;
}) {
  const shortcut = searchShortcut();
  // 计数只在需要你处理时出现（feat/sidebar）：不放 Agent 总数；通知的未读数、等你确认的会话数
  const pending = pendingApprovalCount(data.sessions, data.runs);
  return (
    <aside className="flex h-full w-[252px] shrink-0 flex-col gap-px bg-surface-2 px-2.5 pt-2.5 pb-2">
      <div className="flex items-center gap-2 px-1.5 pt-1 pb-2.5">
        <BrandMark />
        <span className="font-brand text-heading font-semibold text-ink">Kumi</span>
        <Button variant="ghost" size="icon-sm" aria-label={collapseLabel} className="ml-auto" onClick={onCollapse}>
          <PanelLeftClose />
        </Button>
      </div>
      <NewConversationButton role={data.workspace.role} variant="sidebar" />
      <NavItem active={false} onClick={onSearch} icon={<Search />} aria-keyshortcuts={shortcut.aria} hint={shortcut.hint}>
        {t("搜索")}
      </NavItem>
      <NotificationsPopover unread={data.unreadNotifications ?? 0} refresh={refresh}>
        {(n) => (
          <NavItem active={false} icon={<Bell />} badge={n > 0 ? badgeText(n) : undefined} aria-label={n > 0 ? t("通知（{n} 条未读）", { n }) : t("通知")}>
            {t("通知")}
          </NavItem>
        )}
      </NotificationsPopover>
      {/* 与标签页标题的「（N 项待确认）」同一个数；点了去最近一个在等确认的会话（调试会话不在「最近」里，也从这里进） */}
      {pending > 0 && (
        <NavItem
          active={false}
          icon={<Clock />}
          badge={badgeText(pending)}
          badgeTone="warn"
          aria-label={t("{n} 项待确认", { n: pending })}
          onClick={() => {
            const s = nextPendingSession(data.sessions, data.runs);
            if (s) go({ name: "chat", sessionId: s.id });
          }}
        >
          {t("nav::待确认")}
        </NavItem>
      )}

      <p className="m-0 px-2.5 pt-3 pb-1 text-micro text-ink-3">{TEAM_SECTION}</p>
      {teamNav(data.workspace.role).map((item) => (
        <NavItem key={item.key} active={item.active(route)} onClick={() => go(item.route)} icon={<item.icon />} >
          {item.label}
        </NavItem>
      ))}

      <AppSidebarSection
        pinned={data.apps?.pinned ?? []}
        route={route}
        onUnpin={(ref) =>
          void patch(`/apps/${encodeURIComponent(ref)}/install`, { pinned: false })
            .then(refresh)
            .catch((e) => toast.error((e as Error).message))
        }
        onReorder={(refs) =>
          void put("/apps/pinned-order", { refs })
            .then(refresh)
            .catch((e) => toast.error((e as Error).message))
        }
      />

      <div className="-mx-1 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1">
        <SessionList data={data} route={route} refresh={refresh} />
      </div>

      <div className="flex flex-col gap-px border-t border-border-strong pt-2">
        {/* 设置（走查 K-06）：之前只能从工作空间菜单进；全站文案里的路径都从这里写起：「设置 → 模型连接」 */}
        {settingsEntryVisible(data.workspace.role, !!data.isPlatformAdmin) && (
          <NavItem active={route.name === "settings" || route.name === "store"} onClick={() => go({ name: "settings", tab: "models" })} icon={<Settings />}>
            {SETTINGS_ENTRY}
          </NavItem>
        )}
        <WorkspaceMenu data={data} refresh={refresh} />
        <UserMenu user={data.user} onSignedOut={onSignedOut} />
      </div>
    </aside>
  );
}
