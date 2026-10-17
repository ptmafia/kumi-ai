// 卡片引用的编号抄成了相邻的另一次调用（真实复测 r10 q10：上周那一列引用的是 set_task_title 的 call_…92d71825，真正的计算是 call_…caadd8ba6；
// 退回 7 次都没改对，r2 q7 也出过）：服务端唯一自动对正。引用的那次调用不是取数结果、按这个位置取不到数时，在这一轮的取数结果里找：
// 这个位置有数、和这一列（或指标项）声明的 period 对得上、声明了 field 时指标就是它、指标和卡片里其他引用一致——只剩一个就改指过去，
// 卡片和结果里记下「已按期间自动对正」（期间、指标都按声明认，不按列名的文字认：语言无关设计 WP5）；
// 有歧义就退回，退回文字直接给出每个候选的完整编号和期间。纯函数。
import { getPointer, isCalc, isObject, isRef, splitRef } from "./values.ts";
import { cardGroups } from "./declared.ts";
import type { IsoRange } from "../declared/index.ts";

export type AlignStep = { stepId: string; tool?: string; ok: boolean; value: unknown };
export type Realigned = { from: string; to: string; label?: string; why: "period" | "only" };
export type AlignAmbiguity = { stepId: string; tool?: string; labels: string[]; candidates: { stepId: string; period?: string; metric?: string }[] };

/** 不是取数的工具：结果不能被卡片当数据引用 */
const NOT_DATA = new Set(["set_task_title", "resolve_entity", "describe_ontology", "load_skill", "read_skill_file", "load_mcp_tools", "load_integration", "ask_user", "report_ontology_gap", "search_assets"]);
const isData = (v: unknown) => isObject(v) && ("rows" in v || "total" in v);
/** 结果里指标的叫法（标题、名字），按长短排（长的先认：「ROAS（平台口径）」先于「ROAS」） */
const metricWords = (v: unknown): string[] => {
  const m = isObject(v) && isObject(v.metric) ? v.metric : null;
  return m ? [m.title, m.name].filter((x): x is string => typeof x === "string" && x.length >= 2) : [];
};
const metricOf = (v: unknown) => (isObject(v) && isObject(v.metric) && typeof v.metric.name === "string" ? v.metric.name : undefined);
const periodOf = (v: unknown): IsoRange | null => (isObject(v) && isObject(v.period) && typeof v.period.from === "string" && typeof v.period.to === "string" ? { from: v.period.from, to: v.period.to } : null);
const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
/** 这次计算的期间（「10/5–10/11」）；没有期间时 null */
export const periodTextOf = (v: unknown): string | null => {
  const p = periodOf(v);
  return p ? (p.from === p.to ? md(p.from) : `${md(p.from)}–${md(p.to)}`) : null;
};

type Decl = { period?: IsoRange; field?: string };
/** 卡片里每个 $ref（含 $calc 参数、整行引用）和它所在的列名 / 指标名、这一列声明的期间与字段 */
function refsWithLabels(spec: { type: string; data: unknown }): { stepId: string; pointer: string; label?: string; decl?: Decl }[] {
  const out: { stepId: string; pointer: string; label?: string; decl?: Decl }[] = [];
  const declOf = new Map<string, Decl>();
  for (const g of cardGroups(spec)) if (g.period || g.field) declOf.set(g.label, { ...(g.period ? { period: g.period } : {}), ...(g.field ? { field: g.field } : {}) });
  const walk = (v: unknown, label: string | undefined, depth = 0): void => {
    if (depth > 12) return;
    if (isRef(v)) return void out.push({ ...splitRef(v.$ref), ...(label ? { label } : {}), ...(label && declOf.has(label) ? { decl: declOf.get(label)! } : {}) });
    if (isCalc(v)) return void (Array.isArray(v.$calc.args) ? v.$calc.args : []).forEach((a) => walk(a, label, depth + 1));
    if (Array.isArray(v)) return v.forEach((x) => walk(x, label, depth + 1));
    if (isObject(v)) for (const x of Object.values(v)) walk(x, label, depth + 1);
  };
  const d = isObject(spec.data) ? spec.data : {};
  const cols = spec.type === "table" ? d.columns : spec.type === "chart" ? d.series : null;
  const labelOf = new Map<string, string>();
  if (Array.isArray(cols)) for (const c of cols) if (isObject(c) && typeof c.key === "string" && typeof c.label === "string") labelOf.set(c.key, c.label);
  if (Array.isArray(d.rows)) {
    for (const r of d.rows) if (isObject(r)) for (const [k, v] of Object.entries(r)) walk(v, labelOf.get(k));
  } else if (isRef(d.rows)) walk(d.rows, undefined);
  if (Array.isArray(d.items))
    for (const it of d.items) {
      if (!isObject(it)) continue;
      walk(it.value, typeof it.label === "string" ? it.label : undefined);
      if (isObject(it.compare)) walk(it.compare.value, typeof it.compare.label === "string" ? it.compare.label : undefined);
    }
  for (const [k, v] of Object.entries(d)) if (!["rows", "items", "columns", "series"].includes(k)) walk(v, undefined);
  return out;
}

/** 把卡片里所有引用的编号 from 换成 to */
function replaceIds(v: unknown, map: ReadonlyMap<string, string>, depth = 0): unknown {
  if (depth > 40) return v;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const to = map.get(stepId);
    return to ? { ...v, $ref: `${to}#${pointer}` } : v;
  }
  if (Array.isArray(v)) return v.map((x) => replaceIds(x, map, depth + 1));
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replaceIds(x, map, depth + 1)]));
  return v;
}

export function alignRefs<T extends { type: string; data: unknown; sources?: { stepId: string; label?: string }[] }>(spec: T, steps: readonly AlignStep[]): { spec: T; realigned: Realigned[]; ambiguous: AlignAmbiguity[] } {
  const byId = new Map(steps.map((s) => [s.stepId, s]));
  const refs = refsWithLabels(spec);
  const bad = new Map<string, { pointers: Set<string>; labels: Set<string>; periods: IsoRange[]; fields: Set<string> }>();
  const goodMetrics = new Set<string>();
  for (const r of refs) {
    const s = byId.get(r.stepId);
    const hit = s?.ok ? getPointer(s.value, r.pointer) : undefined;
    if (s?.ok && hit !== undefined) {
      const m = metricOf(s.value);
      if (m) goodMetrics.add(m);
      continue;
    }
    // 只认明显不是取数的那次调用（设置任务标题、认对象、看本体、加载工具这类）、或这一轮没有的编号；
    // 引用的是取数工具（只是行号越界、结果太长被截断解析不了之类）：不猜
    if (s && !NOT_DATA.has(s.tool ?? "")) continue;
    const b = bad.get(r.stepId) ?? { pointers: new Set<string>(), labels: new Set<string>(), periods: [], fields: new Set<string>() };
    b.pointers.add(r.pointer);
    if (r.label) b.labels.add(r.label);
    if (r.decl?.period && !b.periods.some((p) => p.from === r.decl!.period!.from && p.to === r.decl!.period!.to)) b.periods.push(r.decl.period);
    if (r.decl?.field) b.fields.add(r.decl.field);
    bad.set(r.stepId, b);
  }
  const map = new Map<string, string>();
  const realigned: Realigned[] = [];
  const ambiguous: AlignAmbiguity[] = [];
  for (const [id, b] of bad) {
    // 候选：这一轮的取数结果，引用的每个位置都取得到
    let cands = steps.filter((s) => s.ok && s.stepId !== id && isData(s.value) && [...b.pointers].every((p) => getPointer(s.value, p) !== undefined));
    // 指标和卡片里其他（引用对了的）格子一致
    const sameMetric = cands.filter((s) => goodMetrics.has(metricOf(s.value) ?? ""));
    if (goodMetrics.size && sameMetric.length) cands = sameMetric;
    // 声明了 field（指标名）：只留这个指标的计算；没声明时列名 / 指标名里写了结果的指标名（「花费」「ROAS」）也能缩小范围（只用来缩小，认不出照样往下走）
    const declaredMetric = cands.filter((c) => [...b.fields].some((f) => f === metricOf(c.value)));
    const titled = declaredMetric.length ? declaredMetric : cands.filter((c) => [...b.labels].some((l) => metricWords(c.value).some((w) => l.includes(w))));
    if (titled.length) cands = titled;
    // 不要换成卡片里别的格子已经引用着的那次（「上周」「上上周」两列，抄错的是其中一列）
    const used = new Set(refs.map((r) => r.stepId).filter((x) => !bad.has(x)));
    const fresh = cands.filter((s) => !used.has(s.stepId));
    // 列声明了期间：按期间筛
    const labels = [...b.labels];
    let pick: AlignStep[] = cands;
    let why: Realigned["why"] = "only";
    if (b.periods.length) {
      pick = cands.filter((s) => { const p = periodOf(s.value); return !!p && b.periods.every((x) => x.from === p.from && x.to === p.to); });
      why = "period";
    } else if (fresh.length) pick = fresh;
    if (pick.length === 1) {
      map.set(id, pick[0].stepId);
      realigned.push({ from: id, to: pick[0].stepId, ...(labels[0] ? { label: labels[0] } : {}), why });
    } else if (cands.length) {
      ambiguous.push({ stepId: id, ...(byId.get(id)?.tool ? { tool: byId.get(id)!.tool } : {}), labels, candidates: cands.slice(0, 6).map((s) => ({ stepId: s.stepId, ...(periodTextOf(s.value) ? { period: periodTextOf(s.value)! } : {}), ...(metricOf(s.value) ? { metric: metricOf(s.value) } : {}) })) });
    }
  }
  if (!map.size) return { spec, realigned, ambiguous };
  const next = { ...spec, data: replaceIds(spec.data, map), ...(spec.sources ? { sources: spec.sources.map((x) => (map.has(x.stepId) ? { ...x, stepId: map.get(x.stepId)! } : x)) } : {}) } as T;
  return { spec: next, realigned, ambiguous };
}

/** 退回文字：引用的不是取数结果，候选不止一个——直接给出每个候选的完整编号与期间（给模型看） */
export function alignRefusal(xs: AlignAmbiguity[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = xs.slice(0, 6).map((x) => `${x.stepId}${x.tool ? `（${x.tool}，不是取数结果）` : "（这一轮没有这次调用）"}${x.labels.length ? `被「${x.labels.join("」「")}」引用` : ""}；这一轮的取数结果是：${x.candidates.map((c) => `${c.stepId}${c.metric || c.period ? `（${[c.metric, c.period].filter(Boolean).join("，")}）` : ""}`).join("、")}`);
  // i18n-ignore：同上
  return `卡片里有 $ref 引用的不是取数结果，编号多半抄成了相邻的另一次调用：\n${lines.join("\n")}\n改法：把这些 $ref 的编号换成上面对应期间那次计算的完整编号（照抄，不要只改末尾几位），再用同一个标题重新调用 show_card。`;
}

/** 结果里告诉模型：哪些引用按期间自动对正了（给模型看） */
export function alignNote(xs: Realigned[]): string {
  // i18n-ignore：给模型看的说明
  return `卡片里有 $ref 引用的不是取数结果，已${xs.some((x) => x.why === "period") ? "按声明的期间" : "按这一轮唯一的取数结果"}自动对正：${xs.map((x) => `${x.from} → ${x.to}${x.label ? `（「${x.label}」）` : ""}`).join("；")}。之后引用这次计算请用 ${xs.map((x) => x.to).join("、")}`;
}
