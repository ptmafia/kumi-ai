/**
 * 对话框、抽屉、确认框关闭后把焦点还给打开前的元素（设计走查 D-01）。
 * Radix Dialog 关闭时只把焦点交给自己的 DialogTrigger；我们的对话框几乎都是受控打开（按钮 onClick → setOpen），
 * 没有 Trigger，关闭后焦点落到 <body>，键盘用户要从页面开头重新 Tab。
 * 打开时（onOpenAutoFocus 触发那一刻焦点还没移进对话框）记下当前焦点，关闭时还回去；
 * 记下的元素已经卸载（比如从菜单项打开的对话框）或调用方自己处理了焦点时，交给 Radix 的默认行为。
 */
type FocusDoc = { activeElement: unknown; body: unknown };
type Focusable = { isConnected?: boolean; focus: (o?: FocusOptions) => void };

export function returnFocusHandlers(getDoc: () => FocusDoc = () => document) {
  let saved: Focusable | null = null;
  return {
    onOpenAutoFocus: (user?: (e: Event) => void) => (e: Event) => {
      const d = getDoc();
      const a = d.activeElement as Focusable | null;
      saved = a && a !== d.body && typeof a.focus === "function" ? a : null;
      user?.(e);
    },
    onCloseAutoFocus: (user?: (e: Event) => void) => (e: Event) => {
      user?.(e);
      const el = saved;
      saved = null;
      if (e.defaultPrevented || !el || el.isConnected === false) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
    },
  };
}
