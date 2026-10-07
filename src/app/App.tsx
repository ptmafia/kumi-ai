import { setWorkspace } from "@/api";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthPage } from "@/features/auth/AuthPage";
import { InvitePage } from "@/features/auth/InvitePage";
import { RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { useRoute } from "./useRoute";

export default function App() {
  const route = useRoute();
  const { state, init, refresh } = useBootstrap(route.name === "chat" ? route.sessionId : null);

  // 邀请链接：不论是否登录都先显示邀请页（server/invites.ts）
  if (route.name === "invite")
    return (
      <>
        <InvitePage
          token={route.token}
          onDone={(workspaceId) => {
            setWorkspace(workspaceId);
            window.location.hash = "#/";
            void init();
          }}
        />
        <Toaster />
      </>
    );
  if (state.status === "loading") return <BootScreen />;
  if (state.status === "offline") return <OfflineScreen error={state.error} onRetry={() => void init()} />;
  if (state.status === "auth")
    return (
      <>
        <AuthPage
          setup={state.setupRequired}
          onDone={() => {
            // 登录成功后先清掉本地记住的工作空间（基线 §7、spec §17 第 15 条）
            setWorkspace("");
            void init();
          }}
        />
        <Toaster />
      </>
    );

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
