// 本体运行时（计划 M1-6）：按 Agent 绑定（本体 id 列表）装出一次运行用的定义——公共本体 + 绑定的场景，类型 / 关系 / 度量 / 指标 / 动作
// 摊平成全名索引，带上公共本体的设置（setting.* 取值、时区、币种）。是对象层 InstanceRuntime 的超集（catalogOf 照样能用）。
// - 权限：绑定的每个本体按运行者的查看权限读（看不到的跳过，记进 skipped）；只绑了场景时，公共本体按「场景依赖」读已发布版本（不判权限）。
// - 裁剪：绑定了公共本体 → 公共本体的全部类型；只绑场景 → 场景 uses 的公共类型 + 场景自己的类型。关系两端都在范围里才留。
// - 指标：公共本体的（绑了公共本体时）、场景的（全名「slug.name」）、场景 reuse 的公共指标、度量全落在场景 uses 类型上的公共指标（scope = core）。
// - draft: true 给评估与试算用：用草稿（按发布规则补上槽位、指标版本与可算性），v 仍是已发布的版本号。
//   drafts 可以按本体 id 换掉库里的草稿（试算还没保存的口径选项；M2-3 previewMetric）。
import { hydrateDetailRow } from "../assets/repo";
import { getOntology, ontologyData, coreRow } from "./defs.ts";
import { publishedVersion, type PublishedVersion } from "./runtime-cache.ts";
import { scheduleLabels } from "./name-labels.ts";
import type { OntologyLabels } from "../../shared/ontology/name-labels.ts";
import { finalizeDefinition } from "./publish.ts";
import { catalogOf } from "./catalog.ts";
import { repo } from "../db/data-source.ts";
import { AssetOntologies } from "../db/entities.ts";
import type { Context } from "../store";
import { definitionHash } from "../../shared/ontology/version.ts";
import { parseStoredDef } from "../../shared/ontology/upgrade.ts";
import { resolveName, scopedName, type NameScope } from "../../shared/ontology/names.ts";
import { coreMetricsInScope } from "../../shared/ontology/scope.ts";
import { isMetricReuse, type SegmentDef, type ActionDef, type Layer, type LinkDef, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyDef, type OntologySettings } from "../../shared/ontology/types.ts";

/** labels：这一版的多语言叫法（server/ontology/name-labels.ts；还没生成是 undefined，照用原文） */
export type RuntimeUnit = { id: string; layer: Layer; slug: string; title: string; v: number; def: OntologyDef; definitionHash: string; labels?: OntologyLabels | null };
export type RuntimeType = ObjectTypeDef & { ontologyId: string };
export type RuntimeLink = LinkDef & { ontologyId: string; /** 全名 */ fromType: string; toType: string };
export type RuntimeMeasure = MeasureDef & { ontologyId: string; /** 全名 */ fullName: string; onType: string };
export type RuntimeMetric = {
  def: MetricDef;
  /** 全名：公共本体原样，场景「slug.name」 */
  name: string;
  ontologyId: string;
  v: number;
  definitionHash: string;
  /** "core" 或场景标识 */
  scope: "core" | string;
  scenarioTitle?: string;
  /** 场景里 reuse 的公共指标：从哪个场景来 */
  reusedBy?: string[];
};

/** 分群（P1 N1）：全名「slug.name」（公共本体原样）；on 是类型全名；metrics 是条件里写的指标名 → 运行时里的全名；links 是条件里写的关系名 → 存储名、方向、对端类型 */
export type RuntimeSegment = {
  def: SegmentDef;
  name: string;
  ontologyId: string;
  v: number;
  scope: "core" | string;
  on: string;
  metrics: Record<string, string>;
  links: Record<string, { link: string; dir: "out" | "in"; peer: string }>;
};

export type OntologyRuntime = {
  core: (RuntimeUnit & { layer: "core" }) | null;
  scenarios: (RuntimeUnit & { layer: "scenario" })[];
  types: Map<string, RuntimeType>;
  links: Map<string, RuntimeLink>;
  measures: Map<string, RuntimeMeasure>;
  metrics: Map<string, RuntimeMetric>;
  actions: Map<string, ActionDef & { ontologyId: string }>;
  /** 分群（P1 N1）：绑定单元里、作用的类型在范围里的 */
  segments?: Map<string, RuntimeSegment>;
  settings: OntologySettings;
  /** 绑定里看不到 / 没发布的本体 */
  skipped: { id: string; reason: "not_found" | "unpublished" }[];
  draft: boolean;
  /** 公共本体是否在绑定里（只绑场景时公共本体只按依赖装进来） */
  coreBound: boolean;
  /**
   * 已经同步过、有同步数据可读的来源类型（S 按需同步；loadRuntime 读同步状态）：要先同步才能算的口径（自有口径 ROAS、MER），
   * 用到的来源类型都在这里时就是能算的口径（server/ontology/basis.ts basisAvailable）。手搭的运行时没有它，按「都没同步」看
   */
  synced?: ReadonlySet<string>;
};

const DEFAULT_SETTINGS: OntologySettings = { autoApply: true, values: {}, timezone: "UTC", currency: "USD" };

type Loaded = { id: string; name: string; layer: Layer; slug: string; v: number; def: OntologyDef; hash: string; settings: OntologySettings; labels?: OntologyLabels | null };

/** 这一版的叫法：有就用；还没有时在后台补（不等）。草稿运行时用已发布那一版的 */
async function labelsOf(ctx: Context, a: { id: string; name: string; layer: Layer }, v: number, pub?: Pick<PublishedVersion, "def" | "labels"> | null): Promise<OntologyLabels | null> {
  if (!v) return null;
  const p = pub ?? (await publishedVersion(ctx.workspaceId, a.id, v));
  if (!p) return null;
  if (!p.labels || p.labels.incomplete) scheduleLabels(ctx, { ontologyId: a.id, v, def: p.def, layer: a.layer, title: a.name });
  return p.labels;
}

/** 试算用：按本体 id（公共本体也可以用 "core"）替换库里的草稿（计划 M2-3 previewMetric） */
type DraftOverrides = Record<string, OntologyDef>;
const overrideOf = (drafts: DraftOverrides | undefined, id: string, layer: Layer) => drafts?.[id] ?? (layer === "core" ? drafts?.core : undefined);
/** 试算用：按本体 id（公共本体也可以用 "core"）盖上还没保存的设置（确认卡预览：同一批提交里的设置，走查 walk-final3） */
type SettingOverrides = Record<string, Partial<OntologySettings>>;
const withSettings = (base: OntologySettings, o: SettingOverrides | undefined, id: string, layer: Layer): OntologySettings => {
  const x = o?.[id] ?? (layer === "core" ? o?.core : undefined);
  return x ? { ...base, ...x, values: { ...base.values, ...(x.values ?? {}) } } : base;
};

async function loadUnit(ctx: Context, id: string, draft: boolean, coreDef: OntologyDef | null, drafts?: DraftOverrides, settingOverrides?: SettingOverrides): Promise<Loaded | "not_found" | "unpublished"> {
  let a;
  try {
    a = await getOntology(ctx, id, { need: "view" });
  } catch {
    return "not_found";
  }
  const d = ontologyData(a);
  const settings = withSettings({ ...DEFAULT_SETTINGS, ...(d.settings ?? {}) }, settingOverrides, a.id, d.layer);
  if (draft) {
    const def = finalizeDefinition(d.published, overrideOf(drafts, a.id, d.layer) ?? d.draft, d.layer, d.slug, d.layer === "core" ? null : coreDef);
    return { id: a.id, name: a.name, layer: d.layer, slug: d.slug, v: d.v, def, hash: definitionHash(def), settings, labels: await labelsOf(ctx, { id: a.id, name: a.name, layer: d.layer }, d.v) };
  }
  if (!d.v) return "unpublished";
  const pub = await publishedVersion(ctx.workspaceId, a.id, d.v);
  if (!pub) return "unpublished";
  return { id: a.id, name: a.name, layer: d.layer, slug: d.slug, v: d.v, def: pub.def, hash: pub.definitionHash, settings, labels: await labelsOf(ctx, { id: a.id, name: a.name, layer: d.layer }, d.v, pub) };
}

/** 公共本体按场景依赖读（不判权限）：已发布版本；draft 时用草稿 */
async function coreForScenarios(ctx: Context, draft: boolean, drafts?: DraftOverrides, settingOverrides?: SettingOverrides): Promise<Loaded | null> {
  const row = await coreRow(ctx);
  if (!row?.locatorId || row.deletedAt) return null;
  const d = await hydrateDetailRow("ontology", ctx.workspaceId, await repo(AssetOntologies).findOne({ where: { id: row.locatorId } }));
  if (!d) return null;
  const settings = withSettings({ ...DEFAULT_SETTINGS, ...(JSON.parse(d.settings || "{}") as Partial<OntologySettings>) }, settingOverrides, row.id, "core");
  const v = Number(d.v) || 0;
  if (draft) {
    const published = d.published ? parseStoredDef(d.published, d.settings) : null;
    const def = finalizeDefinition(published, overrideOf(drafts, row.id, "core") ?? parseStoredDef(d.draft, d.settings), "core", "core", null);
    return { id: row.id, name: row.name, layer: "core", slug: "core", v, def, hash: definitionHash(def), settings, labels: await labelsOf(ctx, { id: row.id, name: row.name, layer: "core" }, v) };
  }
  if (!v) return null;
  const pub = await publishedVersion(ctx.workspaceId, row.id, v);
  return pub ? { id: row.id, name: row.name, layer: "core", slug: "core", v, def: pub.def, hash: pub.definitionHash, settings, labels: await labelsOf(ctx, { id: row.id, name: row.name, layer: "core" }, v, pub) } : null;
}

/**
 * 运行时用的设置（演示主线缺陷 4：广告账户写进了场景设置，运行时只读公共本体，问数答「本体设置里还没填」）：
 * 时区、币种等跟公共本体；来源参数（values）= 数据包的默认值 ← 公共本体 ← 场景（场景覆盖，多个场景按顺序后者覆盖）。
 */
async function mergedSettings(core: Loaded | null, scenarios: Loaded[]): Promise<OntologySettings> {
  const base = core?.settings ?? scenarios[0]?.settings ?? { ...DEFAULT_SETTINGS };
  const { packSettingDefaultValues } = await import("./packs/index.ts");
  const values = { ...packSettingDefaultValues(), ...(core?.settings.values ?? {}) };
  for (const s of scenarios) for (const [k, v] of Object.entries(s.settings.values ?? {})) if (typeof v === "string" && v.trim()) values[k] = v;
  return { ...base, values };
}

/**
 * 按绑定装运行时。binding.ids 是本体资产 id（ontology_…；"core" 指公共本体）；binding.actions 是允许的动作全名（不给 = 全部）。
 * 绑定为空或全部看不到时返回空运行时（core 为 null、没有类型）。
 */
export async function loadRuntime(ctx: Context, binding: { ids: string[]; actions?: string[] }, o: { draft?: boolean; drafts?: DraftOverrides; settings?: SettingOverrides } = {}): Promise<OntologyRuntime> {
  const draft = !!o.draft;
  const skipped: OntologyRuntime["skipped"] = [];
  const loaded: Loaded[] = [];
  const ids = [...new Set(binding.ids ?? [])];
  let core: Loaded | null = null;
  let coreBound = false;
  // 先装公共本体（场景的名字解析要用到）
  const coreRef = await coreRow(ctx);
  for (const id of ids) {
    if (id !== "core" && id !== coreRef?.id) continue;
    // 没有公共本体时不顺手建一个（getOntology("core") 会建）
    const r = coreRef && !coreRef.deletedAt ? await loadUnit(ctx, coreRef.id, draft, null, o.drafts, o.settings) : "not_found";
    if (typeof r === "string") skipped.push({ id, reason: r });
    else {
      core = r;
      coreBound = true;
    }
  }
  for (const id of ids) {
    if (id === "core" || id === coreRef?.id) continue;
    const r = await loadUnit(ctx, id, draft, core?.def ?? (await coreForScenarios(ctx, draft, o.drafts, o.settings))?.def ?? null, o.drafts, o.settings);
    if (typeof r === "string") skipped.push({ id, reason: r });
    else if (r.layer === "scenario") loaded.push(r);
  }
  if (!core && loaded.length) core = await coreForScenarios(ctx, draft, o.drafts, o.settings);
  loaded.sort((a, b) => a.slug.localeCompare(b.slug));

  const unit = (l: Loaded): RuntimeUnit => ({ id: l.id, layer: l.layer, slug: l.slug, title: l.name, v: l.v, def: l.def, definitionHash: l.hash, ...(l.labels ? { labels: l.labels } : {}) });
  const rt: OntologyRuntime = {
    core: core ? ({ ...unit(core), layer: "core" } as OntologyRuntime["core"]) : null,
    scenarios: loaded.map((l) => ({ ...unit(l), layer: "scenario" }) as RuntimeUnit & { layer: "scenario" }),
    types: new Map(),
    links: new Map(),
    measures: new Map(),
    metrics: new Map(),
    actions: new Map(),
    segments: new Map(),
    settings: await mergedSettings(core, loaded),
    skipped,
    draft,
    coreBound,
  };
  if (!rt.core && !rt.scenarios.length) return rt;
  // 同步状态（一次查询；sync.ts 反过来要用运行时，按需加载）
  rt.synced = await import("./sync.ts").then((m) => m.syncedTypes(ctx.workspaceId)).catch(() => new Set<string>());

  // 类型与关系：用对象层的目录（全名），再按绑定裁剪
  const cat = catalogOf(rt);
  const inScope = new Set<string>();
  for (const [name, t] of cat.types) {
    if (t.layer === "core" ? coreBound || rt.scenarios.some((s) => (s.def.uses ?? []).includes(name)) : true) inScope.add(name);
  }
  for (const name of [...inScope].sort()) {
    const t = cat.types.get(name)!;
    rt.types.set(name, { ...t.def, ontologyId: t.ontologyId });
  }
  for (const [name, l] of [...cat.links].sort(([a], [b]) => a.localeCompare(b))) {
    if (!inScope.has(l.from) || !inScope.has(l.to)) continue;
    rt.links.set(name, { ...l.def, name, ontologyId: l.ontologyId, fromType: l.from, toType: l.to });
  }

  // 度量（全部单元都装：指标解析要用）与指标
  const units = [...(rt.core ? [rt.core] : []), ...rt.scenarios];
  const coreDef = rt.core?.def ?? null;
  for (const u of units) {
    const scope: NameScope = { layer: u.layer, slug: u.slug, core: coreDef };
    for (const m of u.def.measures ?? []) {
      const fullName = scopedName(u.layer, u.slug, m.name);
      const on = resolveName(u.def, scope, m.on, "type");
      rt.measures.set(fullName, { ...m, fullName, onType: on ? (on.layer === "core" ? on.name : scopedName("scenario", u.slug, on.name)) : m.on, ontologyId: u.id });
    }
  }
  const coreMetric = (name: string) => (coreDef?.metrics ?? []).find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined;
  const addCore = (name: string, reusedBy?: string) => {
    const def = coreMetric(name);
    if (!def || !rt.core) return;
    const hit = rt.metrics.get(name);
    if (hit) {
      if (reusedBy) hit.reusedBy = [...new Set([...(hit.reusedBy ?? []), reusedBy])];
      return;
    }
    rt.metrics.set(name, { def, name, ontologyId: rt.core.id, v: rt.core.v, definitionHash: rt.core.definitionHash, scope: "core", ...(reusedBy ? { reusedBy: [reusedBy] } : {}) });
  };
  if (coreBound) {
    for (const m of coreDef?.metrics ?? []) if (!isMetricReuse(m)) addCore(m.name);
  } else {
    // 只绑场景：度量全落在场景引用的公共类型上的公共指标也看得到（与可答性检查同一套判断，shared/ontology/scope.ts；走查 10 阻断 2）
    for (const s of rt.scenarios) for (const name of coreMetricsInScope(s.def, coreDef)) addCore(name);
  }
  for (const s of rt.scenarios)
    for (const m of s.def.metrics ?? []) {
      if (isMetricReuse(m)) addCore(m.reuse, s.slug);
      else {
        const name = scopedName("scenario", s.slug, m.name);
        rt.metrics.set(name, { def: m, name, ontologyId: s.id, v: s.v, definitionHash: s.definitionHash, scope: s.slug, scenarioTitle: s.title });
      }
    }

  // 动作：绑定单元里的，按 binding.actions 过滤
  const allowed = binding.actions ? new Set(binding.actions) : null;
  for (const u of units) {
    if (u.layer === "core" && !coreBound) continue;
    for (const a of u.def.actions ?? []) {
      const name = scopedName(u.layer, u.slug, a.name);
      if (allowed && !allowed.has(name)) continue;
      rt.actions.set(name, { ...a, name, ontologyId: u.id });
    }
  }
  // 分群：绑定单元里的（公共本体只按依赖装进来时不带公共本体的分群）
  for (const u of units) {
    if (u.layer === "core" && !coreBound) continue;
    const scope: NameScope = { layer: u.layer, slug: u.slug, core: coreDef };
    for (const g of u.def.segments ?? []) {
      const on = resolveName(u.def, scope, g.on, "type");
      const onName = on ? (on.layer === "core" ? on.name : scopedName("scenario", u.slug, on.name)) : null;
      if (!onName || !rt.types.has(onName)) continue;
      const metrics: Record<string, string> = {};
      for (const m of u.def.metrics ?? []) {
        const local = isMetricReuse(m) ? m.reuse : m.name;
        const full = isMetricReuse(m) || u.layer === "core" ? local : scopedName("scenario", u.slug, local);
        if (rt.metrics.has(full)) metrics[local] = full;
      }
      // 场景看得到的公共指标（和指标装载同一套范围，scope.ts）：条件里写公共指标名
      if (u.layer === "scenario") for (const name of coreMetricsInScope(u.def, coreDef)) if (rt.metrics.has(name)) metrics[name] ??= name;
      const links: RuntimeSegment["links"] = {};
      for (const l of rt.links.values()) {
        if (l.ontologyId !== u.id) continue;
        const local = u.layer === "core" ? l.name : l.name.slice(u.slug.length + 1);
        if (l.fromType === onName) links[local] = { link: l.name, dir: "out", peer: l.toType };
        else if (l.toType === onName) links[local] = { link: l.name, dir: "in", peer: l.fromType };
      }
      const name = scopedName(u.layer, u.slug, g.name);
      rt.segments!.set(name, { def: g, name, ontologyId: u.id, v: u.v, scope: u.layer === "core" ? "core" : u.slug, on: onName, metrics, links });
    }
  }
  return rt;
}

/** 某个指标所在的本体单元（解析它的度量名用） */
export function unitOf(rt: OntologyRuntime, ontologyId: string): RuntimeUnit | null {
  if (rt.core?.id === ontologyId) return rt.core;
  return rt.scenarios.find((s) => s.id === ontologyId) ?? null;
}

/** 在指标所在单元里解析一个度量名 → 运行时里的度量 */
export function measureOf(rt: OntologyRuntime, m: RuntimeMetric, name: string): RuntimeMeasure | null {
  const u = unitOf(rt, m.ontologyId);
  if (!u) return null;
  const r = resolveName(u.def, { layer: u.layer, slug: u.slug, core: rt.core?.def ?? null }, name, "measure");
  if (!r) return null;
  return rt.measures.get(r.layer === "core" ? r.name : scopedName("scenario", u.slug, r.name)) ?? null;
}
