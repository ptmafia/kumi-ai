import { useCallback, useEffect, useState } from "react";
import { AppWindow, CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { AppDetail, AppInstallState, AppRef } from "../../../shared/types";
import { go, replaceRoute } from "@/app/useRoute";
import type { AppSettingsSection } from "@/app/routes";
import { AppFrame } from "@/components/AppFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AppApprovalsBar, appMenuActions, type AppMenuAction as ManageAction } from "./AppBarView";
import { canIterate, useAppPageChrome } from "./appMenu";
import { AppConsentView } from "./AppConsentView";
import { AppPermissionsView, MissingPermissionBar } from "./AppPermissionsView";
import { AppToolAgentsView } from "./AppToolAgentsView";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ShareDialog } from "../assets/ShareDialog";
import { useConfirm } from "@/components/useConfirm";
import { AppVersionsDialog, SaveTemplateDialog } from "./AppIterationDialogs";
import { AppAddressDialog, AppRenameDialog } from "./AppAddressDialog";
import { CreateAppDialog } from "./CreateAppDialog";
import { needsConsent, permissionFixFor, type DeniedScope } from "./model";
import { useAppHost } from "./useAppHost";
import { fixAppPermission } from "./api";
import { localeTag, t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";

/**
 * 应用页 #/apps/:ref（spec 2026-10-06 §3）：授权页 → 应用占满内容区（没有 Kumi 的外框条，应用用 SDK 的标准页头；
 * 操作在侧边栏应用条目的 ⋯ 菜单里，接着改另有快捷键 E 与 ⌘K，见 docs/ui-patterns.md「应用页与侧边栏应用菜单」）+ AppFrame。MCP Apps 宿主（src/features/ui-host）只认这个 iframe、这个应用的源，
 * 把应用的调用转给 /api/apps/:ref/invoke；应用触发的需确认操作在应用栏里由用户批准或拒绝。
 */
export function AppPage({
  appRef,
  refresh,
  isPlatformAdmin = false,
  canEditWorkspace = true,
  settings,
}: {
  appRef: AppRef;
  refresh: () => Promise<void>;
  isPlatformAdmin?: boolean;
  /** 工作空间角色不是查看者（查看者不能发起会话，也就不能迭代） */
  canEditWorkspace?: boolean;
  /**
   * 从侧边栏菜单进来的应用设置（#/apps/<ref>/settings[#锚点]）：独立的「应用设置」页合并前（feat/app-settings），
   * 先打开应用页上对应的对话框（分享 / 版本历史 / 设置与权限），关掉后回到应用页地址。"all" = 没有锚点。
   */
  settings?: AppSettingsSection | "all";
}) {
  const [detail, setDetail] = useState<AppDetail | null>(null);
  usePageTitle(detail?.name);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [permsOpen, setPermsOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [templating, setTemplating] = useState(false);
  const [iterating, setIterating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [pin, setPin] = useState(true);
  const [addressing, setAddressing] = useState(false);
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
  const changeScope = async (scope: string, grant: boolean) => {
    setBusy(true);
    try {
      await patch(`/apps/${encodeURIComponent(appRef)}/install`, grant ? { grant: [scope] } : { revoke: [scope] });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setToolAgents = async (toolAgents: string[]) => {
    setBusy(true);
    try {
      await patch(`/apps/${encodeURIComponent(appRef)}/install`, { toolAgents });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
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
  const listInStore = async () => {
    try {
      await post("/store/listings", { ref: appRef });
      toast.success(t("已上架到应用商店，所有工作空间的成员都能在「探索应用」里安装"));
    } catch (e) {
      toast.error(t("上架失败：{error}", { error: (e as Error).message }));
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
  useEffect(() => {
    if (!ready || !settings || !detail) return;
    if (settings === "versions" && detail.source === "workspace") setVersionsOpen(true);
    else if (settings === "sharing" && detail.mine && appRef.startsWith("res:")) setSharing(true);
    else setPermsOpen(true);
  }, [ready, settings, detail, appRef]);
  // 设置类对话框关掉后：地址回到应用页（不留历史）
  const leaveSettings = () => {
    if (settings) replaceRoute({ name: "app", ref: appRef });
  };
  const manage: Record<ManageAction, () => void> = {
    permissions: () => {},
    versions: () => setVersionsOpen(true),
    rename: () => setRenaming(true),
    address: () => setAddressing(true),
    template: () => setTemplating(true),
    share: () => setSharing(true),
    list: () =>
      ask({
        title: t("上架到应用商店？"),
        description: t("「{name}」当前版本的快照会出现在所有工作空间的「探索应用」里，任何成员都能安装。之后作者再发布不会影响商店里的版本。", { name: detail?.name ?? "" }),
        confirmLabel: t("上架"),
        tone: "primary",
        onConfirm: listInStore,
      }),
    manage: () => go({ name: "asset", assetId: appRef.slice(4) }),
    uninstall: () => askUninstall(detail?.name ?? ""),
  };

  if (error)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={CircleAlert}
          title={error.status === 404 ? t("找不到这个应用") : t("应用加载失败")}
          description={error.status === 404 ? t("它可能已被删除，或作者没有分享给你。") : error.message}
          action={<Button onClick={() => go({ name: "apps", tab: "discover" })}>{t("去探索应用")}</Button>}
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
    // 作者自己下线的空间应用（走查 CSE「不可用」）：给能编辑的人一条回来的路——让 Kumi 重新发布上线，而不是只能卸载
    const relaunch = detail.source === "workspace" && detail.unavailable === "offline" && detail.canEdit && canEditWorkspace;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={AppWindow}
          title={detail.unavailableReason ? t(detail.unavailableReason) : t("应用不可用")}
          description={relaunch ? t("这个应用已下线，地址打不开。让 Kumi 重新发布后恢复访问，安装记录和数据都还在。") : t("安装记录和你的数据都还在，应用恢复后可以继续使用。")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => askUninstall(detail.name)}>
                {t("卸载")}
              </Button>
              {relaunch ? (
                <Button onClick={() => setIterating(true)}>{t("重新上线")}</Button>
              ) : (
                <Button onClick={() => go({ name: "apps", tab: "installed" })}>{t("返回已安装")}</Button>
              )}
            </div>
          }
        />
        {confirmEl}
        {iterating && <CreateAppDialog initial={{ mode: "iterate", appId: appRef.slice(4), description: t("把这个应用重新发布上线，内容不用改。") }} onClose={() => setIterating(false)} />}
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
      {versionsOpen && (
        <AppVersionsDialog
          detail={detail}
          onClose={() => {
            setVersionsOpen(false);
            leaveSettings();
          }}
          onRolledBack={() => void load()}
        />
      )}
      {renaming && <AppRenameDialog detail={detail} onClose={() => setRenaming(false)} onRenamed={() => Promise.all([load(), refresh().catch(() => {})]).then(() => {})} />}
      {addressing && <AppAddressDialog detail={detail} onClose={() => setAddressing(false)} onChanged={() => Promise.all([load(), refresh().catch(() => {})]).then(() => {})} />}
      {templating && <SaveTemplateDialog detail={detail} onClose={() => setTemplating(false)} />}
      {iterating && (
        <CreateAppDialog
          initial={{ mode: "iterate", appId: appRef.slice(4), ...(iterateNote ? { description: iterateNote } : {}) }}
          onClose={() => {
            setIterating(false);
            setIterateNote(undefined);
          }}
        />
      )}
      {/* 分享：应用的可见性 / 授权即资产的（spec 2026-10-07-asset-governance-design.md §9.3）；商店应用（store:）不能分享 */}
      {sharing && appRef.startsWith("res:") && (
        <ShareDialog
          assetId={appRef.slice(4)}
          name={detail.name}
          kind="app"
          onClose={() => {
            setSharing(false);
            leaveSettings();
          }}
          onSaved={() => void Promise.all([load(), refresh().catch(() => {})])}
        />
      )}
      <Dialog
        open={permsOpen}
        onOpenChange={(o) => {
          if (o) return;
          setPermsOpen(false);
          leaveSettings();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail.canEdit && detail.source === "workspace" ? t("「{name}」的设置与权限", { name: detail.name }) : t("「{name}」的权限", { name: detail.name })}</DialogTitle>
            <DialogDescription>
              {/* 原来外框条上的来源 / 版本 / 可见范围 */}
              {detail.source === "store"
                ? t("v{version} · 来自应用商店 · {author}", { version: detail.version, author: detail.ownerName || t("未知作者") })
                : t("v{version} · {scope}", { version: detail.version, scope: detail.visibility === "workspace" ? t("已分享到工作空间") : detail.visibility === "folder" ? t("跟随目录") : t("仅自己可见") })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="m-0 text-caption text-ink-3">{t("撤销后马上生效：应用里用到这项权限的数字或按钮会不能用。应用以后更新也不会自动再拿回这项权限；撤销过的可以在这里恢复。")}</p>
            <AppPermissionsView detail={detail} busy={busy} onRevoke={(s) => void changeScope(s, false)} onGrant={(s) => void changeScope(s, true)} />
            {detail.manifest.tools.length > 0 && (
              <section className="mt-2 flex flex-col gap-2 border-t border-divider pt-3">
                <p className="m-0 text-ui font-semibold text-ink">{t("给 Agent 用的工具")}</p>
                <AppToolAgentsView detail={detail} busy={busy} onChange={(ids) => void setToolAgents(ids)} />
              </section>
            )}
            {/* 原来应用栏 ⋯ 里的管理操作（重命名、访问地址、存为模板、上架、资产详情、卸载） */}
            <section aria-label={t("管理")} className="mt-2 flex flex-wrap gap-2 border-t border-divider pt-3">
              {appMenuActions(detail, isPlatformAdmin && detail.source === "workspace")
                .filter((m) => m.action !== "permissions" && m.action !== "versions" && m.action !== "share")
                .map((m) => (
                  <Button
                    key={m.action}
                    size="sm"
                    variant={m.action === "uninstall" ? "ghost" : "secondary"}
                    className={m.action === "uninstall" ? "text-err-fg" : undefined}
                    onClick={() => {
                      setPermsOpen(false);
                      leaveSettings();
                      manage[m.action]();
                    }}
                  >
                    {m.label}
                  </Button>
                ))}
            </section>
          </DialogBody>
        </DialogContent>
      </Dialog>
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
      <div className="min-h-0 flex-1">
        <AppFrame key={runner.frameKey} ref={runner.frame} url={runner.entryUrl} title={detail.name} />
      </div>
    </div>
  );
}
