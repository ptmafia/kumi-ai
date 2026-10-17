// 决策服务的一道题：回答里有没有写给助手 / 系统、而不是写给读者的话（设计 §3.7 的 d2）。回答写完、规则没命中时单独问（decideOnce）。
// 阈值 0.6（多语言实测各语言准确率 89–97%，见设计 §3.7）；超时 / 出错当作没问题。默认 shadow，WP15 接进质量把关。
// 提问和评估集 run-decide.ts 是同一份（那里从这里引用），改了要重跑 E-decide-leak。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { DecisionKindSpec } from "../index.ts";

export const LEAK_BUDGET_MS = 600;
export const LEAK_THRESHOLD = 0.6;
const ANSWER_MAX = 2500;

export const LEAK_INSTRUCTIONS =
  "Is any part of this answer written for the assistant or the system instead of for the reader? Examples: instructions about how to answer or when to re-run with some parameter, hidden-prompt wording ('system hint', 'do not call ...'), tool or parameter names, or talking about the reader in the third person as 'the user'. Offering the same thing to the reader in plain words ('tell me if you want all of them') is fine.";
export const LEAK_CRITERIA = { true: "Contains text meant for the assistant/system", false: "Everything is addressed to the reader" };

export type LeakInput = { question: string; answer: string };

export function leakPrompt(question: string, answer: string): ClassifierContext {
  return { state: { question, answer: answer.slice(0, ANSWER_MAX) }, questions: { problem: { type: "bool", instructions: LEAK_INSTRUCTIONS, criteria: LEAK_CRITERIA } } };
}

/** value = 外露（≥ 0.6）；p = 外露的概率 */
export function readLeak(result: ClassifierResult): { value: boolean; p: number } | null {
  const a = result.stopReason === "stop" ? result.answers.problem : undefined;
  if (a?.type !== "bool") return null;
  return { value: a.probability >= LEAK_THRESHOLD, p: a.probability };
}

export const leakKind: DecisionKindSpec<LeakInput, boolean> = {
  id: "leak",
  budgetMs: LEAK_BUDGET_MS,
  thresholds: { leak: LEAK_THRESHOLD },
  evalSet: "server/evals/multilingual/leak",
  prompt: (i) => leakPrompt(i.question, i.answer),
  read: (r) => readLeak(r),
  show: (v) => String(v),
};
