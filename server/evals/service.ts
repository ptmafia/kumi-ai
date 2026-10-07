// Agent 评估（docs/superpowers/specs/2026-10-07-agent-eval-design.md）：评估任务、队列运行器、自动评估、质量统计、评估集与闭环。
// 队列就是 eval_results：pending 的行由运行器认领（条件更新 + 心跳），心跳过期的重新认领——多实例安全、重启续跑。
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThan, Not } from "typeorm";
import { z } from "zod";
import { getDataSource, isUniqueViolation, repo } from "../db/data-source.ts";
import { Assets, EvalPolicies, EvalResults, EvalRuns, Runs, Sessions, Workspaces, type EvalResultRow, type EvalRunRow } from "../db/entities.ts";
import { authorize, evalMetricsSchema, fail, now, parse, requireEdit, resource, resources, transaction, type Context } from "../store";
import { createAsset, updateAsset } from "../assets/repo";
import { atLeast, permissionsOf } from "../assets/acl";
import { msg } from "../../shared/i18n/index.ts";
import type { AgentConfig, Resource } from "../../shared/types";
import { INSTANCE_ID, RUNNING_STATUSES } from "../studio/instance";
import { onRunFinished } from "../studio/run-hooks";
import { makeJudge, providerCompleter, type Completer } from "./deepeval";
import { casePassed, scoreCase, type EvalCase, type MetricResult, type MetricSpec } from "./metrics";
import { recordOfRun } from "./records";

// ---------------- 评判模型 ----------------

export type JudgeConfig = { providerId: string; model: string };
export type EvalStatus = { available: boolean; judge: (JudgeConfig & { name: string }) | null; providers: { id: string; name: string; model: string }[]; isOwner: boolean };

async function workspaceEvalSettings(workspaceId: string): Promise<Partial<JudgeConfig>> {
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    return JSON.parse(row?.settings || "{}").eval ?? {};
  } catch {
    return {};
  }
}

/** 评估能不能用：要有模型连接（评判模型）；没有时界面说明不可用并引导去添加模型 */
export async function evalStatus(ctx: Context): Promise<EvalStatus> {
  const providers = (await resources({ ...ctx, trusted: true }, "provider")).map((p) => ({ id: p.id, name: p.name, model: String((p.data as { model?: string }).model ?? "") }));
  const saved = await workspaceEvalSettings(ctx.workspaceId);
  const chosen = providers.find((p) => p.id === saved.providerId) ?? providers[0];
  return {
    available: !!chosen,
    judge: chosen ? { providerId: chosen.id, model: saved.providerId === chosen.id && saved.model ? saved.model : chosen.model, name: chosen.name } : null,
    providers,
    isOwner: ctx.role === "owner",
  };
}

export async function saveEvalSettings(ctx: Context, b: JudgeConfig): Promise<EvalStatus> {
  if (ctx.role !== "owner") fail(403, "此操作需要工作空间所有者权限");
  await resource({ ...ctx, trusted: true }, b.providerId, "provider");
  await transaction(async () => {
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(row?.settings || "{}");
    } catch {
      s = {};
    }
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...s, eval: { providerId: b.providerId, model: b.model.trim().slice(0, 200) } }) });
  });
  return evalStatus(ctx);
}

const NO_JUDGE = msg("还没有可用的评判模型：先在「设置 → 模型」里添加一个模型连接");
async function resolveJudge(ctx: Context, override?: Partial<JudgeConfig>): Promise<JudgeConfig> {
  if (override?.providerId) {
    const p = await resource({ ...ctx, trusted: true }, override.providerId, "provider");
    return { providerId: p.id, model: override.model?.trim() || String((p.data as { model?: string }).model ?? "") };
  }
  const st = await evalStatus(ctx);
  if (!st.judge) fail(400, NO_JUDGE);
  return { providerId: st.judge!.providerId, model: st.judge!.model };
}

let completerOverride: ((ctx: Context, j: JudgeConfig) => Promise<Completer>) | undefined;
/** 测试用：替换评判模型的补全（不需要真实模型连接） */
export function _setCompleterForTests(f: typeof completerOverride): void {
  completerOverride = f;
}
const completerFor = (ctx: Context, j: JudgeConfig) => (completerOverride ? completerOverride(ctx, j) : providerCompleter(ctx, j.providerId, j.model));

// ---------------- 评估集 ----------------

export const evalCaseSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  input: z.string().trim().min(1).max(8000),
  expectedOutput: z.string().max(20_000).optional(),
  context: z.array(z.string().max(8000)).max(20).optional(),
  expectedTools: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  sourceRunId: z.string().max(64).optional(),
});
export type EvalSetCase = z.infer<typeof evalCaseSchema> & { id: string };
export const CASES_MAX = 500;

const normalizeCases = (cases: unknown): EvalSetCase[] => {
  const list = parse(z.array(evalCaseSchema).max(CASES_MAX), cases);
  const seen = new Set<string>();
  return list.map((c) => {
    let id = c.id && !seen.has(c.id) ? c.id : `c_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    while (seen.has(id)) id = `c_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    seen.add(id);
    return {
      ...c,
      id,
      ...(c.expectedOutput?.trim() ? { expectedOutput: c.expectedOutput.trim() } : { expectedOutput: undefined }),
      ...(c.context?.length ? {} : { context: undefined }),
      ...(c.expectedTools?.length ? {} : { expectedTools: undefined }),
    };
  });
};

export async function createEvalSet(ctx: Context, b: { name: string; description?: string; cases?: unknown[] }): Promise<Resource> {
  requireEdit(ctx);
  const cases = normalizeCases(b.cases ?? []);
  const a = await createAsset(ctx, "evalset", b.name.trim().slice(0, 120), { cases, description: (b.description ?? "").slice(0, 2000) });
  const { toResource } = await import("../store");
  return toResource(a);
}

export async function getEvalSet(ctx: Context, id: string): Promise<Resource & { data: { cases: EvalSetCase[] } }> {
  return (await resource(ctx, id, "evalset")) as Resource & { data: { cases: EvalSetCase[] } };
}

export async function saveEvalSetCases(ctx: Context, id: string, cases: unknown[]): Promise<Resource> {
  requireEdit(ctx);
  const set = await getEvalSet(ctx, id);
  const { toResource } = await import("../store");
  return toResource(await updateAsset(ctx, set.id, { data: { cases: normalizeCases(cases), description: (set as any).description ?? "" }, kind: "evalset" }, { need: "edit" }));
}

export async function appendEvalSetCases(ctx: Context, id: string, add: unknown[]): Promise<Resource> {
  const set = await getEvalSet(ctx, id);
  const current = set.data.cases ?? [];
  if (current.length + add.length > CASES_MAX) fail(400, "评估集最多 {n} 条用例", { n: CASES_MAX });
  return saveEvalSetCases(ctx, id, [...current, ...add]);
}

// ---------------- 评估任务 ----------------

const DEFAULT_RECORD_METRICS: MetricSpec[] = [
  { id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 },
  { id: "task_completion", key: "task_completion", threshold: 0.5 },
];
function defaultDatasetMetrics(cases: EvalSetCase[]): MetricSpec[] {
  const out: MetricSpec[] = [{ id: "answer_relevancy", key: "answer_relevancy", threshold: 0.5 }];
  if (cases.some((c) => c.expectedOutput)) out.unshift({ id: "correctness", key: "correctness", threshold: 0.5 });
  if (cases.some((c) => c.expectedTools?.length)) out.push({ id: "tool_correctness", key: "tool_correctness", threshold: 0.5 });
  if (cases.some((c) => c.context?.length)) out.push({ id: "faithfulness", key: "faithfulness", threshold: 0.5 });
  return out;
}

export type RunConfig = { metrics: MetricSpec[]; judge: JudgeConfig; setName?: string; filter?: { since?: number; until?: number; limit?: number } };
export type EvalRunSummary = { passRate: number | null; metrics: Record<string, { name: string; key: string; avg: number | null; passRate: number | null; n: number }> };

const newId = (p: string) => `${p}_${randomUUID().replaceAll("-", "")}`;
const RECORDS_LIMIT_MAX = 200;

/** 本空间评估会话（评估集重跑时建的）：自动评估与「评估运行记录」不选它们 */
async function evalSessionIds(workspaceId: string, sessionIds: string[]): Promise<Set<string>> {
  if (!sessionIds.length) return new Set();
  const rows = await repo(EvalResults).find({ where: { workspaceId, sessionId: In(sessionIds), caseId: Not(IsNull()) }, select: { id: true, sessionId: true } });
  return new Set(rows.map((r) => r.sessionId!));
}

/** 当前用户看得到的会话（会话默认私有） */
async function visibleSessionIds(ctx: Context, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Set();
  const rows = await repo(Assets).find({
    where: { id: In(uniq), workspaceId: ctx.workspaceId },
    select: { id: true, kind: true, parentId: true, ownerId: true, visibility: true, summary: true, deletedAt: true },
  });
  const live = rows.filter((r) => !r.deletedAt);
  const perms = await permissionsOf(ctx, live);
  return new Set(live.filter((r) => atLeast(perms.get(r.id) ?? "none", "view")).map((r) => r.id));
}

/** 选运行记录：指定的 runIds，或时间范围内这个 Agent 已完成的顶层运行（新的在前，最多 limit 条）；只选自己看得到的会话 */
async function pickRecords(ctx: Context, agentId: string, b: { runIds?: string[]; since?: number; until?: number; limit?: number }): Promise<{ runId: string; sessionId: string }[]> {
  let rows: { id: string; sessionId: string }[];
  if (b.runIds?.length) {
    rows = await repo(Runs).find({ where: { id: In(b.runIds.slice(0, RECORDS_LIMIT_MAX)), workspaceId: ctx.workspaceId, lane: IsNull() }, select: { id: true, sessionId: true } });
    const sessions = await repo(Sessions).find({ where: { id: In([...new Set(rows.map((r) => r.sessionId))]), workspaceId: ctx.workspaceId }, select: { id: true, agentId: true } });
    const ofAgent = new Set(sessions.filter((s) => s.agentId === agentId).map((s) => s.id));
    rows = rows.filter((r) => ofAgent.has(r.sessionId));
  } else {
    const limit = Math.min(RECORDS_LIMIT_MAX, Math.max(1, b.limit ?? 50));
    const qb = repo(Runs)
      .createQueryBuilder("r")
      .innerJoin("sessions", "s", "s.id = r.sessionId")
      .select(["r.id", "r.sessionId"])
      .where("r.workspaceId = :ws", { ws: ctx.workspaceId })
      .andWhere("s.agentId = :agent", { agent: agentId })
      .andWhere("r.lane IS NULL")
      .andWhere("r.status = :st", { st: "completed" })
      .andWhere("r.createdAt >= :since", { since: b.since ?? 0 })
      .andWhere("r.createdAt <= :until", { until: b.until ?? now() })
      .orderBy("r.createdAt", "DESC")
      .limit(limit * 3);
    rows = await qb.getMany();
  }
  const visible = await visibleSessionIds(ctx, rows.map((r) => r.sessionId));
  const evalSessions = await evalSessionIds(ctx.workspaceId, rows.map((r) => r.sessionId));
  return rows
    .filter((r) => visible.has(r.sessionId) && !evalSessions.has(r.sessionId))
    .slice(0, b.runIds?.length ? RECORDS_LIMIT_MAX : Math.min(RECORDS_LIMIT_MAX, Math.max(1, b.limit ?? 50)))
    .map((r) => ({ runId: r.id, sessionId: r.sessionId }));
}

const blankResult = (o: Partial<EvalResultRow> & Pick<EvalResultRow, "evalRunId" | "workspaceId" | "agentId">): EvalResultRow => ({
  id: newId("evr"),
  caseId: null,
  sourceRunId: null,
  sessionId: null,
  input: "",
  actualOutput: "",
  expectedOutput: "",
  data: "{}",
  scores: "[]",
  passed: null,
  status: "pending",
  error: null,
  attempts: 0,
  heartbeatAt: null,
  instanceId: null,
  createdAt: now(),
  finishedAt: null,
  ...o,
});

export async function createEvalRun(
  ctx: Context,
  b: { kind: "records" | "dataset"; agentId: string; setId?: string; runIds?: string[]; since?: number; until?: number; limit?: number; metrics?: unknown; judge?: Partial<JudgeConfig> },
): Promise<EvalRunRow> {
  requireEdit(ctx);
  const agent = await resource(ctx, b.agentId, "agent");
  const judge = await resolveJudge(ctx, b.judge);
  const run: EvalRunRow = {
    id: newId("evrun"),
    workspaceId: ctx.workspaceId,
    kind: b.kind,
    agentId: agent.id,
    setId: null,
    day: null,
    config: "{}",
    status: "running",
    total: 0,
    done: 0,
    passed: 0,
    failed: 0,
    summary: JSON.stringify({ passRate: null, metrics: {} }),
    createdBy: ctx.userId,
    createdAt: now(),
    finishedAt: null,
    error: null,
  };
  let rows: EvalResultRow[];
  let metrics: MetricSpec[];
  const config: RunConfig = { metrics: [], judge };
  if (b.kind === "dataset") {
    if (!b.setId) fail(400, "缺少评估集");
    const set = await getEvalSet(ctx, b.setId!);
    const cases: EvalSetCase[] = set.data.cases ?? [];
    if (!cases.length) fail(400, "评估集里还没有用例");
    metrics = b.metrics ? (parse(evalMetricsSchema, b.metrics) as MetricSpec[]) : defaultDatasetMetrics(cases);
    run.setId = set.id;
    config.setName = set.name;
    rows = cases.map((c, i) =>
      blankResult({
        evalRunId: run.id,
        workspaceId: ctx.workspaceId,
        agentId: agent.id,
        caseId: c.id,
        input: c.input,
        expectedOutput: c.expectedOutput ?? "",
        data: JSON.stringify({ index: i + 1, context: c.context, expectedTools: c.expectedTools, actor: ctx.userId }),
        createdAt: run.createdAt + i,
      }),
    );
  } else {
    metrics = b.metrics ? (parse(evalMetricsSchema, b.metrics) as MetricSpec[]) : DEFAULT_RECORD_METRICS;
    const picked = await pickRecords(ctx, agent.id, b);
    if (!picked.length) fail(400, "没有可以评估的运行记录（只评估已完成、你看得到的会话）");
    config.filter = { since: b.since, until: b.until, limit: b.limit };
    rows = picked.map((p, i) =>
      blankResult({ evalRunId: run.id, workspaceId: ctx.workspaceId, agentId: agent.id, sourceRunId: p.runId, sessionId: p.sessionId, data: JSON.stringify({ actor: ctx.userId }), createdAt: run.createdAt + i }),
    );
  }
  config.metrics = metrics;
  run.config = JSON.stringify(config);
  run.total = rows.length;
  await transaction(async () => {
    await repo(EvalRuns).insert(run);
    for (let i = 0; i < rows.length; i += 100) await repo(EvalResults).insert(rows.slice(i, i + 100));
  });
  kick();
  return run;
}

/** 汇总：已完成的行里各指标平均分与通过率、整体通过率 */
async function refreshRun(runId: string): Promise<void> {
  const run = await repo(EvalRuns).findOne({ where: { id: runId } });
  if (!run) return;
  const rows = await repo(EvalResults).find({ where: { evalRunId: runId }, select: { id: true, status: true, passed: true, scores: true } });
  const finished = rows.filter((r) => r.status === "done" || r.status === "error");
  const summary: EvalRunSummary = { passRate: null, metrics: {} };
  for (const r of rows.filter((x) => x.status === "done")) {
    for (const m of JSON.parse(r.scores || "[]") as MetricResult[]) {
      if (m.skipped || m.error || m.score === undefined) continue;
      const s = (summary.metrics[m.id] ??= { name: m.name, key: m.key, avg: 0, passRate: 0, n: 0 });
      s.avg = (s.avg! * s.n + m.score) / (s.n + 1);
      s.passRate = (s.passRate! * s.n + (m.success ? 1 : 0)) / (s.n + 1);
      s.n++;
    }
  }
  const passed = finished.filter((r) => r.passed).length;
  summary.passRate = finished.length ? passed / finished.length : null;
  const open = rows.some((r) => r.status === "pending" || r.status === "running");
  const status = run.kind === "auto" ? "running" : run.status === "cancelled" ? "cancelled" : open ? "running" : "completed";
  await repo(EvalRuns).update(
    { id: runId },
    { total: rows.length, done: finished.length, passed, failed: finished.length - passed, summary: JSON.stringify(summary), status, ...(status !== "running" && !run.finishedAt ? { finishedAt: now() } : {}) },
  );
}

export async function cancelEvalRun(ctx: Context, id: string): Promise<void> {
  requireEdit(ctx);
  const run = await evalRunFor(ctx, id);
  if (run.kind === "auto") fail(400, "自动评估在 Agent 的评估设置里关闭");
  await repo(EvalRuns).update({ id: run.id }, { status: "cancelled", finishedAt: now() });
  await repo(EvalResults).update({ evalRunId: run.id, status: "pending" }, { status: "cancelled", finishedAt: now() });
  // 正在重跑的 Agent 运行一并停止（处理中的行收尾时看到任务已取消，记为取消）
  const running = await repo(EvalResults).find({ where: { evalRunId: run.id, status: "running" }, select: { id: true, sourceRunId: true, caseId: true } });
  const { cancelStudioRun } = await import("../studio/wiring");
  for (const r of running) if (r.caseId && r.sourceRunId) await cancelStudioRun(ctx, r.sourceRunId).catch(() => undefined);
  await refreshRun(run.id);
}

export async function deleteEvalRun(ctx: Context, id: string): Promise<void> {
  requireEdit(ctx);
  const run = await evalRunFor(ctx, id);
  if (run.createdBy !== ctx.userId && ctx.role !== "owner") fail(403, "只有发起人或工作空间所有者可以删除评估任务");
  if (run.status === "running" && run.kind !== "auto") await cancelEvalRun(ctx, id);
  await transaction(async () => {
    await repo(EvalResults).delete({ evalRunId: run.id });
    await repo(EvalRuns).delete({ id: run.id });
  });
}

/** 看得到这个 Agent 才能看它的评估任务 */
async function evalRunFor(ctx: Context, id: string): Promise<EvalRunRow> {
  const run = await repo(EvalRuns).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!run) fail(404, "评估任务不存在");
  await resource(ctx, run!.agentId, "agent").catch(() => fail(404, "评估任务不存在"));
  return run!;
}

export type EvalRunView = Omit<EvalRunRow, "config" | "summary"> & { config: RunConfig; summary: EvalRunSummary; agentName: string; previous?: { id: string; createdAt: number; summary: EvalRunSummary } | null };
export type EvalResultView = {
  id: string;
  status: string;
  caseId: string | null;
  index?: number;
  sourceRunId: string | null;
  sessionId: string | null;
  input: string;
  actualOutput: string;
  expectedOutput: string;
  toolsCalled: { name: string }[];
  scores: MetricResult[];
  passed: boolean | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  /** 对话内容只给看得到那个会话的人；看不到时只有分数 */
  hidden: boolean;
};

const runView = (r: EvalRunRow, agentName: string): EvalRunView => ({ ...r, config: JSON.parse(r.config || "{}"), summary: JSON.parse(r.summary || "{}"), agentName });

export async function listEvalRuns(ctx: Context, q: { agentId?: string; limit?: number }): Promise<EvalRunView[]> {
  const agents = new Map((await resources(ctx, "agent")).map((a) => [a.id, a.name]));
  if (q.agentId && !agents.has(q.agentId)) fail(404, "Agent 不存在");
  const rows = await repo(EvalRuns).find({
    where: { workspaceId: ctx.workspaceId, ...(q.agentId ? { agentId: q.agentId } : {}) },
    order: { createdAt: "DESC" },
    take: Math.min(200, q.limit ?? 50),
  });
  return rows.filter((r) => agents.has(r.agentId)).map((r) => runView(r, agents.get(r.agentId)!));
}

async function resultViews(ctx: Context, kind: string, rows: EvalResultRow[]): Promise<EvalResultView[]> {
  const visible = await visibleSessionIds(ctx, rows.map((r) => r.sessionId ?? ""));
  return rows.map((r) => {
    const d = JSON.parse(r.data || "{}");
    // 评估集重跑的输入来自评估集（看得到任务就看得到）；真实运行记录要能看到那个会话
    const hidden = kind !== "dataset" && !!r.sessionId && !visible.has(r.sessionId);
    return {
      id: r.id,
      status: r.status,
      caseId: r.caseId,
      ...(d.index ? { index: d.index } : {}),
      sourceRunId: r.sourceRunId,
      sessionId: hidden ? null : r.sessionId,
      input: hidden ? "" : r.input,
      actualOutput: hidden ? "" : r.actualOutput,
      expectedOutput: hidden ? "" : r.expectedOutput,
      toolsCalled: hidden ? [] : ((d.toolsCalled ?? []) as { name: string }[]).map((t) => ({ name: t.name })),
      scores: JSON.parse(r.scores || "[]"),
      passed: r.passed,
      error: r.error,
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
      hidden,
    };
  });
}

export async function getEvalRun(ctx: Context, id: string): Promise<EvalRunView & { results: EvalResultView[] }> {
  const run = await evalRunFor(ctx, id);
  const agent = await resource(ctx, run.agentId, "agent");
  const rows = await repo(EvalResults).find({ where: { evalRunId: run.id }, order: { createdAt: "ASC" }, take: run.kind === "auto" ? 500 : 1000 });
  // 上一次：同一 Agent、同一类（评估集重跑还要同一评估集）、已完成的
  const prev = await repo(EvalRuns).findOne({
    where: { workspaceId: ctx.workspaceId, agentId: run.agentId, kind: run.kind, status: "completed", createdAt: LessThan(run.createdAt), ...(run.setId ? { setId: run.setId } : {}) },
    order: { createdAt: "DESC" },
  });
  return {
    ...runView(run, agent.name),
    previous: prev && run.kind !== "auto" ? { id: prev.id, createdAt: prev.createdAt, summary: JSON.parse(prev.summary || "{}") } : null,
    results: await resultViews(ctx, run.kind, rows),
  };
}

/** 闭环：一条评估结果变成评估集用例（期望输出默认用这次的回答，可改） */
export async function resultToSet(ctx: Context, resultId: string, b: { setId: string; expectedOutput?: string }): Promise<Resource> {
  requireEdit(ctx);
  const row = await repo(EvalResults).findOne({ where: { id: resultId, workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "评估结果不存在");
  const run = await evalRunFor(ctx, row!.evalRunId);
  const [view] = await resultViews(ctx, run.kind, [row!]);
  if (view.hidden || !view.input) fail(403, "你看不到这条记录的对话内容，不能加入评估集");
  const d = JSON.parse(row!.data || "{}");
  const tools = [...new Set(((d.toolsCalled ?? []) as { name: string }[]).map((t) => t.name))];
  return appendEvalSetCases(ctx, b.setId, [
    {
      input: view.input.slice(0, 8000),
      ...(b.expectedOutput !== undefined ? (b.expectedOutput.trim() ? { expectedOutput: b.expectedOutput } : {}) : view.actualOutput ? { expectedOutput: view.actualOutput.slice(0, 20_000) } : {}),
      ...(tools.length ? { expectedTools: tools.slice(0, 30) } : {}),
      ...(row!.sourceRunId ? { sourceRunId: row!.sourceRunId } : {}),
    },
  ]);
}

/** 闭环：直接把一次运行记录加入评估集 */
export async function runToSet(ctx: Context, runId: string, b: { setId: string; expectedOutput?: string }): Promise<Resource> {
  requireEdit(ctx);
  const rec = await recordOfRun(ctx, runId);
  if (!rec.input) fail(400, "这次运行没有用户输入");
  const tools = [...new Set((rec.toolsCalled ?? []).map((t) => t.name))];
  return appendEvalSetCases(ctx, b.setId, [
    {
      input: rec.input.slice(0, 8000),
      ...(b.expectedOutput !== undefined ? (b.expectedOutput.trim() ? { expectedOutput: b.expectedOutput } : {}) : rec.actualOutput ? { expectedOutput: rec.actualOutput.slice(0, 20_000) } : {}),
      ...(tools.length ? { expectedTools: tools.slice(0, 30) } : {}),
      sourceRunId: runId,
    },
  ]);
}

// ---------------- 自动评估 ----------------

export type EvalPolicy = { agentId: string; enabled: boolean; samplePercent: number; metrics: MetricSpec[]; judge: Partial<JudgeConfig> };

export async function getPolicy(ctx: Context, agentId: string): Promise<EvalPolicy> {
  await resource(ctx, agentId, "agent");
  const row = await repo(EvalPolicies).findOne({ where: { agentId, workspaceId: ctx.workspaceId } });
  return {
    agentId,
    enabled: !!row?.enabled,
    samplePercent: row?.samplePercent ?? 20,
    metrics: row ? JSON.parse(row.metrics || "[]") : DEFAULT_RECORD_METRICS,
    judge: row ? JSON.parse(row.judge || "{}") : {},
  };
}

export async function savePolicy(ctx: Context, agentId: string, b: { enabled: boolean; samplePercent: number; metrics?: unknown; judge?: Partial<JudgeConfig> }): Promise<EvalPolicy> {
  requireEdit(ctx);
  // 改自动评估策略要能编辑这个 Agent
  const a = await resource(ctx, agentId, "agent");
  if (a.permission !== "edit" && a.permission !== "manage") fail(403, "你对这个 Agent 只有查看权限");
  const metrics = b.metrics ? (parse(evalMetricsSchema, b.metrics) as MetricSpec[]) : DEFAULT_RECORD_METRICS;
  if (b.enabled) await resolveJudge(ctx, b.judge);
  const row = {
    agentId,
    workspaceId: ctx.workspaceId,
    enabled: b.enabled,
    samplePercent: Math.max(1, Math.min(100, Math.round(b.samplePercent))),
    metrics: JSON.stringify(metrics),
    judge: JSON.stringify(b.judge?.providerId ? b.judge : {}),
    updatedBy: ctx.userId,
    updatedAt: now(),
  };
  await transaction(async () => {
    const exists = await repo(EvalPolicies).existsBy({ agentId });
    if (exists) await repo(EvalPolicies).update({ agentId, workspaceId: ctx.workspaceId }, row);
    else await repo(EvalPolicies).insert(row);
  });
  return getPolicy(ctx, agentId);
}

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
let random = Math.random;
/** 测试用：固定抽样结果 */
export function _setRandomForTests(f: (() => number) | undefined): void {
  random = f ?? Math.random;
}

/** 运行结束：Agent 开了自动评估、抽中时入队（评估会话、演示模型、失败的运行不评） */
export async function maybeAutoEval(e: { workspaceId: string; userId: string; runId: string; sessionId: string; agentId: string; status: string; demo: boolean }): Promise<boolean> {
  if (e.status !== "completed" || e.demo) return false;
  const policy = await repo(EvalPolicies).findOne({ where: { agentId: e.agentId, workspaceId: e.workspaceId } });
  if (!policy?.enabled || random() * 100 >= policy.samplePercent) return false;
  if ((await evalSessionIds(e.workspaceId, [e.sessionId])).size) return false;
  const day = dayOf(now());
  let run = await repo(EvalRuns).findOne({ where: { agentId: e.agentId, day } });
  if (!run) {
    const ctx = await authorize(policy.updatedBy, e.workspaceId).catch(() => null);
    const judge = ctx ? await resolveJudge(ctx, JSON.parse(policy.judge || "{}")).catch(() => null) : null;
    if (!judge) return false;
    const fresh: EvalRunRow = {
      id: newId("evrun"),
      workspaceId: e.workspaceId,
      kind: "auto",
      agentId: e.agentId,
      setId: null,
      day,
      config: JSON.stringify({ metrics: JSON.parse(policy.metrics || "[]"), judge } satisfies RunConfig),
      status: "running",
      total: 0,
      done: 0,
      passed: 0,
      failed: 0,
      summary: JSON.stringify({ passRate: null, metrics: {} }),
      createdBy: policy.updatedBy,
      createdAt: now(),
      finishedAt: null,
      error: null,
    };
    try {
      await repo(EvalRuns).insert(fresh);
      run = fresh;
    } catch (err) {
      // 同一天并发：别人先建了
      if (!isUniqueViolation(err)) throw err;
      run = await repo(EvalRuns).findOne({ where: { agentId: e.agentId, day } });
      if (!run) return false;
    }
  }
  await repo(EvalResults).insert(
    blankResult({ evalRunId: run.id, workspaceId: e.workspaceId, agentId: e.agentId, sourceRunId: e.runId, sessionId: e.sessionId, data: JSON.stringify({ actor: e.userId }) }),
  );
  kick();
  return true;
}
onRunFinished((e) => void maybeAutoEval(e));

// ---------------- 质量 ----------------

export type AgentQuality = {
  agentId: string;
  agentName: string;
  evaluated: number;
  passRate: number | null;
  metrics: Record<string, { name: string; avg: number | null; n: number }>;
  daily: { day: string; n: number; passRate: number | null }[];
  low: EvalResultView[];
  policy: { enabled: boolean; samplePercent: number };
};

export async function agentQuality(ctx: Context, agentId: string, days = 30): Promise<AgentQuality> {
  const agent = await resource(ctx, agentId, "agent");
  const since = now() - Math.max(1, Math.min(180, days)) * 86_400_000;
  const rows = await repo(EvalResults)
    .createQueryBuilder("r")
    .where("r.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("r.agentId = :agent", { agent: agent.id })
    .andWhere("r.status = :st", { st: "done" })
    .andWhere("r.createdAt >= :since", { since })
    .orderBy("r.createdAt", "DESC")
    .limit(2000)
    .getMany();
  const metrics: AgentQuality["metrics"] = {};
  const byDay = new Map<string, { n: number; passed: number }>();
  for (const r of rows) {
    const d = byDay.get(dayOf(r.createdAt)) ?? { n: 0, passed: 0 };
    d.n++;
    if (r.passed) d.passed++;
    byDay.set(dayOf(r.createdAt), d);
    for (const m of JSON.parse(r.scores || "[]") as MetricResult[]) {
      if (m.skipped || m.error || m.score === undefined) continue;
      const s = (metrics[m.id] ??= { name: m.name, avg: 0, n: 0 });
      s.avg = (s.avg! * s.n + m.score) / (s.n + 1);
      s.n++;
    }
  }
  const lowRows = rows.filter((r) => r.passed === false).slice(0, 20);
  const runs = new Map((await repo(EvalRuns).find({ where: { id: In([...new Set(lowRows.map((r) => r.evalRunId))].concat("_")) }, select: { id: true, kind: true } })).map((r) => [r.id, r.kind]));
  const low: EvalResultView[] = [];
  for (const r of lowRows) low.push(...(await resultViews(ctx, runs.get(r.evalRunId) ?? "records", [r])));
  const policy = await repo(EvalPolicies).findOne({ where: { agentId: agent.id, workspaceId: ctx.workspaceId } });
  return {
    agentId: agent.id,
    agentName: agent.name,
    evaluated: rows.length,
    passRate: rows.length ? rows.filter((r) => r.passed).length / rows.length : null,
    metrics,
    daily: [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, n: v.n, passRate: v.n ? v.passed / v.n : null })),
    low,
    policy: { enabled: !!policy?.enabled, samplePercent: policy?.samplePercent ?? 20 },
  };
}

export async function overview(ctx: Context, days = 7): Promise<{ status: EvalStatus; agents: Omit<AgentQuality, "low" | "daily">[] }> {
  const agents = await resources(ctx, "agent");
  const out: Omit<AgentQuality, "low" | "daily">[] = [];
  for (const a of agents) {
    const { low: _l, daily: _d, ...q } = await agentQuality(ctx, a.id, days);
    out.push(q);
  }
  return { status: await evalStatus(ctx), agents: out };
}

// ---------------- 运行器 ----------------

const CONCURRENCY = Math.max(1, Number(process.env.EVAL_CONCURRENCY) || 3);
const STALE_MS = Math.max(30_000, Number(process.env.EVAL_STALE_MS) || 3 * 60_000);
const MAX_ATTEMPTS = 3;
let active = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
let idleWaiters: (() => void)[] = [];

function kick(): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void tick(), 0);
}

/** 启动运行器（服务启动后调用一次）。测试里也用它，配合 _drainEvals 等待队列清空。 */
export function startEvalRunner(): () => void {
  started = true;
  kick();
  return () => {
    started = false;
    if (timer) clearTimeout(timer);
  };
}

async function tick(): Promise<void> {
  timer = undefined;
  try {
    // 心跳过期的（实例崩溃 / 重启）放回队列；重试次数用完的记为出错
    const stale = now() - STALE_MS;
    await repo(EvalResults).update({ status: "running", heartbeatAt: LessThan(stale), attempts: LessThan(MAX_ATTEMPTS) }, { status: "pending", instanceId: null });
    const dead = await repo(EvalResults).find({ where: { status: "running", heartbeatAt: LessThan(stale) }, select: { id: true, evalRunId: true } });
    for (const d of dead) {
      await repo(EvalResults).update({ id: d.id, status: "running" }, { status: "error", error: msg("多次中断，已放弃"), finishedAt: now() });
      await refreshRun(d.evalRunId);
    }
    const free = CONCURRENCY - active;
    if (free > 0) {
      const candidates = await repo(EvalResults).find({ where: { status: "pending" }, select: { id: true }, order: { createdAt: "ASC" }, take: free });
      for (const c of candidates) {
        const t = now();
        const claimed = await repo(EvalResults)
          .createQueryBuilder()
          .update()
          .set({ status: "running", instanceId: INSTANCE_ID, heartbeatAt: t, attempts: () => `${quoteCol("attempts")} + 1` })
          .where("id = :id AND status = :st", { id: c.id, st: "pending" })
          .execute();
        if (!claimed.affected) continue;
        active++;
        void processRow(c.id).finally(() => {
          active--;
          kick();
        });
      }
    }
  } catch (e) {
    console.warn("[evals] 运行器出错：" + (e instanceof Error ? e.message : String(e)));
  }
  if (active === 0 && !(await repo(EvalResults).existsBy({ status: "pending" }).catch(() => false))) {
    const w = idleWaiters;
    idleWaiters = [];
    for (const f of w) f();
  }
  if (started && !timer) timer = setTimeout(() => void tick(), active ? 1000 : 2000);
}
/** 列名按方言加引号（mysql 用反引号） */
function quoteCol(c: string): string {
  return getDataSource().driver.escape(c);
}

/** 测试用：等队列处理完 */
export function _drainEvals(timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("评估队列没有在时限内清空")), timeoutMs);
    idleWaiters.push(() => {
      clearTimeout(t);
      resolve();
    });
    kick();
  });
}

async function heartbeat(id: string): Promise<void> {
  await repo(EvalResults).update({ id, status: "running", instanceId: INSTANCE_ID }, { heartbeatAt: now() });
}

async function processRow(id: string): Promise<void> {
  const row = await repo(EvalResults).findOne({ where: { id } });
  if (!row) return;
  const hb = setInterval(() => void heartbeat(id).catch(() => undefined), Math.max(5000, STALE_MS / 4));
  try {
    const run = await repo(EvalRuns).findOne({ where: { id: row.evalRunId } });
    if (!run || run.status === "cancelled") {
      await repo(EvalResults).update({ id, status: "running" }, { status: "cancelled", finishedAt: now() });
      return;
    }
    const d = JSON.parse(row.data || "{}");
    const ctx = await authorize(d.actor || run.createdBy, run.workspaceId).catch(() => null);
    if (!ctx) throw new Error(msg("发起人已不在这个工作空间"));
    const config = JSON.parse(run.config || "{}") as RunConfig;
    let sourceRunId = row.sourceRunId;
    if (row.caseId && !sourceRunId) sourceRunId = await executeCase(ctx, run, row, d);
    const rec = await recordOfRun({ ...ctx, system: true }, sourceRunId!);
    const c: EvalCase = {
      input: row.caseId ? row.input : rec.input,
      actualOutput: rec.actualOutput,
      ...(row.expectedOutput ? { expectedOutput: row.expectedOutput } : {}),
      ...(d.context?.length ? { context: d.context } : {}),
      // 检索上下文：评估集给了参考资料就用它，否则用这次工具返回的内容
      ...(d.context?.length ? { retrievalContext: d.context } : rec.retrievalContext?.length ? { retrievalContext: rec.retrievalContext } : {}),
      toolsCalled: rec.toolsCalled,
      ...(d.expectedTools?.length ? { expectedTools: d.expectedTools } : {}),
    };
    const judge = await makeJudge(await completerFor(ctx, config.judge), config.judge.model || config.judge.providerId);
    const scores = await scoreCase(c, config.metrics, judge);
    const latest = await repo(EvalRuns).findOne({ where: { id: run.id }, select: { id: true, status: true } });
    await repo(EvalResults).update(
      { id, status: "running" },
      {
        status: latest?.status === "cancelled" ? "cancelled" : "done",
        sourceRunId,
        sessionId: rec.sessionId,
        input: c.input,
        actualOutput: c.actualOutput,
        data: JSON.stringify({ ...d, toolsCalled: c.toolsCalled, retrievalContext: c.retrievalContext }),
        scores: JSON.stringify(scores),
        passed: casePassed(scores),
        finishedAt: now(),
      },
    );
  } catch (e) {
    await repo(EvalResults)
      .update({ id, status: "running" }, { status: "error", passed: false, error: String((e as Error).message ?? e).slice(0, 1000), finishedAt: now() })
      .catch(() => undefined);
  } finally {
    clearInterval(hb);
    await refreshRun(row.evalRunId).catch(() => undefined);
  }
}

/** 评估集重跑一条：新会话里让 Agent 回答，等运行结束；需要人工确认的工具调用无法自动继续 */
async function executeCase(ctx: Context, run: EvalRunRow, row: EvalResultRow, d: { index?: number }): Promise<string> {
  const config = JSON.parse(run.config || "{}") as RunConfig;
  const agent = (await resource(ctx, run.agentId, "agent")) as Resource<AgentConfig>;
  const { createSession } = await import("../studio/sessions");
  const { runWithHarness, cancelStudioRun } = await import("../studio/wiring");
  let sessionId = row.sessionId;
  if (!sessionId) {
    const s = await createSession(ctx, agent.id, `[评估] ${(config.setName ?? "").slice(0, 60)} · ${d.index ?? ""}`.trim());
    sessionId = s.id;
    // 先记下会话：自动评估据此跳过评估会话
    await repo(EvalResults).update({ id: row.id }, { sessionId });
  }
  const { runId } = await runWithHarness(ctx, agent.id, sessionId, row.input);
  await repo(EvalResults).update({ id: row.id }, { sourceRunId: runId });
  const deadline = Date.now() + ((agent.data.timeoutSeconds || 180) + 30) * 1000;
  for (;;) {
    const r = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, status: true, error: true } });
    if (r && !RUNNING_STATUSES.includes(r.status)) {
      await repo(Sessions).update({ id: sessionId, workspaceId: ctx.workspaceId }, { archived: true });
      if (r.status !== "completed") throw new Error(`${msg("Agent 运行没有完成")}（${r.status}）${r.error ? ` ${r.error}` : ""}`);
      return runId;
    }
    if (r?.status === "awaiting_approval") {
      await cancelStudioRun(ctx, runId).catch(() => undefined);
      throw new Error(msg("需要人工确认的工具调用，评估无法自动继续"));
    }
    const latest = await repo(EvalRuns).findOne({ where: { id: run.id }, select: { id: true, status: true } });
    if (latest?.status === "cancelled" || Date.now() > deadline) {
      await cancelStudioRun(ctx, runId).catch(() => undefined);
      throw new Error(latest?.status === "cancelled" ? msg("评估已取消") : msg("Agent 运行超时"));
    }
    await new Promise((res) => setTimeout(res, 300));
  }
}
