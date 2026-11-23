// A/B 测试进行中 / 结束后的完整视图（计划 2026-11-22-ptengine-native Task 23；设计 §4.3）：发布页「A/B 测试」小节、A/B 测试资产详情、编辑器测试设置顶上是同一份。
//   结论一句（样本不足 / 等胜率或天数 / 判出胜者）与估计还需几天 → 两个版本的数（看到的人、达成、达成率、提升、胜率；样本不足时「—」并说还差多少）
//   → 判胜条件逐项进度（天数、每版看到的人、每版达成、胜率）→ 区块成绩按版本切（解释层）→ 动作：改流量…、停止测试…、在 Ptengine 打开报告、刷新；
//   改流量 / 停止在后台做时显示进度（失败给原因与「重试」）。判出胜者的结论处带锚点 data-abtest-result（提醒通知「推全版本 B / 保留原版并结束」打开到这里，
//   intent 直接打开对应的确认对话框）；结论框里是收尾的按钮（Task 24：判出版本 B 胜出 → 推全版本 B… 为主、保留原版并结束…；原版胜出 → 保留原版并结束… 为主；
//   还没判出 → 「也可以现在收尾」两个小按钮）。推全 / 保留原版 / 撤回推全在后台做时显示逐步进度（等新页面生效时写还要等多久）；结束后写页面现在是哪一版、结论那一句、
//   已推全的给「撤回推全…」。窄（测试设置一列）与宽（资产详情）都按一列排，表格是「指标 × 两个版本」，320px 也放得下。
// 界面只叫「A/B 测试 / 测试」。
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Bell, Check, Eye, FileUp, Gauge, History, NotebookPen, RefreshCw, RotateCcw, Square, Undo2, X } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatListTime } from "@/lib/format";
import { go } from "@/app/useRoute";
import type { AbTestView as AbTestViewData } from "../../../shared/abtests/api.ts";
import { AB_RUNNING_STAGE_LABEL, AB_STOP_STAGES, AB_TRAFFIC_STAGES, type AbTestReport } from "../../../shared/abtests/report.ts";
import { abTestPreviewLink, cancelAbTraffic, getAbTest, getAbTestReport, retryAbEnd, retryAbRunning } from "./api";
import { AB_END_STAGE_LABEL, endStagesOf } from "../../../shared/abtests/promote.ts";
import { EndExitDialog, KeepDialog, PromoteDialog, UndoPromoteDialog } from "./EndDialogs";
import { AB_STATUS_LABEL } from "./model";
import { stepDot } from "./PublishCard";
import { StopDialog, TrafficDialog } from "./RunningDialogs";
import { notifyAbTestsChanged } from "./useAbTests";
import { blockHeadline, blockStateNote, conclusionLabel, conditionView, DASH, estimateLine, pctText, variantName, verdictLine, versionCells } from "./reportModel";

const POLL_MS = 1500;

export function AbTestView({ test, canEdit, onChange, intent, resultActions }: { test: AbTestViewData; canEdit: boolean; onChange: (v: AbTestViewData) => void; /** 打开时要做的事（提醒通知带来的 promote / keep）：滚到结论处并高亮 */ intent?: string | null; resultActions?: (r: AbTestReport) => ReactNode }) {
  const [report, setReport] = useState<AbTestReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dialog, setDialog] = useState<"traffic" | "stop" | "promote" | "keep" | "undo" | null>(null);
  const load = useCallback(
    async (refresh = false) => {
      try {
        setReport(await getAbTestReport(test.id, refresh));
      } catch (e) {
        if (refresh) toast.error((e as { message?: string })?.message ?? t("没能刷新，稍后重试"));
      } finally {
        setLoading(false);
      }
    },
    [test.id],
  );
  // 状态变了（停止了、改了流量）重新取报告
  useEffect(() => void load(), [load, test.status, test.settings.traffic.b]);

  // 改流量 / 停止 / 收尾在后台跑：轮询测试视图；停下就告诉发布页 / 编辑器重新取
  const run = test.running;
  const end = test.end;
  const polling = !!run?.running || !!end?.running;
  useEffect(() => {
    if (!polling) return;
    let stop = false;
    const timer = window.setInterval(async () => {
      try {
        const v = await getAbTest(test.id);
        if (stop) return;
        onChange(v);
        if (!v.running?.running && !v.end?.running) {
          notifyAbTestsChanged(v.pageId);
          if (end) {
            if (!v.end && end.action === "promote" && v.status === "promoted") toast.success(t("已推全：页面现在就是版本 B，结论已写进本体"));
            else if (!v.end && end.action === "keep" && v.status === "kept") toast.success(t("已保留原版并结束：结论已写进本体"));
            else if (!v.end && end.action === "undo" && v.undoneAt) toast.success(t("已撤回推全：页面回到原版"));
          } else if (!v.running && v.status === "stopped") toast.success(t("A/B 测试已停止：页面恢复成只有原版"));
          else if (!v.running && run?.action === "traffic") toast.success(t("流量已改：原版 {c}% · 版本 B {b}%", { c: v.settings.traffic.control, b: v.settings.traffic.b }));
        }
      } catch {
        /* 下一次再取 */
      }
    }, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [polling, test.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 提醒通知带来的：滚到结论处并给焦点；能收尾时直接打开对应的确认对话框（只开一次，确认仍要人点）
  const resultRef = useRef<HTMLDivElement>(null);
  const intentOpened = useRef(false);
  useEffect(() => {
    if (!intent || !report?.judgement) return;
    resultRef.current?.scrollIntoView({ block: "center" });
    resultRef.current?.focus({ preventScroll: true });
    if (!intentOpened.current && canEdit && test.status === "running" && !test.stage && (intent === "promote" || intent === "keep")) {
      intentOpened.current = true;
      setDialog(intent);
    }
  }, [intent, report?.judgement]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  };
  const live = test.status === "running";
  const busy = (!!run && !run.failed) || !!end;
  const j = report?.judgement ?? null;
  const verdict = j ? verdictLine(j) : null;
  const estimate = j ? estimateLine(j) : null;
  const headline = blockHeadline(report?.blocks ?? null);
  const blockNote = blockStateNote(report?.blocks ?? null);
  const conclusion = conclusionLabel(test.conclusion);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-abtest-panel={test.status} data-abtest-report={report?.state ?? "loading"}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3">
        <StatusPill tone={live ? "ok" : test.status === "stopped" ? "neutral" : "info"}>{AB_STATUS_LABEL[test.status]}</StatusPill>
        {report?.range && <span data-abtest-days>{j ? t("第 {n} 天 · {start} 起", { n: j.days, start: report.range.start }) : t("{start} 起", { start: report.range.start })}</span>}
        {report?.goal && (
          <span className="min-w-0 truncate" title={report.goal.name ?? report.goal.id}>
            {t("目标「{name}」", { name: report.goal.name ?? report.goal.id })}
          </span>
        )}
        {/* 推全中（过渡后版本 B 已是 100%）不写测试时的比例，免得误会还在分流 */}
        {test.status !== "promoting" && <span>{t("原版 {c}% · 版本 B {b}%", { c: test.settings.traffic.control, b: test.settings.traffic.b })}</span>}
      </div>

      {run && <RunningProgress test={test} canEdit={canEdit} onChange={onChange} />}
      {end && <EndProgress test={test} canEdit={canEdit} onChange={onChange} />}

      <EndedNote test={test} canEdit={canEdit} onUndo={() => setDialog("undo")} />

      {conclusion && (
        <div className="flex min-w-0 flex-col gap-0.5" data-abtest-conclusion={test.conclusion?.kind}>
          <p className="m-0 text-caption text-ink-2">{t("结论：{label}", { label: conclusion })}</p>
          {test.conclusion?.record && (
            <p className="m-0 flex min-w-0 items-start gap-1.5 text-caption text-ink-3" data-abtest-learning>
              <NotebookPen aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                <span data-user-content>{test.conclusion.record.sentence}</span>
                {t("（已写进本体：以后做企划、改落地页、提新假设时查得到）")}
              </span>
            </p>
          )}
        </div>
      )}

      {!!report?.rebases.length && (
        <p className="m-0 flex min-w-0 items-start gap-1.5 text-caption text-ink-2" data-abtest-rebases={report.rebases.length}>
          <History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 break-words">
            {t("测试期间原版发布过 {list}：从那天起两个版本里没在测试的块都换成了新内容，测试中的块没变。", { list: report.rebases.map((r) => t("第 {version} 版（{day}）", { version: r.version, day: r.day })).join(t("、")) })}
          </span>
        </p>
      )}

      {loading ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("正在取报告…")}>
          <Skeleton className="h-14" />
          <Skeleton className="h-28" />
        </div>
      ) : !report || report.state === "unavailable" || report.state === "reconnect" ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-divider bg-surface-2 p-3 text-caption text-ink-2" data-abtest-report-problem={report?.problem?.code ?? "error"}>
          <span>{report?.problem?.message ?? t("这次没能从 Ptengine 取到报告，稍后重试")}</span>
          {report?.state !== "reconnect" && (
            <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={refreshing}>
              {refreshing ? <Spinner className="size-3.5" /> : <RefreshCw />}
              {t("重试")}
            </Button>
          )}
        </div>
      ) : report.state === "not_started" ? null : (
        <>
          {verdict && (
            <div
              ref={resultRef}
              tabIndex={-1}
              id={`abtest-result-${test.id}`}
              className={cn("flex min-w-0 flex-col gap-1 rounded-md border p-3 outline-none focus-visible:shadow-focus", verdict.tone === "ok" ? "border-ok-fg/30 bg-ok-bg" : verdict.tone === "info" ? "border-divider bg-info-bg" : "border-divider bg-surface-2", intent && "shadow-focus")}
              data-abtest-result={j!.status}
            >
              <span className="text-ui font-medium text-ink" role="status">
                {verdict.title}
              </span>
              <span className="text-caption text-ink-2">{verdict.detail}</span>
              {estimate && (
                <span className="text-caption text-ink-3" data-abtest-estimate>
                  {estimate}
                </span>
              )}
              {resultActions?.(report)}
              {live && canEdit && !end && <EndActions winner={j!.winner} onPick={setDialog} disabled={busy} />}
            </div>
          )}
          {j && <VersionsTable report={report} />}
          {j && (
            <section aria-label={t("判胜条件")} className="flex min-w-0 flex-col gap-1.5" data-abtest-conditions>
              <h4 className="m-0 text-caption font-medium text-ink">{t("判胜条件 · 都满足才判出胜者")}</h4>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {j.conditions.map((c) => {
                  const v = conditionView(c);
                  return (
                    <li key={v.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1" data-abtest-condition={v.key} data-met={v.met}>
                      <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink-2">
                        {v.met ? <Check aria-hidden className="size-3.5 shrink-0 text-ok-fg" /> : <span aria-hidden className="size-3.5 shrink-0" />}
                        <span className="truncate">{v.label}</span>
                        <span className="sr-only">{v.met ? t("（已满足）") : t("（未满足）")}</span>
                      </span>
                      <span className="text-caption text-ink tabular-nums">{v.value}</span>
                      <span aria-hidden className="col-span-2 h-1 overflow-hidden rounded-full bg-surface-2">
                        <span className={cn("block h-full rounded-full", v.met ? "bg-ok-fg" : "bg-data-1")} style={{ width: `${Math.round(v.ratio * 100)}%` }} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {(headline || blockNote) && (
            <section aria-label={t("区块成绩")} className="flex min-w-0 flex-col gap-1" data-abtest-blocks={report.blocks?.state}>
              <h4 className="m-0 text-caption font-medium text-ink">{t("区块成绩")}</h4>
              {headline && <p className="m-0 text-caption text-ink-2">{headline}</p>}
              {blockNote && <p className="m-0 text-caption text-ink-3">{blockNote}</p>}
              {report.blocks?.state === "ready" && report.blocks.rows.length > 0 && <BlockRows report={report} />}
            </section>
          )}
        </>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-divider pt-3">
        {live && canEdit && (
          <>
            <Button size="sm" variant="secondary" onClick={() => setDialog("traffic")} disabled={busy} data-abtest-traffic>
              <Gauge />
              {t("改流量…")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDialog("stop")} disabled={busy && run?.action === "stop"} data-abtest-stop>
              <Square />
              {t("停止测试…")}
            </Button>
          </>
        )}
        {live && canEdit && <PreviewBButton testId={test.id} />}
        {report?.openInPtengine && (
          <Button size="sm" variant="ghost" asChild>
            <a href={report.openInPtengine} target="_blank" rel="noreferrer" data-abtest-open-ptengine>
              <ArrowUpRight />
              {t("在 Ptengine 打开报告")}
            </a>
          </Button>
        )}
        {/* 更新时间与刷新放在一起，不在窄处分成两行 */}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {report && report.state === "ready" && (
            <span className="text-micro whitespace-nowrap text-ink-3" data-abtest-fetched>
              {t("数据更新于 {time}", { time: formatListTime(report.fetchedAt) })}
            </span>
          )}
          {report && report.state !== "not_started" && (
            <Button size="icon-sm" variant="ghost" aria-label={t("刷新报告")} title={t("刷新报告")} onClick={() => void refresh()} disabled={refreshing} data-abtest-refresh>
              {refreshing ? <Spinner className="size-3.5" /> : <RefreshCw />}
            </Button>
          )}
        </span>
      </div>
      {live && report?.reminder && (
        <p className="m-0 flex min-w-0 items-center gap-1.5 text-micro text-ink-3" data-abtest-reminder>
          <Bell aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0">{t("判出胜者时会提醒建测试的人。")}</span>
          <button type="button" className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "ontologyScene", id: report.reminder!.ontologyId, rules: report.reminder!.ruleId })}>
            {t("管理提醒")}
          </button>
        </p>
      )}
      {report?.ontology && <OntologyNote note={report.ontology} />}
      {dialog === "traffic" && <TrafficDialog test={test} onClose={() => setDialog(null)} onStarted={onChange} />}
      {dialog === "stop" && <StopDialog test={test} onClose={() => setDialog(null)} onStarted={onChange} />}
      {dialog === "promote" && <PromoteDialog test={test} onClose={() => setDialog(null)} onStarted={onChange} />}
      {dialog === "keep" && <KeepDialog test={test} onClose={() => setDialog(null)} onStarted={onChange} />}
      {dialog === "undo" && <UndoPromoteDialog test={test} onClose={() => setDialog(null)} onStarted={onChange} />}
    </div>
  );
}

/** 日成绩与判出胜者提醒还没接上本体：原因、谁能处理；自己能发布时给「去本体发布」 */
function OntologyNote({ note }: { note: NonNullable<AbTestReport["ontology"]> }) {
  const who = note.publishers.length ? t("能发布公共本体的人：{names}。", { names: note.publishers.join(t("、")) }) : t("工作空间所有者能发布公共本体。");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2" data-abtest-ontology={note.state}>
      <span className="min-w-0 flex-1 text-caption break-words text-ink">
        {note.state === "draft"
          ? t("这个测试的日成绩和「判出胜者」提醒还没开始：本体里的「A/B 测试」类型在公共本体草稿里等发布（Ptengine 数据包升级）。发布后从测试第一天补齐。")
          : t("这个测试的日成绩和「判出胜者」提醒还没开始：公共本体里没有「A/B 测试」类型（Ptengine 数据包的这次升级被拒掉了，或本体里还没有 Ptengine 的数据）。")}{" "}
        {note.canPublish ? null : who}
      </span>
      {note.canPublish && (
        <Button size="sm" variant="secondary" onClick={() => go({ name: "ontologyCore", open: note.state === "draft" ? "publish" : "pending" })} data-abtest-ontology-open>
          {note.state === "draft" ? t("去本体发布") : t("去本体看看")}
        </Button>
      )}
    </div>
  );
}

/** 两个版本的数：行是指标、列是两个版本（窄也放得下）；样本不足的版本下面写还差多少 */
function VersionsTable({ report }: { report: AbTestReport }) {
  const j = report.judgement!;
  const cols = j.versions.map((v) => ({ v, c: versionCells(v, j) }));
  const traffic = (k: "control" | "b") => `${k === "b" ? report.traffic.b : report.traffic.control}%`;
  const rows: { key: string; label: string; cell: (x: (typeof cols)[number]) => string }[] = [
    { key: "visitors", label: t("看到的人"), cell: (x) => x.c.visitors },
    { key: "conversions", label: t("达成"), cell: (x) => x.c.conversions },
    { key: "rate", label: t("达成率"), cell: (x) => x.c.rate },
    { key: "uplift", label: t("提升"), cell: (x) => x.c.uplift },
    { key: "win_rate", label: t("胜率"), cell: (x) => x.c.winRate },
    { key: "traffic", label: t("流量"), cell: (x) => traffic(x.v.key) },
  ];
  const shorts = cols.filter((x) => x.c.short);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <table className="w-full min-w-0 table-fixed border-collapse text-caption" data-abtest-versions>
        <caption className="sr-only">{t("两个版本的成绩")}</caption>
        <thead>
          <tr className="border-b border-divider">
            <th scope="col" className="w-[38%] py-1.5 pr-2 text-left font-normal text-ink-3">
              <span className="sr-only">{t("指标")}</span>
            </th>
            {cols.map((x) => (
              <th key={x.v.key} scope="col" className={cn("py-1.5 pl-2 text-right font-medium", x.v.key === "b" ? "text-accent-ink" : "text-ink")} data-abtest-col={x.v.key}>
                {variantName(x.v.key)}
                {j.winner === x.v.key && <span className="ml-1 text-ok-fg">{t("· 胜出")}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-divider last:border-b-0" data-abtest-row={r.key}>
              <th scope="row" className="truncate py-1.5 pr-2 text-left font-normal text-ink-2">
                {r.label}
              </th>
              {cols.map((x) => {
                const v = r.cell(x);
                return (
                  <td key={x.v.key} className={cn("py-1.5 pl-2 text-right tabular-nums", v === DASH ? "text-ink-3" : "text-ink")} data-abtest-cell={`${r.key}:${x.v.key}`}>
                    {v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {shorts.length > 0 && (
        <p className="m-0 text-micro text-ink-3" data-abtest-short>
          {shorts.map((x) => t("{version}：{short}", { version: variantName(x.v.key), short: x.c.short })).join(t("；"))}
          {t("（「—」是样本还不够，先不算）")}
        </p>
      )}
    </div>
  );
}

/** 区块成绩：每一块两个版本的流失率（最多 6 块，差最大的在前） */
function BlockRows({ report }: { report: AbTestReport }) {
  const rows = [...report.blocks!.rows].filter((r) => r.exitDelta !== null).sort((a, b) => Math.abs(b.exitDelta!) - Math.abs(a.exitDelta!)).slice(0, 6);
  if (!rows.length) return null;
  return (
    <table className="w-full min-w-0 table-fixed border-collapse text-micro" data-abtest-block-rows>
      <caption className="sr-only">{t("每一块两个版本的流失率")}</caption>
      <thead>
        <tr className="border-b border-divider text-ink-3">
          <th scope="col" className="w-[46%] py-1 pr-2 text-left font-normal">
            {t("区块")}
          </th>
          <th scope="col" className="py-1 pl-2 text-right font-normal">
            {t("原版流失率")}
          </th>
          <th scope="col" className="py-1 pl-2 text-right font-normal">
            {t("版本 B")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.blockId} className="border-b border-divider last:border-b-0">
            <th scope="row" className="truncate py-1 pr-2 text-left font-normal text-ink-2" title={r.name}>
              <span data-user-content>{r.name}</span>
            </th>
            <td className="py-1 pl-2 text-right text-ink tabular-nums">{pctText(r.control?.exitRate)}</td>
            <td className={cn("py-1 pl-2 text-right tabular-nums", r.exitDelta! < 0 ? "text-ok-fg" : r.exitDelta! > 0 ? "text-err-fg" : "text-ink")}>
              {pctText(r.b?.exitRate)}
              <span className="sr-only">{r.exitDelta! < 0 ? t("（比原版低 {n} 个百分点）", { n: Math.abs(r.exitDelta!) }) : r.exitDelta! > 0 ? t("（比原版高 {n} 个百分点）", { n: r.exitDelta! }) : ""}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 改流量 / 停止的进度：逐步打勾，失败写原因并给「重试」（改流量停在第一步时还能撤销） */
function RunningProgress({ test, canEdit, onChange }: { test: AbTestViewData; canEdit: boolean; onChange: (v: AbTestViewData) => void }) {
  const p = test.running!;
  const [busy, setBusy] = useState<"retry" | "cancel" | null>(null);
  const order = p.action === "traffic" ? AB_TRAFFIC_STAGES : AB_STOP_STAGES;
  const act = async (what: "retry" | "cancel") => {
    setBusy(what);
    try {
      onChange(await (what === "retry" ? retryAbRunning(test.id) : cancelAbTraffic(test.id)));
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? t("没能完成这一步，稍后重试"));
    } finally {
      setBusy(null);
    }
  };
  const failed = p.failed;
  const title = failed
    ? p.action === "traffic"
      ? t("改流量停在了「{stage}」", { stage: t(AB_RUNNING_STAGE_LABEL[failed.stage]) })
      : t("停止停在了「{stage}」", { stage: t(AB_RUNNING_STAGE_LABEL[failed.stage]) })
    : p.action === "traffic"
      ? t("正在改流量（版本 B {b}%）…", { b: p.targetB ?? test.settings.traffic.b })
      : t("正在停止 A/B 测试…");
  return (
    <section aria-label={t("进度")} className={failed ? "flex min-w-0 flex-col gap-2 rounded-md border border-err-border bg-err-surface p-3" : "flex min-w-0 flex-col gap-2 rounded-md border border-divider bg-surface-2 p-3"} data-abtest-running={failed ? "failed" : "running"}>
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
              <span className={state === "todo" ? "min-w-0 text-caption text-ink-3" : "min-w-0 text-caption text-ink"}>{t(AB_RUNNING_STAGE_LABEL[s])}</span>
            </li>
          );
        })}
      </ol>
      {failed && <p className="m-0 text-caption break-words text-err-fg">{failed.message}</p>}
      {failed && p.action === "stop" && failed.stage === "stop_pause" && <p className="m-0 text-caption text-ink-2">{t("测试还在进行，访客照常分到两个版本。")}</p>}
      {failed && p.action === "traffic" && <p className="m-0 text-caption text-ink-2">{failed.stage === "traffic_save" ? t("新比例还没保存，访客照原来的比例分。") : t("新比例已保存，还没生效：重试会让它生效。")}</p>}
      {failed && canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void act("retry")} disabled={!!busy} data-abtest-running-retry>
            {busy === "retry" ? <Spinner className="size-3.5" /> : <RotateCcw />}
            {t("重试")}
          </Button>
          {p.action === "traffic" && failed.stage === "traffic_save" && (
            <Button size="sm" variant="secondary" onClick={() => void act("cancel")} disabled={!!busy} data-abtest-running-cancel>
              {busy === "cancel" ? <Spinner className="size-3.5" /> : <Undo2 />}
              {t("不改了")}
            </Button>
          )}
        </div>
      )}
      {failed && !canEdit && <p className="m-0 text-caption text-ink-3">{t("请有这个页面编辑权限的人重试。")}</p>}
    </section>
  );
}

/** 结论框里的收尾按钮：判出版本 B 胜出 → 推全为主；原版胜出 → 保留原版为主；还没判出 → 一行小按钮（也能现在收尾，卡上会提醒） */
function EndActions({ winner, onPick, disabled }: { winner: "control" | "b" | null; onPick: (d: "promote" | "keep") => void; disabled: boolean }) {
  if (!winner)
    return (
      <p className="m-0 mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3" data-abtest-end-actions="early">
        <span>{t("也可以现在收尾：")}</span>
        <Button size="sm" variant="ghost" onClick={() => onPick("promote")} disabled={disabled} data-abtest-promote>
          {t("推全版本 B…")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onPick("keep")} disabled={disabled} data-abtest-keep>
          {t("保留原版并结束…")}
        </Button>
      </p>
    );
  const promote = (
    <Button key="promote" size="sm" variant={winner === "b" ? "primary" : "secondary"} onClick={() => onPick("promote")} disabled={disabled} data-abtest-promote>
      <FileUp />
      {t("推全版本 B…")}
    </Button>
  );
  const keep = (
    <Button key="keep" size="sm" variant={winner === "b" ? "secondary" : "primary"} onClick={() => onPick("keep")} disabled={disabled} data-abtest-keep>
      {t("保留原版并结束…")}
    </Button>
  );
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2" data-abtest-end-actions={winner}>
      {winner === "b" ? [promote, keep] : [keep, promote]}
    </div>
  );
}

/** 结束后的说明：页面现在是哪一版；已推全的给「撤回推全…」，撤回过的写清测试不会重新开始 */
function EndedNote({ test, canEdit, onUndo }: { test: AbTestViewData; canEdit: boolean; onUndo: () => void }) {
  if (test.end?.action !== "undo" && test.end) return null;
  if (test.status === "promoted") {
    if (test.undoneAt)
      return (
        <p className="m-0 flex min-w-0 items-start gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-abtest-ended="undone">
          <Undo2 aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 break-words">{t("推全已撤回：页面回到原版第 {v} 版。这个测试不会重新开始，结论照样留着。", { v: test.baseVersion })}</span>
        </p>
      );
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-ok-fg/30 bg-ok-bg px-3 py-2" data-abtest-ended="promoted">
        <span className="min-w-0 flex-1 text-caption break-words text-ink">{t("已推全：页面现在就是版本 B（第 {v} 版），访客不再被分流，Ptengine 里的测试已停止。", { v: test.promotedVersion ?? "—" })}</span>
        {canEdit && !test.end && (
          <Button size="sm" variant="secondary" onClick={onUndo} data-abtest-undo>
            <Undo2 />
            {t("撤回推全…")}
          </Button>
        )}
      </div>
    );
  }
  if (test.status === "kept" && !test.end)
    return (
      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-abtest-ended="kept">
        {t("已保留原版并结束：页面只有原版，Ptengine 里的测试已停止。")}
      </p>
    );
  return null;
}

/** 推全 / 保留原版 / 撤回推全的进度：逐步打勾；等新页面生效时写大约还要多久；失败写原因并给「重试」 */
function EndProgress({ test, canEdit, onChange }: { test: AbTestViewData; canEdit: boolean; onChange: (v: AbTestViewData) => void }) {
  const p = test.end!;
  const [busy, setBusy] = useState(false);
  const [exit, setExit] = useState<"skip_wait" | "abandon" | "cancel_undo" | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!p.waitUntil) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 15_000);
    return () => window.clearInterval(timer);
  }, [p.waitUntil]);
  const order = endStagesOf(p.action);
  const failed = p.failed;
  const retry = async () => {
    setBusy(true);
    try {
      onChange(await retryAbEnd(test.id));
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? t("没能完成这一步，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  const verb = p.action === "promote" ? t("推全") : p.action === "keep" ? t("保留原版并结束") : t("撤回推全");
  const title = failed ? t("{verb}停在了「{stage}」", { verb, stage: t(AB_END_STAGE_LABEL[failed.stage]) }) : p.action === "promote" ? t("正在推全版本 B…") : p.action === "keep" ? t("正在保留原版并结束…") : t("正在撤回推全…");
  const minutes = p.waitUntil ? Math.max(1, Math.ceil((p.waitUntil - Date.now()) / 60_000)) : null;
  return (
    <section aria-label={t("进度")} className={failed ? "flex min-w-0 flex-col gap-2 rounded-md border border-err-border bg-err-surface p-3" : "flex min-w-0 flex-col gap-2 rounded-md border border-divider bg-surface-2 p-3"} data-abtest-end={failed ? "failed" : "running"} data-abtest-end-action={p.action}>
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
              <span className={state === "todo" ? "min-w-0 text-caption text-ink-3" : "min-w-0 text-caption text-ink"}>
                {t(AB_END_STAGE_LABEL[s])}
                {state === "current" && s === "promote_settle" && minutes != null && <span className="text-ink-3">{t("（大约还要 {n} 分钟）", { n: minutes })}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {!failed && p.action === "promote" && <p className="m-0 text-caption text-ink-3">{t("页面一直能正常访问；可以离开这一页，做完会在这里显示结果。")}</p>}
      {failed && <p className="m-0 text-caption break-words text-err-fg">{failed.message}</p>}
      {failed && p.action === "promote" && (
        <p className="m-0 text-caption text-ink-2">{p.done.includes("promote_deploy") ? t("页面已经是版本 B；重试会接着做剩下的几步。") : t("页面还是原来的样子，访客照常分到两个版本；重试会从这一步接着做。")}</p>
      )}
      {failed && canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void retry()} disabled={busy} data-abtest-end-retry>
            {busy ? <Spinner className="size-3.5" /> : <RotateCcw />}
            {t("重试")}
          </Button>
          {p.exits.includes("skip_wait") && (
            <Button size="sm" variant="secondary" onClick={() => setExit("skip_wait")} disabled={busy} data-abtest-end-exit="skip_wait">
              {t("跳过等待…")}
            </Button>
          )}
          {p.exits.includes("abandon") && (
            <Button size="sm" variant="secondary" onClick={() => setExit("abandon")} disabled={busy} data-abtest-end-exit="abandon">
              {t("放弃推全…")}
            </Button>
          )}
          {p.exits.includes("cancel_undo") && (
            <Button size="sm" variant="secondary" onClick={() => setExit("cancel_undo")} disabled={busy} data-abtest-end-exit="cancel_undo">
              {t("不撤回了…")}
            </Button>
          )}
        </div>
      )}
      {exit && <EndExitDialog test={test} exit={exit} onClose={() => setExit(null)} onDone={onChange} />}
      {failed && !canEdit && <p className="m-0 text-caption text-ink-3">{t("请有这个页面编辑权限的人重试。")}</p>}
    </section>
  );
}

/**
 * 「在网站上看版本 B」：Ptengine 签一个只给自己看的预览地址，在真实页面上看版本 B（与分到版本 B 的访客看到的同一份），访客分流不受影响。
 * 先同步开一个空白标签（不被浏览器拦弹窗），拿到地址再跳过去；失败时关掉它并说明。
 */
function PreviewBButton({ testId }: { testId: string }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    const w = window.open("", "_blank");
    setBusy(true);
    try {
      const { url } = await abTestPreviewLink(testId);
      if (w) {
        w.opener = null;
        w.location.href = url;
      } else window.open(url, "_blank", "noopener");
    } catch (e) {
      w?.close();
      toast.error((e as { message?: string })?.message ?? t("没能打开版本 B 的预览，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="ghost" onClick={() => void open()} disabled={busy} title={t("在真实页面上看版本 B，只有你看得到，不影响访客分流")} data-abtest-preview-b>
      {busy ? <Spinner className="size-3.5" /> : <Eye />}
      {t("在网站上看版本 B")}
    </Button>
  );
}
