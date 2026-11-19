import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Pause, Play, Send, TriangleAlert } from "lucide-react";
import type { FormRecord, FormVersionDiff } from "../../../../shared/forms/api.ts";
import type { FormDef } from "../../../../shared/forms/form.ts";
import { issueMessage, lintForm, type FormIssue } from "../../../../shared/forms/lint.ts";
import { go } from "@/app/useRoute";
import { StatusPill } from "@/components/StatusPill";
import { useConfirm } from "@/components/useConfirm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { FORM_STATUS } from "@/features/modules/moduleLists";
import { draftDiff, publishForm, setFormStatus } from "../api";

type Issue = Pick<FormIssue, "text" | "vars" | "parts" | "questionId">;
const issueText = (i: Issue) => issueMessage(i, (p) => t(p.text, p.vars));

/**
 * 发布面顶部（静态稿 04 顶栏右侧）：状态、线上第几版、草稿里没发布的改动、发布前要解决的问题；「发布 / 发布新版本」「暂停 / 恢复收集」。
 * 发布前先把编辑器里没存的改动存掉（flush），保证发出去的就是眼前看到的。
 */
export function PublishStatus({ record, def, canEdit, flush, onChanged }: { record: FormRecord; def: FormDef; canEdit: boolean; flush: () => Promise<void>; onChanged: () => Promise<void> }) {
  const [confirmEl, ask] = useConfirm();
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<FormVersionDiff | null>(null);
  const [serverIssues, setServerIssues] = useState<Issue[] | null>(null);
  const issues: Issue[] = useMemo(() => serverIssues ?? lintForm(def), [def, serverIssues]);
  useEffect(() => setServerIssues(null), [def]);
  const published = record.publishedVersion !== null;
  const s = FORM_STATUS[record.status] ?? FORM_STATUS.draft;
  const changed = !published || record.hasUnpublishedChanges;

  useEffect(() => {
    let alive = true;
    if (!published || !record.hasUnpublishedChanges) return setDiff(null);
    draftDiff(record.id)
      .then((d) => alive && setDiff(d))
      .catch(() => alive && setDiff(null));
    return () => {
      alive = false;
    };
  }, [record.id, published, record.hasUnpublishedChanges, record.updatedAt]);

  const toggle = () => {
    const pausing = record.status === "collecting";
    ask({
      title: pausing ? t("暂停收集？") : t("恢复收集？"),
      description: pausing ? t("暂停后填写页显示「已暂停」，提交接口返回已暂停；随时可以恢复。已收到的答卷不受影响。") : t("恢复后填写者可以继续提交答卷。"),
      confirmLabel: pausing ? t("暂停收集") : t("恢复收集"),
      tone: "primary",
      successMessage: pausing ? t("已暂停收集") : t("已恢复收集"),
      onConfirm: async () => {
        await setFormStatus(record.id, pausing ? "paused" : "collecting");
        await onChanged();
      },
    });
  };

  return (
    <section aria-label={t("发布状态")} data-publish-status={record.status} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <StatusPill tone={s.tone}>{s.label()}</StatusPill>
        <span className="text-ui text-ink tabular-nums">{published ? t("线上是第 {v} 版", { v: record.publishedVersion! }) : t("还没有发布过")}</span>
        <span className="text-caption text-ink-3">
          {!published ? t("发布后，填写页和提交接口才会开放。") : record.hasUnpublishedChanges ? t("草稿里有还没发布的修改") : t("草稿和线上版本一样")}
        </span>
        <div className="min-w-0 flex-1" />
        {published && record.links && (
          <Button variant="ghost" size="sm" asChild>
            <a href={record.links.page} target="_blank" rel="noreferrer noopener">
              <ExternalLink />
              {t("打开填写页")}
            </a>
          </Button>
        )}
        {canEdit && published && (record.status === "collecting" || record.status === "paused") && (
          <Button variant="secondary" size="sm" onClick={toggle} data-form-pause>
            {record.status === "collecting" ? <Pause /> : <Play />}
            {record.status === "collecting" ? t("暂停收集") : t("恢复收集")}
          </Button>
        )}
        {canEdit && (
          <Button size="sm" disabled={!changed} onClick={() => setOpen(true)} data-form-publish>
            <Send />
            {published ? t("发布新版本") : t("发布")}
          </Button>
        )}
      </div>
      {record.status === "closed" && (
        <Alert>
          <TriangleAlert />
          <AlertDescription>
            {record.closedReason === "deadline" ? t("已过截止时间，不再接收答卷。到「收集规则」里延后或去掉截止时间即可恢复。") : t("答卷已达到上限。到「收集规则」里调高或去掉上限即可恢复。")}
          </AlertDescription>
        </Alert>
      )}
      {diff && diff.summary.length > 0 && (
        <div className="rounded-md border border-dashed border-border-strong px-3 py-2">
          <p className="m-0 text-caption font-medium text-ink-2">{t("比第 {v} 版改了", { v: record.publishedVersion! })}</p>
          <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
            {diff.summary.slice(0, 8).map((x, i) => (
              <li key={i}>{x}</li>
            ))}
            {diff.summary.length > 8 && <li className="list-none text-ink-3">{t("还有 {n} 处", { n: diff.summary.length - 8 })}</li>}
          </ul>
        </div>
      )}
      {canEdit && issues.length > 0 && <IssueList issues={issues} formId={record.id} />}
      {canEdit && (
        <PublishDialog
          open={open}
          onOpenChange={setOpen}
          record={record}
          diff={diff}
          blocked={issues.length > 0}
          onPublish={async (note) => {
            try {
              await flush();
            } catch (e) {
              toast.error(t("草稿没能保存，这次没有发布：{reason}", { reason: (e as Error).message }));
              return false;
            }
            try {
              const r = await publishForm(record.id, note);
              toast.success(t("已发布第 {v} 版", { v: r.version }), { description: r.url });
              await onChanged();
              return true;
            } catch (e) {
              const err = e as { code?: string; details?: { issues?: Issue[] }; message: string };
              if (err.code === "form_not_publishable" && err.details?.issues) setServerIssues(err.details.issues);
              toast.error(err.message);
              return false;
            }
          }}
        />
      )}
      {confirmEl}
    </section>
  );
}

function IssueList({ issues, formId }: { issues: Issue[]; formId: string }) {
  return (
    <div role="alert" data-publish-issues className="rounded-md border border-warn-border bg-warn-surface px-3 py-2">
      <p className="m-0 text-caption font-medium text-warn-fg">{t("发布前还要处理 {n} 个问题", { n: issues.length })}</p>
      <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
        {issues.slice(0, 8).map((i, k) => (
          <li key={k}>{issueText(i)}</li>
        ))}
      </ul>
      <Button variant="link" size="sm" className="mt-1" onClick={() => go({ name: "formEdit", id: formId })}>
        {t("回到编辑器修改")}
      </Button>
    </div>
  );
}

function PublishDialog({ open, onOpenChange, record, diff, blocked, onPublish }: { open: boolean; onOpenChange: (v: boolean) => void; record: FormRecord; diff: FormVersionDiff | null; blocked: boolean; onPublish: (note?: string) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const published = record.publishedVersion !== null;
  const next = (record.publishedVersion ?? 0) + 1;
  useEffect(() => {
    if (open) setNote("");
  }, [open]);
  const submit = async () => {
    setBusy(true);
    const ok = await onPublish(note.trim() || undefined).finally(() => setBusy(false));
    if (ok) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{published ? t("发布第 {v} 版", { v: next }) : t("发布表单")}</DialogTitle>
          <DialogDescription>
            {published ? t("发布后填写者立刻看到新版本，链接和二维码不变；已收到的答卷不受影响。") : t("发布后会生成公开链接，填写页和提交接口开始收答卷。链接在第一次发布时定下，之后不变。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {diff && diff.summary.length > 0 && (
            <ul className="m-0 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
              {diff.summary.slice(0, 12).map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor="form-publish-note" className="text-caption text-ink-2">
              {t("这一版改了什么（可选）")}
            </Label>
            <Input id="form-publish-note" value={note} maxLength={500} placeholder={t("例如：加了一道关于气味的题")} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && !blocked && void submit()} />
          </div>
          {blocked && <p className="m-0 text-caption text-warn-fg">{t("还有没处理的问题，先回编辑器改好再发布。")}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
          <Button disabled={busy || blocked} onClick={() => void submit()} data-form-publish-confirm>
            {busy && <Spinner className="size-3.5" />}
            {published ? t("发布第 {v} 版", { v: next }) : t("发布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
