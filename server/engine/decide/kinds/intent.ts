// 决策服务的一道题：这句话要助手做什么（设计 §3.4 的 intent；类别见计划 WP13）。提交时问，和 ontology_pick / route 合成一次请求。
// 默认 shadow：只记录，不改行为；强提示、先接后答由 WP13 按评估集（server/evals/multilingual 的 intent，E-decide-intent）调好阈值后再接。
// 提问与类别说明和评估集 run-decide.ts 是同一份（那里从这里引用），改了要重跑 E-decide-intent。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { DecisionKindSpec } from "../index.ts";

export const INTENT_BUDGET_MS = 600;
const MESSAGE_MAX = 500;

/** 类别 → 英文说明（名称是给代码读的标识，不是界面文案） */
export const INTENT_CLASSES: Record<string, string> = {
  ask_data: "Asks for numbers, tables, charts, rankings or comparisons from data",
  ask_definition: "Asks what a metric or term means or how it is calculated",
  "build:ontology": "Wants to set up a business scenario / data model so the assistant understands their data",
  "build:app": "Wants a dashboard, report page or small tool built",
  "build:integration": "Wants their own system / API / MCP server / data source connected (not a standard ad-platform login)",
  "build:agent": "Wants a dedicated assistant / agent created",
  "automation:schedule": "Wants something done automatically on a schedule (every Monday, daily, monthly)",
  "automation:condition": "Wants an alert or action when a condition is met (below/above a threshold)",
  "connect_platform:meta": "Wants to connect / authorize / reconnect a Meta (Facebook/Instagram) ads account",
  "connect_platform:google_ads": "Wants to connect / authorize a Google Ads account",
  "connect_platform:ga4": "Wants to connect GA4 / Google Analytics",
  "connect_platform:shopify": "Wants to connect a Shopify store",
  "connect_platform:tiktok_ads": "Wants to connect a TikTok Ads account",
  "connect_platform:line_ads": "Wants to connect a LINE Ads account",
  copywriting: "Wants copy written, rewritten or translated",
  today: "Asks what is going on or needs attention today",
  wish: "A vague wish or complaint without a concrete request",
  parallel: "Several independent tasks to be done at once",
  chat: "Greeting, thanks, small talk, or asks who the assistant is",
};
export type IntentClass = string;
export const INTENT_INSTRUCTIONS =
  "A marketing analytics assistant (it can query ad/shop/web data, build scenarios, dashboards and integrations, create agents and automations, connect ad platforms, and write copy) received this message. What does the user want it to do?";

/**
 * 每类的阈值：最高概率 ≥ 它才算判出（decided），否则拿不准（unsure，probs 照给）。
 * connect_platform 会触发代答（先接后答），按 WP13 的约定 0.85；其余先用 0.6，WP13 按 E-decide-intent 逐类调。
 */
export const INTENT_THRESHOLDS: Record<string, number> = { default: 0.6, connect_platform: 0.85 };
export const intentThreshold = (c: string): number => INTENT_THRESHOLDS[c] ?? INTENT_THRESHOLDS[c.split(":")[0]] ?? INTENT_THRESHOLDS.default;

export type IntentInput = { message: string };

export function intentPrompt(message: string): ClassifierContext {
  return { state: { message: message.slice(0, MESSAGE_MAX) }, questions: { intent: { type: "choice", instructions: INTENT_INSTRUCTIONS, criteria: INTENT_CLASSES } } };
}

export function readIntent(result: ClassifierResult): { value: IntentClass; p: number } | null {
  const a = result.stopReason === "stop" ? result.answers.intent : undefined;
  if (a?.type !== "choice" || !(a.choice in INTENT_CLASSES)) return null;
  const p = a.probabilities[a.choice] ?? a.confidence;
  return p >= intentThreshold(a.choice) ? { value: a.choice, p } : null;
}

export const intentKind: DecisionKindSpec<IntentInput, IntentClass> = {
  id: "intent",
  budgetMs: INTENT_BUDGET_MS,
  thresholds: INTENT_THRESHOLDS,
  evalSet: "server/evals/multilingual/intent",
  prompt: (i) => intentPrompt(i.message),
  read: (r) => readIntent(r),
  show: (v) => v,
};
