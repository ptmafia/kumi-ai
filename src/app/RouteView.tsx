import type { ReactNode } from "react";
import type { Bootstrap } from "../../shared/types";
import Settings from "@/components/Settings";
import { ConnectionsPage } from "@/features/connections/ConnectionsPage";
import { ConversationPage } from "@/features/conversation/ConversationPage";
import { AgentEditorPage } from "@/features/agents/editor/AgentEditorPage";
import { AgentListPage } from "@/features/agents/list/AgentListPage";
import { AssetDetailPage } from "@/features/assets/AssetDetailPage";
import { AssetsPage } from "@/features/assets/AssetsPage";
import { HomePage } from "@/features/home/HomePage";
import { SessionsPage } from "@/features/sessions/SessionsPage";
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
 * 路由 → 页面。M3 逐个换成新页面，只剩工作空间设置还是旧页面（Task 8 换掉）。
 */
export function RouteView({
  route,
  data,
  refresh,
}: {
  route: Route;
  data: Bootstrap;
  refresh: () => Promise<void>;
}) {
  const ws = data.workspace.id;
  switch (route.name) {
    case "home":
      return <HomePage key={ws} data={data} agentId={route.agentId} refresh={refresh} />;
    case "sessions":
      return <SessionsPage data={data} refresh={refresh} />;
    case "chat":
      return <ConversationPage key={route.sessionId} data={data} sessionId={route.sessionId} refresh={refresh} />;
    case "agents":
      return <AgentListPage data={data} refresh={refresh} />;
    case "agent":
      return <AgentEditorPage key={route.agentId} data={data} agentId={route.agentId} refresh={refresh} />;
    case "connections":
      return <ConnectionsPage key={ws} tab={route.tab} data={data} refresh={refresh} />;
    case "assets":
      return <AssetsPage data={data} />;
    case "asset":
      return <AssetDetailPage key={route.assetId} assetId={route.assetId} data={data} refresh={refresh} />;
    case "settings":
      return legacy(<Settings key={ws} data={data} refresh={refresh} />);
  }
}
