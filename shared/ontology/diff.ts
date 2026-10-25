/**
 * 定义差异与变更应用（计划 §A.7）：diffDefs(from, to) → ChangeOp[]，applyChanges(def, cs) → 新定义。
 * 约定见 types.ts 的 ChangeOp 注释。服务端维护的字段（属性 slot、类型 uniqueSlots、指标 version / availability）
 * 不进差异，应用变更时沿用原值。构建元数据（profiles、reviewed、build）不进差异，applyChanges 原样保留。
 * 数组顺序不算语义：新增的条目追加在末尾；可选数组「没有」与「空」等价。
 */
import { msg } from "../i18n/index.ts";
import { sameJson, sha256Hex } from "./hash.ts";
import { parseName } from "./names.ts";
import {
  emptyDef,
  isMetricReuse,
  metricKey,
  type ChangeGroup,
  type ChangeKind,
  type ChangeOp,
  type MetricDef,
  type MetricReuse,
  type ObjectTypeDef,
  type OntologyDef,
  type OntologySettings,
  type PropertyDef,
  type SourceBinding,
} from "./types.ts";

export const changeId = (kind: ChangeKind, type: string | undefined, name: string, op: ChangeOp["op"]) => sha256Hex(`${kind}\n${type ?? ""}\n${name}\n${op}`).slice(0, 12);

export function groupOf(kind: ChangeKind): ChangeGroup {
  switch (kind) {
    case "metric":
    case "measure":
    case "segment":
      return "metric";
    case "identityRule":
      return "identity";
    case "groupingRule":
      return "grouping";
    case "action":
      return "action";
    case "guidance":
      return "guidance";
    default:
      return "structure";
  }
}

/** 补 id 与 group（搭建模式提交的变更可以不带） */
export function normalizeChange(c: Omit<ChangeOp, "id" | "group"> & { id?: string; group?: ChangeGroup }): ChangeOp {
  return { ...c, id: c.id || changeId(c.kind, c.type, c.name, c.op), group: c.group ?? groupOf(c.kind) } as ChangeOp;
}

const make = (op: ChangeOp["op"], kind: ChangeKind, name: string, extra: { type?: string; value?: unknown; before?: unknown } = {}): ChangeOp => {
  const c: ChangeOp = { id: changeId(kind, extra.type, name, op), op, kind, name, group: groupOf(kind) };
  if (extra.type !== undefined) c.type = extra.type;
  if (extra.value !== undefined) c.value = extra.value;
  if (extra.before !== undefined) c.before = extra.before;
  return c;
};

// ── 归属（同义词与说明挂在谁身上） ──

export type Owner = { kind: "def" } | { kind: "type"; type: string } | { kind: "property"; type: string; property: string } | { kind: "metric"; metric: string };
export const ownerRef = (o: Owner) => (o.kind === "def" ? "def" : o.kind === "type" ? `type/${o.type}` : o.kind === "property" ? `property/${o.type}/${o.property}` : `metric/${o.metric}`);
export function parseOwner(ref: string): Owner | null {
  const [k, a, b] = ref.split("/");
  if (k === "def") return { kind: "def" };
  if (k === "type" && a) return { kind: "type", type: a };
  if (k === "property" && a && b) return { kind: "property", type: a, property: b };
  if (k === "metric" && a) return { kind: "metric", metric: a };
  return null;
}
const ownerType = (o: Owner) => (o.kind === "type" || o.kind === "property" ? o.type : undefined);

// ── 去掉服务端字段与拆出来的字段 ──

const omit = <T extends object, K extends keyof T>(o: T, keys: K[]): Omit<T, K> => {
  const r = { ...o };
  for (const k of keys) delete r[k];
  return r;
};
const propValue = (p: PropertyDef) => omit(p, ["slot"]);
const propShell = (p: PropertyDef) => omit(p, ["slot", "synonyms", "description"]);
const typeValue = (t: ObjectTypeDef): ObjectTypeDef => ({ ...omit(t, ["uniqueSlots"]), properties: t.properties.map(propValue) });
const typeShell = (t: ObjectTypeDef) => omit(t, ["properties", "sources", "synonyms", "description", "uniqueSlots", "owner"]);
const metricValue = (m: MetricDef | MetricReuse) => (isMetricReuse(m) ? m : omit(m, ["version", "availability", "certified"]));
const metricShell = (m: MetricDef | MetricReuse) => (isMetricReuse(m) ? m : omit(m, ["version", "availability", "certified", "synonyms"]));
const identityKey = (r: Record<string, unknown>, i: number) => (typeof r.name === "string" && r.name ? r.name : `#${i}`);
const syn = (x: { synonyms?: string[] } | undefined) => x?.synonyms ?? [];
const desc = (x: { description?: string } | undefined) => x?.description ?? "";

export function diffDefs(from: OntologyDef | null, to: OntologyDef): ChangeOp[] {
  const f = from ?? emptyDef();
  const out: ChangeOp[] = [];
  const synonyms = (o: Owner, a: string[], b: string[]) => {
    if (!sameJson(a, b)) out.push(make("update", "synonym", ownerRef(o), { type: ownerType(o), value: b, before: a }));
  };
  const description = (o: Owner, a: string, b: string) => {
    if (a === b) return;
    const op = !a ? "add" : !b ? "remove" : "update";
    out.push(make(op, "description", ownerRef(o), { type: ownerType(o), value: b || undefined, before: a || undefined }));
  };
  const named = <T>(kind: ChangeKind, a: T[], b: T[], key: (x: T, i: number) => string, value: (x: T) => unknown, extra?: (x: T, y: T) => void, type?: string) => {
    const before = new Map(a.map((x, i) => [key(x, i), x]));
    const after = new Set<string>();
    b.forEach((y, i) => {
      const k = key(y, i);
      after.add(k);
      const x = before.get(k);
      if (x === undefined) out.push(make("add", kind, k, { type, value: value(y) }));
      else {
        if (!sameJson(value(x), value(y))) out.push(make("update", kind, k, { type, value: value(y), before: value(x) }));
        extra?.(x, y);
      }
    });
    a.forEach((x, i) => {
      const k = key(x, i);
      if (!after.has(k)) out.push(make("remove", kind, k, { type, before: value(x) }));
    });
  };

  description({ kind: "def" }, desc(f), desc(to));

  // 类型：外壳、属性、来源、同义词、说明分开出
  const fromTypes = new Map(f.types.map((t) => [t.name, t]));
  for (const t of to.types) {
    const prev = fromTypes.get(t.name);
    if (!prev) {
      out.push(make("add", "type", t.name, { value: typeValue(t) }));
      continue;
    }
    if (!sameJson(typeShell(prev), typeShell(t))) out.push(make("update", "type", t.name, { value: typeShell(t), before: typeShell(prev) }));
    // 负责人（P1 N2）：类型上的 owner 单独一条（type、name 都是类型名）
    if (!sameJson(prev.owner ?? null, t.owner ?? null)) out.push(make(!prev.owner ? "add" : !t.owner ? "remove" : "update", "owner", t.name, { type: t.name, value: t.owner, before: prev.owner }));
    const fromProps = new Map(prev.properties.map((p) => [p.name, p]));
    const toProps = new Set(t.properties.map((p) => p.name));
    for (const p of t.properties) {
      const pp = fromProps.get(p.name);
      if (!pp) {
        out.push(make("add", "property", p.name, { type: t.name, value: propValue(p) }));
        continue;
      }
      if (!sameJson(propShell(pp), propShell(p))) out.push(make("update", "property", p.name, { type: t.name, value: propShell(p), before: propShell(pp) }));
      synonyms({ kind: "property", type: t.name, property: p.name }, syn(pp), syn(p));
      description({ kind: "property", type: t.name, property: p.name }, desc(pp), desc(p));
    }
    for (const p of prev.properties) if (!toProps.has(p.name)) out.push(make("remove", "property", p.name, { type: t.name, before: propValue(p) }));
    named<SourceBinding>("source", prev.sources ?? [], t.sources ?? [], (s) => s.id, (s) => s, undefined, t.name);
    synonyms({ kind: "type", type: t.name }, syn(prev), syn(t));
    description({ kind: "type", type: t.name }, desc(prev), desc(t));
  }
  const toTypes = new Set(to.types.map((t) => t.name));
  for (const t of f.types) if (!toTypes.has(t.name)) out.push(make("remove", "type", t.name, { before: typeValue(t) }));

  named("link", f.links, to.links, (x) => x.name, (x) => x);
  named("constraint", f.constraints, to.constraints, (x) => x.name, (x) => x);
  named("guidance", f.guidance, to.guidance, (x) => x.name, (x) => x);
  named("measure", f.measures, to.measures, (x) => x.name, (x) => x);
  // 指标：同义词单独出（两边都是完整定义时）
  {
    const before = new Map(f.metrics.map((m) => [metricKey(m), m]));
    const after = new Set<string>();
    for (const m of to.metrics) {
      const k = metricKey(m);
      after.add(k);
      const x = before.get(k);
      if (!x) out.push(make("add", "metric", k, { value: metricValue(m) }));
      else if (isMetricReuse(x) !== isMetricReuse(m)) out.push(make("update", "metric", k, { value: metricValue(m), before: metricValue(x) }));
      else {
        if (!sameJson(metricShell(x), metricShell(m))) out.push(make("update", "metric", k, { value: metricShell(m), before: metricShell(x) }));
        if (!isMetricReuse(m) && !isMetricReuse(x)) synonyms({ kind: "metric", metric: k }, syn(x), syn(m));
      }
    }
    for (const m of f.metrics) if (!after.has(metricKey(m))) out.push(make("remove", "metric", metricKey(m), { before: metricValue(m) }));
  }
  named("action", f.actions, to.actions, (x) => x.name, (x) => x);
  named("groupingRule", f.groupingRules ?? [], to.groupingRules ?? [], (x) => x.name, (x) => x);
  // 分群：整条一起比（同义词、说明也在里面）；服务端写回的 availability 不进差异
  named("segment", f.segments ?? [], to.segments ?? [], (x) => x.name, (x) => omit(x, ["availability"]));
  named("identityRule", f.identityRules ?? [], to.identityRules ?? [], identityKey, (x) => x);

  // 场景：uses、extends
  const fu = new Set(f.uses ?? []);
  const tu = new Set(to.uses ?? []);
  for (const u of tu) if (!fu.has(u)) out.push(make("add", "uses", u, { value: u }));
  for (const u of fu) if (!tu.has(u)) out.push(make("remove", "uses", u, { before: u }));
  const coreTypes = new Set([...Object.keys(f.extends ?? {}), ...Object.keys(to.extends ?? {})]);
  for (const ct of coreTypes) named("extension", f.extends?.[ct]?.properties ?? [], to.extends?.[ct]?.properties ?? [], (p) => p.name, propValue, undefined, ct);
  return out;
}

// ── 应用 ──

/** 变更对不上定义（例如改一个不存在的类型）。message 是中文源文案 */
export class ChangeApplyError extends Error {
  constructor(
    message: string,
    readonly params: Record<string, string>,
  ) {
    super(message);
  }
}

const upsert = <T>(list: T[], key: (x: T, i: number) => string, k: string, value: T) => {
  const i = list.findIndex((x, j) => key(x, j) === k);
  if (i < 0) list.push(value);
  else list[i] = value;
};
const removeKey = <T>(list: T[], key: (x: T, i: number) => string, k: string) => list.filter((x, i) => key(x, i) !== k);
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const setOpt = <T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined, empty: (v: T[K]) => boolean) => {
  if (v === undefined || empty(v)) delete o[k];
  else o[k] = v;
};

export function applyChanges(def: OntologyDef, cs: ChangeOp[]): OntologyDef {
  const d = clone(def);
  const needType = (c: ChangeOp, name = c.type ?? "") => {
    const t = d.types.find((x) => x.name === name);
    if (!t) throw new ChangeApplyError(msg("变更「{name}」要改的类型「{type}」不存在"), { name: c.name, type: name });
    return t;
  };
  for (const c of cs) {
    const v = clone(c.value);
    switch (c.kind) {
      case "type": {
        if (c.op === "remove") d.types = d.types.filter((t) => t.name !== c.name);
        else if (c.op === "add") upsert(d.types, (t) => t.name, c.name, v as ObjectTypeDef);
        else {
          const t = needType(c, c.name);
          const keep = { properties: t.properties, sources: t.sources, synonyms: t.synonyms, description: t.description, uniqueSlots: t.uniqueSlots, owner: v && typeof v === "object" && Object.hasOwn(v, "owner") ? (v as ObjectTypeDef).owner : t.owner };
          const next = { ...(v as ObjectTypeDef), ...keep } as ObjectTypeDef;
          for (const k of Object.keys(keep) as (keyof typeof keep)[]) if (next[k] === undefined) delete next[k];
          upsert(d.types, (x) => x.name, c.name, next);
        }
        break;
      }
      case "property": {
        const t = needType(c);
        if (c.op === "remove") t.properties = t.properties.filter((p) => p.name !== c.name);
        else {
          const old = t.properties.find((p) => p.name === c.name);
          const next = { ...(v as PropertyDef) };
          if (c.op === "update" && old) {
            if (old.synonyms) next.synonyms = old.synonyms;
            if (old.description !== undefined) next.description = old.description;
          }
          if (old?.slot) next.slot = old.slot;
          upsert(t.properties, (p) => p.name, c.name, next);
        }
        break;
      }
      case "source": {
        const t = needType(c);
        if (c.op === "remove") setOpt(t, "sources", (t.sources ?? []).filter((s) => s.id !== c.name), (x) => !x?.length);
        else {
          t.sources ??= [];
          upsert(t.sources, (s) => s.id, c.name, v as SourceBinding);
        }
        break;
      }
      case "synonym":
      case "description": {
        const o = parseOwner(c.name);
        if (!o) throw new ChangeApplyError(msg("变更「{name}」要改的类型「{type}」不存在"), { name: c.name, type: c.type ?? "" });
        let target: { synonyms?: string[]; description?: string };
        if (o.kind === "def") target = d;
        else if (o.kind === "type") target = needType(c, o.type);
        else if (o.kind === "property") {
          const p = needType(c, o.type).properties.find((x) => x.name === o.property);
          if (!p) throw new ChangeApplyError(msg("变更「{name}」要改的类型「{type}」不存在"), { name: c.name, type: o.type });
          target = p;
        } else {
          const m = d.metrics.find((x) => !isMetricReuse(x) && x.name === o.metric) as MetricDef | undefined;
          if (!m) throw new ChangeApplyError(msg("变更「{name}」要改的类型「{type}」不存在"), { name: c.name, type: o.metric });
          target = m;
        }
        if (c.kind === "synonym") setOpt(target, "synonyms", c.op === "remove" ? undefined : (v as string[]), (x) => !x?.length);
        else setOpt(target, "description", c.op === "remove" ? undefined : (v as string), (x) => !x);
        break;
      }
      case "link":
        d.links = c.op === "remove" ? removeKey(d.links, (x) => x.name, c.name) : (upsert(d.links, (x) => x.name, c.name, v as never), d.links);
        break;
      case "constraint":
        d.constraints = c.op === "remove" ? removeKey(d.constraints, (x) => x.name, c.name) : (upsert(d.constraints, (x) => x.name, c.name, v as never), d.constraints);
        break;
      case "guidance":
        d.guidance = c.op === "remove" ? removeKey(d.guidance, (x) => x.name, c.name) : (upsert(d.guidance, (x) => x.name, c.name, v as never), d.guidance);
        break;
      case "measure":
        d.measures = c.op === "remove" ? removeKey(d.measures, (x) => x.name, c.name) : (upsert(d.measures, (x) => x.name, c.name, v as never), d.measures);
        break;
      case "action":
        d.actions = c.op === "remove" ? removeKey(d.actions, (x) => x.name, c.name) : (upsert(d.actions, (x) => x.name, c.name, v as never), d.actions);
        break;
      case "metric": {
        if (c.op === "remove") {
          d.metrics = removeKey(d.metrics, metricKey, c.name);
          break;
        }
        const old = d.metrics.find((x) => metricKey(x) === c.name);
        const next = v as MetricDef | MetricReuse;
        if (old && !isMetricReuse(old) && !isMetricReuse(next)) {
          if (c.op === "update" && old.synonyms) next.synonyms = old.synonyms;
          if (old.version !== undefined) next.version = old.version;
          if (old.availability) next.availability = old.availability;
          if (old.certified) next.certified = old.certified;
        }
        upsert(d.metrics, metricKey, c.name, next);
        break;
      }
      case "segment": {
        const list = d.segments ?? [];
        if (c.op === "remove") setOpt(d, "segments", removeKey(list, (x) => x.name, c.name), (x) => !x?.length);
        else {
          const old = list.find((x) => x.name === c.name);
          const next = { ...(v as NonNullable<OntologyDef["segments"]>[number]) };
          if (old?.availability) next.availability = old.availability;
          upsert(list, (x) => x.name, c.name, next);
          d.segments = list;
        }
        break;
      }
      case "groupingRule": {
        const list = d.groupingRules ?? [];
        if (c.op === "remove") setOpt(d, "groupingRules", removeKey(list, (x) => x.name, c.name), (x) => !x?.length);
        else (upsert(list, (x) => x.name, c.name, v as never), (d.groupingRules = list));
        break;
      }
      case "identityRule": {
        const list = d.identityRules ?? [];
        if (c.op === "remove") setOpt(d, "identityRules", removeKey(list, identityKey, c.name), (x) => !x?.length);
        else (upsert(list, identityKey, c.name, v as never), (d.identityRules = list));
        break;
      }
      case "uses": {
        const list = (d.uses ?? []).filter((u) => u !== c.name);
        if (c.op !== "remove") list.push(c.name);
        setOpt(d, "uses", list, (x) => !x?.length);
        break;
      }
      case "extension": {
        const ct = c.type ?? "";
        const ext = (d.extends ??= {});
        const props = ext[ct]?.properties ?? [];
        if (c.op === "remove") {
          const rest = props.filter((p) => p.name !== c.name);
          if (rest.length) ext[ct] = { properties: rest };
          else delete ext[ct];
        } else {
          const old = props.find((p) => p.name === c.name);
          const next = { ...(v as PropertyDef) };
          if (old?.slot) next.slot = old.slot;
          upsert(props, (p) => p.name, c.name, next);
          ext[ct] = { properties: props };
        }
        if (!Object.keys(ext).length) delete d.extends;
        break;
      }
      case "owner": {
        const t = needType(c, c.type ?? c.name);
        setOpt(t, "owner", c.op === "remove" ? undefined : (v as ObjectTypeDef["owner"]), (x) => !x);
        break;
      }
      case "setting":
        // 设置不在定义里：由 applySettingChanges 处理
        break;
    }
  }
  return d;
}

/** setting 类变更应用到设置（name = 设置键；values 的单项写成 "values.<k>"） */
export function applySettingChanges(s: OntologySettings, cs: ChangeOp[]): OntologySettings {
  const out: OntologySettings = clone(s);
  for (const c of cs) {
    if (c.kind !== "setting") continue;
    if (c.name.startsWith("values.")) {
      const k = c.name.slice("values.".length);
      if (c.op === "remove") delete out.values[k];
      else out.values[k] = String(c.value ?? "");
    } else if (c.op === "remove") delete (out as Record<string, unknown>)[c.name];
    else (out as Record<string, unknown>)[c.name] = clone(c.value);
  }
  return out;
}

/**
 * 场景变更集里改公共本体定义的条目拆出来（设计 §1.1.2 第 1 条：场景不能改公共本体，只能提「公共本体变更」）。
 * 判断：目标是公共本体里的类型（及其属性、来源、同义词、说明）、任何来源绑定、来自集成的新类型、ID 映射规则，
 * 或者对公共本体里已有的关系 / 度量 / 指标 / 验证规则 / 动作 / 说明 / 分组规则的修改与删除（不带场景前缀的名字）。
 * 场景自己的扩展、uses、带 overrides 的同名指标留在场景。
 */
export function splitCoreChanges(cs: ChangeOp[], coreDef: OntologyDef | null): { core: ChangeOp[]; scenario: ChangeOp[] } {
  const core: ChangeOp[] = [];
  const scenario: ChangeOp[] = [];
  const coreTypes = new Set((coreDef?.types ?? []).map((t) => t.name));
  const has = (list: { name: string }[] | undefined, n: string) => (list ?? []).some((x) => x.name === n);
  const coreNamed = (c: ChangeOp): boolean => {
    if (parseName(c.name).scope !== null) return false;
    switch (c.kind) {
      case "link":
        return has(coreDef?.links, c.name);
      case "measure":
        return has(coreDef?.measures, c.name);
      case "constraint":
        return has(coreDef?.constraints, c.name);
      case "action":
        return has(coreDef?.actions, c.name);
      case "guidance":
        return has(coreDef?.guidance, c.name);
      case "groupingRule":
        return has(coreDef?.groupingRules, c.name);
      case "segment":
        return has(coreDef?.segments, c.name);
      case "metric": {
        const v = c.value as Partial<MetricDef & MetricReuse> | undefined;
        if (v && (v.reuse || v.overrides)) return false;
        return (coreDef?.metrics ?? []).some((m) => !isMetricReuse(m) && m.name === c.name);
      }
      default:
        return false;
    }
  };
  for (const c of cs) {
    let isCore = false;
    if (c.kind === "source" || c.kind === "identityRule") isCore = true;
    else if (c.kind === "type") isCore = coreTypes.has(c.name) || (c.op === "add" && (c.value as ObjectTypeDef | undefined)?.origin === "source");
    else if (c.kind === "property" || c.kind === "owner") isCore = coreTypes.has(c.type ?? c.name);
    else if (c.kind === "synonym" || c.kind === "description") {
      const o = parseOwner(c.name);
      isCore = !!o && ((o.kind !== "def" && o.kind !== "metric" && coreTypes.has(o.type)) || (o.kind === "metric" && (coreDef?.metrics ?? []).some((m) => !isMetricReuse(m) && m.name === o.metric)));
    } else if (c.kind === "extension" || c.kind === "uses" || c.kind === "setting") isCore = false;
    else isCore = coreNamed(c);
    (isCore ? core : scenario).push(c);
  }
  return { core, scenario };
}
