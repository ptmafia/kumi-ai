/**
 * 使用缺口与别名（P1 E1，设计 §12.1；计划 §A.6）：Agent 用本体时「没找到 / 只找到一部分 / 缺指标 / 被纠正 / 问过」的记录，
 * 攒够次数后由评判模型提议补同义词、别名、说明或指标。P1-0 只放类型、常量与 gapKey；gapEvidenceText 由 E1 实现。
 */
import type { Locale } from "../i18n/index.ts";
import { benchmarkKey } from "./answerability.ts";
import { sha256Hex } from "./hash.ts";
import { normalizeText } from "./normalize-text.ts";

export const GAP_KINDS = ["resolve_none", "resolve_partial", "metric_missing", "correction", "asked"] as const;
export type GapKind = (typeof GAP_KINDS)[number];
export type GapEvent = {
  ontologyId: string;
  kind: GapKind;
  term: string;
  userId: string;
  runId: string;
  detail?: { expected?: string; metric?: string; candidates?: string[] };
};
export const GAP_STATUSES = ["open", "proposed", "applied", "dismissed"] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];
export type GapProposal =
  | { kind: "synonym"; target: { ref: "type" | "property" | "metric" | "segment"; name: string; type?: string }; reason: string }
  | { kind: "alias"; objectId: string; type: string; reason: string }
  | { kind: "guidance"; on?: string; metric?: string; text: string; triggers: string[]; reason: string }
  | { kind: "metric"; need: string; reason: string }
  | { kind: "none"; reason: string };

/** 只看最近几天的缺口 */
export const GAP_WINDOW_DAYS = 30;
/** 同一个缺口至少出现几次才处理 */
export const GAP_MIN_COUNT = 3;
/** 被纠正（correction）至少几次才处理 */
export const GAP_CORRECTION_MIN = 2;
/** 一次运行最多记几个缺口 */
export const GAP_PER_RUN_MAX = 10;
/** users 列最多记几个人 */
export const GAP_USERS_MAX = 20;
export const GAP_TERM_MAX = 80;
export const GAP_EXPECTED_MAX = 200;
/** open 的缺口多少天没再出现就删 */
export const GAP_OPEN_TTL_DAYS = 90;
/** 撤销自动加的别名后，同一个缺口多少天内不再提议 */
export const GAP_UNDO_COOLDOWN_DAYS = 30;
/** asked 行的 detail.runIds 保留最近几个 */
export const ASKED_RUN_IDS_MAX = 3;
/** 每周最多从真实提问里挑几道基准题 */
export const HISTORY_PER_WEEK_MAX = 3;

/** onto_gaps.key：asked 用 sha256(benchmarkKey(term))（整句提问，长度不定）；其余用 normalizeText(term) */
export function gapKey(kind: GapKind, term: string): string {
  return kind === "asked" ? sha256Hex(benchmarkKey(term)) : normalizeText(term);
}

/** 缺口依据的一句话：「最近 30 天有 4 次问到『复购』没找到 · 3 个人」。E1 实现。 */
export function gapEvidenceText(_g: { kind: GapKind; term: string; count: number; users: number }, _locale: Locale): string {
  throw new Error("gapEvidenceText is not implemented yet (ontology P1 task E1)");
}
