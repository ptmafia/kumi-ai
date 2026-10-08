import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { guardImeEscape } from "@/lib/ime";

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
export function DialogContent({
  className,
  children,
  closeLabel = t("关闭"),
  showCloseButton = true,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { closeLabel?: string; showCloseButton?: boolean }) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain rounded-lg border border-border-soft bg-surface p-5 text-ink shadow-pop outline-none duration-base ease-standard data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
        onEscapeKeyDown={guardImeEscape(onEscapeKeyDown)}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={closeLabel}
            className="absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus"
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

/** 滚动区上方 / 下方是否还有内容（1px 容差：缩放后 scrollTop 会是小数） */
export function scrollEdges(el: { scrollTop: number; scrollHeight: number; clientHeight: number }): { top: boolean; bottom: boolean } {
  return { top: el.scrollTop > 1, bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1 };
}

/**
 * 对话框正文：头部（标题与说明）与底部按钮栏之间唯一会滚动的区域。内容放不下时，滚动区上下各有一条分隔线，
 * 下方还有内容时底边显示淡出层，提示可以往下滚；内容放得下时与普通排版一样（没有分隔线、没有淡出）。
 * 内部是 flex-col gap-4，与对话框子元素原来的间距一致；py-1 给贴边控件的焦点环留位置。
 */
export function DialogBody({ className, children, ...props }: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement>(null);
  const inner = React.useRef<HTMLDivElement>(null);
  const [edges, setEdges] = React.useState({ top: false, bottom: false });
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdges((prev) => {
        const next = scrollEdges(el);
        return prev.top === next.top && prev.bottom === next.bottom ? prev : next;
      });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (inner.current) ro?.observe(inner.current);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, []);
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
