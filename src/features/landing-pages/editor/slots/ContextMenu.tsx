import { useEffect, useRef } from "react";
import type { ContextMenuSlotContext, LpEditorHandle } from "@ptengine/lp-editor";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { selectionActions, VIEW_ACTIONS, type Action, type HostActions } from "./actions";

/**
 * 右键菜单（uiSlots.contextMenu，只在右键元素时出现）：编辑文字、AI 改文案、各面板入口与结构动作，和工具条同一份清单。
 * 收起归编辑器包：点了一项先执行，再 closeContextMenu()（包卸下节点、焦点交还画布）；Esc / 点外面同样交还。
 * 键盘：打开时焦点在第一项，↑↓ 移动，Enter 执行。
 */
export function ContextMenu({ handle, ctx, host, locked }: { handle: LpEditorHandle; ctx: ContextMenuSlotContext & { nonce: number }; host: HostActions; locked: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    handle.closeContextMenu();
  };
  useEffect(() => {
    closed.current = false;
    root.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [ctx.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const { primary, more } = selectionActions(handle, host);
  const items: (Action | "sep")[] = [...primary.filter((a) => a.key !== "style" || ctx.targetKind !== "section"), "sep", ...more.filter((a) => !a.danger), "sep", ...more.filter((a) => a.danger)];
  const onKey = (e: React.KeyboardEvent) => {
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length];
      next?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  return (
    <div
      ref={root}
      role="menu"
      aria-label={t("元素菜单")}
      data-lp-context-menu
      onKeyDown={onKey}
      className="flex w-52 flex-col rounded-md border border-border-soft bg-surface p-1 text-ui text-ink shadow-pop"
    >
      {items.map((a, i) =>
        a === "sep" ? (
          i > 0 && items[i - 1] !== "sep" ? <div key={`sep${i}`} role="separator" className="my-1 h-px bg-divider" /> : null
        ) : (
          <button
            key={a.key}
            type="button"
            role="menuitem"
            disabled={a.disabled || (locked && !VIEW_ACTIONS.has(a.key))}
            data-lp-menu={a.key}
            onClick={() => {
              a.run();
              close();
            }}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-raised-hover focus-visible:bg-raised-hover disabled:pointer-events-none disabled:opacity-50",
              a.danger && "text-err-fg",
            )}
          >
            <span className="flex-1">{a.label}</span>
            {a.shortcut && <span className="text-micro text-ink-3">{a.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
