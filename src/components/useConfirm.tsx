import { useCallback, useState, type ReactNode } from "react";
import { ConfirmDialog } from "./ConfirmDialog";

export type ConfirmOptions = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  errorPrefix?: string;
  successMessage?: string;
  onConfirm: () => Promise<void>;
};

/**
 * 「需要确认的操作」统一写法：ask(...) 打开 ConfirmDialog，确认后执行 onConfirm（失败时弹窗不关、提示错误）。
 * 只给不可撤销、影响别人或对外公开的操作用；能撤销的（移到回收站、取消固定）用撤销提示，不弹确认（见 docs/superpowers/reviews/2026-10-07-confirmations.md）。
 */
export function useConfirm(): [ReactNode, (o: ConfirmOptions) => void] {
  const [pending, setPending] = useState<ConfirmOptions | null>(null);
  const ask = useCallback((o: ConfirmOptions) => setPending(o), []);
  const el = pending ? (
    <ConfirmDialog
      open
      onClose={() => setPending(null)}
      title={pending.title}
      description={pending.description}
      confirmLabel={pending.confirmLabel}
      {...(pending.cancelLabel ? { cancelLabel: pending.cancelLabel } : {})}
      tone={pending.tone ?? "danger"}
      errorPrefix={pending.errorPrefix}
      successMessage={pending.successMessage}
      onConfirm={pending.onConfirm}
    />
  ) : null;
  return [el, ask];
}
