import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { dimensions, type ImageItem } from "./api";

/** 全屏预览：原图按比例放进视口；← → 键与两侧按钮切换上一张 / 下一张，Esc 关 */
export function ImageLightbox({ images, index, onIndex, onClose }: { images: Pick<ImageItem, "id" | "url" | "name" | "alt" | "width" | "height">[]; index: number | null; onIndex: (i: number) => void; onClose: () => void }) {
  const img = index === null ? null : images[index];
  const n = images.length;
  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < n - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, n, onIndex]);
  return (
    <Dialog open={!!img} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="xl" className="gap-3" data-image-lightbox>
        {img && (
          <>
            <div className="pr-8">
              <DialogTitle className="truncate">{img.name}</DialogTitle>
              <DialogDescription>{[dimensions(img), n > 1 ? t("第 {i} / {n} 张", { i: index! + 1, n }) : ""].filter(Boolean).join(" · ")}</DialogDescription>
            </div>
            <div className="relative flex h-[min(72vh,900px)] items-center justify-center rounded-md bg-surface-2 [background-image:repeating-conic-gradient(var(--divider)_0_25%,transparent_0_50%)] [background-size:16px_16px]">
              <img src={img.url} alt={img.alt || img.name} className="max-h-full max-w-full object-contain" />
              {index! > 0 && (
                <Button variant="secondary" size="icon" className="absolute top-1/2 left-2 -translate-y-1/2" aria-label={t("上一张")} onClick={() => onIndex(index! - 1)}>
                  <ChevronLeft />
                </Button>
              )}
              {index! < n - 1 && (
                <Button variant="secondary" size="icon" className="absolute top-1/2 right-2 -translate-y-1/2" aria-label={t("下一张")} onClick={() => onIndex(index! + 1)}>
                  <ChevronRight />
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
