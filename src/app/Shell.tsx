import { useEffect, useState, type ReactNode } from "react";
import { Bell, Compass, Menu, PanelLeftOpen, SquarePen } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useViewport } from "@/lib/useViewport";
import { BrandMark } from "./Brand";
import { Boundary, SidebarFallback } from "@/components/Boundary";
import { ErrorBoundary } from "./ErrorBoundary";
import { Sidebar } from "./Sidebar";
import { go } from "./useRoute";
import { NotificationsPopover } from "./NotificationsPopover";
import { toHash, type Route } from "./routes";
import { readStorage, writeStorage } from "@/lib/storage";
import { t } from "@/lib/i18n";

const KEY = "pi-sidebar-collapsed";

function RailButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function Shell({
  data,
  route,
  refresh,
  onSignedOut,
  children,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const [pref, setPref] = useState(() => readStorage(KEY) === "1");
  // 窄屏的响应式（日文设计评审 #26）：中等宽度默认收成图标栏、展开只是临时的；窄屏侧栏改抽屉
  const viewport = useViewport();
  const [peek, setPeek] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const hash = toHash(route);
  useEffect(() => {
    setPeek(false);
    setDrawer(false);
  }, [viewport]);
  useEffect(() => setDrawer(false), [hash]);
  const collapsed = viewport === "wide" ? pref : !peek;
  const set = (v: boolean) => {
    if (viewport !== "wide") return setPeek(!v);
    setPref(v);
    writeStorage(KEY, v ? "1" : "0");
  };
  const unread = data.unreadNotifications ?? 0;
  const bell = (
    <NotificationsPopover unread={unread} refresh={refresh}>
      {(n) => (
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={n > 0 ? t("通知（{n} 条未读）", { n }) : t("通知")}>
          <Bell />
          {n > 0 && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-accent-ink" />}
        </Button>
      )}
    </NotificationsPopover>
  );
  const sidebar = (inDrawer: boolean) => (
    <Boundary source="sidebar" fallback={(_e, reset) => <SidebarFallback onRetry={reset} />}>
      <Sidebar
        data={data}
        route={route}
        refresh={refresh}
        onCollapse={() => (inDrawer ? setDrawer(false) : set(true))}
        collapseLabel={inDrawer ? t("关闭菜单") : undefined}
        onSignedOut={onSignedOut}
      />
    </Boundary>
  );
  if (viewport === "narrow")
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-divider bg-surface-2 px-2">
          <Button variant="ghost" size="icon-sm" aria-label={t("打开菜单")} aria-expanded={drawer} onClick={() => setDrawer(true)}>
            <Menu />
          </Button>
          <span className="flex min-w-0 flex-1 items-center gap-2 px-1">
            <BrandMark />
            <span className="truncate font-brand text-heading font-semibold text-ink">Pi Studio</span>
          </span>
          {bell}
          <Button variant="ghost" size="icon-sm" aria-label={t("新会话")} onClick={() => go({ name: "home" })}>
            <SquarePen />
          </Button>
        </header>
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent side="left" showCloseButton={false} className="w-auto max-w-[85vw] border-r-0">
            <SheetTitle className="sr-only">{t("导航菜单")}</SheetTitle>
            <SheetDescription className="sr-only">{t("页面导航、最近会话与账号")}</SheetDescription>
            {sidebar(true)}
          </SheetContent>
        </Sheet>
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
          <ErrorBoundary resetKey={hash}>{children}</ErrorBoundary>
        </main>
      </div>
    );
  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      {collapsed ? (
        /* 收起后留一条 48px 的窄栏，而不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件 */
        <aside className="flex h-full w-12 shrink-0 flex-col items-center gap-1 bg-surface-2 py-2.5">
          <RailButton label={t("展开侧栏")} onClick={() => set(false)}>
            <PanelLeftOpen />
          </RailButton>
          <RailButton label={t("新会话")} onClick={() => go({ name: "home" })}>
            <SquarePen />
          </RailButton>
          {bell}
          {/* 固定的应用：收起时只显示图标（spec 2026-10-06 §6） */}
          {(data.apps?.pinned ?? []).length > 0 && <span aria-hidden className="my-1 h-px w-6 bg-border-strong" />}
          {[...(data.apps?.pinned ?? [])]
            .sort((a, b) => a.position - b.position)
            .map((p) => (
              <RailButton key={p.ref} label={p.name} onClick={() => go({ name: "app", ref: p.ref })}>
                <AppIcon name={p.name} iconUrl={p.iconUrl} className="size-4" />
              </RailButton>
            ))}
          <RailButton label={t("探索应用")} onClick={() => go({ name: "apps", tab: "discover" })}>
            <Compass />
          </RailButton>
        </aside>
      ) : (
        sidebar(false)
      )}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        <ErrorBoundary resetKey={hash}>{children}</ErrorBoundary>
      </main>
    </div>
  );
}
