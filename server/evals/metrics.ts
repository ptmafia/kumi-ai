// 评估指标（docs/superpowers/specs/2026-10-07-agent-eval-design.md §4）：哪些指标、需要什么字段、怎么构造 deepeval 指标、结果怎么整理。
import { deepeval } from "./deepeval";

export const METRIC_KEYS = ["answer_relevancy", "task_completion", "correctness", "faithfulness", "hallucination", "tool_correctness", "custom"] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export type MetricSpec = { id: string; key: MetricKey; threshold: number; name?: string; criteria?: string };
export type MetricResult = {
  id: string;
  key: MetricKey;
  name: string;
  threshold: number;
  score?: number;
  success?: boolean;
  reason?: string;
  /** 不适用：缺这些字段 */
  skipped?: string[];
  error?: string;
};

/** 一次被评估的回答（来自运行记录或评估集重跑） */
export type EvalCase = {
  input: string;
  actualOutput: string;
  expectedOutput?: string;
  context?: string[];
  retrievalContext?: string[];
  toolsCalled?: { name: string; input?: Record<string, unknown> }[];
  expectedTools?: string[];
};

const REQUIRES: Record<MetricKey, (keyof EvalCase)[]> = {
  answer_relevancy: ["input", "actualOutput"],
  task_completion: ["input", "actualOutput"],
  correctness: ["actualOutput", "expectedOutput"],
  faithfulness: ["actualOutput", "retrievalContext"],
  hallucination: ["actualOutput", "context"],
  tool_correctness: ["expectedTools"],
  custom: ["input", "actualOutput"],
};

const CORRECTNESS_CRITERIA =
  "Determine whether the actual output is factually and semantically consistent with the expected output. Wording may differ; penalize missing key facts, contradictions, and extra claims that conflict with the expected output.";

export const DEFAULT_METRICS: MetricSpec[] = [
  { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
  { id: "task_completion", key: "task_completion", threshold: 0.5 },
];

const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
export const missingFields = (key: MetricKey, c: EvalCase): string[] => REQUIRES[key].filter((f) => empty(c[f]));

async function buildMetric(spec: MetricSpec, judge: unknown) {
  const { metrics: M, testCase } = await deepeval();
  // 不要进度动画与详细输出：服务端日志是 JSON，进度条会写进 stderr
  const common = { threshold: spec.threshold, model: judge, asyncMode: false, showIndicator: false, verboseMode: false } as any;
  const P = testCase.SingleTurnParams;
  switch (spec.key) {
    case "answer_relevancy":
      return new M.AnswerRelevancyMetric(common);
    case "task_completion":
      return new M.TaskCompletionMetric(common);
    case "correctness":
      return new M.GEval({ ...common, name: "Correctness", criteria: CORRECTNESS_CRITERIA, evaluationParams: [P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT] });
    case "faithfulness":
      return new M.FaithfulnessMetric(common);
    case "hallucination":
      return new M.HallucinationMetric(common);
    case "tool_correctness":
      return new M.ToolCorrectnessMetric(common);
    case "custom":
      return new M.GEval({ ...common, name: (spec.name || "Custom").slice(0, 80), criteria: (spec.criteria || "").slice(0, 4000), evaluationParams: [P.INPUT, P.ACTUAL_OUTPUT] });
  }
}

async function testCaseOf(c: EvalCase) {
  const { testCase } = await deepeval();
  const tool = (t: { name: string; input?: Record<string, unknown> }) => new testCase.ToolCall({ name: t.name, ...(t.input ? { inputParameters: t.input } : {}) } as any);
  return new testCase.LLMTestCase({
    input: c.input,
    actualOutput: c.actualOutput,
    ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
    ...(c.context?.length ? { context: c.context } : {}),
    ...(c.retrievalContext?.length ? { retrievalContext: c.retrievalContext } : {}),
    toolsCalled: (c.toolsCalled ?? []).map(tool),
    ...(c.expectedTools?.length ? { expectedTools: c.expectedTools.map((name) => tool({ name })) } : {}),
  } as any);
}

/** 逐个指标打分：缺字段的记不适用；单个指标出错（评判模型不可用、回复不合格式）不影响其他指标 */
export async function scoreCase(c: EvalCase, specs: MetricSpec[], judge: unknown): Promise<MetricResult[]> {
  const tc = await testCaseOf(c);
  const out: MetricResult[] = [];
  for (const spec of specs) {
    const base: MetricResult = { id: spec.id, key: spec.key, name: spec.key === "custom" ? spec.name || "Custom" : spec.key, threshold: spec.threshold };
    const missing = missingFields(spec.key, c);
    if (missing.length) {
      out.push({ ...base, skipped: missing });
      continue;
    }
    try {
      const metric: any = await buildMetric(spec, judge);
      await metric.measure(tc);
      const score = Math.max(0, Math.min(1, Number(metric.score ?? 0)));
      out.push({ ...base, score, success: score >= spec.threshold, reason: String(metric.reason ?? "").slice(0, 4000) });
    } catch (e) {
      out.push({ ...base, error: String((e as Error).message ?? e).slice(0, 500) });
    }
  }
  return out;
}

/** 一条是否通过：所有适用的指标都通过、没有出错；一个适用指标都没有时不算通过 */
export function casePassed(results: MetricResult[]): boolean {
  const applicable = results.filter((r) => !r.skipped);
  return applicable.length > 0 && applicable.every((r) => !r.error && r.success === true);
}
