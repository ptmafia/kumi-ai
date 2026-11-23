/**
 * 结构校验（设计 §1.1.2、§1.2–§1.6、§1.9「不能发布的情况」里的定义部分）：validateDef(def, { layer, slug, core }) → Issue[]。
 * 输入应先经 schema.ts 的 parseDef（形状对）。这里查名字、引用、场景规则、槽位上限、个人信息与存储。
 * 表达式的解析与类型检查由调用方注入（opts.checkExpr，签名与 expr.ts 的 lintExpr 兼容）；不注入时只查长度。
 */
import { msg } from "../i18n/index.ts";
import { checkContextSpec } from "./context.ts";
import { checkRegex } from "./expr.ts";
import { checkTemplate, isTemplateVar } from "./template.ts";
import { mcpWriteRef, standardWriteAction } from "./standard-actions.ts";
import { issue, type Issue } from "./issues.ts";
import { findType, isValidName, isValidSlug, parseName, resolveName, resolveRef, scopedName, type NameScope } from "./names.ts";
import { SLOT_LIMITS, slotDemand, slotKindOf } from "./slots.ts";
import { AUTO_KEY, REVIEWER_ROLES, SYSTEM_PROPS, isMetricReuse, metricKey, type Layer, type MetricDef, type ObjectTypeDef, type OntologyDef, type PropertyDef } from "./types.ts";
import { identifiersIn } from "./version.ts";
import { isYmd } from "./time.ts";
import { coreMetricsInScope } from "./scope.ts";

export const EXPR_MAX = 1000;
export const GUIDANCE_MAX = 1000;

/** 与 expr.ts 的 ExprScope 结构相同（这里不直接依赖 expr.ts） */
export type ExprCheckScope = {
  props: Record<string, string>;
  old?: boolean;
  params?: Record<string, string> | "any";
  object?: Record<string, string>;
  links?: Record<string, Record<string, string>>;
  /** 分群：metric() / daysInRow() 能用的指标名 */
  metrics?: string[];
  me?: boolean;
  owner?: boolean;
  /** 广告活动：stock()（主推商品现在的可售库存）；商品：stock()（这件商品现在的可售库存） */
  stock?: boolean;
};
export type ExprCheck = (src: string, scope: ExprCheckScope, expect?: "boolean" | "number") => { message: string; params?: Record<string, unknown> }[];

export type ValidateOptions = {
  layer: Layer;
  /** 公共本体固定 "core" */
  slug: string;
  /** 场景校验时传公共本体的已发布定义 */
  core?: OntologyDef | null;
  /** 表达式检查（传 expr.ts 的 lintExpr） */
  checkExpr?: ExprCheck;
  /** 所有者已同意保存的个人信息属性（onto_consents，计划 M2-10）：有同意的不再拒绝 */
  piiConsented?: (type: string, property: string) => boolean;
};

const DATE_TYPES = new Set(["date", "datetime"]);
const SYS = new Set<string>(SYSTEM_PROPS);

/** 正则只允许 RE2 子集（expr.ts 的 checkRegex：不能有反向引用、前后查找、嵌套量词；长度 ≤ 200；能编译） */
export const regexProblem = (src: string): boolean => checkRegex(src) !== null;

const isPointer = (p: unknown) => typeof p === "string" && (p === "" || p.startsWith("/"));

export function validateDef(def: OntologyDef, opts: ValidateOptions): Issue[] {
  const out: Issue[] = [];
  const { layer, slug } = opts;
  const scope: NameScope = { layer, slug, core: opts.core ?? null };
  // 参数缺值时（草稿里字段没写）不让「{name}」这类占位符露出来（真实模型走查 8）
  const add = (code: string, path: string, message: string, params?: Issue["params"]) =>
    out.push(issue(code, path, message, params ? (Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v === undefined || v === null || v === "" ? "—" : v])) as Issue["params"]) : params));
  const checkExpr = (src: string | undefined, path: string, s: ExprCheckScope, expect?: "boolean" | "number") => {
    if (src === undefined) return;
    if (!src.trim()) return add("expr", path, msg("表达式是空的"));
    if (src.length > EXPR_MAX) return add("expr", path, msg("表达式太长：最多 {max} 个字符"), { max: EXPR_MAX });
    for (const e of opts.checkExpr?.(src, s, expect) ?? []) out.push({ code: "expr", severity: "error", path, message: e.message, ...(e.params ? { params: stringParams(e.params) } : {}) });
  };
  const checkName = (name: string, path: string) => {
    if (!isValidName(layer, slug, name)) add("bad_name", path, msg("名字「{name}」不合法：用小写字母开头，只含小写字母、数字和下划线，最多 40 个字"), { name });
  };
  const checkDuplicates = (names: string[], path: string) => {
    const seen = new Set<string>();
    for (const n of names) {
      const k = scopedName(layer, slug, n);
      if (seen.has(k)) add("duplicate", `${path}.${n}`, msg("「{name}」重名了"), { name: n });
      seen.add(k);
    }
  };
  const typeOf = (name: string) => findType(def, scope, name);
  const typePath = (t: string) => `types.${t}`;
  /** 引用的类型找不到；没写类型名时说清是哪一条缺（missing：「验证规则「x」没写作用于哪个类型」之类的源文案，参数 name 是那一条的名字） */
  const unknownType = (name: string | undefined, path: string, missing?: { message: string; name: string }) => {
    if (typeof name !== "string" || !name) return add("missing_type", path, missing?.message ?? msg("「{name}」没写作用于哪个类型"), { name: missing?.name ?? path });
    const r = resolveRef(def, scope, name, "type");
    if (!r.ok && r.reason === "ambiguous") return add("ambiguous_type", path, msg("「{name}」有歧义，可能是：{choices}。写全名区分"), { name, choices: r.candidates.join("、") });
    add("unknown_type", path, msg("找不到类型「{name}」（场景里用公共类型要先在 uses 里引用）"), { name });
  };
  /** 类型的全部属性（场景里引用公共类型时加上本场景对它的扩展） */
  const propsOf = (t: ObjectTypeDef): PropertyDef[] => {
    const ext = layer === "scenario" ? (def.extends?.[t.name]?.properties ?? []) : [];
    return [...t.properties.filter((p) => !p.retired), ...ext.filter((p) => !p.retired)];
  };
  const hasProp = (t: ObjectTypeDef, name: string) => SYS.has(name) || propsOf(t).some((p) => p.name === name);
  const propTypes = (t: ObjectTypeDef) => Object.fromEntries(propsOf(t).map((p) => [p.name, p.type]));
  const linksScope = (t: ObjectTypeDef) => {
    const links: Record<string, Record<string, string>> = {};
    // 场景：公共本体里连着引用类型的关系也算（运行时 linksOf 本来就认，稳定性复测：度量筛选写 exists(link.collaboration_influencer) 被误报「当前对象类型没有关系」）
    const all = layer === "scenario" ? [...def.links, ...(scope.core?.links ?? []).filter((l) => !def.links.some((x) => x.name === l.name))] : def.links;
    for (const l of all) {
      const from = typeOf(l.from);
      const to = typeOf(l.to);
      if (from?.name === t.name && to) links[l.name] = propTypes(to);
      else if (to?.name === t.name && from) links[l.name] = propTypes(from);
    }
    return links;
  };

  if (layer === "scenario" && !isValidSlug(slug)) add("bad_slug", "slug", msg("场景标识「{slug}」不合法：用小写字母开头，只含小写字母、数字和下划线，2–24 个字"), { slug });
  if (layer === "core") {
    if ((def.uses?.length ?? 0) > 0 || Object.keys(def.extends ?? {}).length > 0) add("core_scenario_fields", "uses", msg("公共本体不能有 uses 或 extends，这两项只用在场景里"));
  } else {
    if ((def.identityRules?.length ?? 0) > 0) add("identity_core_only", "identityRules", msg("ID 映射规则只能写在公共本体"));
    for (const u of def.uses ?? []) if (!opts.core?.types.some((t) => t.name === u)) unknownType(u, `uses.${u}`);
  }

  // ── 对象类型 ──
  checkDuplicates(def.types.map((t) => t.name), "types");
  for (const t of def.types) {
    const p0 = typePath(t.name);
    checkName(t.name, p0);
    if (layer === "scenario" && t.origin === "source") add("scenario_source", p0, msg("场景里不能定义来自集成的类型：「{type}」要放进公共本体"), { type: t.name });
    validateProperties(t.properties, `${p0}.properties`);
    const names = new Set(t.properties.filter((p) => !p.retired).map((p) => p.name));
    const isAuto = t.primaryKey.length === 1 && t.primaryKey[0] === AUTO_KEY;
    if (isAuto && t.origin !== "native") add("pk_auto", `${p0}.primaryKey`, msg("只有团队维护的类型才能用自动主键（_auto）"));
    if (t.primaryKey.length < 1 || t.primaryKey.length > 3) add("pk_count", `${p0}.primaryKey`, msg("类型「{type}」的主键要有 1–3 个属性"), { type: t.name });
    else if (!isAuto) for (const k of t.primaryKey) if (!names.has(k)) add("pk_missing", `${p0}.primaryKey`, msg("类型「{type}」的主键「{name}」不是它的属性"), { type: t.name, name: k });
    if (!names.has(t.titleProperty) && !SYS.has(t.titleProperty)) add("title_missing", `${p0}.titleProperty`, msg("类型「{type}」的标题属性「{name}」不是它的属性"), { type: t.name, name: t.titleProperty });
    if (t.kind === "event" && !t.timeProperty) add("time_required", `${p0}.timeProperty`, msg("事件类型「{type}」要指定时间属性"), { type: t.name });
    if (t.timeProperty) {
      const tp = t.properties.find((p) => p.name === t.timeProperty);
      if (!tp || !DATE_TYPES.has(tp.type)) add("time_type", `${p0}.timeProperty`, msg("类型「{type}」的时间属性「{name}」要是日期或日期时间属性"), { type: t.name, name: t.timeProperty });
    }
    for (const group of t.uniques ?? []) for (const n of group) if (!names.has(n)) add("unique_missing", `${p0}.uniques`, msg("类型「{type}」的组合唯一里没有属性「{name}」"), { type: t.name, name: n });
    const demand = slotDemand(t);
    if (demand.u > SLOT_LIMITS.u) add("too_many_uniques", `${p0}.uniques`, msg("类型「{type}」的唯一键最多 {n} 个（属性上的唯一与组合唯一合计）"), { type: t.name, n: SLOT_LIMITS.u });
    if (demand.t > SLOT_LIMITS.t) add("too_many_indexes", `${p0}.properties`, msg("类型「{type}」的文本索引属性最多 {n} 个"), { type: t.name, n: SLOT_LIMITS.t });
    if (demand.n > SLOT_LIMITS.n) add("too_many_indexes", `${p0}.properties`, msg("类型「{type}」的数值索引属性最多 {n} 个"), { type: t.name, n: SLOT_LIMITS.n });
    if (demand.d > SLOT_LIMITS.d) add("too_many_indexes", `${p0}.properties`, msg("类型「{type}」的时间索引属性最多 {n} 个（事件的时间属性占一个）"), { type: t.name, n: SLOT_LIMITS.d });

    // 来源与存储（P0：来源类型只能实时；团队维护的类型不能含个人信息）
    if (t.origin === "native" && (t.sources?.length ?? 0) > 0) add("native_sources", `${p0}.sources`, msg("团队维护的类型「{type}」不能有来源绑定"), { type: t.name });
    if (t.origin === "source") {
      if (!t.sources?.length && layer === "core") add("source_required", `${p0}.sources`, msg("来自集成的类型「{type}」至少要有一个来源"), { type: t.name });
      if (t.storage === "stored") add("stored_unavailable", `${p0}.storage`, msg("来源类型保持实时查询；要存进 Kumi 时在对话里确认同步就行，不用改定义"));
    }
    if (t.origin === "native")
      for (const p of t.properties)
        if (!p.retired && (p.pii === "contact" || p.pii === "personal") && !opts.piiConsented?.(t.name, p.name))
          add("native_pii", `${p0}.properties.${p.name}`, msg("团队维护的类型「{type}」有个人信息属性「{name}」：要工作空间所有者先同意保存"), { type: t.name, name: p.name });
    // 背景信息（shared/ontology/context.ts）：团队维护、有「来源」属性、时间与关联属性存在
    for (const x of checkContextSpec(t, (n) => !!typeOf(n), p0)) add(x.code, x.path, x.message, x.params);
    const ids = new Set<string>();
    for (const s of t.sources ?? []) {
      const sp = `${p0}.sources.${s.id}`;
      if (ids.has(s.id)) add("duplicate", sp, msg("「{name}」重名了"), { name: s.id });
      ids.add(s.id);
      for (const [field, ptr] of [["items", s.items], ["page.param", s.page && s.page.style !== "none" ? s.page.param : undefined], ["page.next", s.page?.next], ["page.hasNext", s.page?.hasNext], ["page.total", s.page?.total], ["page.size", s.page?.size?.param]] as const)
        if (ptr !== undefined && !isPointer(ptr)) add("pointer", sp, msg("来源「{id}」的「{field}」要是 JSON Pointer（以 / 开头）"), { id: s.id, field });
      for (const k of Object.keys(s.map)) if (!names.has(k)) add("source_map_prop", sp, msg("来源「{id}」：类型「{type}」没有属性「{name}」"), { id: s.id, type: t.name, name: k });
      if (!isAuto) for (const k of t.primaryKey) if (!(k in s.map)) add("source_map_pk", sp, msg("来源「{id}」没有给主键属性「{name}」取值"), { id: s.id, name: k });
      for (const m of Object.values(s.map)) {
        if (typeof m === "string" && !isPointer(m)) add("pointer", sp, msg("来源「{id}」的「{field}」要是 JSON Pointer（以 / 开头）"), { id: s.id, field: m });
        if (typeof m === "object" && m && "path" in m) {
          if (!isPointer(m.path)) add("pointer", sp, msg("来源「{id}」的「{field}」要是 JSON Pointer（以 / 开头）"), { id: s.id, field: m.path });
          if (m.regex && regexProblem(m.regex)) add("pattern_bad", sp, msg("「{name}」的正则不合法、超过 200 个字，或用了不支持的写法（反向引用、前后查找、嵌套量词）"), { name: s.id });
        }
      }
      // input 里只能用 setting / range / object / params / page.size；下推筛选的 template 只能用 {{value}}
      for (const e of checkTemplate(s.input, (n) => isTemplateVar(n) && n !== "value")) out.push({ code: "template_var", severity: "error", path: `${sp}.input`, message: e.message, ...(e.params ? { params: stringParams(e.params) } : {}) });
      for (const f of s.filters ?? []) {
        if (!names.has(f.property)) add("source_map_prop", sp, msg("来源「{id}」：类型「{type}」没有属性「{name}」"), { id: s.id, type: t.name, name: f.property });
        for (const e of checkTemplate(f.template ?? "", (n) => n === "value")) out.push({ code: "template_var", severity: "error", path: `${sp}.filters`, message: e.message, ...(e.params ? { params: stringParams(e.params) } : {}) });
      }
      if (s.rangeChunkDays !== undefined && (s.rangeChunkDays < 1 || s.rangeChunkDays > 31)) add("range_chunk", sp, msg("来源「{id}」的按日期切块要在 1–31 天之间"), { id: s.id });
    }
    // 状态流转的 guard
    for (const p of t.properties)
      for (const [i, g] of (p.transitions?.guards ?? []).entries()) checkExpr(g.check, `${p0}.properties.${p.name}.transitions.guards.${i}`, { props: propTypes(t), links: linksScope(t), old: true }, "boolean");
  }

  // ── 场景：uses / extends ──
  if (layer === "scenario") {
    for (const [coreType, ext] of Object.entries(def.extends ?? {})) {
      const p0 = `extends.${coreType}`;
      const ct = opts.core?.types.find((t) => t.name === coreType);
      if (!(def.uses ?? []).includes(coreType) || !ct) {
        add("extends_uses", p0, msg("场景扩展的「{type}」要先在 uses 里引用公共类型"), { type: coreType });
        continue;
      }
      validateProperties(ext.properties, `${p0}.properties`);
      for (const p of ext.properties)
        if (ct.properties.some((c) => c.name === p.name)) add("extension_clash", `${p0}.properties.${p.name}`, msg("扩展属性「{name}」和公共类型「{type}」的属性重名"), { name: p.name, type: coreType });
    }
  }

  // ── 关系 ──
  checkDuplicates(def.links.map((l) => l.name), "links");
  for (const l of def.links) {
    const p0 = `links.${l.name}`;
    checkName(l.name, p0);
    const from = typeOf(l.from);
    const to = typeOf(l.to);
    if (!from) unknownType(l.from, `${p0}.from`, { message: msg("关系「{name}」没写从哪个类型连出（from）"), name: l.name });
    if (!to) unknownType(l.to, `${p0}.to`, { message: msg("关系「{name}」没写连到哪个类型（to）"), name: l.name });
    if (l.basis === "foreign_key") {
      if (!l.foreignKey) add("fk_required", p0, msg("关系「{name}」按外键建立，要写 foreignKey"), { name: l.name });
      else if (from && to) {
        for (const k of l.foreignKey.from) if (!hasProp(from, k)) add("unknown_prop", `${p0}.foreignKey`, msg("类型「{type}」没有属性「{name}」"), { type: from.name, name: k });
        if (l.foreignKey.to.join("|") !== to.primaryKey.join("|") || l.foreignKey.from.length !== l.foreignKey.to.length)
          add("fk_target", `${p0}.foreignKey`, msg("关系「{name}」的外键要对上「{type}」的主键（{key}）"), { name: l.name, type: to.name, key: to.primaryKey.join(", ") });
      }
    }
  }

  // ── 验证规则、说明、分组规则 ──
  checkDuplicates(def.constraints.map((c) => c.name), "constraints");
  for (const c of def.constraints) {
    const p0 = `constraints.${c.name}`;
    checkName(c.name, p0);
    const t = typeOf(c.on);
    if (!t) {
      unknownType(c.on, `${p0}.on`, { message: msg("验证规则「{name}」没写作用于哪个类型（on）"), name: c.name });
      continue;
    }
    if (layer === "scenario" && resolveName(def, scope, c.on)?.layer === "core") {
      // 场景验证规则只能作用于场景类型或扩展属性：公共类型上的验证规则只能用扩展属性（和场景关系）
      const ext = new Set((def.extends?.[t.name]?.properties ?? []).map((p) => p.name));
      const coreProps = new Set(t.properties.map((p) => p.name));
      for (const id of identifiersIn(c.check)) {
        const local = id.replace(/^(this|old)\./, "");
        if (coreProps.has(local) && !ext.has(local)) {
          add("scenario_constraint", `${p0}.check`, msg("场景验证规则「{name}」只能作用于场景类型或扩展属性，不能用公共属性「{prop}」"), { name: c.name, prop: local });
          break;
        }
      }
    }
    checkExpr(c.check, `${p0}.check`, { props: propTypes(t), links: linksScope(t), old: true }, "boolean");
  }
  checkDuplicates(def.guidance.map((g) => g.name), "guidance");
  for (const g of def.guidance) {
    const p0 = `guidance.${g.name}`;
    checkName(g.name, p0);
    if (g.text.length > GUIDANCE_MAX) add("guidance_long", p0, msg("AI 指令「{name}」不能超过 {n} 个字"), { name: g.name, n: GUIDANCE_MAX });
    if (g.on && !typeOf(g.on)) unknownType(g.on, `${p0}.on`);
    // 时段（审计 #101）：真实的日期，开始不晚于结束；只写一头时按那一天
    const bad = [g.from, g.to].some((d) => d !== undefined && !isYmd(d));
    if (bad || (g.from && g.to && g.from > g.to)) add("guidance_period", p0, msg("AI 指令「{name}」的时段要写真实的日期（YYYY-MM-DD），开始不晚于结束"), { name: g.name });
  }
  checkDuplicates((def.groupingRules ?? []).map((g) => g.name), "groupingRules");
  for (const g of def.groupingRules ?? []) {
    const p0 = `groupingRules.${g.name}`;
    checkName(g.name, p0);
    // 分组规则只在公共本体里生效（server/ontology/grouping.ts 只读公共本体）：场景里的写清为什么不行、改用什么，
    // 用到的关系在公共本体里时不说「找不到」（走查 10/14 第 5 条）
    if (layer === "scenario") {
      const coreLink = (opts.core?.links ?? []).find((x) => x.name === g.link);
      const title = g.title || g.name;
      if (!coreLink) add("grouping_scenario", p0, msg("场景里不能用分组规则「{name}」：分组规则只在公共本体里生效。按名称里的规律给对象分类（例如活动名里带「销量-合创」），在场景里每一类建一个分群"), { name: title });
      else if (coreLink.basis !== "manual")
        add("grouping_scenario", `${p0}.link`, msg("场景里不能用分组规则「{name}」：它用的关系「{link}」在公共本体里，是按编号自动对应的，不是手动关联。按名称里的规律给对象分类，在场景里每一类建一个分群"), { name: title, link: coreLink.title || coreLink.name });
      else add("grouping_scenario", `${p0}.link`, msg("场景里不能用分组规则「{name}」：它用的关系「{link}」在公共本体里，不在这个场景里，分组规则只在公共本体里生效。按名称里的规律给对象分类，在场景里每一类建一个分群"), { name: title, link: coreLink.title || coreLink.name });
      continue;
    }
    const l = def.links.find((x) => x.name === g.link || scopedName(layer, slug, x.name) === scopedName(layer, slug, g.link));
    if (!l) {
      add("unknown_link", `${p0}.link`, msg("找不到关系「{name}」"), { name: g.link });
      continue;
    }
    if (l.basis !== "manual") add("grouping_manual", `${p0}.link`, msg("分组规则「{name}」要用一条手动关联"), { name: g.name });
    const target = typeOf(g.target.type);
    if (!target) unknownType(g.target?.type, `${p0}.target`, { message: msg("分组规则「{name}」没写归到哪个类型（target.type）"), name: g.name });
    const ends = [typeOf(l.from), typeOf(l.to)];
    const other = ends.find((t) => t && t.name !== target?.name);
    if (other && !hasProp(other, g.match.property)) add("unknown_prop", `${p0}.match`, msg("类型「{type}」没有属性「{name}」"), { type: other.name, name: g.match.property });
    if (g.match.regex && regexProblem(g.match.regex)) add("pattern_bad", `${p0}.match`, msg("「{name}」的正则不合法、超过 200 个字，或用了不支持的写法（反向引用、前后查找、嵌套量词）"), { name: g.name });
    if (other) checkExpr(g.match.where, `${p0}.match.where`, { props: propTypes(other) }, "boolean");
  }

  // ── 分群（P1 §A.1）：名字在本体里唯一，不和类型、指标重名；where 的检查（metric() / daysInRow() / me() / owner）由 N1 接上 ──
  checkDuplicates((def.segments ?? []).map((g) => g.name), "segments");
  const taken = new Set([...def.types.map((t) => t.name), ...def.metrics.map(metricKey)].map((n) => scopedName(layer, slug, n)));
  for (const g of def.segments ?? []) {
    const p0 = `segments.${g.name}`;
    checkName(g.name, p0);
    if (taken.has(scopedName(layer, slug, g.name))) add("segment_clash", p0, msg("分群「{name}」和对象类型或指标重名了，换一个名字"), { name: g.name });
    const t = typeOf(g.on);
    if (!t) {
      unknownType(g.on, `${p0}.on`);
      continue;
    }
    segmentWhere(g, t, p0);
  }

  /**
   * 分群的条件（N1）：属性、一跳关系、本体里的指标（metric() / daysInRow()）、me()、owner（类型配了负责人时）。
   * 用到的指标要能按分群的类型分组（维度里有这个类型）；不能引用别的分群（要复用就把条件写成指标）。
   */
  function segmentWhere(g: NonNullable<OntologyDef["segments"]>[number], t: ObjectTypeDef, p0: string) {
    const ownMetrics = def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
    // 场景里能用的公共指标：和运行时、可答性同一套范围（shared/ontology/scope.ts：显式复用的 + 度量全落在 uses 引用的公共类型上的）
    const inScope = layer === "scenario" ? coreMetricsInScope(def, opts.core) : new Set<string>();
    const coreMetricDefs = ((opts.core?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[]).filter((m) => inScope.has(m.name));
    const usable = [...ownMetrics, ...coreMetricDefs];
    const segNames = new Set((def.segments ?? []).map((x) => x.name));
    const refs = [...g.where.matchAll(/(?:metric|daysInRow)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const segRef = refs.find((n) => segNames.has(n)) ?? identifiersIn(g.where).find((n) => segNames.has(n) && !hasProp(t, n));
    if (segRef) {
      add("segment_ref", `${p0}.where`, msg("分群「{name}」不能引用别的分群「{other}」：要复用就把条件写成指标"), { name: g.name, other: segRef });
      return;
    }
    checkExpr(g.where, `${p0}.where`, { props: propTypes(t), links: linksScope(t), metrics: usable.map((m) => m.name), me: true, owner: !!t.owner, stock: t.name === "campaign" || t.name === "product" }, "boolean");
    for (const n of new Set(refs)) {
      const m = usable.find((x) => x.name === n);
      if (m && !(m.dimensions ?? []).includes(g.on)) add("segment_metric_dimension", `${p0}.where`, msg("分群「{name}」用到的指标「{metric}」不能按「{type}」分组：在指标的维度里加上它"), { name: g.name, metric: m.title || m.name, type: t.title || t.name, metricName: m.name, on: g.on });
    }
  }

  // ── 负责人（P1 §A.2，N2）：属性要是成员类型；继承只走一跳、只走 many_to_one，对端要有负责人；规则同分组规则的写法 ──
  for (const t of def.types) {
    if (!t.owner) continue;
    const p0 = `${typePath(t.name)}.owner`;
    const o = t.owner;
    if (!o.property && !o.byName && !o.from && !o.rules?.length) add("owner_empty", p0, msg("类型「{type}」的负责人至少要写一种取法：看哪一项、跟着谁，或者按规则"), { type: t.title || t.name });
    if (o.property) {
      const p = propsOf(t).find((x) => x.name === o.property && !x.retired);
      if (!p) add("unknown_prop", `${p0}.property`, msg("类型「{type}」没有属性「{name}」"), { type: t.name, name: o.property });
      else if (p.type === "text" || p.type === "email") add("owner_property_type", `${p0}.property`, msg("「{name}」是文字，不是成员：值是成员的姓名或邮箱时，改用按姓名对应成员（byName）"), { name: p.title || p.name });
      else if (p.type !== "user") add("owner_property_type", `${p0}.property`, msg("负责人看的「{name}」要是成员类型的属性"), { name: p.title || p.name });
    }
    // 按姓名对应成员（真实模型走查 11 严重 8：店长是文本列）：要是文字或邮箱属性
    if (o.byName) {
      const p = propsOf(t).find((x) => x.name === o.byName && !x.retired);
      if (!p) add("unknown_prop", `${p0}.byName`, msg("类型「{type}」没有属性「{name}」"), { type: t.name, name: o.byName });
      else if (p.type !== "text" && p.type !== "email") add("owner_by_name_type", `${p0}.byName`, msg("按姓名对应成员要看文字或邮箱属性，「{name}」不是"), { name: p.title || p.name });
    }
    if (o.from) ownerFrom(t, o.from, `${p0}.from`);
    (o.rules ?? []).forEach((r, i) => {
      const pr = `${p0}.rules.${i}`;
      if (!hasProp(t, r.match.property)) add("unknown_prop", pr, msg("类型「{type}」没有属性「{name}」"), { type: t.name, name: r.match.property });
      if (!r.match.prefix?.trim() && !r.match.regex?.trim() && !r.match.where?.trim()) add("owner_rule_empty", pr, msg("负责人规则至少要写一个条件：开头是什么，或者符合什么写法"));
      if (r.match.regex && regexProblem(r.match.regex)) add("pattern_bad", pr, msg("「{name}」的正则不合法、超过 200 个字，或用了不支持的写法（反向引用、前后查找、嵌套量词）"), { name: r.match.regex.slice(0, 60) });
      checkExpr(r.match.where, `${pr}.where`, { props: propTypes(t) }, "boolean");
    });
  }

  /** owner.from = "link.<关系>.owner"：关系存在、从这个类型看是多对一（或一对一），对端类型配了负责人 */
  function ownerFrom(t: ObjectTypeDef, from: string, path: string) {
    const name = /^link\.(.+)\.owner$/.exec(from)?.[1] ?? "";
    const l = def.links.find((x) => scopedName(layer, slug, x.name) === scopedName(layer, slug, name)) ?? opts.core?.links.find((x) => x.name === name);
    if (!l) return add("unknown_link", path, msg("找不到关系「{name}」"), { name });
    const fromType = typeOf(l.from)?.name;
    const toType = typeOf(l.to)?.name;
    const out = fromType === t.name && (l.cardinality === "many_to_one" || l.cardinality === "one_to_one");
    const inn = toType === t.name && (l.cardinality === "one_to_many" || l.cardinality === "one_to_one");
    if (!out && !inn) return add("owner_from_direction", path, msg("负责人只能跟着唯一的另一端走：从「{type}」看，关系「{name}」对过去不止一个"), { type: t.title || t.name, name: l.title || l.name });
    const peer = typeOf(out ? l.to : l.from);
    if (peer && !peer.owner) add("owner_from_peer", path, msg("「{peer}」还没有负责人，「{type}」不能跟着它"), { peer: peer.title || peer.name, type: t.title || t.name });
  }

  // ── 度量与指标 ──
  checkDuplicates(def.measures.map((m) => m.name), "measures");
  for (const m of def.measures) {
    const p0 = `measures.${m.name}`;
    checkName(m.name, p0);
    const t = typeOf(m.on);
    if (!t) {
      unknownType(m.on, `${p0}.on`, { message: msg("度量「{name}」没写作用于哪个类型（on）"), name: m.name });
      continue;
    }
    if (m.agg !== "count" && !m.property) add("measure_property", p0, msg("度量「{name}」要指定聚合哪个属性"), { name: m.name });
    if (m.property && !hasProp(t, m.property)) add("unknown_prop", `${p0}.property`, msg("类型「{type}」没有属性「{name}」"), { type: t.name, name: m.property });
    if (m.time) {
      const tp = propsOf(t).find((p) => p.name === m.time);
      if (!tp || !DATE_TYPES.has(tp.type)) add("time_type", `${p0}.time`, msg("类型「{type}」的时间属性「{name}」要是日期或日期时间属性"), { type: t.name, name: m.time });
    }
    checkExpr(m.filter, `${p0}.filter`, { props: propTypes(t), links: linksScope(t) }, "boolean");
  }
  const metricNames = def.metrics.map(metricKey);
  checkDuplicates(metricNames, "metrics");
  const coreMetrics = (opts.core?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[];
  for (const m of def.metrics) {
    if (isMetricReuse(m)) {
      if (layer === "core") add("reuse_core", `metrics.${m.reuse}`, msg("只有场景才能复用公共指标"));
      else if (!coreMetrics.some((c) => c.name === m.reuse)) add("unknown_metric", `metrics.${m.reuse}`, msg("找不到指标「{name}」"), { name: m.reuse });
      continue;
    }
    const p0 = `metrics.${m.name}`;
    checkName(m.name, p0);
    if (layer === "scenario") {
      const local = parseName(m.name).scope === slug ? parseName(m.name).local : m.name;
      if (coreMetrics.some((c) => c.name === local) && m.overrides !== local)
        add("metric_clash", p0, msg("场景指标「{name}」和公共指标同名：复用公共指标（reuse），或写 overrides 和 reason 声明场景口径"), { name: local });
      if (m.overrides && !coreMetrics.some((c) => c.name === m.overrides)) add("unknown_metric", `${p0}.overrides`, msg("找不到指标「{name}」"), { name: m.overrides });
    } else if (m.overrides) add("unknown_metric", `${p0}.overrides`, msg("找不到指标「{name}」"), { name: m.overrides });
    if (m.overrides && !m.reason?.trim()) add("override_reason", p0, msg("指标「{name}」覆盖公共本体口径，要写原因（reason）"), { name: m.name });
    if (m.variantOf) {
      if (!resolveName(def, scope, m.variantOf, "metric")) add("unknown_metric", `${p0}.variantOf`, msg("找不到指标「{name}」"), { name: m.variantOf });
      if (!m.variantLabel?.trim() || !m.reason?.trim()) add("variant_fields", p0, msg("指标「{name}」是「{base}」的另一个口径，要写口径标签（variantLabel）和原因（reason）"), { name: m.name, base: m.variantOf });
    }
    if (m.counterpart && !resolveName(def, scope, m.counterpart, "metric")) add("unknown_metric", `${p0}.counterpart`, msg("找不到指标「{name}」"), { name: m.counterpart });
    if (!validTimezone(m.timezone)) add("bad_timezone", `${p0}.timezone`, msg("指标「{name}」的时区「{tz}」不认识"), { name: m.name, tz: m.timezone });
    const need = m.type === "simple" ? (["measure"] as const) : m.type === "ratio" ? (["numerator", "denominator"] as const) : (["expr"] as const);
    for (const f of need) if (!m[f]) add("metric_field", p0, msg("指标「{name}」缺「{field}」"), { name: m.name, field: f });
    if (m.multiplier !== undefined && (m.type !== "ratio" || !(typeof m.multiplier === "number" && Number.isFinite(m.multiplier) && m.multiplier > 0)))
      add("multiplier", `${p0}.multiplier`, msg("指标「{name}」的乘数只能写在比例指标上，而且要是正数"), { name: m.name });
    for (const f of ["measure", "numerator", "denominator"] as const)
      if (m[f] && !resolveName(def, scope, m[f]!, "measure")) add("unknown_measure", `${p0}.${f}`, msg("找不到度量「{name}」"), { name: m[f]! });
    if (m.type !== "derived") {
      const bases = [m.measure, m.numerator, m.denominator].map((n) => (n ? measureOf(n) : undefined)).map((x) => (x ? typeOf(x.on) : undefined)).filter((x): x is ObjectTypeDef => !!x);
      if (bases.length)
        for (const d of m.dimensions) if (!bases.some((b) => dimensionOk(b, d))) add("unknown_dimension", `${p0}.dimensions`, msg("指标「{name}」的维度「{dim}」对不上属性或关系"), { name: m.name, dim: d });
    }
    if (m.type === "derived" && m.expr) {
      const props = Object.fromEntries([...metricNames, ...coreMetrics.map((c) => c.name)].map((n) => [n, "number"]));
      checkExpr(m.expr, `${p0}.expr`, { props }, "number");
    }
  }

  // ── 动作 ──
  checkDuplicates(def.actions.map((a) => a.name), "actions");
  for (const a of def.actions) {
    const p0 = `actions.${a.name}`;
    checkName(a.name, p0);
    const t = a.on ? typeOf(a.on) : undefined;
    if (a.on && !t) unknownType(a.on, `${p0}.on`);
    if (!a.on && a.op !== "create") add("action_on", p0, msg("动作「{name}」要指定作用的类型"), { name: a.name });
    // 内部动作只能改团队维护的类型；集成动作（P1 §A.3）经集成改平台，可以作用在来源类型上，只做 update
    if (a.kind !== "integration" && t && t.origin !== "native") add("action_native", p0, msg("动作「{name}」只能改团队维护的类型"), { name: a.name });
    if (a.kind === "integration") {
      if (a.op !== "update") add("action_integration_op", `${p0}.op`, msg("集成动作「{name}」只能修改一个对象（op 写 update）"), { name: a.name });
      if (!a.integration?.length) add("action_integration", `${p0}.integration`, msg("集成动作「{name}」至少要绑定一个标准写动作"), { name: a.name });
      for (const [i, b] of (a.integration ?? []).entries()) {
        const bp = `${p0}.integration.${i}`;
        if (!standardWriteAction(b.standard) && !mcpWriteRef(b.standard)) add("action_standard", `${bp}.standard`, msg("集成动作「{name}」绑定的「{standard}」不是标准写动作"), { name: a.name, standard: b.standard });
        for (const e of checkTemplate(b.input, (n) => isTemplateVar(n) && /^(object|params|setting)\./.test(n)))
          out.push({ code: "template_var", severity: "error", path: `${bp}.input`, message: e.message, ...(e.params ? { params: stringParams(e.params) } : {}) });
        if (t) checkExpr(b.when, `${bp}.when`, { props: propTypes(t), params: "any", object: propTypes(t) }, "boolean");
      }
    }
    if (a.inverse !== undefined && !def.actions.some((x) => x.name === a.inverse))
      add("action_inverse", `${p0}.inverse`, msg("动作「{name}」的反向动作「{inverse}」不在本体里"), { name: a.name, inverse: a.inverse });
    if (a.op === "link" || a.op === "unlink") {
      const l = a.link ? def.links.find((x) => x.name === a.link || scopedName(layer, slug, x.name) === scopedName(layer, slug, a.link!)) : undefined;
      if (!l || l.basis !== "manual") add("action_link", `${p0}.link`, msg("动作「{name}」要指定一条手动关联"), { name: a.name });
    }
    if (a.parameters.type !== "object") add("action_params", `${p0}.parameters`, msg("动作「{name}」的参数要是 JSON Schema 对象（type: object）"), { name: a.name });
    if (t) {
      for (const e of a.effects ?? []) for (const k of Object.keys(e.set)) if (!hasProp(t, k)) add("unknown_prop", `${p0}.effects`, msg("类型「{type}」没有属性「{name}」"), { type: t.name, name: k });
      const s: ExprCheckScope = { props: propTypes(t), links: linksScope(t), params: "any", object: propTypes(t) };
      for (const [i, pc] of (a.preconditions ?? []).entries()) checkExpr(pc, `${p0}.preconditions.${i}`, s, "boolean");
      checkExpr(a.approval?.when, `${p0}.approval.when`, s, "boolean");
      // 先请别人评审（P1 N4）：条件同强制确认；评审人是成员（id / 邮箱 / 名字）或三种角色
      checkExpr(a.review?.when, `${p0}.review.when`, s, "boolean");
      for (const r of a.review?.reviewers ?? [])
        if (r.startsWith("role:") && !(REVIEWER_ROLES as readonly string[]).includes(r))
          add("action_reviewer", `${p0}.review.reviewers`, msg("动作「{name}」的评审人「{reviewer}」不认识：写成员的邮箱，或 role:owner / role:core_maintainer / role:scenario_owner"), { name: a.name, reviewer: r });
    }
  }
  return out;

  function measureOf(name: string) {
    const r = resolveName(def, scope, name, "measure");
    if (!r) return undefined;
    return (r.layer === layer ? def : opts.core)?.measures.find((x) => x.name === r.name);
  }
  /** 一跳内的关系（两个方向）：关系名 → 对端类型 */
  function neighbours(t: ObjectTypeDef): [string, ObjectTypeDef][] {
    const out: [string, ObjectTypeDef][] = [];
    const all = [...def.links, ...(layer === "scenario" ? (opts.core?.links ?? []) : [])];
    for (const l of all) {
      const from = typeOf(l.from) ?? opts.core?.types.find((x) => x.name === l.from);
      const to = typeOf(l.to) ?? opts.core?.types.find((x) => x.name === l.to);
      if (from && to && from.name === t.name) out.push([l.name, to]);
      else if (from && to && to.name === t.name) out.push([l.name, from]);
    }
    return out;
  }
  /**
   * 维度：date、本类型的属性、两跳内的类型或关系名（可以再接「.属性」）。
   * 拆法和运行时 resolveDimension 一致：类型 / 关系名本身可能带场景前缀（member_points.member），先整体比，再按最后一个点拆出属性
   * （真实模型走查 10 阻断 1：按第一个点拆，服务端自己补上的「member_points.member」永远对不上，助手退回 147 次）。
   */
  function dimensionOk(t: ObjectTypeDef, dim: string): boolean {
    if (dim === "date" || hasProp(t, dim)) return true;
    // 按度量所在的类型自己分组（「区块流失率」按「落地页区块」逐个看；取数侧 metrics.ts resolveDimension 的 self）
    if (dim === t.name || parseName(t.name).local === dim) return true;
    const hop1 = neighbours(t);
    const reach = [...hop1, ...hop1.flatMap(([, n]) => neighbours(n))];
    const tries: [string, string | null][] = [[dim, null]];
    const dot = dim.lastIndexOf(".");
    if (dot > 0) tries.push([dim.slice(0, dot), dim.slice(dot + 1)]);
    return tries.some(([head, prop]) =>
      reach.some(([ln, n]) => (ln === head || parseName(ln).local === head || n.name === head || parseName(n.name).local === head) && (prop === null || hasProp(n, prop))),
    );
  }

  function validateProperties(props: PropertyDef[], path: string) {
    checkDuplicates(props.map((p) => p.name), path);
    for (const p of props) {
      const pp = `${path}.${p.name}`;
      if (p.name.startsWith("_")) add("reserved_prop", pp, msg("属性名「{name}」是系统保留的"), { name: p.name });
      else if (!/^[a-z][a-z0-9_]{0,39}$/.test(p.name)) add("bad_name", pp, msg("名字「{name}」不合法：用小写字母开头，只含小写字母、数字和下划线，最多 40 个字"), { name: p.name });
      if ((p.index || p.unique) && !slotKindOf(p.type)) add("unindexable", pp, msg("「{name}」是 {ptype} 属性，不能建索引或设为唯一"), { name: p.name, ptype: p.type });
      if ((p.type === "single_select" || p.type === "multi_select") && !p.options?.length) add("options_required", pp, msg("选择属性「{name}」至少要有一个选项"), { name: p.name });
      const seen = new Set<string>();
      for (const o of p.options ?? []) {
        if (seen.has(o.value)) add("option_dup", pp, msg("属性「{name}」的选项「{value}」重复了"), { name: p.name, value: o.value });
        seen.add(o.value);
      }
      if (p.transitions) {
        if (p.type !== "single_select") add("transitions_type", pp, msg("状态流转只能写在单选属性上（「{name}」）"), { name: p.name });
        else {
          const states = [...Object.keys(p.transitions.allowed), ...Object.values(p.transitions.allowed).flat(), ...(p.transitions.guards ?? []).map((g) => g.to)];
          for (const s of states) if (!seen.has(s)) add("transitions_option", pp, msg("属性「{name}」的状态流转里「{value}」不是可选的值"), { name: p.name, value: s });
        }
      }
      if (p.min !== undefined && p.max !== undefined && p.min > p.max) add("min_max", pp, msg("属性「{name}」的最小值大于最大值"), { name: p.name });
      if (p.pattern !== undefined && regexProblem(p.pattern)) add("pattern_bad", pp, msg("「{name}」的正则不合法、超过 200 个字，或用了不支持的写法（反向引用、前后查找、嵌套量词）"), { name: p.name });
      if (p.pii === "sensitive") add("sensitive", pp, msg("属性「{name}」是敏感信息（健康、宗教等），本体不能存敏感信息"), { name: p.name });
    }
  }
}

export function validTimezone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const stringParams = (p: Record<string, unknown>): Record<string, string | number> =>
  Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === "number" ? v : String(v)]));
