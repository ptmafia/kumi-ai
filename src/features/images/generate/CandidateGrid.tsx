import { AlertCircle, Check, RefreshCw, Sparkles } from "lucide-react";
import { toHash } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Candidate } from "./useImageGeneration";

/**
 * 候选图网格（照 frontend-base QuickImageEditShell 的网格）：一格 = 一个 relative 容器 + 兄弟按钮（选中 / 重试这一张），不嵌套按钮。
 * 出图中的格是转圈（逐张出来就逐张换成图）；失败的格写原因并给「重试这一张」；已出图的格右上角也有「重新生成这一张」。
 */
export function CandidateGrid({
  candidates,
  active,
  onActive,
  onRetry,
  locked,
  aspect = "4/3",
  columns = 3,
}: {
  candidates: Candidate[];
  /** 选中的格（-1 = 没选 / 原图） */
  active: number;
  onActive: (index: number) => void;
  onRetry: (index: number) => void;
  /** AI 正在改页面时不能重试（与生成、应用一起锁） */
  locked?: boolean;
  /** 格子的比例（CSS aspect-ratio） */
  aspect?: string;
  columns?: number;
}) {
  return (
    <ul className={cn("m-0 grid gap-2 p-0", columns === 3 ? "grid-cols-3" : columns === 2 ? "grid-cols-2" : "grid-cols-1")} aria-label={t("生成的候选图")} data-image-gen-grid>
      {candidates.map((c, i) => {
        const chosen = active === i;
        const label = t("第 {n} 张", { n: i + 1 });
        return (
          <li key={c.key} className="relative list-none" data-image-gen-cell={c.status}>
            <div className={cn("relative overflow-hidden rounded-md border-2 bg-surface-2", chosen ? "border-accent-ink" : "border-transparent")} style={{ aspectRatio: aspect }}>
              {c.status === "done" ? (
                // 整格就是点击目标（铺满格子），不需要另加命中区
                <button type="button" className="absolute inset-0 outline-none focus-visible:shadow-focus" aria-pressed={chosen} aria-label={label} onClick={() => onActive(i)} data-hit-exempt="full-cell">
                  <img src={c.image.url} alt="" className="h-full w-full object-cover" draggable={false} />
                  {chosen && (
                    <span className="absolute bottom-1 left-1 inline-flex items-center gap-1 rounded-xs bg-surface/90 px-1.5 py-0.5 text-micro text-ink shadow-pop">
                      <Check className="size-3" aria-hidden />
                      {t("已选")}
                    </span>
                  )}
                </button>
              ) : c.status === "pending" ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-micro text-ink-3" role="status">
                  <Spinner className="size-4" />
                  {t("正在生成…")}
                </div>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-2 text-center" role="alert">
                  <AlertCircle className="size-4 text-err-fg" aria-hidden />
                  <span className="line-clamp-3 text-micro text-ink-2" title={c.error}>
                    {c.error || t("这一张没出来")}
                  </span>
                  <Button variant="secondary" size="sm" className="h-6 px-2 text-micro" disabled={locked} onClick={() => onRetry(i)}>
                    {t("重试这一张")}
                  </Button>
                </div>
              )}
            </div>
            {c.status === "done" && (
              <Button
                variant="secondary"
                size="icon"
                className="absolute top-1 right-1 size-6 rounded-xs bg-surface/90 shadow-pop"
                disabled={locked}
                onClick={() => onRetry(i)}
                aria-label={t("重新生成第 {n} 张", { n: i + 1 })}
                title={t("重新生成这一张")}
              >
                <RefreshCw className="size-3" />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 没有能出图的连接：说清楚怎么开通（不是置灰无说明）。能管模型连接的人（所有者）给「去设置模型连接」；
 * 别人只说请所有者开通，不给走不通的链接
 */
export function NoImageGen({ onNavigate, compact = true, canConfigure }: { onNavigate?: () => void; compact?: boolean; canConfigure: boolean }) {
  if (!canConfigure)
    return <EmptyState compact={compact} icon={Sparkles} title={t("还不能生成图片")} description={t("这个工作空间还没开通出图。请工作空间所有者在设置里给一条模型连接打开「图像生成」。")} />;
  return (
    <EmptyState
      compact={compact}
      icon={Sparkles}
      title={t("还不能生成图片")}
      description={t("出图要用一条能出图的模型连接：在「工作空间设置 → 模型连接」里打开某条连接的「图像生成」，填上出图模型。")}
      action={
        <Button variant="secondary" size="sm" asChild>
          <a href={toHash({ name: "settings", tab: "models" })} onClick={onNavigate} data-image-gen-settings>
            {t("去设置模型连接")}
          </a>
        </Button>
      }
    />
  );
}
