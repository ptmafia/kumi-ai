import { ClipboardCheck } from "lucide-react";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ReviewResultBlock } from "../../../shared/reviews";
import { VERDICT_LABEL, verdictTone } from "./labels";

/**
 * 写回会话的「评审结论」（交互卡片 §6.4）：每项的通过 / 退回 / 弃权、平均星、批注，每人的整体意见，链接到评审单。
 * 数据来自消息里的 <review_result> 块（shared/reviews.ts），刷新、分享、导出都在。
 */
export function ReviewResultCard({ result }: { result: ReviewResultBlock }) {
  const s = result.summary;
  return (
    <section aria-label={t("评审结论")} data-review-result={result.reviewId} className="flex w-full min-w-0 flex-col gap-2.5 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <ClipboardCheck aria-hidden className="size-4 shrink-0 text-ink-3" />
        <h3 className="m-0 min-w-0 flex-1 text-ui font-semibold break-words text-ink">{t("评审结论 · {title}", { title: result.card })}</h3>
        <Button variant="ghost" size="sm" onClick={() => go({ name: "review", reviewId: result.reviewId })}>
          {t("查看评审单")}
        </Button>
      </header>
      <p className="m-0 text-caption text-ink-3">
        {s.reason === "expired" ? t("已到截止时间，{n}/{total} 人提交", { n: s.responded, total: s.total }) : t("{n}/{total} 人提交", { n: s.responded, total: s.total })}
      </p>
      {/* 评审后服务端做了什么（本体动作通过后执行的结果，计划 P1 N4） */}
      {s.outcome && (
        <p data-review-outcome={s.outcome.status} className={cn("m-0 text-ui font-medium break-words", s.outcome.status === "done" ? "text-ok-fg" : s.outcome.status === "rejected" ? "text-ink-2" : "text-warn-fg")}>
          {t(s.outcome.message, s.outcome.params)}
        </p>
      )}
      {s.overall.length > 0 && (
        <ul aria-label={t("整体意见")} className="m-0 flex list-none flex-col gap-1 p-0">
          {s.overall.map((o, i) => (
            <li key={i} className="text-ui break-words text-ink-2">
              <span className="font-medium text-ink" data-user-content>{t("{name}：", { name: o.reviewer })}</span>
              <span className={cn("font-medium", verdictTone(o.verdict))}>{VERDICT_LABEL[o.verdict]}</span>
              {o.comment ? ` · ${o.comment}` : ""}
            </li>
          ))}
        </ul>
      )}
      {s.items.length > 0 && (
        <ul aria-label={t("逐项结果")} className="m-0 flex list-none flex-col gap-2 border-t border-divider p-0 pt-2.5">
          {s.items.map((it) => (
            <li key={it.id} className="flex min-w-0 flex-col gap-0.5">
              <p className="m-0 text-ui break-words text-ink">
                <span className="font-medium">{it.title}</span>
                <span className="text-caption text-ink-3">
                  {" · "}
                  {t("通过 {a} · 退回 {r} · 弃权 {b}", { a: it.approve, r: it.reject, b: it.abstain })}
                  {it.score !== null && <> · {t("平均 {n} 星", { n: it.score })}</>}
                </span>
              </p>
              {it.comments.map((c, i) => (
                <p key={i} className="m-0 pl-3 text-caption break-words text-ink-2">
                  {t("{name}：", { name: c.reviewer })}
                  <span className={verdictTone(c.verdict)}>{VERDICT_LABEL[c.verdict]}</span> · {c.comment}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
