// 评审单的前端类型（与 server/engine/reviews.ts 的 ReviewView / SessionReview 一致）
import type { CardDetails } from "../../../shared/cards/types";
import type { ReviewItem, ReviewStatus, ReviewSummary, ReviewVerdict } from "../../../shared/reviews";

export type ReviewView = {
  id: string;
  name: string;
  status: ReviewStatus;
  sessionId: string;
  stepId: string;
  agentId: string;
  card: CardDetails;
  items: ReviewItem[];
  stars: boolean;
  instructions: string;
  dueAt: number;
  continueOnClose: boolean;
  createdBy: { id: string; name: string };
  createdAt: number;
  closedAt: number | null;
  closedBy: string | null;
  reviewers: { userId: string; name: string; required: boolean; respondedAt: number | null }[];
  responses: { userId: string; itemId: string; verdict: ReviewVerdict; score: number | null; comment: string; updatedAt: number }[];
  summary: ReviewSummary | null;
  me: { isReviewer: boolean; canRespond: boolean; canClose: boolean };
};

/** 来源会话的状态条：卡片下方「评审中 · n/total」 */
export type SessionReview = { id: string; stepId: string; status: ReviewStatus; responded: number; total: number; dueAt: number };

export type Person = { id: string; name: string; email: string; role?: string };
