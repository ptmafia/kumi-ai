/**
 * 检查变化（漂移检测）与自动应用的纯逻辑（计划 M2-7；设计 §3.7）。前后端共用，不调平台、不碰数据库。
 *
 * - compareSource：一个来源的一页原始记录 vs 上次检查记下的基线（只有字段路径与值的种类，没有原值）→ 发现：
 *   新字段（提议加可选属性 + 映射）、字段消失 / 改名、类型变化、单选属性的新取值。
 * - applyEdits：把发现里的修改落到定义上（幂等）；变更清单用 diffDefs 算，分类用 classifyChange（auto 才自动应用）。
 * - rebaseOnDraft / unrebaseOnDraft：自动应用发布后，把同样的「只新增」改动并进 / 撤出用户正在改的草稿，不覆盖草稿里别的修改。
 * - 结果（DriftReport）记在草稿的 build.drift 里（构建元数据，不进定义哈希）；待处理数 = 还没处理掉的待评审发现。
 * 给人看的句子都是 msg() 源文案 + 参数（BuildNote），界面与 Agent 用 noteText 翻译。
 */
import { msg, type Params } from "../i18n/index.ts";
import { sameJson } from "./hash.ts";
import { getPointer, applyMapExpr } from "./map-expr.ts";
import { diffDefs } from "./diff.ts";
import { kindWord, profileSample, type BuildNote, type ValueKind } from "./build/profile.ts";
import { gapReportOf } from "./gaps.ts";
import { emptyDef, type ChangeClass, type ChangeOp, type MapExpr, type ObjectTypeDef, type OntologyDef, type PropertyDef, type PropertyType, type SourceBinding } from "./types.ts";

/** 对账突变的阈值：同一段时间的合计和上次检查相比变了超过 5% 就提醒 */
export const DRIFT_RECONCILE_THRESHOLD = 0.05;
/** 一个来源一次最多提议几个新字段、几个新取值 */
export const NEW_FIELDS_MAX = 10;
export const NEW_OPTIONS_MAX = 20;

export type DriftKind =
  | "field_added"
  | "field_missing"
  | "field_renamed"
  | "type_changed"
  | "new_option"
  | "source_error"
  | "no_records"
  | "reconcile_jump"
  | "utm_variants"
  | "grouped"
  | "grouping_conflict"
  | "ungrouped"
  // P1 改进建议（E1）：按缺口提议的修改、自动加的别名、从真实提问里挑的基准题
  | "usage_gap"
  | "usage_alias"
  | "benchmark_added";

/** applied = 已自动应用；pending = 待处理（待评审的修改已放进草稿，或要人来看）；info = 提醒 */
export type DriftStatus = "applied" | "pending" | "info";

/** 下一步：让助手处理 / 去连接 / 去本体设置 / 建分组规则 */
export type DriftNext = { kind: "assistant"; /** 交给助手时的预填（改进建议的缺指标，P1 E1） */ prefill?: BuildNote } | { kind: "connect"; connectUrl: string } | { kind: "settings"; setting?: string } | { kind: "grouping" };

/** 对定义的修改（发现给出的；applyEdits 落到定义上） */
export type DriftEdit =
  | { op: "add_field"; type: string; source: string; property: PropertyDef; path: string }
  | { op: "add_options"; type: string; property: string; values: string[] }
  | { op: "repoint"; type: string; source: string; property: string; from: string; to: string };

export type DriftItem = {
  id: string;
  kind: DriftKind;
  status: DriftStatus;
  class?: ChangeClass;
  platform?: string;
  type?: string;
  source?: string;
  text: BuildNote;
  /** 这条发现对应的变更 id（diffDefs 的稳定 id）：待处理的条目在草稿里还有这些变更就算没处理完 */
  changes?: string[];
  next?: DriftNext;
  /** 改进建议（P1 E1）：来自哪个缺口；自动加的别名（usage_alias）带别名 id，「撤销」删它 */
  gap?: string;
  alias?: string;
};

export type SourceBaseline = {
  at: number;
  /** 原始字段路径 → 值的种类（只有路径和种类，没有原值） */
  fields: Record<string, ValueKind>;
  /** 属性 → 映射后值的种类 */
  props: Record<string, ValueKind>;
};

export type DriftReport = {
  at: number;
  by: string;
  /** 检查时的已发布版本 */
  v: number;
  items: DriftItem[];
  /** 这次检查自动应用成了哪个版本 */
  autoApplied: { v: number; count: number } | null;
  sources: number;
  /** 自动应用关着：本来可以自动应用的也放进了待处理 */
  autoApplyOff?: boolean;
};

/** 最近一次自动应用（记在草稿 build.autoApply，概览「最近一次自动应用」展开看） */
export type AutoApplyRecord = { v: number; at: number; by: string; items: BuildNote[]; undone?: boolean };

export type DriftState = { report?: DriftReport; baselines?: Record<string, SourceBaseline>; reconcile?: ReconcileSnapshot };
export type ReconcileSnapshot = { at: number; period: { from: string; to: string }; results: { key: string; title: string; platform: string; ontology?: number; platformTotal?: number }[] };

// ---------------------------------------------------------------- 读草稿里的记录

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function driftStateOf(build: unknown): DriftState {
  const d = obj(obj(build)?.drift);
  if (!d) return {};
  const out: DriftState = {};
  const r = obj(d.report);
  if (r && typeof r.at === "number" && Array.isArray(r.items)) out.report = r as unknown as DriftReport;
  if (obj(d.baselines)) out.baselines = d.baselines as Record<string, SourceBaseline>;
  const rc = obj(d.reconcile);
  if (rc && typeof rc.at === "number" && Array.isArray(rc.results)) out.reconcile = rc as unknown as ReconcileSnapshot;
  return out;
}

export function autoApplyRecordOf(build: unknown): AutoApplyRecord | null {
  const r = obj(obj(build)?.autoApply);
  return r && typeof r.v === "number" && Array.isArray(r.items) ? (r as unknown as AutoApplyRecord) : null;
}

/**
 * 还没处理掉的待处理条目：带变更的，草稿相对已发布还有这些变更（没发布、没撤掉）才算；
 * 不带变更的（字段消失、来源报错、对账突变、命名不一致、分组冲突）一直算到下次检查。
 */
export function pendingDriftItems(data: { draft: OntologyDef | null; published: OntologyDef | null }): DriftItem[] {
  const report = driftStateOf(data.draft?.build).report;
  // 改进建议的处理结果（P1 E1，build.gaps.report）：公共本体、场景都有，和检查变化的发现一起算待处理
  const gaps = gapReportOf(data.draft?.build);
  if (!report && !gaps) return [];
  const pending = [...(report?.items ?? []), ...(gaps?.items ?? [])].filter((i) => i.status === "pending");
  if (!pending.some((i) => i.changes?.length)) return pending;
  const open = new Set(diffDefs(data.published, data.draft ?? data.published ?? emptyDef()).map((c) => c.id));
  return pending.filter((i) => !i.changes?.length || i.changes.some((id) => open.has(id)));
}

// ---------------------------------------------------------------- 句子

/** 每种发现的句子（按状态） */
export const DRIFT_TEXT = {
  fieldAddedApplied: msg("{platform} 新增了「{field}」字段，已自动加进{type}"),
  fieldAddedPending: msg("{platform} 新增了「{field}」字段，加进{type}要先评审"),
  fieldAddedPii: msg("{platform} 新增了「{field}」字段，像是个人信息，加进{type}要先评审"),
  fieldAddedOff: msg("{platform} 新增了「{field}」字段，自动应用关着，加进{type}要你确认"),
  fieldMissing: msg("{platform} 不再返回「{field}」字段，{type}的「{prop}」会取不到值"),
  fieldRenamed: msg("{platform} 的「{from}」字段好像改名成了「{to}」：{type}的「{prop}」改成取新字段（待评审）"),
  typeChanged: msg("{platform} 的「{field}」从{before}变成了{after}，{type}的「{prop}」可能算不对"),
  newOptionApplied: msg("{platform} 的{type}出现了新的「{prop}」取值：{values}，已自动加进选项"),
  newOptionPending: msg("{platform} 的{type}出现了新的「{prop}」取值：{values}，加进选项要你确认"),
  noRecords: msg("{platform} 这次没有返回{type}的数据，暂时没法检查有没有变化（这段时间没有投放或订单时属于正常）"),
  allClear: msg("没有发现变化"),
} as const;

const note = (message: string, params?: Params): BuildNote => (params ? { message, params } : { message });

// ---------------------------------------------------------------- 字段名

/** 映射里取值用的指针（常量没有） */
export function pointerOf(m: MapExpr): string | null {
  if (typeof m === "string") return m;
  if (m && typeof m === "object" && "path" in m && typeof m.path === "string") return m.path;
  return null;
}

/** 字段路径给人看的名字：最后一段 */
export const fieldLabel = (path: string) => path.split("/").filter(Boolean).pop()?.replace(/~1/g, "/").replace(/~0/g, "~") ?? path;

/** 常见平台字段的业务名（没有的用字段名本身） */
const KNOWN_FIELDS: Record<string, string> = {
  reach: msg("覆盖人数"),
  frequency: msg("频次"),
  cpm: msg("千次展示费用"),
  cpc: msg("单次点击费用"),
  ctr: msg("点击率"),
  inline_link_clicks: msg("链接点击"),
  unique_clicks: msg("独立点击"),
  video_play_3s: msg("视频播放 3 秒"),
  video_3_sec_watched: msg("视频播放 3 秒"),
  video_p100_watched: msg("视频完整播放"),
  quality_ranking: msg("质量排名"),
  objective: msg("营销目标"),
  buying_type: msg("购买方式"),
  daily_budget: msg("日预算"),
  lifetime_budget: msg("总预算"),
  bid_strategy: msg("出价策略"),
  advertising_channel_type: msg("广告渠道类型"),
  bounceRate: msg("跳出率"),
  totalUsers: msg("用户数"),
  newUsers: msg("新用户数"),
  tags: msg("标签"),
  note: msg("备注"),
  sourceName: msg("下单渠道"),
};

/** 字段的业务名：常见的翻成业务名（msg 源文案），其余用字段名 */
export function fieldTitle(path: string): string {
  const last = fieldLabel(path);
  return KNOWN_FIELDS[last] ?? last;
}

/** 原始字段 → 属性名（小写、下划线；数字开头加 f_；最多 40 个字符） */
export function propNameOf(path: string): string {
  const parts = path.split("/").filter(Boolean).filter((p) => !/^\d+$/.test(p));
  let s = parts
    .slice(-2)
    .join("_")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  // 只取最后一段够用时不带上一层（/reach → reach；/totalPriceSet/amount → total_price_set_amount）
  if (parts.length > 1) {
    const last = parts[parts.length - 1].replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "");
    if (last && !["id", "value", "amount", "name", "code"].includes(last)) s = last;
  }
  if (!s) s = "field";
  if (!/^[a-z]/.test(s)) s = `f_${s}`;
  return s.slice(0, 40).replace(/_$/, "");
}

const FAMILY: Record<ValueKind, string> = {
  empty: "empty",
  number: "number",
  currency: "number",
  percent: "number",
  date: "date",
  datetime: "date",
  date_range: "text",
  boolean: "boolean",
  email: "text",
  url: "text",
  phone: "text",
  text: "text",
};
const PROP_FAMILY: Partial<Record<PropertyType, string>> = {
  number: "number",
  currency: "number",
  percentage: "number",
  date: "date",
  datetime: "date",
  boolean: "boolean",
};

/** 值的种类 → 新属性的类型 */
function propertyTypeOf(kind: ValueKind): PropertyType {
  switch (kind) {
    case "number":
      return "number";
    case "currency":
      return "currency";
    case "percent":
      return "percentage";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "boolean":
      return "boolean";
    case "url":
      return "link";
    default:
      return "text";
  }
}

// ---------------------------------------------------------------- 比较一个来源

export type Finding = {
  kind: DriftKind;
  /** 句子的参数（句子由调用方按分类挑） */
  params: Params;
  prop?: string;
  edits?: DriftEdit[];
  /** 新字段像个人信息 */
  pii?: boolean;
};

export type CompareInput = {
  type: ObjectTypeDef;
  source: SourceBinding;
  /** 一页原始记录（只在内存里用） */
  records: unknown[];
  baseline: SourceBaseline | null;
  /** 平台显示名（Meta、Google Ads…） */
  platform: string;
  setting?: Record<string, unknown>;
  /** 新属性的标题、说明用哪种语言写（默认不翻） */
  tx?: (s: string) => string;
  at?: number;
};

const isArrayPath = (p: string) => /\/\d+(\/|$)/.test(p);

/**
 * 一个来源的一页记录和基线比。没有基线时（第一次检查）只看映射用到的字段在不在、类型对不对、单选的新取值；
 * 新字段要和基线比，第一次只记下基线。
 */
export function compareSource(o: CompareInput): { findings: Finding[]; baseline: SourceBaseline | null } {
  const { type: t, source: s, records } = o;
  const tx = o.tx ?? ((x: string) => x);
  if (!records.length) return { findings: [{ kind: "no_records", params: { platform: o.platform, type: t.title } }], baseline: o.baseline };
  const raw = profileSample(records).fields;
  const mapped = profileSample(records, s.map, { setting: o.setting }).fields;
  const rawKinds: Record<string, ValueKind> = {};
  for (const [k, f] of Object.entries(raw)) if (f.kind !== "empty") rawKinds[k] = f.kind;
  const propKinds: Record<string, ValueKind> = {};
  for (const [k, f] of Object.entries(mapped)) if (f.kind !== "empty") propKinds[k] = f.kind;
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  const referenced = new Set(Object.values(s.map).map(pointerOf).filter((x): x is string => !!x));
  const base = o.baseline;
  const findings: Finding[] = [];
  const present = (path: string) => records.some((r) => getPointer(r, path) !== undefined);

  // 新字段（和基线比）：不在基线里、映射没用到、不在数组里、有值
  const fresh = base ? Object.keys(rawKinds).filter((p) => !(p in base.fields) && !referenced.has(p) && ![...referenced].some((r) => p.startsWith(`${r}/`)) && !isArrayPath(p)) : [];

  // 映射用到的字段：消失 / 改名、类型变化
  for (const [prop, expr] of Object.entries(s.map)) {
    const path = pointerOf(expr);
    const p = props.get(prop);
    if (!path || !p) continue;
    if (!present(path)) {
      // 基线里见过这个字段（嵌套的看子路径）才算消失；没见过的可能只是这批记录没有
      const knewIt = base ? Object.keys(base.fields).some((k) => k === path || k.startsWith(`${path}/`)) : false;
      if (!knewIt) continue;
      const wasKind = base!.fields[path] ?? base!.props[prop] ?? "text";
      const candidates = fresh.filter((f) => FAMILY[rawKinds[f]] === FAMILY[wasKind]);
      if (candidates.length === 1) {
        const to = candidates[0];
        fresh.splice(fresh.indexOf(to), 1);
        findings.push({ kind: "field_renamed", prop, params: { platform: o.platform, from: fieldLabel(path), to: fieldLabel(to), type: t.title, prop: p.title }, edits: [{ op: "repoint", type: t.name, source: s.id, property: prop, from: path, to }] });
      } else findings.push({ kind: "field_missing", prop, params: { platform: o.platform, field: fieldLabel(path), type: t.title, prop: p.title } });
      continue;
    }
    const now = propKinds[prop];
    if (!now) continue;
    const before = base?.props[prop];
    const changed = before && before !== "empty" ? FAMILY[before] !== FAMILY[now] : PROP_FAMILY[p.type] !== undefined && PROP_FAMILY[p.type] !== FAMILY[now] && p.type !== "single_select";
    if (changed) {
      const was = before && before !== "empty" ? before : null;
      findings.push({ kind: "type_changed", prop, params: { platform: o.platform, field: fieldLabel(path), before: was ? kindWord(was) : typeWordOf(p.type), after: kindWord(now), type: t.title, prop: p.title } });
    }
  }

  // 单选属性的新取值
  for (const p of props.values()) {
    if (p.type !== "single_select" || !(p.name in s.map)) continue;
    const expr = s.map[p.name];
    if (expr && typeof expr === "object" && "const" in expr) continue;
    const known = new Set((p.options ?? []).map((x) => x.value));
    const seen: string[] = [];
    for (const r of records) {
      let v: unknown;
      try {
        v = applyMapExpr(r, expr, { setting: o.setting });
      } catch {
        continue;
      }
      if (typeof v !== "string" || !v.trim() || known.has(v) || seen.includes(v)) continue;
      seen.push(v);
      if (seen.length >= NEW_OPTIONS_MAX) break;
    }
    if (seen.length) findings.push({ kind: "new_option", prop: p.name, params: { platform: o.platform, type: t.title, prop: p.title, values: seen.join("、") }, edits: [{ op: "add_options", type: t.name, property: p.name, values: seen }] });
  }

  // 新字段 → 加可选属性 + 映射
  const taken = new Set(t.properties.map((p) => p.name));
  for (const path of fresh.slice(0, NEW_FIELDS_MAX)) {
    const name = propNameOf(path);
    if (taken.has(name)) continue;
    taken.add(name);
    const f = raw[path];
    const kind = rawKinds[path];
    const title = tx(fieldTitle(path));
    const property: PropertyDef = {
      name,
      title,
      description: tx(msg("{platform} 返回的「{field}」字段，检查变化时发现后加入。")).replace("{platform}", o.platform).replace("{field}", fieldLabel(path)),
      type: propertyTypeOf(kind),
      ...(f?.pii ? { pii: f.pii.level } : {}),
    };
    propKinds[name] = kind;
    findings.push({ kind: "field_added", prop: name, pii: !!f?.pii, params: { platform: o.platform, field: title, type: t.title }, edits: [{ op: "add_field", type: t.name, source: s.id, property, path }] });
  }

  // 新基线：这次看到的 + 基线里这次没看到的（字段消失后下次还能认出来）
  const baseline: SourceBaseline = {
    at: o.at ?? Date.now(),
    fields: { ...(base?.fields ?? {}), ...rawKinds },
    props: { ...(base?.props ?? {}), ...propKinds },
  };
  return { findings, baseline };
}

const TYPE_WORD: Partial<Record<PropertyType, ValueKind>> = { number: "number", currency: "currency", percentage: "percent", date: "date", datetime: "datetime", boolean: "boolean" };
const typeWordOf = (t: PropertyType) => kindWord(TYPE_WORD[t] ?? "text");

/** 发现 → 给人看的句子（按分类与自动应用开没开） */
export function findingText(f: Finding, status: DriftStatus, o: { autoApplyOff?: boolean } = {}): BuildNote {
  switch (f.kind) {
    case "field_added":
      return note(status === "applied" ? DRIFT_TEXT.fieldAddedApplied : f.pii ? DRIFT_TEXT.fieldAddedPii : o.autoApplyOff ? DRIFT_TEXT.fieldAddedOff : DRIFT_TEXT.fieldAddedPending, f.params);
    case "new_option":
      return note(status === "applied" ? DRIFT_TEXT.newOptionApplied : DRIFT_TEXT.newOptionPending, f.params);
    case "field_missing":
      return note(DRIFT_TEXT.fieldMissing, f.params);
    case "field_renamed":
      return note(DRIFT_TEXT.fieldRenamed, f.params);
    case "type_changed":
      return note(DRIFT_TEXT.typeChanged, f.params);
    case "no_records":
      return note(DRIFT_TEXT.noRecords, f.params);
    default:
      return note(DRIFT_TEXT.allClear);
  }
}

// ---------------------------------------------------------------- 落到定义上

const clone = <T>(x: T): T => structuredClone(x);

function withPath(expr: MapExpr, to: string): MapExpr {
  if (typeof expr === "string") return to;
  if (expr && typeof expr === "object" && "path" in expr) return { ...expr, path: to };
  return expr;
}

/** 把修改落到定义上（返回新定义；已经有的跳过，可以重复调用） */
export function applyEdits(def: OntologyDef, edits: DriftEdit[]): OntologyDef {
  const out = clone(def);
  for (const e of edits) {
    const t = out.types.find((x) => x.name === e.type);
    if (!t) continue;
    if (e.op === "add_field") {
      const s = t.sources?.find((x) => x.id === e.source);
      if (!s) continue;
      if (!t.properties.some((p) => p.name === e.property.name)) t.properties.push(clone(e.property));
      if (!(e.property.name in s.map)) s.map = { ...s.map, [e.property.name]: e.path };
    } else if (e.op === "add_options") {
      const p = t.properties.find((x) => x.name === e.property);
      if (!p || p.type !== "single_select") continue;
      const opts = [...(p.options ?? [])];
      for (const v of e.values) if (!opts.some((o) => o.value === v)) opts.push({ value: v });
      p.options = opts;
    } else {
      const s = t.sources?.find((x) => x.id === e.source);
      if (!s || !(e.property in s.map)) continue;
      if (pointerOf(s.map[e.property]) === e.from) s.map = { ...s.map, [e.property]: withPath(s.map[e.property], e.to) };
    }
  }
  return out;
}

// ---------------------------------------------------------------- 自动应用：并进 / 撤出草稿

/**
 * 自动应用的变更（只新增）并进草稿：缺的属性补上、来源补上新的映射键、单选补上选项、同义词取并集、空着的说明补上、缺的外键关系补上。
 * 草稿里已经改过的地方不覆盖。
 */
export function rebaseOnDraft(draft: OntologyDef, changes: ChangeOp[]): OntologyDef {
  const out = clone(draft);
  for (const c of changes) {
    const t = c.type ? out.types.find((x) => x.name === c.type) : undefined;
    switch (c.kind) {
      case "property": {
        const v = c.value as PropertyDef | undefined;
        if (!t || !v) break;
        const cur = t.properties.find((p) => p.name === v.name);
        if (!cur) {
          if (c.op === "add") t.properties.push(clone(v));
        } else if (c.op === "update" && cur.type === "single_select" && v.options) {
          const opts = [...(cur.options ?? [])];
          for (const o of v.options) if (!opts.some((x) => x.value === o.value)) opts.push(clone(o));
          cur.options = opts;
        }
        break;
      }
      case "source": {
        const v = c.value as SourceBinding | undefined;
        const b = c.before as SourceBinding | undefined;
        const cur = t?.sources?.find((s) => s.id === c.name);
        if (!v || !cur) break;
        for (const [k, m] of Object.entries(v.map)) if (!(k in cur.map) && !(b && k in b.map)) cur.map = { ...cur.map, [k]: clone(m) };
        break;
      }
      case "synonym": {
        const add = ((c.value as string[] | undefined) ?? []).filter((s) => !((c.before as string[] | undefined) ?? []).includes(s));
        const owner = synonymOwner(out, c.name);
        if (owner) owner.synonyms = [...new Set([...(owner.synonyms ?? []), ...add])];
        break;
      }
      case "description": {
        const owner = synonymOwner(out, c.name);
        if (owner && !owner.description?.trim() && typeof c.value === "string") owner.description = c.value;
        break;
      }
      case "link": {
        const v = c.value as OntologyDef["links"][number] | undefined;
        if (v && c.op === "add" && !out.links.some((l) => l.name === v.name)) out.links.push(clone(v));
        break;
      }
    }
  }
  return out;
}

/** 撤销自动应用时把同样的改动从草稿里撤出（只撤和自动应用写进去的完全一样的部分） */
export function unrebaseOnDraft(draft: OntologyDef, changes: ChangeOp[]): OntologyDef {
  const out = clone(draft);
  for (const c of changes) {
    const t = c.type ? out.types.find((x) => x.name === c.type) : undefined;
    switch (c.kind) {
      case "property": {
        const v = c.value as PropertyDef | undefined;
        if (!t || !v) break;
        const i = t.properties.findIndex((p) => p.name === v.name);
        if (i < 0) break;
        const { slot: _s, ...cur } = t.properties[i];
        const { slot: _v, ...val } = v;
        if (c.op === "add" && sameJson(cur, val)) t.properties.splice(i, 1);
        else if (c.op === "update" && t.properties[i].type === "single_select") {
          const before = new Set(((c.before as PropertyDef | undefined)?.options ?? []).map((o) => o.value));
          const added = new Set((v.options ?? []).filter((o) => !before.has(o.value)).map((o) => o.value));
          t.properties[i].options = (t.properties[i].options ?? []).filter((o) => !added.has(o.value));
        }
        break;
      }
      case "source": {
        const v = c.value as SourceBinding | undefined;
        const b = c.before as SourceBinding | undefined;
        const cur = t?.sources?.find((s) => s.id === c.name);
        if (!v || !cur) break;
        const map = { ...cur.map };
        for (const [k, m] of Object.entries(v.map)) if (!(b && k in b.map) && k in map && sameJson(map[k], m)) delete map[k];
        cur.map = map;
        break;
      }
      case "synonym": {
        const added = ((c.value as string[] | undefined) ?? []).filter((s) => !((c.before as string[] | undefined) ?? []).includes(s));
        const owner = synonymOwner(out, c.name);
        if (owner?.synonyms) {
          owner.synonyms = owner.synonyms.filter((s) => !added.includes(s));
          if (!owner.synonyms.length) delete owner.synonyms;
        }
        break;
      }
      case "description": {
        const owner = synonymOwner(out, c.name);
        if (owner && owner.description === c.value) delete owner.description;
        break;
      }
      case "link": {
        const v = c.value as OntologyDef["links"][number] | undefined;
        const i = v ? out.links.findIndex((l) => sameJson(l, v)) : -1;
        if (i >= 0 && c.op === "add") out.links.splice(i, 1);
        break;
      }
    }
  }
  return out;
}

/** 同义词 / 说明挂在谁身上（ownerRef：def / type/x / property/x/y / metric/x） */
function synonymOwner(def: OntologyDef, ref: string): { synonyms?: string[]; description?: string } | null {
  const [k, a, b] = ref.split("/");
  if (k === "def") return def as { description?: string };
  if (k === "type") return def.types.find((t) => t.name === a) ?? null;
  if (k === "property") return def.types.find((t) => t.name === a)?.properties.find((p) => p.name === b) ?? null;
  if (k === "metric") return (def.metrics.find((m) => "name" in m && m.name === a) as { synonyms?: string[]; description?: string } | undefined) ?? null;
  return null;
}

// ---------------------------------------------------------------- 一般变更的句子（自动应用记录用）

/** 自动应用的一条变更写成一句话（没有发现句子时用，例如数据包更新） */
export function changeNote(c: ChangeOp, def: OntologyDef | null): BuildNote {
  const typeTitle = (name?: string) => (name ? (def?.types.find((t) => t.name === name)?.title ?? name) : "");
  switch (c.kind) {
    case "property": {
      const p = c.value as PropertyDef | undefined;
      return c.op === "add" ? note(msg("给{type}加了属性「{prop}」"), { type: typeTitle(c.type), prop: p?.title ?? c.name }) : note(msg("{type}的「{prop}」加了新选项"), { type: typeTitle(c.type), prop: p?.title ?? c.name });
    }
    case "source":
      return note(msg("{type}的来源「{source}」补上了新字段的映射"), { type: typeTitle(c.type), source: c.name });
    case "synonym":
      return note(msg("加了同义词：{words}"), { words: ((c.value as string[] | undefined) ?? []).filter((s) => !((c.before as string[] | undefined) ?? []).includes(s)).join("、") });
    case "description":
      return note(msg("补上了说明"));
    case "link":
      return note(msg("加了按编号自动对应的关系「{name}」"), { name: (c.value as { title?: string } | undefined)?.title ?? c.name });
    default:
      return note(msg("改了「{name}」"), { name: c.name });
  }
}
