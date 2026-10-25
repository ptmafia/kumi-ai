/**
 * 定义哈希与指标版本（设计 §1.5「版本」）。
 * - definitionHash：规范化 JSON（键排序）的 sha256 前 16 位。构建过程的元数据（build、profiles、reviewed）与指标的认证（certified）不算定义，不进哈希。
 * - bumpMetricVersions：口径字段（度量及其过滤 / 时间、公式、归因、时区、币种、维度、口径视角、覆盖对象）变了才 +1；
 *   只改标题、说明、同义词、格式、粒度不加。derived 指标引用的指标变了，它也 +1。
 */
import { canonicalJson, sha256Hex } from "./hash.ts";
import { isMetricReuse, type MeasureDef, type MetricDef, type OntologyDef } from "./types.ts";

export function definitionHash(def: OntologyDef): string {
  const { build: _b, profiles: _p, reviewed: _r, ...rest } = def;
  // 指标的认证（谁、何时认证，certifyMetrics）是发布元数据，不是定义：不进哈希（否则每次发布时间不同、哈希就变）
  const metrics = rest.metrics?.map((m) => (isMetricReuse(m) || !m.certified ? m : (({ certified: _c, ...x }) => x)(m)));
  return sha256Hex(canonicalJson({ ...rest, ...(metrics ? { metrics } : {}) })).slice(0, 16);
}

const measureSig = (m: MeasureDef | undefined) => (m ? { on: m.on, agg: m.agg, property: m.property, filter: m.filter, time: m.time } : null);

/** 指标的口径签名（含引用的度量定义；derived 递归含被引用的指标） */
export function metricSignature(def: OntologyDef, name: string, seen: Set<string> = new Set()): string {
  const m = def.metrics.find((x) => !isMetricReuse(x) && x.name === name) as MetricDef | undefined;
  if (!m || seen.has(name)) return canonicalJson(null);
  seen.add(name);
  const measure = (n?: string) => (n ? measureSig(def.measures.find((x) => x.name === n)) : null);
  const deps = m.type === "derived" && m.expr ? referencedMetrics(m.expr, def).map((n) => [n, metricSignature(def, n, new Set(seen))]) : [];
  return canonicalJson({
    type: m.type,
    measure: measure(m.measure),
    numerator: measure(m.numerator),
    denominator: measure(m.denominator),
    // 乘数变了口径就变了（没写时不进签名，旧指标的版本不动）
    ...(m.multiplier ? { multiplier: m.multiplier } : {}),
    expr: m.expr,
    deps,
    attribution: m.attribution,
    timezone: m.timezone,
    currency: m.currency,
    dimensions: m.dimensions,
    perspective: m.perspective,
    overrides: m.overrides,
  });
}

/** derived 表达式里引用的指标名（按出现顺序去重；只认本体里存在的指标） */
export function referencedMetrics(expr: string, def: OntologyDef): string[] {
  const names = new Set(def.metrics.filter((m) => !isMetricReuse(m)).map((m) => (m as MetricDef).name));
  const out: string[] = [];
  for (const id of identifiersIn(expr)) if (names.has(id) && !out.includes(id)) out.push(id);
  return out;
}

/** 表达式里的标识符（去掉字符串字面量；函数名、关键字也会出现，调用方按需过滤） */
export function identifiersIn(src: string): string[] {
  const noStrings = src.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, " ");
  return noStrings.match(/[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g) ?? [];
}

/**
 * 发布时给指标记认证（T 可信与可控）：口径新增或变了（签名不同）的，人发布（human）记 { by, at }；
 * 不是人发布的：自动应用（unattended）记成「没有认证」（by 为空串，不会退回成默认口径的确认人），默认本体不记（等确认默认口径）。
 * 口径没变的沿用上一个已发布版本的认证（上一版没有就没有）。草稿里带的 certified 一律不信。返回新的定义（不改入参）。
 */
export function certifyMetrics(prev: OntologyDef | null, next: OntologyDef, o: { by: string; at: number; human: boolean; unattended?: boolean }): OntologyDef {
  return {
    ...next,
    metrics: next.metrics.map((m) => {
      if (isMetricReuse(m)) return m;
      const { certified: _drop, ...rest } = m;
      const before = prev?.metrics.find((x) => !isMetricReuse(x) && x.name === m.name) as MetricDef | undefined;
      const same = !!before && !!prev && metricSignature(prev, m.name) === metricSignature(next, m.name);
      const certified = same ? before!.certified : o.human ? { by: o.by, at: o.at } : o.unattended ? { by: "", at: o.at } : undefined;
      return certified ? { ...rest, certified } : rest;
    }),
  };
}

/** 下一个已发布版本里每个指标的 version：新指标 1；口径没变沿用；变了 +1 */
export function bumpMetricVersions(prev: OntologyDef | null, next: OntologyDef): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of next.metrics) {
    if (isMetricReuse(m)) continue;
    const before = prev?.metrics.find((x) => !isMetricReuse(x) && x.name === m.name) as MetricDef | undefined;
    if (!before || !prev) {
      out[m.name] = 1;
      continue;
    }
    const v = before.version ?? 1;
    out[m.name] = metricSignature(prev, m.name) === metricSignature(next, m.name) ? v : v + 1;
  }
  return out;
}
