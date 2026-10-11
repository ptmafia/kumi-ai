/**
 * 改前改后对比（P1 E2，设计 §12.2；计划 §A.8）：草稿和已发布版本各跑一遍受影响的基准题，逐题判「变好 / 退步 / 持平 / 硬伤」。
 * 结果记在草稿的 build.compare（构建元数据，不进 definitionHash）。「全部持平」不拦发布；比较出错只提醒。
 * P1-0 只放类型与常量；judgeCase / compareGate / compareLine 由 E2 实现。
 */
import type { Locale } from "../i18n/index.ts";
import type { BuildNote } from "./build/profile.ts";
import type { Issue } from "./issues.ts";
import type { Layer } from "./types.ts";

export type CaseSide = {
  status: "done" | "error";
  answerable: boolean;
  expected?: "pass" | "fail";
  consistency?: number;
  action?: { name: string; object?: string; refused: boolean };
};
export const HARD_KINDS = ["unanswerable", "wrong_number", "errored", "made_up_number", "wrong_action"] as const;
export type HardKind = (typeof HARD_KINDS)[number];
export type CaseOutcome = { caseId: string; input: string; outcome: "better" | "worse" | "same" | "hard" | "skipped"; hard?: HardKind; reason: BuildNote };
export type CompareResult = { better: number; worse: number; same: number; hard: number; skipped: number; cases: CaseOutcome[] };
export type CompareStatus = "waiting" | "running" | "done" | "error" | "none";
export type CompareRecord = {
  draftHash: string;
  baseV: number;
  caseIds: string[];
  /** 两次评估任务的 id */
  runs: { draft: string; published: string } | null;
  /** none = 没有受影响的题 */
  status: CompareStatus;
  startAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  result: CompareResult | null;
  error?: BuildNote;
};
/** 草稿改动后等多久再开始比较 */
export const COMPARE_DEBOUNCE_MS = 60_000;

/** 一道题的结论。E2 实现。 */
export function judgeCase(_c: { id: string; input: string; draft: CaseSide; published: CaseSide; pairwise?: "draft" | "published" | "tie" | null }): CaseOutcome {
  throw new Error("judgeCase is not implemented yet (ontology P1 task E2)");
}
/** 发布门槛：有退步或硬伤时要不要拦。E2 实现。 */
export function compareGate(_r: CompareRecord | null, _o: { layer: Layer; needed: boolean }): { block: boolean; issue: Issue | null } {
  throw new Error("compareGate is not implemented yet (ontology P1 task E2)");
}
/** 「改前改后：3 道变好 · 0 道退步 · 没有硬伤」。E2 实现。 */
export function compareLine(_r: CompareRecord | null, _locale: Locale): string {
  throw new Error("compareLine is not implemented yet (ontology P1 task E2)");
}
