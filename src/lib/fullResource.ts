import type { Resource } from "../../shared/types";

/** bootstrap / GET /resources 给的配置资源是摘要（server/resource-summary.ts）：提示词、技能正文、集成动作参数要按需取 */
export const isSummary = (r: Pick<Resource, "data"> | undefined | null): boolean => !!(r?.data as { _summary?: unknown } | undefined)?._summary;

/**
 * 页面该用哪一份：本来就是全文 → 它；摘要 → 取回的同一个资源的全文（还没取回时 undefined）。
 * 刷新后摘要变新（updatedAt 变了）、新全文还在路上时先沿用上一份全文，页面不闪成「不存在」；资源没了 → undefined。
 */
export function pickFull<T extends Pick<Resource, "id" | "data">>(summary: T | undefined, full: T | undefined): T | undefined {
  if (!summary) return undefined;
  if (!isSummary(summary)) return summary;
  return full && full.id === summary.id ? full : undefined;
}
