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
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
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
