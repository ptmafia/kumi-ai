import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, CircleMinus } from "lucide-react";
import { api, post, setWorkspace, workspaceId as currentWorkspaceId } from "@/api";
import type { Resource, Workspace } from "../../../../shared/types";
import { go } from "@/app/useRoute";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { copyCredentialList, copyResultTone, type CopyPreview, type CopyResult } from "./model";

/**
 * 「⋯ → 复制到其他工作空间」（server/integrations/copy.ts）：选一个自己是所有者的工作空间，把定义、动作、发布状态和凭据一起复制过去；
 * 凭据只在服务端重新加密，不经过浏览器。复制完服务端在那边试连一次，这里显示结果（人话），可以直接切换过去看。
 * 只有一个候选时直接选中；复制中不能关闭（请求已经发出，关掉也不会撤销）。
 * 安全复核（2026-10-14）：打开时取预览，列出会带走的工作空间凭据类别（可能是别的所有者填的），勾选确认后才能复制；
 * 授权码 OAuth 的令牌不复制，结果的主按钮是「去那边授权」。
 */
export function CopyIntegrationDialog({
  integration,
  targets,
  open,
  onClose,
  refresh,
}: {
  integration: Resource;
  targets: Workspace[];
  open: boolean;
  onClose: () => void;
  refresh: () => Promise<void>;
}) {
  const [target, setTarget] = useState<string>(targets.length === 1 ? targets[0]!.id : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CopyResult | null>(null);
  const [switching, setSwitching] = useState(false);
  const [preview, setPreview] = useState<CopyPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    setPreviewError(null);
    api<CopyPreview>(`/integrations/${integration.id}/copy-preview`)
      .then((p) => live && setPreview(p))
      .catch((e) => live && setPreviewError((e as Error).message));
    return () => {
      live = false;
    };
  }, [open, integration.id, previewKey]);
  const creds = preview ? copyCredentialList(preview) : null;
  const targetName = targets.find((w) => w.id === target)?.name ?? "";
  const ready = !!preview && !!target && (!creds || confirmed);

  const close = () => {
    if (busy || switching) return;
    onClose();
  };
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await post<CopyResult>(`/integrations/${integration.id}/copy`, { workspaceId: target, ...(creds ? { confirmCredentials: true } : {}) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // 切换到目标工作空间并打开复制出来的集成；失败就换回来
  const openThere = async () => {
    if (!result) return;
    const prev = currentWorkspaceId;
    setSwitching(true);
    setWorkspace(result.workspaceId);
    // 先换地址再刷新：刷新完列表里已经没有源集成，地址还指着它的话页面会当作「找不到」退回列表
    go({ name: "connections", tab: "integrations", id: result.id });
    try {
      await refresh();
      onClose();
    } catch (e) {
      setWorkspace(prev);
      go({ name: "connections", tab: "integrations", id: integration.id });
      setError(t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }));
    } finally {
      setSwitching(false);
    }
  };

  const tone = result ? copyResultTone(result) : null;
  const ToneIcon = tone === "ok" ? CircleCheck : tone === "warn" ? CircleAlert : CircleMinus;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent size="sm" data-integration-copy-dialog onEscapeKeyDown={(e) => (busy || switching) && e.preventDefault()} onPointerDownOutside={(e) => (busy || switching) && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{result ? t("已复制到「{workspace}」", { workspace: result.workspaceName }) : t("复制「{name}」到其他工作空间", { name: integration.name })}</DialogTitle>
          {!result && <DialogDescription>{t("在你管理的另一个工作空间里直接用它，不用再填一遍凭据。")}</DialogDescription>}
        </DialogHeader>
        <DialogBody>
          {result ? (
            <div className="flex flex-col gap-3" data-integration-copy-result>
              <p className={cn("m-0 flex items-start gap-2 text-ui", tone === "ok" ? "text-ok-fg" : tone === "warn" ? "text-warn-fg" : "text-ink-2")} role="status">
                <ToneIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words">{result.test.message}</span>
              </p>
              <p className="m-0 text-caption text-ink-3">
                {result.status === "ready" ? t("在那边是「已发布」：Kumi 可以直接用。") : result.publishProblem ? t("在那边先放在草稿：{reason}", { reason: result.publishProblem }) : t("在那边是草稿，和这里一样。")}
              </p>
              {result.notes.map((n) => (
                <p key={n} className="m-0 text-caption text-ink-3 break-words">
                  {n}
                </p>
              ))}
            </div>
          ) : (
            <>
              <FormRow id="int-copy-target" label={t("复制到")}>
                {(a11y) => (
                  <Select value={target} onValueChange={setTarget} disabled={busy}>
                    <SelectTrigger id={a11y.id} aria-describedby={a11y["aria-describedby"]} aria-invalid={a11y["aria-invalid"]}>
                      <SelectValue placeholder={t("选择工作空间")} />
                    </SelectTrigger>
                    <SelectContent>
                      {targets.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          <span className="truncate">{w.name}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormRow>
              {previewError ? (
                <p className="m-0 flex flex-wrap items-center gap-2 text-ui text-err-fg" role="alert">
                  {t("没能读取要复制的内容：{error}", { error: previewError })}
                  <Button variant="secondary" size="sm" onClick={() => setPreviewKey((k) => k + 1)}>
                    {t("重试")}
                  </Button>
                </p>
              ) : !preview ? (
                <Spinner label={t("加载中…")} />
              ) : (
                <>
                  <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption text-ink-3" data-integration-copy-what>
                    <li>{t("· 一起带过去：地址、认证方式、全部动作、发布状态。")}</li>
                    {creds && <li className="text-ink-2">{t("· 会带走工作空间凭据：{list}。在服务器上重新加密，不经过浏览器。", { list: creds })}</li>}
                    {preview.user && <li>{t("· 你自己的连接也带过去；其他成员要在那边各自连接。")}</li>}
                    {preview.needsAuthorization && <li>{t("· 授权令牌不复制：复制后要在那边授权一次。")}</li>}
                    <li>{t("· 复制完会在那边试连一次，告诉你能不能直接用。两边以后各改各的，互不影响。")}</li>
                  </ul>
                  {creds && (
                    <label className="flex items-start gap-2 text-ui text-ink-2" data-integration-copy-confirm>
                      <Checkbox className="mt-0.5" checked={confirmed} disabled={busy} onCheckedChange={(v) => setConfirmed(!!v)} />
                      <span className="min-w-0 break-words">
                        {targetName ? t("我确认把这些凭据复制到「{workspace}」。这里的其他所有者会收到通知。", { workspace: targetName }) : t("我确认把这些凭据复制过去。这里的其他所有者会收到通知。")}
                      </span>
                    </label>
                  )}
                </>
              )}
            </>
          )}
          {error && (
            <p className="m-0 text-ui text-err-fg break-words" role="alert">
              {t("没能复制：{error}", { error })}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {result ? (
            <>
              <Button variant="secondary" disabled={switching} onClick={close}>
                {t("留在这里")}
              </Button>
              <Button disabled={switching} onClick={() => void openThere()} data-integration-copy-open>
                {switching && <Spinner aria-hidden className="size-3.5" />}
                {result.test.needsAuthorization ? t("去那边授权") : t("切换过去查看")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" disabled={busy} onClick={close}>
                {t("取消")}
              </Button>
              <Button disabled={!ready || busy} onClick={() => void submit()} data-integration-copy-submit>
                {busy && <Spinner aria-hidden className="size-3.5" />}
                {busy ? t("复制并试连中…") : t("复制")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
