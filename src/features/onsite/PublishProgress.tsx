// 站内触达发布 / 更新投放 / 停止的进度（计划 2026-11-22-ptengine-native Task 29；静态稿 p5-05「发布进度」「某一步失败」）：后台一步步做（server/onsite/publish.ts onsite_publish），
// 逐步打勾；失败的一步写原因并给「重试」（从这一步接着做，不会在 Ptengine 里重复建）与「放弃」（发布：回到草稿 / 已停止；更新：恢复成上一次生效的内容）；
// 一直写明访客看到的有没有变。做完了（投放中 / 已排期 / 已停止）toast 并交回最新的视图。可以离开：任务在服务端，回来接着看。
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { cn } from "@/lib/utils";
import { discardOnsiteJob, getOnsite, retryOnsiteJob } from "./api";
import type { OnsiteView } from "../../../shared/onsite/api.ts";
import { ONSITE_STAGE_LABEL, type OnsiteJobAction } from "../../../shared/onsite/publish.ts";

const POLL_MS = 1500;

/** 进度里每一步前面的圆点：做完打勾、进行中、失败、还没到 */
const stepDot = (state: "done" | "current" | "failed" | "todo") =>
  cn(
    "flex size-4 shrink-0 items-center justify-center rounded-full border",
    state === "done" && "border-ok-mark bg-ok-mark text-ink-inverse",
    state === "current" && "border-accent-ink bg-surface text-accent-ink",
    state === "failed" && "border-err-fg bg-err-fg text-ink-inverse",
    state === "todo" && "border-divider bg-surface text-ink-3",
  );

const TITLE: Record<OnsiteJobAction, string> = { publish: msg("正在开始投放…"), update: msg("正在更新投放…"), follow: msg("页面换了地址，正在跟着更新…"), revert: msg("正在恢复成上一次的内容…"), stop: msg("正在停止投放…"), end: msg("正在结束 A/B 测试…") };
const FAILED: Record<OnsiteJobAction, string> = { publish: msg("发布停在了「{stage}」"), update: msg("更新投放停在了「{stage}」"), follow: msg("跟着新地址更新停在了「{stage}」"), revert: msg("恢复停在了「{stage}」"), stop: msg("停止停在了「{stage}」"), end: msg("结束 A/B 测试停在了「{stage}」") };
const DONE: Record<OnsiteJobAction, string> = { publish: msg("已开始投放：通常几分钟内生效"), update: msg("已更新投放：通常几分钟内生效"), follow: msg("已按新地址更新投放"), revert: msg("已恢复成上一次的内容"), stop: msg("已停止投放：访客不会再看到它"), end: msg("A/B 测试已结束：留下的这一版继续投放") };
/** 访客那边现在的样子（失败 / 进行中都写明） */
const VISITORS: Record<OnsiteJobAction, string> = {
  publish: msg("访客还看不到这条站内触达。"),
  update: msg("访客看到的还是更新前的内容。"),
  follow: msg("访客看到的还是原来的设置。"),
  revert: msg("访客看到的还是更新前的内容。"),
  stop: msg("这条还在对访客投放。"),
  end: msg("A/B 测试还在进行：访客照旧分成两组。"),
};

/**
 * view：这条现在的视图（progress 不为空时显示）；onChange：拿到新的视图（轮询、重试、放弃之后）。只能查看的人看得到进度与原因，不给按钮。
 */
export function PublishProgress({ view, canEdit, onChange }: { view: OnsiteView; canEdit: boolean; onChange: (v: OnsiteView) => void }) {
  const p = view.progress;
  const [busy, setBusy] = useState<"retry" | "discard" | null>(null);
  const last = useRef<OnsiteJobAction | null>(p?.action ?? null);
  if (p) last.current = p.action;
  useEffect(() => {
    if (!p?.running) return;
    let stop = false;
    const timer = window.setInterval(async () => {
      try {
        const v = await getOnsite(view.id);
        if (stop) return;
        onChange(v);
        if (!v.progress) toast.success(t(DONE[last.current ?? "publish"]));
      } catch {
        /* 下一次再取 */
      }
    }, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [p?.running, view.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p) return null;

  const act = async (what: "retry" | "discard") => {
    setBusy(what);
    try {
      onChange(await (what === "retry" ? retryOnsiteJob(view.id) : discardOnsiteJob(view.id)));
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? t("没能完成这一步，稍后重试"));
      try {
        onChange(await getOnsite(view.id));
      } catch {
        /* 保持原样 */
      }
    } finally {
      setBusy(null);
    }
  };
  const failed = p.failed;
  const label = (s: string) => t(ONSITE_STAGE_LABEL[p.action][s] ?? s);
  // 重新部署页面这一步只在出现时机是页面事件时有：没走到它也不列（与卡上一致）
  const stages = p.stages.filter((s) => s !== "redeploy" || p.stage === "redeploy");
  return (
    <section
      aria-label={t("进度")}
      className={failed ? "flex min-w-0 flex-col gap-2.5 rounded-md border border-err-border bg-err-surface p-3" : "flex min-w-0 flex-col gap-2.5 rounded-md border border-divider bg-surface-2 p-3"}
      data-onsite-progress={failed ? "failed" : "running"}
      data-onsite-progress-action={p.action}
    >
      <div className="flex min-w-0 items-center gap-2">
        {!failed && <Spinner className="size-3.5 shrink-0" />}
        <span role="status" aria-live="polite" className={failed ? "min-w-0 text-ui font-medium break-words text-err-fg" : "min-w-0 text-ui font-medium break-words text-ink"}>
          {failed ? t(FAILED[p.action], { stage: label(failed.stage) }) : t(TITLE[p.action])}
        </span>
      </div>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {stages.map((s) => {
          const state = p.done.includes(s) ? "done" : s === p.stage ? (failed ? "failed" : "current") : "todo";
          return (
            <li key={s} className="flex min-w-0 items-start gap-2" data-stage={s} data-state={state}>
              <span aria-hidden className={stepDot(state)}>
                {state === "done" ? <Check className="size-2.5" /> : state === "failed" ? <X className="size-2.5" /> : state === "current" ? <span className="size-1.5 rounded-full bg-ink" /> : null}
              </span>
              <span className={state === "todo" ? "min-w-0 text-caption break-words text-ink-3" : "min-w-0 text-caption break-words text-ink"}>
                {label(s)}
                <span className="sr-only"> {state === "done" ? t("（已完成）") : state === "failed" ? t("（失败）") : state === "current" ? t("（进行中）") : ""}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {failed && (
        <p className="m-0 text-caption break-words text-err-fg" data-onsite-progress-reason>
          {failed.message}
        </p>
      )}
      {failed?.liveInPtengine ? (
        <p className="m-0 text-caption text-ink-2" data-onsite-progress-live>
          {t("Ptengine 里其实已经开始投放了，只是 Kumi 没收到回答：点「重试」确认后进入投放中，不会再发布一次。")}
        </p>
      ) : (
        <p className="m-0 text-caption text-ink-2">
          {t(VISITORS[p.action])}
          {failed && (
            <>
              {" "}
              {t("重试会从这一步接着做，不会在 Ptengine 里重复建。")}
            </>
          )}
        </p>
      )}
      {failed && canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void act("retry")} disabled={!!busy} data-onsite-retry>
            {busy === "retry" ? <Spinner className="size-3.5" /> : <RotateCcw />}
            {t("重试")}
          </Button>
          {p.canDiscard && (
            <Button size="sm" variant="secondary" onClick={() => void act("discard")} disabled={!!busy} title={p.action === "publish" ? t("这次不发布了：回到草稿（或已停止），Ptengine 里的记录访客看不到") : t("这次不更新了：Ptengine 恢复成上一次生效的内容")} data-onsite-discard>
              {busy === "discard" ? <Spinner className="size-3.5" /> : <Undo2 />}
              {p.action === "publish" ? t("放弃发布") : t("放弃更新")}
            </Button>
          )}
        </div>
      )}
      {failed && !canEdit && <p className="m-0 text-caption text-ink-3">{t("请有这条站内触达编辑权限的人处理。")}</p>}
    </section>
  );
}
