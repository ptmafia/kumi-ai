import { CircleCheck, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { REDEPLOY_BATCH } from "../../../../shared/landing-pages/code.ts";
import { applyKind, applyLine, failedNames, type RedeployState } from "./model";

/**
 * 「配置已经存好了，线上页面更新得怎么样」：发布在外的页面在后台重新部署（可以关掉对话框、稍后回来看）。
 * 进行中给进度；部分失败列出页面名 +「重试」；截断（每次最多 200 页）给「继续更新」；失败给原因 +「重试」。
 * 这里的按钮只重推、不写库（配置早就存好了），文案走「已更新 / 更新失败」那组，不说「已保存」。
 */
export function RedeployNotice({ state, busy, canEdit, onRetry }: { state: RedeployState | null; busy: boolean; canEdit: boolean; onRetry: (mode: "retry" | "continue") => void }) {
  const k = applyKind(state);
  if (!state || k === "none") return null;
  if (k === "pending")
    return (
      <div role="status" className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-code-redeploy="pending">
        <Loader2 aria-hidden className="mt-0.5 size-3.5 shrink-0 animate-spin" />
        <p className="m-0">{t("正在更新发布在外的页面：{done}/{n}。可以关掉这个窗口，稍后回来看结果。", { done: state.processed, n: state.total })}</p>
      </div>
    );
  if (k === "done")
    return (
      <p className="m-0 flex items-center gap-1.5 text-caption text-ink-3" data-code-redeploy="done">
        <CircleCheck aria-hidden className="size-3.5 shrink-0" />
        {t("最近一次更新：{n} 个线上页面已是最新的代码", { n: state.ok + state.hosted })}
      </p>
    );
  const detail = k === "partial" || k === "failed" ? failedNames(state) : "";
  const text =
    k === "truncated"
      ? t("已更新 {ok} 个发布在外的页面。每次最多更新 {batch} 个，还有 {rest} 个没更新。", { ok: state.ok, batch: REDEPLOY_BATCH, rest: Math.max(0, state.total - state.processed) })
      : k === "failed" && state.error
        ? t("线上页面更新失败：{error}", { error: state.error })
        : applyLine(null, state);
  return (
    <div role="alert" className="flex items-start justify-between gap-3 rounded-md border border-warn-border bg-warn-surface px-3 py-2" data-code-redeploy={k}>
      <div className="flex min-w-0 gap-2 text-caption text-warn-fg">
        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="m-0">{text}</p>
          {detail && <p className="m-0 break-words">{detail}</p>}
        </div>
      </div>
      {canEdit && (
        <Button variant="secondary" size="sm" className="shrink-0" disabled={busy} onClick={() => onRetry(k === "truncated" ? "continue" : "retry")} data-code-redeploy-action={k === "truncated" ? "continue" : "retry"}>
          {busy && <Loader2 className="animate-spin" />}
          {k === "truncated" ? t("继续更新") : t("重试更新")}
        </Button>
      )}
    </div>
  );
}
