import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, put } from "@/api";
import { go } from "@/app/useRoute";
import { SwitchRow } from "@/components/FormRow";
import { FormActions } from "@/components/FormActions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { EvalMetricSpec } from "../../../shared/types";
import { pct } from "./model";
import { EvalUnavailable, LoadFailed, MetricsPicker, StartEvalDialog, metricsValid } from "./parts";
import type { AgentQuality, EvalPolicy, EvalSet, EvalStatus } from "./types";
import { DRAFT_CASE_TAG } from "../../../shared/agent-draft.ts";
import { t } from "@/lib/i18n";

/**
 * Agent 编辑页的「质量评估」（docs/superpowers/specs/2026-10-07-agent-eval-design.md §6）：自动评估开关、抽样比例、指标；
 * 最近 30 天的通过率。单独保存（不进 Agent 的配置与版本）。
 */
export function AgentEvalSection({ agentId, agentName = "", readOnly, embedded = false }: { agentId: string; agentName?: string; readOnly: boolean; /** 就在「Kumi 助手 → 质量」里展开：不再给「查看质量详情」链接 */ embedded?: boolean }) {
  const [status, setStatus] = useState<EvalStatus | null>(null);
  const [policy, setPolicy] = useState<EvalPolicy | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [quality, setQuality] = useState<AgentQuality | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (agentId === "new") return;
    let live = true;
    setLoadError("");
    // 状态与策略缺一不可：任何一个失败都原地报错 + 重试（以前状态失败时一直停在「正在加载…」）；质量数据可有可无
    Promise.all([api<EvalStatus>("/evals/status"), api<EvalPolicy>(`/evals/agents/${encodeURIComponent(agentId)}/policy`)])
      .then(([s, p]) => {
        if (!live) return;
        setStatus(s);
        setPolicy(p);
        setSaved(JSON.stringify(p));
      })
      .catch((e) => live && setLoadError((e as Error).message));
    api<AgentQuality>(`/evals/agents/${encodeURIComponent(agentId)}/quality?days=30`)
      .then((q) => live && setQuality(q))
      .catch(() => live && setQuality(null));
    return () => {
      live = false;
    };
  }, [agentId, attempt]);
  if (agentId === "new") return <p className="m-0 text-ui text-ink-3">{t("保存 Agent 之后可以设置自动评估。")}</p>;
  if (loadError) return <LoadFailed message={loadError} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!policy || !status) return <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>;
  const dirty = JSON.stringify(policy) !== saved;
  const set = (patch: Partial<EvalPolicy>) => setPolicy({ ...policy, ...patch });
  const save = async () => {
    setBusy(true);
    try {
      const p = await put<EvalPolicy>(`/evals/agents/${encodeURIComponent(agentId)}/policy`, { enabled: policy.enabled, samplePercent: policy.samplePercent, metrics: policy.metrics });
      setPolicy(p);
      setSaved(JSON.stringify(p));
      toast.success(t("自动评估设置已保存"));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      {!status.available && <EvalUnavailable status={status} />}
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-ui text-ink-2">
        {quality && quality.evaluated > 0 ? t("最近 30 天评估 {n} 条，通过率 {rate}。", { n: quality.evaluated, rate: pct(quality.passRate) }) : t("最近 30 天还没有评估。")}
        {!embedded && (
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => go({ name: "settings", tab: "assistant", quality: { tab: "overview", agentId } })}>
            {t("查看质量详情")}
          </Button>
        )}
      </p>
      {policy.defaultSetId && <DefaultSetLine setId={policy.defaultSetId} agentId={agentId} agentName={agentName} canRun={!readOnly && status.available} />}
      <SwitchRow
        title={t("自动评估")}
        description={
          status.judge
            ? t("每次运行结束后按抽样比例，用评判模型「{judge}」打分，每次打分都会产生模型调用费用。只评成员在会话里发起的运行，应用与公开链接发起的不评。低分的记录可以直接加入评估集。", { judge: status.judge.name })
            : t("每次运行结束后按抽样比例自动打分，每次打分都会产生模型调用费用。只评成员在会话里发起的运行，应用与公开链接发起的不评。低分的记录可以直接加入评估集。")
        }
      >
        <Switch checked={policy.enabled} disabled={readOnly || !status.available} onCheckedChange={(v) => set({ enabled: v })} aria-label={t("自动评估")} />
      </SwitchRow>
      {readOnly && <p className="m-0 -mt-2 text-caption text-ink-3">{t("需要能编辑这个 Agent 才能改")}</p>}
      {policy.enabled && (
        <div className="flex flex-col gap-3 pl-1">
          <label className="flex items-center gap-2 text-ui text-ink-2">
            {t("抽样比例")}
            <Input
              title={t("例如 20% ≈ 每 5 次运行评 1 次")}
              type="number"
              min={1}
              max={100}
              disabled={readOnly}
              value={policy.samplePercent}
              onChange={(e) => set({ samplePercent: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })}
              className="w-20"
              aria-label={t("抽样比例（%）")}
            />
            %
          </label>
          <MetricsPicker live disabled={readOnly} value={policy.metrics} onChange={(metrics: EvalMetricSpec[]) => set({ metrics })} />
        </div>
      )}
      {!readOnly && (
        // 这一节不进 Agent 的配置与版本，页头的「保存 / 发布」不会带上它：写在按钮旁边（设置清晰度走查 A-12）
        <FormActions
          hint={
            policy.enabled && !metricsValid(policy.metrics)
              ? t("至少选一个指标；自定义指标要填名称和评判标准。")
              : t("这一节单独保存，不随页头的「保存」一起保存。")
          }
        >
          <Button variant="secondary" disabled={!dirty || busy || (policy.enabled && !metricsValid(policy.metrics))} onClick={() => void save()}>
            {busy ? t("保存中…") : t("保存自动评估设置")}
          </Button>
        </FormActions>
      )}
    </div>
  );
}

/**
 * 这个 Agent 的默认评估集（新建时起草生成的用例写在这里，2026-10-10）：名字、条数、「起草生成，可修改」，打开评估集、一键评估。
 * 看不到这份评估集（被移进别人的私有目录）时不显示。
 */
function DefaultSetLine({ setId, agentId, agentName, canRun }: { setId: string; agentId: string; agentName: string; canRun: boolean }) {
  const [set, setSet] = useState<EvalSet | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let live = true;
    api<EvalSet>(`/evals/sets/${encodeURIComponent(setId)}`).then(
      (s) => live && setSet(s),
      () => live && setSet(null),
    );
    return () => {
      live = false;
    };
  }, [setId]);
  if (!set) return null;
  const cases = set.data.cases ?? [];
  const drafted = cases.filter((c) => c.tags?.includes(DRAFT_CASE_TAG)).length;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-ui" data-default-eval-set>
      <span className="min-w-0 text-ink">{t("默认评估集：{name} · {n} 条", { name: set.name, n: cases.length })}</span>
      {drafted > 0 && <span className="text-caption text-ink-3">{t("其中 {n} 条起草生成，可修改", { n: drafted })}</span>}
      <span className="flex-1" />
      <Button variant="link" size="sm" onClick={() => go({ name: "evalSet", setId: set.id })}>
        {t("查看与修改")}
      </Button>
      {canRun && cases.length > 0 && (
        <Button size="sm" variant="secondary" onClick={() => setRunning(true)}>
          {t("用它评估")}
        </Button>
      )}
      {running && <StartEvalDialog agents={[{ id: agentId, name: agentName || t("这个 Agent") }]} sets={[{ id: set.id, name: set.name, cases: cases.length }]} initial={{ kind: "dataset", agentId, setId: set.id }} onClose={() => setRunning(false)} />}
    </div>
  );
}
