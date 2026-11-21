import { RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatBytes } from "../../../shared/attachments";
import { STATUS_LABEL, type ImageUploadState } from "./useImageUpload";

/**
 * 一批图片的上传进度（照 Ptengine ImageUploadProgress）：总进度 + 每个文件一行（状态或失败原因、压缩前后大小）；
 * 进行中给「取消」，有失败的给「重试失败的」，结束后给关闭。
 */
export function UploadProgress({ upload, className }: { upload: ImageUploadState; className?: string }) {
  const { items, summary } = upload;
  if (!items.length) return null;
  const headline = summary.active
    ? summary.optimizing > 0
      ? t("正在压缩 {n}/{total}", { n: summary.optimizing, total: summary.total })
      : t("正在上传 {percent}%", { percent: summary.percent })
    : summary.failed
      ? t("{done} 张完成，{failed} 张没传上", { done: summary.completed, failed: summary.failed })
      : t("{done} 张已存入资产库", { done: summary.completed });
  return (
    <section aria-label={t("上传进度")} aria-live="polite" className={cn("rounded-lg border border-border-soft bg-surface-2 p-3", className)} data-image-upload-progress>
      <div className="flex items-center gap-3">
        {summary.active && <Spinner className="size-4 shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3 text-ui text-ink">
            <span className="truncate">{headline}</span>
            <span className="shrink-0 text-caption text-ink-3">{t("{done}/{total} 完成", { done: summary.completed, total: summary.total })}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-divider" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.percent} aria-label={t("上传进度")}>
            <div className="h-full w-full origin-left rounded-full bg-accent-ink transition-transform duration-fast motion-reduce:transition-none" style={{ transform: `scaleX(${(summary.active ? summary.percent : summary.completed ? 100 : 0) / 100})` }} />
          </div>
        </div>
        {summary.failed > 0 && !summary.active && (
          <Button variant="ghost" size="sm" onClick={upload.retryFailed}>
            <RotateCcw />
            {t("重试失败的")}
          </Button>
        )}
        {summary.active ? (
          <Button variant="ghost" size="sm" onClick={upload.cancel}>
            <X />
            {t("取消上传")}
          </Button>
        ) : (
          <Button variant="ghost" size="icon-sm" aria-label={t("关闭上传进度")} title={t("关闭上传进度")} onClick={upload.clear}>
            <X />
          </Button>
        )}
      </div>
      <ul className="m-0 mt-2 flex max-h-28 list-none flex-col gap-1 overflow-y-auto p-0 text-caption text-ink-3">
        {items.map((it) => (
          <li key={it.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate" title={it.file.name}>
              {it.file.name}
            </span>
            <span className={cn("shrink-0 text-right", it.status === "failed" && "text-err-fg")}>
              {it.error ||
                (it.status === "done" && it.image
                  ? it.image.reused
                    ? t("资产库里已有，直接用")
                    : it.prepared && it.prepared.sourceBytes > it.prepared.blob.size
                      ? t("{from} → {to}", { from: formatBytes(it.prepared.sourceBytes), to: formatBytes(it.prepared.blob.size) })
                      : STATUS_LABEL.done
                  : STATUS_LABEL[it.status])}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
