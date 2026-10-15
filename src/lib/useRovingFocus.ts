import { useCallback, useRef, useState, type KeyboardEvent } from "react";

/**
 * 列表的 roving tabindex（界面扫描 I4，docs/ui-patterns.md「键盘」）：整张列表只占一个 Tab 位——
 * Tab 进来落在当前项（preferred：正在看的会话 / 应用；没有时第一项），↑↓ 在项之间移动、Home / End 到头尾，
 * 再按 Tab 直接离开列表。每项的「操作」按钮不进 Tab 顺序：→ 移到它（← 回来），或在项上按 Shift+F10 / 菜单键直接打开（与侧栏应用菜单同一个约定）。
 *
 * 用法：容器写 ref={container}；每项的主按钮写 {...itemProps(id)}（data-roving-id、tabIndex、onFocus、onKeyDown）。
 */
export function rovingTarget(
  ids: readonly string[],
  current: string | null,
  key: string,
): string | null {
  if (!ids.length) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (key === "Home") return ids[0];
  if (key === "End") return ids[ids.length - 1];
  if (key === "ArrowDown")
    return ids[i < 0 ? 0 : Math.min(ids.length - 1, i + 1)];
  if (key === "ArrowUp") return ids[i < 0 ? 0 : Math.max(0, i - 1)];
  return null;
}

/** Tab 位落在哪一项：最近一次获得焦点的那项（还在列表里时）> preferred > 第一项 */
export function rovingStop(
  ids: readonly string[],
  focused: string | null,
  preferred: string | null,
): string | null {
  if (focused && ids.includes(focused)) return focused;
  if (preferred && ids.includes(preferred)) return preferred;
  return ids[0] ?? null;
}

export function useRovingFocus(
  ids: readonly string[],
  preferred: string | null,
) {
  const containerRef = useRef<HTMLElement | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const stop = rovingStop(ids, focused, preferred);
  const focusId = useCallback((id: string) => {
    const el = containerRef.current?.querySelector<HTMLElement>(
      `[data-roving-id="${CSS.escape(id)}"]`,
    );
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const itemProps = (id: string) => ({
    "data-roving-id": id,
    tabIndex: id === stop ? 0 : -1,
    onFocus: () => setFocused(id),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const next = rovingTarget(ids, id, e.key);
      if (!next) return;
      e.preventDefault();
      setFocused(next);
      if (next !== id) focusId(next);
    },
  });
  const container = useCallback((el: HTMLElement | null) => {
    containerRef.current = el;
  }, []);
  return { container, itemProps };
}
