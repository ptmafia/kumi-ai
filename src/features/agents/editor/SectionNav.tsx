import { useEffect, useRef, type ReactNode } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SectionId } from "../sections";

/**
 * 左栏顶部的分区锚点（spec §9.2）。当前分区用纸色加文字加重，不用强调色。
 * 单行、放不下时横向滚动（与「连接与能力」的页签一样）：英文 / 日文折成两行时会多占一行高度，也看不出哪行是哪行。
 * 滚动跟随正文时，当前分区自动滚进可见范围。trailing：行尾固定不随滚动的内容（窄屏的「调试」按钮）。
 */
export function SectionNav({
  items,
  active,
  onJump,
  trailing,
}: {
  items: { id: SectionId; label: string; count?: number }[];
  active: SectionId;
  onJump: (id: SectionId) => void;
  trailing?: ReactNode;
}) {
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !el) return;
    // 只动横向滚动：scrollIntoView 会连带滚动外层的纵向滚动区域
    if (el.offsetLeft < nav.scrollLeft) nav.scrollLeft = el.offsetLeft - 8;
    else if (el.offsetLeft + el.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = el.offsetLeft + el.offsetWidth - nav.clientWidth + 8;
  }, [active]);
  return (
    <div className="flex shrink-0 items-center border-b border-divider">
      <nav ref={navRef} aria-label={t("配置分区")} className="relative flex min-w-0 flex-1 gap-0.5 overflow-x-auto scroll-fade-x px-5 py-2 [scrollbar-width:none]">
        {items.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={active === s.id ? "true" : undefined}
            onClick={() => onJump(s.id)}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:shadow-focus",
              active === s.id && "bg-selected font-medium text-ink hover:bg-selected",
            )}
          >
            {s.label}
            {s.count ? <span className="text-micro text-ink-3">{s.count}</span> : null}
          </button>
        ))}
      </nav>
      {trailing && <div className="shrink-0 pr-3">{trailing}</div>}
    </div>
  );
}
