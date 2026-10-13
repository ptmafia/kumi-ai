import { useEffect, useState } from "react";
import { CircleAlert, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { AgentCombobox } from "@/components/AgentCombobox";
import { Combobox } from "@/components/Combobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatFullTime } from "@/lib/format";
import type { CompareTone, ScoreCompare, ToneTally } from "../../../shared/eval-compare";
import type { AgentConfig, EvalMetricKey, EvalMetricSpec } from "../../../shared/types";
import { GATE_METRIC_KEYS } from "../../../shared/eval-gate.ts";
import { assumptionPreset, DEFAULT_RECORD_METRICS, errorReason, METRIC_INFO, metricLabel, pct, scoreState, skippedReason } from "./model";
import type { EvalRunDetail, EvalSet, EvalStatus, MetricResult } from "./types";
import { t } from "@/lib/i18n";
import { useDialogGuard } from "@/components/useDialogGuard";

/** 发布门槛表的 6 个确定性指标：期望写在用例的 gate 里，默认通过线 1 */
const GATE_KEY_SET: ReadonlySet<string> = new Set<string>(GATE_METRIC_KEYS);
const BUILTIN: Exclude<EvalMetricKey, "custom">[] = ["answer_relevancy", "task_completion", "correctness", "faithfulness", "hallucination", "tool_correctness", "ui_choice", "card_grounding", "metric_consistency", "expected_metrics", "expected_action", "asked_first", "sources_cited", "no_fabrication", "build_entry", "write_gate", "reply_language"];

/** 加载失败：原地写出原因 + 「重试」（spec §14.2）。不能停在「正在加载…」或显示空状态——那会让人以为真的没有数据 */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
      <span className="min-w-0 flex-1">{t("加载失败：{error}", { error: message })}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("重试")}
      </Button>
    </div>
  );
}

/** 评估不可用（没有模型连接）：说明原因；所有者直接去添加模型连接，其他人请所有者添加 */
export function EvalUnavailable({ status }: { status: EvalStatus }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-warn-border bg-warn-surface px-4 py-3">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn-fg" />
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{t("还不能检查质量：还没有模型连接")}</p>
        {/* 一致性审查附录 A-26：只说能做什么、差什么，不解释「评判模型」这个概念 */}
        <p className="m-0 text-caption text-ink-2">
          {status.isOwner ? t("添加模型连接后，就能给回答打分、看质量趋势。") : t("请工作空间所有者添加模型连接后再来看。")}
        </p>
      </div>
      {status.isOwner && (
        <Button size="sm" onClick={() => go({ name: "settings", tab: "models" })}>
          {t("去添加模型连接")}
        </Button>
      )}
    </div>
  );
}

/** 指标选择：内置指标勾选、阈值、可加多个自定义标准 */
/** 只在评估集里才有「期望」的指标：自动评估评的是真实运行，没有期望输出 / 工具 / 界面，选了也永远不出分 */
export const EXPECTATION_METRICS: ReadonlySet<EvalMetricKey> = new Set<EvalMetricKey>(["correctness", "tool_correctness", "ui_choice", ...GATE_METRIC_KEYS]);

/** live：给自动评估用（真实运行），需要期望的指标不能新选，已选的写明不会出分 */
export function MetricsPicker({ value, onChange, disabled = false, live = false }: { value: EvalMetricSpec[]; onChange: (v: EvalMetricSpec[]) => void; disabled?: boolean; live?: boolean }) {
  const byKey = new Map(value.filter((m) => m.key !== "custom").map((m) => [m.key, m]));
  const customs = value.filter((m) => m.key === "custom");
  const toggle = (key: Exclude<EvalMetricKey, "custom">, on: boolean) =>
    // 指标口径一致默认通过线 0.9（设计 §4.6：口径不一致的数字一个都不该有）
    onChange(on ? [...value, { id: key, key, threshold: key === "metric_consistency" ? 0.9 : key === "expected_metrics" || key === "expected_action" || GATE_KEY_SET.has(key) ? 1 : 0.5 }] : value.filter((m) => m.key !== key));
  const setThreshold = (id: string, th: number) => onChange(value.map((m) => (m.id === id ? { ...m, threshold: Math.max(0, Math.min(1, th)) } : m)));
  const setCustom = (id: string, patch: Partial<EvalMetricSpec>) => onChange(value.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label={t("评估指标")} className="m-0 flex list-none flex-col gap-1 p-0">
        {BUILTIN.map((key) => {
          const m = byKey.get(key);
          const setOnly = live && EXPECTATION_METRICS.has(key);
          return (
            <li key={key} className="flex items-start gap-2.5 rounded-md px-1 py-1.5">
              <Checkbox id={`metric-${key}`} checked={!!m} disabled={disabled || (setOnly && !m)} onCheckedChange={(v) => toggle(key, !!v)} className="mt-0.5" />
              <label htmlFor={`metric-${key}`} className="min-w-0 flex-1 cursor-pointer">
                <span className="block text-ui text-ink">
                  {METRIC_INFO[key].label}
                  {METRIC_INFO[key].needs && <span className="ml-1.5 text-caption text-ink-3">{METRIC_INFO[key].needs}</span>}
                </span>
                <span className="block text-caption text-ink-3">{METRIC_INFO[key].help}</span>
                {setOnly && <span className="block text-caption text-warn-fg">{t("真实运行没有期望可比，这个指标只用于评估集")}</span>}
              </label>
              {m && <ThresholdInput disabled={disabled} value={m.threshold} onChange={(v) => setThreshold(m.id, v)} label={t("{metric} 的通过线", { metric: METRIC_INFO[key].label })} />}
            </li>
          );
        })}
      </ul>
      {customs.map((m) => (
        // 预置标准（写明假设）：名称与标准是固定的，只能调通过线或删掉
        m.id === assumptionPreset().id ? (
          <div key={m.id} className="flex items-start gap-2 rounded-md border border-border-soft p-2.5">
            <span className="min-w-0 flex-1">
              <span className="block text-ui text-ink">{metricLabel(m)}</span>
              <span className="block text-caption text-ink-3">{t("预置标准：没人回答提问时，最终回复是否列出了做的假设和依据")}</span>
            </span>
            <ThresholdInput disabled={disabled} value={m.threshold} onChange={(v) => setThreshold(m.id, v)} label={t("{metric} 的通过线", { metric: metricLabel(m) })} />
            <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={t("删除这个自定义指标")} onClick={() => onChange(value.filter((x) => x.id !== m.id))}>
              <X />
            </Button>
          </div>
        ) : (
        <div key={m.id} className="flex flex-col gap-1.5 rounded-md border border-border-soft p-2.5">
          <div className="flex items-center gap-2">
            <Input disabled={disabled} aria-label={t("自定义指标名称")} value={m.name ?? ""} maxLength={80} placeholder={t("名称，例如：语气专业")} onChange={(e) => setCustom(m.id, { name: e.target.value })} className="min-w-0 flex-1" />
            <ThresholdInput disabled={disabled} value={m.threshold} onChange={(v) => setThreshold(m.id, v)} label={t("{metric} 的通过线", { metric: m.name || METRIC_INFO.custom.label })} />
            <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={t("删除这个自定义指标")} onClick={() => onChange(value.filter((x) => x.id !== m.id))}>
              <X />
            </Button>
          </div>
          <Textarea disabled={disabled} aria-label={t("评判标准")} rows={2} maxLength={4000} value={m.criteria ?? ""} placeholder={t("评判标准，例如：回答使用敬语，不承诺具体的赔偿金额")} onChange={(e) => setCustom(m.id, { criteria: e.target.value })} />
        </div>
        )
      ))}
      <div className="flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange([...value, { id: `custom_${Date.now().toString(36)}`, key: "custom", threshold: 0.5, name: "", criteria: "" }])}>
          <Plus />
          {t("添加自定义指标")}
        </Button>
        {!value.some((m) => m.id === assumptionPreset().id) && (
          <Button variant="ghost" size="sm" disabled={disabled} title={t("预置标准：没人回答提问时，最终回复是否列出了做的假设和依据")} onClick={() => onChange([...value, assumptionPreset()])}>
            <Plus />
            {t("添加预置标准：写明假设")}
          </Button>
        )}
      </div>
    </div>
  );
}

function ThresholdInput({ value, onChange, label, disabled = false }: { value: number; onChange: (v: number) => void; label: string; disabled?: boolean }) {
  return (
    <label className="flex shrink-0 items-center gap-1 text-caption text-ink-3" title={t("分数达到这个值算通过（0–1，默认 0.5）")}>
      {t("通过线")}
      <Input
        aria-label={label}
        type="number"
        min={0}
        max={1}
        step={0.05}
        disabled={disabled}
        value={value}
        // 清空或输入非数字时不改（否则会变成 0，所有分数都算通过）
        onChange={(e) => e.target.value.trim() !== "" && !Number.isNaN(Number(e.target.value)) && onChange(Number(e.target.value))}
        className="h-7 w-16 px-1.5 text-caption"
      />
    </label>
  );
}

export const metricsValid = (ms: EvalMetricSpec[]) => ms.length > 0 && ms.every((m) => m.key !== "custom" || (m.name?.trim() && m.criteria?.trim()));

const RANGES = [
  { value: "1", label: t("最近 24 小时") },
  { value: "7", label: t("最近 7 天") },
  { value: "30", label: t("最近 30 天") },
] as const;

/**
 * 发起评估：records（评估这个 Agent 最近的真实运行记录，或指定的那一次）/ dataset（评估集重跑）。
 * 发起后跳到评估任务详情。
 */
export function StartEvalDialog({
  agents,
  sets,
  initial,
  onClose,
}: {
  agents: { id: string; name: string; data?: Partial<AgentConfig> }[];
  sets: { id: string; name: string; cases: number }[];
  initial: { kind: "records" | "dataset"; agentId?: string; setId?: string; runIds?: string[] };
  onClose: () => void;
}) {
  const [kind, setKind] = useState(initial.kind);
  const [agentId, setAgentId] = useState(initial.agentId ?? agents[0]?.id ?? "");
  const [setId, setSetId] = useState(initial.setId ?? sets[0]?.id ?? "");
  const [range, setRange] = useState<string>("7");
  const [limit, setLimit] = useState(30);
  const [metrics, setMetrics] = useState<EvalMetricSpec[]>(DEFAULT_RECORD_METRICS);
  const [useDefault, setUseDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const single = !!initial.runIds?.length;
  const ready = !!agentId && (kind === "records" || !!setId) && (useDefault || metricsValid(metrics));
  const submit = async () => {
    setBusy(true);
    try {
      const since = Date.now() - Number(range) * 86_400_000;
      const r = await post<{ id: string }>("/evals/runs", {
        kind,
        agentId,
        ...(kind === "dataset" ? { setId } : single ? { runIds: initial.runIds } : { since, limit }),
        ...(useDefault ? {} : { metrics }),
      });
      onClose();
      go({ name: "evalRun", runId: r.id });
    } catch (e) {
      toast.error(t("没能发起评估：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: false, onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{single ? t("评估这次回答") : t("开始评估")}</DialogTitle>
          <DialogDescription>
            {kind === "records"
              ? t("直接用真实的运行记录（用户输入、回答、调用的工具与返回）打分，不重新运行 Agent。有这个 Agent 的管理权限时评估它的全部运行（看不到的会话只显示分数），否则只评估你看得到的会话。")
              : t("让 Agent 逐条重新回答评估集里的用例，再打分；可以和上一次比较，确认改动没有让效果变差。会产生 Agent 和评判模型的调用费用。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex min-w-0 flex-col gap-4">
            {!single && (
              <Segmented
                aria-label={t("评估什么")}
                value={kind}
                onChange={setKind}
                options={[
                  { value: "records", label: t("运行记录") },
                  { value: "dataset", label: t("评估集") },
                ]}
              />
            )}
            {!single && (
              <label className="flex flex-col gap-1.5">
                <span className="text-caption font-medium text-ink-2">{t("Agent")}</span>
                <AgentCombobox agents={agents} value={agentId} onChange={setAgentId} label={t("Agent")} placeholder={t("选择 Agent…")} className="block w-full sm:w-80" />
              </label>
            )}
            {kind === "records" && !single && (
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("时间范围")}</span>
                  <Select value={range} onValueChange={setRange}>
                    <SelectTrigger aria-label={t("时间范围")} className="w-44">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RANGES.map((r) => (
                        <SelectItem key={r.value} value={r.value}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("最多评估几条（最新的在前）")}</span>
                  <Input type="number" min={1} max={200} value={limit} onChange={(e) => setLimit(Math.max(1, Math.min(200, Number(e.target.value) || 1)))} className="w-28" />
                </label>
              </div>
            )}
            {kind === "dataset" &&
              (sets.length ? (
                <label className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("评估集")}</span>
                  <span className="block w-full sm:w-80">
                    <Combobox label={t("评估集")} placeholder={t("选择评估集…")} value={setId} onChange={setSetId} options={sets.map((s) => ({ value: s.id, label: s.name, description: t("{n} 条用例", { n: s.cases }) }))} />
                  </span>
                </label>
              ) : (
                <p className="m-0 text-ui text-ink-3">{t("还没有评估集：在「评估集」页新建，或从运行记录里「加入评估集」。")}</p>
              ))}
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-ui text-ink-2">
                <Checkbox checked={useDefault} onCheckedChange={(v) => setUseDefault(!!v)} />
                {kind === "records" ? t("用默认指标（回答相关性、任务完成度）") : t("按评估集的内容自动选指标（有期望输出时比对正确性，有期望界面时评界面选择）")}
              </label>
              {!useDefault && <MetricsPicker value={metrics} onChange={setMetrics} />}
            </div>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={!ready || busy} onClick={() => void submit()}>
            {busy ? t("正在发起…") : t("开始评估")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 加入评估集时期望输出的默认值（K-16）：沿用已有的期望输出；评估通过的回答可以预填并说明来源；
 * 没通过或不知道好坏的不预填——错答案当标准会让「正确性」奖励错误、惩罚修好的回答。
 */
export function addToSetDefaults({ answer, passed, expected }: { answer: string; passed: boolean | null; expected?: string }): { initial: string; hint: string; offerAnswer: boolean } {
  if (expected?.trim()) return { initial: expected, hint: t("已填入这条用例原来的期望输出。"), offerAnswer: false };
  if (passed === true && answer) return { initial: answer, hint: t("已填入这次的回答（这次评估通过），可以改成更准确的答案。"), offerAnswer: false };
  return {
    initial: "",
    hint: passed === false ? t("这次回答没有通过评估，不要用它当标准。写下正确的回答；留空则只用不需要期望输出的指标打分。") : t("写下正确的回答；留空则只用不需要期望输出的指标打分。"),
    offerAnswer: !!answer,
  };
}

/** 加入评估集：选评估集（或新建）；期望输出按 addToSetDefaults 给默认值，这次的回答在旁边只读可查 */
export function AddToSetDialog({ source, answer, passed, expected: existing, onClose }: { source: { resultId: string } | { runId: string }; answer: string; passed: boolean | null; expected?: string; onClose: () => void }) {
  const defaults = addToSetDefaults({ answer, passed, expected: existing });
  const [sets, setSets] = useState<{ id: string; name: string }[] | null>(null);
  const [setId, setSetId] = useState("");
  const [newName, setNewName] = useState("");
  const [expected, setExpected] = useState(defaults.initial);
  const [busy, setBusy] = useState(false);
  // 新建评估集成功、但追加失败时：重试用刚建的，不重复建
  const [created, setCreated] = useState<string | null>(null);
  useEffect(() => {
    api<{ items: { id: string; name: string; permission: string }[] }>("/assets?kind=evalset&flat=1&limit=100")
      .then((p) => {
        const editable = p.items.filter((s) => s.permission !== "view");
        setSets(editable);
        setSetId(editable[0]?.id ?? "__new__");
      })
      .catch(() => setSets([]));
  }, []);
  const submit = async () => {
    setBusy(true);
    try {
      let target = setId;
      if (target === "__new__") {
        target = created ?? (await post<{ id: string }>("/evals/sets", { name: newName.trim() })).id;
        setCreated(target);
      }
      if ("resultId" in source) await post(`/evals/results/${source.resultId}/to-set`, { setId: target, expectedOutput: expected });
      else await post(`/evals/sets/${target}/cases`, { fromRunId: source.runId, expectedOutput: expected });
      toast.success(t("已加入评估集"), { action: { label: t("查看"), onClick: () => go({ name: "evalSet", setId: target }) } });
      onClose();
    } catch (e) {
      toast.error(t("加入失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: expected !== defaults.initial || !!newName.trim(), onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("加入评估集")}</DialogTitle>
          <DialogDescription>{t("这次的输入会成为一条回归用例。改好 Agent 之后重跑评估集，就能确认这个问题已经解决、且没有影响别的。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">{t("评估集")}</span>
              <Combobox
                label={t("评估集")}
                placeholder={sets ? t("选择评估集…") : t("正在加载…")}
                value={setId}
                onChange={setSetId}
                disabled={!sets}
                options={[{ value: "__new__", label: t("新建评估集…") }, ...(sets ?? []).map((s) => ({ value: s.id, label: s.name }))]}
              />
            </label>
            {setId === "__new__" && (
              <>
                <Input aria-label={t("新评估集的名字")} placeholder={t("新评估集的名字")} value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} />
                <p className="m-0 text-caption text-ink-3">{t("新评估集默认工作空间成员都可以查看（用例里有这段对话的输入与期望输出）；建好后可以在评估集页改分享范围。")}</p>
              </>
            )}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline gap-2">
                <label htmlFor="eval-add-expected" className="flex-1 text-caption font-medium text-ink-2">
                  {t("期望输出")}
                </label>
                {defaults.offerAnswer && expected !== answer && (
                  <Button type="button" variant="link" size="sm" className="h-auto p-0 text-caption" onClick={() => setExpected(answer)}>
                    {t("用这次的回答")}
                  </Button>
                )}
              </div>
              <Textarea id="eval-add-expected" autoFocus={!defaults.initial} rows={5} maxLength={20_000} value={expected} placeholder={t("写下正确的回答（可选）")} onChange={(e) => setExpected(e.target.value)} />
              <span className={cn("text-caption", passed === false && !defaults.initial ? "text-warn-fg" : "text-ink-3")}>{defaults.hint}</span>
            </div>
            {answer && (
              <details className="rounded-md border border-border-soft bg-surface-2 px-3 py-2">
                <summary className="cursor-pointer text-caption font-medium text-ink-2">{t("这次的回答")}</summary>
                <p className="m-0 mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-ui text-ink-2 [overflow-wrap:anywhere]">{answer}</p>
              </details>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !setId || (setId === "__new__" && !newName.trim())} onClick={() => void submit()}>
            {busy ? t("加入中…") : t("加入")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const TONE_CLASS: Record<CompareTone, string> = { improved: "text-ok-fg", regressed: "text-err-fg", unchanged: "text-ink-3" };
const TONE_MARK: Record<CompareTone, string> = { improved: "▲", regressed: "▼", unchanged: "" };

/** 一条用例与之前的分数对比（K-18）：「加入时 0.20 → 0.85 ▲」 */
export function CompareChip({ label, c, at }: { label: string; c: ScoreCompare; at?: number }) {
  const how = c.metrics.length ? t("按{metrics}的平均分比较", { metrics: c.metrics.map((id) => metricLabel({ key: id, name: id })).join("、") }) : t("两次的指标不同，按各自的平均分比较");
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1 text-caption tabular-nums", TONE_CLASS[c.tone])} title={at ? `${formatFullTime(at)} · ${how}` : how}>
      {`${label} ${c.before.toFixed(2)} → ${c.after.toFixed(2)}`}
      {TONE_MARK[c.tone] && <span aria-hidden>{TONE_MARK[c.tone]}</span>}
    </span>
  );
}

/** 评估集回归的汇总：与加入时、与上一次相比，改善 / 退步 / 持平各几条 */
export function ComparisonSummary({ comparison }: { comparison: { baseline: ToneTally | null; previous: ToneTally | null } | null | undefined }) {
  const rows = [
    { label: t("与加入评估集时相比"), v: comparison?.baseline },
    { label: t("与上一次相比"), v: comparison?.previous },
  ].filter((r): r is { label: string; v: ToneTally } => !!r.v && r.v.n > 0);
  if (!rows.length) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <span className="text-caption text-ink-3">{t("逐条对比")}</span>
      {rows.map((r) => (
        <p key={r.label} className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-ui tabular-nums">
          <span className="min-w-36 text-ink-2">{r.label}</span>
          <span className="text-ok-fg">{t("改善 {n}", { n: r.v.improved })}</span>
          <span className="text-err-fg">{t("退步 {n}", { n: r.v.regressed })}</span>
          <span className="text-ink-3">{t("持平 {n}", { n: r.v.unchanged })}</span>
        </p>
      ))}
    </div>
  );
}

/** 一个指标结果的小标签：通过 / 未通过 / 不适用 / 出错，悬停看理由 */
export function ScoreChip({ m }: { m: MetricResult }) {
  const state = scoreState(m);
  const title = state === "skipped" ? skippedReason(m) : state === "error" ? errorReason(m) : m.reason;
  return (
    <Badge variant={state === "pass" ? "ok" : state === "fail" ? "err" : state === "error" ? "warn" : "neutral"} title={title || undefined} className="gap-1 tabular-nums">
      <span>{metricLabel(m)}</span>
      <span className="font-semibold">{state === "skipped" ? t("不适用") : state === "error" ? t("出错") : (m.score ?? 0).toFixed(2)}</span>
    </Badge>
  );
}

/** 通过率大字 + 与上一次的升降 */
export function PassRate({ value, before, className }: { value: number | null | undefined; before?: number | null; className?: string }) {
  const d = before === undefined ? null : before === null || value === null || value === undefined ? null : Math.round((value - before) * 100);
  return (
    <span className={cn("inline-flex items-baseline gap-1.5", className)}>
      <span className="font-serif text-title-sm font-semibold tabular-nums text-ink">{pct(value)}</span>
      {d !== null && (
        <span className={cn("text-caption tabular-nums", d > 0 ? "text-ok-fg" : d < 0 ? "text-err-fg" : "text-ink-3")} title={t("与上一次相比（百分点）")}>
          {Math.abs(d) < 1 ? t("持平") : `${d > 0 ? "▲" : "▼"} ${Math.abs(d)}`}
        </span>
      )}
    </span>
  );
}

export type { EvalRunDetail, EvalSet };
