// AI 读区块数据给可撤回改动（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 16；设计 2026-11-22-ptengine-native-design.md §3.4）。
// 服务端 server/landing-pages/block-tools.ts 生成、编辑器 AI 面板里的建议卡（src/features/landing-pages/editor/block-data/BlockSuggestionsCard.tsx）显示，前后端共用这一份。
import type { BlockDevice, BlockRangeKind, AnalysisLevel } from "./block-metrics.ts";

/** 只读：读一页每个区块的上线数据（带证据字段） */
export const PAGE_BLOCKS_TOOL = "ptengine_page_blocks";
/** 把 2–3 条有证据的改动方案交给用户（不改页面；用户在卡上看改动、采用） */
export const BLOCK_SUGGEST_TOOL = "lp_block_suggest";
/** 一次最多几条建议 */
export const BLOCK_SUGGESTIONS_MAX = 3;
/** 一条建议最多几条证据 */
export const SUGGESTION_EVIDENCE_MAX = 3;

/**
 * 能力标志：建议上的「做成 A/B 测试」。第 3 期（A/B 测试，计划 Task 19 起）上线前为 false，按钮不渲染（不放做不到的控件）；
 * 第 3 期接上后改为按 A/B 测试能力判定，点了用这条建议的改动预填版本 B。
 */
export const AB_TEST_FROM_SUGGESTION = false;

/** 证据里能引用的区块指标（同 BlockMetricValues 的比率与停留） */
export const SUGGESTION_BLOCK_METRICS = ["impressionRate", "avgStaySec", "exitRate", "conversionRate"] as const;
export type SuggestionBlockMetric = (typeof SUGGESTION_BLOCK_METRICS)[number];
/** 页面级证据（只有整页数据时）：跳出率、平均停留、退出率、转化率 */
export const SUGGESTION_PAGE_METRICS = ["bounceRate", "avgDurationSec", "exitRate", "conversionRate"] as const;
export type SuggestionPageMetric = (typeof SUGGESTION_PAGE_METRICS)[number];

/** 一条证据：数字由服务端从区块数据里取（模型只指出看哪块、哪项、跟谁比），不经模型转写 */
export type SuggestionEvidence = {
  /** 哪一块（第 n 块 = 线上那一版里的顺序）；页面级证据为 null */
  block: { id: string; n: number; name: string } | null;
  metric: SuggestionBlockMetric | SuggestionPageMetric;
  /** 比率 0–1；停留是秒 */
  value: number;
  /** 跟全页平均（page）或上一版同一块 / 整页（previous）比；不比为 null */
  compare: { against: "page" | "previous"; value: number; version?: number } | null;
  /** 曝光不到 100 次：数字仅供参考 */
  lowSample?: boolean;
};

/** 改动里的一处（「看改动」逐处对照用）：id 是改后页面里能定位的元素（删掉的为 null） */
export type SuggestionChange = { id: string | null; block: string | null; kind: "text" | "style" | "insert" | "delete" | "move" | "replace"; before?: string; after?: string };

export type BlockSuggestion = {
  /** 这次调用里的编号（s1、s2…） */
  key: string;
  title: string;
  /** 对证据的解释（为什么这么改）；可空 */
  why: string | null;
  evidence: SuggestionEvidence[];
  /** 改动本身（与 module_edit 的 op 数组同形状，已补好 id） */
  ops: unknown[];
  changes: SuggestionChange[];
  /** 改了什么（服务端按 op 写的一句句，界面语言） */
  summary: string[];
  /** 这条改动碰到的顶层区块与它们在基线里的指纹（采用前对比：碰到的块被人改过就不悄悄覆盖）；$order 是顶层区块的顺序 */
  touched: { id: string; sha: string }[];
};

export type BlockSuggestionsDetails = {
  kind: "lp_block_suggestions";
  v: 1;
  pageId: string;
  pageName: string;
  sessionId: string;
  /** 建议写的时候草稿的修订号 */
  baseRev: number;
  device: BlockDevice;
  range: { kind: BlockRangeKind; from: string; to: string } | null;
  /** 数据是线上第几版的 */
  version: number | null;
  /** 数据的层级：blocks 区块级 / page 只有整页 / none 没有数据（按页面内容给的建议） */
  level: AnalysisLevel;
  suggestions: BlockSuggestion[];
  createdAt: number;
};

export function isBlockSuggestionsDetails(v: unknown): v is BlockSuggestionsDetails {
  const d = v as Partial<BlockSuggestionsDetails> | null;
  return !!d && d.kind === "lp_block_suggestions" && d.v === 1 && typeof d.pageId === "string" && typeof d.sessionId === "string" && Array.isArray(d.suggestions);
}

/**
 * 卡上每条建议现在的状态（GET /landing-pages/:id/block-suggestions）：open 可以采用 / adopted 已采用（rev 是那一笔修订）/ undone 采用后撤回了（可以再采用）/
 * stale 碰到的区块在建议之后被改过（staleBlocks 是块名），按旧内容写的不悄悄覆盖。
 */
export type SuggestionStatus = "open" | "adopted" | "undone" | "stale";
export type SuggestionState = { key: string; status: SuggestionStatus; rev?: number; staleBlocks?: string[] };
export type BlockSuggestionStates = { draftRev: number; states: SuggestionState[] };

/** POST /landing-pages/:id/block-suggestions/adopt 的结果：编辑器照 ops 在画布上应用这一笔（进撤销栈），toast「已改 · 撤回」按 rev 撤回 */
export type AdoptSuggestionResult = { rev: number; baseRev: number; label: string; ops: unknown[] };

/** 修订的 origin：一条建议的采用与撤回都记它（卡片据此显示「已采用 / 已撤回」） */
export const suggestionOrigin = (stepId: string, key: string) => `lpbs:${stepId}:${key}`;
