/**
 * 基准问题的可答性（计划 M2-6，设计 §3.2 / §9 Q11、Q17，构建调研 §4.5 第 2 层）：确定性检查每道题要用的类型和指标在本体里有没有、能不能算。
 * 纯函数，服务端（发布门槛、run_ontology_checks、基准问题接口）与前端共用。
 *
 * - 「同意存储后可答」不计入分母：题目标了 needsStored，或它要用的指标只差「先同意存储数据」（跨来源、带归因、落盘）。
 * - 可答率 = 能回答的题 / (全部 - 同意存储后可答)；分母是 0 时为 null。
 * - 每道答不了的题给出业务语言的原因（msg 源文案，参数里有题目），以及该回到构建的第几步（设计 §3.4）。
 */
import { msg } from "../i18n/index.ts";
import { resolveName, type NameScope } from "./names.ts";
import { isMetricReuse, type MetricDef, type OntologyDef } from "./types.ts";

/** 发布门槛：共享核心可答率至少 80%（设计 §9 Q17） */
export const BENCHMARK_GATE = 0.8;

export type BenchmarkCase = {
  id: string;
  input: string;
  ontologyRefs?: { types: string[]; metrics: string[] };
  expectedMetrics?: { metric: string }[];
  needsStored?: boolean;
};
/** 指标能不能算（publish.ts metricAvailability 的结果）；needsStorage = 只差「先同意存储数据」 */
export type MetricAvailabilityMap = Record<string, { live: boolean; reason?: string; needsStorage?: boolean }>;
export type BenchmarkReason = { message: string; params: Record<string, string | number> };
export type CaseVerdict = {
  caseId: string;
  input: string;
  status: "answerable" | "unanswerable" | "needs_stored";
  reasons: BenchmarkReason[];
  /** 回到构建的第几步（设计 §3.4：4 套模板与映射、6 口径、8 基准问题） */
  step?: number;
};
export type Answerability = { rate: number | null; answerable: number; total: number; excluded: number; cases: CaseVerdict[] };

export const REASON_NO_REFS = msg("「{question}」还没写清要用哪些数据和指标");
export const REASON_NO_TYPE = msg("「{question}」答不了：还没有「{name}」这类数据");
export const REASON_NO_METRIC = msg("「{question}」答不了：还没有「{name}」这个指标");
/** 指标暂时算不了的三种说法（按 publish.ts metricAvailability 的原因分） */
export const REASON_UNAVAILABLE = {
  measure: msg("「{question}」答不了：「{title}」用到的数据项还没定义"),
  unmapped: msg("「{question}」答不了：「{title}」需要的字段还没和平台数据对上"),
  other: msg("「{question}」答不了：「{title}」的口径还不完整"),
} as const;
export type UnavailableKind = keyof typeof REASON_UNAVAILABLE;

const metricTitle = (def: OntologyDef, scope: NameScope, layer: string, name: string): string => {
  const list = (layer === scope.layer ? def : scope.core)?.metrics ?? [];
  const m = list.find((x) => !isMetricReuse(x) && x.name === name) as MetricDef | undefined;
  return m?.title || name;
};

/**
 * 逐题检查。availability 按指标全名（本体自己的；场景复用核心的指标用核心的 availability，调用方合并进来）；
 * kindOf 把不可算的原因（服务端的源文案）对到 REASON_UNAVAILABLE 的三句之一。
 */
export function answerability(def: OntologyDef, scope: NameScope, cases: BenchmarkCase[], availability: MetricAvailabilityMap, kindOf: (reason: string | undefined) => UnavailableKind = () => "other"): Answerability {
  const out: CaseVerdict[] = [];
  for (const c of cases) {
    const question = c.input.length > 60 ? c.input.slice(0, 59) + "…" : c.input;
    if (c.needsStored) {
      out.push({ caseId: c.id, input: c.input, status: "needs_stored", reasons: [] });
      continue;
    }
    const types = [...new Set(c.ontologyRefs?.types ?? [])];
    const metrics = [...new Set([...(c.ontologyRefs?.metrics ?? []), ...(c.expectedMetrics ?? []).map((m) => m.metric)])];
    if (!types.length && !metrics.length) {
      out.push({ caseId: c.id, input: c.input, status: "unanswerable", reasons: [{ message: REASON_NO_REFS, params: { question } }], step: 8 });
      continue;
    }
    const reasons: BenchmarkReason[] = [];
    let step: number | undefined;
    let storage = false;
    for (const t of types) {
      if (resolveName(def, scope, t, "type")) continue;
      reasons.push({ message: REASON_NO_TYPE, params: { question, name: t } });
      step ??= 4;
    }
    for (const m of metrics) {
      const r = resolveName(def, scope, m, "metric");
      if (!r) {
        reasons.push({ message: REASON_NO_METRIC, params: { question, name: m } });
        step ??= 6;
        continue;
      }
      const a = availability[r.name];
      if (!a || a.live) continue;
      if (a.needsStorage) {
        storage = true;
        continue;
      }
      reasons.push({ message: REASON_UNAVAILABLE[kindOf(a.reason)], params: { question, title: metricTitle(def, scope, r.layer, r.name) } });
      step ??= 6;
    }
    if (reasons.length) out.push({ caseId: c.id, input: c.input, status: "unanswerable", reasons, ...(step ? { step } : {}) });
    else out.push({ caseId: c.id, input: c.input, status: storage ? "needs_stored" : "answerable", reasons: [] });
  }
  const excluded = out.filter((v) => v.status === "needs_stored").length;
  const answerable = out.filter((v) => v.status === "answerable").length;
  const denom = out.length - excluded;
  return { rate: denom ? answerable / denom : null, answerable, total: denom, excluded, cases: out };
}

/** 百分比文字（整数，例如 75%） */
export const ratePct = (rate: number) => `${Math.round(rate * 100)}%`;
