import { useRef, type ComponentProps, type ReactNode } from "react";
import { Clock, PanelLeftClose, Search } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useScrollEdges } from "@/lib/useScrollEdges";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { NewConversationButton } from "./NewConversationButton";
import { searchShortcut } from "./search";
import { SessionList } from "./SessionList";
import { AccountMenu } from "./AccountMenu";
import { canRun } from "./permissions";
import { WorkspaceRow } from "./WorkspaceMenu";
import { go } from "./useRoute";
import { useDecisionBadge } from "@/features/decisions/badge";
import { badgeLabel } from "@/features/decisions/model";
import { NotificationBell } from "./NotificationsPopover";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";
import { AppIcon } from "@/features/apps/AppIcon";
import { promotedActive, promotedItems, promotedRoute, type PromotedItem } from "@/features/ui-config/model";
import { enabledModuleIds } from "@/features/modules/entries";
import { useModules } from "@/features/modules/useModules";
import { useIsNew } from "@/features/ui-config/live";
import { HatchProgress } from "@/features/hatch/HatchProgress";
import { useHatchFresh } from "@/features/hatch/live";

function NavItem({
  active,
  icon,
  children,
  badge,
  badgeTone = "accent",
  hint,
  count,
  ...rest
}: { active: boolean; icon: ReactNode; children: ReactNode; badge?: string; badgeTone?: "accent" | "warn"; hint?: string; /** 灰色的数量（不是待办角标），例如提到侧栏的「自动化」 */ count?: number } & Omit<ComponentProps<"button">, "children">) {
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
      {!!count && <span className="text-caption text-ink-4 tabular-nums">{count}</span>}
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
  // 计数只在需要你处理时出现：等你处理的确认与提问数
  const decisions = useDecisionBadge(data);
  const canStart = canRun(data.workspace.role);
  const promoted = promotedItems(data, enabledModuleIds(useModules(data.workspace.id)));
  // 孵化你的 Kumi（所有者）：名字与成长进度在顶部；不在孵化里时没有
  const hatchFresh = useHatchFresh(data.workspace.id, data.hatch);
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
      {data.hatch && <HatchProgress view={data.hatch} fresh={hatchFresh} ws={data.workspace.id} />}
      {/* 方案 D：「新会话」右边并排一个方块搜索按钮（⌘K）；查看者没有「新会话」，搜索占整行 */}
      {canStart ? (
        <div className="mb-0.5 flex gap-1.5">
          <NewConversationButton role={data.workspace.role} variant="sidebar" className="mb-0 min-w-0 flex-1" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="secondary" size="icon" data-sidebar-search aria-label={t("搜索")} aria-keyshortcuts={shortcut.aria} onClick={onSearch}>
                <Search />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t("搜索与打开")}
              <kbd className="ml-2 font-sans opacity-70">{shortcut.hint}</kbd>
            </TooltipContent>
          </Tooltip>
        </div>
      ) : (
        <NavItem active={false} onClick={onSearch} icon={<Search />} data-sidebar-search aria-keyshortcuts={shortcut.aria} hint={shortcut.hint}>
          {t("搜索")}
        </NavItem>
      )}
      {/* 等你处理的确认与提问总数：与标签页标题、会话里运行状态条的「N 项等你处理」同一个口径；只在有的时候出现；点了去最近一个在等人的会话（调试会话不在列表里，也从这里进） */}
      {(decisions.show || route.name === "decisions") && (
        <NavItem
          active={route.name === "decisions"}
          icon={<Clock />}
          badge={decisions.text || undefined}
          badgeTone="warn"
          aria-label={badgeLabel(decisions)}
          title={decisions.plus && !decisions.text ? badgeLabel(decisions) : undefined}
          onClick={() => go({ name: "decisions" })}
        >
          {t("nav::等你处理")}
        </NavItem>
      )}

      {/* 界面配置资产（src/features/ui-config）：从「工作空间」菜单提到侧栏的入口与应用，按配置的顺序；没有配置时没有这一组（方案 D 原样） */}
      {promoted.map((item) => (
        <PromotedNavItem key={item.id} item={item} route={route} />
      ))}

      {/* 其余高度全给对话列表 */}
      <RecentArea>
        <SessionList data={data} route={route} refresh={refresh} />
      </RecentArea>

      {/* 本体、资产库、自动化、连接与能力、应用：收进一行「工作空间」，点开向上弹出 */}
      <div className="pt-1 pb-1" data-toast-avoid>
        <WorkspaceRow data={data} route={route} refresh={refresh} />
      </div>
      {/* 底部一行账号（像 ChatGPT）：头像、显示名、第二行当前工作空间；工作空间切换、设置、账号、语言、退出都在它的菜单里 */}
      <div className="border-t border-border-strong pt-2" data-toast-avoid>
        <AccountMenu data={data} refresh={refresh} onSignedOut={onSignedOut} />
      </div>
    </aside>
  );
}

/** 提到侧栏的一项：点了去那一页；刚加上 / 刚挪过时短暂高亮（data-ui-new） */
function PromotedNavItem({ item, route }: { item: PromotedItem; route: Route }) {
  const isNew = useIsNew(item.id);
  return (
    <NavItem
      active={promotedActive(item, route)}
      data-promoted={item.id}
      data-ui-new={isNew ? "" : undefined}
      icon={item.kind === "nav" ? <item.nav.icon /> : <AppIcon name={item.name} iconUrl={item.iconUrl} />}
      count={item.kind === "nav" ? item.count : undefined}
      onClick={() => go(promotedRoute(item))}
    >
      {item.kind === "nav" ? item.nav.label : item.name}
    </NavItem>
  );
}

/**
 * 对话列表的滚动区：标题行「对话 · 全部 ›」吸在顶部（SessionList 里的 recent-head），会话行从它下面经过；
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
