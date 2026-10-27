import { useEffect, useState } from "react";
import { setWorkspace } from "@/api";
import { setHostedEnv } from "@/features/connections/integrations/hosted";
import { Toaster, toast } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthPage } from "@/features/auth/AuthPage";
import { InvitePage } from "@/features/auth/InvitePage";
import { ConsentPage } from "@/features/oauth/ConsentPage";
import { ConfirmPage } from "@/features/mcp-confirm/ConfirmPage";
import { emitAppEvent, onAppEvent } from "@/lib/appEvents";
import { UPDATE_TEXT } from "@/lib/appVersion";
import { ReauthDialog } from "./ReauthDialog";
import { UpgradeHost } from "@/features/billing/UpgradeHost";
import { RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { useRoute } from "./useRoute";
import { PublicLinkPage } from "./PublicLinkPage";
import { VerifyEmailLanding, takeVerifyEmailFlash } from "./VerifyEmail";
import type { Route } from "./routes";

export default function App() {
  const route = useRoute();
  // 公开分享链接：任何人无需登录。必须在登录态与 bootstrap 之前分流——不发 /bootstrap、不弹登录页，也不会触发 401 重新登录
  if (route.name === "publicLink") return <PublicLinkPage key={route.token} token={route.token} />;
  // 验证邮件里的链接：验证完换回首页（不留历史），结果在下面的外壳 / 登录页上提示（不需要登录）
  if (route.name === "verifyEmail") return <VerifyEmailLanding token={route.token} />;
  return <Kumi route={route} />;
}

function Kumi({ route }: { route: Route }) {
  const { state, init, refresh } = useBootstrap(route.name === "chat" ? route.sessionId : null);
  // 登录过期（任何接口 401）：叠一个重新登录对话框，不卸载当前页面（F2）
  const [reauth, setReauth] = useState(false);
  useEffect(() => onAppEvent("unauthorized", () => setReauth(true)), []);
  // 服务端已经是新版本（F4）：不强制刷新（可能有没发出的草稿），只提示一次，留着直到用户处理
  useEffect(
    () =>
      onAppEvent("newVersion", () =>
        toast.info(UPDATE_TEXT.message, { id: "app-version", duration: Infinity, action: { label: UPDATE_TEXT.action, onClick: () => window.location.reload() } }),
      ),
    [],
  );
  const ready = state.status === "ready";
  // 邮箱验证的结果：等外壳或登录页（各自带 Toaster）出来再提示
  useEffect(() => {
    if (state.status !== "ready" && state.status !== "auth") return;
    const f = takeVerifyEmailFlash();
    if (f) (f.ok ? toast.success : toast.error)(f.text);
  }, [state.status]);
  useEffect(() => {
    // 退出登录、回到登录页之后，之前的 401 不再算数
    if (!ready) setReauth(false);
  }, [ready]);
  // 托管授权（Kumi 的平台应用）：哪些平台能一点就到同意页、当前用户是不是所有者（src/features/connections/integrations/hosted.ts）
  const hostedPlatforms = state.status === "ready" ? (state.data.settings.hostedOAuth ?? []).join(",") : "";
  const isOwner = state.status === "ready" && state.data.workspace.role === "owner";
  useEffect(() => setHostedEnv({ platforms: hostedPlatforms ? hostedPlatforms.split(",") : [], owner: isOwner }), [hostedPlatforms, isOwner]);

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
  if (state.status === "offline") return <OfflineScreen error={state.error} onRetry={() => init({ quiet: true })} />;
  if (state.status === "auth")
    return (
      <>
        <AuthPage
          setup={state.setupRequired}
          context={!state.setupRequired && route.name === "oauthConsent" ? "oauth" : !state.setupRequired && route.name === "mcpConfirm" ? "confirm" : undefined}
          onDone={() => {
            // 登录成功后先清掉本地记住的工作空间（基线 §7、spec §17 第 15 条）
            setWorkspace("");
            void init();
          }}
        />
        <Toaster />
      </>
    );

  // 外部 AI 客户端连接 Kumi 的同意页、「在 Kumi 里确认」页（MCP 服务端设计 §4.6、§7.4）：要登录（没登录时上面先显示登录页，
  // 登录后地址不变、回到这一页），但在外壳外面整页显示——不让侧栏、通知分散注意力，也不经过离开拦截
  if (route.name === "oauthConsent" || route.name === "mcpConfirm")
    return (
      <TooltipProvider>
        {route.name === "oauthConsent" ? <ConsentPage key={route.req} req={route.req} /> : <ConfirmPage key={route.actionId} actionId={route.actionId} data={state.data} />}
        <Toaster />
      </TooltipProvider>
    );

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} />
      </Shell>
      {/* 计费 402 的统一处理（升级对话框 / 席位确认框 / 已通知所有者），全站只有这一个（计费 B7） */}
      <UpgradeHost owner={state.data.workspace.role === "owner"} />
      <ReauthDialog
        open={reauth}
        onClose={() => setReauth(false)}
        onDone={() => {
          setReauth(false);
          // 页面不动，只刷新数据；页面自己决定要不要重试（例如会话页重新连接运行事件）
          void refresh().catch(() => {});
          emitAppEvent("reauthenticated");
        }}
      />
      <Toaster />
    </TooltipProvider>
  );
}
