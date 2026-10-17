/**
 * 场景保存前能确定的补全（稳定性能力 3「从数据包搭本体」，fix/build-from-pack）：逐条看 130 次 save_ontology 退回，
 * 最多的几类都不是模型拿不准的决定，而是能按定义里的结构字段确定改对的写法——
 *
 * - missingCoreUses：这批变更按结构字段（on、type、from / to、指标的维度、度量 / 指标引用、分群里的 metric()）用到了公共本体的类型，
 *   这个场景却还没在 uses 里引用它（退回「找不到类型（要先在 uses 里引用）」占结构问题的 1/4）：直接补进 uses。
 * - metricTitleRefs：分群条件里 metric('ROAS（平台口径）') 写的是指标的标题、不是名字：标题恰好对上一个指标时换成它的名字。
 *   这是本体表达式（结构化的小语言）里的引用解析，按定义里的标题精确对上，不理解自然语言。
 *
 * 纯函数；给模型的话（filled）由调用方拼。
 */
import { identifiersIn } from "./version.ts";
import { parseName } from "./names.ts";
import { isMetricReuse, type ChangeOp, type MetricDef, type OntologyDef } from "./types.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** 分群条件里的 metric('x') / daysInRow('x', …)：引号里的名字（本体表达式的语法，不是自然语言） */
// i18n-ignore：本体表达式的函数名（结构：与语言无关的语法；没命中就不改写，照常交给结构校验）
const METRIC_CALL = /\b(metric|daysInRow)\(\s*(['"])((?:\\.|(?!\2).)*)\2/g;

/** 表达式里 metric() / daysInRow() 引用的名字 */
export function metricRefsIn(expr: string): string[] {
  return [...expr.matchAll(METRIC_CALL)].map((m) => m[3]);
}

/**
 * metric('标题') → metric('名字')：引号里写的不是任何指标的名字、却恰好等于一个指标的标题时换掉（同一个标题对上几个时不猜）。
 * metrics：这里能用的指标（名字 + 标题）。返回改好的表达式与换了哪些（[原来, 名字]）。
 */
export function metricTitleRefs(expr: string, metrics: { name: string; title?: string }[]): { expr: string; replaced: [string, string][] } {
  const names = new Set(metrics.flatMap((m) => [m.name, parseName(m.name).local]));
  const replaced: [string, string][] = [];
  const out = expr.replace(METRIC_CALL, (whole, fn: string, q: string, ref: string) => {
    if (names.has(ref)) return whole;
    const hits = [...new Set(metrics.filter((m) => str(m.title) === ref.trim()).map((m) => m.name))];
    if (hits.length !== 1) return whole;
    replaced.push([ref, hits[0]]);
    return whole.replace(`${q}${ref}${q}`, `${q}${hits[0]}${q}`);
  });
  return { expr: out, replaced };
}

/** 公共指标用到的度量所在类型（derived 沿 expr 里引用的公共指标往下找，最多 4 层） */
function coreMetricTypes(core: OntologyDef, name: string, depth = 0): string[] {
  const m = (core.metrics ?? []).find((x) => !isMetricReuse(x) && (x as MetricDef).name === name) as MetricDef | undefined;
  if (!m || depth > 4) return [];
  if (m.type === "derived") return identifiersIn(m.expr ?? "").flatMap((id) => coreMetricTypes(core, id, depth + 1));
  return [m.measure, m.numerator, m.denominator].flatMap((n) => (n ? (core.measures ?? []).filter((x) => x.name === n).map((x) => x.on) : []));
}

/**
 * 场景这批变更用到、还没引用（uses）的公共类型名：只看结构字段——
 * 度量 / 分群 / 验证规则 / AI 指令 / 动作的 on，属性 / 扩展的 type，关系的 from / to，指标维度的第一段，
 * 指标引用的公共度量（measure / numerator / denominator）与公共指标（reuse / variantOf / overrides），分群条件里 metric() 引用的公共指标。
 * 场景自己有（或这批新建）同名类型的不算；公共本体里没有的不算（交给结构校验报）。
 */
export function missingCoreUses(changes: ChangeOp[], draft: OntologyDef, core: OntologyDef | null | undefined, slug: string): string[] {
  if (!core) return [];
  const coreTypes = new Set((core.types ?? []).map((t) => t.name));
  const own = new Set([...(draft.types ?? []).map((t) => parseName(t.name).local), ...changes.filter((c) => c.kind === "type" && c.op !== "remove").map((c) => parseName(c.name).local)]);
  const used = new Set([...(draft.uses ?? []), ...changes.filter((c) => c.kind === "uses" && c.op !== "remove").map((c) => c.name)]);
  const ownMeasures = new Set([...(draft.measures ?? []).map((m) => m.name), ...changes.filter((c) => c.kind === "measure" && c.op !== "remove").map((c) => c.name)]);
  const ownMetrics = new Set([...(draft.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => (m as MetricDef).name), ...changes.filter((c) => c.kind === "metric" && c.op !== "remove").map((c) => c.name)]);
  const coreMetricByTitle = new Map<string, string[]>();
  for (const m of core.metrics ?? []) if (!isMetricReuse(m) && str((m as MetricDef).title)) coreMetricByTitle.set(str((m as MetricDef).title)!, [...(coreMetricByTitle.get(str((m as MetricDef).title)!) ?? []), (m as MetricDef).name]);
  const local = (n: string) => (parseName(n).scope === slug ? parseName(n).local : n);
  const refs: string[] = [];
  const type = (n: unknown) => {
    const s = str(n);
    if (s) refs.push(local(s).split(".")[0]);
  };
  const metric = (n: unknown) => {
    const s = str(n);
    if (!s || ownMetrics.has(s) || ownMetrics.has(local(s))) return;
    const names = (core.metrics ?? []).some((m) => !isMetricReuse(m) && (m as MetricDef).name === s) ? [s] : (coreMetricByTitle.get(s) ?? []);
    if (names.length === 1) refs.push(...coreMetricTypes(core, names[0]));
  };
  const measure = (n: unknown) => {
    const s = str(n);
    if (!s || ownMeasures.has(s) || ownMeasures.has(local(s))) return;
    for (const m of core.measures ?? []) if (m.name === s) refs.push(m.on);
  };
  for (const c of changes) {
    if (c.op === "remove") continue;
    const v: Obj = isObj(c.value) ? c.value : {};
    if (["measure", "segment", "constraint", "guidance", "action"].includes(c.kind)) type(v.on);
    if (c.kind === "property" || c.kind === "extension") type(c.type ?? v.type);
    if (c.kind === "link") {
      type(v.from);
      type(v.to);
    }
    if (c.kind === "metric") {
      for (const d of Array.isArray(v.dimensions) ? v.dimensions : []) type(d);
      for (const f of ["measure", "numerator", "denominator"]) measure(v[f]);
      for (const f of ["reuse", "variantOf", "overrides"]) metric(v[f]);
    }
    if (c.kind === "segment" && typeof v.where === "string") for (const r of metricRefsIn(v.where)) metric(r);
  }
  return [...new Set(refs)].filter((t) => coreTypes.has(t) && !own.has(t) && !used.has(t));
}
