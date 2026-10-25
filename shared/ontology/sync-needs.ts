/**
 * 指标要不要先同步（S 按需同步，docs/superpowers/specs/2026-10-25-s-design.md §3）：纯函数，前后端共用。
 * 发布时的可算性（server/ontology/publish.ts metricAvailability）与运行时的放行（server/ontology/metrics.ts）用同一套判断：
 * - 带归因（attribution）→ 要同步它落到的全部来源类型；
 * - 落在不止一个类型上（派生引用的指标、或比率的分子分母在两个没有直接关系的类型上），其中有来源类型 → 要同步这些来源类型；
 *   全是团队维护的类型 → 不是同步的问题（对不齐，CROSS_TYPE_REASON），返回 []；
 * - 落在 storage: "stored" 的来源类型上 → 要同步它。
 * 返回类型全名（按指标里出现的顺序去重）；不需要同步返回 []。
 */
import { findType, resolveName, type NameScope } from "./names.ts";
import { isMetricReuse, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyDef } from "./types.ts";
import { referencedMetrics } from "./version.ts";

type Ctx = { def: OntologyDef; scope: NameScope; metrics: MetricDef[] };

const ctxOf = (def: OntologyDef, scope: NameScope): Ctx => ({
  def,
  scope,
  metrics: [...def.metrics, ...(scope.core?.metrics ?? [])].filter((m) => !isMetricReuse(m)) as MetricDef[],
});

function measureOf(c: Ctx, name: string): MeasureDef | undefined {
  const r = resolveName(c.def, c.scope, name, "measure");
  if (!r) return undefined;
  return (r.layer === c.scope.layer ? c.def : c.scope.core)?.measures.find((m) => m.name === r.name);
}

/** 指标最终落在哪些类型上（派生展开引用的指标）；attributed：树里有没有带归因的 */
function walk(c: Ctx, m: MetricDef, seen: Set<string>, out: { types: ObjectTypeDef[]; attributed: boolean }): void {
  if (m.attribution) out.attributed = true;
  if (m.type === "derived") {
    for (const dep of referencedMetrics(m.expr ?? "", { ...c.def, metrics: c.metrics })) {
      if (seen.has(dep)) continue;
      const d = c.metrics.find((x) => x.name === dep);
      if (d) walk(c, d, new Set([...seen, dep]), out);
    }
    return;
  }
  for (const n of [m.measure, m.numerator, m.denominator]) {
    if (!n) continue;
    const x = measureOf(c, n);
    const t = x ? findType(c.def, c.scope, x.on) : undefined;
    if (t && !out.types.some((y) => y.name === t.name)) out.types.push(t);
  }
}

/** 两个类型之间有没有直接的关系（本体自己的、场景引用的公共本体的都算） */
export function linkedTypes(def: OntologyDef, scope: NameScope, [a, b]: [string, string]): boolean {
  const links = [...def.links, ...(scope.layer === "scenario" ? (scope.core?.links ?? []) : [])];
  return links.some((l) => {
    const from = findType(def, scope, l.from)?.name;
    const to = findType(def, scope, l.to)?.name;
    return (from === a && to === b) || (from === b && to === a);
  });
}

export function syncNeedTypes(def: OntologyDef, scope: NameScope, metricName: string): string[] {
  const c = ctxOf(def, scope);
  const m = c.metrics.find((x) => x.name === metricName);
  if (!m) return [];
  const out = { types: [] as ObjectTypeDef[], attributed: false };
  walk(c, m, new Set([m.name]), out);
  const sources = out.types.filter((t) => t.origin === "source");
  if (!sources.length) return [];
  const names = (ts: ObjectTypeDef[]) => ts.map((t) => t.name);
  if (out.attributed) return names(sources);
  if (out.types.length > 1) {
    // 比率的分子分母在两个直接相连的类型上：按共同维度对齐，实时就能算（metrics.ts crossRatio）
    if (m.type === "ratio" && out.types.length === 2 && linkedTypes(def, scope, [out.types[0].name, out.types[1].name])) return [];
    return names(sources);
  }
  return names(sources.filter((t) => t.storage === "stored"));
}
