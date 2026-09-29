import { setWorkspace } from "@/api";
import Auth from "@/components/Auth";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LegacyPage, RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { useRoute } from "./useRoute";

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

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
