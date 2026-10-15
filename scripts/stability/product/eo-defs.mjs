// 本体规模用例的定义：45 类型场景（tests/fixtures mediumDef 改名到场景前缀 + 验证规则 + 说明）与 4 类型小本体
import { mediumDef } from "../../../tests/fixtures/ontology/map-fixtures.ts";

function prefixDef(def, slug, { native = false } = {}) {
  const p = (n) => `${slug}.${n}`;
  const types = def.types.map((t) => {
    const x = { ...t, name: p(t.name) };
    if (native) { delete x.sources; x.origin = "native"; x.storage = "stored"; }
    return x;
  });
  const links = def.links.map((l) => ({ ...l, from: p(l.from), to: p(l.to) }));
  const measures = def.measures.map((m) => ({ ...m, on: p(m.on) }));
  return { ...def, types, links, measures };
}

export function scaleDef(slug, o = {}) {
  const d = prefixDef(mediumDef(), slug, o);
  // 每 3 个类型一条验证规则（15 条），每 5 个一条说明
  d.constraints = d.types.filter((_, i) => i % 3 === 0).map((t, i) => ({ name: `c${i + 1}`, title: `${t.title}金额不能为负`, on: t.name, check: "amount >= 0", severity: i % 2 ? "error" : "warn", message: `${t.title}的金额不能是负数` }));
  d.guidance = d.types.filter((_, i) => i % 5 === 0).map((t, i) => ({ name: `g${i + 1}`, text: `问到${t.title}时，金额按人民币元计。`, on: t.name, triggers: [t.title.slice(0, 8)] }));
  return d;
}

export function smallDef(slug) {
  const d = scaleDef(slug, { native: true });
  const keep = new Set(d.types.slice(0, 4).map((t) => t.name));
  d.types = d.types.filter((t) => keep.has(t.name));
  d.links = d.links.filter((l) => keep.has(l.from) && keep.has(l.to));
  d.measures = d.measures.filter((m) => keep.has(m.on));
  const ms = new Set(d.measures.map((m) => m.name));
  d.metrics = d.metrics.filter((m) => (m.measure ? ms.has(m.measure) : ms.has(m.numerator) && ms.has(m.denominator)));
  d.constraints = d.constraints.filter((c) => keep.has(c.on));
  d.guidance = d.guidance.filter((g) => !g.on || keep.has(g.on));
  return d;
}
