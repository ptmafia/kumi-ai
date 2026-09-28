import * as React from "react";
import { cn } from "@/lib/utils";

export function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty" className={cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg px-6 py-10 text-center", className)} {...props} />;
}
export function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-header" className={cn("flex max-w-sm flex-col items-center gap-1.5", className)} {...props} />;
}
export function EmptyMedia({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-media" className={cn("mb-1 flex size-10 items-center justify-center rounded-lg bg-surface-2 text-ink-3 [&_svg]:size-5", className)} {...props} />;
}
export function EmptyTitle({ className, ...props }: React.ComponentProps<"h3">) {
  return <h3 data-slot="empty-title" className={cn("m-0 font-serif text-heading font-semibold text-ink", className)} {...props} />;
}
export function EmptyDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="empty-description" className={cn("m-0 text-ui text-ink-3 [&>a]:text-accent-ink [&>a]:underline", className)} {...props} />;
}
export function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-content" className={cn("flex w-full max-w-sm flex-col items-center gap-3", className)} {...props} />;
}
