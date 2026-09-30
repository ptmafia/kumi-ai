/**
 * 只读 ≠ 禁用（spec §9.7、§14.1 规则 3；沿用旧 AgentEditor.tsx:106-119 的做法；M3 Task 1 从 features/agents/editor 迁来，编辑器和各个抽屉共用）：
 * 查看者看到的 Switch / Checkbox / Select / 颜色按钮保持正常外观、可以聚焦，但在捕获阶段拦下
 * 会改变值的指针和键盘事件。Input / Textarea 用原生 readOnly，不需要它。
 * 与旧版不同：放行 Tab 和 Escape——旧版拦截全部按键，键盘用户会被困在控件上（裁定 M2-9）。
 */
type GuardEvent = { key?: string; preventDefault(): void; stopPropagation(): void };
const PASS_KEYS = new Set(["Tab", "Escape"]);

export function readOnlyGuard(active: boolean) {
  if (!active) return {};
  const stop = (e: GuardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return {
    "aria-disabled": true as const,
    onPointerDownCapture: stop,
    onClickCapture: stop,
    onKeyDownCapture: (e: GuardEvent) => {
      if (!PASS_KEYS.has(e.key ?? "")) stop(e);
    },
  };
}
