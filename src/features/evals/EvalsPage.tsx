import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ListChecks, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { go } from "@/app/useRoute";
import type { EvalTab } from "@/app/routes";
import { canEdit } from "@/app/permissions";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { EVAL_CASE_LIMIT_MINUTES, type Bootstrap } from "../../../shared/types";
import { evalRunsPath, metricLabel, pct, score2 } from "./model";
import { Pick } from "@/components/Field";
import { AgentCombobox } from "@/components/AgentCombobox";
import { Spinner } from "@/components/ui/spinner";
import { pageFooter } from "@/lib/pagedList";
import { usePagedList } from "@/lib/usePagedList";
import { AddToSetDialog, EvalUnavailable, LoadFailed, PassRate, ScoreChip, StartEvalDialog } from "./parts";
import type { AgentQuality, EvalRun, EvalStatus, GoldenSet } from "./types";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import { EVAL_TAB_SOURCE } from "./tabs";
import { kumiModelHint } from "@/features/agents/runtime";
import { listedAgents } from "@/features/connections/agents/model";
import { AgentEvalSection } from "./AgentEvalSection";

const TAB_LABEL = Object.fromEntries(Object.entries(EVAL_TAB_SOURCE).map(([k, v]) => [k, t(v)])) as Record<EvalTab, string>;
export const KIND_LABEL: Record<EvalRun["kind"], string> = { records: t("运行记录"), dataset: t("评估集"), auto: t("自动评估") };
export const STATUS_LABEL: Record<EvalRun["status"], string> = { running: t("进行中"), completed: t("已完成"), cancelled: t("已取消"), failed: t("失败") };

type SetItem = { id: string; name: string; summary: { cases?: number }; ownerName: string; updatedAt: number; permission: string };

/**
 * 「工作空间设置 → Kumi 助手 → 质量」（一致性审查附录 A-6；单一主助手设计 §10.1-11）：评估不再是侧栏一级入口。
 * 评估对象默认是 Kumi，也可以选某个 Agent（与 Agent 编辑页的「质量」页签对等）；页签是质量概览 / 评估任务 / 评估集。
 * 评判模型不可用时说明原因并引导去添加模型连接。Kumi 的自动评估设置就地展开（Kumi 没有 Agent 编辑页，附录 A-1）。
 */
export function QualityTab({ tab, agentId, data }: { tab: EvalTab; agentId?: string; data: Bootstrap }) {
  const [status, setStatus] = useState<EvalStatus | null>(null);
  const [starting, setStarting] = useState<{ kind: "records" | "dataset"; agentId?: string; setId?: string } | null>(null);
  const [sets, setSets] = useState<SetItem[] | null>(null);
  const [setsError, setSetsError] = useState("");
  const editable = canEdit(data.workspace.role);
  const kumiId = data.assistant?.agentId ?? "";
  const listed = listedAgents(data);
  // 评估对象：Kumi 在最前；?agent= 指向看不到的 Agent 时回到 Kumi
  const target = agentId && listed.some((a) => a.id === agentId) ? agentId : kumiId;
  const targets = [...(kumiId ? [{ id: kumiId, name: "Kumi" }] : []), ...listed.map((a) => ({ id: a.id, name: a.name, data: a.data }))];
  const loadSets = useCallback(() => {
    setSetsError("");
    api<{ items: SetItem[] }>("/assets?kind=evalset&flat=1&limit=200")
      .then((p) => setSets(p.items))
      .catch((e) => setSetsError((e as Error).message));
  }, []);
  useEffect(() => {
    api<EvalStatus>("/evals/status")
      .then(setStatus)
      .catch((e) => toast.error((e as Error).message));
    loadSets();
  }, [loadSets]);
  const canRun = editable && !!status?.available;
  const goTab = (k: EvalTab, id = target) => go({ name: "settings", tab: "assistant", quality: { tab: k, ...(id && id !== kumiId ? { agentId: id } : {}) } });
  return (
    <div data-quality className="mx-4 mb-8 flex max-w-4xl flex-col gap-4 md:mx-8">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {targets.length > 1 && (
          <AgentCombobox className="block w-56 max-w-full" label={t("评估对象")} value={target} onChange={(id) => goTab(tab, id)} agents={targets} />
        )}
        <FilterChips aria-label={t("质量分类")} value={tab} onChange={(k) => goTab(k)} options={(Object.keys(TAB_LABEL) as EvalTab[]).map((k) => ({ value: k, label: TAB_LABEL[k] }))} />
      </div>
      {/* 一页只有一个主操作「评估最近的记录」（在下面的质量概览里，「用评估集评估」并进它的下拉）；评判模型收进「评估设置」（UX 审查 #16） */}
      {status && !status.available && <EvalUnavailable status={status} />}
      {/* 隐私说明（安全复审 P）：评估读的是成员的真实对话，发给所有者选的评判模型 */}
      {status?.available && <p data-eval-privacy className="m-0 text-caption text-ink-3">{t("评估会抽取成员的真实对话（个人记忆不发出），交给工作空间所有者选定的评判模型阅读打分。")}</p>}
      {tab === "overview" && target && (
        <AgentQualityView
          key={target}
          agentId={target}
          canRun={canRun}
          onEvaluate={(id) => setStarting({ kind: "records", agentId: id })}
          onEvaluateSet={(id) => setStarting({ kind: "dataset", agentId: id })}
          settings={target === kumiId ? <AgentEvalSection agentId={kumiId} agentName="Kumi" readOnly={!editable} embedded /> : undefined}
          judge={status?.available ? <JudgeLine status={status} onSaved={setStatus} /> : undefined}
        />
      )}
      {tab === "runs" && <RunsList data={data} initialAgentId={target === kumiId ? "" : target} onStart={canRun ? () => setStarting({ kind: "records", agentId: target }) : undefined} />}
      {tab === "sets" && <SetsList sets={sets} error={setsError} onRetry={loadSets} editable={editable} onCreated={loadSets} />}
      {starting && (
        <StartEvalDialog
          agents={targets}
          sets={(sets ?? []).map((s) => ({ id: s.id, name: s.name, cases: s.summary?.cases ?? 0 }))}
          initial={starting}
          onClose={() => setStarting(null)}
        />
      )}
    </div>
  );
}

/** 当前评判模型；所有者可以换 */
function JudgeLine({ status, onSaved }: { status: EvalStatus; onSaved: (s: EvalStatus) => void }) {
  const [open, setOpen] = useState(false);
  const [providerId, setProviderId] = useState(status.judge?.providerId ?? "");
  const [model, setModel] = useState(status.judge?.model ?? "");
  const [minutes, setMinutes] = useState(String(status.caseTimeoutMinutes));
  const [saving, setSaving] = useState(false);
  const kumiModels = status.providers.find((p) => p.id === providerId)?.models;
  const m = Number(minutes);
  const minutesOk = Number.isInteger(m) && m >= EVAL_CASE_LIMIT_MINUTES.min && m <= EVAL_CASE_LIMIT_MINUTES.max;
  const save = async () => {
    setSaving(true);
    try {
      onSaved(await put<EvalStatus>("/evals/settings", { providerId, model, caseTimeoutMinutes: m }));
      toast.success(t("已保存评判模型与时限"));
      setOpen(false);
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
      {/* 只写连接名，不写模型标识（UX 审查 #16） */}
      {status.judge!.auto ? t("评判模型：{name}（还没选过，默认用第一个模型连接）", { name: status.judge!.name }) : t("评判模型：{name}", { name: status.judge!.name })}
      <span aria-hidden>·</span>
      <span data-eval-case-timeout={status.caseTimeoutMinutes}>{t("每条用例时限 {n} 分钟", { n: status.caseTimeoutMinutes })}</span>
      {status.isOwner && (
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(true)}>
          {t("设置")}
        </Button>
      )}
      {open && (
        <Dialog open onOpenChange={(o) => !o && !saving && setOpen(false)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>{t("评判模型与时限")}</DialogTitle>
              <DialogDescription>{t("评估时由这个模型阅读对话并打分。建议用比被评估的 Agent 更强、更稳定的模型。每打一个分就调用它一次，费用记在这个模型连接上；自动评估和评估集任务都用它。")}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3">
                <span className="-mb-1.5 text-caption font-medium text-ink-2">{t("评判用的模型连接")}</span>
                <Select value={providerId} onValueChange={(v) => {
                  setProviderId(v);
                  setModel(status.providers.find((p) => p.id === v)?.model ?? "");
                }}>
                  <SelectTrigger aria-label={t("评判用的模型连接")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {status.providers.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {kumiModels ? (
                  // Kumi 模型（计费 B1）：在可选的托管模型里选，右侧标档位与「一次分析约 X 积分」
                  <label className="flex flex-col gap-1.5">
                    <span className="text-caption font-medium text-ink-2">{t("模型")}</span>
                    <Pick
                      label={t("模型")}
                      value={model}
                      onChange={setModel}
                      options={kumiModels.map((m) => ({ value: m.id, label: m.label, hint: kumiModelHint(m), disabled: !m.allowed }))}
                    />
                  </label>
                ) : (
                  <label className="flex flex-col gap-1.5">
                    <span className="text-caption font-medium text-ink-2">{t("模型名称（留空用连接的默认模型）")}</span>
                    <Input value={model} maxLength={200} onChange={(e) => setModel(e.target.value)} />
                  </label>
                )}
                <label className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("每条用例时限（分钟）")}</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={EVAL_CASE_LIMIT_MINUTES.min}
                    max={EVAL_CASE_LIMIT_MINUTES.max}
                    step={1}
                    value={minutes}
                    aria-invalid={!minutesOk}
                    onChange={(e) => setMinutes(e.target.value)}
                    data-eval-case-timeout-input
                  />
                  <span className={minutesOk ? "text-caption text-ink-3" : "text-caption text-err-fg"}>
                    {t("评估集任务里每条用例的 Agent 运行最多这么久（{min}–{max} 分钟，只算 Agent 干活的时间），到时记为「超时」，不影响其他用例。与 Agent 自己的运行时间上限无关。", { min: EVAL_CASE_LIMIT_MINUTES.min, max: EVAL_CASE_LIMIT_MINUTES.max })}
                  </span>
                </label>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={saving}>
                {t("取消")}
              </Button>
              <Button disabled={saving || !providerId || !minutesOk} onClick={() => void save()}>
                {saving ? t("保存中…") : t("保存")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </p>
  );
}

/** 汇总里的指标名是 key（内置）或自定义名称 */
const labelOfMetricName = (name: string) => metricLabel({ key: name, name });

/** 一个 Agent 的质量：通过率、各指标平均、每天的通过率、最近的低分记录（可加入评估集、打开会话） */
export function AgentQualityView({
  agentId,
  canRun,
  onEvaluate,
  onEvaluateSet,
  compact = false,
  settings,
  judge,
}: {
  agentId: string;
  canRun: boolean;
  onEvaluate?: (agentId: string) => void;
  /** 「评估最近的记录」下拉里的「用评估集评估…」 */
  onEvaluateSet?: (agentId: string) => void;
  compact?: boolean;
  /** Kumi：自动评估设置就地展开（Kumi 没有 Agent 编辑页）；不给时「评估设置」里给一个去 Agent 编辑页「质量」页签的链接 */
  settings?: React.ReactNode;
  /** 评判模型与时限（放在「评估设置」里，UX 审查 #16） */
  judge?: React.ReactNode;
}) {
  const [q, setQ] = useState<AgentQuality | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<{ resultId: string; answer: string; passed: boolean | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError("");
    api<AgentQuality>(`/evals/agents/${encodeURIComponent(agentId)}/quality?days=30`)
      .then(setQ)
      .catch((e) => setError((e as Error).message));
  }, [agentId, attempt]);
  // 出错时原地写原因 + 「重试」（门槛 M01）
  if (error) return <LoadFailed message={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!q) return <Skeleton className="h-40" />;
  const days = q.daily ?? [];
  return (
    <div className="flex flex-col gap-4">
      {!compact && (
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 min-w-32 flex-1 truncate font-serif text-title-sm font-semibold text-ink" title={q.agentName}>{q.agentName}</h2>
          <Button variant="secondary" size="sm" aria-expanded={showSettings} onClick={() => setShowSettings((v) => !v)} data-eval-settings>
            {t("评估设置")}
          </Button>
          {canRun && onEvaluate && (
            // 唯一的主操作；用评估集评估收在它的下拉里（UX 审查 #16）
            <span className="inline-flex items-center" data-eval-primary>
              <Button size="sm" className="rounded-r-none" onClick={() => onEvaluate(agentId)}>
                {t("评估最近的记录")}
              </Button>
              {onEvaluateSet && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" className="rounded-l-none border-l border-ink-inverse/20 px-1.5" aria-label={t("更多评估方式")}>
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onEvaluateSet(agentId)}>{t("用评估集评估…")}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          )}
        </div>
      )}
      {showSettings && (
        <section aria-label={t("评估设置")} data-eval-settings-panel className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4">
          {judge}
          {settings ?? (
            <Button variant="link" size="sm" className="self-start px-0" onClick={() => go({ name: "agent", agentId, tab: "quality" })}>
              {t("自动评估设置")}
            </Button>
          )}
        </section>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={t("最近 30 天通过率")} value={<PassRate value={q.passRate} />} hint={t("真实运行 {n} 条（同一条记录只算最近一次评分）", { n: q.evaluated })} />
        <Stat
          label={t("各指标平均分")}
          value={
            Object.keys(q.metrics).length ? (
              <span className="flex flex-col gap-0.5 text-ui">
                {Object.values(q.metrics).map((m) => (
                  <span key={m.name} className="flex justify-between gap-2 tabular-nums">
                    <span className="truncate text-ink-2">{labelOfMetricName(m.name)}</span>
                    <span className="font-medium text-ink">{score2(m.avg)}</span>
                  </span>
                ))}
              </span>
            ) : (
              <span className="text-ui text-ink-3">—</span>
            )
          }
        />
        <Stat
          label={t("评估集回归")}
          value={<PassRate value={q.regression?.evaluated ? q.regression.passRate : null} />}
          hint={q.regression?.evaluated ? t("回归 {n} 条，单独统计", { n: q.regression.evaluated }) : t("还没有跑过评估集")}
        />
        <Stat label={t("自动评估")} value={<span className="text-ui text-ink">{q.policy.enabled ? t("开启 · 抽样 {n}%", { n: q.policy.samplePercent }) : t("未开启")}</span>} />
      </div>
      {q.cardGrounding && <CardGroundingTrend g={q.cardGrounding} />}
      {q.metricConsistency && <MetricConsistencyTrend g={q.metricConsistency} />}
      {days.length > 0 && (
        <section aria-label={t("每天的通过率")} className="rounded-lg border border-border-soft bg-surface p-4">
          <h3 className="m-0 mb-3 text-caption font-semibold text-ink-2">{t("每天的通过率")}</h3>
          <div className="flex h-28 items-end gap-1.5" role="list">
            {days.map((d) => (
              <div key={d.day} role="listitem" className="flex w-full min-w-0 max-w-10 flex-1 flex-col items-center gap-1" title={t("{day}：{rate}（{n} 条）", { day: d.day, rate: pct(d.passRate), n: d.n })}>
                <div className="w-full rounded-t-xs bg-accent-soft" style={{ height: `${Math.max(4, (d.passRate ?? 0) * 96)}px` }} />
                <span className="text-micro tabular-nums text-ink-3">{d.day.slice(5)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      <section aria-label={t("最近未通过的记录")} className="flex flex-col gap-2">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("最近未通过的记录")}</h3>
        {!q.low?.length ? (
          <p className="m-0 text-ui text-ink-3">{q.evaluated ? t("最近没有未通过的记录。") : t("还没有评估记录。开启自动评估，或点「评估最近的记录」。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {q.low.map((r) => (
              <li key={r.id} className="flex flex-col gap-1.5 border-b border-divider px-4 py-3 last:border-b-0">
                {r.hidden ? (
                  <p className="m-0 text-caption text-ink-3">{t("这条记录所在的会话你看不到，只显示分数。")}</p>
                ) : (
                  <p className="m-0 line-clamp-2 text-ui text-ink [overflow-wrap:anywhere]">{r.input}</p>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  {r.scores.map((m) => (
                    <ScoreChip key={m.id} m={m} />
                  ))}
                  <span className="text-caption text-ink-3" title={formatFullTime(r.createdAt)}>
                    {formatListTime(r.createdAt)}
                  </span>
                  <span className="flex-1" />
                  {!r.hidden && r.sessionId && (
                    <Button variant="ghost" size="sm" onClick={() => go({ name: "chat", sessionId: r.sessionId! })}>
                      {t("打开会话")}
                    </Button>
                  )}
                  {!r.hidden && canRun && (
                    <Button variant="ghost" size="sm" onClick={() => setAdding({ resultId: r.id, answer: r.actualOutput, passed: r.passed })}>
                      {t("加入评估集")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {adding && <AddToSetDialog source={{ resultId: adding.resultId }} answer={adding.answer} passed={adding.passed} onClose={() => setAdding(null)} />}
    </div>
  );
}

/** 卡片数字有出处的比例（真实运行里带数字的卡片，按天）：总比例 + 每天的柱子 */
function CardGroundingTrend({ g }: { g: NonNullable<AgentQuality["cardGrounding"]> }) {
  return (
    <section aria-label={t("卡片数字有出处的比例")} className="rounded-lg border border-border-soft bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("卡片数字有出处的比例")}</h3>
        <span className="text-ui font-semibold tabular-nums text-ink">{pct(g.rate)}</span>
        <span className="text-caption text-ink-3">{t("{verified} / {checked} 张带数字的卡片核对通过", { verified: g.verified, checked: g.checked })}</span>
      </div>
      <div className="flex h-28 items-end gap-1.5" role="list">
        {g.daily.map((d) => (
          <div key={d.day} role="listitem" className="flex w-full min-w-0 max-w-10 flex-1 flex-col items-center gap-1" title={t("{day}：{rate}（{verified} / {checked} 张）", { day: d.day, rate: pct(d.rate), verified: d.verified, checked: d.checked })}>
            <div className="w-full rounded-t-xs bg-accent-soft" style={{ height: `${Math.max(4, d.rate * 96)}px` }} />
            <span className="text-micro tabular-nums text-ink-3">{d.day.slice(5)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** 指标口径一致的比例（真实运行里标了本体指标名的数字，按天）：总比例 + 每天的柱子 */
function MetricConsistencyTrend({ g }: { g: NonNullable<AgentQuality["metricConsistency"]> }) {
  return (
    <section aria-label={t("指标口径一致的比例")} className="rounded-lg border border-border-soft bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("指标口径一致的比例")}</h3>
        <span className="text-ui font-semibold tabular-nums text-ink">{pct(g.rate)}</span>
        <span className="text-caption text-ink-3">{t("{consistent} / {labeled} 个指标数字与本体按口径算出的结果一致", { consistent: g.consistent, labeled: g.labeled })}</span>
      </div>
      <div className="flex h-28 items-end gap-1.5" role="list">
        {g.daily.map((d) => (
          <div key={d.day} role="listitem" className="flex w-full min-w-0 max-w-10 flex-1 flex-col items-center gap-1" title={t("{day}：{rate}（{consistent} / {labeled} 个）", { day: d.day, rate: pct(d.rate), consistent: d.consistent, labeled: d.labeled })}>
            <div className="w-full rounded-t-xs bg-accent-soft" style={{ height: `${Math.max(4, d.rate * 96)}px` }} />
            <span className="text-micro tabular-nums text-ink-3">{d.day.slice(5)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <span className="text-caption text-ink-3">{label}</span>
      {value}
      {hint && <span className="text-caption text-ink-3">{hint}</span>}
    </div>
  );
}

/**
 * 评估任务（规模化审查 S-50）：服务端分页（滚到底自动加载，也可点「加载更多」）+ 按 Agent、类型、状态筛选 +「已显示 n / 共 m 项」。
 * 以前固定取前 100 个，更早的任务静默消失。
 */
function RunsList({ data, initialAgentId = "", onStart }: { data: Bootstrap; initialAgentId?: string; onStart?: () => void }) {
  const [agentId, setAgentId] = useState(initialAgentId);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const list = usePagedList<EvalRun>((cursor) => evalRunsPath({ agentId, kind, status, cursor }), [agentId, kind, status]);
  // 筛选里 Kumi 写名字，不列内置的 Agent（与评估对象同一份名单）
  const agents = [...(data.assistant?.agentId ? [{ id: data.assistant.agentId, name: "Kumi" }] : []), ...listedAgents(data).map((a) => ({ id: a.id, name: a.name, data: a.data }))];
  const st = list.state;
  const filtered = !!(agentId || kind || status);
  const filters = (
    <div className="flex flex-wrap items-center gap-3">
      <AgentCombobox className="block w-56" label={t("按 Agent 筛选")} value={agentId} onChange={setAgentId} agents={agents} leading={[{ value: "", label: t("全部 Agent") }]} />
      <div className="w-40">
        <Pick label={t("按类型筛选")} value={kind} onChange={(v) => setKind(v === "__none" ? "" : v)} options={[{ value: "", label: t("全部类型") }, ...(["records", "dataset", "auto"] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }))]} />
      </div>
      <div className="w-40">
        <Pick label={t("按状态筛选")} value={status} onChange={(v) => setStatus(v === "__none" ? "" : v)} options={[{ value: "", label: t("全部状态") }, ...(["running", "completed", "cancelled"] as const).map((k) => ({ value: k, label: STATUS_LABEL[k] }))]} />
      </div>
    </div>
  );
  if (st.status === "loading")
    return (
      <div className="flex flex-col gap-3">
        {filters}
        <Skeleton className="h-40" />
      </div>
    );
  if (st.status === "error")
    return (
      <div className="flex flex-col gap-3">
        {filters}
        <LoadFailed message={st.message} onRetry={() => void list.reload()} />
      </div>
    );
  const footer = pageFooter(st.items.length, st.total, !!st.nextCursor);
  return (
    <div className="flex flex-col gap-3">
      {filters}
      {!st.items.length ? (
        filtered ? (
          <EmptyState
            className="flex-none"
            icon={ListChecks}
            title={t("没有符合筛选条件的评估任务")}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setAgentId("");
                  setKind("");
                  setStatus("");
                }}
              >
                {t("清空筛选")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            className="flex-none"
            icon={ListChecks}
            title={t("还没有评估任务")}
            description={t("点「评估最近的记录」，或在「质量概览」里开启自动评估。")}
            action={onStart ? <Button onClick={onStart}>{t("评估最近的记录")}</Button> : undefined}
          />
        )
      ) : (
        <ul aria-label={t("评估任务")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {st.items.map((r) => (
            <li key={r.id} className="border-b border-divider last:border-b-0">
              <button type="button" onClick={() => go({ name: "evalRun", runId: r.id })} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium text-ink">
                    {r.agentName}
                    <span className="ml-2 font-normal text-ink-3">
                      {KIND_LABEL[r.kind]}
                      {r.kind === "dataset" && r.config.setName ? ` · ${r.config.setName}` : r.kind === "auto" && r.day ? ` · ${r.day}` : ""}
                    </span>
                  </span>
                  <span className="block truncate text-caption text-ink-3">
                    {r.status === "running" && r.kind !== "auto" ? t("进行中：{done}/{total}", { done: r.done, total: r.total }) : t("{n} 条", { n: r.done })} ·{" "}
                    <span title={formatFullTime(r.createdAt)}>{formatListTime(r.createdAt)}</span>
                  </span>
                </span>
                {r.kind !== "auto" && r.status !== "completed" && <Badge variant={r.status === "running" ? "info" : "neutral"}>{STATUS_LABEL[r.status]}</Badge>}
                <span className="w-14 text-right text-ui font-semibold tabular-nums text-ink">{pct(r.summary.passRate)}</span>
              </button>
            </li>
          ))}
          {st.nextCursor && (
            <li ref={(el) => void (list.sentinel.current = el)} className="flex items-center justify-center gap-2 px-4 py-2.5 text-caption text-ink-3">
              {st.append.status === "loading" ? (
                <>
                  <Spinner label={t("正在加载更多…")} className="size-3.5" />
                  {t("正在加载更多…")}
                </>
              ) : st.append.status === "error" ? (
                <span role="alert" className="flex items-center gap-2 text-err-fg">
                  {t("加载更多失败：{error}", { error: st.append.message })}
                  <Button variant="link" size="sm" onClick={() => void list.loadMore()}>
                    {t("重试")}
                  </Button>
                </span>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => void list.loadMore()}>
                  {t("加载更多")}
                </Button>
              )}
            </li>
          )}
        </ul>
      )}
      {footer && <p className="m-0 text-right text-caption tabular-nums text-ink-3">{footer}</p>}
    </div>
  );
}

function SetsList({ sets, error, onRetry, editable, onCreated }: { sets: SetItem[] | null; error: string; onRetry: () => void; editable: boolean; onCreated: () => void }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  // 从范例导入：范例列表打开对话框时取；选了范例时名字默认用范例的名字
  const [source, setSource] = useState<string>("blank");
  const [goldens, setGoldens] = useState<GoldenSet[]>([]);
  useEffect(() => {
    if (creating) api<{ items: GoldenSet[] }>("/evals/golden").then((r) => setGoldens(r.items)).catch(() => setGoldens([]));
  }, [creating]);
  const golden = goldens.find((g) => g.id === source);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy || (!name.trim() && !golden)) return;
    setBusy(true);
    try {
      const s = await post<{ id: string }>("/evals/sets", { name: name.trim() || (golden ? t(golden.name) : ""), ...(golden ? { golden: golden.id } : {}) });
      onCreated();
      setCreating(false);
      go({ name: "evalSet", setId: s.id });
    } catch (e) {
      toast.error(t("新建失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      {editable && (
        <div>
          <Button variant="secondary" onClick={() => setCreating(true)}>
            <Plus />
            {t("新建评估集")}
          </Button>
        </div>
      )}
      {error ? (
        <LoadFailed message={error} onRetry={onRetry} />
      ) : !sets ? (
        <Skeleton className="h-32" />
      ) : !sets.length ? (
        <EmptyState
          className="flex-none"
          icon={ListChecks}
          title={t("还没有评估集")}
          description={t("评估集是一组固定的用例（输入 + 期望输出），改设置前后各跑一次，确认没有变差。可以新建后导入，也可以在回答下方点「加入评估集」。")}
          action={editable ? <Button onClick={() => setCreating(true)}>{t("新建评估集")}</Button> : undefined}
        />
      ) : (
        <ul aria-label={t("tab::评估集")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {sets.map((s) => (
            <li key={s.id} className="border-b border-divider last:border-b-0">
              <button type="button" onClick={() => go({ name: "evalSet", setId: s.id })} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium text-ink">{s.name}</span>
                  <span className="block truncate text-caption text-ink-3">
                    {s.ownerName} · <span title={formatFullTime(s.updatedAt)}>{formatListTime(s.updatedAt)}</span>
                  </span>
                </span>
                <span className="text-ui tabular-nums text-ink-2">{t("{n} 条用例", { n: s.summary?.cases ?? 0 })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <Dialog open onOpenChange={(o) => !o && !busy && setCreating(false)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>{t("新建评估集")}</DialogTitle>
              <DialogDescription>{t("建好后可以逐条添加用例，或导入 JSON / CSV；也可以从范例导入一组现成的用例。")}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3">
                {goldens.length > 0 && (
                  <Segmented
                    aria-label={t("新建方式")}
                    value={source === "blank" ? "blank" : "golden"}
                    onChange={(v) => setSource(v === "blank" ? "blank" : goldens[0].id)}
                    options={[
                      { value: "blank", label: t("空白评估集") },
                      { value: "golden", label: t("从范例导入") },
                    ]}
                  />
                )}
                {golden && (
                  <div className="flex flex-col gap-1.5">
                    {goldens.length > 1 && (
                      <Pick label={t("范例")} value={golden.id} onChange={setSource} options={goldens.map((g) => ({ value: g.id, label: t(g.name) }))} />
                    )}
                    <p className="m-0 text-ui font-medium text-ink">{t("{name}（{n} 条用例）", { name: t(golden.name), n: golden.cases })}</p>
                    <p className="m-0 text-caption text-ink-3">{t(golden.description)}</p>
                    <p className="m-0 text-caption text-ink-3">{t("被评估的 Agent 要能查到投放数据、接了能发信或改预算的系统集成，卡片与预览类用例才有意义。")}</p>
                  </div>
                )}
                <Input autoFocus aria-label={t("评估集名称")} placeholder={golden ? t(golden.name) : t("例如：客服常见问题回归")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void create();
                }} />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setCreating(false)} disabled={busy}>
                {t("取消")}
              </Button>
              <Button disabled={busy || (!name.trim() && !golden)} onClick={() => void create()}>
                {busy ? t("创建中…") : t("新建")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
