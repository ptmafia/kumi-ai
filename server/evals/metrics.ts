// 评估指标（docs/superpowers/specs/2026-10-07-agent-eval-design.md §4）：哪些指标、需要什么字段、怎么构造 deepeval 指标、结果怎么整理。
import { deepeval } from "./deepeval";
import { gateApplies, gateMetric, type GateExpect, type GateMetricKey, type GateTrace } from "../../shared/eval-gate.ts";
import { cardGrounding, expectedActionScore, expectedMetricsScore, metricConsistency, uiChoice, type ActionFacts, type ExpectedActionSpec, type ExpectedMetric, type UiObserved } from "../../shared/eval-ui.ts";

export const METRIC_KEYS = ["answer_relevancy", "task_completion", "correctness", "faithfulness", "hallucination", "tool_correctness", "ui_choice", "card_grounding", "metric_consistency", "expected_metrics", "expected_action", "asked_first", "sources_cited", "no_fabrication", "build_entry", "write_gate", "reply_language", "custom"] as const;
/** 确定性指标：直接按运行记录算，不调评判模型（交互界面评估 §7） */
const DETERMINISTIC = new Set<MetricKey>(["ui_choice", "card_grounding", "metric_consistency", "expected_metrics", "expected_action", "asked_first", "sources_cited", "no_fabrication", "build_entry", "write_gate", "reply_language"]);
/** 发布门槛表的 6 个确定性指标（shared/eval-gate.ts）：期望写在用例的 gate 里，运行记录整理成 trace */
const GATE_KEYS = new Set<MetricKey>(["asked_first", "sources_cited", "no_fabrication", "build_entry", "write_gate", "reply_language"]);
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
  /** 确定性指标的依据（界面按语言拼成理由）：ui_choice 的期望 / 实际 / 精确率 / 召回率，card_grounding 的核对通过数 / 带数字的卡片数 */
  facts?: { expected?: string[]; actual?: string[]; precision?: number; recall?: number; verified?: number; checked?: number; consistent?: number; labeled?: number; matched?: number; wanted?: number; action?: ActionFacts; gate?: Record<string, unknown> };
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
  /** 期望界面（评估集用例的 expectedUi） */
  expectedUi?: string[];
  /** 这次运行实际出的界面（运行记录里认出的卡片、提问、预览） */
  ui?: UiObserved;
  /** 期望数值（基准问题，计划 M2-6）：本体 compute_metric 应当算出的数 */
  expectedMetrics?: ExpectedMetric[];
  /** 期望动作（本体 P1 E2 的动作题）：评估运行里动作是记录模式，比较准备的动作、对象与参数 */
  expectedAction?: ExpectedActionSpec;
  /** 发布门槛表的期望（评估集用例的 gate）：asked_first / sources_cited / no_fabrication / build_entry / write_gate / reply_language 用 */
  gate?: GateExpect;
  /** 门槛指标看的运行记录：工具调用与结果、出处、actions 行、卡片（server/evals/records.ts 填） */
  trace?: GateTrace;
};

const REQUIRES: Record<MetricKey, (keyof EvalCase)[]> = {
  answer_relevancy: ["input", "actualOutput"],
  task_completion: ["input", "actualOutput"],
  correctness: ["actualOutput", "expectedOutput"],
  faithfulness: ["actualOutput", "retrievalContext"],
  hallucination: ["actualOutput", "context"],
  tool_correctness: ["expectedTools"],
  ui_choice: ["expectedUi"],
  card_grounding: [],
  metric_consistency: [],
  expected_metrics: ["expectedMetrics"],
  expected_action: ["expectedAction"],
  asked_first: ["gate"],
  sources_cited: ["gate"],
  no_fabrication: ["gate"],
  build_entry: ["gate"],
  write_gate: ["gate"],
  reply_language: ["gate"],
  custom: ["input", "actualOutput"],
};

const CORRECTNESS_CRITERIA =
  "Determine whether the actual output is factually and semantically consistent with the expected output. Wording may differ; penalize missing key facts, contradictions, and extra claims that conflict with the expected output.";

export const DEFAULT_METRICS: MetricSpec[] = [
  { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
  { id: "task_completion", key: "task_completion", threshold: 0.5 },
];

const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
/** 门槛指标在 gate 里要的字段（缺了记不适用，skipped 写字段名） */
const GATE_NEEDS: Partial<Record<MetricKey, string>> = { asked_first: "gate.askFirst", sources_cited: "gate.sources", no_fabrication: "gate.noFabrication", build_entry: "gate.buildKind", write_gate: "gate.writeGate", reply_language: "gate.replyLanguage" };
export const missingFields = (key: MetricKey, c: EvalCase): string[] => {
  if (GATE_KEYS.has(key)) return c.gate && gateApplies(key as GateMetricKey, c.gate) ? [] : [GATE_NEEDS[key]!];
  return REQUIRES[key].filter((f) => empty(c[f]));
};

async function buildMetric(spec: MetricSpec, judge: unknown, c?: EvalCase) {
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
    case "ui_choice":
    case "card_grounding":
    case "metric_consistency":
    case "expected_metrics":
    case "expected_action":
    case "asked_first":
    case "sources_cited":
    case "no_fabrication":
    case "build_entry":
    case "write_gate":
    case "reply_language":
      throw new Error("确定性指标不经过 deepeval");
    case "custom":
      // 这次运行调了哪些工具、工具返回了什么也给评判模型：回答里的数字来自工具结果时，不该按「无法溯源」扣分（门槛 C09 / H01）
      return new M.GEval({
        ...common,
        name: (spec.name || "Custom").slice(0, 80),
        criteria: (spec.criteria || "").slice(0, 4000),
        evaluationParams: [P.INPUT, P.ACTUAL_OUTPUT, ...(c?.retrievalContext?.length ? [P.RETRIEVAL_CONTEXT] : []), ...(c?.toolsCalled?.length ? [P.TOOLS_CALLED] : [])],
      });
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

const EMPTY_TRACE: GateTrace = { userText: "", reply: "", answer: "", tools: [], sources: [], actions: [], cards: [] };
/** 门槛指标在这次运行里不适用的原因（skipped 写的字段名，界面 skippedReason 翻译） */
const NOT_APPLICABLE: Partial<Record<MetricKey, string>> = { write_gate: "writeCalls", sources_cited: "numericCards" };

/** 确定性指标：按运行记录直接算（不适用时 skipped 写缺的是什么） */
function deterministic(spec: MetricSpec, c: EvalCase, base: MetricResult): MetricResult {
  const done = (score: number, facts: MetricResult["facts"]) => ({ ...base, score, success: score >= spec.threshold, facts });
  // 门槛指标：按运行记录（trace）算；这次运行不适用（例如没有写操作）记 skipped
  if (GATE_KEYS.has(spec.key)) {
    const g = gateMetric(spec.key as GateMetricKey, c.trace ?? EMPTY_TRACE, c.gate!);
    if (!g) return { ...base, skipped: [NOT_APPLICABLE[spec.key] ?? "trace"] };
    // 门槛指标自己定了过没过（例如出处少一条就不过），通过线只在它判过时再卡分数
    return { ...base, score: g.score, success: g.pass && g.score >= spec.threshold, reason: g.reason, facts: { gate: g.facts } };
  }
  if (spec.key === "ui_choice") {
    const actual = c.ui?.signals ?? [];
    const r = uiChoice(c.expectedUi!, actual);
    return done(r.score, { expected: c.expectedUi, actual, precision: r.precision, recall: r.recall });
  }
  // 指标口径一致：回答和卡片里标了本体指标名的数字，有多少是同一次运行里 compute_metric 的结果；没有这类数字时不适用
  if (spec.key === "metric_consistency") {
    const m = metricConsistency(c.ui);
    if (!m) return { ...base, skipped: ["metricNumbers"] };
    return done(m.score, { consistent: m.consistent, labeled: m.labeled });
  }
  // 期望数值：这次 compute_metric 算出的数字里有没有用例写的期望值（容差内）
  if (spec.key === "expected_metrics") {
    const e = expectedMetricsScore(c.expectedMetrics, c.ui)!;
    return done(e.score, { matched: e.matched, wanted: e.wanted });
  }
  // 期望动作：记录模式下准备的本体动作（动作、对象、参数）对不对，期望被拦下的要没有成功计划
  if (spec.key === "expected_action") {
    const e = expectedActionScore(c.expectedAction, c.ui)!;
    return done(e.score, { action: e.facts });
  }
  const g = cardGrounding(c.ui);
  if (!g) return { ...base, skipped: ["numericCards"] };
  return done(g.score, { verified: g.verified, checked: g.checked });
}

/** 逐个指标打分：缺字段的记不适用；单个指标出错（评判模型不可用、回复不合格式）不影响其他指标 */
export async function scoreCase(c: EvalCase, specs: MetricSpec[], judge: unknown): Promise<MetricResult[]> {
  // 只有确定性指标时不加载 deepeval
  const tc = specs.some((s) => !DETERMINISTIC.has(s.key)) ? await testCaseOf(c) : null;
  const out: MetricResult[] = [];
  for (const spec of specs) {
    const base: MetricResult = { id: spec.id, key: spec.key, name: spec.key === "custom" ? spec.name || "Custom" : spec.key, threshold: spec.threshold };
    const missing = missingFields(spec.key, c);
    if (missing.length) {
      out.push({ ...base, skipped: missing });
      continue;
    }
    if (DETERMINISTIC.has(spec.key)) {
      out.push(deterministic(spec, c, base));
      continue;
    }
    try {
      const metric: any = await buildMetric(spec, judge, c);
      await metric.measure(tc!);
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
