import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { AppDetail, AppInstallState, AppRef } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { AppFrame } from "@/components/AppFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AppApprovalsBar } from "./AppBarView";
import { canIterate, useAppPageChrome } from "./appMenu";
import { AppConsentView } from "./AppConsentView";
import { MissingPermissionBar } from "./AppPermissionsView";
import { useConfirm } from "@/components/useConfirm";
import { CreateAppDialog } from "./CreateAppDialog";
import { needsConsent, permissionFixFor, type DeniedScope } from "./model";
import { useAppHost } from "./useAppHost";
import { fixAppPermission } from "./api";
import { APP_SETTLE_MS, watchNewerVersion } from "./appFreshness";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";

/**
 * 应用页 #/apps/:ref（spec 2026-10-06 §3）：授权页 → 应用占满内容区（没有 Kumi 的外框条，应用用 SDK 的标准页头；
 * 操作在侧边栏应用条目的 ⋯ 菜单里，接着改另有快捷键 E 与 ⌘K，见 docs/ui-patterns.md「应用页与应用菜单」）+ AppFrame。MCP Apps 宿主（src/features/ui-host）只认这个 iframe、这个应用的源，
 * 把应用的调用转给 /api/apps/:ref/invoke；应用触发的需确认操作在应用上方的一条里由用户批准或拒绝。
 * 名称、图标、谁能用、权限、版本、存为模板、上架、停用、卸载都在应用设置页（#/apps/<ref>/settings，src/features/apps/settings/）。
 */
export function AppPage({
  appRef,
  refresh,
  isPlatformAdmin = false,
  canEditWorkspace = true,
}: {
  appRef: AppRef;
  refresh: () => Promise<void>;
  isPlatformAdmin?: boolean;
  /** 工作空间角色不是查看者（查看者不能发起会话，也就不能迭代） */
  canEditWorkspace?: boolean;
}) {
  const [detail, setDetail] = useState<AppDetail | null>(null);
  usePageTitle(detail?.name);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [iterating, setIterating] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [pin, setPin] = useState(true);
  // 应用调用撞上的缺权限（走查周报助手）：提示条给一键的下一步；补好后重新加载应用
  const [fixing, setFixing] = useState(false);
  const [iterateNote, setIterateNote] = useState<string | undefined>(undefined);
  const [confirmEl, ask] = useConfirm();

  const runner = useAppHost(appRef, detail);
  const load = useCallback(async () => {
    try {
      setDetail(await api<AppDetail>(`/apps/${encodeURIComponent(appRef)}`));
      setError(null);
    } catch (e) {
      setError({ status: (e as { status?: number }).status, message: (e as Error).message });
    }
  }, [appRef]);
  useEffect(() => {
    setDetail(null);
    setBindings({});
    void load();
  }, [load]);
  // 在会话里发布了新版本、应用页一直开着：回到前台时取一次详情，版本变新就换上（AppFrame 的 key 带版本号，会重新加载）。
  // 刚发布的版本先等线上生效（APP_SETTLE_MS）再换，否则 iframe 可能加载到上一版、停在旧页面（稳定性走查 P2-4）
  const versionRef = useRef(0);
  versionRef.current = detail?.version ?? 0;
  useEffect(() => {
    const toastId = `app-newer-${appRef}`;
    const url = `/apps/${encodeURIComponent(appRef)}`;
    let waiting = false;
    let live = true;
    const stop = watchNewerVersion({
      fetch: () => api<AppDetail>(url),
      current: () => versionRef.current,
      onPending: (d) => {
        if (!versionRef.current) return;
        waiting = true;
        toast.loading(t("「{name}」的 v{n} 正在上线，稍后自动换上", { name: d.name, n: d.version }), { id: toastId });
      },
      onNewer: async (d) => {
        if (!versionRef.current) return;
        // 等过线上生效的话 d 是之前取的：换之前再取一次，不拿旧详情盖掉这段时间里的改动（授权、绑定）
        const fresh = waiting ? await api<AppDetail>(url).catch(() => d) : d;
        waiting = false;
        if (!live) return;
        if (fresh.version <= versionRef.current) return void toast.dismiss(toastId);
        setDetail(fresh);
        toast.success(t("「{name}」已更新到 v{n}，已重新加载", { name: fresh.name, n: fresh.version }), { id: toastId });
      },
      onSkip: () => {
        waiting = false;
        toast.dismiss(toastId);
      },
      win: window,
      doc: document,
      settleMs: APP_SETTLE_MS,
    });
    return () => {
      live = false;
      stop();
      // 离开应用页时还在等：收起「正在上线」的提示（不然会一直转）
      if (waiting) toast.dismiss(toastId);
    };
  }, [appRef]);

  const confirm = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await post<AppInstallState>(`/apps/${encodeURIComponent(appRef)}/install`, { agentBindings: bindings, ...(detail.install.installed ? {} : { pinned: pin }) }, { timeoutMs: LONG_TIMEOUT_MS });
      await Promise.all([load(), refresh().catch(() => {})]);
    } catch (e) {
      toast.error(t("安装失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const decide = async (actionId: string, approved: boolean) => {
    try {
      await post(`/actions/${encodeURIComponent(actionId)}/decision`, { approved, reason: approved ? "" : t("在应用里拒绝") });
      runner.dropApproval(actionId);
    } catch (e) {
      toast.error(t("操作失败：{error}", { error: (e as Error).message }));
    }
  };
  const fixPermission = async (d: DeniedScope) => {
    if (!detail) return;
    if (permissionFixFor(detail, d, canEditWorkspace) === "iterate") {
      setIterateNote(t("应用用到了「{scope}」，但 kumi-app.json 没有申请这项权限。请补上后重新发布，其他内容不用改。", { scope: d.label }));
      setIterating(true);
      return;
    }
    setFixing(true);
    try {
      setDetail(await fixAppPermission(appRef, d.scope));
      runner.setDenied(null);
      runner.reloadFrame();
      toast.success(t("已授予「{scope}」，应用已重新加载", { scope: d.label }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setFixing(false);
    }
  };
  // 卸载统一先确认（设计走查 D-07：以前「不可用」页上的卸载直接执行）；失败时确认框不关、提示原因
  const uninstall = async () => {
    await del(`/apps/${encodeURIComponent(appRef)}/install`);
    toast.success(t("已卸载"));
    await refresh().catch(() => {});
    go({ name: "apps", tab: "installed" });
  };
  const askUninstall = (name: string) =>
    // 卸载会丢掉插槽绑定、已授权的权限和给 Agent 的工具；再装要重新授权（应用数据保留）
    ask({
      title: t("卸载「{name}」？", { name }),
      description: t("会从侧边栏移除，并清除你给它的授权、Agent 绑定和工具设置；你在应用里的数据会保留，重新安装时需要再次授权。"),
      confirmLabel: t("卸载"),
      errorPrefix: t("卸载失败："),
      onConfirm: uninstall,
    });

  // 应用页登记自己：侧边栏的临时条目与 ⋯ 菜单、⌘K 读它；能接着改时接上快捷键 E（与菜单、⌘K 同一个「接着改」对话框）
  const ready = !!detail && detail.available && !needsConsent(detail);
  useAppPageChrome(detail, ready && detail && canIterate(detail, canEditWorkspace) ? () => setIterating(true) : undefined);
  if (error)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={CircleAlert}
          title={error.status === 404 ? t("找不到这个应用") : t("应用加载失败")}
          description={error.status === 404 ? t("它可能已被删除，或作者没有分享给你。") : error.message}
          action={<Button onClick={() => go({ name: "apps", tab: "discover" })}>{t("查看全部应用")}</Button>}
        />
      </div>
    );
  if (!detail)
    return (
      <div className="flex flex-1 flex-col gap-3 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (!detail.available) {
    // 作者自己停用的空间应用（走查 CSE「不可用」）：作者直接「重新启用」（当前版本回到原地址，POST /apps/:ref/enable），
    // 不用再请 Kumi 重新发布；别人只能等作者恢复
    const reenable = detail.source === "workspace" && detail.unavailable === "offline" && detail.mine && canEditWorkspace;
    const enable = async () => {
      setEnabling(true);
      try {
        await post(`/apps/${encodeURIComponent(appRef)}/enable`, {}, { timeoutMs: LONG_TIMEOUT_MS });
        toast.success(t("已重新启用，大家又能打开了"));
        await Promise.all([load(), refresh().catch(() => {})]);
      } catch (e) {
        toast.error(t("重新启用失败：{error}", { error: (e as Error).message }));
      } finally {
        setEnabling(false);
      }
    };
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={AppWindow}
          title={detail.unavailableReason ? t(detail.unavailableReason) : t("应用不可用")}
          description={reenable ? t("你停用了这个应用，大家暂时打不开。重新启用后回到原地址，安装记录和数据都还在。") : t("安装记录和你的数据都还在，应用恢复后可以继续使用。")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => askUninstall(detail.name)}>
                {t("卸载")}
              </Button>
              {reenable ? (
                <Button disabled={enabling} onClick={() => void enable()}>
                  {enabling ? t("启用中…") : t("重新启用")}
                </Button>
              ) : (
                <Button onClick={() => go({ name: "apps", tab: "installed" })}>{t("返回已安装")}</Button>
              )}
            </div>
          }
        />
        {confirmEl}
      </div>
    );
  }
  if (needsConsent(detail))
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AppConsentView
          detail={detail}
          bindings={bindings}
          onBind={(slot, agentId) => setBindings((b) => ({ ...b, [slot]: agentId }))}
          busy={busy}
          onConfirm={() => void confirm()}
          pin={pin}
          onPin={setPin}
          onCancel={() => go({ name: "apps", tab: "discover" })}
        />
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppApprovalsBar approvals={runner.approvals} onDecide={(id, ok) => void decide(id, ok)} />
      {confirmEl}
      {runner.prompts}
      {iterating && (
        <CreateAppDialog
          initial={{ mode: "iterate", appId: appRef.slice(4), ...(iterateNote ? { description: iterateNote } : {}) }}
          onClose={() => {
            setIterating(false);
            setIterateNote(undefined);
          }}
        />
      )}
      {runner.denied && (
        <MissingPermissionBar
          detail={detail}
          denied={runner.denied}
          fix={permissionFixFor(detail, runner.denied, canEditWorkspace)}
          busy={fixing}
          onAct={() => void fixPermission(runner.denied!)}
          onDismiss={() => runner.setDenied(null)}
        />
      )}
      {/* 暗色下留边加框（base.css）：应用多半是自己的浅色，整块铺满会和深色侧栏硬切（设计复核 I-4） */}
      <div data-app-page-frame className="min-h-0 flex-1">
        <AppFrame key={runner.frameKey} ref={runner.frame} url={runner.entryUrl} title={detail.name} />
      </div>
    </div>
  );
}
