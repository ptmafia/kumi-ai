// 指标的数按不按期间算（「最近 7 天」有没有意义）：落到的度量所在类型都没有时间属性（度量也没另指时间）时，数不随期间变——
// 落地页区块（这一版上线以来）、此刻的库存。句子与表头据此不写期间（readable.ts、server/today/brief.ts）。纯函数、前后端共用。
import { parseExpr, walkExpr } from "./expr.ts";
import type { MeasureDef, MetricDef, ObjectTypeDef } from "./types.ts";

export type MetricTimeLookup = { metric: (name: string) => MetricDef | null | undefined; measure: (name: string) => MeasureDef | null | undefined; type: (name: string) => ObjectTypeDef | null | undefined };

/** 没有时间的指标：true；查不到定义时按有时间算（false），不改原来的写法 */
export function metricTimeless(m: MetricDef, look: MetricTimeLookup, depth = 0): boolean {
  if (depth > 4) return false;
  const measures: string[] = [];
  const metrics: string[] = [];
  if (m.type === "simple" && m.measure) measures.push(m.measure);
  else if (m.type === "ratio") measures.push(...[m.numerator, m.denominator].filter((x): x is string => !!x));
  else if (m.type === "derived" && m.expr) {
    try {
      walkExpr(parseExpr(m.expr), (n) => {
        if (n.k === "prop") metrics.push(n.name);
      });
    } catch {
      return false;
    }
  }
  if (!measures.length && !metrics.length) return false;
  for (const name of measures) {
    const x = look.measure(name);
    if (!x) return false;
    if (x.time || look.type(x.on)?.timeProperty) return false;
  }
  for (const name of metrics) {
    const d = look.metric(name);
    if (!d || !metricTimeless(d, look, depth + 1)) return false;
  }
  return true;
}

/** 运行时里按名字查指标 / 度量 / 类型（shared/ontology/metric-time.ts metricTimeless 用：指标的数按不按期间算） */
export function runtimeTimeLookup(rt: { metrics: Map<string, { name: string; def: MetricDef }>; measures: Map<string, MeasureDef & { fullName: string }>; types: Map<string, ObjectTypeDef> }) {
  return {
    metric: (n: string) => (rt.metrics.get(n) ?? [...rt.metrics.values()].find((x) => x.name.endsWith(`.${n}`) || x.def.name === n))?.def,
    measure: (n: string) => rt.measures.get(n) ?? [...rt.measures.values()].find((x) => x.name === n || x.fullName === n),
    type: (n: string) => rt.types.get(n) ?? [...rt.types.values()].find((x) => x.name.endsWith(`.${n}`)),
  };
}
