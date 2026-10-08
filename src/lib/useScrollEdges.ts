import { useEffect, useState, type RefObject } from "react";

/** 滚动区上方 / 下方是否还有内容（1px 容差：缩放后 scrollTop 会是小数） */
export function scrollEdges(el: { scrollTop: number; scrollHeight: number; clientHeight: number }): { top: boolean; bottom: boolean } {
  return { top: el.scrollTop > 1, bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1 };
}

/**
 * 跟踪一个滚动区的上下边缘（对话框正文、侧栏「最近」用来显示分隔线与淡出）：滚动与尺寸变化时更新；
 * inner 是内容元素，内容变高变矮（新会话进来、展开）时也会更新。
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, inner?: RefObject<HTMLElement | null>) {
  const [edges, setEdges] = useState({ top: false, bottom: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdges((prev) => {
        const next = scrollEdges(el);
        return prev.top === next.top && prev.bottom === next.bottom ? prev : next;
      });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (inner?.current) ro?.observe(inner.current);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [ref, inner]);
  return edges;
}
