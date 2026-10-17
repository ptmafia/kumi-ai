import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const SIDEBAR_WIDTH = 252;
export const RAIL_WIDTH = 64;
/**
 * 切换后进场的那一形态：淡入并从左边滑入一点（只动 opacity / transform，门槛 M09）；带 motion-safe: 前缀，减少动态效果时直接切换。
 * 首次挂载不动（打开页面时侧栏不闪一下）。
 */
export const SIDEBAR_ENTER = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-left-2 motion-safe:duration-panel motion-safe:ease-standard";

/**
 * 侧栏展开 / 收起（docs/ui-patterns.md「动效」）：
 * - 外框宽度在 64px 与 252px 之间直接切换，不过渡宽度（宽度过渡会让主区逐帧重排，门槛 M09 只许动 transform / opacity）；
 * - 展开的侧栏固定 252px 宽、由外框裁切，不会被挤窄——文字不折行、不挤压；
 * - 只挂当前那一形态，切换后它淡入 + 滑入（SIDEBAR_ENTER）。
 */
export function SidebarFrame({ collapsed, full, rail }: { collapsed: boolean; full: ReactNode; rail: ReactNode }) {
  // 切换过至少一次之后才给进场动画
  const [toggled, setToggled] = useState(false);
  const prev = useRef(collapsed);
  const frame = useRef<HTMLDivElement>(null);
  // 最近一次操作是键盘还是指针：只在键盘切换时转移焦点（鼠标点击后不让另一个按钮的悬停提示冒出来）
  const viaKeyboard = useRef(false);
  useEffect(() => {
    const key = () => (viaKeyboard.current = true);
    const pointer = () => (viaKeyboard.current = false);
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", pointer, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", pointer, true);
    };
  }, []);
  useEffect(() => {
    if (prev.current === collapsed) return;
    prev.current = collapsed;
    setToggled(true);
    // 用键盘切换时，把焦点交给另一形态的切换按钮，不掉回 body（原来那一形态卸掉后焦点会落到 body）。
    // preventScroll：外框是 overflow-hidden，focus() 默认会把它横向滚动去露出按钮，侧栏就错位了
    const box = frame.current;
    const active = document.activeElement;
    if (box && viaKeyboard.current && (active === document.body || active === null || (active instanceof HTMLElement && !active.isConnected) || (active instanceof HTMLElement && box.contains(active))))
      requestAnimationFrame(() => box.querySelector<HTMLElement>(`[data-slot="${collapsed ? "sidebar-rail" : "sidebar-full"}"] [data-sidebar-toggle]`)?.focus({ preventScroll: true }));
  }, [collapsed]);
  const enter = toggled ? SIDEBAR_ENTER : undefined;
  return (
    <div ref={frame} data-slot="sidebar-frame" className="relative h-full shrink-0 overflow-hidden bg-surface-2" style={{ width: collapsed ? RAIL_WIDTH : SIDEBAR_WIDTH }}>
      {collapsed ? (
        <div key="rail" data-slot="sidebar-rail" className={cn("absolute inset-y-0 left-0 w-16", enter)}>
          {rail}
        </div>
      ) : (
        <div key="full" data-slot="sidebar-full" className={cn("absolute inset-y-0 left-0 w-[252px]", enter)}>
          {full}
        </div>
      )}
    </div>
  );
}
