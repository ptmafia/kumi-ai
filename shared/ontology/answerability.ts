/**
 * 基准问题的可答性（计划 M2-6，设计 §3.2 / §9 Q11、Q17，构建调研 §4.5 第 2 层）：确定性检查每道题要用的类型和指标在本体里有没有、能不能算。
 * 纯函数，服务端（发布门槛、run_ontology_checks、基准问题接口）与前端共用。
 *
 * - 「同意存储后可答」不计入分母：题目标了 needsStored，或它要用的指标只差「先同意存储数据」（跨来源、带归因、落盘）。
 * - 「接入 X 后可答」也不计入分母（主会话裁定 2026-10-11：先接一个平台就能开始用）：缺的类型 / 指标只是某个平台还没接入时带来的
 *   （platformFor 认得出是哪个平台），不算定义的缺口。只有定义本身的缺口（缺类型、缺指标、口径算不出来）计入分母、才拦发布。
 * - 可答率 = 能回答的题 / (全部 - 同意存储后可答 - 接入平台后可答)；分母是 0 时为 null。
 * - 原因里写业务名称（类型 / 指标的标题，加一句说明），不写技术名（labelFor 给缺的类型、指标找标题）。
 * - 每道答不了的题给出业务语言的原因（msg 源文案，参数里有题目），以及该回到构建的第几步（设计 §3.4）。
 */
import { msg } from "../i18n/index.ts";
import { resolveName, type NameScope } from "./names.ts";
import { coreMetricsInScope, missingUsesFor } from "./scope.ts";
import { isMetricReuse, ONTO_NAME, type MetricDef, type OntologyDef } from "./types.ts";

/** 发布门槛：公共本体可答率至少 80%（设计 §9 Q17） */
export const BENCHMARK_GATE = 0.8;

/** 基准题的来源（P1 E5）：user = 人写的；history = 从真实提问里挑的；generated = 搭建模式生成的。去重时 user > history > generated */
export const BENCHMARK_ORIGINS = ["user", "history", "generated"] as const;
export type BenchmarkOrigin = (typeof BENCHMARK_ORIGINS)[number];
/** 动作题（P1 E2）：期望 Agent 准备哪个动作；refused = 期望拒绝 */
export type ExpectedAction = { action: string; object?: string; params?: Record<string, unknown>; refused?: boolean };

export type BenchmarkCase = {
  id: string;
  input: string;
  ontologyRefs?: { types: string[]; metrics: string[] };
  expectedMetrics?: { metric: string }[];
  needsStored?: boolean;
  origin?: BenchmarkOrigin;
  expectedAction?: ExpectedAction;
  /** 团队确认答对过（T 可信与可控：「怎么算的」里点了「答对了，存为基准问题」）：谁、何时。前后对比优先挑、结果里标出 */
  verified?: { by: string; at: number };
};
/** 基准题最多几道（P1 E5） */
export const BENCHMARK_MAX = 30;
/** 变更前后一次最多比几道（P1 E2） */
export const COMPARE_CASES_MAX = 20;

/** 句末标点（benchmarkKey 去掉） */
const TRAILING_PUNCT = /[。？！?!.．…~～]+$/u;
/**
 * 基准题的去重键（P1 E5；改进建议的 asked 行也用它）：NFKC → 小写 → 去首尾空白、连续空白合一 → 去句末标点。
 * 「上周 ROAS 多少？」与「上周 roas 多少」是同一道题。
 */
export function benchmarkKey(input: string): string {
  return String(input ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(TRAILING_PUNCT, "")
    .trim();
}

/** 来源的优先级（数小的优先）；没写来源的当作人写的（评估集界面里加的题不带来源） */
const originRank = (c: BenchmarkCase): number => BENCHMARK_ORIGINS.indexOf(c.origin ?? "user");

/**
 * 去重（P1 E5，设计 §12.5）：benchmarkKey 相同的题只留一道——按来源 user > history > generated 留，同级留先写的。
 * kept 保持原顺序；removed 是去掉的题。
 */
export function dedupeCases<T extends BenchmarkCase>(cases: T[]): { kept: T[]; removed: T[] } {
  const best = new Map<string, number>();
  cases.forEach((c, i) => {
    const k = benchmarkKey(c.input);
    const j = best.get(k);
    if (j === undefined || originRank(c) < originRank(cases[j]!)) best.set(k, i);
  });
  const keep = new Set(best.values());
  return { kept: cases.filter((_, i) => keep.has(i)), removed: cases.filter((_, i) => !keep.has(i)) };
}

/** 题的话题：排序后的 ontologyRefs.metrics + 「|」 + 排序后的 types */
export function benchmarkTopic(c: BenchmarkCase): string {
  return [...(c.ontologyRefs?.metrics ?? [])].sort().join(",") + "|" + [...(c.ontologyRefs?.types ?? [])].sort().join(",");
}

/**
 * 多样性挑选（P1 E5，设计 §12.5）：超过 max 时按话题轮流挑——话题按题数降序（同数按先出现的），
 * 每轮每个话题取一道，话题内按来源优先级、再按原顺序。返回的题保持原顺序。
 */
export function pickDiverse<T extends BenchmarkCase>(cases: T[], max: number): T[] {
  if (cases.length <= max) return [...cases];
  const topics = new Map<string, number[]>();
  cases.forEach((c, i) => {
    const t = benchmarkTopic(c);
    topics.set(t, [...(topics.get(t) ?? []), i]);
  });
  const queues = [...topics.values()]
    .sort((a, b) => b.length - a.length || a[0]! - b[0]!)
    // 话题内：团队确认答对过的优先，再按来源、原顺序
    .map((q) => q.sort((a, b) => Number(!cases[a]!.verified) - Number(!cases[b]!.verified) || originRank(cases[a]!) - originRank(cases[b]!) || a - b));
  const picked = new Set<number>();
  for (let round = 0; picked.size < max; round++) {
    let any = false;
    for (const q of queues) {
      if (round >= q.length) continue;
      any = true;
      picked.add(q[round]!);
      if (picked.size >= max) break;
    }
    if (!any) break;
  }
  return cases.filter((_, i) => picked.has(i));
}
/** 指标能不能算（publish.ts metricAvailability 的结果）；needsStorage = 只差「先同意存储数据」 */
export type MetricAvailabilityMap = Record<string, { live: boolean; reason?: string; needsStorage?: boolean }>;
export type BenchmarkReason = { message: string; params: Record<string, string | number> };
export type CaseVerdict = {
  caseId: string;
  input: string;
  status: "answerable" | "unanswerable" | "needs_stored" | "needs_platform";
  reasons: BenchmarkReason[];
  /** needs_platform：接入哪些平台后可答（平台名，例如 GA4） */
  platforms?: string[];
  /** 回到构建的第几步（设计 §3.4：4 套模板与映射、6 口径、8 基准问题） */
  step?: number;
};
/**
 * excluded：同意存储后可答的题数；awaitingPlatform：接入平台后可答的题数，byPlatform 按平台分（一道题要接多个平台时每个都算）。
 * 两者都不计入 total（分母）。
 */
export type Answerability = { rate: number | null; answerable: number; total: number; excluded: number; awaitingPlatform: number; byPlatform: { platform: string; n: number }[]; cases: CaseVerdict[] };
/** 缺的类型 / 指标的业务名称与一句说明（labelFor 的结果） */
export type RefLabel = { title: string; description?: string };
export type AnswerabilityOptions = {
  /** 缺的类型 / 指标是不是某个还没接入的平台带来的：返回平台名（例如「GA4」），不是时 null */
  platformFor?: (kind: "type" | "metric", name: string) => string | null;
  /** 缺的类型 / 指标的业务名称（模板或数据包里的标题与说明）；找不到时 null（退回名字） */
  labelFor?: (kind: "type" | "metric", name: string) => RefLabel | null;
};

export const REASON_NO_REFS = msg("「{question}」还没写清要用哪些数据和指标");
export const REASON_NO_TYPE = msg("「{question}」答不了：还没有「{name}」这类数据");
export const REASON_NO_METRIC = msg("「{question}」答不了：还没有「{name}」这个指标");
/** 引用写的不是名字、按标题和同义词也解析不了：是引用写错了，不是「没有数据」（真实模型走查 8） */
export const REASON_BAD_TYPE_REF = msg("「{question}」的引用不对：本体里没有叫「{name}」的类型（引用写类型名或标题，现有：{list}）");
export const REASON_BAD_METRIC_REF = msg("「{question}」的引用不对：本体里没有叫「{name}」的指标（引用写指标名或标题，现有：{list}）");
/** 带一句业务说明的版本（labelFor 给了说明时用） */
export const REASON_NO_TYPE_DESC = msg("「{question}」答不了：还没有「{name}」这类数据（{description}）");
export const REASON_NO_METRIC_DESC = msg("「{question}」答不了：还没有「{name}」这个指标（{description}）");

/** 公共本体的指标，场景没引用它用到的公共类型：绑这个场景的 Agent 看不到它 */
export const REASON_CORE_OUT_OF_SCOPE = msg("「{question}」答不了：「{title}」是公共本体的指标，这个场景还没引用它用到的类型（{types}）");

/** 说明只取第一句（。.！!？? 之前），最多 60 字 */
const firstSentence = (s: string | undefined): string => {
  const t = (s ?? "").trim();
  if (!t) return "";
  const one = (/^[^。！？!?\n]*/.exec(t)?.[0] ?? t).replace(/[.;；，,]\s*$/, "").trim();
  return one.length > 60 ? one.slice(0, 59) + "…" : one;
};
/** 指标暂时算不了的三种说法（按 publish.ts metricAvailability 的原因分） */
export const REASON_UNAVAILABLE = {
  measure: msg("「{question}」答不了：「{title}」用到的数据项还没定义"),
  unmapped: msg("「{question}」答不了：「{title}」需要的字段还没和平台数据对上"),
  other: msg("「{question}」答不了：「{title}」的口径还不完整"),
} as const;
export type UnavailableKind = keyof typeof REASON_UNAVAILABLE;

/**
 * 解析基准问题里的引用：先按名字（resolveName），再按标题、同义词（模型常写「达人」而不是 influencer）。返回解析到的名字，解析不了 null。
 */
export function resolveRef(def: OntologyDef, scope: NameScope, ref: string, kind: "type" | "metric"): string | null {
  const r = resolveName(def, scope, ref, kind);
  if (r) return ref;
  const key = ref.trim().toLowerCase();
  if (!key) return null;
  const hit = (title: string | undefined, syn: string[] | undefined) => (title ?? "").trim().toLowerCase() === key || (syn ?? []).some((x) => x.trim().toLowerCase() === key);
  if (kind === "type") {
    const own = (def.types ?? []).find((t) => hit(t.title, t.synonyms));
    if (own) return own.name;
    const core = scope.layer === "scenario" ? (scope.core?.types ?? []).find((t) => (def.uses ?? []).includes(t.name) && hit(t.title, t.synonyms)) : undefined;
    return core?.name ?? null;
  }
  const mine = (def.metrics ?? []).find((m) => !isMetricReuse(m) && hit(m.title, m.synonyms)) as MetricDef | undefined;
  if (mine) return mine.name;
  const core = scope.layer === "scenario" ? ((scope.core?.metrics ?? []).find((m) => !isMetricReuse(m) && hit(m.title, m.synonyms)) as MetricDef | undefined) : undefined;
  return core && resolveName(def, scope, core.name, "metric") ? core.name : null;
}

/** 本体里现有的类型 / 指标（给「引用不对」列出来，最多 8 个） */
const existing = (def: OntologyDef, kind: "type" | "metric"): string => {
  const xs = kind === "type" ? (def.types ?? []).map((t) => `${t.title || t.name}（${t.name}）`) : ((def.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[]).map((m) => `${m.title || m.name}（${m.name}）`);
  return xs.length ? xs.slice(0, 8).join("、") : "—";
};

const metricTitle = (def: OntologyDef, scope: NameScope, layer: string, name: string): string => {
  const list = (layer === scope.layer ? def : scope.core)?.metrics ?? [];
  const m = list.find((x) => !isMetricReuse(x) && x.name === name) as MetricDef | undefined;
  return m?.title || name;
};

/**
 * 逐题检查。availability 按指标全名（本体自己的；场景复用公共本体的指标用公共本体的 availability，调用方合并进来）；
 * kindOf 把不可算的原因（服务端的源文案）对到 REASON_UNAVAILABLE 的三句之一。
 */
export function answerability(
  def: OntologyDef,
  scope: NameScope,
  cases: BenchmarkCase[],
  availability: MetricAvailabilityMap,
  kindOf: (reason: string | undefined) => UnavailableKind = () => "other",
  o: AnswerabilityOptions = {},
): Answerability {
  const missing = (kind: "type" | "metric", name: string, question: string): BenchmarkReason => {
    const l = o.labelFor?.(kind, name);
    // 引用写的不是名字（例如「达人」这种标题、写错的叫法），按标题也找不到：是引用写错了，不是「还没有这类数据」。
    // 写的是合法名字但还没定义的（cac），仍是「还没有这个指标」（回去定义它）
    if (!l && !ONTO_NAME.test(name.includes(".") ? name.slice(name.indexOf(".") + 1) : name)) return { message: kind === "type" ? REASON_BAD_TYPE_REF : REASON_BAD_METRIC_REF, params: { question, name, list: existing(def, kind) } };
    const description = firstSentence(l?.description);
    const params = { question, name: l?.title || name, ...(description ? { description } : {}) };
    return { message: kind === "type" ? (description ? REASON_NO_TYPE_DESC : REASON_NO_TYPE) : description ? REASON_NO_METRIC_DESC : REASON_NO_METRIC, params };
  };
  let visible: Set<string> | null = null;
  const inScope = () => (visible ??= coreMetricsInScope(def, scope.core));
  const out: CaseVerdict[] = [];
  for (const c of cases) {
    const question = c.input.length > 60 ? c.input.slice(0, 59) + "…" : c.input;
    if (c.needsStored) {
      out.push({ caseId: c.id, input: c.input, status: "needs_stored", reasons: [] });
      continue;
    }
    const types = [...new Set(c.ontologyRefs?.types ?? [])];
    const metrics = [...new Set([...(c.ontologyRefs?.metrics ?? []), ...(c.expectedMetrics ?? []).map((m) => m.metric)])];
    if (!types.length && !metrics.length) {
      out.push({ caseId: c.id, input: c.input, status: "unanswerable", reasons: [{ message: REASON_NO_REFS, params: { question } }], step: 8 });
      continue;
    }
    const reasons: BenchmarkReason[] = [];
    let step: number | undefined;
    let storage = false;
    const platforms = new Set<string>();
    for (const t of types) {
      if (resolveRef(def, scope, t, "type")) continue;
      const p = o.platformFor?.("type", t);
      if (p) {
        platforms.add(p);
        continue;
      }
      reasons.push(missing("type", t, question));
      step ??= 4;
    }
    for (const m0 of metrics) {
      const m = resolveRef(def, scope, m0, "metric") ?? m0;
      const r = resolveName(def, scope, m, "metric");
      if (!r) {
        const p = o.platformFor?.("metric", m);
        if (p) {
          platforms.add(p);
          continue;
        }
        reasons.push(missing("metric", m, question));
        step ??= 6;
        continue;
      }
      // 场景用公共本体的指标：要和运行时同一套范围（度量落在 uses 引用的公共类型上，或显式复用），否则绑场景的 Agent 调不到（走查 10 阻断 2）
      if (r.layer === "core" && scope.layer === "scenario" && !inScope().has(r.name)) {
        const need = missingUsesFor(def, scope.core, r.name).map((t) => scope.core?.types.find((x) => x.name === t)?.title || t);
        reasons.push({ message: REASON_CORE_OUT_OF_SCOPE, params: { question, title: metricTitle(def, scope, "core", r.name), types: need.join("、") || "—" } });
        step ??= 4;
        continue;
      }
      const a = availability[r.name];
      if (!a || a.live) continue;
      if (a.needsStorage) {
        storage = true;
        continue;
      }
      reasons.push({ message: REASON_UNAVAILABLE[kindOf(a.reason)], params: { question, title: metricTitle(def, scope, r.layer, r.name) } });
      step ??= 6;
    }
    if (reasons.length) out.push({ caseId: c.id, input: c.input, status: "unanswerable", reasons, ...(step ? { step } : {}) });
    else if (platforms.size) out.push({ caseId: c.id, input: c.input, status: "needs_platform", reasons: [], platforms: [...platforms] });
    else out.push({ caseId: c.id, input: c.input, status: storage ? "needs_stored" : "answerable", reasons: [] });
  }
  const excluded = out.filter((v) => v.status === "needs_stored").length;
  const waiting = out.filter((v) => v.status === "needs_platform");
  const answerable = out.filter((v) => v.status === "answerable").length;
  const denom = out.length - excluded - waiting.length;
  const by = new Map<string, number>();
  for (const v of waiting) for (const p of v.platforms ?? []) by.set(p, (by.get(p) ?? 0) + 1);
  return { rate: denom ? answerable / denom : null, answerable, total: denom, excluded, awaitingPlatform: waiting.length, byPlatform: [...by].map(([platform, n]) => ({ platform, n })), cases: out };
}

/** 百分比文字（整数，例如 75%） */
export const ratePct = (rate: number) => `${Math.round(rate * 100)}%`;
