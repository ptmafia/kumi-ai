// 决策服务的一道题：这句话要助手做什么（设计 §3.4 的 intent；类别见计划 WP13）。提交时问，和 ontology_pick / route 合成一次请求。
// 默认 on（WP13）：每类的阈值按评估集定（server/evals/multilingual 的 intent，E-decide-intent；门槛核对见 server/evals/multilingual/intent-gate.ts），
// 过不了门槛的类不判（阈值 OFF，读成拿不准）。结论怎么用见 server/engine/intent-hints.ts、server/engine/connect-first.ts。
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

/** 这一类不判（过不了门槛）：永远读成拿不准，交给主模型 */
export const OFF = Number.POSITIVE_INFINITY;

/**
 * 每类的阈值：最高概率 ≥ 它才算判出（decided），否则拿不准（unsure，probs 照给）。按 E-decide-intent（15 种写法，results/decide-jev.jsonl）
 * 逐类调到「每种写法的精确率都过门槛」：触发代答的 connect_platform ≥ 98%，其余 ≥ 90%（intent-gate.ts 按用法判对错，tests/lang-wp13-intent.test.ts 核对）。
 *   - connect_platform 0.85：0.8 时「Meta」一个词会被判成要接 Meta（i64），0.85 起 176/176；
 *   - ask_data / ask_definition 0.9：0.6 时「分别看三个平台再各给建议」判成问数、「ROAS」一个词判成问定义；
 *   - automation:schedule 0.95：再低就把「建一个每天盯花费的场景」判成定时自动化（i16、i18，稳定性 ML-build 的病因之一）；
 *   - build:ontology 0.7；wish 0.8（问一次做成哪一种：模糊的搭建愿望也算对，闲聊不算）；
 *   - build:app、chat：OFF。build:app 把「建一个每天盯花费和 ROAS 的场景」判成应用（0.9 以上仍有 3 次，就是 ML-build 误入应用），
 *     开了会把场景搭建带进应用；chat 把「今天怎么样」判成闲聊，又没有用处。
 */
export const INTENT_THRESHOLDS: Record<string, number> = {
  default: 0.6,
  connect_platform: 0.85,
  ask_data: 0.9,
  ask_definition: 0.9,
  "automation:schedule": 0.95,
  "build:ontology": 0.7,
  "build:app": OFF,
  chat: OFF,
  wish: 0.8,
};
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
