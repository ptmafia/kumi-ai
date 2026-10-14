import { useRef, type ComponentProps, type ReactNode } from "react";
import { Clock, PanelLeftClose, Search } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useScrollEdges } from "@/lib/useScrollEdges";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { NewConversationButton } from "./NewConversationButton";
import { searchShortcut } from "./search";
import { SessionList } from "./SessionList";
import { AccountMenu } from "./AccountMenu";
import { put } from "@/api";
import { toast } from "sonner";
import { AppSidebarSection } from "@/features/apps/AppSidebarSection";
import { setAppPinned } from "@/features/apps/AppItemMenu";
import { useCurrentApp } from "@/features/apps/appMenu";
import { canEdit } from "./permissions";
import { go } from "./useRoute";
import { badgeText } from "./notifications";
import { nextPendingSession, pendingApprovalCount } from "./sessions";
import { NotificationBell } from "./NotificationsPopover";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";
import { TEAM_SECTION, teamNav } from "./sidebarNav";

function NavItem({
  active,
  icon,
  children,
  badge,
  badgeTone = "accent",
  hint,
  count,
  ...rest
}: { active: boolean; icon: ReactNode; children: ReactNode; badge?: string; badgeTone?: "accent" | "warn"; hint?: string; /** 数量（不是待办角标：灰色数字，例如「自动化 4」） */ count?: number } & Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      {...rest}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus [&>svg]:size-4 [&>svg]:shrink-0",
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
      {count !== undefined && count > 0 && <span className="text-caption text-ink-4 tabular-nums">{count}</span>}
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
  bell = true,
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
  /** 标题栏的通知铃铛；窄屏抽屉里关掉（顶部栏已经有一个） */
  bell?: boolean;
}) {
  const shortcut = searchShortcut();
  // 计数只在需要你处理时出现（feat/sidebar）：不放 Agent 总数；通知的未读数、等你处理的确认与提问数
  const pending = pendingApprovalCount(data.activeSessions);
  // 正在看的应用（应用页登记）：没固定时在「应用」分组里临时出现
  const current = useCurrentApp();
  return (
    <aside className="flex h-full w-[252px] shrink-0 flex-col gap-px bg-surface-2 px-2.5 pt-2.5 pb-2">
      <div className="flex items-center gap-2 px-1.5 pt-1 pb-2.5">
        <KumiLogo height={20} />
        <span className="ml-auto" />
        {/* 通知是铃铛，不占主菜单一行（有未读时红点带数量）；窄屏抽屉里不放——顶部栏已经有一个 */}
        {bell && <NotificationBell unread={data.unreadNotifications ?? 0} refresh={refresh} />}
        <Button variant="ghost" size="icon-sm" aria-label={collapseLabel} data-sidebar-toggle onClick={onCollapse}>
          <PanelLeftClose />
        </Button>
      </div>
      <NewConversationButton role={data.workspace.role} variant="sidebar" />
      <NavItem active={false} onClick={onSearch} icon={<Search />} aria-keyshortcuts={shortcut.aria} hint={shortcut.hint}>
        {t("搜索")}
      </NavItem>
      {/* 等你处理的确认与提问总数：与标签页标题、会话里运行状态条的「N 项等你处理」同一个口径；点了去最近一个在等人的会话（调试会话不在「最近」里，也从这里进） */}
      {pending > 0 && (
        <NavItem
          active={false}
          icon={<Clock />}
          badge={badgeText(pending)}
          badgeTone="warn"
          aria-label={t("{n} 项等你处理", { n: pending })}
          onClick={() => {
            const s = nextPendingSession(data.activeSessions);
            if (s) go({ name: "chat", sessionId: s.id });
          }}
        >
          {t("nav::等你处理")}
        </NavItem>
      )}

      <p className="m-0 px-2.5 pt-3 pb-1 text-micro text-ink-3">{TEAM_SECTION}</p>
      {teamNav().map((item) => (
        <NavItem key={item.key} data-nav={item.key} active={item.active(route)} onClick={() => go(item.route)} icon={<item.icon />} count={item.key === "automations" ? data.automations : undefined}>
          {item.label}
        </NavItem>
      ))}

      <AppSidebarSection
        pinned={data.apps?.pinned ?? []}
        route={route}
        current={current?.info ?? null}
        canEditWorkspace={canEdit(data.workspace.role)}
        onPin={(ref) => void setAppPinned(ref, true, refresh)}
        onUnpin={(ref) => void setAppPinned(ref, false, refresh)}
        onReorder={(refs) =>
          void put("/apps/pinned-order", { refs })
            .then(refresh)
            .catch((e) => toast.error((e as Error).message))
        }
      />

      <RecentArea>
        <SessionList data={data} route={route} refresh={refresh} />
      </RecentArea>

      {/* 底部只有一行账号（像 ChatGPT）：头像、显示名、第二行当前工作空间；工作空间切换、工作空间设置、账号设置、语言、退出都在它的菜单里 */}
      <div className="border-t border-border-strong pt-2">
        <AccountMenu data={data} refresh={refresh} onSignedOut={onSignedOut} />
      </div>
    </aside>
  );
}

/**
 * 「最近」的滚动区：标题与「全部会话 ›」吸在顶部（SessionList 里的 recent-head），会话行不会滑到「探索应用」下面被切掉一半；
 * 上下边缘的淡出只在还能往那个方向滚时出现。
 */
function RecentArea({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(ref, inner);
  return (
    <div className="relative -mx-1 flex min-h-0 flex-1 flex-col">
      <div ref={ref} data-slot="recent-scroll" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1">
        <div ref={inner}>{children}</div>
      </div>
      {/* 顶部淡出在吸顶标题下面（标题约 32px 高） */}
      <div
        aria-hidden
        data-slot="recent-fade-top"
        className={cn("pointer-events-none absolute inset-x-0 top-8 h-4 bg-linear-to-b from-surface-2 to-transparent transition-opacity duration-base", edges.top ? "opacity-100" : "opacity-0")}
      />
      <div
        aria-hidden
        data-slot="recent-fade-bottom"
        className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-surface-2 to-transparent transition-opacity duration-base", edges.bottom ? "opacity-100" : "opacity-0")}
      />
    </div>
  );
}
