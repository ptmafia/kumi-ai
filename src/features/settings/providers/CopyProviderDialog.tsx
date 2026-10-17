import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, CircleMinus } from "lucide-react";
import { api, post, setWorkspace, workspaceId as currentWorkspaceId } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { Resource, Workspace } from "../../../../shared/types";
import { go } from "@/app/useRoute";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { copyProviderTone, madeDefaultText, onlySource, parseSourceValue, sourceValue, type CopyProviderResult, type ProviderCopyPreview, type ProviderCopySource } from "./copyModel";

type Props = {
  open: boolean;
  onClose: () => void;
  refresh: () => Promise<void>;
} & (
  | /** 从这里复制出去：模型连接列表行 / 详情的「⋯ → 复制到其他工作空间」，选目标工作空间 */
  { mode: "push"; provider: Resource; targets: Workspace[]; /** 切换到目标工作空间之后（详情抽屉借它关掉自己：那条连接不在新空间里） */ onSwitched?: () => void }
  /** 复制到这里：「还没有接模型」提示与模型连接页的「从其他工作空间复制」，选来源（工作空间 · 连接），目标是当前工作空间 */
  | { mode: "pull"; workspaceName: string }
);

/**
 * 复制模型连接（server/provider-copy.ts）：与系统集成的复制对话框（connections/integrations/CopyIntegrationDialog.tsx）同一个结构——
 * 选工作空间 → 列出会带走的凭据类别（只有类别）并勾选确认 → 复制并在那边试连一次 → 人话结果。
 * API Key 只在服务器上重新加密，不经过浏览器。多一个勾选「复制后设为默认模型，Kumi 也用它」（默认勾上；试连没通过时服务端不设）。
 * 复制中不能关闭（请求已经发出，关掉也不会撤销）。
 */
export function CopyProviderDialog(props: Props) {
  const { open, onClose, refresh } = props;
  const push = props.mode === "push";
  const [target, setTarget] = useState<string>(push && props.targets.length === 1 ? props.targets[0]!.id : "");
  const [sources, setSources] = useState<ProviderCopySource[] | null>(null);
  const [picked, setPicked] = useState("");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ProviderCopyPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [makeDefault, setMakeDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CopyProviderResult | null>(null);
  const [switching, setSwitching] = useState(false);

  // 来源：push 是这条连接（当前工作空间）；pull 是下拉里选的那一条（别的工作空间，请求带那边的工作空间头）
  const from = push ? { workspaceId: currentWorkspaceId, providerId: props.provider.id } : parseSourceValue(picked);
  const sourceHeaders = from && !push ? { headers: { "x-workspace-id": from.workspaceId } } : {};
  const toWorkspace = push ? target : currentWorkspaceId;
  const toName = push ? (props.targets.find((w) => w.id === target)?.name ?? "") : props.workspaceName;

  // pull：打开时取候选
  useEffect(() => {
    if (!open || push) return;
    let live = true;
    setSources(null);
    setSourceError(null);
    api<ProviderCopySource[]>("/providers/copy-sources")
      .then((s) => {
        if (!live) return;
        setSources(s);
        setPicked((cur) => cur || onlySource(s));
      })
      .catch((e) => live && setSourceError((e as Error).message));
    return () => {
      live = false;
    };
  }, [open, push, retry]);
  // 选好来源后取预览（会不会带走 API Key）
  const fromKey = from ? `${from.workspaceId}/${from.providerId}` : "";
  useEffect(() => {
    if (!open || !from) return;
    let live = true;
    setPreview(null);
    setPreviewError(null);
    setConfirmed(false);
    api<ProviderCopyPreview>(`/providers/${from.providerId}/copy-preview`, sourceHeaders)
      .then((p) => live && setPreview(p))
      .catch((e) => live && setPreviewError((e as Error).message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 按来源与重试取
  }, [open, fromKey, retry]);

  const withKey = !!preview?.credentials.kinds.length;
  const ready = !!from && !!preview && !!toWorkspace && (!withKey || confirmed);
  const close = () => {
    if (busy || switching) return;
    onClose();
  };
  const submit = async () => {
    if (!ready || busy || !from) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<CopyProviderResult>(`/providers/${from.providerId}/copy`, { workspaceId: toWorkspace, ...(withKey ? { confirmCredentials: true } : {}), makeDefault }, { timeoutMs: LONG_TIMEOUT_MS, ...sourceHeaders });
      setResult(r);
      // 复制到这里：列表、默认模型、首页提示马上更新
      if (!push) await refresh().catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // push：切换到目标工作空间的模型连接页；失败就换回来
  const openThere = async () => {
    if (!result) return;
    const prev = currentWorkspaceId;
    setSwitching(true);
    setWorkspace(result.workspaceId);
    go({ name: "settings", tab: "models" });
    try {
      await refresh();
      onClose();
      if (props.mode === "push") props.onSwitched?.();
    } catch (e) {
      setWorkspace(prev);
      go({ name: "settings", tab: "models" });
      setError(t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }));
    } finally {
      setSwitching(false);
    }
  };

  const tone = result ? copyProviderTone(result) : null;
  const ToneIcon = tone === "ok" ? CircleCheck : tone === "warn" ? CircleAlert : CircleMinus;
  const defaultLine = result ? madeDefaultText(result) : null;
  const empty = !push && sources !== null && sources.length === 0;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent size="sm" data-provider-copy-dialog onEscapeKeyDown={(e) => (busy || switching) && e.preventDefault()} onPointerDownOutside={(e) => (busy || switching) && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>
            {result ? (push ? t("已复制到「{workspace}」", { workspace: result.workspaceName }) : t("已复制「{name}」", { name: result.name })) : push ? t("复制「{name}」到其他工作空间", { name: props.provider.name }) : t("从其他工作空间复制模型连接")}
          </DialogTitle>
          {!result && <DialogDescription>{push ? t("在你管理的另一个工作空间里直接用它，不用再找一遍 API Key。") : t("把你管理的其他工作空间里已经在用的模型连接复制过来，不用再找一遍 API Key。")}</DialogDescription>}
        </DialogHeader>
        <DialogBody>
          {result ? (
            <div className="flex flex-col gap-3" data-provider-copy-result>
              <p className={cn("m-0 flex items-start gap-2 text-ui", tone === "ok" ? "text-ok-fg" : tone === "warn" ? "text-warn-fg" : "text-ink-2")} role="status">
                <ToneIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words">{result.test.message}</span>
              </p>
              {defaultLine && <p className="m-0 text-caption text-ink-2 break-words">{defaultLine}</p>}
              {result.notes.map((n) => (
                <p key={n} className="m-0 text-caption text-ink-3 break-words">
                  {n}
                </p>
              ))}
            </div>
          ) : (
            <>
              {push ? (
                <FormRow id="provider-copy-target" label={t("复制到")}>
                  {(a11y) => (
                    <Select value={target} onValueChange={setTarget} disabled={busy}>
                      <SelectTrigger id={a11y.id} aria-describedby={a11y["aria-describedby"]} aria-invalid={a11y["aria-invalid"]}>
                        <SelectValue placeholder={t("选择工作空间")} />
                      </SelectTrigger>
                      <SelectContent>
                        {props.targets.map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            <span className="truncate">{w.name}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormRow>
              ) : sourceError ? (
                <p className="m-0 flex flex-wrap items-center gap-2 text-ui text-err-fg" role="alert">
                  {t("没能读取其他工作空间的模型连接：{error}", { error: sourceError })}
                  <Button variant="secondary" size="sm" onClick={() => setRetry((k) => k + 1)}>
                    {t("重试")}
                  </Button>
                </p>
              ) : sources === null ? (
                <Spinner label={t("加载中…")} />
              ) : empty ? (
                <p className="m-0 text-ui text-ink-2" data-provider-copy-empty>
                  {t("你管理的其他工作空间里还没有可以复制的模型连接（Kumi 模型每个工作空间都自带，不用复制）。")}
                </p>
              ) : (
                <FormRow id="provider-copy-source" label={t("复制哪一个")}>
                  {(a11y) => (
                    <Select value={picked} onValueChange={setPicked} disabled={busy}>
                      <SelectTrigger id={a11y.id} aria-describedby={a11y["aria-describedby"]} aria-invalid={a11y["aria-invalid"]}>
                        <SelectValue placeholder={t("选择模型连接")} />
                      </SelectTrigger>
                      <SelectContent>
                        {sources.map((w) => (
                          <SelectGroup key={w.workspaceId}>
                            <SelectLabel className="truncate">{w.workspaceName}</SelectLabel>
                            {w.providers.map((p) => (
                              <SelectItem key={p.id} value={sourceValue(w.workspaceId, p.id)} hint={p.inUse ? t("这个空间在用") : undefined}>
                                <span className="truncate">{p.name}</span>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormRow>
              )}
              {from && !empty &&
                (previewError ? (
                  <p className="m-0 flex flex-wrap items-center gap-2 text-ui text-err-fg" role="alert">
                    {t("没能读取要复制的内容：{error}", { error: previewError })}
                    <Button variant="secondary" size="sm" onClick={() => setRetry((k) => k + 1)}>
                      {t("重试")}
                    </Button>
                  </p>
                ) : !preview ? (
                  <Spinner label={t("加载中…")} />
                ) : (
                  <>
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption text-ink-3" data-provider-copy-what>
                      <li>{t("· 一起带过去：服务地址、模型和高级设置。")}</li>
                      {withKey && <li className="text-ink-2">{t("· 会带走 API Key。在服务器上重新加密，不经过浏览器。")}</li>}
                      <li>{t("· 复制完会在那边试连一次，告诉你能不能直接用。两边以后各改各的，互不影响。")}</li>
                    </ul>
                    {withKey && (
                      <label className="flex items-start gap-2 text-ui text-ink-2" data-provider-copy-confirm>
                        <Checkbox className="mt-0.5" checked={confirmed} disabled={busy} onCheckedChange={(v) => setConfirmed(!!v)} />
                        <span className="min-w-0 break-words">
                          {toName ? t("我确认把这个 API Key 复制到「{workspace}」。来源工作空间的其他所有者会收到通知。", { workspace: toName }) : t("我确认把这个 API Key 复制过去。来源工作空间的其他所有者会收到通知。")}
                        </span>
                      </label>
                    )}
                    <label className="flex items-start gap-2 text-ui text-ink-2" data-provider-copy-default>
                      <Checkbox className="mt-0.5" checked={makeDefault} disabled={busy} onCheckedChange={(v) => setMakeDefault(!!v)} />
                      <span className="min-w-0 break-words">{t("复制后设为那边的默认模型，Kumi 也用它（试连没通过时不设）")}</span>
                    </label>
                  </>
                ))}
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
            push ? (
              <>
                <Button variant="secondary" disabled={switching} onClick={close}>
                  {t("留在这里")}
                </Button>
                <Button disabled={switching} onClick={() => void openThere()} data-provider-copy-open>
                  {switching && <Spinner aria-hidden className="size-3.5" />}
                  {t("切换过去查看")}
                </Button>
              </>
            ) : (
              <Button onClick={close} data-provider-copy-done>
                {t("完成")}
              </Button>
            )
          ) : (
            <>
              <Button variant="secondary" disabled={busy} onClick={close}>
                {t("取消")}
              </Button>
              <Button disabled={!ready || busy} onClick={() => void submit()} data-provider-copy-submit>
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
