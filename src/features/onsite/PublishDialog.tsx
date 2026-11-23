// 站内触达编辑页的「发布… / 更新投放… / 停止…」对话框（计划 2026-11-22-ptengine-native Task 29；静态稿 p5-05）：正文是 PublishCard / UpdateCard / StopCard
// （与 Agent 的确认卡同一份），确认 = 带卡上的指纹开始（期间内容变了服务端退回新卡，这里换上并提示一句）；开始后对话框里接着显示进度（可以关掉，回来接着看）。
import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Flag, Send, Square, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import type { OnsiteUpdateInput, OnsiteView } from "../../../shared/onsite/api.ts";
import { stopFingerprint, type OnsitePlan } from "../../../shared/onsite/publish.ts";
import { ONSITE_MIN_SAMPLE } from "../../../shared/onsite/report.ts";
import { getOnsite, onsiteAbEndPlan, onsitePublishPlan, onsiteStopPlan, onsiteUpdatePlan, startOnsiteAbEnd, startOnsitePublish, startOnsiteUpdate } from "./api";
import type { OnsiteAbKeep } from "../../../shared/onsite/ab.ts";
import { PublishCard, publishCardSummary } from "./PublishCard";
import { UpdateCard, updateCardSummary } from "./UpdateCard";
import { StopCard, stopCardSummary } from "./StopCard";
import { stopOnsiteWithConclusion } from "./dataApi";
import { PublishProgress } from "./PublishProgress";

/** end_ab：结束可选 A/B、留下一版继续投放（Task 32；正文同更新投放卡） */
export type OnsiteDialogMode = { kind: "publish"; ids: string[] } | { kind: "update"; id: string; input: OnsiteUpdateInput } | { kind: "stop"; id: string; conclusion?: boolean } | { kind: "end_ab"; id: string; keep: OnsiteAbKeep } | { kind: "progress"; id: string };

const DESC: Record<OnsiteDialogMode["kind"], string> = {
  publish: msg("确认后符合条件的真实访客会看到它。发布在后台进行，可以离开；中途出问题访客看不到。"),
  update: msg("确认后改动对新的访问生效。更新在后台进行，中途出问题访客看到的还是原来的。"),
  stop: msg("确认后访客不会再看到它，已有的数据保留。"),
  end_ab: msg("确认后 Ptengine 里的 A/B 测试结束，所有符合条件的访客都看到留下的这一版。在后台进行，中途出问题访客照旧分成两组。"),
  progress: msg("在后台进行，可以关掉这个对话框，回来接着看。"),
};

/**
 * mode：发布（一条或批量）/ 更新投放（提议的人群与规则）/ 停止 / 只看进度。onChange：拿到新的视图（开始之后、进度变化、做完）。
 * 开始之后对话框换成进度：做完时 toast（PublishProgress）并可以关掉；关掉不影响后台。
 */
export function PublishDialog({ mode, canEdit, onClose, onChange }: { mode: OnsiteDialogMode; canEdit: boolean; onClose: () => void; onChange: (v: OnsiteView) => void }) {
  const [plan, setPlan] = useState<OnsitePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<OnsiteView | null>(null);
  /** 停止时记一条结论（Task 31；默认记） */
  const [conclusion, setConclusion] = useState({ record: mode.kind === "stop" ? mode.conclusion !== false : true, note: "" });
  const titleId = useId();
  const id = mode.kind === "publish" ? mode.ids[0]! : mode.id;
  const load = useCallback(async () => {
    setError(null);
    try {
      if (mode.kind === "progress") setProgress(await getOnsite(mode.id));
      else setPlan(mode.kind === "publish" ? await onsitePublishPlan(mode.ids) : mode.kind === "update" ? await onsiteUpdatePlan(mode.id, mode.input) : mode.kind === "end_ab" ? await onsiteAbEndPlan(mode.id, mode.keep) : await onsiteStopPlan(mode.id));
    } catch (e) {
      setError((e as { message?: string })?.message ?? t("没能取到确认卡，稍后重试"));
    }
  }, [mode]);
  useEffect(() => void load(), [load]);

  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      let v: OnsiteView;
      if (mode.kind === "publish") v = (await startOnsitePublish(mode.ids, plan.fingerprint)).items[0]!;
      else if (mode.kind === "update") v = await startOnsiteUpdate(mode.id, { ...mode.input, fingerprint: plan.fingerprint });
      else if (mode.kind === "end_ab") v = await startOnsiteAbEnd(mode.id, mode.keep, plan.fingerprint);
      else {
        // 记不记结论进指纹：按勾选换上对应的那一份
        const r = await stopOnsiteWithConclusion(id, stopFingerprint(plan.fingerprint, conclusion.record), conclusion.record, conclusion.note.trim() || null);
        v = r;
        if (r.learning === "recorded") toast.success(t("onsite-data::效果已记成一条结论，在「数据」页签里能看到"));
        else if (r.learning === "no_data") toast.info(t("onsite-data::还没有曝光，这次没记结论"));
        else if (r.learning === "small_sample") toast.info(t("onsite-data::曝光不到 {n} 人，数据太少，这次没记结论", { n: ONSITE_MIN_SAMPLE }));
        else if (r.learning === "unavailable") toast.warning(t("onsite-data::数据这次没取到，结论没记上：之后可以在「数据」页签里「记一条结论」"));
      }
      onChange(v);
      // 批量发布：对话框跟第一条的进度（每条各自在编辑页上看）
      setProgress(v);
    } catch (e) {
      const err = e as { code?: string; message?: string; details?: { plan?: OnsitePlan } };
      if (err.code === "onsite_plan_changed" && err.details?.plan) {
        setPlan(err.details.plan);
        toast.info(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
      } else if (err.code === "onsite_blocked") await load();
      else toast.error(err.message ?? t("没能开始，稍后重试"));
    } finally {
      setBusy(false);
    }
  };

  const s = mode.kind === "update" || mode.kind === "end_ab" ? updateCardSummary(plan) : mode.kind === "stop" ? stopCardSummary(plan) : mode.kind === "publish" ? publishCardSummary(plan) : { title: t("进度"), confirm: "" };
  const showProgress = !!progress;
  const blocked = !plan || plan.blocking.length > 0;
  const Icon = mode.kind === "stop" ? Square : mode.kind === "update" ? RefreshCw : mode.kind === "end_ab" ? Flag : Send;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="lg" aria-labelledby={titleId} data-onsite-dialog={mode.kind}>
        <DialogHeader>
          <DialogTitle id={titleId}>{s.title}</DialogTitle>
          <DialogDescription>{t(DESC[showProgress ? "progress" : mode.kind])}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {showProgress ? (
            progress!.progress ? (
              <PublishProgress
                view={progress!}
                canEdit={canEdit}
                onChange={(v) => {
                  setProgress(v);
                  onChange(v);
                }}
              />
            ) : (
              <p className="m-0 text-caption text-ink-2" role="status" data-onsite-progress="done">
                {mode.kind === "end_ab" && progress!.status === "live" ? t("A/B 测试已结束：留下的这一版继续投放，通常几分钟内生效。") : progress!.status === "live" ? t("已开始投放：通常几分钟内生效。") : progress!.status === "scheduled" ? t("已排期：到开始时间 Ptengine 自动开始投放。") : progress!.status === "stopped" ? t("已停止投放：访客不会再看到它。") : t("已经做完了。")}
              </p>
            )
          ) : plan ? (
            mode.kind === "update" || mode.kind === "end_ab" ? <UpdateCard plan={plan} /> : mode.kind === "stop" ? <StopCard plan={plan} conclusion={{ ...conclusion, onChange: setConclusion }} /> : <PublishCard plan={plan} />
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
              {t("正在核对创意、人群、页面与档案…")}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {showProgress ? (
            <Button variant="secondary" onClick={onClose} data-onsite-dialog-close>
              {t("关闭")}
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={busy}>
                {mode.kind === "stop" ? t("继续投放") : mode.kind === "end_ab" ? t("继续测试") : t("取消")}
              </Button>
              <Button onClick={() => void confirm()} disabled={blocked || busy} title={plan?.blocking.length ? t("先处理上面的阻止项") : undefined} data-onsite-confirm={mode.kind}>
                {busy ? <Spinner className="size-3.5" /> : <Icon />}
                {s.confirm}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
