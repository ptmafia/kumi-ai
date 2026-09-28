import type { Bootstrap } from "../../shared/types";
import Dashboard from "@/components/Dashboard";
import AgentEditor from "@/components/AgentEditor";
import Conversations from "@/components/Conversations";
import Settings from "@/components/Settings";
import { Artifacts, Connections, Memories, Skills } from "@/components/Resources";
import { legacyNavigate } from "./useRoute";
import type { Route } from "./routes";

/**
 * M0：新路由 → 旧页面组件。M1–M3 会逐个替换成新页面。
 * 旧页面的 navigate(view, id) 通过 legacyNavigate 适配到新路由。
 */
export function RouteView({
  route,
  data,
  refresh,
  start,
}: {
  route: Route;
  data: Bootstrap;
  refresh: () => Promise<void>;
  start: (agentId: string) => void;
}) {
  const ws = data.workspace.id;
  const common = { data, refresh, navigate: legacyNavigate };
  switch (route.name) {
    case "home":
    case "sessions":
      return <Conversations key={ws} {...common} sessionId="" run={start} />;
    case "chat":
      return <Conversations key={ws} {...common} sessionId={route.sessionId} run={start} />;
    case "agents":
      return <Dashboard data={data} navigate={legacyNavigate} run={start} />;
    case "agent":
      return <AgentEditor key={route.agentId} {...common} agentId={route.agentId} run={start} />;
    case "connections":
      if (route.tab === "skills") return <Skills {...common} />;
      if (route.tab === "memory") return <Memories {...common} />;
      return <Connections key={route.tab + ws} {...common} kind={route.tab === "tools" ? "tool" : "mcp"} />;
    case "assets":
    case "asset":
      return <Artifacts {...common} />;
    case "settings":
      return <Settings key={ws} data={data} refresh={refresh} />;
  }
}
