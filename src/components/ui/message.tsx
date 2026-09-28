// 旧会话页（src/components/Conversations.tsx）的兼容实现。M1 重做会话页后删除。
import * as React from "react";
import { cn } from "@/lib/utils";

export function MessageGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-group" className={cn("flex flex-col gap-4", className)} {...props} />;
}
export function Message({ className, align = "start", ...props }: React.ComponentProps<"div"> & { align?: "start" | "end" }) {
  return <div data-slot="message" data-align={align} className={cn("flex gap-3", align === "end" && "flex-row-reverse", className)} {...props} />;
}
export function MessageAvatar({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-avatar" className={cn("flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-caption font-medium text-ink-2", className)} {...props} />;
}
export function MessageContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-content" className={cn("flex min-w-0 flex-1 flex-col gap-1.5", className)} {...props} />;
}
export function MessageHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-header" className={cn("text-caption text-ink-3", className)} {...props} />;
}
export function MessageFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-footer" className={cn("text-caption text-ink-3", className)} {...props} />;
}
