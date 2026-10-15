import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { guardImeEscape } from "@/lib/ime";
import { useScrollEdges } from "@/lib/useScrollEdges";
import { returnFocusHandlers } from "./returnFocus";

export function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}
export function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}
export function DialogPortal(props: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}
export function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}
export function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-overlay duration-base ease-standard data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
      {...props}
    />
  );
}
/** 对话框宽度（设计走查 D-02，docs/design-system.md「对话框宽度」）：只用这四档，不在 className 里写 max-w / w */
export const DIALOG_SIZES = {
  sm: "w-[min(420px,calc(100vw-32px))]",
  md: "w-[min(520px,calc(100vw-32px))]",
  lg: "w-[min(640px,calc(100vw-32px))]",
  xl: "w-[min(760px,calc(100vw-32px))]",
} as const;
export function DialogContent({
  className,
  size = "md",
  children,
  closeLabel = t("关闭"),
  showCloseButton = true,
  onEscapeKeyDown,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { closeLabel?: string; showCloseButton?: boolean; size?: keyof typeof DIALOG_SIZES }) {
  const [focus] = React.useState(() => returnFocusHandlers());
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain rounded-lg border border-border-soft bg-surface p-5 text-ink shadow-pop outline-none duration-base ease-standard data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          DIALOG_SIZES[size],
          className,
        )}
        {...props}
        onEscapeKeyDown={guardImeEscape(onEscapeKeyDown)}
        onOpenAutoFocus={focus.onOpenAutoFocus(onOpenAutoFocus)}
        onCloseAutoFocus={focus.onCloseAutoFocus(onCloseAutoFocus)}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={closeLabel}
            className="hit-area absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-md text-ink-3 outline-none transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}
export function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1 pr-8", className)} {...props} />;
}
/**
 * 底部按钮栏（docs/ui-patterns.md「按钮位置」）：主要操作在右，顺序「次要 → 主要」；辅助操作（了解更多、让助手接着完善）放 start，靠左。
 * 不随内容滚动：正文放在 DialogBody 里单独滚动，按钮栏永远在对话框底部、不盖住内容。
 */
export function DialogFooter({ className, start, children, ...props }: React.ComponentProps<"div"> & { start?: React.ReactNode }) {
  return (
    <div data-slot="dialog-footer" className={cn("flex shrink-0 flex-wrap items-center justify-end gap-2", className)} {...props}>
      {start && (
        <div data-slot="dialog-footer-start" className="mr-auto flex min-w-0 items-center gap-2">
          {start}
        </div>
      )}
      {children}
    </div>
  );
}

export { scrollEdges } from "@/lib/useScrollEdges";

/**
 * 对话框正文：头部（标题与说明）与底部按钮栏之间唯一会滚动的区域。内容放不下时，滚动区上下各有一条分隔线，
 * 下方还有内容时底边显示淡出层，提示可以往下滚；内容放得下时与普通排版一样（没有分隔线、没有淡出）。
 * 内部是 flex-col gap-4，与对话框子元素原来的间距一致；py-1 给贴边控件的焦点环留位置。
 */
export function DialogBody({ className, children, ...props }: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement>(null);
  const inner = React.useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(ref, inner);
  const scrollable = edges.top || edges.bottom;
  return (
    <div
      data-slot="dialog-body"
      data-scrollable={scrollable || undefined}
      className={cn("relative -mx-5 flex min-h-0 flex-auto flex-col border-y border-transparent", scrollable && "border-divider", className)}
      {...props}
    >
      <div ref={ref} data-slot="dialog-body-scroll" className="min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 py-1">
        <div ref={inner} className="flex flex-col gap-4">
          {children}
        </div>
      </div>
      <div
        aria-hidden
        data-slot="dialog-body-fade"
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t from-surface to-transparent transition-opacity duration-base ease-standard",
          edges.bottom ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}
export function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("m-0 font-serif text-title-sm font-semibold", className)} {...props} />;
}
export function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" className={cn("m-0 text-ui text-ink-3", className)} {...props} />;
}
