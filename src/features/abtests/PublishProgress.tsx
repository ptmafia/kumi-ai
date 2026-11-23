// 发布 A/B 测试的进度（计划 2026-11-22-ptengine-native Task 22）：测试设置顶上，发布 / 放弃发布在后台一步步做（server/abtests/publish.ts lp_abtest_publish）。
// 六步逐步打勾；失败的一步写原因并给「重试」（从这一步接着做）与「放弃发布」（删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿）；
// 一直写明「页面照常显示原版」——中途失败访客不受影响。做完了（测试中 / 回到草稿）告诉打开着的编辑器、发布页重新取。
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { getAbTest } from "./api";
import { notifyAbTestsChanged } from "./useAbTests";
import { stepDot } from "./PublishCard";
import { discardAbPublish, retryAbPublish } from "./PublishDialog";
import type { AbTestView } from "../../../shared/abtests/api.ts";
import { AB_DISCARD_STAGES, AB_PUBLISH_STAGES, AB_STAGE_LABEL, type AbDiscardStage, type AbPublishStage } from "../../../shared/abtests/publish.ts";

const POLL_MS = 1500;

/**
 * test：现在的测试视图（publish 不为空时显示）；onChange：拿到新的视图（轮询、重试、放弃之后）。
 * 只能查看的人看得到进度与原因，不给按钮。
 */
export function PublishProgress({ test, canEdit, onChange }: { test: AbTestView; canEdit: boolean; onChange: (v: AbTestView) => void }) {
  const p = test.publish;
  const [busy, setBusy] = useState<"retry" | "discard" | null>(null);
  // 后台还在跑：轮询；停下（测试中 / 停在某一步 / 回到草稿）就告诉编辑器与发布页
  useEffect(() => {
    if (!p?.running) return;
    let stop = false;
    const timer = window.setInterval(async () => {
      try {
        const v = await getAbTest(test.id);
        if (stop) return;
        onChange(v);
        if (!v.publish?.running) {
          notifyAbTestsChanged(v.pageId);
          if (v.status === "running") toast.success(t("A/B 测试已发布：通常几分钟内生效"));
          else if (v.status === "draft" && !v.publish) toast.success(t("已放弃发布：页面恢复成只有原版，测试回到草稿"));
        }
      } catch {
        /* 下一次再取 */
      }
    }, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [p?.running, test.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p) return null;

  const order: readonly (AbPublishStage | AbDiscardStage)[] = p.action === "discard" ? AB_DISCARD_STAGES : AB_PUBLISH_STAGES;
  const act = async (what: "retry" | "discard") => {
    setBusy(what);
    try {
      onChange(await (what === "retry" ? retryAbPublish(test.id) : discardAbPublish(test.id)));
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? t("没能完成这一步，稍后重试"));
      try {
        onChange(await getAbTest(test.id));
      } catch {
        /* 保持原样 */
      }
    } finally {
      setBusy(null);
    }
  };
  const failed = p.failed;
  const title = failed
    ? p.action === "discard"
      ? t("放弃发布没做完")
      : t("发布停在了「{stage}」", { stage: t(AB_STAGE_LABEL[failed.stage]) })
    : p.action === "discard"
      ? t("正在放弃发布…")
      : t("正在发布 A/B 测试…");
  return (
    <section
      aria-label={t("发布进度")}
      className={failed ? "flex min-w-0 flex-col gap-2.5 rounded-md border border-err-border bg-err-surface p-3" : "flex min-w-0 flex-col gap-2.5 rounded-md border border-divider bg-surface-2 p-3"}
      data-abtest-progress={failed ? "failed" : "running"}
    >
      <div className="flex min-w-0 items-center gap-2">
        {!failed && <Spinner className="size-3.5 shrink-0" />}
        <span role="status" aria-live="polite" className={failed ? "min-w-0 text-ui font-medium break-words text-err-fg" : "min-w-0 text-ui font-medium break-words text-ink"}>
          {title}
        </span>
      </div>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {order.map((s) => {
          const state = p.done.includes(s) ? "done" : s === p.stage ? (failed ? "failed" : "current") : "todo";
          return (
            <li key={s} className="flex min-w-0 items-start gap-2" data-stage={s} data-state={state}>
              <span aria-hidden className={stepDot(state)}>
                {state === "done" ? <Check className="size-2.5" /> : state === "failed" ? <X className="size-2.5" /> : state === "current" ? <span className="size-1.5 rounded-full bg-ink" /> : null}
              </span>
              <span className={state === "todo" ? "min-w-0 text-caption break-words text-ink-3" : "min-w-0 text-caption break-words text-ink"}>
                {t(AB_STAGE_LABEL[s])}
                <span className="sr-only">
                  {" "}
                  {state === "done" ? t("（已完成）") : state === "failed" ? t("（失败）") : state === "current" ? t("（进行中）") : ""}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {failed && (
        <p className="m-0 text-caption break-words text-err-fg" data-abtest-progress-reason>
          {failed.message}
        </p>
      )}
      {failed?.liveInPtengine ? (
        <p className="m-0 text-caption text-ink-2" data-abtest-progress-live>
          {t("Ptengine 里这个测试其实已经在投放了，只是 Kumi 没收到回答：点「重试」确认后进入测试中，不会再发布一次。")}
        </p>
      ) : (
        <p className="m-0 text-caption text-ink-2">
          {p.action === "discard" ? t("页面照常显示原版。") : t("页面照常显示原版，访客还没有被分到版本 B。")}
          {failed && p.action === "publish" && (
            <>
              {" "}
              {t("重试会从这一步接着做，不会在 Ptengine 里重复建测试。")}
            </>
          )}
        </p>
      )}
      {failed && canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void act("retry")} disabled={!!busy} data-abtest-retry>
            {busy === "retry" ? <Spinner className="size-3.5" /> : <RotateCcw />}
            {t("重试")}
          </Button>
          {p.action === "publish" && !failed.liveInPtengine && (
            <Button size="sm" variant="secondary" onClick={() => void act("discard")} disabled={!!busy} title={t("删掉 Ptengine 里的草稿，页面恢复只有原版，测试回到草稿（版本 B 与设置都留着）")} data-abtest-discard>
              {busy === "discard" ? <Spinner className="size-3.5" /> : <Undo2 />}
              {t("放弃发布")}
            </Button>
          )}
        </div>
      )}
      {failed && !canEdit && <p className="m-0 text-caption text-ink-3">{failed.liveInPtengine ? t("请有这个页面编辑权限的人点「重试」。") : t("请有这个页面编辑权限的人重试或放弃发布。")}</p>}
    </section>
  );
}
