import { useState, type ReactNode } from "react";
import { PanelLeftOpen, SquarePen } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ErrorBoundary } from "./ErrorBoundary";
import { Sidebar } from "./Sidebar";
import { go } from "./useRoute";
import { toHash, type Route } from "./routes";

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
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(KEY) === "1");
  const set = (v: boolean) => {
    setCollapsed(v);
    localStorage.setItem(KEY, v ? "1" : "0");
  };
  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      {collapsed ? (
        /* 收起后留一条 48px 的窄栏，而不是浮在主区上的按钮——浮层按钮会盖住页面自己的控件 */
        <aside className="flex h-full w-12 shrink-0 flex-col items-center gap-1 bg-surface-2 py-2.5">
          <RailButton label="展开侧栏" onClick={() => set(false)}>
            <PanelLeftOpen />
          </RailButton>
          <RailButton label="新对话" onClick={() => go({ name: "home" })}>
            <SquarePen />
          </RailButton>
        </aside>
      ) : (
        <Sidebar data={data} route={route} refresh={refresh} onCollapse={() => set(true)} onSignedOut={onSignedOut} />
      )}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        <ErrorBoundary resetKey={toHash(route)}>{children}</ErrorBoundary>
      </main>
    </div>
  );
}
