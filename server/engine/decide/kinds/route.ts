// 决策服务的一道题：这句话要想多深（设计 §3.4 的 route）。提交时问，和 ontology_pick / intent 合成一次请求。
// 默认 on（WP21 A/B 见 docs/product-review/stability-lang-wp21/report.md）：Kumi 思考等级「自动」时 deep ≥ 0.6 的运行升一档，
// 超时 / 拿不准 / normal / fast 按原档（server/engine/run-config.ts autoEffortLevel、durable/kumi-run.ts）。KUMI_DECIDE_ROUTE=shadow|off 关掉。
// 提问和评估集 run-decide.ts 是同一份（那里从这里引用），改了要重跑 E-decide-route。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { DecisionKindSpec } from "../index.ts";

export const ROUTE_BUDGET_MS = 500;
const MESSAGE_MAX = 500;
export const ROUTE_CLASSES = ["fast", "normal", "deep"] as const;
export type Route = (typeof ROUTE_CLASSES)[number];
export const ROUTE_THRESHOLDS = { deep: 0.6, fast: 0.6 } as const;

export const ROUTE_INSTRUCTIONS =
  "A marketing analytics assistant must decide how much thinking this request needs before it starts working. It can query ad, shop and web data, make tables and charts, write copy, and change campaigns after the user confirms.";
export const ROUTE_CRITERIA: Record<Route, string> = {
  fast: "A plain lookup of one metric for one common period (today, yesterday, last week, this month, last N days), optionally for one channel; nothing else is asked",
  normal: "A routine request done in a few straightforward steps: a table, breakdown, ranking or trend; one scenario lookup; a definition; short copywriting or translation; a single campaign change",
  deep: "Needs planning and judgement: open-ended diagnosis, comparing periods or items and drawing conclusions, totals on incomplete data, plans/briefs, building a model/app/integration, or bulk changes chosen by a condition",
};

export type RouteInput = { message: string };

export function routePrompt(message: string): ClassifierContext {
  return { state: { message: message.slice(0, MESSAGE_MAX) }, questions: { route: { type: "choice", instructions: ROUTE_INSTRUCTIONS, criteria: ROUTE_CRITERIA } } };
}

/** deep ≥ 0.6 → deep；fast ≥ 0.6 → fast；其余（含 deep 领先但不到 0.6）→ normal（只会慢、不会错） */
export function readRoute(result: ClassifierResult): { value: Route; p: number } | null {
  const a = result.stopReason === "stop" ? result.answers.route : undefined;
  if (a?.type !== "choice") return null;
  const pr = (k: Route) => a.probabilities[k] ?? 0;
  if (pr("deep") >= ROUTE_THRESHOLDS.deep) return { value: "deep", p: pr("deep") };
  if (pr("fast") >= ROUTE_THRESHOLDS.fast) return { value: "fast", p: pr("fast") };
  return { value: "normal", p: pr("normal") };
}

export const routeKind: DecisionKindSpec<RouteInput, Route> = {
  id: "route",
  budgetMs: ROUTE_BUDGET_MS,
  thresholds: ROUTE_THRESHOLDS,
  evalSet: "server/evals/multilingual/route",
  prompt: (i) => routePrompt(i.message),
  read: (r) => readRoute(r),
  show: (v) => v,
};
