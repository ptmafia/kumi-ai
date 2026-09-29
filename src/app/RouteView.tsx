import type { ReactNode } from "react";
import type { Bootstrap } from "../../shared/types";
import Dashboard from "@/components/Dashboard";
import AgentEditor from "@/components/AgentEditor";
import Conversations from "@/components/Conversations";
import Settings from "@/components/Settings";
import { Artifacts, Connections, Memories, Skills } from "@/components/Resources";
import { ConversationPage } from "@/features/conversation/ConversationPage";
import { HomePage } from "@/features/home/HomePage";
import { legacyNavigate } from "./useRoute";
import type { Route } from "./routes";

/**
 * 旧页面包一层 .legacy-page（style.css）：旧页面的正文基准是 14/20，新页面用 base.css 的 13/20。
 * display: contents 让这层 div 不参与布局，旧页面仍是 <main> 的直接 flex 子项。
 * M1–M3 某个页面换成新实现后，去掉它外面的 legacy(…)。登录页（App.tsx）同样包了一层。
 */
export function LegacyPage({ children }: { children: ReactNode }) {
  return <div className="legacy-page contents">{children}</div>;
}
const legacy = (page: ReactNode) => <LegacyPage>{page}</LegacyPage>;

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
      return <HomePage key={ws} data={data} agentId={route.agentId} refresh={refresh} />;
    case "sessions":
      return legacy(<Conversations key={ws} {...common} sessionId="" run={start} />);
    case "chat":
      return <ConversationPage key={route.sessionId} data={data} sessionId={route.sessionId} refresh={refresh} />;
    case "agents":
      return legacy(<Dashboard data={data} navigate={legacyNavigate} run={start} />);
    case "agent":
      return legacy(<AgentEditor key={route.agentId} {...common} agentId={route.agentId} run={start} />);
    case "connections":
      if (route.tab === "skills") return legacy(<Skills {...common} />);
      if (route.tab === "memory") return legacy(<Memories {...common} />);
      return legacy(<Connections key={route.tab + ws} {...common} kind={route.tab === "tools" ? "tool" : "mcp"} />);
    case "assets":
    case "asset":
      return legacy(<Artifacts {...common} />);
    case "settings":
      return legacy(<Settings key={ws} data={data} refresh={refresh} />);
  }
}
