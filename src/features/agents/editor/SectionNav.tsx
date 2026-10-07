import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SectionId } from "../sections";

/** 左栏顶部的分区锚点（spec §9.2）。当前分区用纸色加文字加重，不用强调色。放不下时换行（英文 / 日文更长），不横向滚动藏起来。 */
export function SectionNav({
  items,
  active,
  onJump,
}: {
  items: { id: SectionId; label: string; count?: number }[];
  active: SectionId;
  onJump: (id: SectionId) => void;
}) {
  return (
    <nav aria-label={t("配置分区")} className="flex shrink-0 flex-wrap gap-0.5 border-b border-divider px-5 py-2">
      {items.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-current={active === s.id ? "true" : undefined}
          onClick={() => onJump(s.id)}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-2.5 text-caption text-ink-3 outline-none transition-colors duration-120 hover:bg-hover hover:text-ink focus-visible:shadow-focus",
            active === s.id && "bg-selected font-medium text-ink hover:bg-selected",
          )}
        >
          {s.label}
          {s.count ? <span className="text-micro text-ink-3">{s.count}</span> : null}
        </button>
      ))}
    </nav>
  );
}
