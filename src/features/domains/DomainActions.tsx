import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Combobox } from "@/components/Combobox";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useDialogGuard } from "@/components/useDialogGuard";
import { toastTrashed } from "@/features/assets/assetUi";
import { t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { deleteDomain, getDomain, setDomainProfile, type DomainPageRef, type DomainView } from "./api";
import { coverageOf, displayHost, type ProfileOption } from "./model";

/** 不归属任何档案（Q1：最多属于一个档案） */
const NONE = "__none";

/** 受影响的已发布页面：路径 → 页面名（根路径写 /）；看不到的只计数 */
function PageList({ pages, hidden }: { pages: DomainPageRef[]; hidden: number }) {
  return (
    <ul className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto rounded-md bg-surface-2 p-2 text-caption" data-domain-pages>
      {pages.map((p) => (
        <li key={p.id} className="flex min-w-0 gap-2">
          <code className="shrink-0 font-mono text-ink-2">{p.path || "/"}</code>
          <span className="min-w-0 [overflow-wrap:anywhere] text-ink" data-user-content>
            {p.name}
          </span>
        </li>
      ))}
      {hidden > 0 && <li className="text-ink-3">{t("另有 {n} 个你看不到的页面", { n: hidden })}</li>}
    </ul>
  );
}

/**
 * 更改所属档案（资产库行菜单、Task 8 详情）：选能编辑的档案或「不计入任何档案」；域名上有已发布页面时，服务端先 409 列出页面，
 * 确认后换档案并在后台重新部署这些页面（追踪代码跟着换）。
 */
export function ChangeProfileDialog({ domain, profiles, onClose, onDone }: { domain: { id: string; host: string; unicode: string; profileAssetId: string | null }; profiles: ProfileOption[]; onClose: () => void; onDone: (v: DomainView) => void }) {
  const [value, setValue] = useState<string>(domain.profileAssetId ?? NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ pages: DomainPageRef[]; hidden: number } | null>(null);
  const options = useMemo(
    () => [
      { value: NONE, label: t("不计入任何档案"), description: t("页面不带追踪代码、不计入 Ptengine 数据") },
      ...profiles.map((p) => ({ value: p.id, label: p.name, description: p.domains.slice(0, 3).join(" · "), keywords: p.domains, disabled: !p.editable, aside: !p.editable ? <span className="text-micro text-ink-3">{t("只有查看权限")}</span> : undefined })),
    ],
    [profiles],
  );
  const next = value === NONE ? null : value;
  const unchanged = next === domain.profileAssetId;
  // 换到的档案采集范围里没有这个域名：提示去 Ptengine 添加（与添加对话框同一套预判）
  const target = next ? profiles.find((p) => p.id === next) : undefined;
  const coverage = target && !unchanged ? coverageOf(domain.host, target.domains) : null;
  const submit = async (confirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const v = await setDomainProfile(domain.id, { profileAssetId: next, ...(confirmed ? { confirm: true } : {}) });
      toast.success(t("已更改档案"));
      onDone(v);
      onClose();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "domain_profile_confirm") setConfirm({ pages: (err.details?.pages as DomainPageRef[]) ?? [], hidden: Number(err.details?.hidden) || 0 });
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: !unchanged, onClose });
  const host = displayHost(domain.host, domain.unicode).primary;
  const n = confirm ? confirm.pages.length + confirm.hidden : 0;
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="md" data-change-profile>
        <DialogHeader>
          <DialogTitle>{t("更改档案")}</DialogTitle>
          <DialogDescription>
            <span className="[overflow-wrap:anywhere]" data-user-content>
              {host}
            </span>
            {" · "}
            {t("这个域名上的落地页计入所选档案的 Ptengine 数据，并带上它的追踪代码。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="change-profile">{t("计入档案")}</Label>
            <Combobox id="change-profile" label={t("计入档案")} searchPlaceholder={t("搜索档案（名称、域名）")} options={options} value={value} onChange={(v) => (setValue(v), setConfirm(null))} disabled={busy} />
          </div>
          {target && coverage && !coverage.covered && (
            <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-change-profile-coverage>
              {t("档案「{name}」的采集范围里还没有 {host} 或它的上级域名：换过去后要在 Ptengine 档案设置里加上，页面才会被采集。", { name: target.name, host: displayHost(domain.host, domain.unicode).primary })}
            </p>
          )}
          {target && coverage?.covered && (
            <p className="m-0 rounded-md bg-ok-bg px-3 py-2 text-caption text-ok-fg">{t("已在档案采集范围内（{domain}），不需要在 Ptengine 里改什么。", { domain: coverage.domain })}</p>
          )}
          {confirm && (
            <div role="alert" className="flex flex-col gap-2 rounded-md bg-warn-surface px-3 py-2.5 text-caption text-warn-fg">
              <p className="m-0">{t("这个域名上有 {n} 个已发布的页面，换档案后它们的 Ptengine 追踪代码会跟着换、在后台重新部署：", { n })}</p>
              <PageList pages={confirm.pages} hidden={confirm.hidden} />
            </div>
          )}
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {t("没能更改：{error}", { error })}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void submit(!!confirm)} disabled={busy || unchanged} data-change-profile-submit>
            {busy ? t("正在保存…") : confirm ? t("更改并重新部署 {n} 个页面", { n }) : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 删除域名（移到回收站，30 天内可恢复）：先取详情——有已发布页面时列出页面，给「全部下线后删除」（有看不到的页面时不能替人下线）；
 * 满足条件时多一个默认不勾的「同时从档案移除 {主域}」（§3.5-5）。
 */
export function DeleteDomainDialog({ domainId, onClose, onDone }: { domainId: string; onClose: () => void; onDone: () => void | Promise<void> }) {
  const [view, setView] = useState<DomainView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);
  useEffect(() => {
    getDomain(domainId).then(setView, (e) => setLoadError((e as Error).message));
  }, [domainId]);
  const host = view ? displayHost(view.host, view.unicode).primary : "";
  const pages = view?.pages ?? [];
  const hidden = view?.hiddenPages ?? 0;
  const live = pages.length + hidden;
  const removeOption = !!view?.ptengine.removeOption && !!view.ptengineRegDomain && !!view.profile;
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={live ? t("域名上还有已发布的页面") : t("删除域名？")}
      description={
        !view ? (
          <p className="m-0 text-ui text-ink-3">{loadError ? t("加载失败：{error}", { error: loadError }) : t("正在加载…")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <span className="block w-fit max-w-full rounded-md bg-surface-2 px-2 py-0.5 text-ui font-medium [overflow-wrap:anywhere] text-ink" data-user-content>
              {host}
            </span>
            {live ? (
              <>
                <p className="m-0">{t("下面这些页面发布在这个域名上。全部下线后才能删除；下线后访客打开这些地址会看到 404。")}</p>
                <PageList pages={pages} hidden={hidden} />
              </>
            ) : (
              <p className="m-0">{t("移到回收站，30 天内可以恢复。删除后 Kumi 不再为这个域名提供页面，DNS 里为它加的记录可以删掉。")}</p>
            )}
            {removeOption && (
              <div className="flex items-start gap-2">
                <Checkbox id="domain-delete-remove" checked={remove} onCheckedChange={(v) => setRemove(v === true)} className="mt-0.5" />
                <Label htmlFor="domain-delete-remove" className="text-ui font-normal">
                  {t("同时从档案「{name}」的采集范围移除 {domain}", { name: view.profile?.name ?? "", domain: view.ptengineRegDomain ?? "" })}
                </Label>
              </div>
            )}
          </div>
        )
      }
      blockedReason={hidden ? t("这个域名上还有 {n} 个你看不到的已发布页面，不能替你下线：请页面的所有者先下线", { n: hidden }) : null}
      confirmDisabled={!view}
      confirmLabel={live ? t("全部下线后删除") : t("移到回收站")}
      errorPrefix={t("删除失败：")}
      onConfirm={async () => {
        const r = await deleteDomain(domainId, { takeDownAll: live > 0, removeFromProfile: remove });
        // 撤销只恢复域名：已经下线的页面不会自动重新发布
        toastTrashed({ id: domainId, name: host }, onDone, live ? t("撤销只恢复域名，下线的 {n} 个页面不会自动重新发布", { n: live }) : undefined);
        if (r.ptengineRemove === "failed") toast.warning(t("没能从 Ptengine 档案移除 {domain}：请到 Ptengine 档案设置里手动删除", { domain: view?.ptengineRegDomain ?? "" }));
        await onDone();
      }}
    />
  );
}
