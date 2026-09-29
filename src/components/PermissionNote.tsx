import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 页顶的权限说明（spec §14.1 规则 1）：隐藏了写操作入口的页面，用它写清"谁可以做"。
 * 浏览器脚本用 getByRole("note") 加 hasText 定位。
 */
export function PermissionNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="note" className={cn("m-0 flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2", className)}>
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
      <span>{children}</span>
    </p>
  );
}
