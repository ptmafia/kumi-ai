/**
 * 改前改后对比（本体 P1 E2，设计 §12.2；计划 E2）：口径、分群或动作改动进草稿后，后台自动比较草稿与已发布版回答受影响基准题的差别。
 *
 * - scheduleCompare(ctx, ref, { now? })：草稿相对已发布有要比较的变更（shared/ontology/compare.ts compareChanges）时，
 *   在草稿 build.compare 记一条 waiting（startAt = 现在 + 60 秒，期间再改就重新计时），并把定时任务 ontology_compare（键 = 本体 id）挪到 startAt；
 *   没有受影响的题记 none；已经在跑就不动（跑完发现草稿变了会再来一次）；结果对得上当前草稿就不重来。now = 现在就开始（发布对话框发现过期时）。
 * - 定时任务（server/engine/scheduler.ts registerJobKind）：
 *     waiting 到点 → 以发起人身份跑两次 runBenchmark（草稿 / 已发布，同一组 caseIds、同一个构建助手 Agent）→ running；
 *     running → 每 15 秒看两个评估任务结束没有，最长 20 分钟算失败；都结束 → 草稿在此期间变了就作废重排，否则逐题判定写 done，审计 ontology.compare。
 *     逐题：评估结果的分数（期望数值 / 期望动作、指标口径一致）、可答性、记录模式的动作；没有期望值的题用匿名 A/B 裁判（server/evals/pairwise.ts）。
 * - 发布检查 compareCheck：只读数据库（事务里不调网络）。需要比较而记录对不上当前草稿或还在跑 → compare_pending；其余按 compareGate。
 *   要比较但没有受影响的题、或没有可用的评判模型（评估跑不起来）：只提醒，不拦。
 * - 接口 GET / POST /api/ontology/:id/compare（POST = 现在开始）。
 * 调用点：自动应用把变更写进草稿后（auto-apply.ts）、保存变更集后（change-set.ts，覆盖构建助手与 Agent 的提交）、PUT 草稿（routes.ts）。
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { EvalResults, EvalRuns, ScheduledJobs, type EvalResultRow } from "../db/entities.ts";
import { audit, authorize, requireInteractive, transaction, type Context } from "../store";
import { getAsset } from "../assets/repo";
import { requestLocale } from "../locale";
import { log } from "../log";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { noteText, type BuildNote } from "../../shared/ontology/build/profile.ts";
import {
  affectedCases,
  compareChanges,
  compareFresh,
  compareGate,
  compareLine,
  compareRecordOf,
  COMPARE_DEBOUNCE_MS,
  judgeCase,
  summarize,
  type CaseOutcome,
  type CaseSide,
  type CompareRecord,
} from "../../shared/ontology/compare.ts";
import type { BenchmarkCase } from "../../shared/ontology/answerability.ts";
import type { ObservedAction } from "../../shared/eval-ui.ts";
import { emptyDef, type OntologyDef } from "../../shared/ontology/types.ts";
import type { NameScope } from "../../shared/ontology/names.ts";
import { ensureJob, registerJobKind, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { coreRow, getOntology, lockOntology, ontologyData, publishedOf, resolveOntologyId, writeOntology } from "./defs.ts";
import { casesOf, checkAnswerability, runBenchmark } from "./benchmark.ts";
import { registerPublishCheck, type PublishCheckInput } from "./publish.ts";

export const COMPARE_JOB = "ontology_compare";
/** 跑的时候多久看一次两个评估任务 */
export const COMPARE_POLL_MS = 15_000;
/** 两个评估任务最长等多久，超过算失败（只提醒） */
export const COMPARE_MAX_MS = 20 * 60_000;

export const ERR_START = msg("评估没跑起来：{reason}");
export const ERR_TIMEOUT = msg("超过 20 分钟还没比较完");
export const ERR_RUNS = msg("评估任务被取消或删除了");
export const ERR_ACTOR = msg("发起比较的人已经不能编辑这个本体");

type State = { id: string; name: string; layer: "core" | "scenario"; slug: string; v: number; draftHash: string; draft: OntologyDef; published: OntologyDef | null; setId: string | null; core: OntologyDef | null };

const sysOf = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

async function stateOf(sys: Context, id: string): Promise<State> {
  const a = await getAsset(sys, id, { kinds: ["ontology"] });
  const d = ontologyData(a);
  const core = d.layer === "scenario" ? await coreRow(sys).then((r) => (r && !r.deletedAt ? publishedOf(r.id) : null)) : null;
  return { id: a.id, name: a.name, layer: d.layer, slug: d.slug, v: d.v, draftHash: d.draftHash, draft: d.draft ?? emptyDef(), published: d.published, setId: d.settings?.benchmarkSetId ?? null, core };
}

/** 改 build.compare（加锁、在事务里）：fn 拿当前记录与草稿哈希，返回新记录（undefined = 不改） */
async function writeRecord(sys: Context, id: string, fn: (cur: CompareRecord | null, s: { draftHash: string; v: number }) => CompareRecord | undefined): Promise<CompareRecord | null> {
  return transaction(async () => {
    await lockOntology(sys, id);
    const a = await getAsset(sys, id, { kinds: ["ontology"] });
    const d = ontologyData(a);
    const draft = d.draft ?? emptyDef();
    const cur = compareRecordOf(draft.build);
    const next = fn(cur, { draftHash: d.draftHash, v: d.v });
    if (next === undefined) return cur;
    await writeOntology(sys, a, { draft: { ...draft, build: { ...((draft.build as Record<string, unknown>) ?? {}), compare: next } } }, "view");
    return next;
  });
}

/** 把定时任务挪到 at（空闲时直接改；在跑时由处理函数按最新记录决定下一次） */
async function moveJob(workspaceId: string, id: string, at: number): Promise<void> {
  await ensureJob(workspaceId, COMPARE_JOB, id, at);
  await repo(ScheduledJobs).update({ workspaceId, kind: COMPARE_JOB, key: id, status: "idle" }, { nextRunAt: at });
}

/** 受影响的基准题（草稿相对已发布的要比较的变更）；没有基准问题评估集时空 */
async function affectedOf(sys: Context, s: State): Promise<BenchmarkCase[]> {
  const changes = compareChanges(s.published, s.draft);
  if (!changes.length) return [];
  const cases = (await casesOf(sys, s.setId)) ?? [];
  return affectedCases(changes, cases, { before: s.published, after: s.draft });
}

/**
 * 排一次比较（见文件头）。返回当前记录（不需要比较时 null）。
 * 调用方是刚改了草稿的人（或打开发布对话框的人）：评估任务以他的身份跑、记在他名下。
 */
export async function scheduleCompare(ctx: Context, ref: string, o: { now?: boolean; /** 定时任务内部：在跑的那次已经作废，直接换成新的 */ replaceRunning?: boolean } = {}): Promise<CompareRecord | null> {
  const sys = sysOf(ctx.workspaceId);
  const id = await resolveOntologyId(ctx, ref);
  const s = await stateOf(sys, id);
  if (!compareChanges(s.published, s.draft).length) return null;
  const affected = await affectedOf(sys, s);
  const t = schedulerNow();
  let startAt: number | null = null;
  const rec = await writeRecord(sys, id, (cur, h) => {
    // 已经在跑：不动（跑完发现草稿变了会再来一次）
    if (cur?.status === "running" && !o.replaceRunning) return undefined;
    const fresh = compareFresh(cur, h);
    if (fresh && cur!.status !== "waiting") return undefined;
    const base = { draftHash: h.draftHash, baseV: h.v, caseIds: affected.map((c) => c.id), runs: null, startedAt: null, by: ctx.userId };
    if (!affected.length) return { ...base, status: "none", startAt: t, finishedAt: t, result: null };
    startAt = o.now ? t : t + COMPARE_DEBOUNCE_MS;
    return { ...base, status: "waiting", startAt, finishedAt: null, result: null };
  });
  if (rec?.status === "waiting") await moveJob(ctx.workspaceId, id, startAt ?? rec.startAt);
  else if (rec?.status === "running") await ensureJob(ctx.workspaceId, COMPARE_JOB, id, t + COMPARE_POLL_MS);
  else if (rec?.status === "none") await removeJob(ctx.workspaceId, COMPARE_JOB, id);
  return rec;
}

/** 改了草稿之后调：出错不影响保存（只记日志） */
export async function scheduleCompareQuietly(ctx: Context, ref: string): Promise<void> {
  try {
    await scheduleCompare(ctx, ref);
  } catch (e) {
    log.warn("改前改后排期失败", { err: e });
  }
}

// ── 定时任务 ──

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
type Score = { id: string; key: string; score?: number; success?: boolean; skipped?: string[]; error?: string };

/** 评估结果行 → 一边的情况 */
function sideOf(row: EvalResultRow | undefined, c: BenchmarkCase, answerable: boolean): CaseSide & { answer: string; evidence: string } {
  if (!row) return { status: "error", answerable, answer: "", evidence: "" };
  const scores = parse<Score[]>(row.scores, []);
  // 评判出错（评判模型不可用）不是回答出错：回答还在
  const done = row.status === "done" || (row.status === "error" && !!row.actualOutput && row.error === "评判出错");
  const score = (key: string) => scores.find((m) => m.key === key && !m.skipped && !m.error);
  const exp = c.expectedAction ? score("expected_action") : c.expectedMetrics?.length ? score("expected_metrics") : undefined;
  const mc = score("metric_consistency");
  const ui = parse<{ actions?: ObservedAction[] } | null>(row.uiStats, null);
  const want = c.expectedAction ? c.expectedAction.action.slice(c.expectedAction.action.lastIndexOf(".") + 1) : null;
  const act = (ui?.actions ?? []).find((a) => !want || a.name.slice(a.name.lastIndexOf(".") + 1) === want) ?? ui?.actions?.[0];
  const data = parse<{ retrievalContext?: string[] }>(row.data, {});
  return {
    status: done ? "done" : "error",
    answerable,
    ...(exp && typeof exp.success === "boolean" ? { expected: exp.success ? "pass" : "fail" } : {}),
    ...(mc && typeof mc.score === "number" ? { consistency: mc.score } : {}),
    ...(act ? { action: { name: act.name, ...(act.object ? { object: act.object } : {}), refused: act.refused } } : {}),
    answer: row.actualOutput ?? "",
    evidence: (data.retrievalContext ?? []).join("\n---\n").slice(0, 3000),
  };
}

/** 一道题在一份定义下能不能答：写了要用什么的按可答性；只写了期望动作的看动作在不在 */
function answerableIn(def: OntologyDef | null, scope: NameScope, c: BenchmarkCase): boolean {
  if (!def) return false;
  const refs = (c.ontologyRefs?.types.length ?? 0) + (c.ontologyRefs?.metrics.length ?? 0);
  if (!refs && c.expectedAction) {
    const want = c.expectedAction.action.slice(c.expectedAction.action.lastIndexOf(".") + 1);
    return (def.actions ?? []).some((a) => a.name === want);
  }
  return checkAnswerability(def, scope, [c]).cases[0]?.status !== "unanswerable";
}

/** A / B 的顺序：hash(caseId + draftHash) 的第一位（裁判看不出哪个是草稿） */
const draftIsA = (caseId: string, draftHash: string) => (createHash("sha256").update(caseId + draftHash).digest()[0]! & 1) === 0;

async function finish(sys: Context, s: State, rec: CompareRecord): Promise<{ outcomes: CaseOutcome[] }> {
  const rows = await repo(EvalResults).find({ where: { workspaceId: sys.workspaceId, evalRunId: In([rec.runs!.draft, rec.runs!.published]) } });
  const by = (run: string) => new Map(rows.filter((r) => r.evalRunId === run && r.caseId).map((r) => [r.caseId!, r]));
  const draftRows = by(rec.runs!.draft);
  const pubRows = by(rec.runs!.published);
  const cases = ((await casesOf(sys, s.setId)) ?? []).filter((c) => rec.caseIds.includes(c.id));
  const scope = (core: OntologyDef | null): NameScope => ({ layer: s.layer, slug: s.slug, core });
  const user = rec.by ? await authorize(rec.by, sys.workspaceId).catch(() => null) : null;
  const { judgeCompleter } = await import("../evals/service.ts");
  const complete = user ? await judgeCompleter(user) : null;
  const { pairwiseJudge } = await import("../evals/pairwise.ts");
  const outcomes: CaseOutcome[] = [];
  for (const c of cases) {
    const d = sideOf(draftRows.get(c.id), c, answerableIn(s.draft, scope(s.core), c));
    const p = sideOf(pubRows.get(c.id), c, answerableIn(s.published, scope(s.core), c));
    let pairwise: "draft" | "published" | "tie" | null = null;
    if (d.expected === undefined && p.expected === undefined && d.status === "done" && p.status === "done" && complete) {
      try {
        const aIsDraft = draftIsA(c.id, rec.draftHash);
        const v = await pairwiseJudge(complete, { input: c.input, a: aIsDraft ? d : p, b: aIsDraft ? p : d });
        pairwise = v === "tie" ? "tie" : (v === "a") === aIsDraft ? "draft" : "published";
      } catch (e) {
        log.warn("改前改后裁判出错", { err: e });
      }
    }
    outcomes.push(judgeCase({ id: c.id, input: c.input, draft: d, published: p, pairwise }));
  }
  return { outcomes };
}

/** 按新草稿重排（发起人不变）；排不了（人不在了）就记错 */
async function reschedule(sys: Context, id: string, rec: CompareRecord): Promise<void> {
  const user = rec.by ? await authorize(rec.by, sys.workspaceId).catch(() => null) : null;
  const ok = user ? await scheduleCompare(user, id, { replaceRunning: true }).then(() => true, () => false) : false;
  if (!ok) await writeRecord(sys, id, (cur) => (cur && (cur.status === "running" || cur.status === "waiting") ? { ...cur, status: "error", finishedAt: schedulerNow(), error: errorNote(ERR_ACTOR) } : undefined));
}

const errorNote = (message: string, params?: Record<string, string | number>): BuildNote => (params ? { message, params } : { message });

async function handle(sys: Context, id: string, now: number): Promise<void> {
  let s: State;
  try {
    s = await stateOf(sys, id);
  } catch {
    return; // 本体已经删了
  }
  const rec = compareRecordOf(s.draft.build);
  if (!rec) return;
  const fresh = compareFresh(rec, { draftHash: s.draftHash, v: s.v });
  if (rec.status === "waiting") {
    if (rec.startAt > now) return;
    if (!fresh) {
      // 草稿在等待期间又变了（排期没跟上）：按新草稿重排
      await reschedule(sys, id, rec);
      return;
    }
    const user = rec.by ? await authorize(rec.by, sys.workspaceId).catch(() => null) : null;
    const fail = (note: BuildNote) =>
      writeRecord(sys, id, (cur) => (cur && cur.draftHash === rec.draftHash && cur.status === "waiting" ? { ...cur, status: "error", finishedAt: now, error: note } : undefined));
    if (!user) return void (await fail(errorNote(ERR_ACTOR)));
    let runs: { draft: string; published: string };
    try {
      const draft = await runBenchmark(user, id, { draft: true, caseIds: rec.caseIds });
      const published = await runBenchmark(user, id, { draft: false, caseIds: rec.caseIds });
      runs = { draft: draft.evalRunId, published: published.evalRunId };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      await fail(errorNote(ERR_START, { reason }));
      await audit(user, "ontology.compare", id, { name: s.name, status: "error", reason });
      return;
    }
    await writeRecord(sys, id, (cur) => ({ ...(cur ?? rec), draftHash: rec.draftHash, baseV: rec.baseV, caseIds: rec.caseIds, by: rec.by, status: "running", runs, startedAt: now, finishedAt: null, result: null }));
    return;
  }
  if (rec.status !== "running" || !rec.runs) return;
  const runs = await repo(EvalRuns).find({ where: { workspaceId: sys.workspaceId, id: In([rec.runs.draft, rec.runs.published]) }, select: { id: true, status: true } });
  const done = runs.length === 2 && runs.every((r) => r.status !== "running");
  if (!done) {
    if (runs.length < 2 || now - (rec.startedAt ?? now) > COMPARE_MAX_MS) {
      const { cancelEvalRun } = await import("../evals/service.ts");
      const user = rec.by ? await authorize(rec.by, sys.workspaceId).catch(() => null) : null;
      if (user) for (const r of runs) if (r.status === "running") await cancelEvalRun(user, r.id).catch(() => undefined);
      await writeRecord(sys, id, (cur) => (cur?.status === "running" ? { ...cur, status: "error", finishedAt: now, error: errorNote(runs.length < 2 ? ERR_RUNS : ERR_TIMEOUT) } : undefined));
    }
    return;
  }
  if (!fresh) {
    // 跑的过程中草稿又变了：结果作废，按新草稿再来一次
    await reschedule(sys, id, rec);
    return;
  }
  const { outcomes } = await finish(sys, s, rec);
  const result = summarize(outcomes);
  await writeRecord(sys, id, (cur) => (cur?.status === "running" && cur.draftHash === rec.draftHash ? { ...cur, status: "done", finishedAt: now, result } : undefined));
  await audit({ ...sys, userId: rec.by ?? "system" }, "ontology.compare", id, {
    name: s.name,
    status: "done",
    better: result.better,
    worse: result.worse,
    same: result.same,
    hard: result.hard,
    skipped: result.skipped,
    runs: rec.runs,
  });
}

registerJobKind(COMPARE_JOB, {
  timeoutMs: 10 * 60_000,
  async handler(sys, job, o) {
    await handle(sys, job.key, o.now);
    // 下一次按最新的记录定（处理期间别人可能又排了一次）
    const s = await stateOf(sys, job.key).catch(() => null);
    const rec = s ? compareRecordOf(s.draft.build) : null;
    if (rec?.status === "waiting") return { nextRunAt: Math.max(rec.startAt, o.now + 1000) };
    if (rec?.status === "running") return { nextRunAt: o.now + COMPARE_POLL_MS };
    return { nextRunAt: null };
  },
});

// ── 读 ──

export type CompareView = {
  /** 草稿里有要比较的变更 */
  needed: boolean;
  /** 记录对得上当前草稿 */
  fresh: boolean;
  status: CompareRecord["status"] | null;
  /** 「改前改后：3 道变好 · 0 道退步 · 没有硬伤」（按请求语言；没有记录时空） */
  line: string;
  /** 有硬伤或退步（界面用危险色） */
  bad: boolean;
  /** 还要大约几分钟（等待或在跑时） */
  etaMinutes: number | null;
  /** 逐题：题目、结论、原因（按请求语言） */
  cases: { caseId: string; input: string; outcome: CaseOutcome["outcome"]; reason: string }[];
};

/**
 * 当前有效的记录：对得上当前草稿的那条；对不上（还没排上或过期）时，没有受影响的题算 none，没有可用的评判模型（评估跑不起来）算 error，
 * 否则 null（= 还在比较）。只读数据库。
 */
async function effectiveRecord(ctx: Context, s: State): Promise<CompareRecord | null> {
  const rec = compareRecordOf(s.draft.build);
  if (compareFresh(rec, { draftHash: s.draftHash, v: s.v })) return rec;
  const stub = (status: "none" | "error"): CompareRecord => ({ draftHash: s.draftHash, baseV: s.v, caseIds: [], runs: null, status, startAt: 0, startedAt: null, finishedAt: null, result: null });
  if (!(await affectedOf(sysOf(ctx.workspaceId), s)).length) return stub("none");
  const { evalStatus } = await import("../evals/service.ts");
  const st = await evalStatus({ ...ctx, trusted: true }).catch(() => null);
  return st?.available ? null : stub("error");
}

export function compareView(r: CompareRecord | null, o: { needed: boolean; fresh: boolean; locale: Locale; now?: number }): CompareView {
  const fresh = o.fresh;
  const now = o.now ?? schedulerNow();
  const n = r?.caseIds.length ?? 0;
  // 粗估：每道题两边各答一次，评估运行器并发 4；开始前还要等到 startAt
  const work = Math.max(1, Math.ceil((n * 2) / 4));
  const eta = !r ? null : r.status === "waiting" ? Math.ceil(Math.max(0, r.startAt - now) / 60_000) + work : r.status === "running" ? Math.max(1, work - Math.floor((now - (r.startedAt ?? now)) / 60_000)) : null;
  return {
    needed: o.needed,
    fresh,
    status: r?.status ?? null,
    line: o.needed ? compareLine(r ?? ({ status: "waiting" } as CompareRecord), o.locale) : "",
    bad: !!r?.result && (r.result.hard > 0 || (r.result.worse >= r.result.better && r.result.worse > 0)),
    etaMinutes: o.needed ? (eta ?? (r ? null : work)) : null,
    cases: (r?.result?.cases ?? []).map((c) => ({ caseId: c.caseId, input: c.input, outcome: c.outcome, reason: noteText(c.reason, o.locale) })),
  };
}

/** 当前的比较（接口、变更清单用） */
export async function compareStatus(ctx: Context, ref: string, locale: Locale): Promise<CompareView> {
  const a = await getOntology(ctx, ref, { need: "view" });
  const s = await stateOf(sysOf(ctx.workspaceId), a.id);
  const needed = compareChanges(s.published, s.draft).length > 0;
  if (!needed) return compareView(null, { needed, fresh: false, locale });
  const r = await effectiveRecord(ctx, s);
  return compareView(r, { needed, fresh: compareFresh(compareRecordOf(s.draft.build), { draftHash: s.draftHash, v: s.v }), locale });
}

// ── 发布检查 ──

/** 发布检查（只读数据库）：要比较而结果对不上当前草稿 → 还在比较；其余按 compareGate。场景只提醒 */
export async function compareCheck(input: PublishCheckInput): Promise<{ problems?: ReturnType<typeof compareGate>["issue"][]; warnings?: ReturnType<typeof compareGate>["issue"][] } | void> {
  if (input.kind !== "publish") return;
  const sys = sysOf(input.ctx.workspaceId);
  const s = await stateOf(sys, input.ontology.id).catch(() => null);
  if (!s) return;
  if (!compareChanges(s.published, s.draft).length) return;
  // 还没比较（或过期了）：没有受影响的题、或没有可用的评判模型（评估跑不起来）时只提醒，不拦
  const rec = await effectiveRecord(input.ctx, s);
  const g = compareGate(rec, { layer: input.ontology.layer, needed: true });
  if (!g.issue) return;
  return g.block ? { problems: [g.issue] } : { warnings: [g.issue] };
}
registerPublishCheck(compareCheck as (input: PublishCheckInput) => Promise<void>);

// ── 接口 ──

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<unknown> };

/** GET /ontology/:id/compare 读当前比较；POST 现在开始（编辑者；发布对话框发现结果过期时调） */
export async function handleCompareApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[2] !== "compare" || parts.length !== 3) return false;
  const ref = parts[1]!;
  const locale = requestLocale(req);
  if (method === "GET") {
    h.send(res, await compareStatus(ctx, ref, locale));
    return true;
  }
  if (method === "POST") {
    requireInteractive(ctx);
    await getOntology(ctx, ref, { need: "edit" });
    await scheduleCompare(ctx, ref, { now: true });
    h.send(res, await compareStatus(ctx, ref, locale));
    return true;
  }
  return false;
}

