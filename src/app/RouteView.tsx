import type { Bootstrap } from "../../shared/types";
import { ConnectionsPage } from "@/features/connections/ConnectionsPage";
import { ConversationPage } from "@/features/conversation/ConversationPage";
import { AgentEditorPage } from "@/features/agents/editor/AgentEditorPage";
import { AgentListPage } from "@/features/agents/list/AgentListPage";
import { AssetDetailPage } from "@/features/assets/AssetDetailPage";
import { AssetsPage } from "@/features/assets/AssetsPage";
import { HomePage } from "@/features/home/HomePage";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { AppPage } from "@/features/apps/AppPage";
import { ExplorePage } from "@/features/apps/ExplorePage";
import { EvalsPage } from "@/features/evals/EvalsPage";
import { EvalRunPage } from "@/features/evals/EvalRunPage";
import { EvalSetPage } from "@/features/evals/EvalSetPage";
import type { Route } from "./routes";
import { canEdit } from "./permissions";
import { LinkLandingPage } from "./LinkLandingPage";

/**
 * 路由 → 页面（spec §5.5）。M3 之后全部是新页面：旧页面的包装层和旧式导航适配都已删除。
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
      return <SessionsPage key={`${route.q ?? ""}/${route.kind ?? ""}`} data={data} refresh={refresh} q={route.q} kind={route.kind} />;
    case "chat":
      return <ConversationPage key={route.sessionId} data={data} sessionId={route.sessionId} refresh={refresh} />;
    case "agents":
      return <AgentListPage key={route.q ?? ""} data={data} refresh={refresh} q={route.q} />;
    case "agent":
      return <AgentEditorPage key={route.agentId} data={data} agentId={route.agentId} section={route.section} refresh={refresh} />;
    case "connections":
      return <ConnectionsPage key={`${ws}/${route.q ?? ""}`} tab={route.tab} id={route.id} q={route.q} data={data} refresh={refresh} />;
    case "assets":
      return <AssetsPage key={route.folderId ?? "root"} data={data} folderId={route.folderId} refresh={refresh} />;
    case "asset":
      return <AssetDetailPage key={route.assetId} assetId={route.assetId} data={data} refresh={refresh} />;
    case "settings":
      return <SettingsPage key={ws} tab={route.tab} add={route.add} data={data} refresh={refresh} />;
    case "apps":
      return <ExplorePage key={ws} tab={route.tab} refresh={refresh} role={data.workspace.role} />;
    case "app":
      return <AppPage key={`${ws}/${route.ref}`} appRef={route.ref} refresh={refresh} isPlatformAdmin={!!data.isPlatformAdmin} canEditWorkspace={canEdit(data.workspace.role)} />;
    case "store":
      // 商店管理在设置的「平台管理」分区里（feat/sidebar）：路由 #/store 不变，页面带着设置的左侧导航
      return <SettingsPage key={ws} tab="store" data={data} refresh={refresh} />;
    case "evals":
      return <EvalsPage key={`${ws}/${route.tab}/${route.agentId ?? ""}`} tab={route.tab} agentId={route.agentId} data={data} />;
    case "evalRun":
      return <EvalRunPage key={route.runId} runId={route.runId} canEdit={canEdit(data.workspace.role)} me={{ userId: data.user.id, isOwner: data.workspace.role === "owner" }} />;
    case "evalSet":
      return <EvalSetPage key={route.setId} setId={route.setId} data={data} />;
    case "link":
      return <LinkLandingPage key={route.token} token={route.token} data={data} refresh={refresh} />;
  }
}
