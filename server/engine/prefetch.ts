// 边想边取（feat/ux-prefetch；PASTE 推测执行思路的简化版，见 docs/ARCHITECTURE.md「边想边取」）。
//
// 1. 推测取数：Kumi 顶层对话的一句话进来、模型第一轮还在想的时候，按确定的识别（shared/fast-answer.ts 的 recognizeLoose：
//    本体指标目录里的叫法 + 唯一的时间说法 + 排名 / 走势 / 对比的意图词）推测模型最可能要算的 compute_metric，
//    以「推测」来源（live-cache.ts withLiveOrigin）在后台用同一个 metricResult 先算起来——只读，取数走实时取数原来的缓存、
//    同查询合并、按天缓存与分块。模型随后真的调用 compute_metric / query_objects 时，实时取数按同一个键合并进还在取的那次、
//    或直接命中它写进的缓存；参数不一样就是另一个键，照常取（推测的结果没人用，运行结束时还没取完的中止）。
//    推测不碰正确性：工具里的口径闸、场景闸、未取全标记、「怎么算的」「我替你做了这些选择」全部照常由真正的调用算；
//    推测只是让同一个取数早一点开始。推测取到的不完整（时限、限流停下）时正常取数照常重取（live.ts fetchLiveCached）。
//    跳过：快速通道（它第一轮就直接调用）、先接后答、会先问场景 / 口径、记忆里有定义、写操作意图、@ 了资产、在搭建里。
// 2. 预取下一步：回答下面的下一步按钮一出现（快速通道的卡片出来、排名只比了有意义的样本时的「看 N 个没有…的」），
//    把按钮对应的计算以「预取」来源在后台算一遍，结果进实时取数缓存；用户点下去，那次运行的取数直接命中。
// 3. 计量与保护：每次平台调用按来源计数（/metrics 的 kumi_live_calls_total{origin}，推测 / 预取单独标出）；每个任务记一个
//    kumi.prefetch span；每次运行最多推测 KUMI_PREFETCH_MAX_PER_RUN（默认 3）个；每个工作空间同时最多
//    KUMI_PREFETCH_WS_CONCURRENCY（默认 2）个、每分钟最多 KUMI_PREFETCH_WS_PER_MIN（默认 20）个后台任务；平台限流、
//    数据量过大时（live-cache.ts onLivePressure）停掉这个工作空间正在跑的推测 / 预取，冷却 KUMI_PREFETCH_COOLDOWN_MS（默认 60 秒）；
//    推测 / 预取的调用链里写动作一律拒绝（integrations/engine.ts）。KUMI_PREFETCH=off 整个关掉。
// 4. 度量：运行结束时 fast-answer.ts 记 kumi.run.speed span，这里给出推测了几个、命中几个、实时取数复用了几次、省下多少毫秒。
import type { RunRecord } from "./run-context.ts";
import { runOf } from "./run-context.ts";
import { onRunFinished } from "./run-hooks.ts";
import { recordSpan, rootSpanId } from "./telemetry.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { splitUserContent } from "../../shared/references.ts";
import { recognizeLoose, singleDay, type FastPeriod } from "../../shared/fast-answer.ts";
import { resolvePeriod } from "../../shared/ontology/time.ts";
import { liveCacheTtlMs, onLiveCall, onLivePressure, onLiveReuse, stableJson, withLiveOrigin, type LiveOrigin } from "../ontology/live-cache.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";
import type { MetricArgs } from "../ontology/tools.ts";
import type { Context } from "../store.ts";
import type { Locale } from "../../shared/i18n/index.ts";

const warn = (what: string, e: unknown) => console.warn(`[prefetch] ${what}：` + (e instanceof Error ? e.message : String(e)));

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const v = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback;
}
/** KUMI_PREFETCH=off 关掉推测与预取 */
export const prefetchEnabled = () => (process.env.KUMI_PREFETCH ?? "").trim().toLowerCase() !== "off";
/** 每次运行最多推测几个计算 */
export const prefetchMaxPerRun = () => envInt("KUMI_PREFETCH_MAX_PER_RUN", 3, 0, 8);
const wsConcurrency = () => envInt("KUMI_PREFETCH_WS_CONCURRENCY", 2, 1, 16);
const wsPerMinute = () => envInt("KUMI_PREFETCH_WS_PER_MIN", 20, 1, 500);
const cooldownMs = () => envInt("KUMI_PREFETCH_COOLDOWN_MS", 60_000, 0, 3_600_000);
/** 一个后台任务最长跑多久（到点中止；有正常取数合并进去的取数不受影响，见 live-cache.ts singleFlight） */
const taskMaxMs = () => envInt("KUMI_PREFETCH_TASK_MAX_MS", 90_000, 1000, 600_000);
/** 每次运行最多预取几个下一步 */
const NEXT_MAX = 3;

type Kind = "speculative" | "prefetch";
type Task = {
  kind: Kind;
  ws: string;
  user: string;
  runId: string;
  /** 数据上是同一个需求的键（指标全名 + 解析后的日期 + 筛选 + 是否按天 + 对比） */
  key: string;
  args: MetricArgs;
  ac: AbortController;
  startedAt: number;
  doneAt?: number;
  ok?: boolean;
  /** 模型真正的调用和它是同一个需求 */
  hit?: boolean;
  promise: Promise<void>;
};
type RunStats = { speculated: number; /** 排进来的预取个数 */ prefetched: number; hits: number; misses: number; reused: number; savedMs: number; stopped?: string; skip?: string; /** 同一轮里提前算起来的计算个数 */ round?: number };

const active = new Set<Task>();
/** 排队等空位的预取（取消时一起取消） */
const waiting = new Set<{ ws: string; runId: string; cancelled: boolean }>();
/** 同一工作空间、同一类（推测 / 预取各自算：预取排满了也不挡推测——推测是用户正在等的这句话）在跑的后台任务数 */
const inWs = (ws: string, kind: Kind) => [...active].filter((t) => t.ws === ws && t.kind === kind).length;
/** 运行号 → 这次运行发起的推测（运行结束后留到 kumi.run.speed 记完） */
const specsByRun = new Map<string, Task[]>();
const stats = new Map<string, RunStats>();
/** 工作空间 → 冷却到什么时候（平台限流 / 数据量过大之后不推测） */
const cooling = new Map<string, number>();
/** 工作空间|推测或预取 → 最近一分钟发起的后台任务时刻 */
const recent = new Map<string, number[]>();

const statsOf = (runId: string): RunStats => {
  let s = stats.get(runId);
  if (!s) {
    s = { speculated: 0, prefetched: 0, hits: 0, misses: 0, reused: 0, savedMs: 0 };
    stats.set(runId, s);
    if (stats.size > 2000) stats.delete(stats.keys().next().value as string);
  }
  return s;
};

// ---------------------------------------------------------------- 计量、复用、限流的旁路通知

// /metrics 的计数器（动态加载：metrics.ts 依赖运行并发模块，不在这里形成循环引用）
let inc: ((name: string, labels?: Record<string, string>) => void) | null = null;
void import("../metrics.ts").then((m) => (inc = m.inc)).catch(() => {});
onLiveCall(({ origin }) => inc?.("live_calls_total", { origin: origin.kind }));
onLiveReuse((e) => {
  inc?.("prefetch_reuse_total", { from: e.from.kind, via: e.via });
  if (!e.by.runId) return;
  const s = statsOf(e.by.runId);
  s.reused++;
  s.savedMs += Math.round(e.savedMs);
});
onLivePressure((e) => {
  if (!e.ws) return;
  const until = Date.now() + cooldownMs();
  cooling.set(e.ws, Math.max(cooling.get(e.ws) ?? 0, until));
  // 平台在喊停：这个工作空间正在跑的推测 / 预取都停下（已有正常取数合并进去的取数照常跑完）
  for (const t of active)
    if (t.ws === e.ws) {
      statsOf(t.runId).stopped ??= e.why === "rate" ? "throttled" : "too_much_data";
      t.ac.abort(new Error("prefetch stopped: platform pressure"));
    }
});

export const coolingDown = (ws: string, now = Date.now()) => (cooling.get(ws) ?? 0) > now;

// ---------------------------------------------------------------- 同一个需求的键

/**
 * 这次计算在数据上要的是什么：指标全名（声明了一个口径 basis 时就是那个口径）、解析后的日期、筛选（含声明的 featured）、同名几件都算（scope）、
 * 是否按天、对比。分组到对象、排序、条数、期间性质与用户的说法（periodKind / periodQuote）、分子分母（part）、阈值（threshold）不影响取数，不进键——
 * 模型写了这些声明时仍命中按同一份数据做的推测。
 */
export async function demandKey(rt: OntologyRuntime, args: Pick<MetricArgs, "metric" | "period" | "filters" | "groupBy" | "grain" | "compare" | "scope"> & { basis?: unknown }): Promise<string | null> {
  try {
    const { findMetric } = await import("../ontology/metrics.ts");
    const b = typeof args.basis === "string" ? args.basis : Array.isArray(args.basis) && args.basis.length === 1 ? args.basis[0] : undefined;
    const one = typeof b === "string" ? (() => { try { return findMetric(rt, b); } catch { return null; } })() : null;
    const m = one ?? findMetric(rt, args.metric);
    let period = args.period as unknown;
    if (typeof period === "string" && period.trim().startsWith("{")) period = JSON.parse(period);
    const tz = m.def.timezone || rt.settings.timezone || "UTC";
    const range = resolvePeriod(period as never, tz, Date.now(), { weekStart: rt.settings.weekStart });
    const byDay = !!args.grain || (args.groupBy ?? []).includes("date");
    return stableJson({ m: m.name, from: range.from, to: range.to, f: args.filters ?? {}, d: byDay, c: args.compare ?? null, ...(args.scope === "all_variants" ? { s: args.scope } : {}) });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 后台任务

type Launch = { kind: Kind; ctx: Context; runId: string; rt: OntologyRuntime; args: MetricArgs; userText?: string };

/** 发起一个后台计算；没发起（关掉、冷却、超限、同一个已在跑）时 null */
async function launch(o: Launch): Promise<Task | null> {
  const ws = o.ctx.workspaceId;
  const s = statsOf(o.runId);
  if (!prefetchEnabled()) return (s.stopped ??= "off"), null;
  if (!ws) return null;
  const now = Date.now();
  if (coolingDown(ws, now)) return (s.stopped ??= "cooling"), null;
  // 实时取数的缓存关掉了（ONTOLOGY_LIVE_CACHE_TTL_MS=0）：同查询也不合并，提前取的没人能用上，不白占平台配额
  if (!liveCacheTtlMs()) return (s.stopped ??= "cache_off"), null;
  const key = await demandKey(o.rt, o.args);
  if (!key) return null;
  const user = o.ctx.userId ?? "";
  // 同一个工作空间、同一个人、同一个需求已在跑：不重复发起
  for (const t of active) if (t.ws === ws && t.user === user && t.key === key) return t.runId === o.runId && t.kind === o.kind ? t : null;
  // 同一工作空间同时在跑的后台任务有上限：推测要赶在模型之前，满了就不推测；预取排队等空位（可取消，最多等一个任务的时长）
  if (inWs(ws, o.kind) >= wsConcurrency()) {
    if (o.kind === "speculative") return (s.stopped ??= "ws_concurrency"), null;
    const w = { ws, runId: o.runId, cancelled: false };
    waiting.add(w);
    try {
      const until = Date.now() + taskMaxMs();
      while (inWs(ws, o.kind) >= wsConcurrency() && !w.cancelled && Date.now() < until) await Promise.race([...active].filter((t) => t.ws === ws && t.kind === o.kind).map((t) => t.promise));
    } finally {
      waiting.delete(w);
    }
    if (w.cancelled || inWs(ws, o.kind) >= wsConcurrency() || coolingDown(ws) || !prefetchEnabled()) return null;
    for (const t of active) if (t.ws === ws && t.user === user && t.key === key) return null;
  }
  const rk = `${ws}|${o.kind}`;
  const times = (recent.get(rk) ?? []).filter((x) => x > now - 60_000);
  if (times.length >= wsPerMinute()) {
    recent.set(rk, times);
    return (s.stopped ??= "ws_rate"), null;
  }
  times.push(now);
  recent.set(rk, times);
  const ac = new AbortController();
  const task: Task = { kind: o.kind, ws, user, runId: o.runId, key, args: o.args, ac, startedAt: now, promise: Promise.resolve() };
  active.add(task);
  if (o.kind === "speculative") {
    s.speculated++;
    specsByRun.set(o.runId, [...(specsByRun.get(o.runId) ?? []), task]);
    if (specsByRun.size > 2000) specsByRun.delete(specsByRun.keys().next().value as string);
  }
  const timer = setTimeout(() => ac.abort(new Error("prefetch timeout")), taskMaxMs());
  timer.unref?.();
  const origin: LiveOrigin = { kind: o.kind, runId: o.runId };
  task.promise = (async () => {
    try {
      const { metricResult } = await import("../ontology/tools.ts");
      await withLiveOrigin(origin, () => metricResult(o.ctx, o.rt, o.args, { signal: ac.signal, ...(o.userText ? { userText: o.userText } : {}) }));
      task.ok = true;
    } catch (e) {
      task.ok = false;
      if (!ac.signal.aborted) warn(`${o.kind === "speculative" ? "推测" : "预取"}失败（不影响回答）`, e);
    } finally {
      clearTimeout(timer);
      task.doneAt = Date.now();
      active.delete(task);
      try {
        recordSpan(
          { workspaceId: ws, runId: o.runId },
          {
            parentId: rootSpanId(o.runId),
            name: "kumi.prefetch",
            attributes: { origin: o.kind, metric: o.args.metric, ok: !!task.ok, aborted: ac.signal.aborted, hit: !!task.hit, ms: task.doneAt - task.startedAt },
            startedAt: task.startedAt,
            endedAt: task.doneAt,
          },
        );
      } catch (e) {
        warn("记预取 span 失败", e);
      }
    }
  })();
  return task;
}

/** 取消后台任务：这个工作空间的（给了运行号只取消那次运行发起的）；返回取消了几个 */
export function cancelPrefetch(ws: string, runId?: string): number {
  let n = 0;
  for (const w of waiting) if (w.ws === ws && (!runId || w.runId === runId)) w.cancelled = true;
  for (const t of active)
    if (t.ws === ws && (!runId || t.runId === runId)) {
      t.ac.abort(new Error("prefetch cancelled"));
      n++;
    }
  return n;
}

// ---------------------------------------------------------------- 1. 推测取数

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text") return null;
  return String(content[0].text ?? "");
};

/** 这次运行按 compute_metric 的同一个运行时（目录模式按公共本体那一套，与 fast-answer.ts 一致） */
async function coreRuntime(rec: RunRecord): Promise<{ rt: OntologyRuntime; scope?: string; coreId: string } | null> {
  const tc = rec.tc;
  const core = tc.ontology?.core;
  if (!tc.ontology || !core) return null;
  if (!tc.ontologyCatalog) return { rt: tc.ontology, coreId: core.id };
  const entry = tc.ontologyCatalog.entries.find((e) => e.layer === "core");
  if (!entry) return null;
  const { scopeRuntime } = await import("../ontology/kumi-scope.ts");
  const { agentCfgOf } = await import("./agent-cfg.ts");
  return { rt: await scopeRuntime(tc, await agentCfgOf(tc), entry), scope: entry.slug, coreId: core.id };
}

/** 对象维度（每个对象一行，「按广告活动」）：指标声明的维度里第一个 */
async function objectDimension(rt: OntologyRuntime, metric: string): Promise<string | null> {
  const { measureOf } = await import("../ontology/runtime.ts");
  const { resolveDimension } = await import("../ontology/metrics.ts");
  const m = rt.metrics.get(metric);
  if (!m) return null;
  const def = m.def as { measure?: string; numerator?: string; dimensions?: string[] };
  const onType = measureOf(rt, m, (def.measure ?? def.numerator)!)?.onType;
  for (const dim of onType ? (def.dimensions ?? []) : []) {
    if (dim === "date") continue;
    const d = resolveDimension(rt, onType!, dim);
    if (d && ((d.kind === "path" && !d.prop) || d.kind === "self")) return dim;
  }
  return null;
}

export type SpeculationPlan = { rt: OntologyRuntime; args: MetricArgs[]; userText: string };

/**
 * 这句话要推测哪些计算（只读、不写库；不推测时 { skip }）。和快速通道同一批前置判断：会先问场景 / 口径、记忆里有定义、
 * @ 了资产、在搭建里都不推测（模型不会马上取数，推测只会白占平台配额）。写操作不按原话认（审计 #77）：认出期间 + 指标的写操作（「把今天 ROAS 低于 1 的暂停」）照样推测，模型多半要先算这个数。
 */
export async function planSpeculation(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<SpeculationPlan | { skip: string }> {
  const skip = (why: string) => ({ skip: why });
  const tc = rec.tc;
  if (rec.parentRunId || !tc.ontology || tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || rec.mention?.role === "mentioned") return skip("not_kumi");
  if (!tools.has("compute_metric")) return skip("tools");
  const { activeBuild } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return skip("build");
  const text = textOf(content);
  if (text === null || !text.trim() || (tc.userText !== undefined && tc.userText.trim() !== text.trim())) return skip("text");
  if (splitUserContent(text).refs.length) return skip("refs");
  const scene = await import("../ontology/scene-ask.ts");
  const core = tc.ontology.core;
  if (!core) return skip("no_core");
  // 只有一个场景相关时交给模型；几个都相关时下面按意图判断的结论（要先问就不推测）；问法认出的期间都是相对今天的（当下，审计 #19）
  const relevant = tc.ontologyCatalog?.relevant ?? [];
  if (relevant.length === 1) return skip("scene_scope");
  if ([...(tc.ontologyInUse ?? [])].some((id) => id !== core.id)) return skip("in_use");
  const base = await coreRuntime(rec);
  if (!base) return skip("no_core_entry");
  const { rt, scope } = base;
  const { fastCatalog } = await import("./fast-answer.ts");
  const { entries } = await fastCatalog(rt, core.id);
  const r = recognizeLoose(text, entries);
  if (!r) return skip("recognize");
  const basis = await import("../ontology/basis.ts");
  const inputs = await basis.basisInputs(tc);
  if (scene.submitSceneAsk({ ...tc, userText: text }, inputs.questions)) return skip("scene_ask");
  const ids = scene.basisScopeIds({ ...tc, userText: text });
  // 口径：这句话里原样说了族里恰好一个口径（快路，和快速通道同一个认法）就推测那个；会话的选择、个人记忆也能定；都定不了的族要先问，不推测
  const { fastBasisOf } = await import("./fast-answer.ts");
  const saidBasis = new Map<string, string>();
  for (const n of r.metrics) {
    const fam = basis.familyOf(rt, n);
    const hit = fam && !saidBasis.has(fam.key) ? fastBasisOf(text, fam, rt) : null;
    if (fam && hit) saidBasis.set(fam.key, hit.metric);
  }
  if (basis.unresolvedFamilies(tc.ontology, text, inputs, ids, new Set(saidBasis.values())).length) return skip("basis_ask");
  const hints = await import("./intent-hints.ts");
  if (hints.memoryDefinitions(await hints.memoryEntriesFor(tc, rec.agent), text).length) return skip("memory");
  if ((await hints.missingPlatforms(tc, text)).length) return skip("missing_platform");
  if ((await hints.namedDataAssets(tc.ctx, text)).length) return skip("named_asset");

  // 指标：每个口径族各定一个（没有口径族的就是它自己；族里定不下来的不推测）
  const names: string[] = [];
  const seenFam = new Set<string>();
  for (const n of r.metrics) {
    const fam = basis.familyOf(rt, n);
    const k = fam?.key ?? `one:${n}`;
    if (seenFam.has(k)) continue;
    seenFam.add(k);
    if (!fam) {
      names.push(n);
      continue;
    }
    const said = saidBasis.get(fam.key);
    if (said) {
      names.push(said);
      continue;
    }
    const res = basis.resolveBasis(rt, fam, { questions: inputs.questions, memories: inputs.memories });
    if (res?.kind === "answered" || res?.kind === "memory" || res?.kind === "team") names.push(res.metric);
  }
  if (!names.length) return skip("ambiguous_metric");
  const { periodApplies } = await import("../ontology/trust.ts");
  const max = prefetchMaxPerRun();
  const out: MetricArgs[] = [];
  const common = (metric: string): MetricArgs => ({ metric, period: r.period as never, ...(r.filter ? { filters: { [r.filter.dimension]: r.filter.value } } : {}), ...(scope ? { ontology: scope } : {}) }) as MetricArgs;
  // 先给每个指标最可能的第一步，再按意图补：排名按对象拆、走势按天。
  // 要和上一期比（「对比」，或「怎么样」——模型这时多半和上一期比、再看每天的走势）时第一步就是带对比的合计：
  // 它取这一期的那次和单算合计是同一个取数，不必再单推合计
  const extras: MetricArgs[] = [];
  for (const n of names) {
    const m = rt.metrics.get(n);
    if (!m || !periodApplies(rt, m)) continue;
    const compare = r.compare || r.assess;
    out.push(compare ? { ...common(n), compare: "previous_period" } : common(n));
    if (r.rank) {
      const dim = await objectDimension(rt, n);
      if (dim) extras.push({ ...common(n), groupBy: [dim] });
    }
    if (r.trend || (r.assess && !r.rank)) extras.push({ ...common(n), groupBy: ["date"] });
  }
  const args = [...out, ...extras].slice(0, max);
  if (!args.length) return skip(max ? "no_metric" : "max_zero");
  return { rt, args, userText: text };
}

/** 运行开始时调用（kumi-run.ts，快速通道 / 先接后答都没接手时）：不等结果，后台发起推测；返回发起了几个 */
export async function startSpeculation(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<number> {
  try {
    if (!prefetchEnabled()) {
      statsOf(rec.runId).skip = "off";
      return 0;
    }
    if (coolingDown(rec.ctx.workspaceId)) {
      statsOf(rec.runId).skip = "cooling";
      return 0;
    }
    const plan = await planSpeculation(rec, content, tools);
    if ("skip" in plan) {
      statsOf(rec.runId).skip = plan.skip.slice(0, 40);
      return 0;
    }
    let n = 0;
    for (const args of plan.args) if (await launch({ kind: "speculative", ctx: rec.tc.ctx, runId: rec.runId, rt: plan.rt, args, userText: plan.userText })) n++;
    return n;
  } catch (e) {
    warn("推测失败，照常交给模型", e);
    return 0;
  }
}

/**
 * 模型真正调用 compute_metric / query_objects 时（server/ontology/tools.ts）：和这次运行的推测是不是同一个需求，记命中 / 没命中。
 * 复用发生在实时取数那一层（同一个键）；这里只记账，不改调用。
 */
export async function noteRealCall(runId: string, tool: "compute_metric" | "query_objects", rt: OntologyRuntime, params: Record<string, unknown>): Promise<boolean> {
  try {
    const specs = specsByRun.get(runId);
    // 推测的都是 compute_metric：明细查询不算命中也不算没命中（它要是用到同一个取数，实时取数那一层照样复用、记进 liveReused）
    if (!specs?.length || tool !== "compute_metric") return false;
    const key = await demandKey(rt, params as MetricArgs);
    const t = key ? specs.find((x) => x.key === key) : undefined;
    const s = statsOf(runId);
    if (t) {
      if (!t.hit) s.hits++;
      t.hit = true;
      return true;
    }
    s.misses++;
    return false;
  } catch (e) {
    warn("记推测命中失败", e);
    return false;
  }
}

// ---------------------------------------------------------------- 2. 预取下一步

/** 快速通道的卡片出来了（fast-answer.ts noteRunOutput）：按它的下一步（按对象拆、走势、和上一期比）预取 */
export async function prefetchFastNext(plan: { runId: string; args: Record<string, unknown>; period: FastPeriod; filter?: { dimension: string }; input: string }): Promise<number> {
  try {
    if (!prefetchEnabled()) return 0;
    const rec = runOf(plan.runId);
    if (!rec) return 0;
    const base = await coreRuntime(rec);
    if (!base) return 0;
    // 代答时写的声明（期间性质、用户的说法、口径原话）只管那一次；下一步可能换期间（「最近 7 天每天」），不带上，免得和新期间对不上被退回
    const { periodKind: _k, periodQuote: _q, basisQuote: _b, ...args } = plan.args as unknown as MetricArgs & { basisQuote?: unknown };
    const steps: MetricArgs[] = [];
    const dim = await objectDimension(base.rt, String(args.metric));
    if (dim && dim !== plan.filter?.dimension) steps.push({ ...args, groupBy: [dim] });
    steps.push(singleDay(plan.period) ? { ...args, period: "last_7_days" as never, groupBy: ["date"] } : { ...args, groupBy: ["date"] });
    steps.push({ ...args, compare: "previous_period" });
    return await prefetchAll(rec, base.rt, steps.slice(0, NEXT_MAX));
  } catch (e) {
    warn("预取下一步失败", e);
    return 0;
  }
}

/** 排名只比了有意义的样本（「看 N 个没有…的」）：把同一个计算按「全都比」预取（多半直接命中刚才那次的缓存，不再调平台） */
export function prefetchSampleNext(runId: string, rt: OntologyRuntime, params: MetricArgs): void {
  const rec = runOf(runId);
  if (!rec || !prefetchEnabled()) return;
  const { order: _o, limit: _l, having: _h, ...rest } = params;
  void prefetchAll(rec, rt, [{ ...rest, sample: "all" }]).catch((e) => warn("预取下一步失败", e));
}

async function prefetchAll(rec: RunRecord, rt: OntologyRuntime, steps: MetricArgs[]): Promise<number> {
  return prefetchMetrics({ ctx: rec.tc.ctx, runId: rec.runId, rt, args: steps, ...(rec.tc.userText ? { userText: rec.tc.userText } : {}) });
}

/** 在后台预取这几个计算（只读、进实时取数缓存；受上面的上限、限流与开关约束）；返回发起了几个 */
export async function prefetchMetrics(o: { ctx: Context; runId: string; rt: OntologyRuntime; args: MetricArgs[]; userText?: string; kind?: Kind }): Promise<number> {
  let n = 0;
  // 记排进来的个数（排队等空位的可能在运行结束、速度 span 记完之后才开始）
  if ((o.kind ?? "prefetch") === "prefetch") statsOf(o.runId).prefetched += o.args.length;
  for (const args of o.args) if (await launch({ kind: o.kind ?? "prefetch", ctx: o.ctx, runId: o.runId, rt: o.rt, args, ...(o.userText ? { userText: o.userText } : {}) })) n++;
  return n;
}

// ---------------------------------------------------------------- 同一轮的几次计算一起取

/**
 * r14 验收前复测：「上个月转化怎么样」模型一轮发出 6 个 compute_metric，工具一轮里按顺序执行（durable/settings.ts toolExecution: sequential，
 * 确认卡一张张出），6 次取数一个接一个，近 5 分钟。工具照旧按顺序执行（结果、口径闸、「怎么算的」都由真正的调用算），只是第一个开算时
 * 把同一轮里排在后面的那几次以正常取数的身份（origin user）在后台先算起来：后面的调用轮到自己时，实时取数按同一个键合并进还在取的那次、
 * 或命中它写进的缓存。只读；同一轮里按查询成本限流的来源（Shopify）最多同时一个（不和真正在算的那个抢额度）；KUMI_PREFETCH=off 一并关掉。
 */
type Round = { ids: string[]; args: Map<string, Record<string, unknown>>; launched: boolean };
/** 运行号 → 最近一轮里的 compute_metric 调用（模型回答一结束就记下，早于这一轮的工具开始） */
const rounds = new Map<string, Round>();
/** 运行号 → 这次运行提前算起来的计算（运行结束时还没完的中止） */
const roundTasks = new Map<string, AbortController[]>();
/** 同一轮最多提前算几个 */
const ROUND_MAX = 8;

/** 模型这一轮的回答（durable/telemetry.ts 的 afterResponse，早于工具开始）：记下里面的 compute_metric 调用（两个以上才记） */
export function noteRoundCalls(runId: string, content: unknown): void {
  const calls = Array.isArray(content) ? (content as { type?: string; id?: string; name?: string; arguments?: unknown }[]).filter((b) => b?.type === "toolCall" && b.name === "compute_metric" && typeof b.id === "string") : [];
  if (calls.length < 2) {
    rounds.delete(runId);
    return;
  }
  rounds.set(runId, { ids: calls.map((c) => c.id!), args: new Map(calls.map((c) => [c.id!, c.arguments && typeof c.arguments === "object" ? (c.arguments as Record<string, unknown>) : {}])), launched: false });
  if (rounds.size > 2000) rounds.delete(rounds.keys().next().value as string);
}

/**
 * compute_metric 真正开算时（过了场景 / 口径闸，server/ontology/tools.ts）：同一轮里排在它后面、用同一个本体的那几次，在后台按正常取数先算起来。
 * 每轮只发一次（第一个开算的那次）；返回发起了几个
 */
export function startRoundSiblings(o: { ctx: Context; runId: string; callId: string; rt: OntologyRuntime; ontology?: unknown; userText?: string; locale?: Locale; costLimited: (metric: string) => boolean; normalize: (args: MetricArgs) => void; current: string }): number {
  try {
    const round = rounds.get(o.runId);
    if (!round || round.launched || !prefetchEnabled() || !liveCacheTtlMs()) return 0;
    const at = round.ids.indexOf(o.callId);
    if (at < 0) return 0;
    round.launched = true;
    const ac = new AbortController();
    let n = 0;
    // 按查询成本限流的来源同时最多一个：真正在算的那个已经占着时，后面的不提前
    let costBusy = false;
    try {
      costBusy = o.costLimited(o.current);
    } catch {
      /* 这次的指标名认不出（这次会报错）：不占名额，后面的照样提前 */
    }
    for (const id of round.ids.slice(at + 1)) {
      if (n >= ROUND_MAX) break;
      const raw = round.args.get(id) ?? {};
      if ((raw.ontology ?? null) !== (o.ontology ?? null)) continue;
      const args = structuredClone(raw) as unknown as MetricArgs;
      if (typeof args.metric !== "string" || !args.metric) continue;
      try {
        o.normalize(args);
      } catch {
        continue;
      }
      let limited = false;
      try {
        limited = o.costLimited(args.metric);
      } catch {
        continue;
      }
      if (limited) {
        if (costBusy) continue;
        costBusy = true;
      }
      n++;
      void withLiveOrigin({ kind: "user", runId: o.runId }, async () => {
        const { metricResult } = await import("../ontology/tools.ts");
        await metricResult(o.ctx, o.rt, args, { signal: ac.signal, ...(o.userText ? { userText: o.userText } : {}), ...(o.locale ? { locale: o.locale } : {}) });
      }).catch((e) => {
        // 提前算失败（参数写错、平台出错）：真正的调用轮到时照常算、照常报错
        if (!ac.signal.aborted) warn("同一轮提前取数没成（不影响回答）", e);
      });
    }
    if (n) {
      roundTasks.set(o.runId, [...(roundTasks.get(o.runId) ?? []), ac]);
      statsOf(o.runId).round = (statsOf(o.runId).round ?? 0) + n;
    }
    return n;
  } catch (e) {
    warn("同一轮提前取数没发起", e);
    return 0;
  }
}

// ---------------------------------------------------------------- 4. 度量

/** 运行速度 span 的推测 / 预取部分（fast-answer.ts 的 kumi.run.speed 调用；取过就删） */
export function takePrefetchStats(runId: string): Record<string, string | number> {
  const s = stats.get(runId);
  stats.delete(runId);
  const specs = specsByRun.get(runId) ?? [];
  specsByRun.delete(runId);
  if (!s) return {};
  const discarded = specs.filter((t) => !t.hit).length;
  return {
    ...(s.speculated ? { specStarted: s.speculated, specHits: s.hits, specHitRate: Math.round((s.hits / s.speculated) * 100) / 100, specDiscarded: discarded } : {}),
    ...(s.misses ? { specMisses: s.misses } : {}),
    ...(s.prefetched ? { prefetchQueued: s.prefetched } : {}),
    ...(s.reused ? { liveReused: s.reused, savedMs: s.savedMs } : {}),
    ...(s.stopped ? { prefetchStopped: s.stopped } : {}),
    ...(s.skip ? { specSkip: s.skip } : {}),
    ...(s.round ? { roundPrefetch: s.round } : {}),
  };
}

// 运行结束：这次运行还没取完、模型也没要的推测中止（白取的不再占平台配额）；预取是给下一步的，不在这里停
onRunFinished((e) => {
  for (const t of active) if (t.runId === e.runId && t.kind === "speculative" && !t.hit) t.ac.abort(new Error("prefetch discarded"));
  // 同一轮提前算的：运行结束了还没取完的（真正的调用没轮到，比如中途要确认被拒）中止
  for (const ac of roundTasks.get(e.runId) ?? []) ac.abort(new Error("round prefetch discarded"));
  roundTasks.delete(e.runId);
  rounds.delete(e.runId);
});

/** 测试用 */
export const _prefetch = {
  active,
  stats,
  specsByRun,
  cooling,
  recent,
  reset() {
    for (const w of waiting) w.cancelled = true;
    for (const t of active) t.ac.abort(new Error("reset"));
    active.clear();
    stats.clear();
    for (const list of roundTasks.values()) for (const ac of list) ac.abort(new Error("reset"));
    roundTasks.clear();
    rounds.clear();
    specsByRun.clear();
    cooling.clear();
    recent.clear();
  },
  settled: async () => {
    while (active.size || waiting.size) {
      await Promise.allSettled([...active].map((t) => t.promise));
      await new Promise((r) => setTimeout(r, 20));
    }
  },
};
