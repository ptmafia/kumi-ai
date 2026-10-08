/**
 * 对话框、抽屉、确认框关闭后把焦点还给打开前的元素（设计走查 D-01）。
 * Radix Dialog 关闭时只把焦点交给自己的 DialogTrigger；我们的对话框几乎都是受控打开（按钮 onClick → setOpen），
 * 没有 Trigger，关闭后焦点落到 <body>，键盘用户要从页面开头重新 Tab。
 * 打开时（onOpenAutoFocus）记下打开前的焦点，关闭时还回去。对话框里的输入框带 autoFocus 时，React 在打开事件之前
 * 就把焦点放进去了，这时用最近的焦点记录往回找最后一个在对话框外的元素。记下的元素已经卸载（比如从菜单项打开的对话框）
 * 或调用方自己处理了焦点时，交给 Radix 的默认行为。
 */
type FocusDoc = { activeElement: unknown; body: unknown };
type Focusable = { isConnected?: boolean; focus: (o?: FocusOptions) => void };
type Container = { contains: (x: never) => boolean };

/** 最近获得焦点的元素（新的在后），只留几个 */
const history: unknown[] = [];
if (typeof document !== "undefined")
  document.addEventListener(
    "focusin",
    (e) => {
      history.push(e.target);
      if (history.length > 8) history.shift();
    },
    true,
  );

export function pickReturnTarget(active: unknown, content: Container | null, recent: unknown[], body: unknown): Focusable | null {
  const ok = (x: unknown): x is Focusable => !!x && x !== body && typeof (x as Focusable).focus === "function" && (x as Focusable).isConnected !== false;
  const inside = (x: unknown) => !!content && content.contains(x as never);
  if (ok(active) && !inside(active)) return active;
  for (let i = recent.length - 1; i >= 0; i--) if (ok(recent[i]) && !inside(recent[i])) return recent[i] as Focusable;
  return null;
}

export function returnFocusHandlers(getDoc: () => FocusDoc = () => document) {
  let saved: Focusable | null = null;
  return {
    onOpenAutoFocus: (user?: (e: Event) => void) => (e: Event) => {
      const d = getDoc();
      const content = (e.currentTarget ?? e.target) as Container | null;
      saved = pickReturnTarget(d.activeElement, content && typeof content.contains === "function" ? content : null, history, d.body);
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
