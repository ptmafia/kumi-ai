/**
 * 指标试算（计划 M2-3 previewMetric；设计 §3.3 preview_metric、§3.5「每个选项带用他们自己的数据算出的数字」）：
 * 用草稿口径（可以是还没保存的选项：换一个指标定义、加几个度量）调 computeMetric，同一套实时读取与计算，结果不落盘。
 * - 草稿：不给 def 用库里的草稿；给了就用给的（搭建模式手里正在改的版本）。
 * - 选项：metric 可以是名字，也可以是一个完整的指标定义（同名覆盖、没有就加上）；measures 同理。
 * - 暂不可算（例如自有口径要先同意存储）不抛错，返回 unavailable 和原因，选择题照样能把这个选项列出来并写明原因。
 */
import { ApiError, type Context } from "../../store";
import type { Locale } from "../../../shared/i18n/index.ts";
import type { Grain, MeasureDef, MetricDef, OntologyDef } from "../../../shared/ontology/types.ts";
import type { Period } from "../../../shared/ontology/time.ts";
import { getOntology, ontologyData } from "../defs.ts";
import { loadRuntime } from "../runtime.ts";
import { computeMetric, type MetricResult, type Note } from "../metrics.ts";

export type PreviewInput = {
  /** 本体 id，或 "core"（默认） */
  ontology?: string;
  /** 草稿定义；不给用库里的草稿 */
  def?: OntologyDef;
  /** 指标名，或还没写进草稿的指标定义（选择题的一个选项） */
  metric: string | MetricDef;
  /** 选项要用的度量（同名覆盖，没有就加上） */
  measures?: MeasureDef[];
  period: Period;
  groupBy?: string[];
  filters?: Record<string, unknown>;
  grain?: Grain;
  locale?: Locale;
  signal?: AbortSignal;
};

export type MetricPreview =
  | { metric: string; draft: true; result: MetricResult; unavailable?: undefined }
  | { metric: string; draft: true; result?: undefined; unavailable: Note & { details?: Record<string, unknown> } };

/** 把选项写进定义（不改传进来的对象） */
export function withOption(def: OntologyDef, metric: string | MetricDef, measures: MeasureDef[] = []): OntologyDef {
  const next: OntologyDef = structuredClone(def);
  for (const ms of measures) {
    const i = next.measures.findIndex((x) => x.name === ms.name);
    if (i >= 0) next.measures[i] = ms;
    else next.measures.push(ms);
  }
  if (typeof metric !== "string") {
    const i = next.metrics.findIndex((x) => "name" in x && x.name === metric.name);
    if (i >= 0) next.metrics[i] = metric;
    else next.metrics.push(metric);
  }
  return next;
}

export async function previewMetric(ctx: Context, input: PreviewInput): Promise<MetricPreview> {
  const asset = await getOntology(ctx, input.ontology ?? "core", { need: "view" });
  const base = input.def ?? ontologyData(asset).draft;
  const def = withOption(base, input.metric, input.measures);
  const name = typeof input.metric === "string" ? input.metric : input.metric.name;
  const rt = await loadRuntime(ctx, { ids: [asset.id] }, { draft: true, drafts: { [asset.id]: def } });
  const args = { metric: name, period: input.period, groupBy: input.groupBy, filters: input.filters, grain: input.grain, locale: input.locale, signal: input.signal };
  try {
    try {
      return { metric: name, draft: true, result: await computeMetric(ctx, rt, args) };
    } catch (e) {
      // 场景里试算公共指标（稳定性 S7：只装了场景，报「没有指标 platform_roas」，模型只好绕去 compute_metric）：
      // 场景自己没有这个指标时，再连同公共本体一起装一次（场景自己的同名指标照旧优先，只在找不到时才走这里）
      if (!(e instanceof ApiError && e.code === "unknown_metric") || ontologyData(asset).layer !== "scenario" || typeof input.metric !== "string") throw e;
      const withCore = await loadRuntime(ctx, { ids: ["core", asset.id] }, { draft: true, drafts: { [asset.id]: def } });
      return { metric: name, draft: true, result: await computeMetric(ctx, withCore, args) };
    }
  } catch (e) {
    if (e instanceof ApiError && e.code === "metric_unavailable") return { metric: name, draft: true, unavailable: { message: e.source, params: e.params, ...(e.details ? { details: e.details } : {}) } };
    throw e;
  }
}
