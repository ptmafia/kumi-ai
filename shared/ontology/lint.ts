/**
 * 结构 lint（构建调研 §4.5 第 1 层的确定性部分）：构建时每次跑，给搭建模式和界面看「哪里还不好」。
 * 输入可以是还没写完的草稿（字段可能缺），所以每一项都防御性地读。
 * 与 validateDef 有重叠（缺主键、敏感属性、指标引用）：validateDef 管「能不能发布」，lint 管「好不好用」，两边各自完整。
 */
import { msg } from "../i18n/index.ts";
import { issue, type Issue } from "./issues.ts";
import { isMetricReuse, type MetricDef, type OntologyDef } from "./types.ts";
import { sourcePlatform } from "./standard-actions.ts";

/** 含糊命名：只看名字本身（不含前缀） */
export const VAGUE_NAMES = new Set(["value", "type", "date", "data", "info", "item", "items", "field", "misc", "other", "temp", "tmp", "flag", "number"]);

/** lintDef 不知道公共本体：场景里引用公共本体的度量、指标、维度在这几条上会误报，场景用 validateDef 里带范围的同名检查（发布检查、写入前检查都按它过滤） */
export const SCOPE_BLIND_LINT = new Set(["lint_unknown_measure", "lint_unknown_metric", "lint_unknown_dimension"]);
/** 按本体层级过滤后的 lintDef：场景去掉不知道公共本体的那几条 */
export function scopedLint(def: OntologyDef, layer: "core" | "scenario"): Issue[] {
  const all = lintDef(def);
  return layer === "core" ? all : all.filter((i) => !SCOPE_BLIND_LINT.has(i.code));
}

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

  // 5. 孤立类型：既没有关系，也没有被度量、验证规则、动作、说明用到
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
    // 和 validate 同一个口径：分子、分母任一边的类型认得这个维度就行（比率、带归因的比率按两边对齐）
    const bases = [m.measure ?? m.numerator, m.denominator].map((n) => measures.find((x) => x.name === n)).map((b) => (b ? types.find((x) => x.name === b.on) : undefined)).filter((x): x is NonNullable<typeof x> => !!x);
    for (const t of bases.slice(0, 1))
      for (const d of m.dimensions ?? []) {
        // 和 validate / 运行时同一套拆法：类型、关系名可能带场景前缀（member_points.member），先整体比，再按最后一个点拆
        // （真实模型走查 10 阻断 1：按第一个点拆，「member_points.member.dengji」永远对不上）
        const dot = d.lastIndexOf(".");
        const heads = dot > 0 ? [d, d.slice(0, dot)] : [d];
        const known =
          d === "date" ||
          bases.some((b) => (b.properties ?? []).some((p) => p.name === d)) ||
          heads.some((head) => types.some((x) => x.name === head || local(x.name) === head) || links.some((l) => l.name === head || local(l.name) === head));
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
  // 只认字符串（草稿暂时不合法时说明可能是别的类型，不抛错）
  const blank = (s: unknown) => typeof s !== "string" || !s.trim();
  const listed = (xs: { title?: string; name: string }[]) => xs.map((x) => x.title || x.name).join(" · ");
  const missing: [string, string, { title?: string; name: string }[]][] = [
    ["types", msg("{n} 个对象类型还没有业务说明：{names}。补一句话，不懂技术的同事才知道它是什么"), types.filter((t) => !t.retired && blank(t.description))],
    ["links", msg("{n} 条关系还没有业务说明：{names}。补一句话，说清两边为什么连在一起"), links.filter((l) => blank(l.description)).map((l) => ({ name: l.name, title: `${typeTitleOf(types, l.from)} → ${typeTitleOf(types, l.to)}` }))],
    ["metrics", msg("{n} 个指标还没有业务说明：{names}。补一句话，说清它回答什么问题"), metrics.filter((m) => blank(m.description))],
    ["constraints", msg("{n} 条验证规则还没有业务说明：{names}。补一句话，说清为什么有这条规定"), (def.constraints ?? []).filter((c) => blank(c.description)).map((c) => ({ name: c.name, title: c.message }))],
  ];
  for (const [path, message, xs] of missing) if (xs.length) warn("lint_no_description", path, message, { n: xs.length, names: listed(xs) });

  // 10. 系统孤岛（计划 M2-3；构建调研 §4.1「推断出来的是源数据的形状」）：两个类型的主键和标题属性一样、属性也大半相同，
  //     多半是同一种东西按平台各建了一个。应该合成一个类型，各平台作为它的不同来源
  const keyOf = (t: { primaryKey?: string[]; titleProperty?: string }) => `${[...(t.primaryKey ?? [])].sort().join(",")}|${t.titleProperty ?? ""}`;
  const live = types.filter((t) => !t.retired && t.primaryKey?.length && t.primaryKey[0] !== "_auto");
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (keyOf(a) !== keyOf(b) || (a.kind ?? "entity") !== (b.kind ?? "entity")) continue;
      const pa = new Set((a.properties ?? []).map((p) => p.name));
      const pb = (b.properties ?? []).map((p) => p.name);
      const inter = pb.filter((n) => pa.has(n)).length;
      if (inter / (pa.size + pb.length - inter || 1) >= 0.6)
        warn("lint_silo", `types.${b.name}`, msg("「{a}」和「{b}」的编号、名称和属性几乎一样，像是同一种东西建了两次：合成一个类型，各平台作为它的不同来源"), { a: a.title || a.name, b: b.title || b.name });
    }

  // 11. 冗余属性：同一类型里两个属性标题一样，或者在每个来源里都取自同一个字段
  for (const t of types) {
    const props = (t.properties ?? []).filter((p) => !p.retired);
    const sources = t.sources ?? [];
    for (let i = 0; i < props.length; i++)
      for (let j = i + 1; j < props.length; j++) {
        const a = props[i];
        const b = props[j];
        const sameTitle = !!a.title?.trim() && a.title.trim().toLowerCase() === b.title?.trim().toLowerCase();
        const sameSource = sources.length > 0 && sources.every((s) => s.map?.[a.name] !== undefined && JSON.stringify(s.map[a.name]) === JSON.stringify(s.map?.[b.name]));
        if (sameTitle || sameSource)
          warn("lint_redundant_property", `types.${t.name}.properties.${b.name}`, sameTitle ? msg("「{type}」里「{a}」和「{b}」标题一样，看起来是重复的属性：留一个，或者改个能区分的标题") : msg("「{type}」里「{a}」和「{b}」取自来源的同一个字段，是重复的属性：留一个就够了"), { type: t.title || t.name, a: a.name, b: b.name });
      }
  }

  // 12. 指标缺回补窗口：Meta、Google Ads、GA4 最近几天的数字之后还会变（归因回补、数据处理延迟）。
  //     看结构字段 restatementDays（不回补写 0），不看说明文字用什么语言、怎么写（审计 #124）
  const RESTATING = new Set(["meta", "google_ads", "ga4"]);
  const typePlatforms = (name: string | undefined) => {
    const t = types.find((x) => x.name === name || local(x.name) === name);
    return (t?.sources ?? []).map((s) => sourcePlatform(s));
  };
  const restating = metrics.filter((m) => {
    if (typeof m.restatementDays === "number") return false;
    const ms = [m.measure, m.numerator, m.denominator].filter(Boolean).map((n) => measures.find((x) => x.name === n || x.name === local(n!)));
    const platforms = ms.flatMap((x) => typePlatforms(x?.on));
    return platforms.some((p) => RESTATING.has(p));
  });
  if (restating.length)
    warn("lint_no_backfill_note", "metrics", msg("{n} 个指标的数据来自广告平台或 GA4，最近几天的数字之后还会变（平台回补）：{names}。请 Kumi 给这些指标写上回补天数（不回补写 0）"), { n: restating.length, names: listed(restating) });
  return out;
}

const typeTitleOf = (types: { name: string; title?: string }[], name: string) => types.find((t) => t.name === name)?.title || name;
