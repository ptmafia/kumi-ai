/**
 * 评审记录的界面逻辑（纯函数）：「待处理」空的时候写哪句、每条记录怎么评审的、改了什么、版本历史里「由谁评审 / 确认」那一行。
 * 数据：GET /ontology/:id/changes/history 与版本列表的 reviews（server/ontology/review-log.ts）。
 */
import { joinList, t } from "@/lib/i18n";
import { CHANGE_KIND_NOUN } from "../../../shared/ontology/changes.ts";
import type { ReviewLogEntry, ReviewLogItem, VersionReview } from "../../../shared/ontology/review-log.ts";

/** 「待处理」空的时候的一句说明：有评审记录时说确认过的已记为评审通过；从来没有时不假装有记录 */
export function pendingEmptyLine(history: number): string {
  return history > 0
    ? t("没有待评审的修改。在确认卡上确认过的口径改动已记为评审通过，谁在什么时候认可的都在评审记录里。")
    : t("没有待评审的修改。助手提出的口径、动作等改动需要评审时，会列在这里。");
}

/** 怎么评审的 */
export function reviewViaLabel(e: Pick<ReviewLogEntry, "via" | "verdict">): string {
  if (e.via === "confirmed") return t("在确认卡上确认");
  if (e.via === "review") return t("评审单");
  return e.verdict === "reject" ? t("在本体页直接退回") : t("在本体页直接通过");
}

/** 结论 */
export const verdictLabel = (v: ReviewLogEntry["verdict"]) => (v === "approve" ? t("reviewlog::通过") : v === "reject" ? t("reviewlog::退回") : t("reviewlog::已评审"));

/** 一条改动：「指标 · 预算合计」「属性 · 营销活动 · 预算」 */
export const reviewItemTitle = (i: ReviewLogItem): string => [t(CHANGE_KIND_NOUN[i.kind]), i.owner, i.title || i.name].filter(Boolean).join(" · ");

/** 记录里的人名（查不到名字的写「已离开的成员」；评审单还没人提交时写「评审人」） */
export function whoLine(by: string[], nameOf: (id: string) => string): string {
  const names = by.map((id) => nameOf(id) || t("已离开的成员"));
  return names.length ? joinList(names) : t("评审人");
}

/** 发布在哪一版 */
export const publishedLine = (e: Pick<ReviewLogEntry, "v" | "verdict">): string | null => (e.verdict === "reject" ? null : e.v ? t("在 v{v} 发布", { v: e.v }) : t("还没发布"));

/** 版本历史里的一行：这一版里的改动由谁评审 / 确认 */
export function versionReviewLine(reviews: VersionReview[] | undefined, nameOf: (id: string) => string): string | null {
  if (!reviews?.length) return null;
  return reviews
    .map((r) => {
      const who = whoLine(r.by, nameOf);
      const one = r.items === 1;
      if (r.via === "confirmed") return one ? t("{who} 在确认卡上确认了 1 项改动", { who }) : t("{who} 在确认卡上确认了 {n} 项改动", { who, n: r.items });
      if (r.via === "review") return one ? t("{who} 在评审单里通过了 1 项改动", { who }) : t("{who} 在评审单里通过了 {n} 项改动", { who, n: r.items });
      return one ? t("{who} 在本体页直接通过了 1 项改动", { who }) : t("{who} 在本体页直接通过了 {n} 项改动", { who, n: r.items });
    })
    .join(t("；"));
}
