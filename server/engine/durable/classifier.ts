// R9 分类器评估的独立实验（docs/superpowers/plans/2026-10-13-pi-durable-migration.md「R9 结论」）：不接入运行路径。
//
// pi-ai 1.1 的 models.classify()（openai-decisions / typesafe-system-one / Cloudflare Clef / llama.cpp）回答
// choice / score / bool 三类问题，不生成文字，按输入 tokens 计价。这里把 Kumi 的三个意图路由写成分类问题，
// 再把答案读回成和现有关键词做法同一种形状的决定，方便日后接入或在真实模型上跑同一组样例对比：
//   1. 搭建模式：这句话要不要进入搭建，是本体 / 应用 / 接入（buildIntentContext → readBuildIntent）；
//   2. 本体选择：目录模式下多个场景都可能相关时选哪个，拿不准就让用户选（ontologyPickContext → readOntologyPick）；
//   3. 资产提示重排：assetHints 的候选按相关概率重排、去掉不相关的（assetRerankContext → readAssetRerank）。
// 共同约束：一次请求一个预算（classifyWithBudget：超时 / 出错 / 拿不准都返回 null，调用方退回关键词结果）；
// 成本按目录价折积分（classifierCredits / estimateCredits）。给分类器看的说明用英文，不是界面文案。
import type { ClassifierContext, ClassifierModel, ClassifierApi, ClassifierOptions, ClassifierResult, Usage } from "@earendil-works/pi-ai";
import { CREDIT_MARKUP, MICROS_PER_CREDIT } from "../../../shared/billing/types.ts";
import { estimateTokens, relevantScenarios, rankCatalog, type CatalogEntry } from "../../ontology/summary.ts";

/** 第 3 节的评估门槛：延迟 < 300ms、单次 < 0.05 积分 */
export const INTENT_BUDGET_MS = 300;
export const INTENT_MAX_CREDITS = 0.05;
/** 用户的话最多带多少字给分类器 */
const MESSAGE_MAX = 500;

/** Models.classify 或某个适配器的 classify（同签名） */
export type ClassifyFn = (model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options?: ClassifierOptions) => Promise<ClassifierResult>;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

// ---------------------------------------------------------------- 1. 搭建模式

export const BUILD_KINDS = ["none", "ontology", "app", "integration"] as const;
export type BuildKind = (typeof BUILD_KINDS)[number];

export function buildIntentContext(message: string, recent: string[] = []): ClassifierContext {
  return {
    state: { message: clip(message, MESSAGE_MAX), ...(recent.length ? { recentMessages: recent.slice(-2).map((m) => clip(m, 200)) } : {}) },
    questions: {
      build: {
        type: "choice",
        instructions:
          "The user talks to a business data assistant. Decide whether this message asks the assistant to build or change something (enter build mode), and what. Questions about data, analysis or reports are 'none'.",
        criteria: {
          none: "An everyday question or analysis request; nothing to build",
          ontology: "Define or change the business model: object types, metrics, relations, rules (an ontology)",
          app: "Make an app, page, dashboard or tool that others can use",
          integration: "Connect a new data source or platform (shop, ads account, database, API)",
        },
      },
    },
  };
}

/** 置信度够才给结论；拿不准、出错 → null（调用方照旧交给主模型判断 / start_build） */
export function readBuildIntent(r: ClassifierResult | null, minConfidence = 0.8): BuildKind | null {
  const a = r?.stopReason === "stop" ? r.answers.build : undefined;
  if (a?.type !== "choice" || !(BUILD_KINDS as readonly string[]).includes(a.choice)) return null;
  const p = a.probabilities[a.choice] ?? a.confidence;
  return p >= minConfidence ? (a.choice as BuildKind) : null;
}

// ---------------------------------------------------------------- 2. 本体选择

export const NO_ONTOLOGY = "_none";
export type OntologyPick = { kind: "one"; slug: string } | { kind: "ask"; slugs: string[] } | { kind: "none" };
export type OntologyCandidate = Pick<CatalogEntry, "slug" | "title" | "description" | "triggers">;

/** 一个 choice 问题：选项是候选场景的标识，另加「都不相关」 */
export function ontologyPickContext(message: string, candidates: OntologyCandidate[]): ClassifierContext {
  const criteria: Record<string, string> = {};
  for (const c of candidates) {
    const desc = clip(c.description || "", 80);
    criteria[c.slug] = [c.title, desc, c.triggers.length ? `keywords: ${c.triggers.join(", ")}` : ""].filter(Boolean).join(" — ");
  }
  criteria[NO_ONTOLOGY] = "None of these business scenarios is relevant";
  return {
    state: { message: clip(message, MESSAGE_MAX) },
    questions: {
      ontology: { type: "choice", instructions: "Which business scenario does this message need data from?", criteria },
    },
  };
}

/**
 * 读成和关键词做法同一种决定：最高概率 ≥ pick 且比第二名高 margin → 用它；
 * 有两个以上概率 ≥ ask 的场景 → 让用户选（ask_user）；「都不相关」最高 → none；其余 → null（退回关键词）。
 */
export function readOntologyPick(r: ClassifierResult | null, o: { pick?: number; margin?: number; ask?: number } = {}): OntologyPick | null {
  const a = r?.stopReason === "stop" ? r.answers.ontology : undefined;
  if (a?.type !== "choice") return null;
  const pick = o.pick ?? 0.7, margin = o.margin ?? 0.3, ask = o.ask ?? 0.2;
  const ranked = Object.entries(a.probabilities).sort((x, y) => y[1] - x[1]);
  if (!ranked.length) return null;
  const [top, p1] = ranked[0];
  const p2 = ranked[1]?.[1] ?? 0;
  if (top === NO_ONTOLOGY) return p1 >= pick ? { kind: "none" } : null;
  if (p1 >= pick && p1 - p2 >= margin) return { kind: "one", slug: top };
  const many = ranked.filter(([k, p]) => k !== NO_ONTOLOGY && p >= ask).map(([k]) => k);
  return many.length >= 2 ? { kind: "ask", slugs: many } : null;
}

/** 现在的关键词做法（rankCatalog + relevantScenarios + ontologyHintText 的语义），作为对照基线 */
export function keywordOntologyPick(entries: CatalogEntry[], message: string): OntologyPick {
  const rel = relevantScenarios(rankCatalog(entries, { userText: message }));
  if (!rel.length) return { kind: "none" };
  return rel.length === 1 ? { kind: "one", slug: rel[0].slug } : { kind: "ask", slugs: rel.map((e) => e.slug) };
}

// ---------------------------------------------------------------- 3. 资产提示重排

export type AssetCandidate = { id: string; kind: string; name: string; description?: string };

/** 每个候选一个 bool 问题（a0、a1……），各自独立给出「相关」的概率 */
export function assetRerankContext(message: string, hints: AssetCandidate[]): ClassifierContext {
  const questions: ClassifierContext["questions"] = {};
  hints.forEach((h, i) => {
    const what = `${h.kind} "${h.name}"${h.description ? `: ${clip(h.description, 80)}` : ""}`;
    questions[`a${i}`] = {
      type: "bool",
      instructions: `Would the workspace file ${what} help answer this message?`,
      criteria: { true: "Relevant to the message", false: "Not relevant" },
    };
  });
  return { state: { message: clip(message, MESSAGE_MAX) }, questions };
}

/** 按概率从高到低、去掉 < min 的；出错 → null（退回关键词顺序） */
export function readAssetRerank(r: ClassifierResult | null, hints: AssetCandidate[], min = 0.5): string[] | null {
  if (r?.stopReason !== "stop") return null;
  const scored: { id: string; p: number }[] = [];
  for (let i = 0; i < hints.length; i++) {
    const a = r.answers[`a${i}`];
    if (a?.type !== "bool") return null;
    if (a.probability >= min) scored.push({ id: hints[i].id, p: a.probability });
  }
  return scored.sort((x, y) => y.p - x.p).map((x) => x.id);
}

// ---------------------------------------------------------------- 预算内调用

export type BudgetedResult = { result: ClassifierResult | null; durationMs: number; reason?: "timeout" | "error" | "aborted" };

/** 在预算内问一次：不重试（重试必然超预算）；超时 / 出错 / 被中止返回 result = null，调用方用关键词结果 */
export async function classifyWithBudget(
  classify: ClassifyFn,
  model: ClassifierModel<ClassifierApi>,
  context: ClassifierContext,
  o: { budgetMs?: number; signal?: AbortSignal; options?: ClassifierOptions } = {},
): Promise<BudgetedResult> {
  const budget = AbortSignal.timeout(o.budgetMs ?? INTENT_BUDGET_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, budget]) : budget;
  const t0 = performance.now();
  // Models.classify / 适配器都不 reject，但只看 signal 的自定义实现可能拖着不返回：和预算赛跑
  const timedOut = new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true }));
  let result: ClassifierResult | null;
  try {
    result = await Promise.race([classify(model, context, { ...o.options, maxRetries: 0, signal }), timedOut]);
  } catch {
    return { result: null, durationMs: performance.now() - t0, reason: "error" };
  }
  const durationMs = performance.now() - t0;
  if (o.signal?.aborted) return { result: null, durationMs, reason: "aborted" };
  if (!result || budget.aborted || result.stopReason === "aborted") return { result: null, durationMs, reason: "timeout" };
  if (result.stopReason === "error") return { result: null, durationMs, reason: "error" };
  return { result, durationMs };
}

// ---------------------------------------------------------------- 成本

/** 目录价（美元）折成积分：× CREDIT_MARKUP ÷ 每积分微美元（与 Kumi 模型同口径） */
export function usdToCredits(usd: number): number {
  return (usd * 1_000_000 * CREDIT_MARKUP) / MICROS_PER_CREDIT;
}

/** 一次分类的实际积分（服务报了 token 数时；本地分类器没有用量 → 0） */
export function classifierCredits(usage: Usage | undefined): number {
  return usage ? usdToCredits(usage.cost.total) : 0;
}

/** 请求前的粗估：输入 tokens ≈ 状态 + 问题的 JSON（CJK 每字 1、其余每 4 字符 1），只计输入价 */
export function estimateInputTokens(context: ClassifierContext): number {
  return estimateTokens(JSON.stringify(context.state)) + estimateTokens(JSON.stringify(context.questions));
}

export function estimateCredits(model: Pick<ClassifierModel<ClassifierApi>, "cost">, context: ClassifierContext): number {
  return usdToCredits((estimateInputTokens(context) * model.cost.input) / 1_000_000);
}

// ---------------------------------------------------------------- 评估

export type EvalCase<I, E> = { input: I; expect: E };

/** 同一组标注样例上的准确率（关键词基线与分类器用同一个函数比，接真实模型时直接复用） */
export function accuracy<I, E>(cases: EvalCase<I, E>[], decide: (input: I) => E, same: (a: E, b: E) => boolean = (a, b) => JSON.stringify(a) === JSON.stringify(b)): { correct: number; total: number; rate: number; misses: I[] } {
  const misses: I[] = [];
  for (const c of cases) if (!same(decide(c.input), c.expect)) misses.push(c.input);
  const total = cases.length;
  return { correct: total - misses.length, total, rate: total ? (total - misses.length) / total : 0, misses };
}
