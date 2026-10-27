// 「怎么算的」「我替你做了这些选择」的服务端一半（feat/trust-explain）：从 compute_metric / resolve_entity 的参数、
// 本体定义与这次实际做的替换（主推记录、自然周、口径）确定地写出工具结果的 details（只给界面，不进模型上下文）。
// 模型看到的结果文字不变：tests/trust-model-visible.test.ts 锁住改动前后逐字一致。
import { baseMeasures, depsOf, dimensionTitle, dimensionValueLabel, type MetricTrace } from "./metrics.ts";
import { measureOf, type OntologyRuntime, type RuntimeMetric, type RuntimeType } from "./runtime.ts";
import { filterValueList, type MetricTrustDetails, type ResolveTrustDetails, type TrustBasis, type TrustFeatured, type TrustFormula, type TrustObject, type TrustPremise, type TrustRecord, type TrustSample } from "../../shared/ontology/trust.ts";
import type { DateRange } from "../../shared/ontology/time.ts";
import type { Context } from "../store";

/** metricResult 记下的替换：按声明的主推（filters.featured）换成那件；compute 是 computeMetric 记的（筛选写主推记录时换成的对象、实际筛选） */
export type MetricResultTrace = { featured?: TrustFeatured; compute: MetricTrace; /** 排名 / 筛选时只比较了有意义的样本（server/ontology/tools.ts sampleOf） */ sample?: TrustSample; /** 必述前提（server/ontology/tools.ts metricResult：挂在指标上的说明、没取全的提醒） */ premises?: TrustPremise[] };
export const newMetricTrace = (): MetricResultTrace => ({ compute: {} });

/** 指标的算法（业务名）：比率 = 分子 ÷ 分母；简单 = 某类对象某个属性的合计 / 个数；派生 = 由哪些指标算出 */
export function formulaOf(rt: OntologyRuntime, m: RuntimeMetric): TrustFormula | undefined {
  const def = m.def;
  if (def.type === "ratio" && def.numerator && def.denominator) {
    const num = measureOf(rt, m, def.numerator);
    const den = measureOf(rt, m, def.denominator);
    if (!num || !den) return undefined;
    const money = (x: typeof num) => !!x.property && rt.types.get(x.onType)?.properties.find((p) => p.name === x.property)?.type === "currency";
    const mon = { ...(money(num) ? { numerator: true as const } : {}), ...(money(den) ? { denominator: true as const } : {}) };
    return { kind: "ratio", numerator: num.title || num.name, denominator: den.title || den.name, ...(def.multiplier && def.multiplier !== 1 ? { multiplier: def.multiplier } : {}), ...(Object.keys(mon).length ? { money: mon } : {}) };
  }
  if (def.type === "derived") {
    const parts = depsOf(rt, m).map((d) => d.def.title || d.name);
    return parts.length ? { kind: "derived", parts } : undefined;
  }
  const x = def.measure ? measureOf(rt, m, def.measure) : null;
  if (!x) return undefined;
  const t = rt.types.get(x.onType);
  const prop = x.property ? t?.properties.find((p) => p.name === x.property) : undefined;
  return {
    kind: "agg",
    agg: x.agg,
    measure: x.title || x.name,
    on: t?.title || x.onType,
    ...(x.property ? { property: prop?.title || x.property } : {}),
    ...(x.description ? { condition: x.description } : {}),
  };
}

/** 期间对这个指标有没有用：度量（或它所在的类型）有时间属性才按期间切；库存这类「现在的数」没有 */
export function periodApplies(rt: OntologyRuntime, m: RuntimeMetric): boolean {
  const ms = baseMeasures(rt, m);
  if (!ms.length || ms.some((x) => !x)) return true;
  return ms.some((x) => !!((x as { time?: string }).time ?? rt.types.get(x!.onType)?.timeProperty));
}

/** 条件筛选（{ spend: { ">": 100 } }）写成「> 100」；维度值原样（对象编号在出处里换成名字） */
function filterValues(v: unknown): string[] {
  const list = filterValueList(v);
  if (list.length || !v || typeof v !== "object" || Array.isArray(v)) return list;
  return Object.entries(v as Record<string, unknown>).map(([op, x]) => `${op} ${String(x)}`);
}

export function metricTrustOf(
  rt: OntologyRuntime,
  metricName: string,
  period: string | DateRange,
  given: Record<string, unknown> | undefined,
  trace: MetricResultTrace,
  basis?: TrustBasis,
): MetricTrustDetails | null {
  const m = rt.metrics.get(metricName);
  if (!m) return null;
  const onType = baseMeasures(rt, m)[0]?.onType;
  const filters = trace.compute.filters ?? given ?? {};
  // 维度值写业务名（选项的 label：平台「meta」→「Meta」）；对象编号在出处里另换成名字
  const label = (key: string, x: string) => (key === "segment" || !onType ? x : dimensionValueLabel(rt, onType, key, x));
  const list = Object.entries(filters).map(([key, v]) => ({ key, title: key === "segment" || !onType ? key : dimensionTitle(rt, onType, key), values: filterValues(v).map((x) => label(key, x)) }));
  const formula = formulaOf(rt, m);
  return {
    kind: "metric_trust",
    v: 1,
    ...(formula ? { formula } : {}),
    period: {
      arg: typeof period === "string" ? period : { from: String(period?.from ?? ""), to: String(period?.to ?? "") },
      applies: periodApplies(rt, m),
      weekStart: rt.settings.weekStart === "sunday" ? "sunday" : "monday",
      tzSource: m.def.timezone ? "metric" : rt.settings.timezone ? "ontology" : "default",
    },
    ...(list.length ? { filters: list } : {}),
    ...(trace.featured ? { featured: trace.featured } : {}),
    ...(trace.sample ? { sample: trace.sample } : {}),
    ...(basis ? { basis } : {}),
    ...(trace.premises?.length ? { premises: trace.premises } : {}),
  };
}

type Candidate = { _oid: string; type: string; title: string; detail?: Record<string, unknown> };

const STOCK_PROP = /inventory|stock|available|quantity|qty/i;
/**
 * 对象的区分信息（按类型定义从 detail 里认，detail 的键是属性标题）：主键的值当链接名、第一个单选当状态、
 * 名字像库存的数量属性当件数。认不出的不写（界面就只写状态或只写名字）
 */
export function objectFacts(t: RuntimeType | undefined, detail: Record<string, unknown> | undefined): Pick<TrustObject, "handle" | "status" | "stock"> {
  if (!t || !detail) return {};
  const valueOf = (p: { name: string; title?: string }) => detail[p.title || p.name];
  const props = t.properties.filter((p) => !p.retired);
  const pk = t.primaryKey.length === 1 ? props.find((p) => p.name === t.primaryKey[0]) : undefined;
  const handle = pk ? valueOf(pk) : undefined;
  const status = props.find((p) => p.type === "single_select" && typeof valueOf(p) === "string");
  const stock = props.find((p) => p.type === "number" && STOCK_PROP.test(p.name) && typeof valueOf(p) === "number");
  return {
    ...(typeof handle === "string" && handle.trim() ? { handle } : {}),
    ...(status ? { status: String(valueOf(status)) } : {}),
    ...(stock ? { stock: valueOf(stock) as number } : {}),
  };
}

const asObject = (rt: OntologyRuntime, c: Candidate): TrustObject => ({ oid: c._oid, title: c.title, type: c.type, ...(c.detail ? { detail: c.detail } : {}), ...objectFacts(rt.types.get(c.type), c.detail) });
/** 同名的其他几件最多列这么多（改的时候给的选项） */
const ALTERNATIVES_MAX = 6;

/** 同名的其他几件最多等这么久（点「改」时才取，只读；超时、出错就不列，不影响回答） */
export const SAME_NAME_TIMEOUT_MS = 8000;

/**
 * 按主推记录认出一件后，同名的其他几件（「改」里能换成哪件；真实模型走查 10-16：按记录认出时「改」里只有全店）：
 * 按标题在同一类型里只读找一次，只留标题完全相同的。超时或出错返回空数组。
 */
export async function sameNameAlternatives(ctx: Context, rt: OntologyRuntime, picked: TrustObject, signal?: AbortSignal): Promise<TrustObject[]> {
  if (!picked.title.trim()) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { resolveEntity } = await import("./resolve.ts");
    const limit = AbortSignal.timeout(SAME_NAME_TIMEOUT_MS);
    const s = signal ? AbortSignal.any([signal, limit]) : limit;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), SAME_NAME_TIMEOUT_MS + 100)));
    const r = await Promise.race([resolveEntity(ctx, rt, { text: picked.title, type: picked.type, limit: ALTERNATIVES_MAX + 2, signal: s }), late]);
    return r.candidates
      .filter((c) => c._oid !== picked.oid && c.type === picked.type && c.title === picked.title)
      .slice(0, ALTERNATIVES_MAX)
      .map((c) => asObject(rt, c));
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** resolve_entity 按主推记录认的对象：record = 直接按记录给出（只有一件时才算替用户定了）；pick = 同名几件里按记录选了一件 */
export function resolveTrustOf(rt: OntologyRuntime, via: "record" | "pick", record: TrustRecord, candidates: Candidate[]): ResolveTrustDetails | null {
  if (!candidates.length) return null;
  if (via === "record" && candidates.length !== 1) return null;
  return { kind: "resolve_trust", v: 1, featured: { via, record, picked: [asObject(rt, candidates[0])], alternatives: via === "pick" ? candidates.slice(1, 1 + ALTERNATIVES_MAX).map((c) => asObject(rt, c)) : [] } };
}
