import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";

/**
 * 删除类或不可撤销操作的统一确认框（spec §14.2）。
 * - 失败：弹窗保持打开，toast 显示 errorPrefix + 错误信息；
 * - 成功：先关闭弹窗；传了 successMessage 时再 toast 一条成功提示。
 * - 处理中：不能关闭，也不能取消。
 * - blockedReason：条件不满足（例如还被 Agent 使用）时写明原因，确认按钮禁用（spec §14.1 规则 2）。
 *   服务端仍会再查一次：bootstrap 过期、没拦住时，失败提示照常出现、弹窗不关。
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel = "确认删除",
  cancelLabel = "取消",
  errorPrefix = "",
  successMessage,
  tone = "danger",
  blockedReason,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  /** 取消按钮的文字（离开确认框在保存进行中时是「留下」） */
  cancelLabel?: string;
  errorPrefix?: string;
  successMessage?: string;
  tone?: "danger" | "primary";
  /** 不能确认的原因（比如还被 Agent 使用）；有值时正文下方写出原因，确认按钮禁用 */
  blockedReason?: string | null;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {blockedReason && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{blockedReason}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !!blockedReason}
            className={buttonVariants({ variant: tone })}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
                onClose();
                if (successMessage) toast.success(successMessage);
              } catch (err) {
                toast.error(errorPrefix + (err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
