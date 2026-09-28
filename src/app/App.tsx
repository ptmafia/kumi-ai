import { setWorkspace } from "@/api";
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

  /**
   * 旧页面（Agent 列表、编辑器）的"运行"按钮：带着这个 Agent 回到首页，由首页的 composer 发起会话（spec §8：
   * "开始对话"不预先创建会话）。这样也不会再出现"会话已建好、但刷新失败被报成启动失败"的误报。
   */
  const start = (agentId: string) => go({ name: "home", agentId });

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} start={(id) => void start(id)} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
