import { toast } from "sonner";
import { post, setWorkspace } from "@/api";
import Auth from "@/components/Auth";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LegacyPage, RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { go, useRoute } from "./useRoute";

export default function App() {
  const route = useRoute();
  const { state, init, refresh } = useBootstrap(route.name === "chat" ? route.sessionId : null);

  if (state.status === "loading") return <BootScreen />;
  if (state.status === "offline") return <OfflineScreen error={state.error} onRetry={() => void init()} />;
  if (state.status === "auth")
    return (
      <>
        <LegacyPage>
          <Auth
            setup={state.setupRequired}
            done={() => {
              setWorkspace("");
              void init();
            }}
          />
        </LegacyPage>
        <Toaster />
      </>
    );

  /** 旧页面的"运行"按钮：新建会话并跳过去（与旧 App.start 行为一致）。 */
  const start = async (agentId: string) => {
    try {
      const s = await post("/sessions", { agentId });
      await refresh();
      go({ name: "chat", sessionId: s.id });
    } catch (e) {
      toast.error(`启动会话失败：${(e as Error).message}，请检查网络连接后重试。`);
    }
  };

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} start={(id) => void start(id)} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
