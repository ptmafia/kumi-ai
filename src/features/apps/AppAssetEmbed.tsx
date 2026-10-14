import { useCallback, useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import type { AppDetail, AppRef } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { AppFrame } from "@/components/AppFrame";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MissingPermissionBar } from "./AppPermissionsView";
import { fixAppPermission } from "./api";
import { permissionFixFor } from "./model";
import { useAppHost } from "./useAppHost";
import { t } from "@/lib/i18n";

/**
 * 资产详情里已发布应用的内嵌预览（走查 s4d：以前只把地址嵌进来、没有宿主，应用里显示「没有连上 Kumi」）。
 * 与应用页同一个宿主（useAppHost），以当前用户的安装与授权调 Kumi；还没安装 / 要先确认权限时不嵌，引导去应用页。
 * 应用要用户确认的操作、缺权限的一键处理与应用页相同。
 */
export function AppAssetEmbed({ appRef, canEditWorkspace }: { appRef: AppRef; canEditWorkspace: boolean }) {
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  const runner = useAppHost(appRef, detail);
  const load = useCallback(async () => {
    try {
      setDetail(await api<AppDetail>(`/apps/${encodeURIComponent(appRef)}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [appRef]);
  useEffect(() => {
    setDetail(null);
    void load();
  }, [load]);

  if (error)
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-6 text-ui text-ink-2">
        {t("预览加载失败：{error}", { error })}
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          {t("重试")}
        </Button>
      </div>
    );
  if (!detail)
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  if (!runner.frameReady)
    return (
      <div className="flex flex-col items-start gap-2 p-6 text-ui text-ink-2">
        <p className="m-0">{detail.install.installed ? t("应用有新的权限或设置要你确认，确认后这里就能预览。") : t("在 Kumi 里打开一次这个应用（确认它能用的权限），这里就能预览。")}</p>
        <Button size="sm" onClick={() => go({ name: "app", ref: appRef })}>
          {t("打开应用")}
        </Button>
      </div>
    );
  const decide = async (actionId: string, approved: boolean) => {
    try {
      await post(`/actions/${encodeURIComponent(actionId)}/decision`, { approved, reason: approved ? "" : t("在应用里拒绝") });
      runner.dropApproval(actionId);
    } catch (e) {
      toast.error(t("操作失败：{error}", { error: (e as Error).message }));
    }
  };
  const fix = runner.denied ? permissionFixFor(detail, runner.denied, canEditWorkspace) : null;
  return (
    <div className="flex size-full min-h-0 flex-col">
      {runner.prompts}
      {runner.approvals.map((a) => (
        <div key={a.actionId} role="alert" className="flex flex-wrap items-center gap-2 border-b border-divider bg-warn-bg px-4 py-2 text-ui text-warn-fg">
          <ShieldAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 basis-48">{t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}</span>
          <Button size="sm" onClick={() => void decide(a.actionId, true)}>
            {t("允许执行")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void decide(a.actionId, false)}>
            {t("拒绝")}
          </Button>
        </div>
      ))}
      {runner.denied && fix && (
        <MissingPermissionBar
          detail={detail}
          denied={runner.denied}
          fix={fix}
          busy={fixing}
          onDismiss={() => runner.setDenied(null)}
          onAct={async () => {
            if (fix === "iterate") return go({ name: "app", ref: appRef });
            setFixing(true);
            try {
              setDetail(await fixAppPermission(appRef, runner.denied!.scope));
              toast.success(t("已授予「{scope}」，应用已重新加载", { scope: runner.denied!.label }));
              runner.setDenied(null);
              runner.reloadFrame();
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setFixing(false);
            }
          }}
        />
      )}
      <div className="min-h-0 flex-1">
        <AppFrame key={runner.frameKey} ref={runner.frame} url={runner.entryUrl} title={detail.name} />
      </div>
    </div>
  );
}
