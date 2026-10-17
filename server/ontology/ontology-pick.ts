// 多个场景本体时选哪个：关键词之上加一层意图判断（R9 结论「条件接」；评估 docs/product-review/jev-decisions/README.md 的 a 项）。
//
// 什么时候问：Kumi 的目录模式（场景多于一个，server/ontology/kumi-scope.ts）、新发的一条消息（不是续跑、不是子运行、不是被 @ 的 Agent），
//   这次对话还没在用某个场景，并且关键词结果不是「只命中一个、用户点名说中了它」（sceneNamed：名称、标识或非泛指的触发词）。
// 怎么问：一个 choice 问题，选项是最多 12 个候选场景（关键词命中的在前，再按目录顺序：最近用过 → 名称）加「都不相关」；
//   每个候选写名称、一句说明和它覆盖的叫法（触发词、指标与类型的叫法，最多 12 个）——评估里的 v2 写法，准确率 85% vs 关键词 54.9%。
// 什么时候发：目录一算出来（compileTools 里 prepareKumiCatalog）就发，和其余启动步骤（子工具集、会话打开、模型配置……）并行；
//   提交第一条消息前（kumi-run 的 ontologyPick 步骤）才等结果。整个判断的预算 PICK_BUDGET_MS（从发起算），超时、出错、拿不准一律照旧用关键词。
// 结果怎么用：只改 tc.ontologyCatalog.relevant——它决定 <ontology_hint> 隐藏提示（server/engine/intent-hints.ts）与场景提问卡：
//   明显是某一个（最高概率 ≥ 0.8 且比第二名高 0.1）→ 只提示它；几个都可能（≥ 2 个概率 ≥ 0.1）→ 提问卡让用户选；
//   「都不相关」≥ 0.8 → 不提示场景（用公共本体）。不替模型做决定：describe_ontology / 取数照旧由模型按目录挑，服务端的场景闸照旧。
// 记录：每次判断一个 span（kumi.intent.ontology_pick：用了哪个、耗时、结论；超时 / 出错标 error），一行计量（来源 intent）。
import type { ClassifierContext, Usage } from "@earendil-works/pi-ai";
import { classifyWithBudget, NO_ONTOLOGY, readOntologyPick, type OntologyPick } from "../engine/durable/classifier.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { RankedEntry } from "./kumi-scope.ts";
import type { CatalogEntry } from "./summary.ts";
import { sceneNamed } from "./scene-ask.ts";
import { ontologyPickEnabled, type IntentClassifier } from "../engine/intent-classifier.ts";

/** 从发起到出结论的预算（评估：p50 约 380ms、p95 430–520ms） */
export const PICK_BUDGET_MS = 600;
export const PICK_MAX_CANDIDATES = 12;
/** 阈值（评估里选错最少的一组：选错 1 次 / 153 条） */
export const PICK_THRESHOLDS = { pick: 0.8, margin: 0.1, ask: 0.1 } as const;
/** 每个候选最多写几个叫法 */
const COVERS_MAX = 12;
/** 用户的话最多带多少字 */
const MESSAGE_MAX = 500;

export type PickStatus = "picked" | "ask" | "none" | "unsure" | "timeout" | "error" | "aborted" | "unavailable" | "skipped";
export type PickOutcome = {
  status: PickStatus;
  /** 采用的结论（picked / ask / none 时有） */
  decision?: OntologyPick;
  durationMs: number;
  /** 找 Key / 查积分用了多久（从发起算） */
  resolveMs?: number;
  /** 分类请求本身用了多久 */
  classifyMs?: number;
  via?: string;
  model?: string;
  inputTokens?: number;
  /** 计量的毫积分（自带 Key 时 0） */
  credits?: number;
};
export type OntologyPickState = {
  candidates: RankedEntry[];
  /** 发起时关键词给出的相关场景（判断改了 relevant 之后，「当下的数用公共本体」这类按关键词命中几个的提示仍读它） */
  keyword: RankedEntry[];
  /** 发起时刻（performance.now()） */
  t0: number;
  done: Promise<PickOutcome>;
  outcome?: PickOutcome;
  /** relevant 已按判断结果改过 */
  applied?: boolean;
};

// ---------------------------------------------------------------- 纯函数

/** 候选：关键词命中的场景（得分高的在前），再按目录顺序补满，最多 12 个 */
export function pickCandidates(entries: RankedEntry[]): RankedEntry[] {
  const scen = entries.filter((e) => e.layer === "scenario");
  const hits = scen.filter((e) => e.score > 0).sort((a, b) => b.score - a.score);
  return [...new Set([...hits, ...scen])].slice(0, PICK_MAX_CANDIDATES);
}

/** 要不要问：关键词结果是「只命中一个、用户点名说中了它」时不问（点名是确定的，问了也只会更慢） */
export function shouldPick(relevant: Pick<RankedEntry, "title" | "slug" | "triggers">[], userText: string | undefined): boolean {
  if (!(userText ?? "").trim()) return false;
  return !(relevant.length === 1 && sceneNamed(relevant[0], userText));
}

/** 一个候选覆盖的叫法：触发词、指标与类型的叫法（目录匹配用的词里去掉名称与标识），最多 12 个 */
export function coversOf(e: Pick<CatalogEntry, "terms">): string[] {
  return [...new Set(e.terms.filter(([, w]) => w < 3).map(([w]) => w.trim()).filter(Boolean))].slice(0, COVERS_MAX);
}

/** 给分类器的问题（英文，不是界面文案）：与评估 eval-a-ontology.ts 的 contextV2 同一写法 */
export function ontologyPickPrompt(message: string, candidates: Pick<CatalogEntry, "slug" | "title" | "description" | "terms">[]): ClassifierContext {
  const criteria: Record<string, string> = {};
  for (const c of candidates) criteria[c.slug] = `${c.title}: ${c.description} Covers: ${coversOf(c).join(", ")}`;
  criteria[NO_ONTOLOGY] =
    "No specific scenario: everyday questions about current/live advertising data (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that the shared live data answers, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has";
  return {
    state: { message: message.slice(0, MESSAGE_MAX) },
    questions: {
      ontology: {
        type: "choice",
        instructions:
          "A marketing analytics assistant has several saved business scenarios (each a fixed dataset, often for one past promotion). Which scenario's data does the user's message need? Pick a scenario only when the message names it or clearly implies it (synonyms, its dates, its metrics). If several scenarios fit equally and the user did not say which (e.g. 'our big sales', 'which promotion'), spread the probability across them.",
        criteria,
      },
    },
  };
}

/** 结论 → 新的 relevant（null = 不改，照旧用关键词） */
export function relevantFromPick(d: OntologyPick | null, candidates: RankedEntry[]): RankedEntry[] | null {
  if (!d) return null;
  // 「都不相关」也推翻关键词只命中一个的情况（试过「只命中一个时照旧」：重放准确 91.5% → 90.2%、选错 6 → 8，不采用）
  if (d.kind === "none") return [];
  const bySlug = (s: string) => candidates.find((e) => e.slug === s);
  if (d.kind === "one") {
    const e = bySlug(d.slug);
    return e ? [e] : null;
  }
  const many = d.slugs.map(bySlug).filter((e): e is RankedEntry => !!e);
  return many.length >= 2 ? many : null;
}

const statusOf = (d: OntologyPick | null): PickStatus => (!d ? "unsure" : d.kind === "one" ? "picked" : d.kind === "ask" ? "ask" : "none");
const show = (d: OntologyPick | undefined) => (!d ? "" : d.kind === "one" ? `one:${d.slug}` : d.kind === "ask" ? `ask:${d.slugs.join(",")}` : "none");

// ---------------------------------------------------------------- 发起与等结果

/**
 * 目录算出来就发起（prepareKumiCatalog 调用）。不满足条件、开关关着时什么都不做；从不抛错、不阻塞（结果在 cat.pick.done 里）。
 * tc.pickOntology 由 wiring 只给 Kumi 自己回答的新消息打开（续跑、子运行、被 @ 的 Agent 都没有）。
 */
export function startOntologyPick(tc: ToolContext): void {
  const cat = tc.ontologyCatalog;
  if (!cat || !tc.pickOntology || cat.pick) return;
  // 一次运行只判断一次（运行中发布了本体会重装目录，那时用户的话早已答过）
  tc.pickOntology = false;
  if (!ontologyPickEnabled()) return;
  const text = tc.userText ?? "";
  // 在搭建里（新建本体、接数据……）：选场景用不上，不多等
  if (tc.build?.active) return;
  // 这次对话已经在用某个场景（接着问）：照旧，不重新选
  if ([...(tc.ontologyInUse ?? [])].some((id) => cat.entries.some((e) => e.id === id && e.layer === "scenario"))) return;
  if (!shouldPick(cat.relevant, text)) return;
  const candidates = pickCandidates(cat.entries);
  if (candidates.length < 2) return;
  const t0 = performance.now();
  const startedAt = Date.now();
  const done = runPick(tc, text, candidates, t0, startedAt).catch((e): PickOutcome => {
    console.warn("[ontology] 意图判断失败，用关键词：" + (e instanceof Error ? e.message : String(e)));
    return { status: "error", durationMs: performance.now() - t0 };
  });
  cat.pick = { candidates, keyword: cat.relevant, t0, done };
  void done.then((o) => {
    if (cat.pick) cat.pick.outcome = o;
  });
}

async function runPick(tc: ToolContext, text: string, candidates: RankedEntry[], t0: number, startedAt: number): Promise<PickOutcome> {
  // 明确要搭建的一句话（「帮我建一个……场景」）：同上（稳定性：搭建用例的首字多等了一次判断）
  const { explicitBuildKind } = await import("../engine/build-modes.ts");
  if (explicitBuildKind(text)) return { status: "skipped", durationMs: performance.now() - t0 };
  const { resolveIntentClassifier } = await import("../engine/intent-classifier.ts");
  const providerId = (tc.effectiveCfg as { providerId?: string } | undefined)?.providerId;
  const c = await resolveIntentClassifier(tc.ctx, providerId);
  const resolveMs = performance.now() - t0;
  if (!c) return { status: "unavailable", durationMs: resolveMs };
  const left = Math.floor(PICK_BUDGET_MS - resolveMs);
  const context = ontologyPickPrompt(text, candidates);
  // 预算到点时先让已经到达的响应处理完再放弃（budgetTimer），预算本身交给它；classifyWithBudget 的时限只作兜底
  const budget = budgetTimer(left);
  const signal = tc.abortSignal ? AbortSignal.any([tc.abortSignal, budget.signal]) : budget.signal;
  const r0 = left > 20 ? await classifyWithBudget(c.classify, c.model, context, { budgetMs: left + 1000, signal }) : { result: null, durationMs: 0, reason: "timeout" as const };
  budget.clear();
  const r = budget.signal.aborted && !tc.abortSignal?.aborted && !r0.result ? { ...r0, reason: "timeout" as const } : r0;
  const durationMs = performance.now() - t0;
  const decision = r.result ? readOntologyPick(r.result, PICK_THRESHOLDS) : null;
  const status: PickStatus = r.result ? statusOf(decision) : (r.reason ?? "error");
  const usage = r.result?.usage;
  const outcome: PickOutcome = { status, ...(decision ? { decision } : {}), durationMs, resolveMs, classifyMs: r.durationMs, via: c.via, model: c.model.id, ...(usage ? { inputTokens: usage.input } : {}) };
  // 计量与 span 不挡结果：提交前只等到这里
  void meterAndTrace(tc, c, outcome, usage, candidates.length, startedAt);
  return outcome;
}

/** 记一行计量（来源 intent，按 Jev 目录价）再写 span；都在结果之后做，失败只记日志 */
async function meterAndTrace(tc: ToolContext, c: IntentClassifier, o: PickOutcome, usage: Usage | undefined, candidates: number, startedAt: number): Promise<void> {
  if (usage && (usage.input || usage.output)) {
    const [{ meterModelUsage }, { runOf }, { intentCostMicros }] = await Promise.all([import("../billing/meter.ts"), import("../engine/run-context.ts"), import("../engine/intent-classifier.ts")]);
    const meter = tc.runId ? runOf(tc.runId)?.meter : undefined;
    o.credits = await meterModelUsage({
      workspaceId: tc.ctx.workspaceId,
      userId: meter?.userId ?? tc.ctx.userId ?? "",
      source: "intent",
      sourceRef: "ontology_pick",
      runId: tc.runId || null,
      agentId: tc.agentId ?? null,
      providerId: c.providerId,
      model: c.model.id,
      managed: c.managed,
      usage: { input: usage.input, output: usage.output, cacheRead: 0, cacheWrite: 0 },
      costMicros: intentCostMicros(c.model, usage),
      meterKey: tc.runId ? `intent:ontology_pick:${tc.runId}` : null,
    }).then(
      (x) => x.credits,
      (e) => {
        console.warn("[ontology] 意图判断计量失败：" + (e instanceof Error ? e.message : String(e)));
        return 0;
      },
    );
  }
  traceOutcome(tc, o, candidates, startedAt);
}

/**
 * 预算计时：到点后不立刻放弃，先让出两轮事件循环（setImmediate 在 I/O 之后跑）。启动时编译工具等同步工作会把事件循环占住几百毫秒，
 * 期间到达的分类响应排在 I/O 阶段，而到期的计时器先跑——直接按计时器放弃，会把已经到了的结果扔掉（稳定性实测：先这样时 37/59 次「超时」）。
 */
export function budgetTimer(ms: number): { signal: AbortSignal; clear: () => void; fired: Promise<void> } {
  const ctrl = new AbortController();
  let done!: () => void;
  const fired = new Promise<void>((r) => (done = r));
  const t = setTimeout(() => setImmediate(() => setImmediate(() => (ctrl.abort(), done()))), Math.max(0, ms));
  return { signal: ctrl.signal, clear: () => clearTimeout(t), fired };
}

/** 一个 span（运行追踪里看得到）+ 计数；不写用户的话和概率以外的东西 */
function traceOutcome(tc: ToolContext, o: PickOutcome, candidates: number, startedAt: number): void {
  void (async () => {
    const { inc } = await import("../metrics.ts");
    inc("intent_ontology_pick_total", { status: o.status, via: o.via ?? "none" });
    if (!tc.runId) return;
    const { recordSpan, rootSpanId } = await import("../engine/telemetry.ts");
    const failed = o.status === "timeout" || o.status === "error";
    recordSpan(
      { workspaceId: tc.ctx.workspaceId, runId: tc.runId },
      {
        parentId: rootSpanId(tc.runId),
        name: "kumi.intent.ontology_pick",
        attributes: {
          status: o.status,
          via: o.via ?? "",
          model: o.model ?? "",
          candidates,
          durationMs: Math.round(o.durationMs),
          resolveMs: Math.round(o.resolveMs ?? 0),
          classifyMs: Math.round(o.classifyMs ?? 0),
          decision: show(o.decision),
          inputTokens: o.inputTokens ?? 0,
          credits: o.credits ?? 0,
        },
        startedAt,
        endedAt: startedAt + o.durationMs,
        ...(failed ? { status: "error" as const, error: o.status === "timeout" ? `意图判断超过 ${PICK_BUDGET_MS}ms，用关键词` : "意图判断出错，用关键词" } : {}),
      },
    );
  })().catch(() => {});
}

/**
 * 提交第一条消息前（kumi-run）：等判断结果（最多等到预算用完）并按它改 relevant。没发起过时立即返回。
 * 返回这一步实际等了多久（毫秒；并行做完的话接近 0）。
 */
export async function settleOntologyPick(tc: ToolContext): Promise<number> {
  const cat = tc.ontologyCatalog;
  const st = cat?.pick;
  if (!cat || !st || st.applied !== undefined) return 0;
  const w0 = performance.now();
  // 判断本身已按预算收尾；这里再兜一层（解析 Key、查积分卡住时也不多等）
  const left = Math.max(0, PICK_BUDGET_MS + 50 - (w0 - st.t0));
  const guard = budgetTimer(left);
  const outcome = await Promise.race([st.done, guard.fired.then(() => null)]);
  guard.clear();
  const next = outcome?.decision ? relevantFromPick(outcome.decision, st.candidates) : null;
  st.applied = !!next;
  if (next) cat.relevant = next;
  return performance.now() - w0;
}
