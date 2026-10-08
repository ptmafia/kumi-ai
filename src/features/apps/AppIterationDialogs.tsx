import { useEffect, useState } from "react";
import { useDialogGuard } from "@/components/useDialogGuard";
import { toast } from "sonner";
import { api, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime, formatListTime } from "@/lib/format";
import type { AppDetail, AppVersion } from "../../../shared/types";
import { t } from "@/lib/i18n";

/** 历史里的 note：rollback:vN → 「回滚自 vN」 */
export function versionNote(note?: string): string {
  const m = /^rollback:v(\d+)$/.exec(note ?? "");
  return m ? t("回滚自 v{version}", { version: m[1] }) : "";
}

/**
 * 版本历史（docs/superpowers/specs/2026-10-07-app-creation-design.md §2.4）：每一版谁在什么时候发布的；
 * 能编辑的人可以把某一版重新发布成新版本（回滚不删除任何版本）。
 */
export function AppVersionsDialog({ detail, onClose, onRolledBack }: { detail: AppDetail; onClose: () => void; onRolledBack: () => void }) {
  const [list, setList] = useState<AppVersion[] | null>(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<AppVersion | null>(null);
  useEffect(() => {
    api<AppVersion[]>(`/apps/${encodeURIComponent(detail.ref)}/versions`)
      .then(setList)
      .catch((e) => setError((e as Error).message));
  }, [detail.ref]);
  return (
    <>
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("「{name}」的版本历史", { name: detail.name })}</DialogTitle>
            <DialogDescription>{t("回滚会把那一版重新发布成新版本，之后的版本都还在，随时可以再切回来。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {error ? (
              <p role="alert" className="m-0 text-ui text-err-fg">
                {t("加载失败：{error}", { error })}
              </p>
            ) : !list ? (
              <Skeleton className="h-32 w-full" />
            ) : (
              <ul aria-label={t("版本")} className="m-0 flex list-none flex-col rounded-md border border-border-soft p-0">
                {list.map((v) => (
                  <li key={v.version} className="flex items-center gap-3 border-b border-divider px-3 py-2 last:border-b-0">
                    <span className="w-10 shrink-0 font-mono text-ui font-semibold tabular-nums text-ink">v{v.version}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui text-ink">
                        {v.publishedByName || t("未知成员")}
                        {versionNote(v.note) && <span className="text-ink-3"> · {versionNote(v.note)}</span>}
                      </span>
                      {v.changes && <span className="block text-caption text-ink-2 [overflow-wrap:anywhere]">{v.changes}</span>}
                      <span className="block truncate text-caption text-ink-3" title={formatFullTime(v.publishedAt)}>
                        {formatListTime(v.publishedAt)}
                        {!v.hasSource && <> · {t("没有源码")}</>}
                      </span>
                    </span>
                    {v.current ? (
                      <Badge variant="ok" className="shrink-0">
                        {t("当前版本")}
                      </Badge>
                    ) : (
                      detail.canEdit &&
                      detail.available && (
                        <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setTarget(v)}>
                          {t("回滚到这一版")}
                        </Button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              {t("关闭")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!target}
        onClose={() => setTarget(null)}
        title={t("回滚到 v{version}？", { version: target?.version ?? 0 })}
        description={t("会把 v{version} 重新发布成 v{next}，所有人打开的都是这一版；用户的数据不受影响。", { version: target?.version ?? 0, next: detail.version + 1 })}
        confirmLabel={t("回滚")}
        errorPrefix={t("回滚失败：")}
        successMessage={t("已回滚，现在是 v{next}", { next: detail.version + 1 })}
        onConfirm={async () => {
          await post(`/apps/${encodeURIComponent(detail.ref)}/rollback`, { version: target!.version }, { timeoutMs: LONG_TIMEOUT_MS });
          onRolledBack();
          onClose();
        }}
      />
    </>
  );
}

/** 存为团队模板（§5）：名字 + 说明；源码来自当前版本 */
export function SaveTemplateDialog({ detail, onClose }: { detail: AppDetail; onClose: () => void }) {
  const [name, setName] = useState(t("{name} 模板", { name: detail.name }));
  const [prompt, setPrompt] = useState(detail.description);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/apps/${encodeURIComponent(detail.ref)}/template`, { name: name.trim(), prompt: prompt.trim() });
      toast.success(t("已存为团队模板"), { description: t("成员在「创建应用 → 从模板」里就能用它起步。") });
      onClose();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: false, onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("存为团队模板")}</DialogTitle>
          <DialogDescription>{t("把这个应用当前版本的源码存成模板，工作空间成员都能从它起步做自己的应用；原应用不受影响。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">{t("模板名")}</span>
              <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">{t("说明（适合做什么、怎么改）")}</span>
              <Textarea rows={4} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </label>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !name.trim()} onClick={() => void submit()}>
            {busy ? t("保存中…") : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
