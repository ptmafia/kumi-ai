/**
 * 发布检查、发布、回滚、版本列表（计划 M1-4「发布流程」，设计 §1.1.1 / §1.5 / §1.9）。
 *
 * 发布（一个事务内）：
 *   1. 结构校验 validateDef（表达式用 lintExpr）+ lint 的 error；
 *   2. 场景规则；公共本体发布时检查会不会弄坏引用它的场景（拿每个场景的已发布定义对新公共本体再校验，只算新出现的错误）；
 *   3. classifyChange 有 owner 时拒绝（P0：同步与存储同意还没开放；所有者已同意保存的个人信息属性除外，consents.ts）；
 *   4. registerPublishCheck 注册的检查（M1-5 的数据检查、M2-6 的门槛）；
 *   5. 分配槽位（去掉的属性改成停用）、指标版本、每个指标的 availability；
 *   6. 写 onto_versions、asset_ontologies.published / v；
 *   7. 审计 ontology.publish / ontology.rollback / ontology.auto_apply（detail.reviewed：这一版用到的评审结论——草稿里的结论发布后清掉，
 *      评审记录与版本历史靠它对上「哪条评审在哪个版本发布」，review-log.ts）。
 * 回滚 = 把旧版本复制成草稿再发布，v 继续递增。
 * 注册的检查与发布后钩子在发布事务里执行：只做数据库操作（sqlite 的事务持进程锁，不能 await 网络等）。
 */
import { getBlobText, putBlob } from "../blobs/store.ts";
import { randomUUID } from "node:crypto";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetIntegrations, AssetMcps, AssetOntologies, Assets, OntoVersions } from "../db/entities.ts";
import { mcpPlatformOf, sourcePlatform, STANDARD_PLATFORMS, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { audit, fail, now, transaction, type Context } from "../store";
import { getAsset, hydrateDetailRow, type LoadedAsset } from "../assets/repo";
import type { Level } from "../assets/acl";
import { msg } from "../../shared/i18n/index.ts";
import { classifyChange } from "../../shared/ontology/classify.ts";
import { diffDefs, splitCoreChanges } from "../../shared/ontology/diff.ts";
import { lintExpr } from "../../shared/ontology/expr.ts";
import { legacyGuidance, parseStoredDef } from "../../shared/ontology/upgrade.ts";
import { titledIssues } from "../../shared/ontology/issue-titles.ts";
import { issue, type Issue } from "../../shared/ontology/issues.ts";
import { scopedLint } from "../../shared/ontology/lint.ts";
import { findType, resolveName, type NameScope } from "../../shared/ontology/names.ts";
import { assignSlots } from "../../shared/ontology/slots.ts";
import { emptyDef, isMetricReuse, type ChangeClass, type ChangeOp, type Layer, type MeasureDef, type MetricDef, type ObjectTypeDef, type OntologyAssetData, type OntologyDef, type OntologySettings } from "../../shared/ontology/types.ts";
import { moduleOnlyDef } from "../../shared/ontology/answer-first.ts";
import { validateDef, type ExprCheck } from "../../shared/ontology/validate.ts";
import { shapeIssues } from "../../shared/ontology/structure-check.ts";
import { bumpMetricVersions, certifyMetrics, definitionHash, referencedMetrics } from "../../shared/ontology/version.ts";
import { consentCoverage } from "./consents.ts";
import { linkedTypes, syncNeedTypes } from "../../shared/ontology/sync-needs.ts";
import { publishedReviews, versionReviews } from "./review-log.ts";
import type { VersionReview } from "../../shared/ontology/review-log.ts";
import { boundAgents, canPublishOf, coreRow, lockOntology, ontologyData, resolveOntologyId, writeOntology } from "./defs.ts";
import { KUMI_READ_ACTIONS } from "./packs/ptengine.ts";

/** 已发布定义里有来源、还没有版本记录的数据包平台：补上当前版本的记录；都有记录时 null */
function newPackRecords(def: OntologyDef, cur: OntologySettings["packs"], t: number, packs: readonly { platform: StandardPlatform; version: string }[]): OntologySettings["packs"] | null {
  const out = { ...(cur ?? {}) };
  let changed = false;
  for (const p of packs) {
    if (out[p.platform]) continue;
    if (!def.types.some((x) => !x.retired && (x.sources ?? []).some((s) => sourcePlatform(s) === p.platform))) continue;
    out[p.platform] = { version: p.version, at: t };
    changed = true;
  }
  return changed ? out : null;
}

/**
 * default：先答后建——空的公共本体按数据包的默认口径自动生成后发布（server/ontology/default-core.ts）。只用于还没发布过、
 * 或仍是没确认的默认本体（补上新接的平台）；评审检查照跑（change-review.ts），发布门槛（基准问题、变更前后）只提醒
 */
export type PublishKind = "publish" | "auto_apply" | "rollback" | "default";

export type PublishCheckInput = {
  ctx: Context;
  ontology: { id: string; name: string; layer: Layer; slug: string };
  /** 当前已发布（没发布过是 null） */
  published: OntologyDef | null;
  /** 要发布的定义（已分配槽位、指标版本与 availability） */
  next: OntologyDef;
  changes: ChangeOp[];
  /** 场景发布时：公共本体的最新已发布定义；公共本体发布时是 null */
  core: OntologyDef | null;
  kind: PublishKind;
};
export type PublishCheckResult = { problems?: Issue[]; warnings?: Issue[] };
export type PublishCheckFn = (input: PublishCheckInput) => Promise<PublishCheckResult | void>;
export type PublishedHook = (input: PublishCheckInput & { v: number }) => Promise<void>;

const registered: PublishCheckFn[] = [];
const afterPublish: PublishedHook[] = [];

/** 注册发布检查（数据检查、门槛）：problems 拒绝发布，warnings 显示在发布确认框。同一个函数只登记一次 */
export function registerPublishCheck(fn: PublishCheckFn): void {
  if (!registered.includes(fn)) registered.push(fn);
}
/** 注册发布后的处理（在发布事务里，例如去掉的类型把对象软删）。同一个函数只登记一次 */
export function onPublished(fn: PublishedHook): void {
  if (!afterPublish.includes(fn)) afterPublish.push(fn);
}

/**
 * 要先把数据同步到 Kumi 才能算（带归因、跨类型且有来源类型、来源类型标成 stored；shared/ontology/sync-needs.ts）。
 * 用户在对话里确认同步后就能算（S 按需同步，server/ontology/sync.ts）
 */
export const STORAGE_REASON = msg("要先把数据同步到 Kumi 才能算");
/** 带归因的比率，但订单上没有活动参数属性、或花费对不到广告活动（没有外键关系）：同步也算不了 */
export const ATTRIBUTION_REASON = msg("找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）");
/**
 * 分子、分母（或 derived 引用的指标）落在不同的类型上：暂时不能跨类型算（真实模型走查 10 严重 3：「按会员人数」写成「积分流水」÷「会员」，
 * 显示「需要先同意存储数据（P1 提供）」——露内部代号，用户也已经同意过个人信息）。按人数算要在同一类型上去重计数。
 */
export const CROSS_TYPE_REASON = msg("分子和分母在不同的业务对象上，而且两者之间没有直接的关系，对不齐；先建一条关系（例如积分流水 → 会员），或在同一个对象上按人去重计数");
export const MISSING_MEASURE_REASON = msg("引用的度量不存在");
export const UNMAPPED_REASON = msg("有来源没有映射需要的属性");
const OWNER_MESSAGE = msg("同步与存储同意还没开放，这个类型先按实时查询");
export const LEGACY_MESSAGE = msg("旧写法的规则「{text}」已先当 AI 指令保留，待处理：要在统计里排除数据就请 Kumi 改成度量的筛选，不需要就删掉。不影响发布");

const checkExpr = lintExpr as unknown as ExprCheck;

export type ClassifiedChange = ChangeOp & { class: ChangeClass };
export type PublishPlan = {
  changes: ClassifiedChange[];
  /** 每个指标：发布前的版本（新指标为 null）→ 发布后的版本 */
  metricVersions: Record<string, { from: number | null; to: number }>;
  availability: Record<string, { live: boolean; reason?: string }>;
  affectedScenarios: { id: string; name: string; issues: Issue[] }[];
  affectedAgents: { id: string; name: string }[];
  needsOwner: boolean;
};
export type PublishCheck = { ok: boolean; problems: Issue[]; warnings: Issue[]; v: number; draftHash: string; plan: PublishPlan };

// ── 纯计算 ──

/**
 * 发布用的定义：去掉的属性改成停用（数据保留、不返回，同名加回来恢复）、分配槽位（已分配的不变）、
 * 指标版本（口径变了 +1）与 availability。构建进度（build）不进已发布定义。
 */
export function finalizeDefinition(published: OntologyDef | null, draft: OntologyDef, layer: Layer, slug: string, core: OntologyDef | null): OntologyDef {
  const next: OntologyDef = structuredClone(draft);
  delete next.build;
  next.types = next.types.map((t) => {
    const prev = published?.types.find((p) => p.name === t.name);
    const names = new Set(t.properties.map((p) => p.name));
    const retired = (prev?.properties ?? []).filter((p) => !names.has(p.name) && !t.properties.some((x) => x.renamedFrom === p.name)).map((p) => ({ ...p, retired: true }));
    return assignSlots(prev, { ...t, properties: [...t.properties, ...retired] });
  });
  const versions = bumpMetricVersions(published, next);
  const avail = metricAvailability(next, { layer, slug, core });
  next.metrics = next.metrics.map((m) => (isMetricReuse(m) ? m : { ...m, version: versions[m.name] ?? 1, availability: avail[m.name] ?? { live: false, reason: MISSING_MEASURE_REASON } }));
  if (next.segments?.length) {
    const seg = segmentAvailability(next, { layer, slug, core }, avail);
    next.segments = next.segments.map((g) => ({ ...g, availability: seg[g.name] ?? { live: true } }));
  }
  return next;
}

/** 分群里 metric() / daysInRow() 用到的指标名 */
export const segmentMetricRefs = (where: string): string[] => [...new Set([...where.matchAll(/(?:metric|daysInRow)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))];

/**
 * 分群能不能算（P1 N1，同指标的 availability）：用到的指标有一个暂不可算 → 分群也暂不可算，原因沿用指标的（params.metric 是指标标题）。
 * 场景复用的公共指标看公共本体已发布定义里写好的 availability。
 */
export function segmentAvailability(def: OntologyDef, scope: NameScope, metricAvail: Record<string, { live: boolean; reason?: string }> = metricAvailability(def, scope)): Record<string, { live: boolean; reason?: string; params?: { metric: string } }> {
  const out: Record<string, { live: boolean; reason?: string; params?: { metric: string } }> = {};
  const own = def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
  const coreMetrics = (scope.core?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[];
  for (const g of def.segments ?? []) {
    out[g.name] = { live: true };
    for (const n of segmentMetricRefs(g.where)) {
      const m = own.find((x) => x.name === n);
      const a = m ? metricAvail[n] : coreMetrics.find((x) => x.name === n)?.availability;
      const title = (m ?? coreMetrics.find((x) => x.name === n))?.title || n;
      if (a && !a.live) {
        out[g.name] = { live: false, reason: a.reason ?? STORAGE_REASON, params: { metric: title } };
        break;
      }
    }
  }
  return out;
}

/**
 * 每个指标能不能算（P0 只有实时与团队维护的对象）：全部度量在同一个类型上，且是团队维护的类型、
 * 或者这个类型的每个来源都映射了需要的属性 → live: true。带归因、跨类型、落盘的 → 需要先同意存储数据；
 * 引用的度量不存在 → 写明。derived 看它引用的指标。
 */
export function metricAvailability(def: OntologyDef, scope: NameScope): Record<string, { live: boolean; reason?: string }> {
  const out: Record<string, { live: boolean; reason?: string }> = {};
  const own = def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[];
  const coreMetrics = ((scope.core?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[]);
  const measureOf = (name: string): MeasureDef | undefined => {
    const r = resolveName(def, scope, name, "measure");
    if (!r) return undefined;
    return (r.layer === scope.layer ? def : scope.core)?.measures.find((m) => m.name === r.name);
  };
  // 归因要接得上（同 server/ontology/metrics.ts attributionRuntime）：分子类型上有活动参数属性，分母类型有外键关系连到广告活动
  const allTypes = [...def.types, ...(scope.core?.types ?? [])];
  const allLinks = [...def.links, ...(scope.core?.links ?? [])];
  const typeNamed = (n: string) => allTypes.find((t) => t.name === n || t.name.split(".").pop() === n.split(".").pop());
  const attributionWired = (m: MetricDef): boolean => {
    const num = m.numerator ? measureOf(m.numerator) : undefined;
    const den = m.denominator ? measureOf(m.denominator) : undefined;
    const O = num ? typeNamed(num.on) : undefined;
    const S = den ? typeNamed(den.on) : undefined;
    if (m.type !== "ratio" || !O || !S || O.name === S.name) return false;
    const cfg = m.attribution as { property?: string; to?: string };
    const property = cfg.property || "utm_campaign";
    if (!O.properties.some((p) => p.name === property && !p.retired)) return false;
    return allLinks.some((l) => typeNamed(l.from)?.name === S.name && l.basis === "foreign_key" && !!l.foreignKey && (!cfg.to || typeNamed(l.to)?.name === typeNamed(cfg.to)?.name));
  };
  const of = (m: MetricDef, seen: Set<string>): { live: boolean; reason?: string } => {
    if (out[m.name]) return out[m.name];
    if (m.attribution) return { live: false, reason: attributionWired(m) ? STORAGE_REASON : ATTRIBUTION_REASON };
    if (m.type === "derived") {
      for (const dep of referencedMetrics(m.expr ?? "", { ...def, metrics: [...own, ...coreMetrics] })) {
        if (seen.has(dep)) continue;
        const d = own.find((x) => x.name === dep) ?? coreMetrics.find((x) => x.name === dep);
        if (!d) continue;
        const r = d.availability && !own.includes(d) ? d.availability : of(d, new Set([...seen, dep]));
        if (!r.live) return r;
      }
      // 引用的指标落在不同的类型上 = 跨来源（例如花费 ÷ 订单数）：有来源类型时同步后能算，全是团队维护的类型是对不齐
      if (baseTypes(m, new Set([m.name])).size > 1) return { live: false, reason: syncNeedTypes(def, scope, m.name).length ? STORAGE_REASON : CROSS_TYPE_REASON };
      return { live: true };
    }
    const names = [m.measure, m.numerator, m.denominator].filter((x): x is string => !!x);
    const measures = names.map(measureOf);
    if (!names.length || measures.some((x) => !x)) return { live: false, reason: MISSING_MEASURE_REASON };
    const byType = new Map<string, { t: ObjectTypeDef; ms: MeasureDef[] }>();
    for (const x of measures) {
      const t = findType(def, scope, x!.on);
      if (!t) return { live: false, reason: MISSING_MEASURE_REASON };
      const e = byType.get(t.name) ?? { t, ms: [] };
      e.ms.push(x!);
      byType.set(t.name, e);
    }
    // 分子、分母在不同类型上：只有比率、而且两个类型之间有直接的关系时算得出（按共同维度对齐，走查 11 严重 1）
    if (byType.size > 1 && !(m.type === "ratio" && byType.size === 2 && linkedTypes(def, scope, [...byType.keys()] as [string, string])))
      return { live: false, reason: [...byType.values()].some((x) => x.t.origin === "source") ? STORAGE_REASON : CROSS_TYPE_REASON };
    for (const { t, ms } of byType.values()) {
      if (t.origin === "native") continue;
      if (t.storage === "stored") return { live: false, reason: STORAGE_REASON };
      const props = propsOf(def, scope, t);
      const need = new Set<string>();
      for (const x of ms) {
        if (x.property) need.add(x.property);
        if (x.time) need.add(x.time);
      }
      if (t.timeProperty) need.add(t.timeProperty);
      for (const d of m.dimensions) if (props.has(d)) need.add(d);
      const sources = t.sources ?? [];
      if (!sources.length) return { live: false, reason: UNMAPPED_REASON };
      for (const s of sources) for (const p of need) if (!(p in s.map)) return { live: false, reason: UNMAPPED_REASON };
    }
    return { live: true };
  };
  /** 指标最终落在哪些类型上（derived 展开引用的指标） */
  function baseTypes(m: MetricDef, seen: Set<string>): Set<string> {
    if (m.type !== "derived") return new Set([m.measure, m.numerator, m.denominator].filter((x): x is string => !!x).map((n) => measureOf(n)?.on ?? `?${n}`));
    const out = new Set<string>();
    for (const dep of referencedMetrics(m.expr ?? "", { ...def, metrics: [...own, ...coreMetrics] })) {
      if (seen.has(dep)) continue;
      const d = own.find((x) => x.name === dep) ?? coreMetrics.find((x) => x.name === dep);
      if (d) for (const t of baseTypes(d, new Set([...seen, dep]))) out.add(t);
    }
    return out;
  }
  for (const m of own) out[m.name] = of(m, new Set([m.name]));
  return out;
}

const propsOf = (def: OntologyDef, scope: NameScope, t: ObjectTypeDef) =>
  new Set([...t.properties.filter((p) => !p.retired).map((p) => p.name), ...(scope.layer === "scenario" ? (def.extends?.[t.name]?.properties ?? []).map((p) => p.name) : [])]);

const issueKey = (i: Issue) => `${i.code}\n${i.path}\n${i.message}\n${JSON.stringify(i.params ?? {})}`;
const dedupe = (list: Issue[]) => {
  const seen = new Set<string>();
  return list.filter((i) => (seen.has(issueKey(i)) ? false : (seen.add(issueKey(i)), true)));
};

/** 不依赖数据库的检查：结构、lint、场景规则、改主键、owner 类变更 */
export function definitionProblems(o: { layer: Layer; slug: string; published: OntologyDef | null; draft: OntologyDef; core: OntologyDef | null; changes: ChangeOp[]; piiConsented?: (type: string, property: string) => boolean }): { problems: Issue[]; warnings: Issue[]; classified: ClassifiedChange[] } {
  const problems: Issue[] = [];
  const warnings: Issue[] = [];
  // lint 的引用检查只看本定义；场景引用公共本体的度量、指标、维度由 validateDef 按作用域查，这里不重复（否则误报）
  const lint = scopedLint(o.draft, o.layer);
  // 形状不对的条目（缺字段）先列出来；语义检查在形状不对时可能跑不完，不让它把整个检查弄崩（真实模型走查 8）
  let semantic: Issue[] = [];
  try {
    semantic = validateDef(o.draft, { layer: o.layer, slug: o.slug, core: o.core, checkExpr, piiConsented: o.piiConsented });
  } catch {
    semantic = [];
  }
  for (const i of [...shapeIssues(o.draft), ...semantic, ...lint]) (i.severity === "error" ? problems : warnings).push(i);
  // 读取时转不了的旧写法验证规则（已先当 AI 指令保留）：提醒待处理，不挡发布（真实模型走查 9 阻断 1）
  for (const g of legacyGuidance(o.draft))
    warnings.push(issue("legacy_constraint", `guidance.${g.name}`, LEGACY_MESSAGE, { text: g.text.length > 40 ? `${g.text.slice(0, 40)}…` : g.text }, "warn"));
  // 改主键、改来源方式：拒绝（建一个新类型）
  for (const t of o.draft.types) {
    const prev = o.published?.types.find((p) => p.name === t.name);
    if (!prev) continue;
    if (prev.primaryKey.join("|") !== t.primaryKey.join("|")) problems.push(issue("pk_changed", `types.${t.name}.primaryKey`, msg("类型「{type}」的主键不能改：要换主键，请建一个新类型"), { type: t.name }));
    if (prev.origin !== t.origin) problems.push(issue("origin_changed", `types.${t.name}.origin`, msg("类型「{type}」的来源（集成 / 团队维护）不能改：请建一个新类型"), { type: t.name }));
  }
  // 去掉类型的对象数提醒、加必填 / 唯一的数据检查由对象存储注册（server/ontology/constraints.ts）
  // 场景里不能混进改公共本体定义的变更
  if (o.layer === "scenario") {
    const { core } = splitCoreChanges(o.changes, o.core);
    if (core.length) problems.push(issue("core_change", "", msg("这些变更改的是公共本体，要作为公共本体变更提交：{names}"), { names: [...new Set(core.map((c) => c.type ? `${c.type}.${c.name}` : c.name))].join("、") }));
  }
  // owner：P0 一律不能发布（同步与存储同意还没开放）；所有者已同意保存的个人信息属性（上传导入的同意）除外
  const classified = o.changes.map((c) => ({ ...c, class: classifyChange(c, o.published, o.layer, { piiConsented: o.piiConsented }) }));
  for (const c of classified) {
    if (c.class !== "owner") continue;
    const typeName = c.kind === "type" ? c.name : (c.type ?? c.name);
    const path = `types.${typeName}`;
    const covered = problems.some((p) => (p.code === "stored_unavailable" || p.code === "native_pii") && p.path.startsWith(path));
    if (!covered) problems.push(issue("needs_owner", path, OWNER_MESSAGE));
  }
  return { problems: dedupe(problems), warnings: dedupe(warnings), classified };
}

/** 新出现的错误（相对 before 的校验结果） */
const newErrors = (before: Issue[], after: Issue[]) => {
  const old = new Set(before.filter((i) => i.severity === "error").map(issueKey));
  return after.filter((i) => i.severity === "error" && !old.has(issueKey(i)));
};

// ── 读数据库的部分 ──

type Loaded = { a: LoadedAsset; layer: Layer; slug: string; published: OntologyDef | null; draft: OntologyDef; core: { id: string; def: OntologyDef | null } | null };

async function loadFor(ctx: Context, id: string, need: Level, draftOverride?: OntologyDef): Promise<Loaded> {
  const a = await getAsset(ctx, id, { need, kinds: ["ontology"] });
  const data = ontologyData(a);
  let core: Loaded["core"] = null;
  if (data.layer === "scenario") {
    const row = await coreRow(ctx);
    if (row && !row.deletedAt && row.locatorId) {
      const d = await hydrateDetailRow("ontology", ctx.workspaceId, await repo(AssetOntologies).findOne({ where: { id: row.locatorId }, select: { id: true, publishedSha: true, settings: true } }));
      core = { id: row.id, def: d?.published ? parseStoredDef(d.published, d.settings) : null };
    } else core = { id: "", def: null };
  }
  return { a, layer: data.layer, slug: data.slug, published: data.published, draft: draftOverride ?? data.draft ?? emptyDef(), core };
}

/** 公共本体发布：每个场景的已发布定义对新公共本体再校验，新出现的错误就是被弄坏的引用处 */
async function scenarioImpact(ctx: Context, published: OntologyDef | null, next: OntologyDef): Promise<{ id: string; name: string; issues: Issue[] }[]> {
  const ds = await Promise.all(
    (await repo(AssetOntologies).find({ where: { workspaceId: ctx.workspaceId, layer: "scenario" }, select: { id: true, slug: true, publishedSha: true, settings: true } })).map((d) => hydrateDetailRow("ontology", ctx.workspaceId, d)),
  );
  const live = ds.filter((d) => d.published);
  if (!live.length) return [];
  const assets = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "ontology", locatorId: In(live.map((d) => d.id)), deletedAt: IsNull() }, select: { id: true, name: true, locatorId: true } });
  const out: { id: string; name: string; issues: Issue[] }[] = [];
  for (const asset of assets) {
    const d = live.find((x) => x.id === asset.locatorId)!;
    const def = parseStoredDef(d.published!, d.settings);
    const opts = { layer: "scenario" as const, slug: d.slug, checkExpr };
    const issues = newErrors(validateDef(def, { ...opts, core: published }), validateDef(def, { ...opts, core: next }));
    if (issues.length) out.push({ id: asset.id, name: asset.name, issues });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 走 MCP 的平台（Ptengine）：地址对得上的 MCP 连接按平台标识登记，动作 = 发现到的工具名（mcp-source.ts）；导入了 Ptengine 档案时 ptengine 直接算有 */
async function mcpSourcesBySlug(workspaceId: string): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const rows = await repo(Assets).find({ where: { workspaceId, kind: "mcp", deletedAt: IsNull() }, select: { id: true, locatorId: true } });
  // 导入的 Ptengine 档案（server/integrations/ptengine/source.ts）：在内存里当成 Ptengine 集成，三个读动作固定；另有 Kumi 自己答的读动作（落地页区块，packs/ptengine.ts KUMI_READ_ACTIONS）
  const kumiReads = KUMI_READ_ACTIONS.map((a) => a.name);
  if (await repo(Assets).exists({ where: { workspaceId, kind: "ptengine_profile", deletedAt: IsNull() } })) out.set(STANDARD_PLATFORMS.ptengine.slug, new Set(["Run-Query", "List-Profiles", "List-Catalog", ...kumiReads]));
  for (const r of rows) {
    if (!r.locatorId) continue;
    // 工具清单在对象存储里（config.toolsSha），按 sha 取回
    const d = await hydrateDetailRow("mcp", workspaceId, await repo(AssetMcps).findOne({ where: { id: r.locatorId }, select: { id: true, config: true } }));
    try {
      const cfg = JSON.parse(d?.config || "{}");
      const p = mcpPlatformOf(cfg);
      if (!p || cfg.status === "error") continue;
      const names = [...(Array.isArray(cfg.tools) ? cfg.tools.map((x: { name?: unknown }) => String(x?.name ?? "")) : []), ...(p === "ptengine" ? kumiReads : [])];
      const slug = STANDARD_PLATFORMS[p].slug;
      out.set(slug, new Set([...(out.get(slug) ?? []), ...names]));
    } catch {
      /* 坏数据跳过 */
    }
  }
  return out;
}

/** 来源用的系统集成（或走 MCP 的平台的 MCP 连接）要存在、已发布、有这个动作（是否已连接因人而异，不在这里查） */
async function integrationProblems(ctx: Context, def: OntologyDef): Promise<Issue[]> {
  const sources = def.types.flatMap((t) => (t.sources ?? []).map((s) => ({ t, s })));
  if (!sources.length) return [];
  let mcps: Map<string, Set<string>> | null = null;
  const rows = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "integration", deletedAt: IsNull() }, select: { id: true, locatorId: true, summary: true } });
  const bySlug = new Map<string, { locatorId: string | null; status: string }>();
  for (const r of rows) {
    try {
      const s = JSON.parse(r.summary || "{}");
      if (typeof s.slug === "string") bySlug.set(s.slug, { locatorId: r.locatorId, status: String(s.status ?? "") });
    } catch {
      /* 坏数据跳过 */
    }
  }
  const actionsOf = new Map<string, Set<string>>();
  const out: Issue[] = [];
  for (const { t, s } of sources) {
    const path = `types.${t.name}.sources.${s.id}`;
    const hit = bySlug.get(s.integration);
    if (!hit) {
      mcps ??= await mcpSourcesBySlug(ctx.workspaceId);
      const tools = mcps.get(s.integration);
      if (tools) {
        if (!tools.has(s.action)) out.push(issue("integration_action", path, msg("来源「{id}」用的 MCP 连接「{slug}」的工具清单里没有「{action}」"), { id: s.id, slug: s.integration, action: s.action }));
        continue;
      }
      out.push(issue("integration_missing", path, msg("来源「{id}」用的系统集成「{slug}」不存在"), { id: s.id, slug: s.integration }));
      continue;
    }
    if (hit.status !== "ready") {
      out.push(issue("integration_draft", path, msg("来源「{id}」用的系统集成「{slug}」还没发布"), { id: s.id, slug: s.integration }));
      continue;
    }
    if (!actionsOf.has(s.integration)) {
      const d = hit.locatorId ? await repo(AssetIntegrations).findOne({ where: { id: hit.locatorId }, select: { id: true, config: true } }) : null;
      let names: string[] = [];
      try {
        const cfg = JSON.parse(d?.config || "{}");
        names = Array.isArray(cfg.actions) ? cfg.actions.map((x: { name?: unknown }) => String(x?.name ?? "")) : [];
      } catch {
        names = [];
      }
      actionsOf.set(s.integration, new Set(names));
    }
    if (!actionsOf.get(s.integration)!.has(s.action)) out.push(issue("integration_action", path, msg("来源「{id}」用的系统集成「{slug}」没有动作「{action}」"), { id: s.id, slug: s.integration, action: s.action }));
  }
  return out;
}

/** 来源参数、取值映射里用到的设置键（{{setting.x}}） */
export function settingRefs(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === "string") for (const m of v.matchAll(/\{\{\s*setting\.([\w.-]+)\s*\}\}/g)) out.add(m[1]);
  else if (Array.isArray(v)) for (const x of v) settingRefs(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) settingRefs(x, out);
  return out;
}

/**
 * 将被用到的来源缺设置（演示主线缺陷 4：广告账户写进了场景，公共本体没有，发布检查没发现，问数时才报「本体设置里还没填」）：
 * 公共本体里每个来源用到的 {{setting.x}} 都要有值（数据包有默认值的不算缺），缺了报错并给改法。
 */
async function settingProblems(types: ObjectTypeDef[], values: Record<string, string>): Promise<Issue[]> {
  const { packSettingOf } = await import("./packs/index.ts");
  const out: Issue[] = [];
  const seen = new Set<string>();
  for (const t of types)
    for (const s of t.sources ?? [])
      for (const key of settingRefs(s)) {
        if (seen.has(key) || String(values[key] ?? "").trim()) continue;
        const pack = packSettingOf(key);
        if (pack?.default !== undefined) continue;
        seen.add(key);
        out.push(issue("setting_missing", `settings.values.${key}`, msg("来源「{id}」要用设置「{setting}」，公共本体的设置里还没填：在本体设置里填上，或在对话里告诉 Kumi（它会写进公共本体的设置）"), { id: s.id, setting: pack ? pack.title : key, key }, "warn"));
      }
  return out;
}

/**
 * 发布后问数会用到、却还没填的设置：公共本体看草稿里全部来源；场景看它引用的公共类型（公共本体的草稿，和场景一起发布时也对）与自己的来源，
 * 值按运行时的合并（公共本体 ← 场景）。给在对话里发布（publish_ontology）拦下用。
 */
export async function missingSettings(ctx: Context, ref: string): Promise<Issue[]> {
  const id = await resolveOntologyId(ctx, ref);
  const a = await getAsset(ctx, id, { kinds: ["ontology"] });
  const d = ontologyData(a);
  const draft = d.draft ?? emptyDef();
  if (d.layer === "core") return settingProblems(draft.types, d.settings?.values ?? {});
  const row = await coreRow(ctx);
  const core = row?.id && !row.deletedAt ? ontologyData(await getAsset(ctx, row.id, { kinds: ["ontology"] })) : null;
  const coreDef = core?.draft ?? core?.published ?? emptyDef();
  const used = new Set(draft.uses ?? []);
  const types = [...coreDef.types.filter((t) => used.has(t.name)), ...draft.types];
  return settingProblems(types, { ...(core?.settings?.values ?? {}), ...(d.settings?.values ?? {}) });
}

/** 发布前的试算（publish-trial.ts）：要取数，在事务外面算；draftHash 是算的时候的草稿（进事务时草稿变了就不认） */
type Trial = { draftHash: string; problems: Issue[] };

async function trialFor(ctx: Context, l: Loaded): Promise<Trial> {
  const draftHash = ontologyData(l.a).draftHash;
  try {
    const { cachedTrialProblems } = await import("./publish-trial.ts");
    const next = finalizeDefinition(l.published, l.draft, l.layer, l.slug, l.core?.def ?? null);
    const key = `${ctx.workspaceId}|${l.a.id}|${draftHash}|${ontologyData(l.a).v ?? 0}|${l.core?.def ? definitionHash(l.core.def) : ""}`;
    return { draftHash, problems: await cachedTrialProblems(ctx, key, { id: l.a.id, layer: l.layer, slug: l.slug, published: l.published, next }) };
  } catch (e) {
    console.warn("[ontology] 发布试算失败，不拦：" + (e instanceof Error ? e.message : String(e)));
    return { draftHash, problems: [] };
  }
}

async function runChecks(ctx: Context, l: Loaded, kind: PublishKind, trial?: Trial): Promise<{ check: PublishCheck; next: OntologyDef }> {
  const changes = diffDefs(l.published, l.draft);
  const coreDef = l.core?.def ?? null;
  const consents = await consentCoverage(ctx.workspaceId);
  const base = definitionProblems({ layer: l.layer, slug: l.slug, published: l.published, draft: l.draft, core: coreDef, changes, piiConsented: (type, prop) => consents.covers(l.a.id, type, prop) });
  const problems = [...base.problems];
  const warnings = [...base.warnings];
  const next = finalizeDefinition(l.published, l.draft, l.layer, l.slug, coreDef);
  problems.push(...(await integrationProblems(ctx, next)));
  // 来源要用的设置没填：发布对话框、检查卡里提醒（接通前先发布是允许的）；在对话里发布时 publish_ontology 拦下并给改法（missingSettings）
  if (l.layer === "core") warnings.push(...(await settingProblems(next.types, ontologyData(l.a).settings?.values ?? {})));
  let affectedScenarios: PublishPlan["affectedScenarios"] = [];
  if (l.layer === "core") {
    affectedScenarios = await scenarioImpact(ctx, l.published, next);
    for (const s of affectedScenarios)
      for (const i of s.issues) problems.push(issue("breaks_scenario", i.path, msg("场景「{scenario}」用到的「{path}」会失效：先改场景，或和场景一起改"), { scenario: s.name, path: i.path }));
  } else if (!l.core?.id) problems.push(issue("no_core", "", msg("公共本体不在了：先恢复公共本体")));
  const input: PublishCheckInput = { ctx, ontology: { id: l.a.id, name: l.a.name, layer: l.layer, slug: l.slug }, published: l.published, next, changes, core: coreDef, kind };
  // 试算出的坏口径（只给人发布）
  if (kind === "publish" && trial) problems.push(...trial.problems);
  for (const fn of registered) {
    const r = await fn(input);
    if (r?.problems) problems.push(...r.problems);
    if (r?.warnings) warnings.push(...r.warnings);
  }
  const versions = Object.fromEntries((next.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).map((m) => [m.name, m.version ?? 1]));
  const metricVersions: PublishPlan["metricVersions"] = {};
  for (const [name, to] of Object.entries(versions)) {
    const before = l.published?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined;
    metricVersions[name] = { from: before ? (before.version ?? 1) : null, to };
  }
  const availability = Object.fromEntries((next.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).map((m) => [m.name, m.availability ?? { live: false }]));
  const scope = l.layer === "core" ? [l.a.id, ...(await scenarioIds(ctx))] : [l.a.id];
  const affectedAgents = (await boundAgents(ctx, scope)).map(({ id, name }) => ({ id, name }));
  const finalProblems = dedupe(problems);
  const data = ontologyData(l.a);
  return {
    next,
    check: {
      ok: finalProblems.length === 0,
      // 显示用：参数里的英文名换成标题（路径里仍是名字，给搭建模式改）
      problems: titledIssues(finalProblems, l.draft, coreDef),
      warnings: titledIssues(dedupe(warnings), l.draft, coreDef),
      v: (data.v ?? 0) + 1,
      draftHash: definitionHash(l.draft),
      plan: { changes: base.classified, metricVersions, availability, affectedScenarios, affectedAgents, needsOwner: base.classified.some((c) => c.class === "owner") },
    },
  };
}

async function scenarioIds(ctx: Context): Promise<string[]> {
  const ds = await repo(AssetOntologies).find({ where: { workspaceId: ctx.workspaceId, layer: "scenario" }, select: { id: true } });
  if (!ds.length) return [];
  return (await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "ontology", locatorId: In(ds.map((d) => d.id)), deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id);
}

// ── 对外 ──

/** 发布前检查（不写库）：缺项、提醒、计划（变更与分类、指标版本、受影响的场景与 Agent） */
export async function publishCheck(ctx: Context, ref: string): Promise<PublishCheck> {
  const id = await resolveOntologyId(ctx, ref);
  const l = await loadFor(ctx, id, "edit");
  return (await runChecks(ctx, l, "publish", await trialFor(ctx, l))).check;
}

function assertCanPublish(l: Loaded) {
  if (!canPublishOf(l.layer, l.a.permission)) fail(403, "只有公共本体的管理者可以发布公共本体变更");
}

type LockedOpts = { expectedDraftHash?: string; kind: PublishKind; draft?: OntologyDef; fromV?: number; keepDraft?: OntologyDef; expectV?: number; platforms?: string[]; /** 认证记谁（自动应用里有人确认过时，T 可信与可控） */ certifyBy?: string; /** 事务外面算好的试算（kind = publish） */ trial?: Trial; /** 发布时间（事务外预存与锁内用同一个，算出的定义才一样） */ at?: number };

/** 发布时间：调用方定的时间，但不早于上一版（v 递增时 publishedAt 不倒序）。预存与锁内同一算法；上一版在两者之间变了只是走锁内重存的退路 */
const publishTime = (o: LockedOpts, data: OntologyAssetData) => Math.max(o.at ?? now(), (Number(data.publishedAt) || 0) + 1);

/** 发布要写的两份定义（发布版本 = 已发布定义；新草稿）。锁内与事务外预存共用，保证同样的输入得到同样的内容 */
function publishTexts(ctx: Context, l: Loaded, data: OntologyAssetData, checked: OntologyDef, o: LockedOpts, t: number) {
  const human = !!o.certifyBy || ((o.kind === "publish" || o.kind === "rollback") && !!ctx.userId && !ctx.system);
  const next = certifyMetrics(l.published, checked, { by: o.certifyBy || ctx.userId || "system", at: t, human, unattended: o.kind === "auto_apply" });
  const { profiles: _p, reviewed: _r, ...publishedDef } = next;
  const draft: OntologyDef =
    o.keepDraft && diffDefs(next, o.keepDraft).length ? o.keepDraft : { ...next, ...((o.keepDraft ?? data.draft)?.build !== undefined ? { build: (o.keepDraft ?? data.draft)!.build } : {}) };
  return { next, publishedDef, draft };
}

/**
 * 事务外先把这次发布要写的定义存进对象存储（不加锁、只读）：锁内算出同样的内容时 putBlob 命中「刚写过」直接返回，
 * 锁里不碰对象存储。算不出来（会被拦下、或者这期间有人改了）就跳过，锁内照常处理（结果不变，只是在锁里写）。
 */
async function prestorePublish(ctx: Context, id: string, o: LockedOpts & { at: number }): Promise<void> {
  try {
    const l = await loadFor(ctx, id, "edit", o.draft);
    const data = ontologyData(l.a);
    const { check, next: checked } = await runChecks(ctx, l, o.kind, o.trial);
    if (!check.ok) return;
    const { publishedDef, draft } = publishTexts(ctx, l, data, checked, o, publishTime(o, data));
    await putBlob(ctx.workspaceId, JSON.stringify(publishedDef));
    await putBlob(ctx.workspaceId, JSON.stringify(draft));
  } catch {
    /* 锁内会给出真正的结果 */
  }
}

async function publishLocked(ctx: Context, id: string, o: LockedOpts) {
  await lockOntology(ctx, id);
  const l = await loadFor(ctx, id, "edit", o.draft);
  assertCanPublish(l);
  const data = ontologyData(l.a);
  if (o.expectV !== undefined && (data.v ?? 0) !== o.expectV) fail(409, "已发布的版本变了，请刷新后再试", undefined, { code: "conflict" });
  if (o.expectedDraftHash !== undefined && o.expectedDraftHash !== data.draftHash)
    fail(409, "草稿已被别人改过，请刷新后再改", undefined, { code: "conflict", details: { draftHash: data.draftHash } });
  // 默认本体只能落在公共本体上，而且只在还没发布过、只发布过官方模块的类型（落地页 / 表单自动加的）、或仍是没确认的默认本体时
  // （确认过、人搭过之后改口径走正常的草稿 → 评审 → 发布）
  if (o.kind === "default" && (l.layer !== "core" || (l.published && data.settings?.defaultBasis?.state !== "default" && (!!data.settings?.defaultBasis || !moduleOnlyDef(l.published)))))
    fail(409, "公共本体已经有人确认或发布过，不能再按默认口径自动发布", undefined, { code: "default_not_allowed" });
  if (o.kind === "publish" && l.published && data.draftHash === data.publishedHash) fail(400, "已经是最新版本：草稿和已发布的一样，没有要发布的改动（基准问题、导入的数据保存后就生效，不用发布）", undefined, { code: "nothing_to_publish" });
  // 试算是事务外面按当时的草稿算的：这期间草稿又被改过就请再发布一次（不在事务里取数）
  if (o.trial && o.trial.draftHash !== data.draftHash) fail(409, "草稿刚被改过，请再发布一次", undefined, { code: "conflict", details: { draftHash: data.draftHash } });
  const { check, next: checked } = await runChecks(ctx, l, o.kind, o.trial);
  if (!check.ok) fail(409, "还不能发布：有 {n} 个问题要先解决", { n: check.problems.length }, { code: "publish_blocked", details: { problems: check.problems, warnings: check.warnings } });
  const v = check.v;
  const t = publishTime(o, data);
  // 认证（T 可信与可控）：人发布 / 回滚时口径新增或变了的指标记发布人；默认本体、自动应用不记；没变的沿用上一版
  // certifyBy：系统身份发布、但有人在确认卡上确认过（自动应用 approved）时，按那个人记
  // 草稿 = 发布的定义（带槽位、版本）+ 原草稿的构建元数据；草稿哈希与已发布哈希相同 → 没有未发布的改动
  // keepDraft（自动应用、撤销自动应用）：发布的不是草稿，草稿里别的未发布修改要留着；和发布的定义没差别时照常对齐
  const { next, publishedDef, draft } = publishTexts(ctx, l, data, checked, o, t);
  const reviewed = next.reviewed;
  const hash = definitionHash(next);
  const metricVersions = Object.fromEntries(Object.entries(check.plan.metricVersions).map(([k, x]) => [k, x.to]));
  await repo(OntoVersions).insert({
    id: `ontov_${randomUUID().replaceAll("-", "")}`,
    workspaceId: ctx.workspaceId,
    ontologyId: id,
    v,
    // 定义存进对象存储，库里留 sha（迁移 1758000080900）；事务外已预存过（prestorePublish），这里命中「刚写过」不碰存储
    ...(await putBlob(ctx.workspaceId, JSON.stringify(publishedDef), { trustRecent: true }).then((r) => ({ definitionSha: r.sha, definitionSize: r.size }))),
    definitionHash: hash,
    changes: JSON.stringify(check.plan.changes),
    metricVersions: JSON.stringify(metricVersions),
    kind: o.kind,
    publishedBy: ctx.userId || "system",
    publishedAt: t,
  });
  // 默认本体正常发布了一版（能发布公共本体的人过了发布检查与评审）：口径算确认过了，卡片不再写「默认口径」
  const basis = data.settings?.defaultBasis;
  const confirmBasis = o.kind === "publish" && l.layer === "core" && basis?.state === "default";
  const settings = confirmBasis
    ? { settings: { ...data.settings, defaultBasis: { ...basis!, state: "confirmed" as const, confirmedAt: t, confirmedBy: ctx.userId || "system", confirmedVia: "publish" as const } } }
    : o.kind === "default"
      ? { settings: { ...data.settings, defaultBasis: { state: "default" as const, platforms: o.platforms ?? [], at: t, v } } }
      : {};
  // 平台第一次进已发布的公共本体：记下它数据包的版本（之后升级只认这份记录，default-core.ts upgradePlatformPack）。
  // 现在的各条套用路径（默认本体、导入补套、模板、数据包工具）给的都是当前版本的片段，所以第一次发布时记当前版本；已有记录的不动
  const packsNow = l.layer === "core" ? newPackRecords(publishedDef, ("settings" in settings ? settings.settings : data.settings)?.packs, t, (await import("./packs/index.ts")).PACKS) : null;
  if (packsNow) Object.assign(settings, { settings: { ...("settings" in settings ? settings.settings : data.settings), packs: packsNow } });
  const asset = await writeOntology(ctx, l.a, { draft, draftHash: definitionHash(draft), published: publishedDef, publishedHash: hash, v, publishedAt: t, ...settings }, "edit", { trustRecent: true });
  const input: PublishCheckInput & { v: number } = { ctx, ontology: { id, name: l.a.name, layer: l.layer, slug: l.slug }, published: l.published, next: publishedDef, changes: check.plan.changes, core: l.core?.def ?? null, kind: o.kind, v };
  for (const fn of afterPublish) await fn(input);
  const bumped = Object.fromEntries(Object.entries(check.plan.metricVersions).filter(([, x]) => x.from !== null && x.from !== x.to).map(([k, x]) => [k, `${x.from} → ${x.to}`]));
  await audit(ctx, o.kind === "rollback" ? "ontology.rollback" : o.kind === "auto_apply" ? "ontology.auto_apply" : o.kind === "default" ? "ontology.default" : "ontology.publish", id, {
    name: l.a.name,
    layer: l.layer,
    v,
    ...(o.fromV !== undefined ? { from: o.fromV } : {}),
    changes: check.plan.changes.length,
    ...(Object.keys(bumped).length ? { metrics: bumped } : {}),
    ...(() => {
      const r = publishedReviews(reviewed, check.plan.changes);
      return r.length ? { reviewed: r } : {};
    })(),
  });
  return { v, asset, check };
}

/** 发布草稿。kind = auto_apply 由自动应用调用（M2-7） */
/** fromSession：在这个会话里发布的（publish_ontology）——它的收尾是工具结果那张卡，不再另外写「已发布」说明 */
export async function publish(ctx: Context, ref: string, o: { expectedDraftHash?: string; kind?: PublishKind; fromSession?: string } = {}) {
  const id = await resolveOntologyId(ctx, ref);
  const kind = o.kind ?? "publish";
  // 人发布：先在事务外面试算改了口径的指标（发布门槛的一部分，publish-trial.ts）
  const trial =
    kind === "publish"
      ? await loadFor(ctx, id, "edit").then((l) => {
          assertCanPublish(l);
          return trialFor(ctx, l);
        })
      : undefined;
  const lo = { expectedDraftHash: o.expectedDraftHash, kind, ...(trial ? { trial } : {}), at: now() };
  await prestorePublish(ctx, id, lo);
  const r = await transaction(() => publishLocked(ctx, id, lo));
  // 这次发布改了分组规则：马上按已发布的规则把已有的成员（广告活动）归进营销活动，不等下一次检查变化（走查：会话里提的规则不归类已有数据）
  if (r.check.plan.changes.some((c) => c.kind === "groupingRule") && ontologyData(r.asset).layer === "core") await applyPublishedGrouping(ctx);
  // 发布收尾：还在搭这套本体的 Kumi 会话退出搭建模式（页头「本体已发布 · 5/5」）；失败不影响发布
  try {
    const { finishOntologyBuilds } = await import("./build/finish-builds.ts");
    await finishOntologyBuilds(ctx, id, ontologyData(r.asset).draft?.build, { quietSession: o.fromSession });
  } catch (e) {
    console.warn("[ontology] 发布后退出搭建模式失败：" + (e instanceof Error ? e.message : String(e)));
  }
  return r;
}

/**
 * 发布默认本体（先答后建，server/ontology/default-core.ts）：定义由服务端按数据包生成，草稿跟着对齐；同一事务里把口径状态记成 default。
 * expectV：调用方判断「可以按默认口径发」时看到的版本（并发的两次只有一次落库）
 */
export async function publishDefault(ctx: Context, definition: OntologyDef, o: { platforms: string[]; expectV: number; /** 草稿里留着、这次不发布的（官方模块里要人先同意的类型） */ keepDraft?: OntologyDef }) {
  const id = await resolveOntologyId(ctx, "core");
  const lo = { kind: "default" as const, draft: definition, expectV: o.expectV, platforms: o.platforms, at: now(), ...(o.keepDraft ? { keepDraft: o.keepDraft } : {}) };
  await prestorePublish(ctx, id, lo);
  return transaction(() => publishLocked(ctx, id, lo));
}

/** 按公共本体已发布的分组规则归类（drift.ts 检查变化时也跑同一个）；归不了（来源没连上、没有编辑权限）只记日志，不影响发布、导入 */
export async function applyPublishedGrouping(ctx: Context): Promise<void> {
  try {
    const { applyGroupingRules } = await import("./grouping.ts");
    await applyGroupingRules(ctx);
  } catch (e) {
    console.warn("[ontology] 按分组规则归类失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

/** 回滚：把版本 v 复制成草稿再发布（版本号继续递增，不倒退）；当前未发布的草稿被替换 */
export async function rollback(ctx: Context, ref: string, v: number) {
  const id = await resolveOntologyId(ctx, ref);
  const row = await repo(OntoVersions).findOne({ where: { workspaceId: ctx.workspaceId, ontologyId: id, v } });
  if (!row) fail(404, "找不到这个版本");
  const draft = parseStoredDef(await getBlobText(row!.workspaceId, row!.definitionSha));
  const lo = { kind: "rollback" as const, draft, fromV: v, at: now() };
  await prestorePublish(ctx, id, lo);
  return transaction(() => publishLocked(ctx, id, lo));
}

/** reviews：这一版里的改动由谁评审 / 确认（没有要评审的改动时没有） */
export type VersionEntry = { v: number; kind: PublishKind; definitionHash: string; publishedBy: string; publishedAt: number; changes: number; metricVersions: Record<string, number>; reviews?: VersionReview[] };

/** 版本列表（新的在前） */
export async function versions(ctx: Context, ref: string): Promise<VersionEntry[]> {
  const id = await resolveOntologyId(ctx, ref);
  await getAsset(ctx, id, { kinds: ["ontology"], withData: false });
  const rows = await repo(OntoVersions).find({ where: { workspaceId: ctx.workspaceId, ontologyId: id }, order: { v: "DESC" }, select: { v: true, kind: true, definitionHash: true, publishedBy: true, publishedAt: true, changes: true, metricVersions: true } });
  const reviews = await versionReviews(ctx, id);
  const parse = <T>(s: string, d: T): T => {
    try {
      return JSON.parse(s) as T;
    } catch {
      return d;
    }
  };
  return rows.map((r) => ({
    v: Number(r.v),
    kind: r.kind as PublishKind,
    definitionHash: r.definitionHash,
    publishedBy: r.publishedBy,
    publishedAt: Number(r.publishedAt),
    changes: parse<unknown[]>(r.changes, []).length,
    metricVersions: parse<Record<string, number>>(r.metricVersions, {}),
    ...(reviews.has(Number(r.v)) ? { reviews: reviews.get(Number(r.v)) } : {}),
  }));
}

/**
 * 发布一份给定的定义（不是草稿），草稿换成 keepDraft（计划 M2-7 自动应用 / 撤销自动应用用）。
 * 调用方负责事务外的准备；这里在事务里加锁、检查、写版本。kind = auto_apply 时发布门槛只提醒不拦（M2-6）。
 */
export async function publishDefinition(ctx: Context, ref: string, o: { definition: OntologyDef; keepDraft: (current: OntologyDef) => OntologyDef; kind: PublishKind; fromV?: number; expectV?: number; certifyBy?: string }) {
  const id = await resolveOntologyId(ctx, ref);
  const at = now();
  const base = { kind: o.kind, draft: o.definition, fromV: o.fromV, ...(o.certifyBy ? { certifyBy: o.certifyBy } : {}), at };
  // 事务外按当时的草稿预存（锁内草稿变了就算出不同内容，照常在锁内写）
  const cur = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] }).catch(() => null);
  if (cur) await prestorePublish(ctx, id, { ...base, keepDraft: o.keepDraft(ontologyData(cur).draft ?? emptyDef()) });
  return transaction(async () => {
    await lockOntology(ctx, id);
    const a = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
    const data = ontologyData(a);
    if (o.expectV !== undefined && (data.v ?? 0) !== o.expectV) fail(409, "已发布的版本变了，请刷新后再试", undefined, { code: "conflict" });
    return publishLocked(ctx, id, { ...base, keepDraft: o.keepDraft(data.draft ?? emptyDef()) });
  });
}
