/**
 * 基准问题（计划 M2-6，设计 §3.2 / §9 Q11、Q17）：每个本体一套评估集（名字「{本体名} · 基准问题」，settings.benchmarkSetId 指向它），
 * 每道题带要用的类型 / 指标（ontologyRefs）、可选的期望数值（expectedMetrics）、「同意存储后可答」（needsStored）。
 *
 * - 可答性（shared/ontology/answerability.ts）：确定性，发布门槛与「可以问的问题」都用它；
 * - 跑一遍（runBenchmark）：用现有评估模块按评估集跑，评估任务带 config.ontology = { id, draft }，每条用例只用这个本体回答
 *   （server/engine/wiring.ts）。评估运行需要一个 Agent 提供模型：用工作空间的 Kumi（单一主助手 S1-4，不再用本体搭建（Kumi）），
 *   用户不用选 Agent，评估集也不绑 Agent。测试可以用 setBenchmarkAgentResolver 换成别的 Agent。
 * - 发布门槛（registerPublishCheck）：公共本体可答率 < 80% 拦住发布，场景只提醒；理由写成业务话并给下一步。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { EvalRuns } from "../db/entities.ts";
import { fail, transaction, type Context } from "../store";
import { lockTree } from "../assets/paths";
import { reconcileItemText, reconcileOutOfTolerance, storedReconcileOf } from "../../shared/ontology/build/reconcile-record.ts";
import { getAsset } from "../assets/repo";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { issue, type Issue } from "../../shared/ontology/issues.ts";
import { answerability, benchmarkKey, resolveRef, BENCHMARK_GATE, BENCHMARK_MAX, dedupeCases, pickDiverse, ratePct, type Answerability, type BenchmarkOrigin, type AnswerabilityOptions, type BenchmarkCase, type MetricAvailabilityMap, type RefLabel, type UnavailableKind } from "../../shared/ontology/answerability.ts";
import { mergeDefs } from "../../shared/ontology/merge.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { PACKS, packSettingDefaults } from "./packs/index.ts";
import { templateCore, templateOf, type MarketingTemplate } from "./templates/index.ts";
import { isMetricReuse, emptyDef, ONTO_NAME, type Layer, type MetricDef, type OntologyDef } from "../../shared/ontology/types.ts";
import type { NameScope } from "../../shared/ontology/names.ts";
import { coreRow, getOntology, ontologyData, patchOntology, publishedOf } from "./defs.ts";
import { MISSING_MEASURE_REASON, STORAGE_REASON, UNMAPPED_REASON, metricAvailability, registerPublishCheck, type PublishCheckInput } from "./publish.ts";

export const BENCHMARK_SET_NAME = msg("{name} · 基准问题");
export const BENCHMARK_SET_DESCRIPTION = msg("这个本体要能回答的问题。每道题写明要用哪些数据和指标；发布前检查有多少道能回答。");

// ── 评估运行用的 Agent ──

type AgentResolver = (ctx: Context, locale: Locale) => Promise<string>;
let resolver: AgentResolver | null = null;

/** 测试用：换成别的 Agent（默认是工作空间的 Kumi） */
export function setBenchmarkAgentResolver(fn: AgentResolver | null): void {
  resolver = fn;
}

/** 跑基准问题用的 Agent：工作空间的 Kumi（单一主助手设计 §3.6；没有就建）。只取它的模型，回答只用这个本体 */
async function benchmarkAgent(ctx: Context, locale: Locale): Promise<string> {
  if (resolver) return resolver(ctx, locale);
  return (await import("../engine/kumi.ts")).kumiAgentId(ctx, locale);
}

// ── 读 ──

type Loaded = { id: string; name: string; layer: Layer; slug: string; def: OntologyDef; core: OntologyDef | null; setId: string | null };

async function coreDef(ctx: Context): Promise<OntologyDef | null> {
  const row = await coreRow(ctx);
  return row && !row.deletedAt ? publishedOf(row.id) : null;
}

async function load(ctx: Context, ref: string, draft: boolean, need: "view" | "edit" = "view"): Promise<Loaded> {
  const a = await getOntology(ctx, ref, { need });
  const data = ontologyData(a);
  const def = (draft ? data.draft : data.published) ?? (draft ? emptyDef() : data.draft ?? emptyDef());
  return { id: a.id, name: a.name, layer: data.layer, slug: data.slug, def, core: data.layer === "scenario" ? await coreDef(ctx) : null, setId: data.settings?.benchmarkSetId ?? null };
}

/** 评估集里的题（集不存在、在回收站或看不到时是 null） */
export async function casesOf(ctx: Context, setId: string | null): Promise<BenchmarkCase[] | null> {
  if (!setId) return null;
  try {
    const set = await getAsset(ctx, setId, { kinds: ["evalset"] });
    return ((set.data as { cases?: BenchmarkCase[] }).cases ?? []).map((c) => ({
      id: c.id,
      input: c.input,
      ontologyRefs: c.ontologyRefs,
      expectedMetrics: c.expectedMetrics,
      needsStored: c.needsStored,
      ...(c.origin ? { origin: c.origin } : {}),
      ...(c.expectedAction ? { expectedAction: c.expectedAction } : {}),
      ...(c.verified ? { verified: c.verified } : {}),
    }));
  } catch {
    return null;
  }
}

const kindOf = (reason: string | undefined): UnavailableKind => (reason === MISSING_MEASURE_REASON ? "measure" : reason === UNMAPPED_REASON ? "unmapped" : "other");

/** 指标能不能算：自己的按定义现算；场景复用的公共指标用公共本体发布时算好的 */
export function availabilityOf(def: OntologyDef, scope: NameScope): MetricAvailabilityMap {
  const out: MetricAvailabilityMap = {};
  for (const m of (scope.core?.metrics ?? []).filter((x) => !isMetricReuse(x)) as MetricDef[]) if (m.availability) out[m.name] = { ...m.availability, needsStorage: m.availability.reason === STORAGE_REASON };
  for (const [k, v] of Object.entries(metricAvailability(def, scope))) out[k] = { ...v, needsStorage: !v.live && v.reason === STORAGE_REASON };
  return out;
}

// ── 缺的类型 / 指标：是不是某个平台还没接入；业务名称 ──

/** 定义里的标题像哪种语言（缺的类型的标题按同一种语言写） */
function localeOfDef(def: OntologyDef): Locale {
  const text = def.types.map((t) => t.title ?? "").join("");
  if (/[぀-ヿ]/.test(text)) return "ja";
  if (/[一-鿿]/.test(text)) return "zh";
  return text ? "en" : "zh";
}

/** 草稿像哪个营销起步模板（与 templates/apply.ts 的 templateOfDef 同一判断）：有交易是 B2B，有营销活动是 DTC */
function templateFor(def: OntologyDef): MarketingTemplate | null {
  if (def.types.some((x) => x.name === "deal")) return templateOf("b2b");
  if (def.types.some((x) => x.name === "marketing_initiative")) return templateOf("dtc");
  return null;
}

const fullCache = new Map<string, OntologyDef>();
/** 「全部平台都接上」时的完整定义：模板（四个平台都就绪）或四个数据包合起来。只用来认平台与取标题 */
function fullDef(t: MarketingTemplate | null, locale: Locale): OntologyDef {
  const key = `${t?.id ?? "packs"}:${locale}`;
  const hit = fullCache.get(key);
  if (hit) return hit;
  const platforms = t ? t.platforms.map((p) => p.platform) : PACKS.map((p) => p.platform as StandardPlatform);
  const settings = Object.assign({}, ...platforms.map((p) => packSettingDefaults(p)));
  let def: OntologyDef;
  try {
    def = t
      ? templateCore(t, { platforms: Object.fromEntries(platforms.map((p) => [p, p])), settings, locale, timezone: "UTC", currency: "USD" })
      : PACKS.reduce((d, pk) => mergeDefs(d, pk.fragment({ integration: pk.platform, settings, locale, timezone: "UTC", currency: "USD" })), emptyDef());
  } catch {
    def = emptyDef();
  }
  fullCache.set(key, def);
  return def;
}

/** 一个类型来自哪些平台（数据包的来源） */
const platformsOfType = (def: OntologyDef, name: string): string[] => [
  ...new Set((def.types.find((x) => x.name === name)?.sources ?? []).map((s) => s.pack?.platform as string | undefined).filter((p): p is string => !!p && p !== "unknown")),
];

/**
 * 可答性的两个提示（主会话裁定 2026-10-11）：
 * - platformFor：缺的类型 / 指标在「全部平台都接上」的定义里有、而且只来自现在定义里还没有的平台 → 「接入 X 后可答」，不计入分母；
 *   模板自己的部分（营销活动等团队维护的类型、自有口径的指标）缺了仍是定义的缺口。
 * - labelFor：缺的类型 / 指标的标题与说明（业务名称，不写技术名）。
 */
export function refHints(def: OntologyDef, scope: NameScope): AnswerabilityOptions {
  const base = scope.layer === "core" ? def : (scope.core ?? def);
  const locale = localeOfDef(base);
  // 认不出模板时（例如营销活动也还没有）按 DTC、B2B 依次找
  const t = templateFor(base);
  const fulls = (t ? [t] : [templateOf("dtc"), templateOf("b2b")]).map((x) => fullDef(x, locale));
  const full = fulls.find((f) => f.types.length) ?? fullDef(null, locale);
  const typeIn = (name: string) => fulls.map((f) => f.types.find((x) => x.name === name)).find(Boolean);
  const metricIn = (name: string) => fulls.map((f) => f.metrics.find((x) => !isMetricReuse(x) && (x as MetricDef).name === name) as MetricDef | undefined).find(Boolean);
  const present = new Set([...def.types, ...(scope.core?.types ?? [])].flatMap((t) => (t.sources ?? []).map((s) => s.pack?.platform as string | undefined).filter((p): p is string => !!p)));
  const metricTypes = (name: string): string[] => {
    const m = full.metrics.find((x) => !isMetricReuse(x) && (x as MetricDef).name === name) as MetricDef | undefined;
    if (!m) return [];
    return [m.measure, m.numerator, m.denominator].filter((x): x is string => !!x).flatMap((n) => full.measures.filter((x) => x.name === n).map((x) => x.on));
  };
  /** 缺的类型都只来自还没接入的平台时，返回这些平台；有一个是模板自己的（团队维护）或平台已在定义里却缺了，就是定义的缺口 */
  const missingPlatforms = (types: string[]): string[] => {
    const out = new Set<string>();
    for (const t of types) {
      if (def.types.some((x) => x.name === t) || scope.core?.types.some((x) => x.name === t)) continue;
      const ps = platformsOfType(full, t).filter((p) => !present.has(p));
      if (!ps.length) return [];
      for (const p of ps) out.add(p);
    }
    return [...out];
  };
  return {
    platformFor: (kind, name) => {
      const ps = kind === "type" ? missingPlatforms([name]) : missingPlatforms(metricTypes(name));
      return ps.length ? ps.map((p) => platformLabel(p as StandardPlatform, p)).join(" / ") : null;
    },
    labelFor: (kind, name): RefLabel | null => {
      if (kind === "type") {
        const ty = typeIn(name);
        return ty ? { title: ty.title || name, ...(ty.description ? { description: ty.description } : {}) } : null;
      }
      const m = metricIn(name);
      return m ? { title: m.title || name, ...(m.description ? { description: m.description } : {}) } : null;
    },
  };
}

/** 一份定义对一组题的可答性（接入平台后可答、同意存储后可答都不计入分母；原因写业务名称） */
export function checkAnswerability(def: OntologyDef, scope: NameScope, cases: BenchmarkCase[]): Answerability {
  return answerability(def, scope, cases, availabilityOf(def, scope), kindOf, refHints(def, scope));
}

export type BenchmarkRunView = { id: string; status: string; draft: boolean; total: number; done: number; passed: number; failed: number; passRate: number | null; createdAt: number; finishedAt: number | null };
export type BenchmarkStatus = {
  setId: string | null;
  /** 看不到评估集时 false（题目不显示） */
  visible: boolean;
  questions: { id: string; input: string; needsStored: boolean }[];
  answerability: Answerability;
  lastRun: BenchmarkRunView | null;
};

/** 最近一次跑基准问题的评估任务（这个本体的） */
async function lastRunOf(ctx: Context, setId: string, ontologyId: string): Promise<BenchmarkRunView | null> {
  const rows = await repo(EvalRuns).find({ where: { workspaceId: ctx.workspaceId, setId, kind: In(["dataset"]) }, order: { createdAt: "DESC" }, take: 20 });
  for (const r of rows) {
    let o: { id?: string; draft?: boolean } | undefined;
    try {
      o = JSON.parse(r.config || "{}").ontology;
    } catch {
      o = undefined;
    }
    if (o?.id !== ontologyId) continue;
    let passRate: number | null = null;
    try {
      passRate = JSON.parse(r.summary || "{}").passRate ?? null;
    } catch {
      /* 没有汇总 */
    }
    return { id: r.id, status: r.status, draft: o.draft === true, total: r.total, done: r.done, passed: r.passed, failed: r.failed, passRate, createdAt: r.createdAt, finishedAt: r.finishedAt };
  }
  return null;
}

/** 基准问题的现状：题目、可答性（草稿或已发布）、最近一次跑的结果 */
export async function benchmarkStatus(ctx: Context, ref: string, o: { draft?: boolean } = {}): Promise<BenchmarkStatus> {
  const l = await load(ctx, ref, o.draft === true);
  const cases = await casesOf(ctx, l.setId);
  const scope: NameScope = { layer: l.layer, slug: l.slug, core: l.core };
  return {
    setId: l.setId,
    visible: cases !== null,
    questions: (cases ?? []).map((c) => ({ id: c.id, input: c.input, needsStored: c.needsStored === true })),
    answerability: checkAnswerability(l.def, scope, cases ?? []),
    lastRun: l.setId ? await lastRunOf(ctx, l.setId, l.id) : null,
  };
}

// ── 写 ──

/** 确保这个本体有基准问题评估集：没有（或已删除）就建一个，settings.benchmarkSetId 指向它。返回评估集 id */
export async function ensureBenchmarkSet(ctx: Context, ref: string, locale: Locale = "zh"): Promise<string> {
  const a = await getOntology(ctx, ref, { need: "edit" });
  const setId = ontologyData(a).settings?.benchmarkSetId;
  if (setId && (await getAsset(ctx, setId, { kinds: ["evalset"] }).then(() => true, () => false))) return setId;
  const { createEvalSet } = await import("../evals/service.ts");
  const set = await createEvalSet(ctx, { name: translate(locale, BENCHMARK_SET_NAME, { name: a.name }), description: translate(locale, BENCHMARK_SET_DESCRIPTION) });
  await patchOntology(ctx, a.id, { settings: { benchmarkSetId: set.id } });
  return set.id;
}

/**
 * 保存前把题目里的引用换成名字（写了标题、同义词的按草稿解析）；解析不了、模板里也没有的列出来（给模型的改法）。
 * 接入平台后才有的类型 / 指标（platformFor 认得）照样保存。
 */
export async function normalizeBenchmarkRefs<T extends { input: string; ontologyRefs?: { types: string[]; metrics: string[] } }>(ctx: Context, ref: string, cases: T[]): Promise<{ cases: T[]; problems: string[] }> {
  const l = await load(ctx, ref, true, "edit");
  const scope: NameScope = { layer: l.layer, slug: l.slug, core: l.core };
  const hints = refHints(l.def, scope);
  const problems: string[] = [];
  const types = l.def.types.map((t) => `${t.name}（${t.title}）`).join("、") || "还没有";
  const metrics = (l.def.metrics.filter((m) => !isMetricReuse(m)) as MetricDef[]).map((m) => `${m.name}（${m.title}）`).join("、") || "还没有";
  const out = cases.map((c) => {
    if (!c.ontologyRefs) return c;
    const fix = (kind: "type" | "metric", xs: string[]) =>
      xs.map((x) => {
        const r = resolveRef(l.def, scope, x, kind);
        if (r) return r;
        // 写的是合法名字（还没定义的指标 cac、还没接的平台类型）照样保存，可答性里会写缺什么；写的不是名字又对不上标题的是引用写错了
        if (!ONTO_NAME.test(x.includes(".") ? x.slice(x.indexOf(".") + 1) : x) && !hints.platformFor?.(kind, x) && !hints.labelFor?.(kind, x))
          problems.push(`「${c.input}」的${kind === "type" ? "类型" : "指标"}「${x}」找不到：写${kind === "type" ? `类型名，现有 ${types}` : `指标名，现有 ${metrics}；还没定义的指标先用 save_ontology 加上`}`);
        return x;
      });
    return { ...c, ontologyRefs: { types: fix("type", c.ontologyRefs.types), metrics: fix("metric", c.ontologyRefs.metrics) } };
  });
  return { cases: out, problems };
}

/** 保存基准问题的结果：removedDuplicates = 去掉的重复题数；dropped = 超过 BENCHMARK_MAX 时没进的题（题目原文） */
export type SaveBenchmarkResult = { setId: string; count: number; removedDuplicates: number; dropped: string[] };

/**
 * 写基准问题（整份替换；同 id 的题保留 id）。题目写营销人员会问的原话。
 * P1 E5（设计 §12.5）：没写来源的题，同 id 的旧题有来源就沿用，否则记 o.origin（搭建模式、模板传 generated，从真实提问补的传 history；
 * 都没有时不写，当作人写的）；写入前 dedupeCases 去重（user > history > generated），超过 BENCHMARK_MAX 时 pickDiverse 按话题挑。
 */
export async function saveBenchmarkQuestions(ctx: Context, ref: string, cases: unknown[], locale: Locale = "zh", o: { origin?: BenchmarkOrigin; /** 只有「答对了」（verifyBenchmarkQuestion）能写新的 verified */ allowVerified?: boolean } = {}): Promise<SaveBenchmarkResult> {
  const setId = await ensureBenchmarkSet(ctx, ref, locale);
  const { getEvalSet, saveEvalSetCases } = await import("../evals/service.ts");
  const current: BenchmarkCase[] = (await getEvalSet(ctx, setId)).data.cases ?? [];
  const before = new Map(current.map((c) => [c.id, c]));
  const withOrigin = cases.map((c) => {
    if (!c || typeof c !== "object") return c as BenchmarkCase;
    const x = c as BenchmarkCase;
    const prev = typeof x.id === "string" ? before.get(x.id) : undefined;
    const origin = x.origin ?? prev?.origin ?? o.origin;
    // 动作题（P1 E2）：同 id 的题重写时没带期望动作就沿用原来的（搭建模式整份重写不会把它丢掉）
    const expectedAction = x.expectedAction ?? prev?.expectedAction;
    // 团队确认过（T 可信与可控）：同 id、同一句话的题沿用原来的（模型改题、补期望值不冲掉）；题目原话变了就丢；新传进来的不收（不能伪造署名）
    const same = prev ?? current.find((c) => benchmarkKey(c.input) === benchmarkKey(String(x.input ?? "")));
    const verified = o.allowVerified && x.verified ? x.verified : same && benchmarkKey(same.input) === benchmarkKey(String(x.input ?? "")) ? same.verified : undefined;
    const { verified: _given, ...rest } = x;
    return { ...rest, ...(origin ? { origin } : {}), ...(expectedAction ? { expectedAction } : {}), ...(verified ? { verified } : {}) } as BenchmarkCase;
  });
  const { kept, removed } = dedupeCases(withOrigin);
  const picked = pickDiverse(kept, BENCHMARK_MAX);
  const chosen = new Set(picked);
  const saved = await saveEvalSetCases(ctx, setId, picked);
  return {
    setId,
    count: ((saved.data as { cases?: unknown[] }).cases ?? []).length,
    removedDuplicates: removed.length,
    dropped: kept.filter((c) => !chosen.has(c)).map((c) => String(c.input ?? "")),
  };
}

type StoredCase = { id?: string; input: string } & Record<string, unknown>;
/** 同一句话：和写入时去重同一个键（benchmarkKey：NFKC、大小写、空白、句末标点） */
const sameQuestion = (a: string, b: string) => benchmarkKey(a) === benchmarkKey(b);

/**
 * 这次保存会怎样（真实模型走查 9：同一套题被整套替换了三次，达人 15 → 门店 12 → B2B 10 → 社群 12）：
 * 默认追加——同 id 或同一句话的题更新，其余加在后面，已有的题不动；replace 才整套替换（不在这次里的删掉）；remove 删掉指定的题（id 或原话）。
 * 返回合并后的整套题与「会删掉哪些」（有要删的就要用户确认，确认卡写明会删掉几道）。
 */
export function mergeBenchmarkCases(existing: StoredCase[], incoming: StoredCase[], o: { replace?: boolean; remove?: string[] } = {}): { cases: StoredCase[]; removed: StoredCase[]; added: number; updated: number } {
  const out = existing.map((c) => ({ ...c }));
  const touched = new Set<number>();
  let added = 0;
  let updated = 0;
  for (const q of incoming) {
    const i = out.findIndex((c, k) => !touched.has(k) && ((q.id && c.id === q.id) || sameQuestion(c.input, q.input)));
    if (i >= 0) {
      out[i] = { ...q, ...(out[i].id ? { id: out[i].id } : {}) };
      touched.add(i);
      updated++;
    } else {
      out.push({ ...q });
      touched.add(out.length - 1);
      added++;
    }
  }
  const drop = new Set<number>();
  if (o.replace) out.forEach((_, k) => !touched.has(k) && drop.add(k));
  for (const r of o.remove ?? []) out.forEach((c, k) => (c.id === r || sameQuestion(c.input, r)) && drop.add(k));
  return { cases: out.filter((_, k) => !drop.has(k)), removed: out.filter((_, k) => drop.has(k)), added, updated };
}

/**
 * 「答对了，存为基准问题」（T 可信与可控，设计 §3）：团队真实问过、有人确认答对的问题进基准题——
 * 同一句话（benchmarkKey）已经在题库里的只补 verified（指标合进 ontologyRefs）；否则加一道 origin history + verified。
 * 题库满了（BENCHMARK_MAX 道）时返回 { full: true }，不存、不挤掉已有的题。要能编辑这个本体。
 */
export async function verifyBenchmarkQuestion(ctx: Context, ref: string, b: { input: string; metrics: string[] }, locale: Locale = "zh"): Promise<{ caseId: string; added: boolean; prev?: { by: string; at: number } } | { full: true }> {
  const input = String(b.input ?? "").trim();
  if (!input) fail(400, "没有题目");
  const verified = { by: ctx.userId || "system", at: Date.now() };
  const { cases: refs } = await normalizeBenchmarkRefs(ctx, ref, [{ input, ontologyRefs: { types: [], metrics: [...new Set(b.metrics.filter(Boolean))] } }]);
  const metrics = refs[0]!.ontologyRefs!.metrics;
  const setId = await ensureBenchmarkSet(ctx, ref, locale);
  const { getEvalSet, saveEvalSetCases } = await import("../evals/service.ts");
  // 在锁里重读再整份写（和评估集页的按条改、模型存题、从真实提问补题、别人同时点「答对了」互不覆盖）
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const current: (BenchmarkCase & Record<string, unknown>)[] = (await getEvalSet(ctx, setId)).data.cases ?? [];
    const same = current.find((c) => benchmarkKey(c.input) === benchmarkKey(input));
    if (same) {
      const merged = [...new Set([...(same.ontologyRefs?.metrics ?? []), ...metrics])];
      await saveEvalSetCases(ctx, setId, current.map((c) => (c === same ? { ...c, ontologyRefs: { types: c.ontologyRefs?.types ?? [], metrics: merged }, verified } : c)));
      return { caseId: same.id, added: false, ...(same.verified ? { prev: same.verified } : {}) };
    }
    // 题库满了：不挤掉团队已有的题（让人自己去删），直接说满了
    if (current.length >= BENCHMARK_MAX) return { full: true as const };
    const r = await saveBenchmarkQuestions(ctx, ref, [...current, { input, ontologyRefs: { types: [], metrics }, origin: "history", verified }], locale, { allowVerified: true });
    if (r.dropped.some((x) => benchmarkKey(x) === benchmarkKey(input))) return { full: true as const };
    const saved: BenchmarkCase[] = (await getEvalSet(ctx, setId)).data.cases ?? [];
    const c = saved.find((x) => benchmarkKey(x.input) === benchmarkKey(input));
    return c ? { caseId: c.id, added: true } : { full: true as const };
  });
}

/** 撤回「答对了」：新加的题删掉；原来就有的题恢复成之前的确认（prev，没有就去掉标记） */
export async function unverifyBenchmarkQuestion(ctx: Context, ref: string, b: { caseId: string; added: boolean; prev?: { by: string; at: number } }): Promise<{ ok: true }> {
  const a = await getOntology(ctx, ref, { need: "edit" });
  const setId = ontologyData(a).settings?.benchmarkSetId;
  if (!setId) return { ok: true };
  const { getEvalSet, saveEvalSetCases } = await import("../evals/service.ts");
  await transaction(async () => {
    await lockTree(ctx.workspaceId);
    const current: (BenchmarkCase & Record<string, unknown>)[] = (await getEvalSet(ctx, setId)).data.cases ?? [];
    const next = b.added
      ? current.filter((c) => c.id !== b.caseId)
      : current.map((c) => {
          if (c.id !== b.caseId) return c;
          const { verified: _v, ...rest } = c;
          return b.prev ? { ...rest, verified: b.prev } : rest;
        });
    await saveEvalSetCases(ctx, setId, next);
  });
  return { ok: true };
}

/** 一个本体的基准问题评估集里现在的题（还没有评估集时空） */
export async function storedBenchmarkCases(ctx: Context, ref: string): Promise<{ id: string; name: string; cases: StoredCase[] }> {
  const a = await getOntology(ctx, ref, { need: "view" });
  const setId = ontologyData(a).settings?.benchmarkSetId ?? null;
  if (!setId) return { id: a.id, name: a.name, cases: [] };
  try {
    const set = await getAsset(ctx, setId, { kinds: ["evalset"] });
    return { id: a.id, name: a.name, cases: ((set.data as { cases?: StoredCase[] }).cases ?? []).filter((c) => c && typeof c.input === "string") };
  } catch {
    return { id: a.id, name: a.name, cases: [] };
  }
}

/**
 * 跑一遍基准问题（评估任务，异步）：draft = 用草稿回答；caseIds（P1 E2 变更前后）= 只跑这些题。返回评估任务 id 与当前的可答性。
 * 动作题（expectedAction）在评估里是记录模式（只计划、不执行），用确定性指标 expected_action 判分。
 */
export async function runBenchmark(ctx: Context, ref: string, o: { draft?: boolean; agentId?: string; locale?: Locale; caseIds?: string[]; meterSource?: "compare" } = {}): Promise<{ evalRunId: string; answerability: Answerability }> {
  const draft = o.draft !== false;
  const l = await load(ctx, ref, draft);
  const cases = await casesOf(ctx, l.setId);
  if (!l.setId || !cases?.length) fail(400, "还没有基准问题：先让 Kumi 写 10–20 道");
  const agentId = o.agentId ?? (await benchmarkAgent(ctx, o.locale ?? "zh"));
  const { createEvalRun } = await import("../evals/service.ts");
  const full = await getAsset(ctx, l.setId!, { kinds: ["evalset"] });
  const only = o.caseIds ? new Set(o.caseIds) : null;
  const all = ((full.data as { cases?: { id: string; expectedMetrics?: unknown[]; expectedOutput?: string; needsStored?: boolean; expectedAction?: unknown }[] }).cases ?? []).filter((c) => !c.needsStored && (!only || only.has(c.id)));
  if (!all.length) fail(400, "基准问题都要先同意存储数据才能回答，现在没有能跑的题");
  const metrics = [
    { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
    { id: "metric_consistency", key: "metric_consistency", threshold: 0.9 },
    ...(all.some((c) => c.expectedMetrics?.length) ? [{ id: "expected_metrics", key: "expected_metrics", threshold: 1 }] : []),
    ...(all.some((c) => c.expectedOutput) ? [{ id: "correctness", key: "correctness", threshold: 0.5 }] : []),
    ...(all.some((c) => c.expectedAction) ? [{ id: "expected_action", key: "expected_action", threshold: 1 }] : []),
  ];
  const run = await createEvalRun(ctx, { kind: "dataset", agentId, setId: l.setId!, metrics, ontology: { id: l.id, draft }, ...(only ? { caseIds: [...only] } : {}), ...(o.meterSource ? { meterSource: o.meterSource } : {}) });
  return { evalRunId: run.id, answerability: checkAnswerability(l.def, { layer: l.layer, slug: l.slug, core: l.core }, cases!) };
}

// ── 发布门槛 ──

export const GATE_BLOCK = msg("基准问题只有 {answerable} / {total} 道能回答（{rate}），公共本体要至少 {gate} 才能发布。下一步：让 Kumi 补上下面这些题缺的指标或数据，或把暂时用不到的题删掉");
export const GATE_WARN = msg("基准问题只有 {answerable} / {total} 道能回答（{rate}），低于 {gate}。可以照样发布，但这些题 Agent 还答不了");
export const GATE_EXCLUDED = msg("另有 {n} 道要先同意存储数据才能回答，不算在内");
export const GATE_PLATFORM = msg("另有 {n} 道接入 {platform} 后可答，不算在内");
export const GATE_NONE = msg("还没有基准问题。下一步：让 Kumi 写 10–20 道你们常问的问题，发布前会检查有多少道能回答");

export const RECONCILE_BLOCK = msg("和平台对账超出容差：{items}。下一步：让 Kumi 找出差在哪（时区、币种、测试单、退款），改好口径再对一次");
export const RECONCILE_WARN = msg("和平台对账超出容差：{items}。可以照样发布，但这些数和平台后台对不上");

/**
 * 对账（M2-4 reconcile_totals 记在草稿 build.reconcile 的最近一次结果；发布事务里不能调平台）：
 * 超出容差时公共本体拦发布（problem），其余只提醒。没对过账不拦。
 */
function reconcileGate(input: PublishCheckInput, build: unknown): Issue[] {
  const rec = storedReconcileOf(build);
  if (!rec || input.ontology.layer !== "core") return [];
  const out = reconcileOutOfTolerance(rec);
  if (!out.length) return [];
  const block = input.kind === "publish";
  const items = out.map((x) => reconcileItemText(x, "zh")).join("、");
  return [issue("reconcile_out", "reconcile", block ? RECONCILE_BLOCK : RECONCILE_WARN, { items }, block ? "error" : "warn")];
}

/** 发布检查：公共本体可答率 < 80% 或对账超出容差拦住（problem），场景、自动应用与回滚只提醒（warning）。只读数据库 */
export async function benchmarkPublishCheck(input: PublishCheckInput): Promise<{ problems?: Issue[]; warnings?: Issue[] } | void> {
  const sys: Context = { ...input.ctx, system: true };
  const a = await getAsset(sys, input.ontology.id, { kinds: ["ontology"] }).catch(() => null);
  const rec = reconcileGate(input, a ? ontologyData(a).draft?.build : undefined);
  const recProblems = rec.filter((x) => x.severity === "error");
  const recWarnings = rec.filter((x) => x.severity === "warn");
  const base = await answerabilityGate(input, sys, a);
  const problems = [...recProblems, ...(base?.problems ?? [])];
  const warnings = [...recWarnings, ...(base?.warnings ?? [])];
  if (!problems.length && !warnings.length) return;
  return { ...(problems.length ? { problems } : {}), ...(warnings.length ? { warnings } : {}) };
}

async function answerabilityGate(input: PublishCheckInput, sys: Context, a: Awaited<ReturnType<typeof getAsset>> | null): Promise<{ problems?: Issue[]; warnings?: Issue[] } | void> {
  const setId = a ? (ontologyData(a).settings?.benchmarkSetId ?? null) : null;
  const cases = await casesOf(sys, setId);
  if (!cases?.length) return { warnings: [issue("benchmark_none", "benchmark", GATE_NONE, undefined, "warn")] };
  const r = checkAnswerability(input.next, { layer: input.ontology.layer, slug: input.ontology.slug, core: input.core }, cases);
  const extra = [
    ...(r.excluded ? [issue("benchmark_excluded", "benchmark", GATE_EXCLUDED, { n: r.excluded }, "warn")] : []),
    ...r.byPlatform.map((x) => issue("benchmark_platform", "benchmark", GATE_PLATFORM, { n: x.n, platform: x.platform }, "warn")),
  ];
  if (r.rate === null || r.rate >= BENCHMARK_GATE) return extra.length ? { warnings: extra } : undefined;
  const block = input.ontology.layer === "core" && input.kind === "publish";
  const params = { answerable: r.answerable, total: r.total, rate: ratePct(r.rate), gate: ratePct(BENCHMARK_GATE) };
  const severity = block ? "error" : "warn";
  const head = issue("benchmark_gate", "benchmark", block ? GATE_BLOCK : GATE_WARN, params, severity);
  const failures = r.cases.filter((c) => c.status === "unanswerable").flatMap((c) => c.reasons.map((x) => issue("benchmark_case", `benchmark.${c.caseId}`, x.message, x.params, severity)));
  return block ? { problems: [head, ...failures], warnings: extra } : { warnings: [head, ...failures, ...extra] };
}

registerPublishCheck(benchmarkPublishCheck);
