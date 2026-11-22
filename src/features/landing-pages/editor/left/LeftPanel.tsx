import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type { EditorSession } from "../editorHost";
import { CodePanel } from "./CodePanel";
import { ComponentsPanel } from "./ComponentsPanel";
import { FontsPanel } from "./FontsPanel";
import { LayersPanel } from "./LayersPanel";

export type LeftTab = "layers" | "components" | "fonts" | "code";

/** 左栏（静态稿 06）：图层 / 组件 / 字体 / 代码（代码标签 + 页面源码）。AI 在改时整列只读（inert）。 */
export function LeftPanel({
  pageId,
  session,
  tab,
  onTab,
  locked,
  busy,
  componentsKey,
  onSaveSelection,
  onApplySource,
  domainId,
  className,
}: {
  pageId: string;
  /** 页面记着的客户域名（代码标签里 Ptengine 追踪代码那一行） */
  domainId?: string | null;
  session: EditorSession;
  tab: LeftTab;
  onTab: (t: LeftTab) => void;
  locked: boolean;
  /** AI 在改：整列只读（inert）；查看者只是改页面的控件不可用，照样能浏览 */
  busy: boolean;
  componentsKey: number;
  onSaveSelection: (ptId: string) => void;
  onApplySource: (source: string) => string | null;
  className?: string;
}) {
  useSyncExternalStore(session.tick.subscribe, session.tick.get);
  const tabs: [LeftTab, string][] = [
    ["layers", t("图层")],
    ["components", t("组件")],
    ["fonts", t("字体")],
    ["code", t("代码")],
  ];
  return (
    <div className={cn("flex min-h-0 shrink-0 flex-col border-r border-divider bg-surface", className)} data-lp-left={tab} data-toast-avoid>
      <div role="tablist" aria-label={t("左栏")} className="flex h-10 shrink-0 items-end gap-1 border-b border-divider px-2">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => onTab(k)}
            data-lp-left-tab={k}
            className={cn("relative hit-area -mb-px border-b-2 border-transparent px-1.5 pb-2 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus", tab === k && "border-ink font-medium text-ink")}
          >
            {label}
          </button>
        ))}
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto", busy && "opacity-70")} inert={busy || undefined} aria-disabled={busy || undefined} role="tabpanel">
        {tab === "layers" && <LayersPanel session={session} locked={locked} componentsKey={componentsKey} />}
        {tab === "components" && <ComponentsPanel handle={session.handle} locked={locked} refreshKey={componentsKey} onSaveSelection={onSaveSelection} />}
        {tab === "fonts" && <FontsPanel handle={session.handle} locked={locked} onApplySource={onApplySource} />}
        {tab === "code" && <CodePanel pageId={pageId} handle={session.handle} locked={locked} onApply={onApplySource} domainId={domainId} />}
      </div>
    </div>
  );
}
