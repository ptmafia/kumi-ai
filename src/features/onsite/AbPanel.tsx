// 站内触达的可选 A/B：数据页签顶上的进行中面板（计划 2026-11-22-ptengine-native Task 32；设计 §9.12）。
// 主体复用第 3 期的 RunningPanel（结论一句 + 估计还需几天、两个版本的数、判胜条件进度），两个版本按这条的 A/B 称呼：
//   显示 vs 不显示 = 「不显示」/「显示」；两版创意 = 「原版」/「版本 B」。
// 收尾（结论框里）：
//   显示 vs 不显示：「显示」胜出 → 「保留『显示』继续投放…」（停测：关掉 A/B、所有人都看到它）；
//                   「不显示」胜出 → 写明「这条没有帮上忙」，主按钮「停止这条站内触达…」（停止卡默认记结论），对照组不能留下；
//   两版创意：胜出的那一版为主按钮「保留『X』继续投放…」，另一版次按钮；还没判出时「也可以现在收尾」一行小按钮。
// 确认走同一张卡（PublishDialog end_ab / stop，Agent 的 onsite_ab_end / onsite_stop 同一份）。正在结束时（view.ab.ending）只读、写明进度在顶栏。
// 底部：在 Ptengine 打开 A/B 报告、数据更新于 + 刷新、「判出胜者时会提醒建这条的人 · 管理提醒」。界面只叫「A/B 测试」。
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Bell, Flag, RefreshCw, Square, SquareSplitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill } from "@/components/StatusPill";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { formatListTime } from "@/lib/format";
import { RunningPanel } from "@/features/abtests/RunningPanel";
import { ONSITE_AB_KIND_LABEL, ONSITE_AB_VARIANT_LABEL, type OnsiteAbKeep, type OnsiteAbReport } from "../../../shared/onsite/ab.ts";
import type { OnsiteView } from "../../../shared/onsite/api.ts";
import { getOnsiteAbReport } from "./api";
import { PublishDialog } from "./PublishDialog";

type Dialog = { kind: "end_ab"; keep: OnsiteAbKeep } | { kind: "stop" } | null;

export function OnsiteAbPanel({ view, onChange, onEnded, canEdit }: { view: OnsiteView; onChange: (v: OnsiteView) => void; /** 结束 / 停止之后：数据页签重取（结论列表） */ onEnded?: () => void; canEdit: boolean }) {
  const [report, setReport] = useState<OnsiteAbReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const seq = useRef(0);
  const load = useCallback(
    async (refresh = false) => {
      const my = ++seq.current;
      try {
        const r = await getOnsiteAbReport(view.id, refresh);
        if (my === seq.current) setReport(r);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        if (refresh) toast.info(err.message ?? t("没能刷新，稍后重试"));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [view.id],
  );
  // 状态变了（结束了、停止了、更新投放做完了）重新取
  useEffect(() => void load(), [load, view.updatedAt, view.status]);
  const refresh = async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  };

  // 确认对话框（结束 A/B / 停止）：A/B 结束后面板收起，对话框还留着显示「已结束」，关掉才走
  const dialogEl = dialog ? (
    <PublishDialog
          mode={dialog.kind === "end_ab" ? { kind: "end_ab", id: view.id, keep: dialog.keep } : { kind: "stop", id: view.id, conclusion: true }}
          canEdit={canEdit}
          onClose={() => setDialog(null)}
          onChange={(v) => {
            onChange(v);
            if (!v.progress) onEnded?.();
          }}
        />
  ) : null;
  const ab = view.ab;
  if (!ab) return (
    <>
      {null}
      {dialogEl}
    </>
  );
  const kind = ab.kind;
  const names = { control: t(ONSITE_AB_VARIANT_LABEL[kind].control), b: t(ONSITE_AB_VARIANT_LABEL[kind].b) };
  const j = report?.judgement ?? null;
  const ending = ab.ending;
  const busy = !!view.progress;
  const can = canEdit && !!report?.canEnd && !busy && !ending;
  const traffic = report?.traffic;

  return (
    <>
    <section aria-labelledby={`onsite-ab-${view.id}`} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-onsite-ab={kind} data-onsite-ab-report={report?.state ?? "loading"}>
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={`onsite-ab-${view.id}`} className="m-0 flex items-center gap-1.5 text-ui font-semibold text-ink">
          <SquareSplitHorizontal aria-hidden className="size-4 shrink-0 text-accent-ink" />
          {t("A/B 测试")}
        </h3>
        <StatusPill tone={ending ? "info" : j?.status === "winner" ? "ok" : "neutral"}>{ending ? t("正在结束") : t(ONSITE_AB_KIND_LABEL[kind])}</StatusPill>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-ink-3">
          {report?.range && <span data-onsite-ab-days>{j ? t("第 {n} 天 · {start} 起", { n: j.days, start: report.range.start }) : t("{start} 起", { start: report.range.start })}</span>}
          {report?.goal && (
            <span className="min-w-0 truncate" title={report.goal.name ?? report.goal.id}>
              {t("目标「{name}」", { name: report.goal.name ?? report.goal.id })}
            </span>
          )}
          {traffic && <span>{t("{control} {c}% · {b} {bp}%", { control: names.control, c: traffic.control, b: names.b, bp: traffic.b })}</span>}
        </span>
      </header>

      {ending && (
        <p role="status" className="m-0 flex min-w-0 items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-onsite-ab-ending={ending}>
          {!view.progress?.failed && <Spinner className="size-3.5 shrink-0" />}
          <span className="min-w-0 break-words">
            {view.progress?.failed
              ? t("结束 A/B 测试停在了半路：在顶栏的进度里重试或放弃。访客照旧分成两组。")
              : t("正在结束 A/B 测试、只留「{name}」：做完之前访客照旧分成两组，进度在顶栏。", { name: names[ending] })}
          </span>
        </p>
      )}

      {loading ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("正在取报告…")}>
          <Skeleton className="h-14" />
          <Skeleton className="h-28" />
        </div>
      ) : !report || report.state === "unavailable" || report.state === "reconnect" || report.state === "no_access" ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-divider bg-surface-2 p-3 text-caption text-ink-2" data-onsite-ab-problem={report?.problem?.code ?? "error"}>
          <span>{report?.problem?.message ?? t("这次没能从 Ptengine 取到 A/B 测试的数据，稍后重试")}</span>
          {report?.state === "reconnect" ? (
            <Button size="sm" variant="secondary" onClick={() => go({ name: "asset", assetId: view.profile.id })}>
              {t("去重新连接")}
            </Button>
          ) : report?.state !== "no_access" ? (
            <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={refreshing}>
              {refreshing ? <Spinner className="size-3.5" /> : <RefreshCw />}
              {t("重试")}
            </Button>
          ) : null}
        </div>
      ) : report.state === "not_started" || !j ? (
        <p className="m-0 text-caption text-ink-3" data-onsite-ab-waiting>
          {t("A/B 测试刚开始：Ptengine 有了第一批数后（约一小时）这里显示两个版本的成绩。")}
        </p>
      ) : (
        <RunningPanel
          judgement={j}
          traffic={report.traffic}
          names={names}
          actions={
            can ? (
              <EndChoices kind={kind} winner={j.winner} names={names} onKeep={(keep) => setDialog({ kind: "end_ab", keep })} onStop={() => setDialog({ kind: "stop" })} />
            ) : kind === "holdout" && j.winner === "control" ? (
              <p className="m-0 mt-1 text-caption text-ink-2" data-onsite-ab-hide-wins>
                {t("不显示反而更好：这条站内触达没有帮上忙，建议停止它。")}
              </p>
            ) : null
          }
        />
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-divider pt-3">
        {report?.openInPtengine && (
          <Button size="sm" variant="ghost" asChild>
            <a href={report.openInPtengine} target="_blank" rel="noreferrer" data-onsite-ab-open-ptengine>
              <ArrowUpRight />
              {t("在 Ptengine 打开 A/B 报告")}
            </a>
          </Button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {report?.state === "ready" && (
            <span className="text-micro whitespace-nowrap text-ink-3" data-onsite-ab-fetched>
              {t("数据更新于 {time}", { time: formatListTime(report.fetchedAt) })}
            </span>
          )}
          {report && report.state !== "not_started" && (
            <Button size="icon-sm" variant="ghost" aria-label={t("刷新 A/B 测试的数据")} title={t("刷新 A/B 测试的数据")} onClick={() => void refresh()} disabled={refreshing} data-onsite-ab-refresh>
              {refreshing ? <Spinner className="size-3.5" /> : <RefreshCw />}
            </Button>
          )}
        </span>
      </div>
      {report?.reminder && !ending && (
        <p className="m-0 flex min-w-0 items-center gap-1.5 text-micro text-ink-3" data-onsite-ab-reminder>
          <Bell aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0">{t("判出胜者时会提醒建这条的人。")}</span>
          <button type="button" className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "ontologyScene", id: report.reminder!.ontologyId, rules: report.reminder!.ruleId })}>
            {t("管理提醒")}
          </button>
        </p>
      )}

    </section>
      {dialogEl}
    </>
  );
}

/**
 * 结论框里的收尾按钮。判出胜者：胜出的那一版为主；「不显示」胜出 → 建议停止（主按钮），「显示」也能留下（次按钮）；还没判出：一行「也可以现在收尾」小按钮。
 */
function EndChoices({ kind, winner, names, onKeep, onStop }: { kind: "holdout" | "creative"; winner: OnsiteAbKeep | null; names: Record<OnsiteAbKeep, string>; onKeep: (k: OnsiteAbKeep) => void; onStop: () => void }) {
  const keepBtn = (k: OnsiteAbKeep, primary: boolean) => (
    <Button key={`keep-${k}`} size="sm" variant={primary ? "primary" : "secondary"} onClick={() => onKeep(k)} data-onsite-ab-keep={k}>
      <Flag />
      {t("保留「{name}」继续投放…", { name: names[k] })}
    </Button>
  );
  const stopBtn = (primary: boolean) => (
    <Button key="stop" size="sm" variant={primary ? "primary" : "secondary"} onClick={onStop} data-onsite-ab-stop>
      <Square />
      {t("停止这条站内触达…")}
    </Button>
  );
  if (!winner)
    return (
      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2" data-onsite-ab-end-actions="none">
        <span className="text-caption text-ink-3">{t("也可以现在收尾：")}</span>
        {kind === "holdout" ? [keepBtn("b", false), stopBtn(false)] : [keepBtn("control", false), keepBtn("b", false)]}
      </div>
    );
  if (kind === "holdout" && winner === "control")
    return (
      <div className="mt-2 flex min-w-0 flex-col gap-2" data-onsite-ab-end-actions="hide">
        <p className="m-0 text-caption text-ink" data-onsite-ab-hide-wins>
          {t("不显示反而更好：看到它的人更少完成目标，这条站内触达没有帮上忙。建议停止它，并把结论记下来。")}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {stopBtn(true)}
          {keepBtn("b", false)}
        </div>
      </div>
    );
  const other: OnsiteAbKeep = winner === "b" ? "control" : "b";
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2" data-onsite-ab-end-actions={winner}>
      {keepBtn(winner, true)}
      {kind === "creative" ? keepBtn(other, false) : stopBtn(false)}
    </div>
  );
}
