// 旧会话页的兼容实现。M1 删除。
import * as React from "react";
import { cn } from "@/lib/utils";

export function BubbleGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-group" className={cn("flex flex-col gap-1", className)} {...props} />;
}
export function Bubble({
  className,
  variant = "default",
  align = "start",
  ...props
}: React.ComponentProps<"div"> & { variant?: "default" | "muted"; align?: "start" | "end" }) {
  return (
    <div
      data-slot="bubble"
      className={cn(
        "w-fit max-w-[80%] rounded-2xl px-3.5 py-2 text-body",
        variant === "muted" ? "bg-user-bubble" : "border border-border-soft bg-surface",
        align === "end" ? "self-end" : "self-start",
        className,
      )}
      {...props}
    />
  );
}
export function BubbleContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-content" className={cn("min-w-0", className)} {...props} />;
}
