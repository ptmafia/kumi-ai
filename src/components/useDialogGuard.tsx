import type { ReactNode } from "react";
import { useDiscardGuard } from "./useDiscardGuard";
import { dialogCloseAction } from "./dialogGuardState";

/**
 * 表单对话框的关闭保护（设计走查 D-03）：提交中不能关；有未保存的输入时关闭前先确认。
 * 用法：`<Dialog open={open} onOpenChange={g.onOpenChange}>`，「取消」按钮 `onClick={g.requestClose}`，并渲染 `{g.dialog}`。
 * dirty 只在对话框打开期间算（关着的对话框不应拦路由跳转）。
 */
export function useDialogGuard({ open = true, busy = false, dirty = false, onClose }: { open?: boolean; busy?: boolean; dirty?: boolean; onClose: () => void }): {
  onOpenChange: (open: boolean) => void;
  requestClose: () => void;
  dialog: ReactNode;
} {
  const guard = useDiscardGuard({ active: open && dirty && !busy, onDiscard: onClose });
  const requestClose = () => {
    const action = dialogCloseAction({ busy, dirty: open && dirty });
    if (action === "ignore") return;
    if (action === "close") onClose();
    else guard.requestClose();
  };
  return { onOpenChange: (v) => void (!v && requestClose()), requestClose, dialog: guard.dialog };
}
