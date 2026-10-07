import { useState, type ReactNode } from "react";
import { Bell, Compass, PanelLeftOpen, SquarePen } from "lucide-react";
import { AppIcon } from "@/features/apps/AppIcon";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
  const [collapsed, setCollapsed] = useState(() => readStorage(KEY) === "1");
  const set = (v: boolean) => {
    setCollapsed(v);
    writeStorage(KEY, v ? "1" : "0");
  };
  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      {collapsed ? (
        /* 收起后留一条 48px 的窄栏，而不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件 */
        <aside className="flex h-full w-12 shrink-0 flex-col items-center gap-1 bg-surface-2 py-2.5">
          <RailButton label={t("展开侧栏")} onClick={() => set(false)}>
            <PanelLeftOpen />
          </RailButton>
          <RailButton label={t("新对话")} onClick={() => go({ name: "home" })}>
            <SquarePen />
          </RailButton>
          <NotificationsPopover unread={data.unreadNotifications ?? 0} refresh={refresh}>
            {(n) => (
              <Button variant="ghost" size="icon-sm" className="relative" aria-label={n > 0 ? t("通知（{n} 条未读）", { n }) : t("通知")}>
                <Bell />
                {n > 0 && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-accent-ink" />}
              </Button>
            )}
          </NotificationsPopover>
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
        <Boundary source="sidebar" fallback={(_e, reset) => <SidebarFallback onRetry={reset} />}>
          <Sidebar data={data} route={route} refresh={refresh} onCollapse={() => set(true)} onSignedOut={onSignedOut} />
        </Boundary>
      )}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        <ErrorBoundary resetKey={toHash(route)}>{children}</ErrorBoundary>
      </main>
    </div>
  );
}
