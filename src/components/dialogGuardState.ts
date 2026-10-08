/**
 * 对话框的关闭请求（Esc、点遮罩、✕、「取消」）怎么处理（设计走查 D-03，docs/ui-patterns.md「关闭与未保存的输入」）：
 * - 正在提交：忽略，不能关（与 Drawer 的 busy 一致），避免关掉后请求还在跑、结果没人看见；
 * - 有未保存的输入：先问「放弃未保存的更改？」；
 * - 否则直接关。
 */
export function dialogCloseAction({ busy, dirty }: { busy: boolean; dirty: boolean }): "ignore" | "ask" | "close" {
  if (busy) return "ignore";
  return dirty ? "ask" : "close";
}
