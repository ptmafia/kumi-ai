import { useState, type MouseEvent, type ReactNode } from "react";
import { returnFocusHandlers } from "@/components/ui/returnFocus";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  alertDialogContentClassName,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 对话框正文：Header、描述（含 blockedReason）、Footer（修复第 1 轮 F1）。
 * 不直接用 `@/components/ui/alert-dialog` 的 `AlertDialogContent`——那个组件把内容包在
 * `AlertDialogPortal` 里，`Portal` 只在客户端 `useLayoutEffect` 标记挂载后才有内容，`renderToStaticMarkup`
 * （Fizz 服务端渲染）里没有 `document`，恒定渲染成空字符串，没法用单测校验真实 DOM（本仓库也没有 jsdom）。
 * 这里改用 radix-ui 的 `AlertDialogPrimitive.Content` 直接渲染（不经过 Portal），`className` 和
 * `AlertDialogContent` 用的是同一个导出常量 `alertDialogContentClassName`（定义在 `@/components/ui/alert-dialog.tsx`），
 * 两边不会走样。`tests/m3-shared.test.ts` 直接渲染这个组件，测的是真实 DOM，不是源码文字。
 *
 * blockedReason 的读屏问题（F1）：原来是紧跟在 `AlertDialogHeader` 后面的独立 `<p>`，读屏不会把它当成
 * 对话框描述来读。现在把它并进 `AlertDialogDescription`（用 `asChild` 让 Radix 把 `id`/`aria-*` 落到
 * 自定义的 `<div>` 上，而不是它默认渲染的 `<p>`——避免 `<p>` 套 `<p>` 这种无效 HTML），
 * `AlertDialogContent` 的 `aria-describedby` 自动指向这个 id，读屏能连原因一起读到。
 */
export function ConfirmDialogBody({
  title,
  description,
  blockedReason,
  cancelLabel,
  confirmLabel,
  tone,
  busy,
  confirmDisabled = false,
  onConfirmClick,
}: {
  title: string;
  description: ReactNode;
  blockedReason?: string | null;
  cancelLabel: string;
  confirmLabel: string;
  tone: "danger" | "primary";
  busy: boolean;
  confirmDisabled?: boolean;
  onConfirmClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  // 关闭后焦点回到打开前的元素（设计走查 D-01）
  const [focus] = useState(() => returnFocusHandlers());
  return (
    <AlertDialogPrimitive.Content
      data-slot="alert-dialog-content"
      className={alertDialogContentClassName}
      onOpenAutoFocus={focus.onOpenAutoFocus()}
      onCloseAutoFocus={focus.onCloseAutoFocus()}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div className="flex flex-col gap-2">
            {/* 文字描述放 <p>；列表等块级内容（同意书）放 <div>：<p> 里不能套 <ul>（走查 8 的 React 嵌套警告） */}
            {typeof description === "string" || typeof description === "number" ? <p className="m-0 text-ui text-ink-2">{description}</p> : <div className="m-0 text-ui text-ink-2">{description}</div>}
            {blockedReason && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{blockedReason}</p>}
          </div>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction disabled={busy || !!blockedReason || confirmDisabled} className={buttonVariants({ variant: tone })} onClick={onConfirmClick}>
          {busy ? t("处理中…") : confirmLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogPrimitive.Content>
  );
}

/**
 * 删除类或不可撤销操作的统一确认框（spec §14.2）。
 * - 失败：弹窗保持打开，toast 显示 errorPrefix + 错误信息；
 * - 成功：先关闭弹窗；传了 successMessage 时再 toast 一条成功提示。
 * - 处理中：不能关闭，也不能取消。
 * - blockedReason：条件不满足（例如还被 Agent 使用）时写明原因，并入对话框描述（读屏能听到，F1），
 *   确认按钮禁用（spec §14.1 规则 2）。服务端仍会再查一次：bootstrap 过期、没拦住时，失败提示照常出现、弹窗不关。
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel = t("删除"),
  cancelLabel = t("取消"),
  errorPrefix = "",
  successMessage,
  tone = "danger",
  blockedReason,
  confirmDisabled,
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
  /** 不能确认的原因（比如还被 Agent 使用）；有值时并入对话框描述，确认按钮禁用 */
  blockedReason?: string | null;
  /** 还缺输入（例如没选接收人）时禁用确认按钮，不显示原因框；description 里自己说明 */
  confirmDisabled?: boolean;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const onConfirmClick = async (e: MouseEvent<HTMLButtonElement>) => {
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
  };
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <AlertDialogPortal>
        <AlertDialogOverlay />
        <ConfirmDialogBody
          title={title}
          description={description}
          blockedReason={blockedReason}
          cancelLabel={cancelLabel}
          confirmLabel={confirmLabel}
          tone={tone}
          busy={busy}
          confirmDisabled={confirmDisabled}
          onConfirmClick={onConfirmClick}
        />
      </AlertDialogPortal>
    </AlertDialog>
  );
}
