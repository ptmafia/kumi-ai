/**
 * 输入法（IME）正在变换 / 组字吗（日文设计评审 #2）。
 * 日文、中文输入法在变换中按 Enter 是确定候选、按 Esc 是取消变换：这时不能提交表单、不能关掉对话框或放弃编辑，
 * 否则用户刚打的字就丢了。所有响应 Enter / Esc 的 onKeyDown 都先问一句它。
 *   - React 合成事件：nativeEvent.isComposing；
 *   - 原生 KeyboardEvent：isComposing；
 *   - Safari 在变换中按下的那个键 isComposing 已经是 false，但 keyCode 是 229。
 */
type KeyLike = { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } };

export function isImeComposing(e: KeyLike): boolean {
  return !!(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229 || e.nativeEvent?.keyCode === 229);
}

/**
 * 给 Radix 弹层的 onEscapeKeyDown 用：变换中按 Esc 只取消变换，不关闭弹层；再调用使用方自己传的处理函数。
 */
export function guardImeEscape<E extends KeyboardEvent>(handler?: (e: E) => void) {
  return (e: E) => {
    if (isImeComposing(e)) {
      e.preventDefault();
      return;
    }
    handler?.(e);
  };
}
