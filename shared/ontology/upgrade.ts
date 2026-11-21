/**
 * 读取时的定义规范化（真实模型走查 9 阻断 1）：发布检查后来加了必填字段，早先发布的条目缺这些字段就把整个公共本体挡住发不出去。
 * 这里把能确定的补上——不是兼容层，读出来就是新形状，下次保存、发布时按新形状写回：
 * - 指标：grains 缺 → 日 / 周 / 月；perspective 缺 → ours；format 缺 → 按单位推断（有币种或金额属性 → currency，比率 → percent，其余 → number）；
 *   dimensions 缺 → []；timezone 缺 → 本体设置的时区；currency 金额指标缺 → 本体设置的币种；description 缺 → 空串。
 * - 验证规则：有 check 的补 severity（warn，只提醒，不会突然拒绝原来能写进去的数据）和 message（用说明 / 标题）；
 *   旧写法 type: "note" → 说明（guidance）；type: "exclusion" 带能解析的条件 → 给作用类型上的度量加 filter（排除这些行），
 *   并把说明留成一条说明；转不了的 → 说明并标 legacy（发布检查提示「旧写法，待处理」，不挡发布）。
 * 已经合规的条目原样返回（同一个对象引用），所以对新数据是恒等的；结果再跑一遍不变（幂等）。纯函数，不改传入的对象。
 */
import { lintExpr } from "./expr.ts";
import { isMetricReuse, type ConstraintDef, type GuidanceDef, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyDef } from "./types.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");

const GRAINS = ["day", "week", "month"] as const;
const PERSPECTIVES = ["ours", "platform"] as const;
const FORMATS = ["number", "currency", "percent", "ratio"] as const;
const SEVERITIES = ["error", "warn"] as const;

export type UpgradeSettings = { timezone?: string; currency?: string };

const propOf = (types: ObjectTypeDef[], typeName: string | undefined, prop: string | undefined) =>
  typeName && prop ? types.find((t) => t.name === typeName)?.properties?.find((p) => p.name === prop) : undefined;

/** 指标的显示格式按单位推断；用到的度量找不到（还没进草稿）时推断不了，返回 undefined */
export function inferFormat(m: Obj, def: OntologyDef): MetricDef["format"] | undefined {
  if (str(m.currency)) return "currency";
  const measures = (def.measures ?? []) as MeasureDef[];
  /** 度量是不是金额：找不到是 undefined */
  const money = (name: unknown): boolean | undefined => {
    const x = measures.find((y) => y.name === name);
    if (!x) return undefined;
    if (x.agg === "count" || x.agg === "count_distinct") return false;
    const p = propOf(def.types ?? [], x.on, x.property);
    return !!p && (p.type === "currency" || !!p.currency);
  };
  if (m.type === "ratio") {
    const [n, d] = [money(m.numerator), money(m.denominator)];
    if (n === undefined || d === undefined) return undefined;
    return n && !d ? "currency" : "percent";
  }
  if (m.type === "simple") {
    const x = money(m.measure);
    return x === undefined ? undefined : x ? "currency" : "number";
  }
  return m.type === "derived" ? "number" : undefined;
}

function upgradeMetric(m: unknown, def: OntologyDef, s: UpgradeSettings): unknown {
  if (!isObj(m) || isMetricReuse(m as never)) return m;
  const out: Obj = { ...m };
  let changed = false;
  const set = (k: string, v: unknown) => {
    out[k] = v;
    changed = true;
  };
  const grains = Array.isArray(m.grains) ? (m.grains as unknown[]).filter((g): g is (typeof GRAINS)[number] => (GRAINS as readonly unknown[]).includes(g)) : [];
  if (!Array.isArray(m.grains) || grains.length !== (m.grains as unknown[]).length || !grains.length) set("grains", grains.length ? grains : [...GRAINS]);
  if (!(PERSPECTIVES as readonly unknown[]).includes(m.perspective)) set("perspective", "ours");
  if (!Array.isArray(m.dimensions)) set("dimensions", []);
  if (typeof m.timezone !== "string" || !m.timezone) set("timezone", s.timezone || "UTC");
  if (typeof m.description !== "string") set("description", "");
  if (!(FORMATS as readonly unknown[]).includes(m.format)) set("format", inferFormat(out, def) ?? "number");
  if (out.format === "currency" && !str(out.currency) && s.currency) set("currency", s.currency);
  return changed ? out : m;
}

/** 旧验证规则里写「排除哪些行」的条件 */
const conditionOf = (c: Obj) => str(c.condition) || str(c.exclude) || str(c.where) || str(c.filter) || str(c.rule);
const textOf = (c: Obj) => str(c.description) || str(c.message) || str(c.text) || str(c.note) || str(c.title);

/** 条件能在这个类型上解析成布尔表达式 */
function parsesOn(cond: string, t: ObjectTypeDef | undefined): boolean {
  if (!t) return false;
  const props = Object.fromEntries((t.properties ?? []).filter((p) => !p.retired).map((p) => [p.name, p.type]));
  try {
    return lintExpr(cond, { props }, "boolean").length === 0;
  } catch {
    return false;
  }
}

type ConstraintOutcome = { keep?: ConstraintDef; guidance?: GuidanceDef; exclude?: { on: string; cond: string } };

function upgradeConstraint(c: unknown, def: OntologyDef): ConstraintOutcome | "same" {
  if (!isObj(c)) return {};
  const name = str(c.name);
  const on = str(c.on) || str(c.target) || str(c.type_name);
  const kind = str(c.type) || str(c.kind);
  const check = str(c.check);
  if (check && !kind) {
    const severity = (SEVERITIES as readonly unknown[]).includes(c.severity) ? (c.severity as ConstraintDef["severity"]) : "warn";
    const message = str(c.message) || textOf(c) || name;
    if (severity === c.severity && message === c.message && name && on) return "same";
    if (!name || !on) return legacy(c, name, on);
    return { keep: { name, on, check, severity, message, ...(typeof c.description === "string" ? { description: c.description } : {}) } };
  }
  if (kind === "note" || kind === "guidance") {
    const text = textOf(c) || conditionOf(c);
    if (!name || !text) return legacy(c, name, on);
    return { guidance: { name, text, ...(on ? { on } : {}) } };
  }
  if (kind === "exclusion" || kind === "exclude" || kind === "filter") {
    const cond = conditionOf(c);
    const t = (def.types ?? []).find((x) => x.name === on);
    if (name && cond && parsesOn(cond, t) && (def.measures ?? []).some((m) => m.on === on)) {
      const text = textOf(c);
      return { exclude: { on, cond }, ...(text ? { guidance: { name, text, on } } : {}) };
    }
    return legacy(c, name, on);
  }
  return legacy(c, name, on);
}

/** 转不了的旧验证规则：先当 AI 指令保留，标 legacy（发布检查提示待处理，不挡发布） */
function legacy(c: Obj, name: string, on: string): ConstraintOutcome {
  const text = [textOf(c), conditionOf(c) || str(c.check)].filter(Boolean).join("：") || name || "—";
  return { guidance: { name: name || "legacy_constraint", text: text.slice(0, 1000), ...(on ? { on } : {}), legacy: true } };
}

/** 给度量加上「排除这些行」：已经写过同一条件的不重复加 */
function withExclusion(filter: string | undefined, cond: string): string {
  const neg = `!(${cond})`;
  if (!filter) return neg;
  if (filter.includes(cond)) return filter;
  return `(${filter}) && ${neg}`;
}

/** 读取时的规范化（见文件头）。没有要改的返回同一个对象 */
export function upgradeDef<T extends OntologyDef | null | undefined>(def: T, settings: UpgradeSettings = {}): T {
  if (!def || !isObj(def)) return def;
  const d = def as OntologyDef;
  let changed = false;
  const metrics = Array.isArray(d.metrics) ? d.metrics.map((m) => upgradeMetric(m, d, settings)) : d.metrics;
  if (Array.isArray(d.metrics) && metrics.some((m, i) => m !== d.metrics[i])) changed = true;

  let constraints = d.constraints;
  let guidance = d.guidance;
  let measures = d.measures;
  if (Array.isArray(d.constraints)) {
    const keep: ConstraintDef[] = [];
    const addGuidance: GuidanceDef[] = [];
    const excludes: { on: string; cond: string }[] = [];
    let touched = false;
    for (const c of d.constraints as unknown[]) {
      const r = upgradeConstraint(c, d);
      if (r === "same") {
        keep.push(c as ConstraintDef);
        continue;
      }
      touched = true;
      if (r.keep) keep.push(r.keep);
      if (r.guidance) addGuidance.push(r.guidance);
      if (r.exclude) excludes.push(r.exclude);
    }
    if (touched) {
      changed = true;
      constraints = keep;
      const have = new Set((d.guidance ?? []).map((g) => g?.name));
      guidance = [...(d.guidance ?? []), ...addGuidance.filter((g) => !have.has(g.name) && (have.add(g.name), true))];
      if (excludes.length)
        measures = (d.measures ?? []).map((m) => {
          const hits = excludes.filter((x) => x.on === m.on);
          if (!hits.length) return m;
          const filter = hits.reduce<string | undefined>((f, x) => withExclusion(f, x.cond), m.filter);
          return filter === m.filter ? m : { ...m, filter };
        });
    }
  }
  const types = Array.isArray(d.types) ? d.types.map(upgradePtengineSources) : d.types;
  if (Array.isArray(d.types) && types.some((t, i) => t !== d.types[i])) changed = true;
  if (!changed) return def;
  return { ...d, types, metrics, constraints, guidance, measures } as T;
}

/** Ptengine 旧时间预设串 → CalendarTimeRange（last_N_days → lastDays；today / yesterday 原样） */
function ptengineRange(v: string): Record<string, unknown> | null {
  const m = /^last_(\d+)_days$/.exec(v);
  if (m) return { key: "lastDays", days: Number(m[1]) };
  if (v === "today" || v === "yesterday") return { key: v };
  return null;
}

/**
 * Ptengine 数据包 v1 存下的来源参数（customStart / customEnd、预设串 timeRange）→ v2 的 timeRange 对象。
 * Ptengine 11 月起所有入口只认 timeRange 对象（server/ontology/packs/ptengine.ts 文件头），已建好的本体读出来时就改写，不用重套数据包（安全评审 I3）。
 */
function upgradePtengineSources<T>(t: T): T {
  const type = t as unknown as { sources?: unknown[] };
  if (!isObj(type) || !Array.isArray(type.sources)) return t;
  let touched = false;
  const sources = type.sources.map((src) => {
    const x = src as { action?: unknown; integration?: unknown; pack?: { platform?: unknown }; input?: { params?: Record<string, unknown> } };
    if (!isObj(x) || x.action !== "Run-Query" || (x.integration !== "ptengine" && x.pack?.platform !== "ptengine") || !isObj(x.input) || !isObj(x.input.params)) return src;
    const p = x.input.params;
    let next: Record<string, unknown> | null = null;
    if (p.customStart !== undefined || p.customEnd !== undefined) {
      const { customStart, customEnd, ...rest } = p;
      next = { ...rest, timeRange: { key: "custom", startTime: customStart, endTime: customEnd } };
    } else if (typeof p.timeRange === "string") {
      const r = ptengineRange(p.timeRange);
      if (r) next = { ...p, timeRange: r };
    }
    if (!next) return src;
    touched = true;
    return { ...x, input: { ...x.input, params: next } };
  });
  return touched ? ({ ...type, sources } as unknown as T) : t;
}

/** 标了 legacy 的说明（旧写法的验证规则，待处理） */
export const legacyGuidance = (def: OntologyDef | null | undefined): GuidanceDef[] => (def?.guidance ?? []).filter((g) => !!g?.legacy);

/** 库里存的定义 JSON → 规范化后的定义（settings 是本体设置的 JSON，补时区 / 币种用；读不出时按 UTC、不补币种） */
export function parseStoredDef(json: string, settings?: string | null): OntologyDef {
  let s: UpgradeSettings = {};
  try {
    const v = JSON.parse(settings || "{}");
    if (isObj(v)) s = { timezone: str(v.timezone) || undefined, currency: str(v.currency) || undefined };
  } catch {
    s = {};
  }
  return upgradeDef(JSON.parse(json) as OntologyDef, s);
}
