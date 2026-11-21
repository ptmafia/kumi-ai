import { useState, type ReactNode } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type { ImageItem } from "./api";

/** 缩略图：透明图垫棋盘格（看得出透明），等比放进方框；取不到时显示占位 */
export function Thumb({ src, alt, className, fit = "contain" }: { src: string; alt: string; className?: string; fit?: "contain" | "cover" }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className={cn("relative block overflow-hidden bg-surface-2 [background-image:repeating-conic-gradient(var(--divider)_0_25%,transparent_0_50%)] [background-size:16px_16px]", className)}>
      {broken ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-caption text-ink-3">
          <ImageOff aria-hidden className="size-5" />
          {t("图片加载不出来")}
        </span>
      ) : (
        <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setBroken(true)} className={cn("absolute inset-0 size-full", fit === "contain" ? "object-contain" : "object-cover")} draggable={false} />
      )}
    </span>
  );
}

/**
 * 网格里的一张图：缩略图 + 名字 + 一行说明（尺寸或「未使用 / 用在 N 处」）。选择器里是单选按钮（aria-pressed），资产库里点开详情。
 * badge：左上角的小标（来源、未使用）。
 */
export function ImageTile({
  image,
  selected,
  onClick,
  onDoubleClick,
  meta,
  badge,
  action,
}: {
  image: Pick<ImageItem, "id" | "name" | "url" | "alt">;
  selected?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
  meta?: ReactNode;
  badge?: ReactNode;
  /** 右上角的操作（例如复制地址），悬停或聚焦时出现 */
  action?: ReactNode;
}) {
  return (
    <li className="group relative min-w-0 list-none" data-image-tile={image.id}>
      {/* 整张卡片（缩略图 + 名字）就是按钮，不需要再扩命中区 */}
      <button
        type="button"
        data-hit-exempt="image-tile"
        aria-pressed={selected === undefined ? undefined : selected}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        className={cn(
          "flex w-full flex-col overflow-hidden rounded-lg border bg-surface text-left outline-none transition-colors duration-fast hover:border-border-strong focus-visible:shadow-focus",
          selected ? "border-accent-ink ring-2 ring-accent-ink" : "border-border-soft",
        )}
      >
        <Thumb src={image.url} alt={image.alt || image.name} className="aspect-square w-full" />
        <span className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
          <span className="truncate text-caption font-medium text-ink" title={image.name}>
            {image.name}
          </span>
          {meta && <span className="truncate text-micro text-ink-3">{meta}</span>}
        </span>
      </button>
      {badge && <span className="pointer-events-none absolute top-2 left-2 max-w-[calc(100%-16px)]">{badge}</span>}
      {action && <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity duration-fast group-focus-within:opacity-100 group-hover:opacity-100">{action}</span>}
    </li>
  );
}

/** 缩略图左上角的小标 */
export function TileBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warn" }) {
  return <span className={cn("block truncate rounded-xs px-1.5 py-0.5 text-micro font-medium", tone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-surface/90 text-ink-2")}>{children}</span>;
}
