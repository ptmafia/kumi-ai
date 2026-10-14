/**
 * 把数据包 / 模板的片段合并进公共本体草稿（计划 M2-2「合并函数放在 diff.ts 旁边」）。只增不删、不改用户写的东西：
 * - 类型：没有的整个加上；已有的只补缺的属性、来源、同义词，空着的说明补上；单选属性的选项取并集（只放宽）。
 *   以 campaign 为公共类型：Meta 与 Google Ads 是同一个类型的两个来源。
 * - 来源：同 id 的来源如果是数据包管的（带 pack 标记、同一平台），换成新片段里的（数据包升级）；用户自己写的来源不动。
 * - 关系、度量、指标、验证规则、说明、动作：按名字，没有的才加；已有的一律不覆盖（口径由人定）。
 *   例外：同名的集成动作（P1 N3）补上还没有的平台绑定（按标准写动作名）——Meta 与 Google Ads 的包各带自己平台的绑定。
 * mergeFragment 产出 ChangeOp[]（diffDefs 算），给变更清单 / 自动应用分类用。纯函数、前后端共用。
 */
import { sameJson } from "./hash.ts";
import { diffDefs } from "./diff.ts";
import { isMetricReuse, metricKey, type ChangeOp, type MetricDef, type ObjectTypeDef, type OntologyDef, type PropertyDef } from "./types.ts";

const clone = <T>(x: T): T => structuredClone(x);
const blank = (s: string | undefined) => !s?.trim();
const union = (a: string[] | undefined, b: string[] | undefined) => {
  const out = [...(a ?? [])];
  for (const x of b ?? []) if (!out.includes(x)) out.push(x);
  return out;
};

function mergeProperty(p: PropertyDef, f: PropertyDef): PropertyDef {
  const out = { ...p };
  if (blank(out.description) && f.description) out.description = f.description;
  if (f.synonyms?.length) {
    const s = union(p.synonyms, f.synonyms);
    if (s.length) out.synonyms = s;
  }
  if (p.type === f.type && (p.type === "single_select" || p.type === "multi_select") && f.options?.length) {
    const opts = [...(p.options ?? [])];
    for (const o of f.options) if (!opts.some((x) => x.value === o.value)) opts.push(clone(o));
    out.options = opts;
  }
  return out;
}

function mergeType(t: ObjectTypeDef, f: ObjectTypeDef): ObjectTypeDef {
  const out = clone(t);
  if (blank(out.description) && f.description) out.description = f.description;
  if (f.synonyms?.length) out.synonyms = union(t.synonyms, f.synonyms);
  for (const fp of f.properties) {
    const i = out.properties.findIndex((p) => p.name === fp.name);
    if (i < 0) out.properties.push(clone(fp));
    else out.properties[i] = mergeProperty(out.properties[i], fp);
  }
  if (f.sources?.length) {
    const sources = out.sources ? [...out.sources] : [];
    for (const fs of f.sources) {
      const i = sources.findIndex((s) => s.id === fs.id);
      if (i < 0) sources.push(clone(fs));
      else if (sources[i].pack && sources[i].pack!.platform === fs.pack?.platform && !sameJson(sources[i], fs)) sources[i] = clone(fs);
    }
    out.sources = sources;
  }
  return out;
}

/** 按名字（指标按 metricKey）补上没有的条目 */
function addMissing<T>(into: T[], from: T[] | undefined, key: (x: T) => string): T[] {
  const have = new Set(into.map(key));
  const out = [...into];
  for (const x of from ?? []) if (!have.has(key(x))) out.push(clone(x));
  return out;
}

export function mergeDefs(core: OntologyDef, fragment: OntologyDef): OntologyDef {
  const out = clone(core);
  for (const ft of fragment.types) {
    const i = out.types.findIndex((t) => t.name === ft.name);
    if (i < 0) out.types.push(clone(ft));
    else out.types[i] = mergeType(out.types[i], ft);
  }
  const byName = (x: { name: string }) => x.name;
  out.links = addMissing(out.links, fragment.links, byName);
  out.constraints = addMissing(out.constraints, fragment.constraints, byName);
  out.guidance = addMissing(out.guidance, fragment.guidance, byName);
  out.measures = addMissing(out.measures, fragment.measures, byName);
  out.metrics = addMissing(out.metrics, fragment.metrics, metricKey);
  out.actions = addMissing(out.actions, fragment.actions, byName).map((a) => {
    const f = fragment.actions.find((x) => x.name === a.name);
    if (!f || a.kind !== "integration" || f.kind !== "integration" || !f.integration?.length) return a;
    const have = new Set((a.integration ?? []).map((b) => b.standard));
    const extra = f.integration.filter((b) => !have.has(b.standard));
    return extra.length ? { ...a, integration: [...(a.integration ?? []), ...clone(extra)] } : a;
  });
  // 分群（P1 N1）：同名的不覆盖
  if (fragment.segments?.length) out.segments = addMissing(out.segments ?? [], fragment.segments, byName);
  if (blank(out.description) && fragment.description) out.description = fragment.description;
  return out;
}

/**
 * 把片段（模板）合并进已有的本体：mergeDefs，再去掉片段带来的、用到的指标不能按分群类型分组的分群（validate.ts 的 segment_metric_dimension）。
 * 已有的同名指标不覆盖，它可能没有模板指标的维度（例如没有「营销活动」），这时模板的分群带进来本体就发布不了
 * （门槛种子 10-14：公共本体已有维度只有 platform / campaign / date 的「花费」，套 DTC 模板带进「本月预算快花完」，发布被挡）。
 * 本体原有的分群不动。
 */
export function mergeIntoExisting(core: OntologyDef, fragment: OntologyDef): OntologyDef {
  const out = mergeDefs(core, fragment);
  if (!out.segments?.length) return out;
  const own = new Set((core.segments ?? []).map((g) => g.name));
  const dimsOf = new Map(out.metrics.filter((m) => !isMetricReuse(m)).map((m) => [(m as MetricDef).name, (m as MetricDef).dimensions ?? []]));
  const fits = (g: NonNullable<OntologyDef["segments"]>[number]) =>
    own.has(g.name) || [...g.where.matchAll(/(?:metric|daysInRow)\(\s*['"]([^'"]+)['"]/g)].every((r) => !dimsOf.has(r[1]) || dimsOf.get(r[1])!.includes(g.on));
  out.segments = out.segments.filter(fits);
  return out;
}

/** 片段合并进公共本体草稿要做的变更（只有 add / update，没有 remove） */
export function mergeFragment(core: OntologyDef, fragment: OntologyDef): ChangeOp[] {
  return diffDefs(core, mergeDefs(core, fragment));
}
