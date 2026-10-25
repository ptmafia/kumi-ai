/**
 * 变更前后对比（P1 E2，设计 §12.2；计划 §A.8）：草稿和已发布版本各跑一遍受影响的基准题，逐题判「变好 / 退步 / 持平 / 严重退步」。
 * 结果记在草稿的 build.compare（构建元数据，不进 definitionHash）。「全部持平」不拦发布；比较出错只提醒。
 *
 * 纯函数（服务端与界面共用）：
 * - compareChanges：草稿相对已发布的变更里，要比较的那些（必须评审的口径 / 分群 / 动作变更）；没发布过时没有。
 * - affectedCases：受影响的基准题（ontologyRefs 或 expectedAction.action 与改到的名字有交集），最多 COMPARE_CASES_MAX 道（pickDiverse）。
 * - judgeCase / summarize：逐题结论与计数。
 * - compareGate：发布门槛（公共本体：严重退步为 0 且 变好 > 退步；全部持平不拦；没有受影响的题、出错、都没比较成只提醒；还在比较时拦）。
 * - compareLine：「前后对比：3 道变好 · 0 道退步 · 没有严重退步」（三语）。
 */
import { msg, translate, type Locale } from "../i18n/index.ts";
import type { BuildNote } from "./build/profile.ts";
import { issue, type Issue } from "./issues.ts";
import { COMPARE_CASES_MAX, pickDiverse, type BenchmarkCase } from "./answerability.ts";
import { mustReview } from "./classify.ts";
import { diffDefs } from "./diff.ts";
import { sha256Hex } from "./hash.ts";
import { exprCalls, tryParseExpr } from "./expr.ts";
import { metricSignature, referencedMetrics } from "./version.ts";
import { isMetricReuse, type ChangeOp, type Layer, type MetricDef, type OntologyDef } from "./types.ts";

export type CaseSide = {
  status: "done" | "error";
  answerable: boolean;
  expected?: "pass" | "fail";
  /** 有期望值的题：这一边算出了那个指标没有（compute_metric 成功返回过）；没算出来的「错」不是口径的错 */
  computed?: boolean;
  consistency?: number;
  action?: { name: string; object?: string; refused: boolean };
  /** 这一边按口径算出的这道题的指标数字（排好序；没算出来时没有）：两边一样时评判的偏好不算变好 / 退步（走查 12 N8） */
  values?: number[];
  /** 回答里第一处加粗的数字（「**51.5%**」→ "51.5%"）：两边一样时评判的偏好也不算（headlineNumbers） */
  headline?: string;
};
export const HARD_KINDS = ["unanswerable", "wrong_number", "errored", "made_up_number", "wrong_action"] as const;
export type HardKind = (typeof HARD_KINDS)[number];
/** 改前改后各算出的一个数（这道题的指标只有一个数时；percent = 百分比指标，算出来是小数） */
export type CaseNumbers = { before: number; after: number; percent?: true };
export type CaseOutcome = { caseId: string; input: string; outcome: "better" | "worse" | "same" | "hard" | "skipped"; hard?: HardKind; reason: BuildNote; numbers?: CaseNumbers; /** 团队确认答对过的真实问题（T 可信与可控） */ verified?: true };
export type CompareResult = { better: number; worse: number; same: number; hard: number; skipped: number; cases: CaseOutcome[] };
export type CompareStatus = "waiting" | "running" | "done" | "error" | "none";
export type CompareRecord = {
  draftHash: string;
  baseV: number;
  caseIds: string[];
  /** 两次评估任务的 id */
  runs: { draft: string; published: string } | null;
  /** none = 没有受影响的题 */
  status: CompareStatus;
  startAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  result: CompareResult | null;
  error?: BuildNote;
  /** 发起比较的人（评估任务以他的身份跑、记在他名下的评估费用里） */
  by?: string;
  /** 比较时受影响的题（题目、期望值）的指纹：基准题改了（例如更新期望值）结果就过期（走查 12 N8） */
  casesHash?: string;
};
/** 草稿改动后等多久再开始比较 */
export const COMPARE_DEBOUNCE_MS = 60_000;
/** 回答里标了指标名的数字与按口径算出的一致比例的门槛（同 metric_consistency 的默认门槛） */
export const CONSISTENCY_GATE = 0.9;

// ── 要比较的变更与受影响的题 ──

/**
 * 草稿相对已发布的变更里，要比较变更前后的（必须评审的口径 / 分群 / 动作变更）。没发布过时没有改前，返回空。
 * 指标只改了标题、说明、同义词、格式（口径签名没变）不算：答案不会因此变。
 */
export function compareChanges(published: OntologyDef | null, draft: OntologyDef | null): ChangeOp[] {
  if (!published || !draft) return [];
  return diffDefs(published, draft).filter(
    (c) => (c.group === "metric" || c.group === "action") && mustReview(c) && !(c.kind === "metric" && c.op === "update" && metricSignature(published, c.name) === metricSignature(draft, c.name)),
  );
}

/** 分群条件里 metric() / daysInRow() 用到的指标 */
function segmentMetrics(where: string): string[] {
  const p = tryParseExpr(where);
  if (!("expr" in p)) return [];
  const calls = exprCalls(p.expr);
  return [...calls.metrics.map((m) => m.name), ...calls.daysInRow.map((m) => m.name)];
}

const tail = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const metricDefs = (d: OntologyDef | null | undefined) => (d?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[];

/** 一组变更改到的指标、类型、动作的名字（度量带出用它的指标，分群带出条件里用到的指标） */
function touched(diff: ChangeOp[], defs?: { before?: OntologyDef | null; after?: OntologyDef | null }): { metrics: Set<string>; types: Set<string>; actions: Set<string> } {
  const metrics = new Set<string>();
  const types = new Set<string>();
  const actions = new Set<string>();
  const both = [defs?.before, defs?.after];
  for (const c of diff) {
    if (c.kind === "metric") metrics.add(c.name);
    else if (c.kind === "measure") {
      for (const d of both) for (const m of metricDefs(d)) if ([m.measure, m.numerator, m.denominator].includes(c.name)) metrics.add(m.name);
    } else if (c.kind === "segment") {
      metrics.add(c.name);
      const wheres = [(c.value as { where?: string } | undefined)?.where, (c.before as { where?: string } | undefined)?.where, ...both.map((d) => d?.segments?.find((s) => s.name === c.name)?.where)];
      for (const w of wheres) if (typeof w === "string") for (const m of segmentMetrics(w)) metrics.add(tail(m));
    } else if (c.kind === "action") actions.add(c.name);
    else if (c.kind === "type" || c.kind === "uses") types.add(c.name);
    else if ((c.kind === "property" || c.kind === "extension" || c.kind === "source") && c.type) types.add(c.type);
  }
  // 派生指标引用了改到的指标：一起算受影响
  for (const d of both)
    for (const m of metricDefs(d)) if (m.type === "derived" && m.expr && referencedMetrics(m.expr, d!).some((x) => metrics.has(x))) metrics.add(m.name);
  return { metrics, types, actions };
}

/**
 * 受影响的基准题：题的 ontologyRefs（指标、类型）或 expectedAction.action 与改到的名字有交集。
 * 「同意存储后可答」的题不跑；超过 COMPARE_CASES_MAX 时按话题轮流挑（pickDiverse）。defs 给了才能把度量、分群带到指标上。
 */
export function affectedCases<T extends BenchmarkCase>(diff: ChangeOp[], cases: T[], defs?: { before?: OntologyDef | null; after?: OntologyDef | null }): T[] {
  const t = touched(diff, defs);
  const hit = cases.filter((c) => {
    if (c.needsStored) return false;
    if ((c.ontologyRefs?.metrics ?? []).some((m) => t.metrics.has(tail(m)))) return true;
    if ((c.ontologyRefs?.types ?? []).some((x) => t.types.has(tail(x)))) return true;
    return !!c.expectedAction && t.actions.has(tail(c.expectedAction.action));
  });
  return pickDiverse(hit, COMPARE_CASES_MAX);
}

// ── 逐题结论 ──

export const CASE_REASON = {
  unanswerable: msg("改了以后答不了了"),
  wrong_number: msg("改了以后算出的数和期望值对不上了"),
  errored: msg("改了以后回答出错或超时"),
  made_up_number: msg("改了以后回答里的数字不是按口径算出来的"),
  wrong_action: msg("改了以后准备的动作不对（换了动作、换了对象，或绕过了前置条件）"),
  betterExpected: msg("改了以后答对了"),
  betterAnswerable: msg("改了以后能回答了"),
  betterErrored: msg("改前回答出错，改后答出来了"),
  betterJudge: msg("评判认为改后的回答更好"),
  worseJudge: msg("评判认为改前的回答更好"),
  sameExpected: msg("变更前后对错一样"),
  sameJudge: msg("变更前后的回答差不多"),
  sameUnanswerable: msg("变更前后都答不了"),
  sameNumbers: msg("变更前后算出的数一样（回答写法不同不算变好变坏）"),
  skippedErrored: msg("没比较：变更前后都出错了"),
  skippedNoJudge: msg("没比较：这道题没有期望值，也没有可用的评判模型"),
  skippedNotComputed: msg("没比较：变更前后都没算出这个指标（工具出错或没有调用）"),
} as const;

const sameAction = (a: NonNullable<CaseSide["action"]>, b: NonNullable<CaseSide["action"]>) => tail(a.name) === tail(b.name) && (a.object ?? "") === (b.object ?? "");

/** 一道题的结论（严重退步优先；有期望值的按对错比，没有的按匿名 A/B 裁判） */
export function judgeCase(c: { id: string; input: string; draft: CaseSide; published: CaseSide; pairwise?: "draft" | "published" | "tie" | null }): CaseOutcome {
  const base = { caseId: c.id, input: c.input };
  const { draft: d, published: p } = c;
  const out = (outcome: CaseOutcome["outcome"], message: string, hard?: HardKind): CaseOutcome => ({ ...base, outcome, ...(hard ? { hard } : {}), reason: { message } });
  const hard = (k: HardKind) => out("hard", CASE_REASON[k], k);
  if (d.status === "error" && p.status === "error") return out("skipped", CASE_REASON.skippedErrored);
  if (p.answerable && !d.answerable) return hard("unanswerable");
  if (d.status === "error") return hard("errored");
  const actionCase = !!(d.action || p.action);
  if (p.expected === "pass" && d.expected === "fail") return hard(actionCase ? "wrong_action" : "wrong_number");
  if (p.expected === undefined && d.action && p.action && (!sameAction(d.action, p.action) || (p.action.refused && !d.action.refused))) return hard("wrong_action");
  if (d.consistency !== undefined && d.consistency < CONSISTENCY_GATE && (p.consistency ?? 0) >= CONSISTENCY_GATE) return hard("made_up_number");
  if (p.status === "error") return out("better", CASE_REASON.betterErrored);
  if (d.answerable && !p.answerable) return out("better", CASE_REASON.betterAnswerable);
  if (!d.answerable && !p.answerable) return out("same", CASE_REASON.sameUnanswerable);
  // 两边都「错」、但谁都没算出这个指标（走查 11 严重 6：评估里工具一直报错，判成「对错一样」，退步没抓到）
  if (d.expected === "fail" && p.expected === "fail" && d.computed === false && p.computed === false) return out("skipped", CASE_REASON.skippedNotComputed);
  if (d.expected && p.expected) return d.expected === "pass" && p.expected === "fail" ? out("better", CASE_REASON.betterExpected) : out("same", CASE_REASON.sameExpected);
  // 评判偏向一边，但两边按口径算出的数一模一样：口径改动没影响这道题，偏好只是回答写法的差别（走查 12 N8：金卡那题标「变好」是噪声）
  if ((c.pairwise === "draft" || c.pairwise === "published") && (sameValues(d.values, p.values) || (!!d.headline && d.headline === p.headline))) return out("same", CASE_REASON.sameNumbers);
  if (c.pairwise === "draft") return out("better", CASE_REASON.betterJudge);
  if (c.pairwise === "published") return out("worse", CASE_REASON.worseJudge);
  if (c.pairwise === "tie") return out("same", CASE_REASON.sameJudge);
  return out("skipped", CASE_REASON.skippedNoJudge);
}

/** 回答里第一处带数字的加粗（**…**）里的数字，去掉千分位，用「|」连起来；没有时 undefined */
export function headlineNumbers(answer: string): string | undefined {
  for (const m of answer.matchAll(/\*\*([^*]+)\*\*/g)) {
    const nums = [...m[1]!.matchAll(/-?\d[\d,]*(?:\.\d+)?%?/g)].map((x) => x[0].replace(/,/g, ""));
    if (nums.length) return nums.join("|");
  }
  return undefined;
}

/** 两边算出的数一样（都有、个数相同、逐个相对误差 < 1e-9） */
function sameValues(a: number[] | undefined, b: number[] | undefined): boolean {
  if (!a?.length || !b?.length || a.length !== b.length) return false;
  const x = [...a].sort((m, n) => m - n);
  const y = [...b].sort((m, n) => m - n);
  return x.every((v, i) => Math.abs(v - y[i]!) <= 1e-9 * Math.max(1, Math.abs(v), Math.abs(y[i]!)));
}

export function summarize(cases: CaseOutcome[]): CompareResult {
  const n = (o: CaseOutcome["outcome"]) => cases.filter((c) => c.outcome === o).length;
  return { better: n("better"), worse: n("worse"), same: n("same"), hard: n("hard"), skipped: n("skipped"), cases };
}

// ── 发布门槛 ──

export const GATE_PENDING_BLOCK = msg("正在做前后对比，比较完才能发布（通常几分钟）");
export const GATE_PENDING_WARN = msg("正在做前后对比，可以照样发布");
export const GATE_HARD_BLOCK = msg("改了以后有 {n} 道题答错了：「{questions}」。下一步：让助手看看");
export const GATE_HARD_WARN = msg("改了以后有 {n} 道题答错了：「{questions}」。可以照样发布，但建议让助手看看");
export const GATE_WORSE_BLOCK = msg("前后对比：{better} 道变好、{worse} 道退步，变好的要比退步的多才能发布。下一步：让助手看看退步的题：「{questions}」");
export const GATE_WORSE_WARN = msg("前后对比：{better} 道变好、{worse} 道退步。可以照样发布，但建议让助手看看退步的题：「{questions}」");
export const GATE_NONE = msg("没有基准题用到这次改动的指标或动作，建议让助手补一道");
export const GATE_ERROR = msg("变更前后这次没比较成，可以照样发布");
export const GATE_SKIPPED = msg("变更前后没有能比较的题：没有期望值的题要有可用的评判模型才能比较");

/** 题目（用户内容）用「 / 」连起来，引号写在文案里（跟着语言走） */
const quoteList = (xs: string[], max = 3) => xs.slice(0, max).join(" / ") + (xs.length > max ? " …" : "");

/**
 * 发布门槛（只读记录，不调网络）：needed = 草稿里有要比较的变更。r 为 null 或还在等 / 在跑 = 还在比较。
 * 公共本体拦（block）：还在比较；有严重退步；有比较的题但变好 ≤ 退步且不是全部持平。其余只提醒；场景一律只提醒。
 */
export function compareGate(r: CompareRecord | null, o: { layer: Layer; needed: boolean }): { block: boolean; issue: Issue | null } {
  if (!o.needed) return { block: false, issue: null };
  const core = o.layer === "core";
  const sev = core ? "error" : "warn";
  if (!r || r.status === "waiting" || r.status === "running") return { block: core, issue: issue("compare_pending", "compare", core ? GATE_PENDING_BLOCK : GATE_PENDING_WARN, undefined, sev) };
  if (r.status === "none") return { block: false, issue: issue("compare_none", "compare", GATE_NONE, undefined, "warn") };
  if (r.status === "error" || !r.result) return { block: false, issue: issue("compare_error", "compare", GATE_ERROR, undefined, "warn") };
  const x = r.result;
  if (x.hard > 0) {
    const questions = quoteList(x.cases.filter((c) => c.outcome === "hard").map((c) => c.input));
    return { block: core, issue: issue("compare_hard", "compare", core ? GATE_HARD_BLOCK : GATE_HARD_WARN, { n: x.hard, questions }, sev) };
  }
  if (x.better + x.worse + x.same === 0) return { block: false, issue: issue("compare_skipped", "compare", GATE_SKIPPED, undefined, "warn") };
  // 全部持平（变好、退步都是 0）不拦：口径改动常常不影响现有题，拦下只会逼人去凑题（设计 §12.2 细化）
  if (x.better === 0 && x.worse === 0) return { block: false, issue: null };
  if (x.better <= x.worse) {
    const questions = quoteList(x.cases.filter((c) => c.outcome === "worse").map((c) => c.input));
    return { block: core, issue: issue("compare_worse", "compare", core ? GATE_WORSE_BLOCK : GATE_WORSE_WARN, { better: x.better, worse: x.worse, questions }, sev) };
  }
  return { block: false, issue: null };
}

// ── 一行结果 ──

export const LINE = {
  pending: msg("前后对比：正在比较…"),
  none: msg("前后对比：没有基准题用到这次改动"),
  error: msg("前后对比：这次没比较成"),
  unchanged: msg("前后对比：答案没变化"),
  clean: msg("前后对比：{better} 道变好 · {worse} 道退步 · 没有严重退步"),
  hard: msg("前后对比：{better} 道变好 · {worse} 道退步 · {hard} 道严重退步"),
  skipped: msg("{line} · {n} 道没比较"),
  verified: msg("{line}（含 {n} 道答案核对过的真实问题）"),
  verifiedOne: msg("{line}（含 1 道答案核对过的真实问题）"),
} as const;

/** 评审卡、发布对话框、检查卡共用的一行；没有记录时空串 */
export function compareLine(r: CompareRecord | null, locale: Locale): string {
  if (!r) return "";
  if (r.status === "waiting" || r.status === "running") return translate(locale, LINE.pending);
  if (r.status === "none") return translate(locale, LINE.none);
  if (r.status === "error" || !r.result) return translate(locale, LINE.error);
  const x = r.result;
  const head = x.hard === 0 && x.better === 0 && x.worse === 0 && x.same > 0 ? translate(locale, LINE.unchanged) : translate(locale, x.hard ? LINE.hard : LINE.clean, { better: x.better, worse: x.worse, hard: x.hard });
  const line = x.skipped ? translate(locale, LINE.skipped, { line: head, n: x.skipped }) : head;
  // 团队确认答对过的题（比较了的）：写明其中几道——这几道变了最值得看
  const verified = x.cases.filter((c) => c.verified && c.outcome !== "skipped").length;
  if (!verified) return line;
  return verified === 1 ? translate(locale, LINE.verifiedOne, { line }) : translate(locale, LINE.verified, { line, n: verified });
}

/** GET /ontology/:id/compare 的结果（评审卡、发布对话框、检查卡用） */
export type CompareView = {
  /** 草稿里有要比较的变更 */
  needed: boolean;
  /** 记录对得上当前草稿 */
  fresh: boolean;
  status: CompareStatus | null;
  /** 「前后对比：3 道变好 · 0 道退步 · 没有严重退步」（按请求语言；不需要比较时空） */
  line: string;
  /** 有严重退步或退步不少于变好（界面用危险色） */
  bad: boolean;
  /** 还要大约几分钟（等待或在跑时） */
  etaMinutes: number | null;
  /** 逐题：题目、结论、原因（按请求语言） */
  cases: { caseId: string; input: string; outcome: CaseOutcome["outcome"]; reason: string; numbers?: CaseNumbers; verified?: true }[];
};

/**
 * 这条记录对不对得上当前草稿与已发布版本（对不上就是过期了，要重新比较）。
 * casesHash 只管已经比较完的结果（done）：结论是按旧的题和期望值判的，题变了就过期（走查 12 N8）；
 * 没有受影响的题（none）、出错、还在等 / 在跑的不因为题变了作废——否则「从零搭建」时先存口径、后存基准题就会被拦在 compare_pending。
 */
export const compareFresh = (r: CompareRecord | null | undefined, o: { draftHash: string; v: number; casesHash?: string }): boolean =>
  !!r && r.draftHash === o.draftHash && r.baseV === o.v && (o.casesHash === undefined || r.status !== "done" || r.casesHash === o.casesHash);

/** 受影响的题的指纹（题号、题目、期望值、期望动作、用到的指标与类型）：基准题或期望值改了就变（走查 12 N8） */
export function casesFingerprint(cases: BenchmarkCase[]): string {
  const rows = [...cases]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((c) => [c.id, c.input, c.expectedMetrics ?? null, c.expectedAction ?? null, c.ontologyRefs ?? null, !!c.needsStored]);
  return sha256Hex(JSON.stringify(rows)).slice(0, 16);
}

/** 草稿 build 里的比较记录（没有或形状不对时 null） */
export function compareRecordOf(build: unknown): CompareRecord | null {
  const r = (build as { compare?: unknown } | null | undefined)?.compare as CompareRecord | undefined;
  return r && typeof r === "object" && typeof r.status === "string" && typeof r.draftHash === "string" ? r : null;
}
