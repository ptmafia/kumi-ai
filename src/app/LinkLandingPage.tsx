import { useEffect, useRef, useState } from "react";
import { Link2Off } from "lucide-react";
import { post, setWorkspace, workspaceId } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { assetRoute } from "./assetRoute";
import { replaceRoute } from "./useRoute";

type Opened = { workspaceId: string; assetId: string; kind: string };
type State = { status: "opening" } | { status: "invalid" } | { status: "error"; message: string };

/**
 * 空间内分享链接 #/l/:token（spec §9.1）：登录用户打开时由服务端授予查看权限，返回资产在哪个空间。
 * 不在当前空间就先切过去（同 WorkspaceMenu：setWorkspace + refresh），再就地换成资产的地址（不留历史，
 * 后退不会回到这个中转页）。未登录时 App 先显示登录页，地址里的 #/l/… 保持不变，登录后回到这里。
 */
export function LinkLandingPage({ token, data, refresh }: { token: string; data: Bootstrap; refresh: () => Promise<void> }) {
  const [state, setState] = useState<State>({ status: "opening" });
  const [attempt, setAttempt] = useState(0);
  // StrictMode 下 effect 会跑两次：同一次尝试只发一个请求
  const started = useRef(-1);
  const current = data.workspace.id;

  useEffect(() => {
    if (started.current === attempt) return;
    started.current = attempt;
    setState({ status: "opening" });
    void (async () => {
      let r: Opened;
      try {
        r = await post<Opened>(`/links/${encodeURIComponent(token)}/open`);
      } catch (e) {
        const status = (e as { status?: number }).status;
        setState(status === 404 ? { status: "invalid" } : { status: "error", message: (e as Error).message });
        return;
      }
      if (r.workspaceId !== current) {
        const prev = workspaceId;
        setWorkspace(r.workspaceId);
        try {
          await refresh();
        } catch (e) {
          setWorkspace(prev);
          setState({ status: "error", message: t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }) });
          return;
        }
      } else {
        // 打开链接刚刚拿到查看权限：先刷新全局数据，资产详情页才认得这个资产（页面、文件、应用在 bootstrap 里）
        await refresh().catch(() => undefined);
      }
      replaceRoute(assetRoute(r.kind, r.assetId));
    })();
  }, [attempt, token, current, refresh]);

  if (state.status === "opening")
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-ui text-ink-3">
        <Spinner label={t("正在打开链接…")} />
        {t("正在打开链接…")}
      </div>
    );
  if (state.status === "invalid")
    return (
      <EmptyState
        icon={Link2Off}
        title={t("链接无效或已失效")}
        description={t("链接可能已被撤销、已过期，或者你不是这个工作空间的成员。请联系分享给你的人。")}
        action={
          <Button variant="secondary" onClick={() => replaceRoute({ name: "home" })}>
            {t("回到首页")}
          </Button>
        }
      />
    );
  return (
    <EmptyState
      icon={Link2Off}
      title={t("打开链接失败")}
      description={state.message}
      action={
        <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
          {t("重试")}
        </Button>
      }
    />
  );
}
