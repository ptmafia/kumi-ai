import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { AppDetail, AppInstallState, AppRef } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { AppFrame } from "@/components/AppFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { invokeApp } from "./api";
import { AppBarView, type PendingApproval } from "./AppBarView";
import { AppConsentView } from "./AppConsentView";
import { AppPermissionsView, MissingPermissionBar } from "./AppPermissionsView";
import { AppToolAgentsView } from "./AppToolAgentsView";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ShareDialog } from "../assets/ShareDialog";
import { createUiHost } from "../ui-host/host";
import { useUiPrompts } from "../ui-host/UiPrompts";
import { uiToolCall } from "../ui-host/calls";
import { useConfirm } from "@/components/useConfirm";
import { AppVersionsDialog, SaveTemplateDialog } from "./AppIterationDialogs";
import { AppAddressDialog, AppRenameDialog } from "./AppAddressDialog";
import { CreateAppDialog } from "./CreateAppDialog";
import { needsConsent, permissionFixFor, type DeniedScope } from "./model";
import { localeTag, t } from "@/lib/i18n";

/**
 * 应用页 #/apps/:ref（spec 2026-10-06 §3）：授权页 → 应用栏 + AppFrame。MCP Apps 宿主（src/features/ui-host）只认这个 iframe、这个应用的源，
 * 把应用的调用转给 /api/apps/:ref/invoke；应用触发的需确认操作在应用栏里由用户批准或拒绝。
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
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [permsOpen, setPermsOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [templating, setTemplating] = useState(false);
  const [iterating, setIterating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [pin, setPin] = useState(true);
  const [addressing, setAddressing] = useState(false);
  // 应用调用撞上的缺权限（走查周报助手）：提示条给一键的下一步；补好后重新加载应用（frameKey）
  const [denied, setDenied] = useState<DeniedScope | null>(null);
  const [fixing, setFixing] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [iterateNote, setIterateNote] = useState<string | undefined>(undefined);
  const frame = useRef<HTMLIFrameElement>(null);
  const [confirmEl, ask] = useConfirm();
  const { prompts, confirmTool, confirmLink } = useUiPrompts();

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
    setApprovals([]);
    setDenied(null);
    void load();
  }, [load]);

  const showFrame = !!detail && detail.available && !needsConsent(detail);
  const url = detail?.url ?? "";
  const version = detail?.version ?? 0;
  const scopesKey = (detail?.install.grantedScopes ?? []).join(" ");
  const scopes = useMemo(() => (scopesKey ? scopesKey.split(" ") : []), [scopesKey]);
  useEffect(() => {
    if (!showFrame) return;
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    // 应用页的宿主（交互卡片 §5.4）：displayMode 是 page；能力 = ai.kumi/app 扩展 + tools/call（本应用的工具）+ ui/open-link；
    // 应用页不在会话里，没有 ui/message / update-model-context
    const host = createUiHost({
      win: window as unknown as Parameters<typeof createUiHost>[0]["win"],
      frameWindow: () => frame.current?.contentWindow,
      origin,
      view: "page",
      context: () => ({ theme: "light", locale: localeTag(), containerDimensions: { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 } }),
      app: { appRef, appVersion: version, scopes },
      handlers: {
        invoke: (capability, args, onChunk, signal) =>
          invokeApp(
            appRef,
            capability,
            args,
            (chunk) => {
              const c = chunk as { kind?: string; actionId?: string; name?: string };
              // 应用触发的需确认操作在应用栏里由用户批准或拒绝；应用只收到这两个事件
              if (c?.kind === "approval_pending" && c.actionId) setApprovals((list) => (list.some((a) => a.actionId === c.actionId) ? list : [...list, { actionId: c.actionId!, name: c.name ?? "" }]));
              if (c?.kind === "approval_decided") setApprovals((list) => list.filter((a) => a.actionId !== c.actionId));
              onChunk(chunk);
            },
            signal,
            // 系统集成的写动作：与 tools/call 同一张确认卡，使用者允许后才执行
            confirmTool,
          ).catch((e: unknown) => {
            // 缺权限：应用照常收到 KumiError，Kumi 这边同时给出一键的下一步
            const err = e as { code?: string; details?: { scope?: unknown; label?: unknown; declared?: unknown } };
            if (err?.code === "permission_denied" && typeof err.details?.scope === "string")
              setDenied({ scope: err.details.scope, label: typeof err.details.label === "string" ? err.details.label : err.details.scope, declared: err.details.declared === true });
            throw e;
          }),
        callTool: (name, args) => uiToolCall({ appRef }, name, args, confirmTool),
        openLink: async (link) => {
          let u: URL;
          try {
            u = new URL(link);
          } catch {
            throw Object.assign(new Error(t("链接地址不对")), { status: 400 });
          }
          if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error(t("只能打开 http / https 链接")), { status: 400 });
          if (!(await confirmLink(u.toString()))) throw Object.assign(new Error(t("你没有打开这个链接")), { status: 403, code: "rejected" });
          window.open(u.toString(), "_blank", "noopener,noreferrer");
        },
      },
    });
    return () => host.dispose();
  }, [showFrame, url, version, appRef, scopes, confirmTool, confirmLink]);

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
      setApprovals((list) => list.filter((a) => a.actionId !== actionId));
    } catch (e) {
      toast.error(t("操作失败：{error}", { error: (e as Error).message }));
    }
  };
  const togglePin = async (pinned: boolean) => {
    try {
      await patch(`/apps/${encodeURIComponent(appRef)}/install`, { pinned });
      await Promise.all([load(), refresh().catch(() => {})]);
    } catch (e) {
      toast.error((e as Error).message);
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
      setDetail(await post<AppDetail>(`/apps/${encodeURIComponent(appRef)}/permissions`, { scope: d.scope }));
      setDenied(null);
      setFrameKey((k) => k + 1);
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
      <AppBarView
        detail={detail}
        approvals={approvals}
        onDecide={(id, ok) => void decide(id, ok)}
        onTogglePin={(v) => void togglePin(v)}
        onShare={() => setSharing(true)}
        onUninstall={() => askUninstall(detail.name)}
        isPlatformAdmin={isPlatformAdmin}
        onListInStore={() =>
          ask({
            title: t("上架到应用商店？"),
            description: t("「{name}」当前版本的快照会出现在所有工作空间的「探索应用」里，任何成员都能安装。之后作者再发布不会影响商店里的版本。", { name: detail.name }),
            confirmLabel: t("上架"),
            tone: "primary",
            onConfirm: listInStore,
          })
        }
        onManage={detail.source === "workspace" ? () => go({ name: "asset", assetId: appRef.slice(4) }) : undefined}
        onPermissions={() => setPermsOpen(true)}
        onVersions={() => setVersionsOpen(true)}
        onSaveTemplate={() => setTemplating(true)}
        onRename={() => setRenaming(true)}
        onAddress={() => setAddressing(true)}
        onIterate={detail.source === "workspace" && detail.canEdit && canEditWorkspace ? () => setIterating(true) : undefined}
      />
      {confirmEl}
      {prompts}
      {versionsOpen && <AppVersionsDialog detail={detail} onClose={() => setVersionsOpen(false)} onRolledBack={() => void load()} />}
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
          onClose={() => setSharing(false)}
          onSaved={() => void Promise.all([load(), refresh().catch(() => {})])}
        />
      )}
      <Dialog open={permsOpen} onOpenChange={(o) => !o && setPermsOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("「{name}」的权限", { name: detail.name })}</DialogTitle>
            <DialogDescription>{t("撤销后马上生效：应用里用到这项权限的数字或按钮会不能用。应用以后更新也不会自动再拿回这项权限；撤销过的可以在这里恢复。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <AppPermissionsView detail={detail} busy={busy} onRevoke={(s) => void changeScope(s, false)} onGrant={(s) => void changeScope(s, true)} />
            {detail.manifest.tools.length > 0 && (
              <section className="mt-2 flex flex-col gap-2 border-t border-divider pt-3">
                <p className="m-0 text-ui font-semibold text-ink">{t("给 Agent 用的工具")}</p>
                <AppToolAgentsView detail={detail} busy={busy} onChange={(ids) => void setToolAgents(ids)} />
              </section>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
      {denied && (
        <MissingPermissionBar
          detail={detail}
          denied={denied}
          fix={permissionFixFor(detail, denied, canEditWorkspace)}
          busy={fixing}
          onAct={() => void fixPermission(denied)}
          onDismiss={() => setDenied(null)}
        />
      )}
      <div className="min-h-0 flex-1">
        <AppFrame key={`${appRef}@${version}#${frameKey}`} ref={frame} url={new URL(detail.manifest.entry.replace(/^\//, ""), url).toString()} title={detail.name} />
      </div>
    </div>
  );
}
