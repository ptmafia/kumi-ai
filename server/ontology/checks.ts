/**
 * 本体检查（计划 M2-6，设计 §3.3 run_ontology_checks、§3.4 第 9 步）与基准问题的构建工具。
 *
 * - ontologyChecks：发布前检查（结构、lint、数据、门槛——就是 publishCheck）+ 基准问题的可答性 → 一组检查条目与一张 checklist 卡片。
 *   没过的条目写缺什么，并给「回到第 N 步」（设计 §3.4：4 套模板与映射、6 口径、8 基准问题）。文字按运行者的界面语言。
 * - 工具（本体搭建（Kumi），Agent 开了 ontologyCreator）：
 *   run_ontology_checks（免确认、只读）；save_benchmark_questions（免确认：只写这个本体的基准问题评估集，整份替换）。
 *   全部按运行者本人的权限（不用运行内部的 trusted）。M2-4 的构建工具段落好之后可以把注册挪过去。
 */
import { type KumiTool } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type, type Static } from "typebox";
import { ApiError, fail, resource, type Context } from "../store";
import { translate, msg, type Locale } from "../../shared/i18n/index.ts";
import type { ChecklistItem } from "../../shared/cards/types.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { BENCHMARK_GATE, BENCHMARK_MAX, ratePct } from "../../shared/ontology/answerability.ts";
import { questionJargon } from "../../shared/ontology/decisions.ts";
import { missingSettings, publish, publishCheck } from "./publish.ts";
import { CallRefused } from "../engine/approval";
import { canPublishOf } from "./defs.ts";
import { publishedCardData } from "./build/published.ts";
import type { ChordContext } from "../engine/agent-types.ts";
import { GATE_PLATFORM, benchmarkStatus, mergeBenchmarkCases, normalizeBenchmarkRefs, saveBenchmarkQuestions, storedBenchmarkCases } from "./benchmark.ts";
import { sessionScenario } from "./build/session-build.ts";
import { ontologyLinks, suggestedQuestions, wrapUpText } from "./build/links.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { compareStatus } from "./compare.ts";
import { reconcileLine, reconcileOutOfTolerance, storedReconcileOf } from "../../shared/ontology/build/reconcile-record.ts";
import { buildStateOf, pendingLine, scratchStepOf } from "../../shared/ontology/build/progress.ts";
import { runOf } from "../engine/run-context";
import type { OntologyToolKit } from "./tools.ts";
import type { ToolContext } from "../engine/tools.ts";

export const ONTOLOGY_CHECK_TOOLS = ["run_ontology_checks", "save_benchmark_questions", "publish_ontology"] as const;
export const ONTOLOGY_CHECK_LABELS: Record<(typeof ONTOLOGY_CHECK_TOOLS)[number], string> = {
  run_ontology_checks: "检查本体",
  save_benchmark_questions: "保存基准问题",
  publish_ontology: "发布本体",
};

const STEP_NAME: Record<number, string> = { 4: msg("套模板与对字段"), 6: msg("定口径"), 8: msg("写基准问题"), 9: msg("校验与对账") };
/** 从零搭建时：按模板步号对应的从零搭建步骤名 */
const SCRATCH_STEP_NAME: Record<number, string> = { 4: msg("长出类型"), 6: msg("定指标") };
export const CHECKS_TITLE = msg("本体检查结果");
export const ITEM_STRUCTURE_OK = msg("结构检查通过，没有要先解决的问题");
export const ITEM_BENCHMARK = msg("基准问题 {answerable} / {total} 道能回答（{rate}）");
export const ITEM_BENCHMARK_GATE = msg("公共本体要至少 {gate} 才能发布");
export const ITEM_EXCLUDED = msg("另有 {n} 道要先同意存储数据才能回答，不算在内");
export const ITEM_NO_BENCHMARK = msg("还没有基准问题");
export const ITEM_BACK_TO = msg("回到第 {n} 步：{step}");
export const ITEM_RECONCILE_NONE = msg("还没和平台对账");
export const ITEM_RECONCILE_GATE = msg("公共本体对账超出容差不能发布：先找出差在哪（时区、币种、测试单、退款），改好口径再对一次");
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
  /** 收尾的建议问题：基准问题里（草稿）能回答的前 3 道（设计 §4.4「已发布，现在就可以问」） */
  questions: string[];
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
  if (!problems.length) items.push({ id: "structure", text: tr(ITEM_STRUCTURE_OK), severity: "ok" });
  problems.slice(0, 15).forEach((p, i) => items.push({ id: `problem_${i}`, text: p.slice(0, 300), severity: "high" }));
  // 从零搭建这条路的步号不同（第 3 步长出类型、第 5 步定指标、第 6 步基准问题、第 7 步检查与发布）
  const scratch = buildStateOf(ontologyData(a).draft?.build)?.path === "scratch";
  const back = (n?: number) => (n && STEP_NAME[n] ? tr(ITEM_BACK_TO, { n: scratch ? scratchStepOf(n) : n, step: tr(scratch && SCRATCH_STEP_NAME[n] ? SCRATCH_STEP_NAME[n] : STEP_NAME[n]) }) : undefined);
  if (!bench.questions.length) items.push({ id: "benchmark", text: tr(ITEM_NO_BENCHMARK), detail: back(8), severity: "medium" });
  else if (r.rate !== null) {
    const below = r.rate < BENCHMARK_GATE;
    const detail = [below && layer === "core" ? tr(ITEM_BENCHMARK_GATE, { gate: ratePct(BENCHMARK_GATE) }) : "", r.excluded ? tr(ITEM_EXCLUDED, { n: r.excluded }) : "", ...r.byPlatform.map((x) => tr(GATE_PLATFORM, { n: x.n, platform: x.platform }))].filter(Boolean).join(tr("；"));
    items.push({ id: "benchmark", text: tr(ITEM_BENCHMARK, { answerable: r.answerable, total: r.total, rate: ratePct(r.rate) }), ...(detail ? { detail } : {}), severity: below ? (layer === "core" ? "high" : "medium") : "ok" });
  }
  // 对账（M2-4 reconcile_totals 记在草稿 build.reconcile）：只看公共本体；超出容差时公共本体拦发布
  const build = ontologyData(a).draft?.build;
  if (layer === "core") {
    const rec = storedReconcileOf(build);
    // 没有平台来源（从零搭建、全是上传的数据）时没有可对的，不提醒（走查 8）
    const hasPlatform = (ontologyData(a).draft?.types ?? []).some((x) => (x.sources ?? []).some((s) => s.pack));
    if (!rec) {
      if (hasPlatform) items.push({ id: "reconcile", text: tr(ITEM_RECONCILE_NONE), detail: back(9), severity: "medium" });
    }
    else {
      const out = reconcileOutOfTolerance(rec);
      const stale = rec.draftHash !== ontologyData(a).draftHash;
      const detail = [out.length ? tr(ITEM_RECONCILE_GATE) : "", stale ? tr(ITEM_RECONCILE_STALE) : ""].filter(Boolean).join(tr("；"));
      items.push({ id: "reconcile", text: reconcileLine(rec, locale), ...(detail ? { detail } : {}), severity: out.length ? "high" : stale ? "medium" : "ok" });
    }
  }
  // 变更前后（P1 E2）：草稿里有口径 / 动作改动时一行，和评审卡、发布对话框同一个句子
  const cmp = await compareStatus(ctx, a.id, locale).catch(() => null);
  if (cmp?.needed && cmp.line) {
    const g = check.problems.find((p) => p.code.startsWith("compare_")) ?? check.warnings.find((w) => w.code.startsWith("compare_"));
    items.push({ id: "compare", text: cmp.line, ...(g ? { detail: tr(g.message, g.params).slice(0, 300) } : {}), severity: cmp.bad ? (layer === "core" ? "high" : "medium") : cmp.status === "done" || cmp.status === "none" ? "ok" : "medium" });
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
    questions: suggestedQuestions(r.cases),
    card: { type: "checklist", title: tr(CHECKS_TITLE), data: { items } },
  };
}

// ── 构建工具 ──

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const isBuilder = (cfg: AgentConfig) => cfg.ontologyCreator === true;
const idParam = Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 公共本体" }));
const checksParams = Type.Object({ id: Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 这个对话建的场景，没有场景就是公共本体" })) });
const publishParams = Type.Object({ id: Type.Optional(Type.String({ description: "要发布的本体 id（ontology_…）；不传 = 这个对话建的场景，没有场景就是公共本体" })) });

/** 发布确认卡（publish_ontology 的预览，前端 OntologyPublishPreview 按它现取发布检查，和本体页的发布对话框同一套） */
export type OntologyPublishPreviewData = {
  ontologyId: string;
  ref: string;
  name: string;
  layer: "core" | "scenario";
  v: number;
  draftHash: string;
  comparePending: boolean;
  /** 场景是空的、这次搭的东西都在公共本体草稿里：一起发布公共本体（先发），场景引用 uses 里的类型（titles 给人看） */
  withCore?: { ontologyId: string; name: string; v: number; draftHash: string; uses: string[]; titles: string[] };
};

/** 缺设置时的改法（给模型看） */
// i18n-ignore：给模型看的改法
const SETTING_FIX = "缺设置时用 save_ontology 写进公共本体的设置（target 不传，{ \"op\": \"add\", \"kind\": \"setting\", \"name\": \"values.<键>\", \"value\": … }）；不知道值（例如广告账户编号）就用 ask_user 问用户，Meta 账户可以先用 sample_source 调 list_ad_accounts 列出来让用户选，列表是空的就请用户直接填 act_ 开头的编号";

/** 场景要和公共本体一起发布时的计划（coreBundleFor） */
export type CoreBundle = { core: { id: string; name: string; v: number; draftHash: string }; uses: string[]; titles: string[] };

/**
 * 首次搭建的场景是空的（没有类型、引用、指标、度量），而这次搭的类型、指标都在公共本体的草稿里、还没发布（演示主线缺陷 3：
 * 只发布了空场景，公共本体还是 v0，之后问数「没有查数工具」）：返回一起发布的计划——公共本体先发，场景引用这次新加的类型（没有新加的就引用全部）。
 * 不是这种情况返回 null。
 */
export async function coreBundleFor(ctx: Context, scenarioId: string): Promise<CoreBundle | null> {
  const user = asUser(ctx);
  const a = await getOntology(user, scenarioId, { need: "view" });
  const d = ontologyData(a);
  if (d.layer !== "scenario") return null;
  const draft = d.draft;
  const empty = !draft || (!draft.types.length && !(draft.uses ?? []).length && !draft.metrics.length && !draft.measures.length);
  if (!empty) return null;
  const core = await getOntology(user, "core", { need: "view" }).catch(() => null);
  if (!core) return null;
  const cd = ontologyData(core);
  const coreDraft = cd.draft;
  if (!coreDraft?.types.length) return null;
  const dirty = !cd.v || cd.draftHash !== cd.publishedHash;
  if (!dirty) return null;
  const before = new Set((cd.published?.types ?? []).map((t) => t.name));
  const fresh = coreDraft.types.filter((t) => !before.has(t.name));
  const picked = fresh.length ? fresh : coreDraft.types;
  return { core: { id: core.id, name: core.name, v: (cd.v ?? 0) + 1, draftHash: cd.draftHash }, uses: picked.map((t) => t.name), titles: picked.map((t) => t.title || t.name) };
}

/**
 * 一起发布：先发布公共本体（草稿和确认时一样才发），再让场景引用 bundle.uses 里的类型并发布场景。
 * 场景那一步失败时公共本体已经发布（问数照样能用公共本体），失败原因写在 scenarioError。
 */
export async function publishWithCore(ctx: Context, scenarioId: string, bundle: CoreBundle, o: { fromSession?: string }): Promise<{ core: { v: number }; scenario: { v: number } | null; scenarioError?: string }> {
  const user = asUser(ctx);
  const c = await publish(user, bundle.core.id, { expectedDraftHash: bundle.core.draftHash, fromSession: o.fromSession });
  try {
    const { saveDraft } = await import("./defs.ts");
    const cur = ontologyData(await getOntology(user, scenarioId, { need: "edit" }));
    const missing = bundle.uses.filter((n) => !(cur.draft?.uses ?? []).includes(n));
    if (missing.length) await saveDraft(user, scenarioId, { changes: missing.map((name) => ({ op: "add", kind: "uses", name })) as never });
    const r = await publish(user, scenarioId, { fromSession: o.fromSession });
    return { core: { v: c.v }, scenario: { v: r.v } };
  } catch (e) {
    return { core: { v: c.v }, scenario: null, scenarioError: e instanceof ApiError ? translate("zh", e.message, e.params) : e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 在会话里发布前的检查（效果图 05：用户说「发布吧」或点确认卡上的「发布」）：能不能发布、有没有要发布的改动、发布检查过没过。
 * 不能发时抛 CallRefused（不出确认卡，原因与改法交给模型）；只差「变更前后还在比较」时照常出卡，确认后等比较做完再发布。
 */
async function publishPlan(t: ToolContext, raw: unknown): Promise<{ data: OntologyPublishPreviewData; check: Awaited<ReturnType<typeof publishCheck>> }> {
  const user = asUser(t.ctx);
  const ref = String((raw as { id?: unknown } | null)?.id || "") || (await sessionScenario(t.ctx, t.sessionId))?.id || "core";
  let a;
  try {
    a = await getOntology(user, ref, { need: "view" });
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    // i18n-ignore：给模型看的工具错误
    throw new CallRefused(`找不到要发布的本体（${ref}）：${translate("zh", e.message, e.params)}。`);
  }
  const d = ontologyData(a);
  const links = ontologyLinks({ id: a.id, layer: d.layer });
  if (!canPublishOf(d.layer, a.permission))
    // i18n-ignore：给模型看的工具错误
    throw new CallRefused(
      `用户不能发布「${a.name}」：${d.layer === "core" ? "公共本体由工作空间所有者和公共本体的管理者发布" : "要能编辑这个场景才能发布"}。不要再调 publish_ontology；告诉用户请能发布的人来发布，把这个 Markdown 链接给用户（不要放进反引号）：[去发布](${links.publish})。`,
    );
  if (d.v > 0 && d.draftHash === d.publishedHash)
    // i18n-ignore：给模型看的工具错误
    throw new CallRefused(`没有要发布的改动：草稿和已发布的 v${d.v} 一样（基准问题、导入的数据保存后就生效，不用发布）。不要再调 publish_ontology，直接告诉用户现在就可以问。`);
  // 场景是空的、这次搭的都在公共本体草稿里（首次搭建）：一起发布公共本体，确认卡写明两者（演示主线缺陷 3）
  const bundle = d.layer === "scenario" ? await coreBundleFor(t.ctx, a.id) : null;
  if (bundle) {
    const core = await getOntology(user, bundle.core.id, { need: "view" });
    if (!canPublishOf("core", core.permission))
      // i18n-ignore：给模型看的工具错误
      throw new CallRefused(`场景「${a.name}」还是空的：这次搭的类型、指标都在公共本体的草稿里，要先发布公共本体，场景才有内容；但用户不能发布公共本体（工作空间所有者和公共本体的管理者才能发）。不要只发布空场景：告诉用户请能发布公共本体的人来发布，把这个 Markdown 链接给用户（不要放进反引号）：[去发布](${ontologyLinks({ id: core.id, layer: "core" }).publish})。`);
    const cc = await publishCheck(user, core.id);
    const cp = [...cc.problems.filter((p) => p.code !== "compare_pending"), ...(await missingSettings(user, core.id))];
    if (cp.length)
      // i18n-ignore：给模型看的工具错误
      throw new CallRefused(`场景「${a.name}」还是空的，这次搭的类型、指标都在公共本体的草稿里，要和公共本体一起发布；公共本体还不能发布，这些要先解决：${cp.map((p) => translate("zh", p.message, p.params)).join("；")}。按问题改好（${SETTING_FIX}），改好再调 publish_ontology。不要只发布空场景。`);
    const name = (t.build?.kind === "ontology" && t.build.target?.id === a.id ? t.build.target.name : undefined) ?? a.name;
    return {
      data: { ontologyId: a.id, ref: a.id, name, layer: "scenario", v: (d.v ?? 0) + 1, draftHash: d.draftHash, comparePending: cc.problems.some((p) => p.code === "compare_pending"), withCore: { ontologyId: core.id, name: core.name, v: bundle.core.v, draftHash: bundle.core.draftHash, uses: bundle.uses, titles: bundle.titles } },
      check: cc,
    };
  }
  const check = await publishCheck(user, a.id);
  const problems = check.problems.filter((p) => p.code !== "compare_pending");
  // 发布后问数要用到的设置还没填（演示主线缺陷 4）：在对话里发布时拦下并给改法
  const unset = await missingSettings(user, a.id);
  if (unset.length && !problems.length)
    // i18n-ignore：给模型看的工具错误
    throw new CallRefused(`还不能发布：${unset.map((p) => translate("zh", p.message, p.params)).join("；")}。${SETTING_FIX}`);
  if (problems.length)
    // i18n-ignore：给模型看的工具错误
    throw new CallRefused(`还不能发布，这些要先解决：${problems.map((p) => translate("zh", p.message, p.params)).join("；")}。按问题回到对应的步骤改好草稿（run_ontology_checks 会写回到第几步），改好再调 publish_ontology。`);
  const name = (t.build?.kind === "ontology" && t.build.target?.id === a.id ? t.build.target.name : undefined) ?? a.name;
  return { data: { ontologyId: a.id, ref: d.layer === "core" ? "core" : a.id, name, layer: d.layer, v: check.v, draftHash: check.draftHash, comparePending: check.problems.some((p) => p.code === "compare_pending") }, check };
}

/** 只差「变更前后还在比较」：现在就开始比较，等它做完（最多 8 分钟）；中止时停下 */
async function waitCompare(ctx: Context, id: string, signal?: AbortSignal): Promise<void> {
  const { scheduleCompare } = await import("./compare.ts");
  await scheduleCompare(ctx, id, { now: true }).catch(() => null);
  const until = Date.now() + 8 * 60_000;
  while (Date.now() < until) {
    if (signal?.aborted) throw new Error("已停止");
    const c = await publishCheck(ctx, id);
    if (!c.problems.some((p) => p.code === "compare_pending")) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
const questionParams = Type.Object({
  input: Type.String({ minLength: 1, maxLength: 500, description: "营销人员会问的原话，例如「双 11 各渠道 ROAS（平台口径）」；用业务话，不写字段名" }),
  types: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20, description: "回答要用到的对象类型：写类型名（例如 influencer），写标题也认" })),
  metrics: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20, description: "回答要用到的指标：写指标名（例如 cost_per_engagement），写标题也认" })),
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
  needsStored: Type.Optional(Type.Boolean({ description: "要先同意存储数据才能回答（跨来源、自有口径、多跳关系）：不算进可答率" })),
  expectedAction: Type.Optional(
    Type.Object(
      {
        action: Type.String({ maxLength: 200, description: "期望准备的本体动作名，例如 pause_campaign" }),
        object: Type.Optional(Type.String({ maxLength: 200, description: "要操作的对象的标题，例如「春季拉新 A」" })),
        params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "期望的参数，例如 { daily_budget: 15000 }" })),
        refused: Type.Optional(Type.Boolean({ description: "期望被前置条件拦下（例如暂停一个已经暂停的活动）" })),
      },
      { description: "动作题（变更前后用来回归动作）：期望 Agent 准备哪个动作；评估里动作只记录不执行" },
    ),
  ),
  id: Type.Optional(Type.String({ maxLength: 64, description: "改已有的题时带上它的 id" })),
});
const saveParams = Type.Object({
  id: Type.Optional(Type.String({ description: "本体 id（ontology_…）；不传 = 这个对话建的场景，没有场景就是公共本体。每个场景有自己的一套基准问题" })),
  questions: Type.Array(questionParams, { maxItems: 50, description: "要加的题（同一句话或带 id 的是改那一道）；只删题时可以是空数组" }),
  replace: Type.Optional(Type.Boolean({ description: "整套替换：不在这次里的题都删掉（要用户确认，确认卡写明会删掉几道）。默认 false = 追加，已有的题不动" })),
  remove: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 50, description: "要删掉的题：题的 id 或原话（要用户确认）" })),
});
type SaveArgs = Static<typeof saveParams>;

/** 基准问题要写进哪个本体：不传 = 这个对话建的场景，没有场景就是公共本体 */
async function benchmarkTarget(t: ToolContext, id: string | undefined): Promise<string> {
  return id || (await sessionScenario(t.ctx, t.sessionId))?.id || "core";
}

/** 这次保存会怎样：合并后的整套题、会删掉的题（确认卡与执行用同一个） */
async function benchmarkPlan(t: ToolContext, p: SaveArgs) {
  const ref = await benchmarkTarget(t, p?.id);
  const stored = await storedBenchmarkCases(asUser(t.ctx), ref);
  const incoming = (p?.questions ?? []).map((q) => ({
    ...(q.id ? { id: q.id } : {}),
    input: q.input,
    ontologyRefs: { types: q.types ?? [], metrics: q.metrics ?? [] },
    ...(q.expectedMetrics?.length ? { expectedMetrics: q.expectedMetrics } : {}),
    ...(q.needsStored ? { needsStored: true } : {}),
    ...(q.expectedAction ? { expectedAction: q.expectedAction } : {}),
  }));
  return { ref: stored.id, name: stored.name, incoming, ...mergeBenchmarkCases(stored.cases, incoming, { replace: p?.replace === true, remove: p?.remove }) };
}

/** 本体搭建（Kumi）的检查与基准问题工具（Agent 开了 ontologyCreator 才编译；评估运行不编译） */
export async function compileOntologyCheckTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval) return [];
  const cfg = (await agentCfgOf(tc));
  if (!isBuilder(cfg)) return [];
  for (const name of ONTOLOGY_CHECK_TOOLS) tc.labels.set(name, ONTOLOGY_CHECK_LABELS[name]);
  tc.approvalPolicy.set("run_ontology_checks", () => false);
  // 追加不用确认；会删掉已有的题（replace / remove）时要用户确认，确认卡写明会删掉几道（走查 9）
  tc.approvalPolicy.set("save_benchmark_questions", async (args) => ((await benchmarkPlan(tc, args as SaveArgs).catch(() => null))?.removed.length ?? 0) > 0);
  (tc.previews ??= new Map()).set("save_benchmark_questions", async (args: unknown) => {
    const plan = await benchmarkPlan(tc, args as SaveArgs);
    return {
      component: "benchmark_save",
      data: { ontologyName: plan.name, added: plan.added, updated: plan.updated, removed: plan.removed.map((c) => c.input), total: plan.cases.length },
      impact: [],
      editable: [],
      schema: saveParams as unknown as Record<string, unknown>,
      fields: {},
      warnings: [],
    };
  });
  kit.markIdempotent(tc, "run_ontology_checks", true);
  kit.markIdempotent(tc, "save_benchmark_questions", true);
  // 在会话里发布（效果图 05）：每次都要人确认（自动运行、免确认名单都不放行）；确认卡就是发布对话框的检查与确认
  tc.approvalPolicy.set("publish_ontology", () => true);
  (tc.forced ??= new Map()).set("publish_ontology", async () => "发布本体每次都要用户确认");
  kit.markIdempotent(tc, "publish_ontology", false);
  tc.previews.set("publish_ontology", async (args: unknown) => {
    const { data } = await publishPlan(tc, args);
    return { component: "ontology_publish", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: publishParams as unknown as Record<string, unknown>, fields: {}, warnings: [] };
  });
  kit.markReadOnly(tc, "run_ontology_checks", "remote");
  const still = async (t: ToolContext, context: Parameters<OntologyToolKit["check"]>[1]) => {
    await kit.check(t, context);
    const now = (await agentCfgOf(t));
    if (!isBuilder(now)) fail(403, "这个对话已经不在本体搭建里：要接着改本体，先重新进入本体搭建");
  };
  const localeOf = (t: ToolContext): Locale => runOf(t.runId)?.locale ?? "zh";
  return [
    {
      name: "run_ontology_checks",
      label: ONTOLOGY_CHECK_LABELS.run_ontology_checks,
      description:
        "第 9 步：检查本体草稿——结构与说明（发布前检查）、基准问题有多少道能回答（公共本体至少 80% 才能发布，场景只提醒；「同意存储后可答」的不算）。" +
        "返回 items（每条没过的写了缺什么和回到第几步）与 card。把 card 原样用 show_card 展示给用户，再按没过的条目回到对应步骤补。",
      parameters: checksParams,
      executionMode: "sequential",
      async execute(_id, p: Static<typeof checksParams>, _u, t, _inv, context) {
        await still(t, context);
        // 不传 id：这个对话建的场景，没有就是公共本体
        const ref = p.id || (await sessionScenario(t.ctx, t.sessionId))?.id || "core";
        const r = await ontologyChecks(asUser(t.ctx), ref, localeOf(t));
        const a = await getOntology(asUser(t.ctx), ref, { need: "view" });
        const o = { id: a.id, layer: ontologyData(a).layer };
        const d = ontologyData(a);
        const upToDate = d.v > 0 && d.draftHash === d.publishedHash;
        // 收尾（设计 §4.4）：发布后 Kumi 马上能用，「已发布，现在就可以问」+ 3 个建议问题；不再引导限定使用的 Agent
        // i18n-ignore：给模型看的话
        const next = r.ok
          ? `检查都过了。把 card 用 show_card 给用户看，然后收尾：${wrapUpText(o, { upToDate, questions: r.questions })}`
          : `把 card 原样用 show_card 给用户看，按没过的条目回到对应步骤补；都过了再收尾（调 publish_ontology 请用户确认发布）。`;
        return kit.textResult({ ...r, ontology: { id: a.id, name: a.name }, links: ontologyLinks(o), next });
      },
    },
    {
      name: "save_benchmark_questions",
      label: ONTOLOGY_CHECK_LABELS.save_benchmark_questions,
      description:
        "第 8 步：保存这个本体的基准问题（存进「{本体名} · 基准问题」评估集，没有就建；每个场景有自己的一套）。默认追加：已有的题不动，同一句话或带 id 的题是改那一道；" +
        "要删题写 remove（题的 id 或原话），整套换掉写 replace: true——都会先请用户确认，确认卡上写明会删掉几道。先让用户整批勾选（ask_user 多选），再保存。" +
        "10–20 道；题目写营销人员会问的原话；每道写清要用的 types / metrics；有周报或平台后台的数时写 expectedMetrics；要先同意存储数据才能回答的标 needsStored；" +
        "本体有动作时加 1–3 道动作题（「把春季拉新 A 暂停」），写 expectedAction（期望被前置条件拦下的标 refused），改动作时变更前后靠它回归。" +
        "只差大小写、全角半角、空白或句末标点的题算同一道，只留一道（用户写过、改过的优先）；最多 30 道，超过时按话题挑。结果的 note 用一句话告诉用户。保存后调 run_ontology_checks。",
      parameters: saveParams,
      executionMode: "sequential",
      async execute(_id, p: SaveArgs, _u, t, _inv, context) {
        await still(t, context);
        // 题目写营销人员会问的原话（给模型看的改法，中文）
        const bad = p.questions.map((q) => ({ q: q.input, j: questionJargon(q.input) })).filter((x) => x.j);
        // i18n-ignore：给模型看的工具错误
        if (bad.length) throw new Error(`基准问题要写营销人员会问的原话，不写字段名和建模术语：${bad.map((x) => `「${x.q}」里的「${x.j}」`).join("、")}。改成业务话（例如「双 11 各渠道 ROAS（平台口径）」），要用的类型和指标写进 types / metrics`);
        if (!p.questions.length && !p.remove?.length) throw new Error("questions 是空的：至少给一道题，或者用 remove 写要删掉的题");
        const plan = await benchmarkPlan(t, p);
        // 引用写了标题、同义词的换成名字；解析不了的当场退回（不再保存后报「还没有这类数据」，真实模型走查 8）
        const norm = await normalizeBenchmarkRefs(asUser(t.ctx), plan.ref, plan.incoming);
        // i18n-ignore：给模型看的工具错误
        if (norm.problems.length) throw new Error(`基准问题的引用对不上本体，没有保存：\n${norm.problems.slice(0, 15).join("\n")}\n改好 types / metrics 后重新提交（默认是追加：只交要加或要改的题）。`);
        // 按引用改好的题再合并一次（追加；replace / remove 已经在确认卡上让用户看过要删掉的）
        const merged = mergeBenchmarkCases((await storedBenchmarkCases(asUser(t.ctx), plan.ref)).cases, norm.cases as never, { replace: p.replace === true, remove: p.remove });
        const locale = localeOf(t);
        // 写入时再去重、超过上限按话题挑（P1 E5）；搭建模式写的题记来源 generated
        const saved = await saveBenchmarkQuestions(asUser(t.ctx), plan.ref, merged.cases, locale, { origin: "generated" });
        const st = await benchmarkStatus(asUser(t.ctx), plan.ref, { draft: true });
        const note = [
          translate(locale, saved.removedDuplicates ? SAVED_NOTE_DUPLICATES : SAVED_NOTE, { count: saved.count, removed: saved.removedDuplicates }),
          ...(saved.dropped.length ? [translate(locale, SAVED_NOTE_DROPPED, { max: BENCHMARK_MAX, questions: saved.dropped.map((x) => `「${x}」`).join("、") })] : []),
        ].join(locale === "en" ? ". " : "。");
        return kit.textResult({
          ...saved,
          note,
          ontology: { id: plan.ref, name: plan.name },
          added: merged.added,
          updated: merged.updated,
          removed: merged.removed.length,
          answerability: { rate: st.answerability.rate, answerable: st.answerability.answerable, total: st.answerability.total, excluded: st.answerability.excluded },
          // i18n-ignore：给模型看的话
          next: `「${plan.name}」的基准问题：新增 ${merged.added} 道、改了 ${merged.updated} 道${merged.removed.length ? `、删掉 ${merged.removed.length} 道` : ""}，现在一共 ${saved.count} 道（已有的题默认保留；要删题用 remove，整套换用 replace，都会先请用户确认）。接着调 run_ontology_checks。基准问题保存后就生效，不用发布。`,
        });
      },
    },
    {
      name: "publish_ontology",
      label: ONTOLOGY_CHECK_LABELS.publish_ontology,
      description:
        "第 10 步：在这个对话里发布本体（要用户确认，确认卡就是发布对话框的检查与确认，用户点「发布」才发）。用户说「发布吧」「可以发了」，或检查都过了要收尾时调用。" +
        "不能发布（用户没有权限、没有要发布的改动、发布检查没过）时不出确认卡，结果里写原因和下一步。" +
        "发布成功后，结果就是「已发布，现在就可以问」卡（带 3 个能直接点的建议问题）：不要再用 ask_user 或 show_card 列建议问题；还没导入的上传表格接着导入。",
      parameters: publishParams,
      executionMode: "sequential",
      async execute(_id: string, p: Static<typeof publishParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await still(t, context as never);
        const user = asUser(t.ctx);
        let plan = await publishPlan(t, p);
        if (plan.data.comparePending) {
          await waitCompare(user, plan.data.withCore?.ontologyId ?? plan.data.ontologyId, context?.abortSignal);
          plan = await publishPlan(t, p);
        }
        // 和公共本体一起发布（场景是空的）：先发公共本体，再让场景引用这次搭的类型并发布
        const together = plan.data.withCore;
        let r: { v: number };
        let scenarioError: string | undefined;
        if (together) {
          const both = await publishWithCore(user, plan.data.ontologyId, { core: { id: together.ontologyId, name: together.name, v: together.v, draftHash: together.draftHash }, uses: together.uses, titles: together.titles }, { fromSession: t.sessionId });
          r = both.scenario ?? both.core;
          scenarioError = both.scenarioError;
        } else r = await publish(user, plan.data.ontologyId, { expectedDraftHash: plan.check.draftHash, fromSession: t.sessionId });
        const published = together && scenarioError ? together.ontologyId : plan.data.ontologyId;
        // 这次运行开始时装的本体是发布前的（一次运行内版本固定）：发布后重装，同一次运行里接着就能用新版本问、导入数据
        t.ontology = undefined;
        t.ontologyCatalog = undefined;
        // Kumi 的本体范围是运行开始时「已发布、看得到的」：第一次发布的这套补进来
        const scope = t.effectiveCfg?.ontology;
        const added = [...new Set([...(together ? [together.ontologyId] : []), ...(scenarioError ? [] : [plan.data.ontologyId])])].filter((id) => !(scope?.ids ?? []).includes(id));
        if (t.effectiveCfg && added.length)
          t.effectiveCfg = { ...t.effectiveCfg, ontology: { ...(scope ?? {}), ids: [...(scope?.ids ?? []), ...added], actions: scope?.actions ?? [] } };
        // 在这个会话里发布就是收尾：还在本体搭建里（发布收尾没认出它，例如没记过进度）也退出，页头「本体已发布 · 5/5」
        if (t.build?.active && t.build.kind === "ontology") {
          const { endBuild, withBuildFlags } = await import("../engine/build-modes.ts");
          t.build = await endBuild(t.ctx, t.sessionId, "published", t.runId || undefined);
          if (t.effectiveCfg) t.effectiveCfg = withBuildFlags(t.effectiveCfg, null);
        }
        const { applyBuildTools } = await import("../engine/tools.ts");
        await applyBuildTools(t).catch((e) => console.warn("[ontology] 发布后换本体工具失败：" + (e instanceof Error ? e.message : String(e))));
        const card = await publishedCardData(user, published, { name: scenarioError ? together!.name : plan.data.name });
        // i18n-ignore：给模型看的话
        const next =
          (together
            ? scenarioError
              ? `公共本体「${together.name}」已发布 v${together.v}（问数可以用了）；场景「${plan.data.name}」没发布上：${scenarioError}。用一句话告诉用户，按原因改好场景后再调 publish_ontology。`
              : `公共本体「${together.name}」和场景「${plan.data.name}」都发布好了（场景引用了 ${together.titles.join("、")}）。`
            : "发布好了。") +
          "「已发布，现在就可以问」卡和建议问题已经给用户看了（卡上能直接点）：不要再用 ask_user 或 show_card 列建议问题。" +
          "用一两句话说检查结果和现在能问什么；用户上传过、还没导入的表格（例如营销活动清单）现在就导入（preview_import → import_objects）。之后在任何会话里问，Kumi 都按这套本体回答。";
        return { content: [{ type: "text" as const, text: JSON.stringify({ published: true, ontology: { id: card.ontologyId, name: card.name }, v: r.v, ...(together ? { core: { id: together.ontologyId, v: together.v } } : {}), questions: card.questions, next }) }], details: card };
      },
    } as unknown as KumiTool<ToolContext>,
  ];
}
