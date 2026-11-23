import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { InspectorTab, LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { kindLabel, tabSupports } from "../slots/actions";
import { ActionPanel } from "./ActionPanel";
import { AnimationPanel } from "./AnimationPanel";
import { SettingsPanel } from "./SettingsPanel";
import { InspectorLocked } from "./locked";
import { StylePanel } from "./StylePanel";

const TABS: InspectorTab[] = ["style", "animation", "action", "settings"];
const tabName = (tab: InspectorTab) => (tab === "style" ? t("样式") : tab === "animation" ? t("动画") : tab === "action" ? t("动作") : t("设置"));

/**
 * 检视面板（inspectorSlot，静态稿 06 右栏的「样式 / 动画 / 动作 / 设置」）：包画面板外壳，Kumi 把它停靠成画布右边一列（src/styles/base.css）；
 * 内容由这里画——标题栏（元素名 · ×；带 data-pt-panel-handle 让包不再画自己的把手）、四个页签（对这个元素不适用的置灰）、页签内容。
 */
export function Inspector({ handle, locked, readOnly, busy, tick, top }: { handle: LpEditorHandle; locked: boolean; readOnly: boolean; busy: boolean; tick: number; /** 页签内容上方的一块（数据层打开时的「这块的数据」） */ top?: ReactNode }) {
  const view = handle.inspector();
  if (!view.open || !view.tab || !view.targetId) return null;
  const kind = view.targetKind ?? "";
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col text-ink", busy && "pointer-events-none opacity-60")} data-lp-inspector={view.tab} aria-label={t("检视面板")} role="region">
      <div data-pt-panel-handle className="flex h-10 shrink-0 items-center gap-1.5 border-b border-divider pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-caption text-ink-2" title={view.targetName ?? ""}>
          {view.targetName || kindLabel(kind)}
        </span>
        <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("关闭面板")} onClick={() => handle.closeInspector()} data-lp-inspector-close>
          <X className="size-3.5" />
        </Button>
      </div>
      <div role="tablist" aria-label={t("检视面板页签")} className="flex shrink-0 gap-1 border-b border-divider px-2">
        {TABS.map((tab) => {
          const ok = tabSupports(tab, kind);
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={view.tab === tab}
              disabled={!ok}
              title={ok ? undefined : t("区块没有这一项")}
              onClick={() => handle.openInspector(tab)}
              data-lp-inspector-tab={tab}
              className={cn(
                "relative hit-area -mb-px border-b-2 border-transparent px-1.5 py-2 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40",
                view.tab === tab && "border-ink font-medium text-ink",
              )}
            >
              {tabName(tab)}
            </button>
          );
        })}
      </div>
      {/* 只能查看（查看者、冲突待重载）时页签照样能切、能看，改页面的控件一律不可用 */}
      <fieldset disabled={locked} className="m-0 min-h-0 min-w-0 flex-1 overflow-y-auto border-0 p-0" role="tabpanel">
        {top}
        <InspectorLocked.Provider value={locked}>
          {view.tab === "style" && <StylePanel handle={handle} tick={tick} readOnly={readOnly} />}
          {view.tab === "animation" && <AnimationPanel handle={handle} />}
          {view.tab === "action" && <ActionPanel handle={handle} />}
          {view.tab === "settings" && <SettingsPanel handle={handle} />}
        </InspectorLocked.Provider>
      </fieldset>
    </div>
  );
}
