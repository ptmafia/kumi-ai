// 评审单（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §6）的纯函数：前后端共用。
//   - 哪些卡片能发起评审、评审项从卡片里怎么取；
//   - 评审人提交的校验、关闭时的结论汇总；
//   - 写回来源会话的消息：一行给人看的话（按发起人的语言）+ <review_result> JSON 块（给模型）。前端显示时剥掉块，
//     用块里的汇总渲染「评审结论」卡（与 <card_action> 同一种写法）。
import { msg, translate, type Locale } from "./i18n/index.ts";
import { actionableChecklistItems, type CardType, type ResolvedCard } from "./cards/types.ts";
import { changeReviewItems, type OntologyChangesData } from "./ontology/changes.ts";

export const REVIEWABLE_CARD_TYPES = ["compare", "checklist", "meta_ad", "google_ad", "email", "channel_post", "ontology_changes", "ontology_action"] as const satisfies readonly CardType[];
export const isReviewableCard = (type: string): boolean => (REVIEWABLE_CARD_TYPES as readonly string[]).includes(type);
/**
 * 只能由服务端发起评审的卡片（本体动作的主管评审，计划 P1 N4）：用户不能在卡片上再发起一次（通过会执行动作）；
 * 评审人只能通过或退回（不能弃权）；第一位评审人给出结论评审就结束。
 */
export const SERVER_REVIEW_CARD_TYPES = ["ontology_action"] as const satisfies readonly CardType[];
export const isServerReviewCard = (type: string): boolean => (SERVER_REVIEW_CARD_TYPES as readonly string[]).includes(type);

export const REVIEW_VERDICTS = ["approve", "reject", "abstain"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export type ReviewStatus = "open" | "closed" | "cancelled";
export type ReviewCloseReason = "all_responded" | "manual" | "expired";

export const REVIEW_COMMENT_MAX = 2000;
export const REVIEW_INSTRUCTIONS_MAX = 2000;
export const REVIEWERS_MAX = 20;
export const REVIEW_DEFAULT_DUE_MS = 2 * 86_400_000;
export const REVIEW_MAX_DUE_MS = 30 * 86_400_000;
/** 同一评审单的 review_responded 通知在这段时间内合并成一条 */
export const REVIEW_RESPONDED_MERGE_MS = 10 * 60_000;
/** 写回会话的可见消息（role: custom, display: true）的 customType */
export const REVIEW_RESULT_TYPE = "kumi.review_result";

export type ReviewItem = { id: string; title: string };

/**
 * 评审项：对比卡片的版本、清单的条目；渠道预览（广告、邮件、帖子）是一个整体，只有整体意见；
 * 本体变更清单按分组（口径、身份、划分……，可以整组通过；标题是源文案，评审页翻译）
 */
export function reviewItemsOf(card: Pick<ResolvedCard, "type" | "data">): ReviewItem[] {
  if (card.type === "ontology_changes") return changeReviewItems(card.data as OntologyChangesData);
  const d = card.data as { items?: { id: unknown; title?: unknown; text?: unknown }[] };
  if (card.type === "compare") return (d.items ?? []).map((x) => ({ id: String(x.id), title: String(x.title ?? x.text ?? x.id) }));
  // 清单的通过项（severity ok）没什么可评审的
  if (card.type === "checklist") return actionableChecklistItems((d.items ?? []) as { id: unknown; text?: unknown; severity?: unknown }[]).map((x) => ({ id: String(x.id), title: String(x.text ?? x.id) }));
  return [];
}

/** 来源卡片要打星（对比卡片 score: stars）时评审页才显示星 */
export const reviewHasStars = (card: Pick<ResolvedCard, "type" | "data">) => card.type === "compare" && (card.data as { score?: string }).score === "stars";

export type ReviewResponseInput = { itemId: string; verdict: ReviewVerdict; score?: number | null; comment?: string };

/** 提交的校验：返回错误文案（msg 源文案，调用方 fail 出去），没问题返回 null。itemId 为空串是整体意见，可选——只逐项给意见也能提交，但至少要有一项 */
export function reviewResponsesError(items: ReviewItem[], responses: ReviewResponseInput[], o: { stars: boolean; decisive?: boolean }): { key: string; params?: Record<string, string | number> } | null {
  const ids = new Set(items.map((i) => i.id));
  const seen = new Set<string>();
  for (const r of responses) {
    if (seen.has(r.itemId)) return { key: msg("同一项提交了重复的意见") };
    seen.add(r.itemId);
    if (r.itemId !== "" && !ids.has(r.itemId)) return { key: msg("评审项「{id}」不在这张评审单里"), params: { id: r.itemId } };
    if (!(REVIEW_VERDICTS as readonly string[]).includes(r.verdict)) return { key: msg("结论只能是通过、退回或弃权") };
    // 要做决定的评审（本体动作）：只能通过或退回，而且要给整体结论
    if (o.decisive && r.verdict === "abstain") return { key: msg("这张评审单只能通过或退回") };
    if (r.score !== undefined && r.score !== null) {
      if (!o.stars || r.itemId === "") return { key: msg("这张评审单不打星") };
      if (!Number.isInteger(r.score) || r.score < 1 || r.score > 5) return { key: msg("打分只能是 1–5 星") };
    }
    if (r.comment !== undefined && (typeof r.comment !== "string" || [...r.comment].length > REVIEW_COMMENT_MAX)) return { key: msg("每条意见最多 {n} 字"), params: { n: REVIEW_COMMENT_MAX } };
  }
  if (!seen.size) return { key: msg("至少给出一项意见（逐项或整体）") };
  if (o.decisive && !seen.has("")) return { key: msg("请选择通过或退回") };
  return null;
}

export type ReviewComment = { reviewer: string; verdict: ReviewVerdict; score?: number; comment?: string };
export type ReviewSummaryItem = ReviewItem & { approve: number; reject: number; abstain: number; score: number | null; comments: ReviewComment[] };
export type ReviewSummary = {
  reason: ReviewCloseReason;
  responded: number;
  total: number;
  items: ReviewSummaryItem[];
  /** 每人的整体意见 */
  overall: { reviewer: string; verdict: ReviewVerdict; comment?: string }[];
  /**
   * 评审结束后服务端做了什么（本体动作的主管评审：通过后以发起人身份执行）。message 是源文案、params 插值，
   * 写回会话时按发起人的语言、评审结论卡按界面语言翻译
   */
  outcome?: ReviewOutcome;
};
/** done = 已执行；unknown = 结果不明；skipped = 通过了但情况变了 / 没有权限，没有执行；failed = 执行失败；rejected = 退回 / 过期 / 没人通过，没有执行 */
export type ReviewOutcome = { status: "done" | "unknown" | "skipped" | "failed" | "rejected"; message: string; params?: Record<string, string | number> };

/** 关闭时的结论汇总：每项的通过 / 退回 / 弃权数、平均分（一位小数）、批注；每人的整体意见 */
export function summarizeReview(o: {
  reason: ReviewCloseReason;
  items: ReviewItem[];
  reviewers: { userId: string; name: string; respondedAt: number | null }[];
  responses: { userId: string; itemId: string; verdict: string; score: number | null; comment: string }[];
}): ReviewSummary {
  const nameOf = new Map(o.reviewers.map((r) => [r.userId, r.name]));
  const order = new Map(o.reviewers.map((r, i) => [r.userId, i]));
  const rs = [...o.responses].sort((a, b) => (order.get(a.userId) ?? 99) - (order.get(b.userId) ?? 99));
  const items = o.items.map((it) => {
    const mine = rs.filter((r) => r.itemId === it.id);
    const scores = mine.map((r) => r.score).filter((x): x is number => typeof x === "number");
    return {
      ...it,
      approve: mine.filter((r) => r.verdict === "approve").length,
      reject: mine.filter((r) => r.verdict === "reject").length,
      abstain: mine.filter((r) => r.verdict === "abstain").length,
      score: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
      comments: mine
        .filter((r) => r.comment.trim())
        .map((r) => ({ reviewer: nameOf.get(r.userId) ?? r.userId, verdict: r.verdict as ReviewVerdict, ...(typeof r.score === "number" ? { score: r.score } : {}), comment: r.comment.trim() })),
    };
  });
  const overall = rs
    .filter((r) => r.itemId === "")
    .map((r) => ({ reviewer: nameOf.get(r.userId) ?? r.userId, verdict: r.verdict as ReviewVerdict, ...(r.comment.trim() ? { comment: r.comment.trim() } : {}) }));
  return { reason: o.reason, responded: o.reviewers.filter((r) => r.respondedAt).length, total: o.reviewers.length, items, overall };
}

export type ReviewResultBlock = { reviewId: string; stepId: string; card: string; summary: ReviewSummary };

const BLOCK_START = "\n\n<review_result>\n";
const BLOCK_END = "\n</review_result>";

/** 给人看的那一行（按发起人的语言） */
export function reviewResultLine(title: string, summary: ReviewSummary, locale: Locale): string {
  const params = { title, n: summary.responded, total: summary.total };
  return summary.reason === "expired"
    ? translate(locale, "评审「{title}」已到截止时间：{n}/{total} 人提交", params)
    : translate(locale, "评审「{title}」已结束：{n}/{total} 人提交", params);
}

/** 写回会话的正文：人话一行（评审后服务端做了什么时再加一行）+ <review_result> 块（块里是汇总，给模型；界面用它渲染「评审结论」卡） */
export function buildReviewResultText(o: { reviewId: string; stepId: string; title: string; summary: ReviewSummary; locale: Locale }): string {
  const block: ReviewResultBlock = { reviewId: o.reviewId, stepId: o.stepId, card: o.title, summary: o.summary };
  const outcome = o.summary.outcome ? `\n${translate(o.locale, o.summary.outcome.message, o.summary.outcome.params)}` : "";
  return `${reviewResultLine(o.title, o.summary, o.locale)}${outcome}${BLOCK_START}${JSON.stringify(block).replaceAll("</review_result>", "<\\/review_result>")}${BLOCK_END}`;
}

/** 从消息正文里剥掉 <review_result> 块 */
export function stripReviewResultBlock(text: string): { text: string; result?: ReviewResultBlock } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith(BLOCK_END.trim())) return { text };
  try {
    const result = JSON.parse(text.slice(i + BLOCK_START.length, text.trimEnd().length - BLOCK_END.trim().length).trim()) as ReviewResultBlock;
    return { text: text.slice(0, i), result };
  } catch {
    return { text };
  }
}
