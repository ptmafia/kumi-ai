/**
 * 只绑场景时，场景看得到哪些公共本体的指标（设计 §4.1「场景引用的公共类型自动可见……指标按绑定范围裁剪」；真实模型走查 10 阻断 2）。
 * 运行时（server/ontology/runtime.ts loadRuntime）与可答性检查（shared/ontology/answerability.ts）共用这一套判断，
 * 「检查说能答」与「绑定后的 Agent 调得到」不会再对不上。
 *
 * 看得到 = 场景显式复用（{ reuse }）的公共指标，加上全部度量都落在场景 uses 引用的公共类型上的公共指标（derived 按引用的指标展开）。
 * 度量找不到、引用的指标找不到的，不算看得到（显式复用的照样算，算不出来时运行时报「暂不可算」）。
 */
import { identifiersIn } from "./version.ts";
import { isMetricReuse, type MetricDef, type ObjectTypeDef, type OntologyDef } from "./types.ts";

/** 场景看得到的公共指标名 */
export function coreMetricsInScope(scenario: OntologyDef, core: OntologyDef | null | undefined): Set<string> {
  if (!core) return new Set();
  const uses = new Set(scenario.uses ?? []);
  const metrics = new Map((core.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => [(m as MetricDef).name, m as MetricDef]));
  const measureOn = new Map((core.measures ?? []).map((m) => [m.name, m.on]));
  const memo = new Map<string, boolean>();
  const visible = (name: string, depth: number): boolean => {
    const known = memo.get(name);
    if (known !== undefined) return known;
    const m = metrics.get(name);
    if (!m || depth > 4) return false;
    memo.set(name, false); // 防环
    let ok: boolean;
    if (m.type === "derived") {
      const deps = identifiersIn(m.expr ?? "").filter((id) => metrics.has(id));
      ok = deps.length > 0 && deps.every((d) => visible(d, depth + 1));
    } else {
      const ms = [m.measure, m.numerator, m.denominator].filter((x): x is string => !!x);
      ok = ms.length > 0 && ms.every((x) => uses.has(measureOn.get(x) ?? ""));
    }
    memo.set(name, ok);
    return ok;
  };
  const out = new Set<string>();
  for (const m of scenario.metrics ?? []) if (isMetricReuse(m) && metrics.has(m.reuse)) out.add(m.reuse);
  for (const name of metrics.keys()) if (visible(name, 0)) out.add(name);
  return out;
}

/** 公共指标对场景不可见时，它用到的、场景还没引用的公共类型（给「先引用 X」的提示用） */
export function missingUsesFor(scenario: OntologyDef, core: OntologyDef | null | undefined, metric: string): string[] {
  if (!core) return [];
  const uses = new Set(scenario.uses ?? []);
  const metrics = new Map((core.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => [(m as MetricDef).name, m as MetricDef]));
  const measureOn = new Map((core.measures ?? []).map((m) => [m.name, m.on]));
  const out = new Set<string>();
  const walk = (name: string, depth: number) => {
    const m = metrics.get(name);
    if (!m || depth > 4) return;
    if (m.type === "derived") for (const id of identifiersIn(m.expr ?? "")) walk(id, depth + 1);
    else for (const x of [m.measure, m.numerator, m.denominator]) {
      const on = x ? measureOn.get(x) : undefined;
      if (on && !uses.has(on)) out.add(on);
    }
  };
  walk(metric, 0);
  return [...out];
}

/**
 * 场景里要新建的类型，在公共本体里是不是已经有一份（走查 10 严重 4：场景引用了公共本体的门店 / 门店活动，又从同一份表建了一份）：
 * 名字（去掉场景前缀）相同、标题相同，或主键相同且属性大半相同。有就返回公共本体那个类型。
 */
export function coreTwinOf(core: OntologyDef | null | undefined, t: Pick<ObjectTypeDef, "name" | "title" | "primaryKey" | "properties">): ObjectTypeDef | null {
  if (!core) return null;
  const local = t.name.includes(".") ? t.name.slice(t.name.indexOf(".") + 1) : t.name;
  const title = (t.title ?? "").trim();
  const pk = [...(t.primaryKey ?? [])].sort().join(",");
  const props = new Set((t.properties ?? []).map((p) => p.name));
  for (const c of core.types ?? []) {
    if (c.retired) continue;
    if (c.name === local || (title && (c.title ?? "").trim() === title)) return c;
    const cpk = [...(c.primaryKey ?? [])].sort().join(",");
    if (!pk || pk === "_auto" || pk !== cpk) continue;
    const overlap = (c.properties ?? []).filter((p) => props.has(p.name)).length;
    if (overlap / Math.max(1, Math.min(props.size, (c.properties ?? []).length)) >= 0.6) return c;
  }
  return null;
}
