import { useSyncExternalStore } from "react";
import { SquareSplitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type { EditorSession } from "../editorHost";
import { CodePanel } from "./CodePanel";
import { ComponentsPanel } from "./ComponentsPanel";
import { FontsPanel } from "./FontsPanel";
import { LayersPanel, type LayerAbMarks } from "./LayersPanel";

export type LeftTab = "layers" | "components" | "fonts" | "code";

/**
 * 左栏（静态稿 06）：图层 / 组件 / 字体 / 代码（代码标签 + 页面源码）。AI 在改时整列只读（inert）。
 * 在 A/B 测试的版本 B 里（variant）：图层标「B 改了」、末尾列出 B 删掉的块；字体与代码是两版共用的，页签里就地说明并给「切到原版」。
 */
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
  variant,
  abMarks,
  only,
}: {
  /** 只给这几个页签（弹窗画布只有图层：组件库、字体、代码标签在弹窗里用不上，计划 2026-11-22-ptengine-native Task 27）；不给 = 全部 */
  only?: LeftTab[];
  /** 正在看版本 B：字体、代码页签换成就地说明 */
  variant?: { onOriginal: () => void };
  /** 图层上的「B 改了」标记（原版里是「B 有另一版」） */
  abMarks?: LayerAbMarks;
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
  const tabs = ([
    ["layers", t("图层")],
    ["components", t("组件")],
    ["fonts", t("字体")],
    ["code", t("代码")],
  ] as [LeftTab, string][]).filter(([k]) => !only || only.includes(k));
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
        {tab === "layers" && <LayersPanel session={session} locked={locked} componentsKey={componentsKey} abMarks={abMarks} />}
        {tab === "components" && <ComponentsPanel handle={session.handle} locked={locked} refreshKey={componentsKey} onSaveSelection={onSaveSelection} />}
        {(tab === "fonts" || tab === "code") && variant ? (
          <SharedNotice what={tab} onOriginal={variant.onOriginal} />
        ) : (
          <>
            {tab === "fonts" && <FontsPanel handle={session.handle} locked={locked} onApplySource={onApplySource} />}
            {tab === "code" && <CodePanel pageId={pageId} handle={session.handle} locked={locked} onApply={onApplySource} domainId={domainId} />}
          </>
        )}
      </div>
    </div>
  );
}

/** 版本 B 里的字体 / 代码页签：两版共用，在原版里改（就地说明，不让人改了才发现没存上） */
function SharedNotice({ what, onOriginal }: { what: "fonts" | "code"; onOriginal: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-4" data-abtest-shared={what}>
      <p className="m-0 flex items-center gap-1.5 text-caption font-medium text-ink">
        <SquareSplitHorizontal aria-hidden className="size-3.5 text-accent-ink" />
        {what === "fonts" ? t("字体两版共用") : t("代码两版共用")}
      </p>
      <p className="m-0 text-caption text-ink-3">
        {what === "fonts"
          ? t("页面的字体、主题颜色是原版和版本 B 共用的：在原版里改，两版一起生效。版本 B 只改块的内容、增删块、移动块。")
          : t("代码标签、页面源码的 <head> 是原版和版本 B 共用的：在原版里改，两版一起生效。版本 B 只改块的内容、增删块、移动块。")}
      </p>
      <Button size="sm" variant="secondary" onClick={onOriginal} data-abtest-shared-original>
        {t("切到原版")}
      </Button>
    </div>
  );
}
