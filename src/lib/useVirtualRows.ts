import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { VIRTUAL_MIN, rowSegments, visibleRange, type RowSegment } from "./virtualRows";

/**
 * 长列表的屏外行回收（virtualRows.ts）：scroller = 滚动容器，list = 列表元素（行是它的直接子元素、等高）。
 * 行数不超过 VIRTUAL_MIN 时全部渲染。行高取第一条真实行的高度。
 * 有焦点的行（focusin 时记下）始终保留；焦点离开列表后不再保留。
 */
export function useVirtualRows(scroller: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, count: number, o: { estimate?: number; overscan?: number } = {}) {
  const enabled = count > VIRTUAL_MIN;
  const [range, setRange] = useState<[number, number]>([0, Math.min(count, 60)]);
  const [pinned, setPinned] = useState<number | null>(null);
  const [rowHeight, setRowHeight] = useState(o.estimate ?? 57);
  const overscan = o.overscan ?? 15;

  const update = useCallback(() => {
    const sc = scroller.current;
    const el = list.current;
    if (!sc || !el) return;
    const row = el.querySelector<HTMLElement>(":scope > [data-row]");
    const h = row?.offsetHeight || rowHeight;
    if (row && Math.abs(h - rowHeight) > 0.5) setRowHeight(h);
    const listTop = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    const next = visibleRange({ scrollTop: sc.scrollTop, viewport: sc.clientHeight, listTop, rowHeight: h, count, overscan });
    setRange((cur) => (cur[0] === next[0] && cur[1] === next[1] ? cur : next));
  }, [scroller, list, count, overscan, rowHeight]);

  useLayoutEffect(() => {
    if (enabled) update();
  }, [enabled, update]);
  useEffect(() => {
    const sc = scroller.current;
    if (!enabled || !sc) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    sc.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      sc.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled, scroller, update]);

  const segments: RowSegment[] = enabled ? rowSegments(count, range, pinned) : [{ from: 0, to: count }];
  /** 行的 onFocus / onBlur（冒泡）：记下有焦点的行；焦点移出列表后清掉 */
  const focusProps = (index: number) => ({
    onFocus: () => setPinned(index),
    onBlur: (e: React.FocusEvent) => {
      if (!list.current?.contains(e.relatedTarget as Node | null)) setPinned((p) => (p === index ? null : p));
    },
  });
  return { segments, rowHeight, focusProps, enabled };
}
