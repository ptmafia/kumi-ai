import { useSyncExternalStore } from "react";

/**
 * 窗口宽度档位（日文设计评审 #26）：
 *   - wide   ≥ 1200px：侧栏按用户的展开 / 收起选择；
 *   - medium 768–1199px：侧栏默认收成 48px 图标栏，展开只是临时的（不改用户在宽屏上的选择）；
 *   - narrow < 768px：没有常驻侧栏，顶部一条栏 + 汉堡按钮，侧栏从左侧抽屉滑出。
 * 服务端渲染 / node 测试里没有 window：按 wide 处理。
 */
export type Viewport = "wide" | "medium" | "narrow";

const NARROW = "(max-width: 767.98px)";
const MEDIUM = "(max-width: 1199.98px)";

function read(): Viewport {
  if (typeof window === "undefined" || !window.matchMedia) return "wide";
  if (window.matchMedia(NARROW).matches) return "narrow";
  return window.matchMedia(MEDIUM).matches ? "medium" : "wide";
}

function subscribe(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const lists = [window.matchMedia(NARROW), window.matchMedia(MEDIUM)];
  lists.forEach((l) => l.addEventListener("change", onChange));
  return () => lists.forEach((l) => l.removeEventListener("change", onChange));
}

export const useViewport = (): Viewport => useSyncExternalStore(subscribe, read, () => "wide");
