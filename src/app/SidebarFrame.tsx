import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const SIDEBAR_WIDTH = 252;
export const RAIL_WIDTH = 48;
/** 退场的那一个在宽度过渡结束（transitionend）时卸掉；万一收不到这个事件（标签页在后台等），兜底时间到了也卸掉 */
const FALLBACK_MS = 2500;

const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * 侧栏展开 / 收起的过渡（docs/ui-patterns.md「动效」）：
 * - 外框宽度在 48px 与 252px 之间过渡（duration-panel、ease-standard），主区跟着变宽变窄；
 * - 展开的侧栏固定 252px 宽、由外框裁切（像从左边被遮罩露出 / 收起），不会被挤窄——文字不折行、不挤压；
 * - 两种形态交叉淡入淡出：退场的那一个先快速淡出（duration-fast），进场的那一个随宽度淡入；过渡期间退场的那个 inert，读屏与 Tab 都跳过；
 * - 静止时只挂当前那一个（与之前的结构一致）；系统设置了「减少动态效果」时直接切换，过渡类都带 motion-safe: 前缀。
 */
export function SidebarFrame({ collapsed, full, rail }: { collapsed: boolean; full: ReactNode; rail: ReactNode }) {
  // 正在退场的那一个（过渡期间两个都挂着）
  const [leaving, setLeaving] = useState<"full" | "rail" | null>(null);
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
    // 用键盘切换时，把焦点交给另一形态的切换按钮，不掉回 body。
    // preventScroll：外框是 overflow-hidden，focus() 默认会把它横向滚动去露出按钮，侧栏就错位了
    const box = frame.current;
    // 退场的那一个一变成 inert，浏览器就把焦点从里面移走（落到 body），所以 body 也算
    const active = document.activeElement;
    if (box && viaKeyboard.current && (active === document.body || (active instanceof HTMLElement && box.contains(active))))
      requestAnimationFrame(() => box.querySelector<HTMLElement>(`[data-slot="${collapsed ? "sidebar-rail" : "sidebar-full"}"] [data-sidebar-toggle]`)?.focus({ preventScroll: true }));
    if (reducedMotion()) return setLeaving(null);
    setLeaving(collapsed ? "full" : "rail");
    const timer = setTimeout(() => setLeaving(null), FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [collapsed]);
  const showFull = !collapsed || leaving === "full";
  const showRail = collapsed || leaving === "rail";
  const fade = "motion-safe:transition-opacity motion-safe:duration-fast motion-safe:ease-standard";
  const enter = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-panel motion-safe:ease-standard";
  return (
    <div
      ref={frame}
      data-slot="sidebar-frame"
      className="relative h-full shrink-0 overflow-hidden bg-surface-2 motion-safe:transition-[width] motion-safe:duration-panel motion-safe:ease-standard"
      style={{ width: collapsed ? RAIL_WIDTH : SIDEBAR_WIDTH }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === "width") setLeaving(null);
      }}
    >
      {showFull && (
        <div
          data-slot="sidebar-full"
          inert={leaving === "full" || undefined}
          className={cn("absolute inset-y-0 left-0 w-[252px]", fade, leaving === "full" ? "opacity-0" : "opacity-100", leaving === "rail" && enter)}
        >
          {full}
        </div>
      )}
      {showRail && (
        <div
          data-slot="sidebar-rail"
          inert={leaving === "rail" || undefined}
          className={cn("absolute inset-y-0 left-0 w-12", fade, leaving === "rail" ? "opacity-0" : "opacity-100", leaving === "full" && enter)}
        >
          {rail}
        </div>
      )}
    </div>
  );
}
