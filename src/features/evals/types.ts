/** 评估接口的返回（与 server/evals/service.ts 对应） */
import type { EvalMetricKey, EvalMetricSpec } from "../../../shared/types";
import type { KumiModelOption } from "../../../shared/billing/models.ts";
import type { CaseBaseline, ScoreCompare, ToneTally } from "../../../shared/eval-compare";

export type JudgeConfig = { providerId: string; model: string };
export type EvalStatus = { available: boolean; judge: (JudgeConfig & { name: string; auto?: boolean }) | null; providers: { id: string; name: string; model: string; models?: KumiModelOption[] }[]; isOwner: boolean; caseTimeoutMinutes: number };
export type MetricFacts = { expected?: string[]; actual?: string[]; precision?: number; recall?: number; verified?: number; checked?: number; consistent?: number; labeled?: number; matched?: number; wanted?: number; gate?: Record<string, unknown> };
export type MetricResult = { id: string; key: EvalMetricKey; name: string; threshold: number; score?: number; success?: boolean; reason?: string; skipped?: string[]; error?: string; facts?: MetricFacts };
export type EvalRunSummary = { passRate: number | null; metrics: Record<string, { name: string; key: string; avg: number | null; passRate: number | null; n: number }>; errors?: number; timeouts?: number };
export type EvalRun = {
  id: string;
  kind: "records" | "dataset" | "auto";
  agentId: string;
  agentName: string;
  setId: string | null;
  day: string | null;
  config: { metrics: EvalMetricSpec[]; judge: JudgeConfig; setName?: string };
  status: "running" | "completed" | "cancelled" | "failed";
  total: number;
  done: number;
  passed: number;
  failed: number;
  summary: EvalRunSummary;
  createdBy: string;
  createdAt: number;
  finishedAt: number | null;
  previous?: { id: string; createdAt: number; summary: EvalRunSummary } | null;
  comparison?: { baseline: ToneTally | null; previous: ToneTally | null } | null;
};
export type EvalResult = {
  id: string;
  status: "pending" | "running" | "done" | "error" | "cancelled";
  caseId: string | null;
  index?: number;
  sourceRunId: string | null;
  sessionId: string | null;
  input: string;
  actualOutput: string;
  expectedOutput: string;
  toolsCalled: { name: string }[];
  /** 期望界面（评估集用例） */
  expectedUi?: string[];
  /** 实际出的界面 */
  ui?: { signals: string[] } | null;
  scores: MetricResult[];
  passed: boolean | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  hidden: boolean;
  inputHidden: boolean;
  vsBaseline?: (ScoreCompare & { at: number }) | null;
  vsPrevious?: ScoreCompare | null;
};
export type EvalRunDetail = EvalRun & { results: EvalResult[] };
export type AgentQuality = {
  agentId: string;
  agentName: string;
  evaluated: number;
  passRate: number | null;
  metrics: Record<string, { name: string; avg: number | null; n: number }>;
  daily?: { day: string; n: number; passRate: number | null }[];
  /** 评估集回归：单独统计，不算进真实运行的质量（K-44） */
  regression?: { evaluated: number; passRate: number | null };
  /** 卡片数字有出处的比例（真实运行，按天）；没有带数字的卡片时为 null */
  cardGrounding?: { rate: number; verified: number; checked: number; daily: { day: string; rate: number; verified: number; checked: number }[] } | null;
  /** 指标口径一致的比例（真实运行，按天）；没有标了本体指标名的数字时为 null */
  metricConsistency?: { rate: number; consistent: number; labeled: number; daily: { day: string; rate: number; consistent: number; labeled: number }[] } | null;
  low?: EvalResult[];
  policy: { enabled: boolean; samplePercent: number };
};
/** defaultSetId：这个 Agent 的默认评估集（新建时起草生成的用例写在这里）；没有时 null */
export type EvalPolicy = { agentId: string; enabled: boolean; samplePercent: number; metrics: EvalMetricSpec[]; judge: Partial<JudgeConfig>; defaultSetId?: string | null };
export type EvalSetCase = { id: string; input: string; expectedOutput?: string; context?: string[]; expectedTools?: string[]; expectedUi?: string[]; tags?: string[]; sourceRunId?: string; baseline?: CaseBaseline; /** 本体基准题：团队确认答对过（T 可信与可控） */ verified?: { by: string; at: number } };
export type GoldenSet = { id: string; name: string; description: string; cases: number };
export type EvalSet = { id: string; name: string; permission: string; data: { cases: EvalSetCase[]; description?: string } };
