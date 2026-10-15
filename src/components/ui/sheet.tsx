import * as React from "react";
import { Dialog as SheetPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { guardImeEscape } from "@/lib/ime";
import { returnFocusHandlers } from "./returnFocus";

export function Sheet(props: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}
export function SheetTrigger(props: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}
export function SheetClose(props: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}
export function SheetPortal(props: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}
export function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn("fixed inset-0 z-50 bg-overlay duration-base ease-standard data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
      {...props}
    />
  );
}
export function SheetContent({
  className,
  children,
  side = "right",
  closeLabel = t("关闭"),
  showCloseButton = true,
  onEscapeKeyDown,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & { side?: "right" | "left"; closeLabel?: string; showCloseButton?: boolean }) {
  const [focus] = React.useState(() => returnFocusHandlers());
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          "fixed inset-y-0 z-50 flex h-full w-[min(480px,100vw)] flex-col bg-surface text-ink shadow-pop outline-none duration-base ease-standard data-[state=open]:animate-in data-[state=closed]:animate-out",
          side === "right"
            ? "right-0 border-l border-border-soft data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
            : "left-0 border-r border-border-soft data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left",
          className,
        )}
        {...props}
        onEscapeKeyDown={guardImeEscape(onEscapeKeyDown)}
        onOpenAutoFocus={focus.onOpenAutoFocus(onOpenAutoFocus)}
        onCloseAutoFocus={focus.onCloseAutoFocus(onCloseAutoFocus)}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            aria-label={closeLabel}
            className="hit-area absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-md text-ink-3 outline-none transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <X className="size-4" />
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}
export function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1 border-b border-divider px-5 pt-4 pb-3 pr-12", className)} {...props} />;
}
/** 抽屉底栏：主要操作右对齐（次要 → 主要）；辅助操作（测试、让助手接着完善、删除）放 start，靠左。与 DialogFooter 同一套写法 */
export function SheetFooter({ className, start, children, ...props }: React.ComponentProps<"div"> & { start?: React.ReactNode }) {
  return (
    <div data-slot="sheet-footer" className={cn("mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-divider px-5 py-3", className)} {...props}>
      {start && (
        <div data-slot="sheet-footer-start" className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          {start}
        </div>
      )}
      {children}
    </div>
  );
}
export function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title data-slot="sheet-title" className={cn("m-0 font-serif text-title-sm font-semibold", className)} {...props} />;
}
export function SheetDescription({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return <SheetPrimitive.Description data-slot="sheet-description" className={cn("m-0 text-caption text-ink-3", className)} {...props} />;
}
