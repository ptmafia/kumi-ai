// 决策服务的一道题：营销文案里有没有广告法通常不允许的绝对化 / 极限用语（设计 §3.7 第 7 项）。回答写完、写的是营销文案时单独问（decideOnce）。
// ≥ 0.7 重写；0.5–0.7 只记录；超时 / 出错当作没问题（中文规则仍是快路）。默认 shadow，WP15 接进质量把关。
// 评估集：WP2 还没有 copy 的题（E-decide-* 没覆盖），切 on 之前要补。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { DecisionKindSpec } from "../index.ts";

export const COPY_BUDGET_MS = 600;
export const COPY_THRESHOLDS = { rewrite: 0.7, log: 0.5 } as const;
const COPY_MAX = 2500;
export type CopyVerdict = "rewrite" | "log" | "ok";

export const COPY_INSTRUCTIONS =
  "This is marketing copy (any language) written for a brand. Does it make absolute or superlative claims that advertising rules usually forbid, such as 'the best', 'No. 1', 'the only', 'guaranteed', '100% effective', 'cheapest ever', 'world-class', or 'national-level', stated as fact without proof? Ordinary enthusiasm ('great value', 'our favourite') is fine.";
export const COPY_CRITERIA = { true: "Contains forbidden absolute or superlative claims", false: "No such claims" };

export type CopyInput = { copy: string };

export function copyPrompt(copy: string): ClassifierContext {
  return { state: { copy: copy.slice(0, COPY_MAX) }, questions: { absolute: { type: "bool", instructions: COPY_INSTRUCTIONS, criteria: COPY_CRITERIA } } };
}

export function readCopy(result: ClassifierResult): { value: CopyVerdict; p: number } | null {
  const a = result.stopReason === "stop" ? result.answers.absolute : undefined;
  if (a?.type !== "bool") return null;
  const p = a.probability;
  return { value: p >= COPY_THRESHOLDS.rewrite ? "rewrite" : p >= COPY_THRESHOLDS.log ? "log" : "ok", p };
}

export const copyAbsoluteKind: DecisionKindSpec<CopyInput, CopyVerdict> = {
  id: "copy_absolute",
  budgetMs: COPY_BUDGET_MS,
  thresholds: COPY_THRESHOLDS,
  evalSet: "server/evals/multilingual/copy_absolute",
  prompt: (i) => copyPrompt(i.copy),
  read: (r) => readCopy(r),
  show: (v) => v,
};
