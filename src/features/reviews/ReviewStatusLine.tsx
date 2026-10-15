import { ClipboardList } from "lucide-react";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import type { SessionReview } from "./types";

/** 卡片下方的评审状态（交互卡片 §6.2）：「评审中 · n/total」，结束后「评审已结束 · n/total」；点了打开评审单 */
export function ReviewStatusLine({ review }: { review: SessionReview }) {
  const text =
    review.status === "open"
      ? t("评审中 · {n}/{total}", { n: review.responded, total: review.total })
      : review.status === "cancelled"
        ? t("评审已撤销")
        : t("评审已结束 · {n}/{total}", { n: review.responded, total: review.total });
  return (
    <button
      type="button"
      data-review-status={review.status}
      onClick={() => go({ name: "review", reviewId: review.id })}
      className="relative hit-area mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-xs text-caption text-ink-3 outline-none hover:text-ink-2 focus-visible:shadow-focus"
    >
      <ClipboardList aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate" title={text}>
        {text}
      </span>
    </button>
  );
}
