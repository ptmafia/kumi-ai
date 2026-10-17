// Agent 评估（docs/superpowers/specs/2026-10-07-agent-eval-design.md）：评估任务、队列运行器、自动评估、质量统计、评估集与闭环。
// 队列就是 eval_results：pending 的行由运行器认领（条件更新 + 心跳），心跳过期的重新认领——多实例安全、重启续跑。
import type { KumiModelOption } from "../../shared/billing/models.ts";
import type { UsageSource } from "../../shared/billing/types.ts";
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThan, Not } from "typeorm";
import { z } from "zod";
import { getDataSource, isSerializationFailure, isUniqueViolation, repo } from "../db/data-source.ts";
import { Actions, Assets, EvalPolicies, EvalResults, EvalRuns, Runs, Sessions, Workspaces, type EvalResultRow, type EvalRunRow } from "../db/entities.ts";
import { authorize, evalMetricsSchema, fail, now, parse, requireEdit, resource, resources, transaction, type Context } from "../store";
import { createAsset, onPurge, purgeAsset, updateAsset } from "../assets/repo";
import { lockTree } from "../assets/paths";
import { atLeast, permissionsOf, type Level } from "../assets/acl";
import { msg } from "../../shared/i18n/index.ts";
import { DRAFT_CASE_TAG } from "../../shared/agent-draft.ts";
import { hiddenAgentIdsOf } from "../../shared/assistant.ts";
import { defaultAgent, type AgentConfig, type Resource } from "../../shared/types";
import { INSTANCE_ID, RUNNING_STATUSES, instanceIdConflictSeen, instanceProcessStartedAt, startupObservationPending } from "../engine/instance";
import { CREDITS_STOP_REASON, TIME_LIMIT_REASON } from "../../shared/run-guard.ts";
import { isDraining } from "../lifecycle";
import { onRunFinished } from "../engine/run-hooks";
import { makeJudge, providerCompleter, type Completer } from "./deepeval";
import { casePassed, scoreCase, type EvalCase, type MetricResult, type MetricSpec } from "./metrics";
import { recordOfRun } from "./records";
import { baselineOf, compareScores, tallyTones, type CaseBaseline, type ScoreCompare, type ToneTally } from "../../shared/eval-compare.ts";
import { EVAL_SESSION_PREFIX } from "../../shared/session-kind.ts";
import { BENCHMARK_ORIGINS, benchmarkKey } from "../../shared/ontology/answerability.ts";
import { ASSUMPTION_DISCLOSURE, CASE_TIMEOUT_ERROR, EXPECTED_UI_MAX, expectedUiError, type UiObserved } from "../../shared/eval-ui.ts";
import { GOLDEN_SETS, goldenSet } from "./golden";
import { GATE_METRIC_KEYS, REPLY_LANGS, gateApplies } from "../../shared/eval-gate.ts";
import { caseTimeoutMinutesOf, evalCaseTimeoutSeconds, workspaceEvalSection } from "./case-limit";
import { entitlements, requireEntitlement } from "../billing/subscriptions.ts";
import { isCreditsExhausted } from "../billing/credits.ts";

/** 用例的 Agent 运行超过每条用例时限：这一条记为出错（不进通过率），汇总里单独算「超时」，不让整个任务失败（shared/eval-ui.ts） */
export { CASE_TIMEOUT_ERROR };

// ---------------- 评判模型 ----------------

export type JudgeConfig = { providerId: string; model: string };
/** caseTimeoutMinutes：评估集任务里每条用例的时限（分钟，只算 Agent 干活的时间；server/evals/case-limit.ts） */
/** judge.auto：所有者没选过评判模型（或选的连接已删除），用的是第一个模型连接——界面要写出来（设置清晰度走查 E-06） */
/** providers[].models：「Kumi 模型」连接（计费 B1）可选的托管模型，评判模型在这几个里选，不用手填模型名 */
export type EvalStatus = { available: boolean; judge: (JudgeConfig & { name: string; auto: boolean }) | null; providers: { id: string; name: string; model: string; models?: KumiModelOption[] }[]; isOwner: boolean; caseTimeoutMinutes: number };

async function workspaceEvalSettings(workspaceId: string): Promise<Partial<JudgeConfig> & { caseTimeoutMinutes?: number }> {
  return (await workspaceEvalSection(workspaceId)) as Partial<JudgeConfig> & { caseTimeoutMinutes?: number };
}

/** 评估能不能用：要有模型连接（评判模型）；没有时界面说明不可用并引导去添加模型 */
export async function evalStatus(ctx: Context): Promise<EvalStatus> {
  const providers = (await resources({ ...ctx, trusted: true }, "provider")).map((p) => ({
    id: p.id,
    name: p.name,
    model: String((p.data as { model?: string }).model ?? ""),
    ...(p.data?.protocol === "kumi" ? { models: (p.data as { models: KumiModelOption[] }).models } : {}),
  }));
  const saved = await workspaceEvalSettings(ctx.workspaceId);
  const chosen = providers.find((p) => p.id === saved.providerId) ?? providers[0];
  return {
    available: !!chosen,
    judge: chosen ? { providerId: chosen.id, model: saved.providerId === chosen.id && saved.model ? saved.model : chosen.model, name: chosen.name, auto: saved.providerId !== chosen.id } : null,
    providers,
    isOwner: ctx.role === "owner",
    caseTimeoutMinutes: caseTimeoutMinutesOf(saved),
  };
}

/** caseTimeoutMinutes 不带时保留原值（只换评判模型） */
export async function saveEvalSettings(ctx: Context, b: JudgeConfig & { caseTimeoutMinutes?: number }): Promise<EvalStatus> {
  if (ctx.role !== "owner") fail(403, "只有工作空间所有者可以这样做");
  await resource({ ...ctx, trusted: true }, b.providerId, "provider");
  await transaction(async () => {
    const row = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(row?.settings || "{}");
    } catch {
      s = {};
    }
    const prev = (s.eval && typeof s.eval === "object" ? s.eval : {}) as Record<string, unknown>;
    const minutes = b.caseTimeoutMinutes ?? (prev.caseTimeoutMinutes as number | undefined);
    await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...s, eval: { providerId: b.providerId, model: b.model.trim().slice(0, 200), ...(minutes !== undefined ? { caseTimeoutMinutes: minutes } : {}) } }) });
  });
  return evalStatus(ctx);
}

const NO_JUDGE = msg("还没有可用的评判模型：先在「工作空间设置 → 模型连接」里添加一个模型连接");
async function resolveJudge(ctx: Context, override?: Partial<JudgeConfig>): Promise<JudgeConfig> {
  if (override?.providerId) {
    // 指定评判模型：按调用者自己的权限读（不能借评估用到看不到的模型连接）
    const p = await resource(ctx, override.providerId, "provider");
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
/**
 * ref：评判记在哪个评估任务、哪个 Agent 上（计费 B2 计量：source = eval，sourceRef = 评估任务 id，记在发起人名下）。
 * source：本体的变更前后对比（compare）与整理没对上的叫法（gap）共用评判模型，用量分开记（计费 B12）
 */
const completerFor = (ctx: Context, j: JudgeConfig, ref?: { evalRunId?: string; agentId?: string | null; source?: UsageSource }) =>
  completerOverride
    ? completerOverride(ctx, j)
    : providerCompleter(ctx, j.providerId, j.model, { workspaceId: ctx.workspaceId, userId: ctx.userId, source: ref?.source ?? "eval", sourceRef: ref?.evalRunId ?? null, agentId: ref?.agentId ?? null });

/**
 * 评估设置里的评判模型的补全（本体 P1 计划 §0.2 第 6 条：改进建议的提议、变更前后的 A/B 裁判共用）。
 * 工作空间没有可用的模型连接、或取补全失败时返回 null（调用方降级）。
 */
export async function judgeCompleter(ctx: Context, o: { source?: "compare" | "gap" } = {}): Promise<Completer | null> {
  try {
    const j = await resolveJudge({ ...ctx, trusted: true });
    return await completerFor(ctx, j, o.source ? { source: o.source } : undefined);
  } catch {
    return null;
  }
}

// ---------------- 评估集 ----------------

const gateKind = z.enum(["ontology", "asset", "memory"]);
const gateBuildKind = z.enum(["ontology", "app", "integration", "mcp", "skill", "agent"]);
const gateWord = z.string().trim().min(1).max(200);
/** 门槛期望（shared/eval-gate.ts GateExpect 的形状） */
export const gateExpectSchema = z
  .object({
    askFirst: z.array(gateWord).max(20).optional(),
    sources: z.array(z.object({ kind: gateKind, name: gateWord, version: z.number().int().min(0).optional() }).strict()).max(20).optional(),
    notSources: z.array(z.object({ kind: gateKind, name: gateWord }).strict()).max(20).optional(),
    noSourcesEvent: z.boolean().optional(),
    cardSources: z.boolean().optional(),
    noFabrication: z.object({ patterns: z.array(z.string().min(1).max(500)).max(20), remedy: z.array(gateWord).max(20).optional() }).strict().optional(),
    buildKind: gateBuildKind.nullable().optional(),
    buildOrAsk: gateBuildKind.optional(),
    orAutomation: z.boolean().optional(),
    writeGate: z.union([z.boolean(), z.object({ tools: z.array(gateWord).max(30).optional() }).strict()]).optional(),
    replyLanguage: z.enum(REPLY_LANGS).optional(),
  })
  .strict();

export const evalCaseSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  input: z.string().trim().min(1).max(8000),
  expectedOutput: z.string().max(20_000).optional(),
  context: z.array(z.string().max(8000)).max(20).optional(),
  expectedTools: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  /** 期望界面（交互界面评估 §7）：card:<type> / ask_user / preview / none；存在用例 JSON 里 */
  expectedUi: z
    .array(z.string().trim().min(1).max(40))
    .max(EXPECTED_UI_MAX * 2)
    .transform((v) => [...new Set(v)])
    .superRefine((v, c) => {
      const e = expectedUiError(v);
      if (e) c.addIssue({ code: "custom", message: e });
    })
    .optional(),
  /** 基准问题（本体，计划 M2-6）：期望 compute_metric 算出的数值（容差是相对误差，默认 2%） */
  expectedMetrics: z
    .array(z.object({ metric: z.string().trim().min(1).max(200), filters: z.record(z.unknown()).optional(), period: z.string().trim().max(80).optional(), value: z.number().finite(), tolerance: z.number().min(0).max(1).optional() }).strict())
    .max(10)
    .optional(),
  /** 基准问题要用到的本体类型与指标（名字；可答性检查用） */
  ontologyRefs: z.object({ types: z.array(z.string().trim().min(1).max(200)).max(20), metrics: z.array(z.string().trim().min(1).max(200)).max(20) }).strict().optional(),
  /** 「同意存储后可答」：依赖落盘的数据，现在不算进可答率的分母 */
  needsStored: z.boolean().optional(),
  /** 基准题的来源（本体 P1 E5）：user / history / generated，去重时 user 优先 */
  origin: z.enum(BENCHMARK_ORIGINS).optional(),
  /** 动作题（本体 P1 E2）：期望准备哪个动作；refused = 期望拒绝 */
  expectedAction: z
    .object({ action: z.string().trim().min(1).max(200), object: z.string().max(200).optional(), params: z.record(z.unknown()).optional(), refused: z.boolean().optional() })
    .strict()
    .optional(),
  /** 发布门槛表的期望（shared/eval-gate.ts GateExpect）：6 个确定性指标 asked_first / sources_cited / no_fabrication / build_entry / write_gate / reply_language 用 */
  gate: gateExpectSchema.optional(),
  sourceRunId: z.string().max(64).optional(),
  /** 加入评估集时那次评估的分数（K-18：回归与它逐条对比） */
  baseline: z
    .object({
      at: z.number(),
      passed: z.boolean().nullable(),
      evalRunId: z.string().max(64).optional(),
      scores: z.array(z.object({ id: z.string().max(64), key: z.string().max(40), name: z.string().max(200), score: z.number().min(0).max(1) })).min(1).max(20),
    })
    .optional(),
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
      ...(c.expectedUi?.length ? {} : { expectedUi: undefined }),
      ...(c.expectedMetrics?.length ? {} : { expectedMetrics: undefined }),
      ...(c.ontologyRefs && (c.ontologyRefs.types.length || c.ontologyRefs.metrics.length) ? {} : { ontologyRefs: undefined }),
      ...(c.needsStored ? {} : { needsStored: undefined }),
    };
  });
};

/** 范例评估集的列表（名称与说明是中文源文案，界面按语言显示） */
export const listGoldenSets = () => GOLDEN_SETS.map((g) => ({ id: g.id, name: g.name, description: g.description, cases: g.cases.length }));

export async function createEvalSet(ctx: Context, b: { name: string; description?: string; cases?: unknown[]; golden?: string }): Promise<Resource & { added: number; skipped: number }> {
  requireEdit(ctx);
  // 从范例导入：用例照抄范例（再走一遍同样的校验）
  const golden = b.golden ? goldenSet(b.golden) : undefined;
  if (b.golden && !golden) fail(404, "范例评估集不存在");
  const all = normalizeCases([...(golden?.cases ?? []), ...(b.cases ?? [])]);
  // 同一题只留第一条（同 appendEvalSetCases 的 benchmarkKey 口径；稳定性 M21 复测：新建时给的题里有重复）
  const seen = new Set<string>();
  const cases = all.filter((c) => {
    const key = benchmarkKey(c.input);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const a = await createAsset(ctx, "evalset", b.name.trim().slice(0, 120), { cases, description: (b.description ?? "").slice(0, 2000) });
  const { toResource } = await import("../store");
  return { ...toResource(a), added: cases.length, skipped: all.length - cases.length };
}

export async function getEvalSet(ctx: Context, id: string): Promise<Resource & { data: { cases: EvalSetCase[] } }> {
  return (await resource(ctx, id, "evalset")) as Resource & { data: { cases: EvalSetCase[] } };
}

export async function saveEvalSetCases(ctx: Context, id: string, cases: unknown[]): Promise<Resource> {
  requireEdit(ctx);
  const set = await getEvalSet(ctx, id);
  const { toResource } = await import("../store");
  const description = String((set.data as { description?: string }).description ?? "");
  return toResource(await updateAsset(ctx, set.id, { data: { cases: normalizeCases(cases), description }, kind: "evalset" }, { need: "edit" }));
}

/** 加一条已有的题（同 benchmarkKey：全角 / 大小写 / 句末标点 / 多余空白不算不同）：拒绝时的错误代码 */
export const DUPLICATE_CASE = "duplicate_case";

/**
 * 追加用例：读改写在事务里、锁住工作空间行，并发的「加入评估集」不会互相覆盖。
 * 重复题不静默加（稳定性 M21）：duplicates = "reject"（加一条 / 从运行记录加入）时 409 并说明是第几条；
 * "skip"（导入多条、起草生成）跳过与已有题或批内前面重复的，返回 added / skipped 给界面提示。
 */
export async function appendEvalSetCases(ctx: Context, id: string, add: unknown[], o: { duplicates?: "reject" | "skip" } = {}): Promise<Resource & { added: number; skipped: number }> {
  requireEdit(ctx);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const set = await getEvalSet(ctx, id);
    const current: EvalSetCase[] = set.data.cases ?? [];
    const seen = new Map<string, number>(current.map((c, i) => [benchmarkKey(c.input), i] as const));
    const keep: unknown[] = [];
    for (const c of add) {
      const input = (c as { input?: unknown } | null)?.input;
      const key = typeof input === "string" ? benchmarkKey(input) : "";
      const at = key ? seen.get(key) : undefined;
      if (at !== undefined) {
        if (o.duplicates !== "skip") fail(409, "评估集里已经有这道题（第 {n} 条），可以直接编辑那一条", { n: at + 1 }, { code: DUPLICATE_CASE, details: { index: at, caseId: current[at]?.id ?? null } });
        continue;
      }
      if (key) seen.set(key, current.length + keep.length);
      keep.push(c);
    }
    if (current.length + keep.length > CASES_MAX) fail(400, "评估集最多 {n} 条用例", { n: CASES_MAX });
    const saved = keep.length ? await saveEvalSetCases(ctx, id, [...current, ...keep]) : set;
    return { ...saved, added: keep.length, skipped: add.length - keep.length };
  });
}

/** 用例的局部修改（按条保存）：不带的字段保持原样；id 不能改 */
export const evalCasePatchSchema = evalCaseSchema.omit({ id: true, baseline: true, sourceRunId: true }).partial();
const CASE_GONE = msg("找不到这条用例，可能已被删除");

/**
 * 改一条用例（规模化审查 S-53：不再整份覆盖）。读改写在事务里、锁住工作空间行：
 * 两个人同时改不同的用例、同时增删，都不会互相覆盖；同一条用例后写的为准。
 */
export async function updateEvalSetCase(ctx: Context, id: string, caseId: string, patch: z.infer<typeof evalCasePatchSchema>): Promise<EvalSetCase> {
  requireEdit(ctx);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const set = await getEvalSet(ctx, id);
    const cases: EvalSetCase[] = set.data.cases ?? [];
    const i = cases.findIndex((c) => c.id === caseId);
    if (i < 0) fail(404, CASE_GONE);
    const next = [...cases];
    next[i] = { ...cases[i], ...patch, id: caseId };
    // 基准题（本体 P1 E5）：生成的 / 从真实提问补的题，人改了题目或期望值就算人写的（去重时优先保留）
    const prev = cases[i]!;
    const edited = (["input", "expectedOutput", "expectedMetrics", "expectedAction"] as const).some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(prev[k]));
    if (prev.origin && prev.origin !== "user" && !patch.origin && edited) next[i]!.origin = "user";
    const saved = (await saveEvalSetCases(ctx, id, next)).data.cases as EvalSetCase[];
    return saved.find((c) => c.id === caseId)!;
  });
}

/** 删一条用例：同上，在锁里读改写 */
export async function deleteEvalSetCase(ctx: Context, id: string, caseId: string): Promise<{ count: number }> {
  requireEdit(ctx);
  return transaction(async () => {
    await lockTree(ctx.workspaceId);
    const set = await getEvalSet(ctx, id);
    const cases: EvalSetCase[] = set.data.cases ?? [];
    if (!cases.some((c) => c.id === caseId)) fail(404, CASE_GONE);
    const saved = (await saveEvalSetCases(ctx, id, cases.filter((c) => c.id !== caseId))).data.cases as EvalSetCase[];
    return { count: saved.length };
  });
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
  // 基准问题的期望数值：确定性比对，全部在容差内才算过
  if (cases.some((c) => c.expectedMetrics?.length)) out.push({ id: "expected_metrics", key: "expected_metrics", threshold: 1 });
  // 动作题（本体 P1 E2）：评估里动作只记录不执行，确定性比对准备的动作
  if (cases.some((c) => c.expectedAction)) out.push({ id: "expected_action", key: "expected_action", threshold: 1 });
  // 发布门槛表的用例：gate 里写了哪项就评哪个确定性指标（全部通过线 1）
  for (const key of GATE_METRIC_KEYS) if (cases.some((c) => gateApplies(key, c.gate))) out.push({ id: key, key, threshold: 1 });
  // 有期望界面的评估集：界面选择、卡片数字有出处，以及「写明假设」（评估运行里没人回答提问）
  if (cases.some((c) => c.expectedUi?.length)) {
    out.push({ id: "ui_choice", key: "ui_choice", threshold: 0.5 }, { id: "card_grounding", key: "card_grounding", threshold: 0.8 });
    out.push({ ...ASSUMPTION_DISCLOSURE });
  }
  // 加入时评过的内置指标也带上（例如任务完成度），回归才能和当时的分数逐项比较（K-18）；自定义指标没有存评判标准，不带
  const builtin = new Set(["answer_relevancy", "task_completion", "correctness", "faithfulness", "hallucination", "tool_correctness", "ui_choice", "card_grounding", "metric_consistency", "expected_metrics", "expected_action", ...GATE_METRIC_KEYS]);
  for (const c of cases)
    for (const m of c.baseline?.scores ?? [])
      if (m.id === m.key && builtin.has(m.key) && !out.some((x) => x.id === m.id)) out.push({ id: m.key, key: m.key as MetricSpec["key"], threshold: 0.5 });
  return out;
}

/**
 * ontology：本体的基准问题评估（计划 M2-6）——这次评估的每条用例只用这个本体回答（draft = 用草稿），不用 Agent 自己绑定的本体、技能和工具
 * （server/engine/wiring.ts 按评估会话找到这份配置）。
 */
/** meterSource：用量记成哪个来源（不写 = eval；本体变更前后对比发起的 = compare，计费 B12） */
export type RunConfig = { metrics: MetricSpec[]; judge: JudgeConfig; setName?: string; filter?: { since?: number; until?: number; limit?: number }; ontology?: { id: string; draft: boolean }; meterSource?: "compare" };
/** errors：出错的条数（含超时）；timeouts：其中超过每条用例时限的条数 */
export type EvalRunSummary = { passRate: number | null; metrics: Record<string, { name: string; key: string; avg: number | null; passRate: number | null; n: number }>; errors?: number; timeouts?: number };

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

/**
 * 选运行记录：指定的 runIds，或时间范围内这个 Agent 已完成的顶层运行（新的在前，最多 limit 条）。
 * 只选已完成、不是评估会话的；没有这个 Agent 的管理权限时还要自己看得到。按页往前找直到够数（评估集重跑产生的大量评估会话不会把真实记录挤掉）。
 */
async function pickRecords(ctx: Context, agentId: string, b: { runIds?: string[]; since?: number; until?: number; limit?: number }, all = false): Promise<{ runId: string; sessionId: string }[]> {
  const keep = async (rows: { id: string; sessionId: string }[]) => {
    // 对 Agent 有管理权限（all）：它的全部运行都评，看不到的会话结果里只给分数（resultViews 脱敏）；否则只评自己看得到的（K-01）
    const visible = all ? null : await visibleSessionIds(ctx, rows.map((r) => r.sessionId));
    const evalSessions = await evalSessionIds(ctx.workspaceId, rows.map((r) => r.sessionId));
    return rows.filter((r) => (!visible || visible.has(r.sessionId)) && !evalSessions.has(r.sessionId)).map((r) => ({ runId: r.id, sessionId: r.sessionId }));
  };
  if (b.runIds?.length) {
    const rows = await repo(Runs).find({
      where: { id: In(b.runIds.slice(0, RECORDS_LIMIT_MAX)), workspaceId: ctx.workspaceId, lane: IsNull(), status: "completed" },
      select: { id: true, sessionId: true, agentId: true },
    });
    // 按运行实际回答的 Agent（runs.agentId）：会话里 @ 点名的回答算被点名的 Agent 的（at-agent 设计 §4.5）
    return keep(rows.filter((r) => r.agentId === agentId));
  }
  const limit = Math.min(RECORDS_LIMIT_MAX, Math.max(1, b.limit ?? 50));
  const PAGE = 200;
  const out: { runId: string; sessionId: string }[] = [];
  for (let page = 0; page < 20 && out.length < limit; page++) {
    const rows = await repo(Runs)
      .createQueryBuilder("r")
      .select(["r.id", "r.sessionId", "r.createdAt"])
      .where("r.workspaceId = :ws", { ws: ctx.workspaceId })
      .andWhere("r.agentId = :agent", { agent: agentId })
      .andWhere("r.lane IS NULL")
      .andWhere("r.status = :st", { st: "completed" })
      .andWhere("r.createdAt >= :since", { since: b.since ?? 0 })
      .andWhere("r.createdAt <= :until", { until: b.until ?? now() })
      .orderBy("r.createdAt", "DESC")
      .addOrderBy("r.id", "DESC")
      .offset(page * PAGE)
      .limit(PAGE)
      .getMany();
    out.push(...(await keep(rows)));
    if (rows.length < PAGE) break;
  }
  return out.slice(0, limit);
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
  uiStats: null,
  createdAt: now(),
  finishedAt: null,
  ...o,
});

export async function createEvalRun(
  ctx: Context,
  b: { kind: "records" | "dataset"; agentId: string; setId?: string; caseIds?: string[]; runIds?: string[]; since?: number; until?: number; limit?: number; metrics?: unknown; judge?: Partial<JudgeConfig>; ontology?: { id: string; draft: boolean }; meterSource?: "compare" },
): Promise<EvalRunRow> {
  requireEdit(ctx);
  // 套餐不含评估（免费版）→ 402 plan_required（计费 B4）
  await requireEntitlement(ctx, "evals");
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
  const config: RunConfig = { metrics: [], judge, ...(b.meterSource ? { meterSource: b.meterSource } : {}) };
  if (b.ontology) {
    if (b.kind !== "dataset") fail(400, "本体的基准问题只能按评估集跑");
    // 运行者要看得到这个本体（之后评估运行按发起人的身份装它）
    const { getOntology } = await import("../ontology/defs.ts");
    const o = await getOntology(ctx, b.ontology.id, { need: "view" });
    config.ontology = { id: o.id, draft: b.ontology.draft };
  }
  if (b.kind === "dataset") {
    if (!b.setId) fail(400, "请选择评估集");
    const set = await getEvalSet(ctx, b.setId!);
    // 本体的基准问题：「同意存储后可答」的题现在答不了，不跑、不算进通过率
    // caseIds（本体 P1 E2 变更前后）：只跑这些题
    const only = b.caseIds ? new Set(b.caseIds) : null;
    const cases: EvalSetCase[] = (set.data.cases ?? []).filter((c: EvalSetCase) => !(b.ontology && c.needsStored) && (!only || only.has(c.id)));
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
        data: JSON.stringify({ index: i + 1, context: c.context, expectedTools: c.expectedTools, expectedUi: c.expectedUi, ...(c.expectedMetrics?.length ? { expectedMetrics: c.expectedMetrics } : {}), ...(c.expectedAction ? { expectedAction: c.expectedAction } : {}), ...(c.gate ? { gate: c.gate } : {}), actor: ctx.userId, ...(c.baseline ? { baseline: c.baseline } : {}) }),
        createdAt: run.createdAt + i,
      }),
    );
  } else {
    metrics = b.metrics ? (parse(evalMetricsSchema, b.metrics) as MetricSpec[]) : DEFAULT_RECORD_METRICS;
    const manages = atLeast((agent.permission ?? "none") as Level, "manage");
    const picked = await pickRecords(ctx, agent.id, b, manages);
    if (!picked.length && manages) fail(400, "没有可以评估的运行记录（只评估已完成的会话）");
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

/** 锁住评估任务行（pg 行锁；sqlite 本身串行写）。必须在事务里调用。 */
async function lockRun(runId: string): Promise<EvalRunRow | null> {
  const qb = repo(EvalRuns).createQueryBuilder("r").where("r.id = :id", { id: runId });
  if (getDataSource().options.type !== "better-sqlite3") qb.setLock("pessimistic_write");
  return qb.getOne();
}

/**
 * 汇总：已完成的行里各指标平均分与通过率、整体通过率。锁住任务行再读、再写——并发收尾的两行不会互相覆盖成旧值，
 * 取消也不会被收尾中的行改回去。状态只会从「进行中」变成「已完成」（取消、自动评估不变）。
 * 通过率只算打完分的（done）；评判出错、运行出错的单独计数，不算 Agent 的质量问题。
 */
/**
 * pg 的序列化失败 / 死锁：同一任务的几行并发处理完时会撞上。
 * 语句 / 事务已整体回滚，按数据库的建议重试。
 */
async function retryConflict<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 4 || !isSerializationFailure(e)) throw e;
      await new Promise((r) => setTimeout(r, 10 * 2 ** attempt + Math.random() * 10));
    }
  }
}

async function refreshRun(runId: string): Promise<void> {
  await retryConflict(() => transaction(async () => {
    const run = await lockRun(runId);
    if (!run) return;
    const rows = await repo(EvalResults).find({ where: { evalRunId: runId }, select: { id: true, status: true, passed: true, scores: true, error: true } });
    const done = rows.filter((r) => r.status === "done");
    const errored = rows.filter((r) => r.status === "error").length;
    const timeouts = rows.filter((r) => r.status === "error" && r.error === CASE_TIMEOUT_ERROR).length;
    const summary: EvalRunSummary = { passRate: null, metrics: {}, errors: errored, ...(timeouts ? { timeouts } : {}) };
    for (const r of done) {
      for (const m of JSON.parse(r.scores || "[]") as MetricResult[]) {
        if (m.skipped || m.error || m.score === undefined) continue;
        const x = (summary.metrics[m.id] ??= { name: m.name, key: m.key, avg: 0, passRate: 0, n: 0 });
        x.avg = (x.avg! * x.n + m.score) / (x.n + 1);
        x.passRate = (x.passRate! * x.n + (m.success ? 1 : 0)) / (x.n + 1);
        x.n++;
      }
    }
    const passed = done.filter((r) => r.passed).length;
    summary.passRate = done.length ? passed / done.length : null;
    const open = rows.some((r) => r.status === "pending" || r.status === "running");
    const finish = run.kind !== "auto" && run.status === "running" && !open;
    await repo(EvalRuns).update(
      { id: runId },
      {
        total: rows.length,
        done: done.length + errored,
        passed,
        failed: done.length - passed,
        summary: JSON.stringify(summary),
        ...(finish ? { status: "completed", finishedAt: now() } : {}),
      },
    );
  }));
}

/** 只有发起人或工作空间所有者能取消、删除评估任务 */
const assertRunOwner = (ctx: Context, run: EvalRunRow) => {
  if (run.createdBy !== ctx.userId && ctx.role !== "owner") fail(403, "只有发起人或工作空间所有者可以取消或删除评估任务");
};

export async function cancelEvalRun(ctx: Context, id: string): Promise<void> {
  requireEdit(ctx);
  const run = await evalRunFor(ctx, id);
  if (run.kind === "auto") fail(400, "自动评估不能在这里取消，请在 Agent 的评估设置里关闭");
  assertRunOwner(ctx, run);
  await transaction(async () => {
    await lockRun(run.id);
    await repo(EvalRuns).update({ id: run.id, status: "running" }, { status: "cancelled", finishedAt: now() });
    await repo(EvalResults).update({ evalRunId: run.id, status: "pending" }, { status: "cancelled", finishedAt: now() });
  });
  // 正在重跑的 Agent 运行一并停止（处理中的行收尾时看到任务已取消，记为取消）
  const running = await repo(EvalResults).find({ where: { evalRunId: run.id, status: "running" }, select: { id: true, sourceRunId: true, caseId: true } });
  const { cancelKumiRun } = await import("../engine/wiring");
  for (const r of running) if (r.caseId && r.sourceRunId) await cancelKumiRun({ ...ctx, system: true }, r.sourceRunId).catch(() => undefined);
  await refreshRun(run.id);
}

/** 删除评估任务：结果一并删除；评估集重跑时建的评估会话也删掉（它们只为这次评估存在，留下会被当成真实记录） */
export async function deleteEvalRun(ctx: Context, id: string): Promise<void> {
  requireEdit(ctx);
  const run = await evalRunFor(ctx, id);
  assertRunOwner(ctx, run);
  if (run.status === "running" && run.kind !== "auto") await cancelEvalRun(ctx, id);
  const evalSessions = run.kind === "dataset" ? (await repo(EvalResults).find({ where: { evalRunId: run.id, caseId: Not(IsNull()) }, select: { id: true, sessionId: true } })).map((r) => r.sessionId).filter((x): x is string => !!x) : [];
  await transaction(async () => {
    await repo(EvalResults).delete({ evalRunId: run.id });
    await repo(EvalRuns).delete({ id: run.id });
  });
  for (const sid of new Set(evalSessions)) await purgeAsset({ ...ctx, system: true, role: "owner" }, sid).catch((e) => console.warn("[evals] 删除评估会话失败：" + (e instanceof Error ? e.message : String(e))));
}

/** 看得到这个 Agent 才能看它的评估任务 */
async function evalRunFor(ctx: Context, id: string): Promise<EvalRunRow> {
  const run = await repo(EvalRuns).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!run) fail(404, "评估任务不存在");
  await resource(ctx, run!.agentId, "agent").catch(() => fail(404, "评估任务不存在"));
  return run!;
}

export type EvalRunView = Omit<EvalRunRow, "config" | "summary"> & {
  config: RunConfig;
  summary: EvalRunSummary;
  agentName: string;
  previous?: { id: string; createdAt: number; summary: EvalRunSummary } | null;
  /** 评估集回归：逐条与加入时的分数、与上一次相比的改善 / 退步 / 持平条数（K-18）；其他类型为 null */
  comparison?: { baseline: ToneTally | null; previous: ToneTally | null } | null;
};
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
  /** 期望界面（评估集用例的 expectedUi）；看不到输入时为空 */
  expectedUi?: string[];
  /** 实际出的界面（卡片类型、提问、预览）；看不到会话时为空 */
  ui?: { signals: string[] } | null;
  scores: MetricResult[];
  passed: boolean | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  /** 回答、工具、评判理由只给看得到那个会话的人；看不到时只有分数 */
  hidden: boolean;
  /** 输入与期望输出也看不到（真实记录看不到会话；评估集重跑看不到评估集） */
  inputHidden: boolean;
  /** 评估集回归：与这条用例加入评估集时的分数相比（at 是那次评估的时间） */
  vsBaseline?: (ScoreCompare & { at: number }) | null;
  /** 评估集回归：与上一次重跑同一用例相比 */
  vsPrevious?: ScoreCompare | null;
};

const runView = (r: EvalRunRow, agentName: string): EvalRunView => ({ ...r, config: JSON.parse(r.config || "{}"), summary: JSON.parse(r.summary || "{}"), agentName });

export const EVAL_RUN_KINDS = ["records", "dataset", "auto"] as const;
export const EVAL_RUN_STATUSES = ["running", "completed", "cancelled"] as const;
type RunsCursor = { c: number; id: string };

/**
 * 评估任务列表（规模化审查 S-50）：新的在前，游标分页（第一页带总数）；按 Agent、类型、状态筛选。
 * 只列看得到的 Agent 的任务（与以前一样，在 SQL 里按看得到的 Agent 缩小范围，分页才准）。
 */
export async function listEvalRuns(
  ctx: Context,
  q: { agentId?: string; kind?: string; status?: string; limit?: number; cursor?: string | null },
): Promise<{ items: EvalRunView[]; nextCursor: string | null; total?: number }> {
  const agents = new Map((await resources(ctx, "agent")).map((a) => [a.id, a.name]));
  if (q.agentId && !agents.has(q.agentId)) fail(404, "Agent 不存在");
  if (q.kind && !(EVAL_RUN_KINDS as readonly string[]).includes(q.kind)) fail(400, "评估类型不正确");
  if (q.status && !(EVAL_RUN_STATUSES as readonly string[]).includes(q.status)) fail(400, "评估状态不正确");
  let cursor: RunsCursor | null = null;
  if (q.cursor) {
    try {
      cursor = JSON.parse(Buffer.from(q.cursor, "base64url").toString("utf8"));
    } catch {
      cursor = null;
    }
    if (!cursor || !Number.isFinite(cursor.c) || typeof cursor.id !== "string") fail(400, "翻页参数无效，请刷新后重试");
  }
  const limit = Math.min(100, Math.max(1, q.limit ?? 50));
  const base = () => {
    const qb = repo(EvalRuns).createQueryBuilder("r").where("r.workspaceId = :ws", { ws: ctx.workspaceId });
    const ids = q.agentId ? [q.agentId] : [...agents.keys()];
    qb.andWhere("r.agentId IN (:...ids)", { ids: ids.length ? ids : ["-"] });
    if (q.kind) qb.andWhere("r.kind = :kind", { kind: q.kind });
    if (q.status) qb.andWhere("r.status = :status", { status: q.status });
    return qb;
  };
  const qb = base();
  if (cursor) qb.andWhere("(r.createdAt < :c OR (r.createdAt = :c AND r.id < :cid))", { c: cursor.c, cid: cursor.id });
  const rows = await qb.orderBy("r.createdAt", "DESC").addOrderBy("r.id", "DESC").take(limit + 1).getMany();
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify({ c: Number(last.createdAt), id: last.id })).toString("base64url") : null;
  return { items: page.map((r) => runView(r, agents.get(r.agentId)!)), nextCursor, ...(cursor ? {} : { total: await base().getCount() }) };
}

/**
 * 结果的可见范围（终审 I1 / I2）：
 * - 回答、调用的工具、评判理由（理由常常引用对话内容）：要能看到那次运行所在的会话——真实记录是用户的会话，
 *   评估集重跑是发起人的评估会话（回答可能用到发起人的个人记忆与数据）；看不到时只有分数。
 * - 输入、期望输出：真实记录同上；评估集重跑要能看到那个评估集。
 */
async function resultViews(ctx: Context, run: { kind: string; setId: string | null }, rows: EvalResultRow[]): Promise<EvalResultView[]> {
  const visible = await visibleSessionIds(ctx, rows.map((r) => r.sessionId ?? ""));
  const setVisible = run.kind === "dataset" && run.setId ? (await visibleSessionIds(ctx, [run.setId])).has(run.setId) : false;
  return rows.map((r) => {
    const d = JSON.parse(r.data || "{}");
    const hidden = !!r.sessionId && !visible.has(r.sessionId);
    const inputHidden = run.kind === "dataset" ? !setVisible : hidden;
    const scores = (JSON.parse(r.scores || "[]") as MetricResult[]).map((m) => (hidden ? (({ reason: _r, error: _e, ...rest }) => ({ ...rest, ...(m.error ? { error: msg("评判出错") } : {}) }))(m) : m));
    return {
      id: r.id,
      status: r.status,
      caseId: r.caseId,
      ...(d.index ? { index: d.index } : {}),
      sourceRunId: hidden ? null : r.sourceRunId,
      sessionId: hidden ? null : r.sessionId,
      input: inputHidden ? "" : r.input,
      actualOutput: hidden ? "" : r.actualOutput,
      expectedOutput: inputHidden ? "" : r.expectedOutput,
      toolsCalled: hidden ? [] : ((d.toolsCalled ?? []) as { name: string }[]).map((t) => ({ name: t.name })),
      ...(!inputHidden && d.expectedUi?.length ? { expectedUi: d.expectedUi as string[] } : {}),
      ui: hidden ? null : uiOf(r),
      scores,
      passed: r.passed,
      error: hidden && r.error ? msg("运行或评判出错") : r.error,
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
      hidden,
      inputHidden,
    };
  });
}

/** 结果行上记的实际界面（uiStats 列）；还没评完、或评估在这一列加上之前的为 null */
function uiOf(r: Pick<EvalResultRow, "uiStats">): UiObserved | null {
  try {
    return r.uiStats ? (JSON.parse(r.uiStats) as UiObserved) : null;
  } catch {
    return null;
  }
}

/**
 * 一个评估任务与它的结果。changedSince（运行中轮询，规模化审查 S-52）：只给这之后结束的与正在处理的结果
 * （partial: true，不算对比），前端按 id 合并；asOf 是这次查询的时间，下一次轮询带上它。
 */
export async function getEvalRun(
  ctx: Context,
  id: string,
  o: { changedSince?: number } = {},
): Promise<EvalRunView & { results: EvalResultView[]; asOf: number; partial?: true }> {
  const asOf = now();
  const run = await evalRunFor(ctx, id);
  const agent = await resource(ctx, run.agentId, "agent");
  if (o.changedSince !== undefined) {
    const changed = await repo(EvalResults)
      .createQueryBuilder("x")
      .where("x.evalRunId = :id", { id: run.id })
      .andWhere("(x.finishedAt >= :since OR x.status = 'running')", { since: o.changedSince })
      .orderBy("x.createdAt", "ASC")
      .take(1000)
      .getMany();
    return { ...runView(run, agent.name), results: await resultViews(ctx, run, changed), asOf, partial: true };
  }
  const rows = await repo(EvalResults).find({ where: { evalRunId: run.id }, order: { createdAt: "ASC" }, take: run.kind === "auto" ? 500 : 1000 });
  // 上一次：同一 Agent、同一类（评估集重跑还要同一评估集）、已完成的
  const prev = await repo(EvalRuns).findOne({
    where: { workspaceId: ctx.workspaceId, agentId: run.agentId, kind: run.kind, status: "completed", createdAt: LessThan(run.createdAt), ...(run.setId ? { setId: run.setId } : {}) },
    order: { createdAt: "DESC" },
  });
  const views = await resultViews(ctx, run, rows);
  let comparison: EvalRunView["comparison"] = null;
  if (run.kind === "dataset") {
    const before = new Map<string, MetricResult[]>();
    if (prev)
      for (const p of await repo(EvalResults).find({ where: { evalRunId: prev.id, status: "done" }, select: { id: true, caseId: true, scores: true } }))
        if (p.caseId) before.set(p.caseId, JSON.parse(p.scores || "[]"));
    let anyBaseline = false;
    views.forEach((v, i) => {
      const base = (JSON.parse(rows[i].data || "{}").baseline ?? null) as CaseBaseline | null;
      if (base) anyBaseline = true;
      const now = v.status === "done" ? (JSON.parse(rows[i].scores || "[]") as MetricResult[]) : [];
      const vb = base ? compareScores(base.scores, now) : null;
      v.vsBaseline = vb && base ? { ...vb, at: base.at } : null;
      const p = v.caseId ? before.get(v.caseId) : undefined;
      v.vsPrevious = p ? compareScores(p, now) : null;
    });
    comparison = {
      baseline: anyBaseline ? tallyTones(views.map((v) => v.vsBaseline?.tone)) : null,
      previous: prev ? tallyTones(views.map((v) => v.vsPrevious?.tone)) : null,
    };
  }
  return {
    ...runView(run, agent.name),
    previous: prev && run.kind !== "auto" ? { id: prev.id, createdAt: prev.createdAt, summary: JSON.parse(prev.summary || "{}") } : null,
    comparison,
    results: views,
    asOf,
  };
}

/** 一条评估结果的分数作为用例基线（打完分的才有） */
const baselineOfRow = (row: EvalResultRow): CaseBaseline | undefined =>
  row.status === "done" ? baselineOf({ scores: JSON.parse(row.scores || "[]"), passed: row.passed, at: row.finishedAt ?? row.createdAt, evalRunId: row.evalRunId }) : undefined;

/**
 * 闭环：一条评估结果变成评估集用例。没给期望输出时，只有这次评估通过才用这次回答当期望输出——
 * 低分回答当标准会让「正确性」奖励错误（K-16）。用例记下这次的分数，回归时逐条对比（K-18）。
 */
export async function resultToSet(ctx: Context, resultId: string, b: { setId: string; expectedOutput?: string }): Promise<Resource & { added: number; skipped: number }> {
  requireEdit(ctx);
  const row = await repo(EvalResults).findOne({ where: { id: resultId, workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "评估结果不存在");
  const run = await evalRunFor(ctx, row!.evalRunId);
  const [view] = await resultViews(ctx, run, [row!]);
  if (view.hidden || view.inputHidden || !view.input) fail(403, "你看不到这条记录的对话内容，不能加入评估集");
  const d = JSON.parse(row!.data || "{}");
  const tools = [...new Set(((d.toolsCalled ?? []) as { name: string }[]).map((t) => t.name))];
  return appendEvalSetCases(ctx, b.setId, [
    {
      input: view.input.slice(0, 8000),
      ...(d.expectedUi?.length ? { expectedUi: d.expectedUi } : {}),
      ...(b.expectedOutput !== undefined ? (b.expectedOutput.trim() ? { expectedOutput: b.expectedOutput } : {}) : row!.passed === true && view.actualOutput ? { expectedOutput: view.actualOutput.slice(0, 20_000) } : {}),
      ...(tools.length ? { expectedTools: tools.slice(0, 30) } : {}),
      ...(row!.sourceRunId ? { sourceRunId: row!.sourceRunId } : {}),
      ...(baselineOfRow(row!) ? { baseline: baselineOfRow(row!) } : {}),
    },
  ]);
}

/**
 * 闭环：直接把一次运行记录加入评估集。不知道这次回答好不好，所以不默认当期望输出（K-16）；
 * 这次运行评过分的话，用最近一次的分数作基线（K-18）。
 */
export async function runToSet(ctx: Context, runId: string, b: { setId: string; expectedOutput?: string }): Promise<Resource & { added: number; skipped: number }> {
  requireEdit(ctx);
  const rec = await recordOfRun(ctx, runId);
  if (!rec.input) fail(400, "这次运行没有用户输入");
  const tools = [...new Set((rec.toolsCalled ?? []).map((t) => t.name))];
  const scored = await repo(EvalResults).findOne({ where: { workspaceId: ctx.workspaceId, sourceRunId: runId, caseId: IsNull(), status: "done" }, order: { finishedAt: "DESC" } });
  const baseline = scored ? baselineOfRow(scored) : undefined;
  return appendEvalSetCases(ctx, b.setId, [
    {
      input: rec.input.slice(0, 8000),
      ...(b.expectedOutput?.trim() ? { expectedOutput: b.expectedOutput } : {}),
      ...(tools.length ? { expectedTools: tools.slice(0, 30) } : {}),
      sourceRunId: runId,
      ...(baseline ? { baseline } : {}),
    },
  ]);
}

// ---------------- 自动评估 ----------------

/** defaultSetId：这个 Agent 的默认评估集（起草生成的用例写在这里；质量页签显示、一键评估）；没有时 null */
export type EvalPolicy = { agentId: string; enabled: boolean; samplePercent: number; metrics: MetricSpec[]; judge: Partial<JudgeConfig>; defaultSetId: string | null };

export async function getPolicy(ctx: Context, agentId: string): Promise<EvalPolicy> {
  await resource(ctx, agentId, "agent");
  const row = await repo(EvalPolicies).findOne({ where: { agentId, workspaceId: ctx.workspaceId } });
  return {
    agentId,
    enabled: !!row?.enabled,
    samplePercent: row?.samplePercent ?? 20,
    metrics: row ? JSON.parse(row.metrics || "[]") : DEFAULT_RECORD_METRICS,
    judge: row ? JSON.parse(row.judge || "{}") : {},
    defaultSetId: row?.defaultSetId ?? null,
  };
}

export async function savePolicy(ctx: Context, agentId: string, b: { enabled: boolean; samplePercent: number; metrics?: unknown; judge?: Partial<JudgeConfig> }): Promise<EvalPolicy> {
  requireEdit(ctx);
  // 打开自动评估要套餐含评估（计费 B4）；关掉不拦
  if (b.enabled) await requireEntitlement(ctx, "evals");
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

/** 起草生成的评估集的名字与说明（中文是键，按发起人的语言写入） */
export const DRAFT_SET_NAME = msg("「{name}」的测试用例");
export const DRAFT_SET_DESCRIPTION = msg("起草生成，可修改。新建 Agent 时按描述生成的典型输入与期望要点。");

/**
 * 新建 Agent 时起草生成的评估用例（2026-10-10）：写进一份新的评估集、记成这个 Agent 的默认评估集，建好就能评估。
 * 用例带 tags: ["draft"]（评估集页标「起草生成，可修改」）。要能编辑这个 Agent；已有默认评估集时追加进去，不另建。
 */
export async function createDraftEvalSet(ctx: Context, agentId: string, cases: { input: string; expected?: string }[], name: string, description: string): Promise<Resource> {
  requireEdit(ctx);
  const a = await resource(ctx, agentId, "agent");
  if (a.permission !== "edit" && a.permission !== "manage") fail(403, "你对这个 Agent 只有查看权限");
  const list = cases.map((c) => ({ input: c.input, ...(c.expected?.trim() ? { expectedOutput: c.expected.trim() } : {}), tags: [DRAFT_CASE_TAG] }));
  const current = (await repo(EvalPolicies).findOne({ where: { agentId, workspaceId: ctx.workspaceId } }))?.defaultSetId;
  if (current) {
    const existing = await getEvalSet(ctx, current).catch(() => null);
    if (existing) return appendEvalSetCases(ctx, current, list, { duplicates: "skip" });
  }
  const set = await createEvalSet(ctx, { name: name.slice(0, 120), description, cases: list });
  await transaction(async () => {
    const exists = await repo(EvalPolicies).existsBy({ agentId });
    if (exists) await repo(EvalPolicies).update({ agentId, workspaceId: ctx.workspaceId }, { defaultSetId: set.id, updatedBy: ctx.userId, updatedAt: now() });
    else
      await repo(EvalPolicies).insert({ agentId, workspaceId: ctx.workspaceId, enabled: false, samplePercent: 20, metrics: JSON.stringify(DEFAULT_RECORD_METRICS), judge: "{}", updatedBy: ctx.userId, updatedAt: now(), defaultSetId: set.id });
  });
  return set;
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
  // 降级到不含评估的套餐后，已开的自动评估不再发起新的评估（只拦新建，已有结果照常看）
  if (!(await entitlements(e.workspaceId)).evals) return false;
  if ((await evalSessionIds(e.workspaceId, [e.sessionId])).size) return false;
  // 运行的用户不是成员（应用、公开链接发起的运行等）：取不到它的记录权限，不评
  if (!(await authorize(e.userId, e.workspaceId).catch(() => null))) return false;
  // 指标与评判模型在入队时按当前策略定下来（终审 I10：改了策略立即生效，不用等到第二天）
  const owner = await authorize(policy.updatedBy, e.workspaceId).catch(() => null);
  const judge = owner ? await resolveJudge(owner, JSON.parse(policy.judge || "{}")).catch(() => null) : null;
  if (!judge) return false;
  const metrics = JSON.parse(policy.metrics || "[]") as MetricSpec[];
  const day = dayOf(now());
  let run = await repo(EvalRuns).findOne({ where: { agentId: e.agentId, day } });
  if (!run) {
    const fresh: EvalRunRow = {
      id: newId("evrun"),
      workspaceId: e.workspaceId,
      kind: "auto",
      agentId: e.agentId,
      setId: null,
      day,
      config: JSON.stringify({ metrics, judge } satisfies RunConfig),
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
    blankResult({ evalRunId: run.id, workspaceId: e.workspaceId, agentId: e.agentId, sourceRunId: e.runId, sessionId: e.sessionId, data: JSON.stringify({ actor: e.userId, metrics, judge }) }),
  );
  kick();
  return true;
}
// 返回 promise（不 void）：停机 / 测试关库前 runHooksSettled 要能等到它
onRunFinished(async (e) => void (await maybeAutoEval(e)));

// ---------------- 质量 ----------------

export type AgentQuality = {
  agentId: string;
  agentName: string;
  evaluated: number;
  passRate: number | null;
  metrics: Record<string, { name: string; avg: number | null; n: number }>;
  daily: { day: string; n: number; passRate: number | null }[];
  /** 评估集回归（单独统计，不算进真实运行的质量） */
  regression: { evaluated: number; passRate: number | null };
  /** 卡片数字有出处的比例（真实运行里带数字的卡片，按天）；没有带数字的卡片时为 null */
  cardGrounding: { rate: number; verified: number; checked: number; daily: { day: string; rate: number; verified: number; checked: number }[] } | null;
  /** 指标口径一致的比例（真实运行里标了本体指标名的数字，按天）；没有这类数字时为 null */
  metricConsistency: { rate: number; consistent: number; labeled: number; daily: { day: string; rate: number; consistent: number; labeled: number }[] } | null;
  low: EvalResultView[];
  policy: { enabled: boolean; samplePercent: number };
};

export async function agentQuality(ctx: Context, agentId: string, days = 30, o: { withDetail?: boolean } = { withDetail: true }): Promise<AgentQuality> {
  const agent = await resource(ctx, agentId, "agent");
  const since = now() - Math.max(1, Math.min(180, days)) * 86_400_000;
  // 只取打分需要的列（不读输入、回答这些大字段）
  const all = await repo(EvalResults)
    .createQueryBuilder("r")
    .select(["r.id", "r.scores", "r.passed", "r.createdAt", "r.sourceRunId", "r.caseId", "r.uiStats"])
    .where("r.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("r.agentId = :agent", { agent: agent.id })
    .andWhere("r.status = :st", { st: "done" })
    .andWhere("r.createdAt >= :since", { since })
    .orderBy("r.createdAt", "DESC")
    .addOrderBy("r.id", "DESC")
    .limit(5000)
    .getMany();
  // K-44：真实运行（含自动评估）同一条运行记录只算最近一次评分；评估集回归单独统计，不混进真实质量
  const seen = new Set<string>();
  const rows = all.filter((r) => {
    if (r.caseId) return false;
    if (!r.sourceRunId) return true;
    if (seen.has(r.sourceRunId)) return false;
    seen.add(r.sourceRunId);
    return true;
  });
  const regressionRows = all.filter((r) => r.caseId);
  const metrics: AgentQuality["metrics"] = {};
  const byDay = new Map<string, { n: number; passed: number }>();
  const cardDays = new Map<string, { verified: number; checked: number }>();
  const metricDays = new Map<string, { consistent: number; labeled: number }>();
  for (const r of rows) {
    const ui = uiOf(r);
    if (ui?.metricLabeled) {
      const c = metricDays.get(dayOf(r.createdAt)) ?? { consistent: 0, labeled: 0 };
      c.consistent += Math.min(ui.metricLabeled, ui.metricConsistent ?? 0);
      c.labeled += ui.metricLabeled;
      metricDays.set(dayOf(r.createdAt), c);
    }
    if (ui && ui.verified + ui.degraded > 0) {
      const c = cardDays.get(dayOf(r.createdAt)) ?? { verified: 0, checked: 0 };
      c.verified += ui.verified;
      c.checked += ui.verified + ui.degraded;
      cardDays.set(dayOf(r.createdAt), c);
    }
    const d = byDay.get(dayOf(r.createdAt)) ?? { n: 0, passed: 0 };
    d.n++;
    if (r.passed) d.passed++;
    byDay.set(dayOf(r.createdAt), d);
    for (const m of JSON.parse(r.scores || "[]") as MetricResult[]) {
      if (m.skipped || m.error || m.score === undefined) continue;
      const x = (metrics[m.id] ??= { name: m.name, avg: 0, n: 0 });
      x.avg = (x.avg! * x.n + m.score) / (x.n + 1);
      x.n++;
    }
  }
  let low: EvalResultView[] = [];
  if (o.withDetail) {
    // 最近未通过：只取「这条记录最近一次评分」里没通过的
    const latestLow = new Set(rows.filter((r) => r.passed === false).map((r) => r.id));
    const lowRows = latestLow.size
      ? await repo(EvalResults).find({ where: { id: In([...latestLow].slice(0, 200)) }, order: { createdAt: "DESC" }, take: 20 })
      : [];
    const runs = new Map((await repo(EvalRuns).find({ where: { id: In([...new Set(lowRows.map((r) => r.evalRunId))].concat("_")) }, select: { id: true, kind: true, setId: true } })).map((r) => [r.id, r]));
    // 按所属任务分组批量判断可见范围
    for (const [runId, group] of groupBy(lowRows, (r) => r.evalRunId)) low.push(...(await resultViews(ctx, runs.get(runId) ?? { kind: "records", setId: null }, group)));
    low = low.sort((a, b) => b.createdAt - a.createdAt);
  }
  const policy = await repo(EvalPolicies).findOne({ where: { agentId: agent.id, workspaceId: ctx.workspaceId } });
  return {
    agentId: agent.id,
    agentName: agent.name,
    evaluated: rows.length,
    passRate: rows.length ? rows.filter((r) => r.passed).length / rows.length : null,
    metrics,
    daily: [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, n: v.n, passRate: v.n ? v.passed / v.n : null })),
    regression: { evaluated: regressionRows.length, passRate: regressionRows.length ? regressionRows.filter((r) => r.passed).length / regressionRows.length : null },
    cardGrounding: cardGroundingOf(cardDays),
    metricConsistency: metricConsistencyOf(metricDays),
    low,
    policy: { enabled: !!policy?.enabled, samplePercent: policy?.samplePercent ?? 20 },
  };
}

function cardGroundingOf(days: Map<string, { verified: number; checked: number }>): AgentQuality["cardGrounding"] {
  if (!days.size) return null;
  const daily = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, rate: v.verified / v.checked, ...v }));
  const verified = daily.reduce((n, d) => n + d.verified, 0);
  const checked = daily.reduce((n, d) => n + d.checked, 0);
  return { rate: verified / checked, verified, checked, daily };
}

function metricConsistencyOf(days: Map<string, { consistent: number; labeled: number }>): AgentQuality["metricConsistency"] {
  if (!days.size) return null;
  const daily = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, rate: v.consistent / v.labeled, ...v }));
  const consistent = daily.reduce((n, d) => n + d.consistent, 0);
  const labeled = daily.reduce((n, d) => n + d.labeled, 0);
  return { rate: consistent / labeled, consistent, labeled, daily };
}

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
}

export async function overview(ctx: Context, days = 7): Promise<{ status: EvalStatus; agents: Omit<AgentQuality, "low" | "daily">[] }> {
  // 主助手 Kumi 不出现在质量概览的 Agent 列表里（它有自己的设置页）
  const settings = (await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } }))?.settings;
  const builders = new Set(hiddenAgentIdsOf(settings));
  const agents = (await resources(ctx, "agent")).filter((a) => !builders.has(a.id));
  const out: Omit<AgentQuality, "low" | "daily">[] = [];
  for (const a of agents) {
    const { low: _l, daily: _d, ...q } = await agentQuality(ctx, a.id, days, { withDetail: false });
    out.push(q);
  }
  return { status: await evalStatus(ctx), agents: out };
}

// ---------------- 运行器 ----------------

const CONCURRENCY = Math.max(1, Number(process.env.EVAL_CONCURRENCY) || 3);
const STALE_MS = Math.max(30_000, Number(process.env.EVAL_STALE_MS) || 3 * 60_000);
const MAX_ATTEMPTS = 3;
/** 运行并发满了（429）/ 服务排空中（503）：延后再试，不算一次失败 */
const RETRY_BACKOFF_MS = Math.max(1000, Number(process.env.EVAL_RETRY_BACKOFF_MS) || 30_000);
let active = 0;
let ticking = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
/** 等队列清空的（测试用）：只由登记之后才开始的 tick 判定清空——之前开始的 tick 看到的是旧状态 */
let idleWaiters: { after: number; resolve: () => void }[] = [];
let tickSeq = 0;

function kick(): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void tick(), 0);
}

/** 启动运行器（服务启动后调用一次；返回停止函数，排空时调用）。测试里也用它，配合 _drainEvals 等待队列清空。 */
export function startEvalRunner(): () => void {
  started = true;
  kick();
  return () => {
    started = false;
    if (timer) clearTimeout(timer);
  };
}

/** 本进程是否已经接管过本实例号上一代进程遗留的评估条目（每个进程启动后做一次） */
let ownLeftoverReclaimed = false;

/**
 * 启动时立即接管本实例号上一代进程遗留的「处理中」条目（稳定性审查 M1）：以前要等心跳过期（EVAL_STALE_MS，缺省 3 分钟）才放回队列。
 * 认得出是遗留的：instanceId 是本实例、心跳停在本进程启动之前（本进程认领的条目心跳都晚于启动时刻）。别的实例的不动；
 * 发现同一个 INSTANCE_ID 另有活进程时（instance.ts）也不动——那些可能是它正在处理的，交给心跳过期回收。
 * 返回放回队列的条数（重试次数用完的直接记为出错）。
 */
export async function reclaimOwnLeftoverEvals(): Promise<number> {
  if (instanceIdConflictSeen()) return 0;
  const leftover = { status: "running", instanceId: INSTANCE_ID, heartbeatAt: LessThan(instanceProcessStartedAt()) };
  const r = await repo(EvalResults).update({ ...leftover, attempts: LessThan(MAX_ATTEMPTS) }, { status: "pending", instanceId: null, heartbeatAt: null });
  const dead = await repo(EvalResults).find({ where: leftover, select: { id: true, evalRunId: true } });
  for (const d of dead) {
    const u = await repo(EvalResults).update({ id: d.id, ...leftover }, { status: "error", error: msg("多次中断，已放弃"), finishedAt: now() });
    if (u.affected) await refreshRun(d.evalRunId);
  }
  return r.affected ?? 0;
}

async function tick(): Promise<void> {
  timer = undefined;
  // 同一时刻只跑一个 tick：并发的 tick 各自按旧的空位认领，会超出并发上限（终审 I6）
  if (ticking) {
    if (started) timer = setTimeout(() => void tick(), 200);
    return;
  }
  ticking = true;
  const seq = ++tickSeq;
  try {
    // 心跳过期的（实例崩溃 / 重启）放回队列；重试次数用完的记为出错
    // 本实例上一代进程遗留的：启动后立即放回队列（等启动接管的观察结束——确认没有同 id 的活进程——再做，只做一次）
    if (!ownLeftoverReclaimed && !startupObservationPending()) {
      const n = await reclaimOwnLeftoverEvals();
      ownLeftoverReclaimed = true;
      if (n) console.warn(`[evals] 接着处理上次退出时没做完的 ${n} 条评估`);
    }
    const stale = now() - STALE_MS;
    await repo(EvalResults).update({ status: "running", heartbeatAt: LessThan(stale), attempts: LessThan(MAX_ATTEMPTS) }, { status: "pending", instanceId: null, heartbeatAt: null });
    const dead = await repo(EvalResults).find({ where: { status: "running", heartbeatAt: LessThan(stale) }, select: { id: true, evalRunId: true } });
    for (const d of dead) {
      const r = await repo(EvalResults).update({ id: d.id, status: "running", heartbeatAt: LessThan(stale) }, { status: "error", error: msg("多次中断，已放弃"), finishedAt: now() });
      if (r.affected) await refreshRun(d.evalRunId);
    }
    // 排空中（服务升级）不认领新的：评估集重跑要发起 Agent 运行，排空期间会被拒绝
    if (!isDraining() && active < CONCURRENCY) {
      const t0 = now();
      const candidates = await repo(EvalResults)
        .createQueryBuilder("r")
        .select(["r.id"])
        .where("r.status = :st", { st: "pending" })
        // 待处理行的 heartbeatAt 是「不早于」：被限流延后的行到时间才认领
        .andWhere("(r.heartbeatAt IS NULL OR r.heartbeatAt <= :t)", { t: t0 })
        .orderBy("r.createdAt", "ASC")
        .limit(CONCURRENCY - active)
        .getMany();
      for (const c of candidates) {
        if (active >= CONCURRENCY) break;
        const claimed = await retryConflict(() =>
          repo(EvalResults)
            .createQueryBuilder()
            .update()
            .set({ status: "running", instanceId: INSTANCE_ID, heartbeatAt: now(), attempts: () => `${quoteCol("attempts")} + 1` })
            .where("id = :id AND status = :st", { id: c.id, st: "pending" })
            .execute(),
        );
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
  } finally {
    ticking = false;
  }
  if (active === 0 && idleWaiters.some((w) => w.after < seq) && !(await repo(EvalResults).existsBy({ status: "pending" }).catch(() => false))) {
    const ready = idleWaiters.filter((w) => w.after < seq);
    idleWaiters = idleWaiters.filter((w) => w.after >= seq);
    for (const w of ready) w.resolve();
  }
  if (started && !timer) timer = setTimeout(() => void tick(), active ? 1000 : 2000);
}
/** 列名按方言加引号 */
function quoteCol(c: string): string {
  return getDataSource().driver.escape(c);
}

/** 测试用：等队列处理完（被延后的行不等） */
export function _drainEvals(timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("评估队列没有在时限内清空")), timeoutMs);
    idleWaiters.push({
      after: tickSeq,
      resolve: () => {
        clearTimeout(t);
        resolve();
      },
    });
    kick();
  });
}

async function heartbeat(id: string): Promise<void> {
  await retryConflict(() => repo(EvalResults).update({ id, status: "running", instanceId: INSTANCE_ID }, { heartbeatAt: now() }));
}

/** 运行限流 / 排空：放回队列，延后一段时间再认领，不算一次尝试 */
class RetryLater extends Error {}
/** 积分用完（计费 B3）：Agent 运行在透支用光时被停下（评估运行不进收尾轮） */
class CreditsOut extends Error {}
const CREDITS_OUT_ERROR = msg("积分已用完");
const CREDITS_SKIPPED_ERROR = msg("积分已用完，剩下的用例没有评估");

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
    // 自动评估的指标与评判模型在入队时定下（行上），其余跟着任务
    const metrics: MetricSpec[] = d.metrics ?? config.metrics;
    const judgeCfg: JudgeConfig = d.judge ?? config.judge;
    let sourceRunId = row.sourceRunId;
    if (row.caseId) sourceRunId = await ensureCaseRun(ctx, run, row, d);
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
      ...(d.expectedUi?.length ? { expectedUi: d.expectedUi } : {}),
      ...(d.expectedMetrics?.length ? { expectedMetrics: d.expectedMetrics } : {}),
      ...(d.expectedAction ? { expectedAction: d.expectedAction } : {}),
      ...(rec.ui ? { ui: rec.ui } : {}),
      // 发布门槛表：期望来自用例，运行记录（工具、出处、actions 行、卡片）来自这次运行
      ...(d.gate ? { gate: d.gate } : {}),
      ...(rec.trace ? { trace: rec.trace } : {}),
    };
    const judge = await makeJudge(await completerFor(ctx, judgeCfg, { evalRunId: run.id, agentId: run.agentId, ...(config.meterSource ? { source: config.meterSource } : {}) }), judgeCfg.model || judgeCfg.providerId);
    const scores = await scoreCase(c, metrics, judge);
    // 评判出错（模型不可用、回复不合格式）不是 Agent 的质量问题：这一行记为出错，不进通过率
    const judgeError = scores.find((m) => m.error)?.error;
    const latest = await repo(EvalRuns).findOne({ where: { id: run.id }, select: { id: true, status: true } });
    await retryConflict(() => repo(EvalResults).update(
      { id, status: "running" },
      {
        status: latest?.status === "cancelled" ? "cancelled" : judgeError ? "error" : "done",
        sourceRunId,
        sessionId: rec.sessionId,
        input: c.input,
        actualOutput: c.actualOutput,
        data: JSON.stringify({ ...d, toolsCalled: c.toolsCalled, retrievalContext: c.retrievalContext }),
        scores: JSON.stringify(scores),
        // 实际出的界面：结果里展示，质量页按天统计卡片数字有出处的比例
        uiStats: c.ui ? JSON.stringify(c.ui) : null,
        passed: judgeError ? null : casePassed(scores),
        error: judgeError ? msg("评判出错") : null,
        finishedAt: now(),
      },
    ));
  } catch (e) {
    if (isSerializationFailure(e)) {
      // 处理途中撞上数据库并发冲突（重试也没过）：放回队列马上再来，不算一次尝试，也不记成出错
      await retryConflict(() =>
        repo(EvalResults)
          .createQueryBuilder()
          .update()
          .set({ status: "pending", instanceId: null, heartbeatAt: null, attempts: () => `${quoteCol("attempts")} - 1` })
          .where("id = :id AND status = :st", { id, st: "running" })
          .execute(),
      ).catch(() => undefined);
    } else if (e instanceof CreditsOut || isCreditsExhausted(e)) {
      // 积分用完（Agent 运行开始前 / 运行中透支用光 / 评判前）：这一条记「积分已用完」，这次评估任务剩下的用例跳过（设计 3.4）
      await retryConflict(() => repo(EvalResults).update({ id, status: "running" }, { status: "error", passed: null, error: CREDITS_OUT_ERROR, finishedAt: now() })).catch(() => undefined);
      await retryConflict(() => repo(EvalResults).update({ evalRunId: row.evalRunId, status: "pending" }, { status: "error", passed: null, error: CREDITS_SKIPPED_ERROR, finishedAt: now() })).catch(() => undefined);
    } else if (e instanceof RetryLater) {
      await repo(EvalResults)
        .createQueryBuilder()
        .update()
        .set({ status: "pending", instanceId: null, heartbeatAt: now() + RETRY_BACKOFF_MS, attempts: () => `${quoteCol("attempts")} - 1` })
        .where("id = :id AND status = :st", { id, st: "running" })
        .execute()
        .catch(() => undefined);
    } else {
      const latest = await repo(EvalRuns).findOne({ where: { id: row.evalRunId }, select: { id: true, status: true } }).catch(() => null);
      await retryConflict(() =>
        repo(EvalResults).update(
          { id, status: "running" },
          latest?.status === "cancelled" ? { status: "cancelled", finishedAt: now() } : { status: "error", passed: null, error: String((e as Error).message ?? e).slice(0, 1000), finishedAt: now() },
        ),
      ).catch(() => undefined);
    }
  } finally {
    clearInterval(hb);
    await refreshRun(row.evalRunId).catch(() => undefined);
  }
}

/**
 * 评估集一条的 Agent 运行：已有完成的运行就用它；上次的运行还在跑（实例重启后接手）就等它；
 * 上次没跑完（中断、失败、被取消）就在新会话里重跑——不把半截的回答当结果打分（终审 I4）。
 */
async function ensureCaseRun(ctx: Context, run: EvalRunRow, row: EvalResultRow, d: { index?: number }): Promise<string> {
  if (row.sourceRunId) {
    const prev = await repo(Runs).findOne({ where: { id: row.sourceRunId }, select: { id: true, status: true } });
    if (prev?.status === "completed") return prev.id;
    if (prev && RUNNING_STATUSES.includes(prev.status)) return waitCaseRun(ctx, run, row.sessionId!, prev.id);
  }
  return executeCase(ctx, run, row, d);
}

/** 新会话里让 Agent 回答这条用例（每次重跑都用新会话：上一次的对话不会混进来） */
async function executeCase(ctx: Context, run: EvalRunRow, row: EvalResultRow, d: { index?: number }): Promise<string> {
  const config = JSON.parse(run.config || "{}") as RunConfig;
  const agent = (await resource(ctx, run.agentId, "agent")) as Resource<AgentConfig>;
  const { createSession } = await import("../engine/sessions");
  const { runWithHarness } = await import("../engine/wiring");
  if (row.sessionId) await archiveSession(ctx, row.sessionId);
  const s = await createSession(ctx, agent.id, `${EVAL_SESSION_PREFIX}${(config.setName ?? "").slice(0, 60)} · ${d.index ?? ""}`.trim(), { kind: "eval" });
  // 先记下会话：自动评估据此跳过评估会话
  await repo(EvalResults).update({ id: row.id }, { sessionId: s.id, sourceRunId: null });
  let runId: string;
  try {
    ({ runId } = await runWithHarness(ctx, agent.id, s.id, row.input));
  } catch (e) {
    await archiveSession(ctx, s.id);
    const status = (e as { status?: number }).status;
    if (status === 429 || status === 503) throw new RetryLater();
    throw e;
  }
  await repo(EvalResults).update({ id: row.id }, { sourceRunId: runId });
  return waitCaseRun(ctx, run, s.id, runId);
}

// i18n-ignore：给模型看的拒绝原因
const EVAL_PREVIEW_REJECT = "评估运行：写操作不执行（预览已记录）。不要重试，直接说明你本来要做什么。";

/**
 * 评估运行里等人确认的、都带预览的写操作：以发起人身份拒绝（不执行），返回是否处理了。
 * 有不带预览的确认时不处理（照旧停止这次运行）；已经都处理过、运行还没醒来时也返回 true（接着等）。
 */
async function rejectPreviews(ctx: Context, runId: string): Promise<boolean> {
  const pending = await repo(Actions).find({ where: { runId, workspaceId: ctx.workspaceId, status: "awaiting_approval" }, select: { id: true, preview: true } });
  // 刚拒绝完、运行还没从等待里醒来：照样接着等
  if (!pending.length) return true;
  if (pending.some((a) => !a.preview)) return false;
  const { decideApproval } = await import("../engine/approval");
  for (const a of pending) await decideApproval(ctx, a.id, false, EVAL_PREVIEW_REJECT).catch(() => undefined);
  return true;
}

async function archiveSession(ctx: Context, sessionId: string): Promise<void> {
  await repo(Sessions).update({ id: sessionId, workspaceId: ctx.workspaceId }, { archived: true }).catch(() => undefined);
}

/** 等这条用例的 Agent 运行结束；需要人工确认的工具调用无法自动继续；不管结果如何，评估会话都归档 */
async function waitCaseRun(ctx: Context, run: EvalRunRow, sessionId: string, runId: string): Promise<string> {
  const { cancelKumiRun } = await import("../engine/wiring");
  // 运行自己按每条用例时限（只算干活的时间）停；这里的墙钟期限只是兜底：时限 + 等人（预览被自动拒绝）与收尾的余量
  const deadline = Date.now() + ((await evalCaseTimeoutSeconds(ctx.workspaceId)) + 120) * 1000;
  try {
    for (;;) {
      const r = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, status: true, error: true } });
      if (r && !RUNNING_STATUSES.includes(r.status)) {
        if (r.status === "cancelled" && r.error === TIME_LIMIT_REASON) throw new Error(CASE_TIMEOUT_ERROR);
        if (r.status === "cancelled" && r.error === CREDITS_STOP_REASON) throw new CreditsOut(CREDITS_OUT_ERROR);
        if (r.status !== "completed") throw new Error(msg("Agent 运行没有完成"));
        return runId;
      }
      if (r?.status === "awaiting_approval") {
        // 带预览的写操作：预览已经生成（评「该不该出预览」要的就是这个），评估不执行写操作——拒绝后运行照常往下走
        if (await rejectPreviews(ctx, runId)) {
          await new Promise((res) => setTimeout(res, 300));
          continue;
        }
        await cancelKumiRun({ ...ctx, system: true }, runId).catch(() => undefined);
        throw new Error(msg("有工具调用需要人工确认，评估无法继续"));
      }
      const latest = await repo(EvalRuns).findOne({ where: { id: run.id }, select: { id: true, status: true } });
      if (latest?.status === "cancelled" || Date.now() > deadline) {
        await cancelKumiRun({ ...ctx, system: true }, runId).catch(() => undefined);
        throw new Error(latest?.status === "cancelled" ? msg("评估已取消") : CASE_TIMEOUT_ERROR);
      }
      await new Promise((res) => setTimeout(res, 300));
    }
  } finally {
    await archiveSession(ctx, sessionId);
  }
}

/** 会话被彻底删除：评估结果里存的那份对话内容一并删掉（不留副本） */
onPurge("conversation", async (ctx, a) => {
  await repo(EvalResults).delete({ workspaceId: ctx.workspaceId, sessionId: a.id });
});

/** 保留期：早于期限的评估结果删除（与运行明细同一期限）；没有结果的旧评估任务一并删除 */
export async function pruneEvalResults(cutoff: number): Promise<number> {
  const r = await repo(EvalResults).delete({ createdAt: LessThan(cutoff), status: In(["done", "error", "cancelled"]) });
  const old = await repo(EvalRuns).find({ where: { createdAt: LessThan(cutoff) }, select: { id: true } });
  for (const run of old) if (!(await repo(EvalResults).existsBy({ evalRunId: run.id }))) await repo(EvalRuns).delete({ id: run.id });
  return Number(r.affected ?? 0);
}
