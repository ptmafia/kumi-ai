import type { KeyboardEvent, ReactNode } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TAB_IDS, tabLabel, type TabId } from "../sections";

export const tabDomId = (id: TabId) => `agent-tab-${id}`;
export const panelDomId = (id: TabId) => `agent-tabpanel-${id}`;

/**
 * 编辑器左栏顶部的 4 个页签（spec 2026-10-09-agent-create §4）。当前页签用纸色加文字加重，不用强调色（与原来的分区锚点同一种样子）。
 * 键盘：←→ / Home / End 在页签间移动并切换（自动激活）。trailing：行尾固定内容（窄屏的「试用」按钮）。
 */
export function EditorTabs({ active, counts, onChange, trailing }: { active: TabId; counts?: Partial<Record<TabId, number>>; onChange: (id: TabId) => void; trailing?: ReactNode }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TAB_IDS.indexOf(active);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TAB_IDS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const id = TAB_IDS[(next + TAB_IDS.length) % TAB_IDS.length];
    onChange(id);
    document.getElementById(tabDomId(id))?.focus();
  };
  return (
    <div className="flex shrink-0 items-center border-b border-divider">
      <div role="tablist" aria-label={t("Agent 配置")} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto scroll-fade-x px-5 py-2 [scrollbar-width:none]">
        {TAB_IDS.map((id) => (
          <button
            key={id}
            id={tabDomId(id)}
            type="button"
            role="tab"
            aria-selected={active === id}
            aria-controls={panelDomId(id)}
            tabIndex={active === id ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              "relative hit-area inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:shadow-focus",
              active === id && "bg-selected font-medium text-ink hover:bg-selected",
            )}
          >
            {tabLabel(id)}
            {counts?.[id] ? <span className="text-micro text-ink-3">{counts[id]}</span> : null}
          </button>
        ))}
      </div>
      {trailing && <div className="shrink-0 pr-3">{trailing}</div>}
    </div>
  );
}
