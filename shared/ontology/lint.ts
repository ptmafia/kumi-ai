/**
 * 结构 lint（构建调研 §4.5 第 1 层的确定性部分）：构建时每次跑，给构建助手和界面看「哪里还不好」。
 * 输入可以是还没写完的草稿（字段可能缺），所以每一项都防御性地读。
 * 与 validateDef 有重叠（缺主键、敏感属性、指标引用）：validateDef 管「能不能发布」，lint 管「好不好用」，两边各自完整。
 */
import { msg } from "../i18n/index.ts";
import { issue, type Issue } from "./issues.ts";
import { isMetricReuse, type MetricDef, type OntologyDef } from "./types.ts";

/** 含糊命名：只看名字本身（不含前缀） */
export const VAGUE_NAMES = new Set(["value", "type", "date", "data", "info", "item", "items", "field", "misc", "other", "temp", "tmp", "flag", "number"]);

export function lintDef(def: OntologyDef): Issue[] {
  const out: Issue[] = [];
  const warn = (code: string, path: string, message: string, params?: Issue["params"]) => out.push(issue(code, path, message, params, "warn"));
  const err = (code: string, path: string, message: string, params?: Issue["params"]) => out.push(issue(code, path, message, params, "error"));
  const types = def.types ?? [];
  const links = def.links ?? [];
  const measures = def.measures ?? [];
  const metrics = (def.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[];
  const local = (n: string) => n.slice(n.indexOf(".") + 1);

  // 1. 没有主键或标题属性
  for (const t of types) {
    const p0 = `types.${t.name}`;
    if (!t.primaryKey?.length) err("lint_no_pk", p0, msg("类型「{type}」没有主键"), { type: t.name });
    if (!t.titleProperty) err("lint_no_title", p0, msg("类型「{type}」没有标题属性"), { type: t.name });
    // 8. 敏感属性
    for (const p of t.properties ?? []) if (p.pii === "sensitive") err("lint_sensitive", `${p0}.properties.${p.name}`, msg("属性「{name}」是敏感信息（健康、宗教等），本体不能存敏感信息"), { name: p.name });
  }
  for (const [ct, ext] of Object.entries(def.extends ?? {}))
    for (const p of ext.properties ?? []) if (p.pii === "sensitive") err("lint_sensitive", `extends.${ct}.properties.${p.name}`, msg("属性「{name}」是敏感信息（健康、宗教等），本体不能存敏感信息"), { name: p.name });

  // 2. 关系没写依据
  for (const l of links) {
    if (!l.basis) err("lint_no_basis", `links.${l.name}`, msg("关系「{name}」没写依据（外键、ID 映射规则或人工）"), { name: l.name });
    else if (l.basis === "foreign_key" && !l.foreignKey) err("lint_no_basis", `links.${l.name}`, msg("关系「{name}」按外键建立，要写 foreignKey"), { name: l.name });
  }

  // 3. 指标缺时区 / 币种
  for (const m of metrics) {
    const p0 = `metrics.${m.name}`;
    if (!m.timezone) err("lint_no_timezone", p0, msg("指标「{name}」缺时区"), { name: m.name });
    if (m.format === "currency" && !m.currency) err("lint_no_currency", p0, msg("指标「{name}」是金额，缺币种"), { name: m.name });
  }

  // 4. 含糊命名
  const vague = (n: string | undefined, path: string) => {
    if (n && VAGUE_NAMES.has(local(n))) warn("lint_vague_name", path, msg("「{name}」这个名字太含糊，换一个能看出含义的名字（例如 order_date、spend_amount）"), { name: n });
  };
  for (const t of types) {
    vague(t.name, `types.${t.name}`);
    for (const p of t.properties ?? []) vague(p.name, `types.${t.name}.properties.${p.name}`);
  }
  for (const m of metrics) vague(m.name, `metrics.${m.name}`);
  for (const m of measures) vague(m.name, `measures.${m.name}`);

  // 5. 孤立类型：既没有关系，也没有被度量、约束、动作、说明用到
  if (types.length > 1) {
    const used = new Set<string>();
    for (const l of links) used.add(l.from).add(l.to);
    for (const m of measures) used.add(m.on);
    for (const c of def.constraints ?? []) used.add(c.on);
    for (const a of def.actions ?? []) if (a.on) used.add(a.on);
    for (const g of def.guidance ?? []) if (g.on) used.add(g.on);
    for (const t of types) if (!used.has(t.name) && !used.has(local(t.name))) warn("lint_orphan", `types.${t.name}`, msg("类型「{type}」和其他类型没有关系，也没有指标用到它"), { type: t.name });
  }

  // 6. 指标引用不存在的度量或维度
  const measureNames = new Set(measures.map((m) => m.name));
  const metricNames = new Set(metrics.map((m) => m.name));
  for (const m of metrics) {
    const p0 = `metrics.${m.name}`;
    for (const f of ["measure", "numerator", "denominator"] as const) {
      const n = m[f];
      if (n && !measureNames.has(n) && !measureNames.has(local(n))) err("lint_unknown_measure", `${p0}.${f}`, msg("找不到度量「{name}」"), { name: n });
    }
    if (m.counterpart && !metricNames.has(m.counterpart)) err("lint_unknown_metric", `${p0}.counterpart`, msg("找不到指标「{name}」"), { name: m.counterpart });
    const base = measures.find((x) => x.name === (m.measure ?? m.numerator));
    const t = base ? types.find((x) => x.name === base.on) : undefined;
    if (t)
      for (const d of m.dimensions ?? []) {
        const head = d.split(".")[0];
        const known =
          d === "date" ||
          (t.properties ?? []).some((p) => p.name === d) ||
          types.some((x) => x.name === head || local(x.name) === head) ||
          links.some((l) => l.name === head);
        if (!known) err("lint_unknown_dimension", `${p0}.dimensions`, msg("指标「{name}」的维度「{dim}」对不上属性或关系"), { name: m.name, dim: d });
      }
  }

  // 7. 同义重复的指标没写 variantOf：标题相同、同义词重叠，或口径相同（同一度量 / 同一分子分母）
  const sig = (m: MetricDef) => (m.type === "simple" ? `s:${m.measure}` : m.type === "ratio" ? `r:${m.numerator}/${m.denominator}` : `d:${m.expr}`);
  const words = (m: MetricDef) => new Set([m.title, ...(m.synonyms ?? [])].map((s) => s?.trim().toLowerCase()).filter(Boolean));
  for (let i = 0; i < metrics.length; i++)
    for (let j = i + 1; j < metrics.length; j++) {
      const a = metrics[i];
      const b = metrics[j];
      if (a.variantOf === b.name || b.variantOf === a.name || (a.variantOf && a.variantOf === b.variantOf)) continue;
      const wa = words(a);
      const overlap = [...words(b)].some((w) => wa.has(w));
      const samePerspective = a.perspective === b.perspective;
      if (overlap || (samePerspective && sig(a) === sig(b)))
        warn("lint_duplicate_metric", `metrics.${b.name}`, msg("指标「{a}」和「{b}」看起来是同一个指标：如果是另一个口径，在其中一个上写 variantOf、口径标签和原因"), { a: a.name, b: b.name });
    }

  // 9. 缺业务说明（计划 §F.1）：本体也给人看，不懂技术的同事要读得懂。每类一条，列出标题；只提醒，不阻止发布
  const blank = (s: string | undefined) => !s?.trim();
  const listed = (xs: { title?: string; name: string }[]) => xs.map((x) => x.title || x.name).join(" · ");
  const missing: [string, string, { title?: string; name: string }[]][] = [
    ["types", msg("{n} 个对象类型还没有业务说明：{names}。补一句话，不懂技术的同事才知道它是什么"), types.filter((t) => !t.retired && blank(t.description))],
    ["links", msg("{n} 条关系还没有业务说明：{names}。补一句话，说清两边为什么连在一起"), links.filter((l) => blank(l.description)).map((l) => ({ name: l.name, title: `${typeTitleOf(types, l.from)} → ${typeTitleOf(types, l.to)}` }))],
    ["metrics", msg("{n} 个指标还没有业务说明：{names}。补一句话，说清它回答什么问题"), metrics.filter((m) => blank(m.description))],
    ["constraints", msg("{n} 条约束还没有业务说明：{names}。补一句话，说清为什么有这条规定"), (def.constraints ?? []).filter((c) => blank(c.description)).map((c) => ({ name: c.name, title: c.message }))],
  ];
  for (const [path, message, xs] of missing) if (xs.length) warn("lint_no_description", path, message, { n: xs.length, names: listed(xs) });
  return out;
}

const typeTitleOf = (types: { name: string; title?: string }[], name: string) => types.find((t) => t.name === name)?.title || name;
