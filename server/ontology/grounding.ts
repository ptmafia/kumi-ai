// 回答里多口径数字的出处核对（门槛 B08 的服务端保障）：这次运行算过同一指标的两个以上口径时，回答里紧跟指标名的数字
// 必须是 compute_metric 算出来的那个口径的数（shared/ontology/metric-consistency.ts 的 textMetricConsistency，与评估同一套）。
// 对不上（数字没跟口径名、写了分子分母、差额这类拼出来的数）时由运行保护补一轮，让模型按口径名重写回答。
import { metricResultNumbers, textMetricConsistency, type MetricNumbers, type MetricVocab } from "../../shared/ontology/metric-consistency.ts";
import { basisFamilies } from "./basis.ts";
import type { OntologyRuntime } from "./runtime.ts";

type Msg = { role?: string; toolName?: string; content?: unknown };
const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n") : "");

/** 每次运行算过的指标数（compute_metric 成功后记；运行保护在回答结束时核对）。只留最近的 500 次运行 */
const byRun = new Map<string, MetricNumbers[]>();
export function noteComputed(runId: string, result: unknown): void {
  const n = metricResultNumbers(result);
  if (!runId || !n) return;
  byRun.set(runId, [...(byRun.get(runId) ?? []), n]);
  if (byRun.size > 500) byRun.delete(byRun.keys().next().value as string);
}
export const computedOfRun = (runId: string): MetricNumbers[] => byRun.get(runId) ?? [];

/** 一组消息里 compute_metric 的结果（工具结果正文「[step:…]」之后的 JSON） */
export function computedNumbers(messages: Msg[]): MetricNumbers[] {
  const out: MetricNumbers[] = [];
  for (const m of messages) {
    if (m.role !== "toolResult" || m.toolName !== "compute_metric") continue;
    const t = textOf(m.content);
    const i = t.indexOf("{");
    if (i < 0) continue;
    try {
      const n = metricResultNumbers(JSON.parse(t.slice(i)));
      if (n) out.push(n);
    } catch {
      /* 不是 JSON（出错的结果）跳过 */
    }
  }
  return out;
}

function vocabOf(rt: OntologyRuntime): MetricVocab[] {
  return [...rt.metrics.values()].map((m) => ({ name: m.name, title: m.def.title, ...(m.def.synonyms?.length ? { synonyms: m.def.synonyms } : {}), perspective: m.def.perspective }));
}

/**
 * 多口径回答的核对：算过同一族的两个以上口径、回答里标了指标名的数字有对不上的，返回 { labeled, consistent }；不用核对返回 null。
 * 词表把同一族的口径都并成一家（familyOf 靠 counterpart，这里按口径族补齐）。
 */
export function multiBasisMismatch(rt: OntologyRuntime | null | undefined, reply: string, computed: MetricNumbers[]): { labeled: number; consistent: number } | null {
  if (!rt || !reply) return null;
  const names = new Set(computed.map((c) => c.name));
  const fams = basisFamilies(rt).filter((f) => f.variants.filter((v) => names.has(v.name)).length >= 2);
  if (!fams.length) return null;
  const vocab = vocabOf(rt).map((v) => {
    const f = fams.find((x) => x.variants.some((y) => y.name === v.name));
    const other = f?.variants.find((y) => y.name !== v.name)?.name;
    return other ? { ...v, counterpart: other } : v;
  });
  const r = textMetricConsistency(reply, vocab, computed);
  return r.labeled > r.consistent ? r : null;
}
