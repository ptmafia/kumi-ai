import { useState, type ReactNode } from "react";
import { PanelLeftOpen } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Sidebar } from "./Sidebar";
import type { Route } from "./routes";

const KEY = "pi-sidebar-collapsed";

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
      {!collapsed && <Sidebar data={data} route={route} refresh={refresh} onCollapse={() => set(true)} onSignedOut={onSignedOut} />}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        {collapsed && (
          <Button variant="ghost" size="icon-sm" aria-label="展开侧栏" className="absolute top-3 left-3 z-20" onClick={() => set(false)}>
            <PanelLeftOpen />
          </Button>
        )}
        {children}
      </main>
    </div>
  );
}
