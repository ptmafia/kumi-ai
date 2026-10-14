import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch, post } from "@/api";
import type { AppDetail } from "../../../shared/types";
import { isVendorHostedUrl } from "../../../shared/hosted-url";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { t } from "@/lib/i18n";

/** 与服务端 APP_ADDRESS_RE 一致（server/engine/cloudflare-publish.ts） */
const ADDRESS_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** 地址标识的校验（K-14）：空、格式不对、和现在一样 */
export function addressError(value: string, current: string | undefined): string | null {
  const v = value.trim();
  if (!v) return t("请输入地址标识");
  if (!ADDRESS_RE.test(v)) return t("只能用小写英文字母、数字和 -，2–40 个字符，以字母或数字开头");
  if (v === current) return t("和现在的地址一样");
  return null;
}

/** 地址对话框的正文：当前地址（可复制）、地址标识输入框、改地址的后果 */
export function AppAddressBody({ detail, value, onChange, error }: { detail: AppDetail; value: string; onChange: (v: string) => void; error: string | null }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="text-caption text-ink-3">{t("当前地址")}</span>
        <div className="flex items-center gap-2">
          {/* 供应商默认域名不露出（走查 s5，shared/hosted-url.ts）：只写「Kumi 托管地址」，复制时给真实地址 */}
          {isVendorHostedUrl(detail.url) ? (
            <span className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-2 py-1 text-caption text-ink-2">{t("Kumi 托管地址 · {address}", { address: detail.address ?? "" })}</span>
          ) : (
            <code className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-caption text-ink-2" title={detail.url}>
              {detail.url}
            </code>
          )}
          <CopyButton text={detail.url} label={t("复制地址")} />
        </div>
      </div>
      <FormRow id="app-address" label={t("地址标识")} error={value.trim() && value.trim() !== detail.address ? error : null} help={t("现在是 {address}。只能用小写英文字母、数字和 -。", { address: detail.address ?? "" })}>
        {(a11y) => <Input {...a11y} value={value} spellCheck={false} autoComplete="off" className="font-mono" onChange={(e) => onChange(e.target.value.toLowerCase())} />}
      </FormRow>
      <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg">{t("改地址后，旧地址会失效：别人收藏或嵌入的旧链接打不开。在 Kumi 里打开、侧边栏、安装和数据都不受影响。")}</p>
    </div>
  );
}

/**
 * 「访问地址…」（K-14）：显示名可以随便改，地址标识单独改；改之前再确认一次（旧地址会失效）。
 */
export function AppAddressDialog({ detail, onClose, onChanged }: { detail: AppDetail; onClose: () => void; onChanged: () => void | Promise<void> }) {
  const [value, setValue] = useState(detail.address ?? "");
  const [confirming, setConfirming] = useState(false);
  // 确认框里点「取消」回到地址对话框（输入还在），改成功才整个关掉（设计走查 D-12）
  const done = useRef(false);
  const error = addressError(value, detail.address);
  return (
    <>
      <Dialog open={!confirming} onOpenChange={(o) => !o && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("「{name}」的访问地址", { name: detail.name })}</DialogTitle>
            <DialogDescription>{t("地址标识出现在应用的访问地址里，和显示名无关。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <AppAddressBody detail={detail} value={value} onChange={setValue} error={error} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              {t("关闭")}
            </Button>
            <Button disabled={!!error} onClick={() => setConfirming(true)}>
              {t("修改地址…")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
          if (done.current) onClose();
        }}
        tone="primary"
        title={t("把地址改成「{address}」？", { address: value.trim() })}
        description={
          isVendorHostedUrl(detail.url)
            ? t("旧地址会立即失效，收藏或嵌入的旧链接都打不开。显示名、版本、分享和安装不变。")
            : t("旧地址 {url} 会立即失效，收藏或嵌入的旧链接都打不开。显示名、版本、分享和安装不变。", { url: detail.url })
        }
        confirmLabel={t("修改地址")}
        errorPrefix={t("没能修改地址：")}
        successMessage={t("地址已修改")}
        onConfirm={async () => {
          await post(`/apps/${encodeURIComponent(detail.ref)}/address`, { address: value.trim() }, { timeoutMs: LONG_TIMEOUT_MS });
          done.current = true;
          await onChanged();
        }}
      />
    </>
  );
}

/** 「重命名…」（K-14）：只改显示名（侧边栏、卡片、商店），访问地址不变 */
export function AppRenameDialog({ detail, onClose, onRenamed }: { detail: AppDetail; onClose: () => void; onRenamed: () => void | Promise<void> }) {
  const [name, setName] = useState(detail.name);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const submit = async () => {
    if (!trimmed || trimmed === detail.name || busy) return;
    setBusy(true);
    try {
      await patch(`/assets/${detail.ref.slice(4)}`, { name: trimmed });
      await onRenamed();
      toast.success(t("已重命名"));
      onClose();
    } catch (e) {
      toast.error(t("重命名失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("重命名应用")}</DialogTitle>
          <DialogDescription>{t("显示名出现在侧边栏、卡片和应用商店里，访问地址不变。")}</DialogDescription>
        </DialogHeader>
        <form className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
        <DialogBody>
            <FormRow id="app-title" label={t("显示名")}>
              {(a11y) => <Input {...a11y} value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} />}
            </FormRow>
        </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={!trimmed || trimmed === detail.name || busy}>
              {busy && <Spinner aria-hidden className="size-3.5" />}
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
