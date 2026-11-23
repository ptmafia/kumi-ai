// A/B 测试收尾的对话框（计划 2026-11-22-ptengine-native Task 24）：推全版本 B…、保留原版并结束…、撤回推全…、删除测试…
// 正文是 PromoteCard（与 Agent 的确认卡同一份），确认带卡上的指纹（期间测试变了服务端退回新卡，这里换上并提示一句，对话框不关）。
// 推全 / 保留原版 / 撤回推全之后在后台做，进度在测试面板上（AbTestView）；删除测试马上做完，回调里由调用方离开这一页。
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CircleAlert, FileUp, Trash2, Undo2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import type { AbTestView } from "../../../shared/abtests/api.ts";
import type { AbDeletePlan, AbKeepPlan, AbPromotePlan, AbUndoPromotePlan } from "../../../shared/abtests/promote.ts";
import { abDeletePlan, abKeepPlan, abPromotePlan, abUndoPlan, deleteAbTestNow, exitAbEnd, startAbKeep, startAbPromote, startAbUndo } from "./api";
import { DeleteCard, deleteCardSummary, KeepCard, keepCardSummary, PromoteCard, promoteCardSummary } from "./PromoteCard";

type Err = { code?: string; message?: string; details?: { plan?: unknown } };

/** 取确认卡；错误与「重新取」 */
function usePlan<P>(load: () => Promise<P>) {
  const [plan, setPlan] = useState<P | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    setError(null);
    try {
      setPlan(await load());
    } catch (e) {
      setError((e as Err).message ?? t("没能取到确认卡，稍后重试"));
    }
  }, [load]);
  useEffect(() => void reload(), [reload]);
  return { plan, setPlan, error, reload };
}

function Loading({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return error ? (
    <div role="alert" className="flex flex-col items-start gap-2 text-caption text-err-fg">
      <span className="flex items-start gap-1.5">
        <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {error}
      </span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("重新取")}
      </Button>
    </div>
  ) : (
    <div className="flex items-center gap-2 py-4 text-caption text-ink-3" role="status">
      <Spinner className="size-4" />
      {t("正在核对测试与档案…")}
    </div>
  );
}

/** 推全 / 保留原版：普通对话框（正文较长，宽 md），主按钮是这件事本身 */
function EndDialog<P extends { blocking: unknown[]; fingerprint: string }>({
  load,
  start,
  summary,
  body,
  description,
  onClose,
  onStarted,
  attr,
}: {
  load: () => Promise<P>;
  start: (fingerprint: string) => Promise<AbTestView>;
  summary: (p: P | null) => { title: string; confirm: string };
  body: (p: P) => ReactNode;
  description: string;
  onClose: () => void;
  onStarted: (v: AbTestView) => void;
  attr: string;
}) {
  const { plan, setPlan, error, reload } = usePlan(load);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const s = summary(plan);
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      onStarted(await start(plan.fingerprint));
      onClose();
    } catch (e) {
      const err = e as Err;
      if (err.code === "abtest_plan_changed" && err.details?.plan) {
        setPlan(err.details.plan as P);
        toast.info(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
      } else toast.error(err.message ?? t("没能开始，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="md" aria-labelledby={titleId} {...{ [attr]: "" }}>
        <DialogHeader>
          <DialogTitle id={titleId}>{s.title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">{plan ? body(plan) : <Loading error={error} onRetry={() => void reload()} />}</DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void confirm()} disabled={!plan || plan.blocking.length > 0 || busy} data-abtest-end-confirm>
            {busy ? <Spinner className="size-3.5" /> : <FileUp />}
            {s.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PromoteDialog({ test, onClose, onStarted }: { test: AbTestView; onClose: () => void; onStarted: (v: AbTestView) => void }) {
  const load = useCallback(() => abPromotePlan(test.id), [test.id]);
  return (
    <EndDialog<AbPromotePlan>
      load={load}
      start={(fp) => startAbPromote(test.id, fp)}
      summary={(p) => promoteCardSummary(p ?? { name: test.name, resumeFrom: null })}
      body={(p) => <PromoteCard plan={p} />}
      description={t("确认后在后台逐步完成，约 5 分钟；中途哪一步没成会停下来等你重试，页面始终能正常访问。")}
      onClose={onClose}
      onStarted={onStarted}
      attr="data-abtest-promote-dialog"
    />
  );
}

export function KeepDialog({ test, onClose, onStarted }: { test: AbTestView; onClose: () => void; onStarted: (v: AbTestView) => void }) {
  const load = useCallback(() => abKeepPlan(test.id), [test.id]);
  return (
    <EndDialog<AbKeepPlan>
      load={load}
      start={(fp) => startAbKeep(test.id, fp)}
      summary={(p) => keepCardSummary(p ?? { name: test.name, resumeFrom: null })}
      body={(p) => <KeepCard plan={p} />}
      description={t("确认后在后台完成，通常几秒；这个测试结束后不能再开始，要再测就新建一个。")}
      onClose={onClose}
      onStarted={onStarted}
      attr="data-abtest-keep-dialog"
    />
  );
}

/** 撤回推全：页面写回原版并重新发布；测试不会重新开始 */
export function UndoPromoteDialog({ test, onClose, onStarted }: { test: AbTestView; onClose: () => void; onStarted: (v: AbTestView) => void }) {
  const load = useCallback(() => abUndoPlan(test.id), [test.id]);
  const { plan, setPlan, error, reload } = usePlan<AbUndoPromotePlan>(load);
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      tone="primary"
      title={t("撤回推全：页面回到原版")}
      confirmLabel={t("撤回推全")}
      confirmDisabled={!plan || plan.blocking.length > 0}
      errorPrefix={t("没能撤回：")}
      onConfirm={async () => {
        if (!plan) return;
        try {
          onStarted(await startAbUndo(test.id, plan.fingerprint));
        } catch (e) {
          const err = e as Err;
          if (err.code === "abtest_plan_changed" && err.details?.plan) {
            setPlan(err.details.plan as AbUndoPromotePlan);
            throw new Error(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
          }
          throw e;
        }
      }}
      description={
        <div className="flex min-w-0 flex-col gap-2" data-abtest-undo-dialog>
          {plan ? (
            <>
              <span className="flex items-start gap-2">
                <Undo2 aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
                <span className="min-w-0 break-words">{t("落地页「{page}」从第 {to} 版（版本 B）回到原版第 {from} 版；草稿里推全改了的块也换回原版，推全之后你在草稿里做的别的改动留着（修订历史里能找回）。", { page: plan.page.name, to: plan.promotedVersion, from: plan.originalVersion })}</span>
              </span>
              <span>{t("A/B 测试不会重新开始，结论照样留着。")}</span>
              {plan.blocking.map((b) => (
                <span key={b.code} role="alert" className="rounded-xs bg-err-surface px-2.5 py-2 text-caption text-err-fg">
                  {b.text}
                </span>
              ))}
            </>
          ) : (
            <Loading error={error} onRetry={() => void reload()} />
          )}
        </div>
      }
    />
  );
}

/** 删除测试（不可逆）：危险确认 */
export function DeleteAbTestDialog({ test, onClose, onDeleted }: { test: Pick<AbTestView, "id" | "name">; onClose: () => void; onDeleted: () => void }) {
  const load = useCallback(() => abDeletePlan(test.id), [test.id]);
  const { plan, setPlan, error, reload } = usePlan<AbDeletePlan>(load);
  const s = deleteCardSummary(plan ?? { name: test.name });
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      tone="danger"
      title={s.title}
      confirmLabel={s.confirm}
      confirmDisabled={!plan || plan.blocking.length > 0}
      errorPrefix={t("没能删除：")}
      successMessage={t("A/B 测试已删除")}
      onConfirm={async () => {
        if (!plan) return;
        try {
          await deleteAbTestNow(test.id, plan.fingerprint);
          onDeleted();
        } catch (e) {
          const err = e as Err;
          if (err.code === "abtest_plan_changed" && err.details?.plan) {
            setPlan(err.details.plan as AbDeletePlan);
            throw new Error(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
          }
          throw e;
        }
      }}
      description={<div data-abtest-delete-dialog>{plan ? <DeleteCard plan={plan} /> : <Loading error={error} onRetry={() => void reload()} />}</div>}
    />
  );
}

/** 资产详情底部的「删除测试…」：进行中时写清要先停止（按钮照常可点，卡上给阻止项）；删除后由调用方离开这一页 */
export function DeleteTestZone({ test, onDeleted }: { test: AbTestView; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const live = test.status === "running" || test.status === "publishing" || test.status === "promoting";
  return (
    <section aria-label={t("删除测试")} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-divider pt-4" data-abtest-delete-zone>
      <span className="min-w-0 flex-1 text-caption text-ink-3">{live ? t("测试还在进行：先停止或推全，才能删除。") : t("删除后不能恢复：连同 Ptengine 里的记录和写进本体的结论。")}</span>
      <Button size="sm" variant="danger-soft" onClick={() => setOpen(true)} data-abtest-delete>
        <Trash2 />
        {t("删除测试…")}
      </Button>
      {open && <DeleteAbTestDialog test={test} onClose={() => setOpen(false)} onDeleted={onDeleted} />}
    </section>
  );
}

/** 收尾失败时的其他出口（都要人确认，写清后果）：跳过等待接着停掉测试 / 放弃推全回到测试中 / 不撤回了 */
export function EndExitDialog({ test, exit, onClose, onDone }: { test: AbTestView; exit: "skip_wait" | "abandon" | "cancel_undo"; onClose: () => void; onDone: (v: AbTestView) => void }) {
  const copy =
    exit === "skip_wait"
      ? { title: t("跳过等待，接着停掉测试？"), body: t("还没确认新页面已经在各地生效。现在停掉 Ptengine 里的测试，还拿到旧页面的访客会看到原版，直到他们那里的缓存更新（通常几分钟）。页面一直能正常访问。"), confirm: t("跳过等待，接着做"), tone: "primary" as const }
      : exit === "abandon"
        ? { title: t("放弃这次推全？"), body: t("页面还是原来的样子，A/B 测试回到测试中（访客照常分到两个版本）；草稿里刚写进去的版本 B 一并撤回（之后有人改过草稿就留着，可在修订历史里撤回）。之后还可以再推全。"), confirm: t("放弃推全"), tone: "primary" as const }
        : { title: t("不撤回推全了？"), body: t("页面保持现在的样子，测试仍是已推全。之后还可以再撤回（页面没再发布新版本时）。"), confirm: t("不撤回了"), tone: "primary" as const };
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      tone={copy.tone}
      title={copy.title}
      confirmLabel={copy.confirm}
      errorPrefix={t("没能完成：")}
      onConfirm={async () => onDone(await exitAbEnd(test.id, exit === "skip_wait" ? "skip-wait" : exit === "abandon" ? "abandon" : "cancel-undo"))}
      description={<span data-abtest-exit-dialog={exit}>{copy.body}</span>}
    />
  );
}
