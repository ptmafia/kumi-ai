import { useCallback, useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { ArrowLeft, ChevronDown, ChevronRight, CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import { go } from "@/app/useRoute";
import { useConfirm } from "@/components/useConfirm";
import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
import { StickyPageBar } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { MarkdownBody } from "../conversation/Messages";
import { errorReason, mergeResults, metricLabel, reasonLine, runPollPath, score2, scoreState, skippedReason, uiNames } from "./model";
import { AddToSetDialog, CompareChip, ComparisonSummary, PassRate, ScoreChip } from "./parts";
import { KIND_LABEL, STATUS_LABEL } from "./EvalsPage";
import type { EvalResult, EvalRunDetail } from "./types";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";
import { CASE_TIMEOUT_ERROR } from "../../../shared/eval-ui";

const RESULT_STATUS: Record<EvalResult["status"], string> = { pending: t("排队中"), running: t("评估中"), done: t("完成"), error: t("出错"), cancelled: t("已取消") };

/** 评估任务详情 #/evals/runs/:id：进度、通过率与上一次对比、各指标平均、逐条结果。进行中时自动刷新。 */
export function EvalRunPage({ runId, canEdit, me }: { runId: string; canEdit: boolean; me: { userId: string; isOwner: boolean } }) {
  const [run, setRun] = useState<EvalRunDetail | null>(null);
  usePageTitle(run ? `${run.agentName} · ${KIND_LABEL[run.kind]}` : null);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<"all" | "failed">("all");
  const [adding, setAdding] = useState<EvalResult | null>(null);
  const [confirmEl, ask] = useConfirm();
  const [saving, setSaving] = useState(false);
  // 存为评估报告（页面资产）：之后在资产库里预览、分享、存档
  const saveReport = async () => {
    setSaving(true);
    try {
      const a = await post<{ id: string }>(`/evals/runs/${encodeURIComponent(runId)}/report`, {});
      toast.success(t("已存为评估报告"), { description: t("报告只包含你能看到的内容，可以在资产库里分享。"), action: { label: t("查看"), onClick: () => go({ name: "asset", assetId: a.id }) } });
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  // 运行中的轮询只取变化的结果（规模化审查 S-52）：asOf = 上一次查询的服务端时间；结束时再全量取一次（对比、汇总）
  const asOf = useRef<number | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await api<EvalRunDetail & { asOf?: number; partial?: boolean }>(runPollPath(runId, asOf.current));
      asOf.current = r.status === "running" ? (r.asOf ?? null) : null;
      if (r.partial) {
        setRun((cur) => (cur ? { ...cur, ...r, results: mergeResults(cur.results, r.results), comparison: cur.comparison, previous: cur.previous } : r));
        // 刚结束：再全量取一次（与上一次比较、汇总在全量里）
        if (r.status !== "running") void load();
      } else setRun(r);
      setError(null);
    } catch (e) {
      // 已经显示着的任务刷新失败（网络抖动）：保留页面，下一次轮询再试；只有第一次加载失败才显示错误页
      setRun((cur) => {
        if (!cur) setError({ status: (e as { status?: number }).status, message: (e as Error).message });
        return cur;
      });
    }
  }, [runId]);
  useEffect(() => void load(), [load]);
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await load(); // 成功时 load 清掉错误；失败时错误页留着，按钮上转圈
    setRetrying(false);
  };
  // 进行中：每 3 秒刷新一次（自动评估任务一直是进行中，按 15 秒刷新）
  useEffect(() => {
    if (!run || run.status !== "running") return;
    const id = setInterval(() => void load(), run.kind === "auto" ? 15_000 : 3000);
    return () => clearInterval(id);
  }, [run, load]);

  if (error)
    return (
      <EmptyState
        icon={CircleAlert}
        title={error.status === 404 ? t("评估任务不存在") : t("加载失败")}
        description={error.status === 404 ? t("它可能已被删除。") : error.message}
        action={
          error.status === 404 ? (
            <Button onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "runs" } })}>{t("返回评估任务")}</Button>
          ) : (
            // 界面扫描 M5：加载失败时给「重试」
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => void retry()} disabled={retrying}>
                {retrying && <Spinner aria-hidden />}
                {retrying ? t("正在加载…") : t("重试")}
              </Button>
              <Button variant="secondary" onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "runs" } })}>
                {t("返回评估任务")}
              </Button>
            </div>
          )
        }
      />
    );
  if (!run)
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  const prev = run.previous?.summary;
  // 取消、删除只给发起人或工作空间所有者（与服务端一致）
  const mine = canEdit && (run.createdBy === me.userId || me.isOwner);
  const metricIds = Object.keys(run.summary.metrics ?? {});
  const shown = run.results.filter((r) => filter === "all" || r.passed === false || r.status === "error");
  const toggle = (id: string) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* 详情页的页头本来就是紧凑的一行（StickyPageBar）：吸顶，结果很多时返回与操作仍可用 */}
      <StickyPageBar className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回评估任务")} onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "runs" } })}>
          <ArrowLeft />
        </Button>
        <div className="min-w-48 flex-1">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink" title={run.agentName}>
            {run.agentName} · {KIND_LABEL[run.kind]}
            {run.kind === "dataset" && run.config.setName ? ` · ${run.config.setName}` : run.kind === "auto" && run.day ? ` · ${run.day}` : ""}
          </h1>
          <p className="m-0 truncate text-caption text-ink-3">
            <span title={formatFullTime(run.createdAt)}>{formatListTime(run.createdAt)}</span> · {t("评判模型：{model}", { model: run.config.judge.model || run.config.judge.providerId })}
          </p>
        </div>
        {run.kind !== "auto" && <Badge variant={run.status === "completed" ? "ok" : run.status === "running" ? "info" : "neutral"}>{STATUS_LABEL[run.status]}</Badge>}
        {mine && run.status === "running" && run.kind !== "auto" && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              ask({
                title: t("取消这次评估？"),
                description: t("还没评的用例不再处理，正在重跑的 Agent 运行会停止；已有的结果保留。"),
                confirmLabel: t("取消评估"),
                cancelLabel: t("继续评估"),
                onConfirm: async () => {
                  await post(`/evals/runs/${encodeURIComponent(run.id)}/cancel`, {});
                  await load();
                },
              })
            }
          >
            {t("取消评估")}
          </Button>
        )}
        {canEdit && (run.status !== "running" || run.kind === "auto") && run.done > 0 && (
          <Button variant="secondary" size="sm" disabled={saving} onClick={() => void saveReport()}>
            {saving ? t("保存中…") : t("存为报告")}
          </Button>
        )}
        {mine && run.status !== "running" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              ask({
                title: t("删除这次评估？"),
                description: t("评估结果会被删除，无法恢复；被评估的会话不受影响。"),
                confirmLabel: t("删除"),
                errorPrefix: t("删除失败："),
                onConfirm: async () => {
                  await del(`/evals/runs/${encodeURIComponent(run.id)}`);
                  go({ name: "settings", tab: "assistant", quality: { tab: "runs" } });
                },
              })
            }
          >
            {t("删除")}
          </Button>
        )}
      </StickyPageBar>
      <div className="flex flex-col gap-4 px-4 py-5 md:px-8">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="flex flex-col gap-1 rounded-lg border border-border-soft bg-surface px-4 py-3">
            <span className="text-caption text-ink-3">{t("通过率")}</span>
            <PassRate value={run.summary.passRate} before={prev ? prev.passRate : undefined} />
            <span className="text-caption text-ink-3">
              {run.status === "running" && run.kind !== "auto" ? t("进行中：{done}/{total}", { done: run.done, total: run.total }) : t("{passed} / {done} 条通过", { passed: run.passed, done: run.done - (run.summary.errors ?? 0) })}
              {(run.summary.errors ?? 0) - (run.summary.timeouts ?? 0) > 0 && <> · <span className="text-warn-fg">{t("{n} 条出错（不计入通过率）", { n: (run.summary.errors ?? 0) - (run.summary.timeouts ?? 0) })}</span></>}
              {(run.summary.timeouts ?? 0) > 0 && <> · <span className="text-warn-fg" data-eval-timeouts={run.summary.timeouts}>{t("{n} 条超时（不计入通过率）", { n: run.summary.timeouts ?? 0 })}</span></>}
              {run.previous && (
                <>
                  {" · "}
                  <button type="button" className="relative hit-area underline-offset-2 hover:underline" onClick={() => go({ name: "evalRun", runId: run.previous!.id })}>
                    {t("上一次：{time}", { time: formatListTime(run.previous.createdAt) })}
                  </button>
                </>
              )}
            </span>
          </div>
          <div className="flex flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-4 py-3">
            <span className="text-caption text-ink-3">{prev ? t("各指标平均分（与上一次相比）") : t("各指标平均分")}</span>
            {metricIds.length ? (
              <ul className="m-0 grid list-none grid-cols-1 gap-x-6 gap-y-1 p-0 sm:grid-cols-2">
                {metricIds.map((id) => {
                  const m = run.summary.metrics[id];
                  const p = prev?.metrics?.[id];
                  const d = p && m.avg !== null && p.avg !== null ? Math.round((m.avg - p.avg) * 100) : null;
                  return (
                    <li key={id} className="flex items-baseline justify-between gap-2 text-ui tabular-nums">
                      <span className="truncate text-ink-2">{metricLabel({ key: m.key, name: m.name })}</span>
                      <span className="text-ink">
                        <span className="font-semibold">{score2(m.avg)}</span>
                        {d !== null && Math.abs(d) >= 1 && <span className={cn("ml-1.5 text-caption", d > 0 ? "text-ok-fg" : "text-err-fg")}>{d > 0 ? `▲${d}` : `▼${-d}`}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <span className="text-ui text-ink-3">{run.status === "running" ? t("评估中…") : "—"}</span>
            )}
          </div>
        </div>
        <ComparisonSummary comparison={run.comparison} />
        <div className="flex items-center gap-2">
          <h2 className="m-0 flex-1 text-caption font-semibold text-ink-2">{t("逐条结果")}</h2>
          <Button variant={filter === "all" ? "secondary" : "ghost"} size="sm" onClick={() => setFilter("all")}>
            {t("全部 {n}", { n: run.results.length })}
          </Button>
          <Button variant={filter === "failed" ? "secondary" : "ghost"} size="sm" onClick={() => setFilter("failed")}>
            {t("未通过 {n}", { n: run.results.filter((r) => r.passed === false || r.status === "error").length })}
          </Button>
        </div>
        <ul aria-label={t("逐条结果")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {shown.map((r) => {
            const expanded = open.has(r.id);
            return (
              <li key={r.id} className="border-b border-divider last:border-b-0">
                <button type="button" aria-expanded={expanded} onClick={() => toggle(r.id)} className="flex w-full items-start gap-2.5 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
                  {expanded ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-ink-3" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-ink-3" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui text-ink">{r.inputHidden ? t("（看不到这条记录所在的会话）") : r.input || "—"}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      {r.status !== "done" && <Badge variant={r.status === "error" ? "warn" : "neutral"}>{r.error === CASE_TIMEOUT_ERROR ? t("超时") : RESULT_STATUS[r.status]}</Badge>}
                      {r.scores.map((m) => (
                        <ScoreChip key={m.id} m={m} />
                      ))}
                      {r.vsBaseline && <CompareChip label={t("加入时")} c={r.vsBaseline} at={r.vsBaseline.at} />}
                      {r.vsPrevious && <CompareChip label={t("上一次")} c={r.vsPrevious} />}
                    </span>
                  </span>
                  {r.status === "done" && <Badge variant={r.passed ? "ok" : "err"}>{r.passed ? t("通过") : t("未通过")}</Badge>}
                </button>
                {expanded && (
                  <div className="flex flex-col gap-3 border-t border-divider bg-surface-2 px-4 py-3 pl-10">
                    {r.error && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg [overflow-wrap:anywhere]">{t(r.error)}</p>}
                    {r.hidden && !r.inputHidden && <p className="m-0 text-caption text-ink-3">{t("回答和评判理由属于发起人的评估会话，你看不到；这里只显示分数。")}</p>}
                    {!r.inputHidden && <Field label={t("输入")} text={r.input} />}
                    {!r.hidden && (
                      <>
                        <div className="flex flex-col gap-1">
                          <span className="text-caption font-semibold text-ink-2">{t("回答")}</span>
                          <div className="max-h-80 overflow-y-auto rounded-md border border-border-soft bg-surface px-3 py-2">
                            {r.actualOutput ? <MarkdownBody markdown={r.actualOutput} /> : <span className="text-ui text-ink-3">—</span>}
                          </div>
                        </div>
                        {r.toolsCalled.length > 0 && <Field label={t("调用的工具")} text={[...new Set(r.toolsCalled.map((x) => x.name))].join("、")} />}
                        {(r.expectedUi?.length || r.ui?.signals.length) && r.ui ? <Field label={t("实际界面")} text={uiNames(r.ui.signals)} /> : null}
                      </>
                    )}
                    {!r.inputHidden && r.expectedOutput && <Field label={t("期望输出")} text={r.expectedOutput} />}
                    {!r.inputHidden && r.expectedUi?.length ? <Field label={t("期望界面")} text={uiNames(r.expectedUi)} /> : null}
                    <div className="flex flex-col gap-1.5">
                      <span className="text-caption font-semibold text-ink-2">{t("评判理由")}</span>
                      {r.scores.map((m) => (
                        <p key={m.id} className="m-0 text-ui text-ink-2 [overflow-wrap:anywhere]">
                          <span className="font-medium text-ink">{metricLabel(m)}</span>
                          {" · "}
                          {scoreState(m) === "skipped" ? skippedReason(m) : scoreState(m) === "error" ? errorReason(m) : reasonLine(m)}
                        </p>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!r.hidden && r.sessionId && (
                        <Button variant="secondary" size="sm" onClick={() => go({ name: "chat", sessionId: r.sessionId! })}>
                          {t("打开会话")}
                        </Button>
                      )}
                      {!r.hidden && canEdit && r.status === "done" && (
                        <Button variant="secondary" size="sm" onClick={() => setAdding(r)}>
                          {t("加入评估集")}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {!shown.length && <li className="px-4 py-6 text-center text-ui text-ink-3">{filter === "failed" ? t("没有未通过的。") : t("还没有结果。")}</li>}
        </ul>
      </div>
      {adding && <AddToSetDialog source={{ resultId: adding.id }} answer={adding.actualOutput} passed={adding.passed} expected={adding.expectedOutput} onClose={() => setAdding(null)} />}
      {confirmEl}
    </div>
  );
}

function Field({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption font-semibold text-ink-2">{label}</span>
      <p className="m-0 max-h-60 overflow-y-auto whitespace-pre-wrap text-ui text-ink [overflow-wrap:anywhere]">{text}</p>
    </div>
  );
}
