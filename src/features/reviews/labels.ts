import { t } from "@/lib/i18n";
import type { ReviewVerdict } from "../../../shared/reviews";

export const VERDICT_LABEL: Record<ReviewVerdict, string> = { approve: t("verdict::通过"), reject: t("verdict::退回"), abstain: t("verdict::弃权") };
export const verdictTone = (v: ReviewVerdict) => (v === "approve" ? "text-ok-fg" : v === "reject" ? "text-err-fg" : "text-ink-3");
