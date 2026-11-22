// 编辑器测试设置里「发布测试…」的对话框与发布接口（计划 2026-11-22-ptengine-native Task 22）：正文是 PublishCard（与 Agent 的确认卡同一份），
// 阻止项就地给改法（目标对不上时从档案已有的目标里选一个），「发布测试」带卡上的指纹开始发布。
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { api, patch, post } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import type { AbTestView } from "../../../shared/abtests/api.ts";
import type { AbPublishBlock, AbPublishPlan } from "../../../shared/abtests/publish.ts";
import { PublishCard, publishCardSummary } from "./PublishCard";

const enc = encodeURIComponent;
export const getPublishPlan = (id: string) => api<AbPublishPlan>(`/ab-tests/${enc(id)}/publish-plan`);
export const startAbPublish = (id: string, fingerprint: string) => post<AbTestView>(`/ab-tests/${enc(id)}/publish`, { fingerprint });
export const retryAbPublish = (id: string) => post<AbTestView>(`/ab-tests/${enc(id)}/publish/retry`, {});
export const discardAbPublish = (id: string) => post<AbTestView>(`/ab-tests/${enc(id)}/publish/discard`, {});

/**
 * 编辑器测试设置的「发布测试…」：打开时取确认卡；阻止项就地给改法（目标对不上时从档案已有的目标里选一个，选了马上重取）；
 * 「发布测试」= 带卡上的指纹开始发布（期间内容变了服务端退回新卡，这里换上并提示一句）。onStarted：开始了（交回最新的测试视图）。
 */
export function PublishDialog({ testId, onClose, onStarted, onEditB }: { testId: string; onClose: () => void; onStarted: (v: AbTestView) => void; onEditB?: () => void }) {
  const [plan, setPlan] = useState<AbPublishPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const load = useCallback(async () => {
    setError(null);
    try {
      setPlan(await getPublishPlan(testId));
    } catch (e) {
      setError((e as { message?: string })?.message ?? t("没能取到确认卡，稍后重试"));
    }
  }, [testId]);
  useEffect(() => void load(), [load]);

  const pickGoal = async (goalId: string) => {
    setBusy(true);
    try {
      await patch(`/ab-tests/${enc(testId)}`, { settings: { goal: { kind: "ptengine_goal", goalId } } });
      await load();
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? t("没能改目标，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const v = await startAbPublish(testId, plan.fingerprint);
      onStarted(v);
      onClose();
    } catch (e) {
      const err = e as { code?: string; message?: string; details?: { plan?: AbPublishPlan; blocking?: AbPublishBlock[] } };
      if (err.code === "abtest_plan_changed" && err.details?.plan) {
        setPlan(err.details.plan);
        toast.info(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
      } else if (err.code === "abtest_publish_blocked") await load();
      else toast.error(err.message ?? t("没能开始发布，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  const fix = (b: AbPublishBlock): ReactNode => {
    const goals = (b.details?.goals as { id: string; name: string }[] | undefined) ?? [];
    if ((b.code === "abtest_goal_unmapped" || b.code === "abtest_goal_missing" || b.code === "abtest_goal_gone" || b.code === "abtest_goal_unsupported" || b.code === "abtest_goal_no_track") && goals.length)
      return (
        <Select onValueChange={(v) => void pickGoal(v)} disabled={busy}>
          <SelectTrigger size="sm" className="w-full max-w-72 bg-surface text-ink" aria-label={t("从档案已有的转化目标里选")} data-abtest-pick-goal>
            <SelectValue placeholder={t("从档案已有的转化目标里选…")} />
          </SelectTrigger>
          <SelectContent>
            {goals.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name || g.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    if ((b.code === "abtest_changes_problem" || b.code === "abtest_variant_blocked") && onEditB)
      return (
        <button type="button" onClick={() => (onClose(), onEditB())} className="relative hit-area self-start rounded-xs text-left font-medium text-err-fg underline outline-none focus-visible:shadow-focus">
          {t("去改版本 B")}
        </button>
      );
    return null;
  };
  const s = publishCardSummary(plan);
  const blocked = !plan || plan.blocking.length > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-xl" aria-labelledby={titleId} data-abtest-publish-dialog>
        <DialogHeader>
          <DialogTitle id={titleId}>{s.title}</DialogTitle>
          <DialogDescription>{t("确认后真实访客会被分到两个版本。发布在后台进行，中途出问题页面照常显示原版。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {plan ? (
            <PublishCard plan={plan} blockingSlot={fix} />
          ) : error ? (
            <div role="alert" className="flex flex-col items-start gap-2 text-caption text-err-fg">
              <span>{error}</span>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                {t("重新取")}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 py-6 text-caption text-ink-3" role="status">
              <Spinner className="size-4" />
              {t("正在核对版本 B、档案与目标…")}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void confirm()} disabled={blocked || busy} title={plan?.blocking.length ? t("先处理上面的阻止项") : undefined} data-abtest-publish-confirm>
            {busy ? <Spinner className="size-3.5" /> : <Send />}
            {s.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

