import { useCallback, useEffect, useMemo, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { ArrowLeft, Check, CircleAlert, Star } from "lucide-react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { go } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { StickyPageBar } from "@/components/PageHeader";
import { useConfirm } from "@/components/useConfirm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { usePageTitle } from "@/app/pageTitle";
import { cn } from "@/lib/utils";
import { REVIEW_COMMENT_MAX, isServerReviewCard, type ReviewVerdict } from "../../../shared/reviews";
import { CardView } from "../cards/CardView";
import { CardEnvContext } from "../cards/CardImage";
import { ReviewResultCard } from "./ReviewResultCard";
import { reviewItemTitle } from "../cards/bodies/ontologyChangesModel";
import { VERDICT_LABEL } from "./labels";
import type { ReviewView } from "./types";

type Draft = Record<string, { verdict?: ReviewVerdict; score?: number | null; comment: string }>;
const READ_ONLY_ENV = { readOnly: true };

/**
 * 评审页 #/reviews/:id（交互卡片 §6.3）：标题、发起人、截止时间、说明、进度（谁评了）；只读的卡片快照；
 * 逐项「通过 / 退回 / 弃权」、打星（来源卡片要打星时）、批注；整体意见与「提交」。关闭前可以反复改。
 * 发起人（或有管理权限的人）可以提前结束或撤销；结束后显示结论汇总。
 */
export function ReviewPage({ reviewId }: { reviewId: string }) {
  const [review, setReview] = useState<ReviewView | null>(null);
  usePageTitle(review?.name);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const load = useCallback(async () => {
    try {
      const r = await api<ReviewView>(`/reviews/${encodeURIComponent(reviewId)}`);
      setReview(r);
      setError(null);
      return r;
    } catch (e) {
      setError({ status: (e as { status?: number }).status, message: (e as Error).message });
      return null;
    }
  }, [reviewId]);
  // 打开时把自己已经提交的意见填进草稿
  useEffect(() => {
    void load().then((r) => {
      if (!r) return;
      setDraft(r.me.isReviewer ? mine(r) : {});
    });
  }, [load]);
  // 进行中每 20 秒刷新一次进度
  useEffect(() => {
    if (review?.status !== "open") return;
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
  }, [review?.status, load]);

  const responded = useMemo(() => review?.reviewers.filter((r) => r.respondedAt).length ?? 0, [review]);
  // 重新加载（界面扫描 M5：加载失败时只有「去资产库」，没有重试）
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    const r = await load();
    setRetrying(false);
    if (r) setDraft(r.me.isReviewer ? mine(r) : {});
  };
  // 已经显示着的评审单刷新失败（进行中每 20 秒刷新一次）：网络抖动保留页面，下一次再试；被删 / 没权限了（404、403）照样换成错误页
  if (error && (!review || error.status === 404 || error.status === 403))
    return (
      <EmptyState
        icon={CircleAlert}
        title={error.status === 404 ? t("评审单不存在或你没有权限查看") : t("加载失败")}
        description={error.status === 404 ? t("它可能已被删除，或没有邀请你评审。") : error.message}
        action={
          error.status === 404 ? (
            <Button onClick={() => go({ name: "assets" })}>{t("去资产库")}</Button>
          ) : (
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => void retry()} disabled={retrying}>
                {retrying && <Spinner aria-hidden />}
                {retrying ? t("正在加载…") : t("重试")}
              </Button>
              <Button variant="secondary" onClick={() => go({ name: "assets" })}>
                {t("去资产库")}
              </Button>
            </div>
          )
        }
      />
    );
  if (!review)
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  const r = review;
  const set = (itemId: string, patch: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [itemId]: { ...(d[itemId] ?? { comment: "" }), ...patch } }));
  // 评审人在关闭前只拿得到自己的意见：有就是提交过
  const submitted = r.me.isReviewer && r.responses.length > 0;
  // 要做决定的评审（本体动作，通过会执行）：只能通过或退回，必须给整体结论；第一位评审人提交后评审就结束
  const decisive = isServerReviewCard(r.card.card.type);
  // 整体意见可选：只逐项给意见也能提交，但至少要有一项
  const missing = decisive ? (!draft[""]?.verdict ? t("请选择通过或退回") : null) : !Object.values(draft).some((v) => v.verdict) ? t("至少给出一项意见（逐项或整体）") : null;
  const submit = async () => {
    if (missing || busy) return;
    setBusy(true);
    try {
      const responses = Object.entries(draft)
        .filter(([, v]) => v.verdict)
        .map(([itemId, v]) => ({ itemId, verdict: v.verdict!, ...(r.stars && itemId && v.score ? { score: v.score } : {}), comment: v.comment.trim() }));
      const next = await put<ReviewView>(`/reviews/${encodeURIComponent(r.id)}/responses`, { responses });
      setReview(next);
      toast.success(next.status === "closed" ? t("已提交，评审已结束") : t("已提交，关闭前还可以修改"));
    } catch (e) {
      toast.error(t("提交失败：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const statusBadge = r.status === "open" ? <Badge variant="info">{t("评审中")}</Badge> : r.status === "cancelled" ? <Badge variant="neutral">{t("已撤销")}</Badge> : <Badge variant="ok">{t("已结束")}</Badge>;
  return (
    <div data-review-page={r.status} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {confirmEl}
      <StickyPageBar className="flex flex-wrap items-center gap-2 px-6 py-3">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回")} onClick={() => (history.length > 1 ? history.back() : go({ name: "assets" }))}>
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="m-0 truncate font-serif text-title-sm font-semibold text-ink" title={r.name}>
            {r.name}
          </h1>
          {/* 窄屏放不下时换行（不截断：截止时间是要看全的） */}
          <p className="m-0 text-caption break-words text-ink-3">
            {t("{name} 发起", { name: r.createdBy.name })} · <span title={formatFullTime(r.dueAt)}>{t("截止 {time}", { time: formatListTime(r.dueAt) })}</span>
          </p>
        </div>
        {statusBadge}
        {r.me.canClose && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                ask({
                  title: t("撤销这次评审？"),
                  description: t("评审人不能再提交，结论不会写回会话。"),
                  confirmLabel: t("撤销"),
                  onConfirm: async () => setReview(await post<ReviewView>(`/reviews/${encodeURIComponent(r.id)}/cancel`, {})),
                })
              }
            >
              {t("撤销")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                ask({
                  title: t("现在结束评审？"),
                  description: t("还没提交的人不能再提交；按已有的意见汇总，写回会话。"),
                  confirmLabel: t("结束评审"),
                  tone: "primary",
                  onConfirm: async () => setReview(await post<ReviewView>(`/reviews/${encodeURIComponent(r.id)}/close`, {})),
                })
              }
            >
              {t("结束评审")}
            </Button>
          </>
        )}
      </StickyPageBar>
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-6 py-5">
        {r.instructions && (
          <section aria-label={t("说明")} className="rounded-lg border border-border-soft bg-surface px-4 py-3">
            <p className="m-0 text-caption text-ink-3">{t("说明")}</p>
            <p className="m-0 text-ui whitespace-pre-wrap break-words text-ink">{r.instructions}</p>
          </section>
        )}
        <section aria-label={t("进度")} className="flex flex-col gap-1.5">
          <h2 className="m-0 text-ui font-semibold text-ink">{t("进度 · {n}/{total} 人提交", { n: responded, total: r.reviewers.length })}</h2>
          <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
            {r.reviewers.map((x) => (
              <li key={x.userId} className="flex min-w-0 items-center gap-1 text-caption text-ink-2">
                {x.respondedAt ? <Check aria-hidden className="size-3.5 text-ok-fg" /> : <span aria-hidden className="size-3.5 rounded-full border border-border-strong" />}
                <span className="truncate">{x.name}</span>
                <span className="text-ink-3">{x.respondedAt ? t("已提交") : x.required ? t("必须评审 · 未提交") : t("未提交")}</span>
              </li>
            ))}
          </ul>
        </section>
        {r.summary && <ReviewResultCard result={{ reviewId: r.id, stepId: r.stepId, card: r.name, summary: r.summary }} />}
        <CardEnvContext.Provider value={READ_ONLY_ENV}>
          <CardView details={{ ...r.card, card: { ...r.card.card, actions: [] } }} />
        </CardEnvContext.Provider>
        {r.me.canRespond && (
          <form
            aria-label={t("你的意见")}
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {r.items.map((it) => (
              <ItemOpinion key={it.id} title={r.card.card.type === "ontology_changes" ? reviewItemTitle(it.id, it.title) : it.title} stars={r.stars} value={draft[it.id]} onChange={(p) => set(it.id, p)} />
            ))}
            <ItemOpinion title={decisive ? t("你的结论") : t("整体意见")} overall stars={false} decisive={decisive} value={draft[""]} onChange={(p) => set("", p)} />
            <div className="flex flex-wrap items-center justify-end gap-2">
              {missing && <span className="text-caption text-ink-3">{missing}</span>}
              <Button type="submit" disabled={!!missing || busy}>
                {busy ? t("提交中…") : submitted ? t("更新我的意见") : t("提交")}
              </Button>
            </div>
          </form>
        )}
        {r.me.isReviewer && r.status !== "open" && <p className="m-0 text-caption text-ink-3">{t("评审已经结束，不能再修改意见。")}</p>}
      </div>
    </div>
  );
}

/** 自己已经提交过的意见（再打开时预填；评审人在关闭前只拿得到自己的） */
function mine(r: ReviewView): Draft {
  const d: Draft = {};
  for (const x of r.responses) d[x.itemId] = { verdict: x.verdict, score: x.score, comment: x.comment };
  return d;
}

function ItemOpinion({ title, overall, stars, decisive, value, onChange }: { title: string; overall?: boolean; stars: boolean; decisive?: boolean; value?: Draft[string]; onChange: (p: Partial<Draft[string]>) => void }) {
  const score = value?.score ?? 0;
  return (
    <fieldset data-review-item={overall ? "overall" : title} className="m-0 flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <legend className="sr-only">{title}</legend>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {/* 至少留出一行标题的宽度：放不下时结论按钮换到下一行，而不是把标题挤成一个字一行 */}
        <span className={cn("min-w-32 flex-1 basis-40 text-ui break-words text-ink", overall && "font-semibold")}>
          {title}
        </span>
        <Segmented<ReviewVerdict | "">
          aria-label={t("「{name}」的结论", { name: title })}
          value={value?.verdict ?? ""}
          onChange={(v) => v && onChange({ verdict: v })}
          options={(decisive ? (["approve", "reject"] as const) : (["approve", "reject", "abstain"] as const)).map((v) => ({ value: v, label: VERDICT_LABEL[v] }))}
        />
        {stars && (
          <div role="radiogroup" aria-label={t("给「{name}」打分", { name: title })} className="flex items-center">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={score === n}
                aria-label={t("{n} 星", { n })}
                onClick={() => onChange({ score: score === n ? null : n })}
                // 星星挨着排：撑出去的命中区会盖住下一颗（点第 2 颗右边变成 3 星），所以按钮本身就做到 32px，不用 hit-area
                className="rounded-xs p-2 text-ink-4 outline-none transition-colors duration-fast hover:text-warn-fg focus-visible:shadow-focus"
              >
                <Star aria-hidden className={cn("size-4", n <= score && "fill-current text-warn-fg")} />
              </button>
            ))}
          </div>
        )}
      </div>
      <Textarea
        rows={2}
        maxLength={REVIEW_COMMENT_MAX}
        aria-label={overall ? t("整体意见") : t("「{name}」的批注", { name: title })}
        placeholder={decisive ? t("退回时写明原因（发起人会看到）") : overall ? t("写下你的整体意见（可选）") : t("批注（可选）")}
        value={value?.comment ?? ""}
        onChange={(e) => onChange({ comment: e.target.value })}
      />
    </fieldset>
  );
}
