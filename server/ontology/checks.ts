/**
 * 本体检查（计划 M2-6，设计 §3.3 run_ontology_checks、§3.4 第 9 步）与基准问题的构建工具。
 *
 * - ontologyChecks：发布前检查（结构、lint、数据、门槛——就是 publishCheck）+ 基准问题的可答性 → 一组检查条目与一张 checklist 卡片。
 *   没过的条目写缺什么，并给「回到第 N 步」（设计 §3.4：4 套模板与映射、6 口径、8 基准问题）。文字按运行者的界面语言。
 * - 工具（本体构建助手，Agent 开了 ontologyCreator）：
 *   run_ontology_checks（免确认、只读）；save_benchmark_questions（免确认：只写这个本体的基准问题评估集，整份替换）。
 *   全部按运行者本人的权限（不用运行内部的 trusted）。M2-4 的构建工具段落好之后可以把注册挪过去。
 */
import { Type, type Static } from "typebox";
import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import { fail, resource, type Context } from "../store";
import { translate, msg, type Locale } from "../../shared/i18n/index.ts";
import type { ChecklistItem } from "../../shared/cards/types.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { BENCHMARK_GATE, BENCHMARK_MAX, ratePct } from "../../shared/ontology/answerability.ts";
import { questionJargon } from "../../shared/ontology/decisions.ts";
import { publishCheck } from "./publish.ts";
import { GATE_PLATFORM, benchmarkStatus, saveBenchmarkQuestions } from "./benchmark.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { compareStatus } from "./compare.ts";
import { reconcileLine, reconcileOutOfTolerance, storedReconcileOf } from "../../shared/ontology/build/reconcile-record.ts";
import { buildStateOf, pendingLine } from "../../shared/ontology/build/progress.ts";
import { runOf } from "../engine/run-context";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const ONTOLOGY_CHECK_TOOLS = ["run_ontology_checks", "save_benchmark_questions"] as const;
export const ONTOLOGY_CHECK_LABELS: Record<(typeof ONTOLOGY_CHECK_TOOLS)[number], string> = {
  run_ontology_checks: "检查本体",
  save_benchmark_questions: "保存基准问题",
};

const STEP_NAME: Record<number, string> = { 4: msg("套模板与对字段"), 6: msg("定口径"), 8: msg("写基准问题"), 9: msg("校验与对账") };
export const CHECKS_TITLE = msg("本体检查结果");
export const ITEM_STRUCTURE_OK = msg("结构检查通过，没有要先解决的问题");
export const ITEM_BENCHMARK = msg("基准问题 {answerable} / {total} 道能回答（{rate}）");
export const ITEM_BENCHMARK_GATE = msg("共享核心要至少 {gate} 才能发布");
export const ITEM_EXCLUDED = msg("另有 {n} 道要先同意存储数据才能回答，不算在内");
export const ITEM_NO_BENCHMARK = msg("还没有基准问题");
export const ITEM_BACK_TO = msg("回到第 {n} 步：{step}");
export const ITEM_RECONCILE_NONE = msg("还没和平台对账");
export const ITEM_RECONCILE_GATE = msg("共享核心对账超出容差不能发布：先找出差在哪（时区、币种、测试单、退款），改好口径再对一次");
export const ITEM_RECONCILE_STALE = msg("对账之后定义又改过，发布前再对一次");
export const ITEM_PENDING = msg("暂定的是：{items}");
/** save_benchmark_questions 的结果句子（P1 E5）：去重与超过上限时挑掉的题 */
export const SAVED_NOTE = msg("保存了 {count} 道基准问题");
export const SAVED_NOTE_DUPLICATES = msg("保存了 {count} 道，去掉了 {removed} 道重复的");
export const SAVED_NOTE_DROPPED = msg("基准问题最多 {max} 道，按话题挑了 {max} 道，没保存的：{questions}");

export type OntologyChecks = {
  ok: boolean;
  layer: "core" | "scenario";
  problems: string[];
  warnings: string[];
  benchmark: { rate: number | null; answerable: number; total: number; excluded: number; awaitingPlatform: number; byPlatform: { platform: string; n: number }[]; failures: { caseId: string; question: string; reasons: string[]; step?: number }[] };
  items: ChecklistItem[];
  card: { type: "checklist"; title: string; data: { items: ChecklistItem[] } };
};

/** 跑一遍检查（草稿）：发布前检查 + 基准问题可答性，文字按 locale */
export async function ontologyChecks(ctx: Context, ref: string, locale: Locale = "zh"): Promise<OntologyChecks> {
  const tr = (s: string, p?: Record<string, string | number>) => translate(locale, s, p);
  const a = await getOntology(ctx, ref, { need: "edit" });
  const layer = ontologyData(a).layer;
  const check = await publishCheck(ctx, a.id);
  const bench = await benchmarkStatus(ctx, a.id, { draft: true });
  const r = bench.answerability;
  const own = (code: string) => code.startsWith("benchmark") || code === "reconcile_out" || code.startsWith("compare_");
  const problems = check.problems.filter((p) => !own(p.code)).map((p) => tr(p.message, p.params));
  const warnings = check.warnings.filter((w) => !own(w.code)).map((w) => tr(w.message, w.params));
  const items: ChecklistItem[] = [];
  if (!problems.length) items.push({ id: "structure", text: tr(ITEM_STRUCTURE_OK), severity: "low" });
  problems.slice(0, 15).forEach((p, i) => items.push({ id: `problem_${i}`, text: p.slice(0, 300), severity: "high" }));
  const back = (n?: number) => (n && STEP_NAME[n] ? tr(ITEM_BACK_TO, { n, step: tr(STEP_NAME[n]) }) : undefined);
  if (!bench.questions.length) items.push({ id: "benchmark", text: tr(ITEM_NO_BENCHMARK), detail: back(8), severity: "medium" });
  else if (r.rate !== null) {
    const below = r.rate < BENCHMARK_GATE;
    const detail = [below && layer === "core" ? tr(ITEM_BENCHMARK_GATE, { gate: ratePct(BENCHMARK_GATE) }) : "", r.excluded ? tr(ITEM_EXCLUDED, { n: r.excluded }) : "", ...r.byPlatform.map((x) => tr(GATE_PLATFORM, { n: x.n, platform: x.platform }))].filter(Boolean).join(tr("；"));
    items.push({ id: "benchmark", text: tr(ITEM_BENCHMARK, { answerable: r.answerable, total: r.total, rate: ratePct(r.rate) }), ...(detail ? { detail } : {}), severity: below ? (layer === "core" ? "high" : "medium") : "low" });
  }
  // 对账（M2-4 reconcile_totals 记在草稿 build.reconcile）：只看共享核心；超出容差时核心拦发布
  const build = ontologyData(a).draft?.build;
  if (layer === "core") {
    const rec = storedReconcileOf(build);
    if (!rec) items.push({ id: "reconcile", text: tr(ITEM_RECONCILE_NONE), detail: back(9), severity: "medium" });
    else {
      const out = reconcileOutOfTolerance(rec);
      const stale = rec.draftHash !== ontologyData(a).draftHash;
      const detail = [out.length ? tr(ITEM_RECONCILE_GATE) : "", stale ? tr(ITEM_RECONCILE_STALE) : ""].filter(Boolean).join(tr("；"));
      items.push({ id: "reconcile", text: reconcileLine(rec, locale), ...(detail ? { detail } : {}), severity: out.length ? "high" : stale ? "medium" : "low" });
    }
  }
  // 改前改后（P1 E2）：草稿里有口径 / 动作改动时一行，和评审卡、发布对话框同一个句子
  const cmp = await compareStatus(ctx, a.id, locale).catch(() => null);
  if (cmp?.needed && cmp.line) {
    const g = check.problems.find((p) => p.code.startsWith("compare_")) ?? check.warnings.find((w) => w.code.startsWith("compare_"));
    items.push({ id: "compare", text: cmp.line, ...(g ? { detail: tr(g.message, g.params).slice(0, 300) } : {}), severity: cmp.bad ? (layer === "core" ? "high" : "medium") : cmp.status === "done" || cmp.status === "none" ? "low" : "medium" });
  }
  // 用户选了「先按推荐，之后再看」的决定（update_build_progress 记的 pending）
  const state = buildStateOf(build);
  const pending = state ? pendingLine(state, locale) : null;
  if (state && pending) {
    const titles = state.decisions.filter((d) => d.pending).map((d) => d.title);
    items.push({ id: "pending", text: pending, detail: tr(ITEM_PENDING, { items: titles.slice(0, 10).join(tr("、")) }).slice(0, 300), severity: "medium" });
  }
  const failures = r.cases.filter((c) => c.status === "unanswerable");
  for (const c of failures.slice(0, 50 - items.length - 1))
    items.push({ id: `q_${c.caseId}`.slice(0, 64), text: tr(c.reasons[0].message, c.reasons[0].params).slice(0, 300), ...(back(c.step) ? { detail: back(c.step) } : {}), severity: layer === "core" ? "high" : "medium" });
  return {
    ok: check.ok,
    layer,
    problems,
    warnings,
    benchmark: { rate: r.rate, answerable: r.answerable, total: r.total, excluded: r.excluded, awaitingPlatform: r.awaitingPlatform, byPlatform: r.byPlatform, failures: failures.map((c) => ({ caseId: c.caseId, question: c.input, reasons: c.reasons.map((x) => tr(x.message, x.params)), ...(c.step ? { step: c.step } : {}) })) },
    items,
    card: { type: "checklist", title: tr(CHECKS_TITLE), data: { items } },
  };
}

// ── 构建工具 ──

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;
const idParam = Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 共享核心" }));
const checksParams = Type.Object({ id: idParam });
const questionParams = Type.Object({
  input: Type.String({ minLength: 1, maxLength: 500, description: "营销人员会问的原话，例如「双 11 各渠道 ROAS（平台口径）」；用业务话，不写字段名" }),
  types: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20, description: "回答要用到的对象类型（名字）" })),
  metrics: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20, description: "回答要用到的指标（名字）" })),
  expectedMetrics: Type.Optional(
    Type.Array(
      Type.Object({
        metric: Type.String({ maxLength: 200 }),
        period: Type.Optional(Type.String({ maxLength: 80, description: "期间，例如「2026-11-01 至 2026-11-11」" })),
        filters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
        value: Type.Number({ description: "期望的数值（例如周报或平台后台上的数）" }),
        tolerance: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "相对误差，默认 0.02" })),
      }),
      { maxItems: 10 },
    ),
  ),
  needsStored: Type.Optional(Type.Boolean({ description: "要先同意存储数据才能回答（跨来源、我方口径、多跳关系）：不算进可答率" })),
  expectedAction: Type.Optional(
    Type.Object(
      {
        action: Type.String({ maxLength: 200, description: "期望准备的本体动作名，例如 pause_campaign" }),
        object: Type.Optional(Type.String({ maxLength: 200, description: "要操作的对象的标题，例如「春季拉新 A」" })),
        params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "期望的参数，例如 { daily_budget: 15000 }" })),
        refused: Type.Optional(Type.Boolean({ description: "期望被前置条件拦下（例如暂停一个已经暂停的活动）" })),
      },
      { description: "动作题（改前改后用来回归动作）：期望 Agent 准备哪个动作；评估里动作只记录不执行" },
    ),
  ),
  id: Type.Optional(Type.String({ maxLength: 64, description: "改已有的题时带上它的 id" })),
});
const saveParams = Type.Object({ id: idParam, questions: Type.Array(questionParams, { minItems: 1, maxItems: 50 }) });
type SaveArgs = Static<typeof saveParams>;

/** 本体构建助手的检查与基准问题工具（Agent 开了 ontologyCreator 才编译；评估运行不编译） */
export async function compileOntologyCheckTools(tc: ToolContext, kit: OntologyToolKit): Promise<AgentHarnessTool<ToolContext>[]> {
  if (tc.ontologyEval) return [];
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
  if (!isBuilder(cfg)) return [];
  for (const name of ONTOLOGY_CHECK_TOOLS) tc.labels.set(name, ONTOLOGY_CHECK_LABELS[name]);
  tc.approvalPolicy.set("run_ontology_checks", () => false);
  tc.approvalPolicy.set("save_benchmark_questions", () => false);
  kit.markIdempotent(tc, "run_ontology_checks", true);
  kit.markIdempotent(tc, "save_benchmark_questions", true);
  kit.markReadOnly(tc, "run_ontology_checks", "remote");
  const still = async (t: ToolContext, context: Parameters<OntologyToolKit["check"]>[1]) => {
    await kit.check(t, context);
    const now = (await resource(t.ctx, t.agentId, "agent")).data as AgentConfig;
    if (!isBuilder(now)) fail(403, "这个 Agent 已经关了本体构建，请重新运行");
  };
  const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
  return [
    {
      name: "run_ontology_checks",
      label: ONTOLOGY_CHECK_LABELS.run_ontology_checks,
      description:
        "第 9 步：检查本体草稿——结构与说明（发布前检查）、基准问题有多少道能回答（共享核心至少 80% 才能发布，场景只提醒；「同意存储后可答」的不算）。" +
        "返回 items（每条没过的写了缺什么和回到第几步）与 card。把 card 原样用 show_card 展示给用户，再按没过的条目回到对应步骤补。",
      parameters: checksParams,
      executionMode: "sequential",
      async execute(_id, p: Static<typeof checksParams>, _u, t, _inv, context) {
        await still(t, context);
        return kit.textResult(await ontologyChecks(asUser(t.ctx), p.id || "core", localeOf(t)));
      },
    },
    {
      name: "save_benchmark_questions",
      label: ONTOLOGY_CHECK_LABELS.save_benchmark_questions,
      description:
        "第 8 步：保存这个本体的基准问题（整份替换；存进「{本体名} · 基准问题」评估集，没有就建）。先让用户整批勾选删改（ask_user 多选），再保存。" +
        "10–20 道；题目写营销人员会问的原话；每道写清要用的 types / metrics；有周报或平台后台的数时写 expectedMetrics；要先同意存储数据才能回答的标 needsStored；" +
        "本体有动作时加 1–3 道动作题（「把春季拉新 A 暂停」），写 expectedAction（期望被前置条件拦下的标 refused），改动作时改前改后靠它回归。" +
        "只差大小写、全角半角、空白或句末标点的题算同一道，只留一道（用户写过、改过的优先）；最多 30 道，超过时按话题挑。结果的 note 用一句话告诉用户。保存后调 run_ontology_checks。",
      parameters: saveParams,
      executionMode: "sequential",
      async execute(_id, p: SaveArgs, _u, t, _inv, context) {
        await still(t, context);
        // 题目写营销人员会问的原话（给模型看的改法，中文）
        const bad = p.questions.map((q) => ({ q: q.input, j: questionJargon(q.input) })).filter((x) => x.j);
        // i18n-ignore：给模型看的工具错误
        if (bad.length) throw new Error(`基准问题要写营销人员会问的原话，不写字段名和建模术语：${bad.map((x) => `「${x.q}」里的「${x.j}」`).join("、")}。改成业务话（例如「双 11 各渠道 ROAS（平台口径）」），要用的类型和指标写进 types / metrics`);
        const cases = p.questions.map((q) => ({
          ...(q.id ? { id: q.id } : {}),
          input: q.input,
          ontologyRefs: { types: q.types ?? [], metrics: q.metrics ?? [] },
          ...(q.expectedMetrics?.length ? { expectedMetrics: q.expectedMetrics } : {}),
          ...(q.needsStored ? { needsStored: true } : {}),
          ...(q.expectedAction ? { expectedAction: q.expectedAction } : {}),
        }));
        const locale = localeOf(t);
        const saved = await saveBenchmarkQuestions(asUser(t.ctx), p.id || "core", cases, locale, { origin: "generated" });
        const st = await benchmarkStatus(asUser(t.ctx), p.id || "core", { draft: true });
        const note = [
          translate(locale, saved.removedDuplicates ? SAVED_NOTE_DUPLICATES : SAVED_NOTE, { count: saved.count, removed: saved.removedDuplicates }),
          ...(saved.dropped.length ? [translate(locale, SAVED_NOTE_DROPPED, { max: BENCHMARK_MAX, questions: saved.dropped.map((x) => `「${x}」`).join("、") })] : []),
        ].join(locale === "en" ? ". " : "。");
        return kit.textResult({ ...saved, note, answerability: { rate: st.answerability.rate, answerable: st.answerability.answerable, total: st.answerability.total, excluded: st.answerability.excluded } });
      },
    },
  ];
}
