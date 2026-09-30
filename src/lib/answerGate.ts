/**
 * 一次只等一个回答的询问（"覆盖别处的修改？"：M2 编辑器的 EditorDialogs.tsx，M3 三类抽屉的 useRemoteChange.tsx；
 * 原在 features/agents/editor，终审修复轮挪到这里两边共用）。
 * wait() 返回一个 Promise，answer() 结算它；isPending() 同步可读，离开拦截据此知道保存正停在这个询问上（复审 N1）。
 * 上一个还没答又来一个：上一个按"取消"（false）结算，不会永远挂着。
 * 不依赖 React，测试见 tests/agent-save-flow.test.ts。
 */
export function createAnswerGate() {
  let settle: ((ok: boolean) => void) | null = null;
  const answer = (ok: boolean) => {
    const s = settle;
    settle = null;
    s?.(ok);
  };
  return {
    wait(): Promise<boolean> {
      answer(false);
      return new Promise<boolean>((resolve) => (settle = resolve));
    },
    answer,
    isPending: (): boolean => settle !== null,
  };
}
