import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 分块表单的操作行（docs/ui-patterns.md「按钮位置」第 4 条）：一个对话框或设置页里有几块独立表单时，
 * 每块的按钮右对齐放在该块末尾（不放在输入框右边，也不放左下角）；hint 是按钮不可点的原因，紧挨在按钮左边。
 */
export function FormActions({ hint, className, children }: { hint?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div data-slot="form-actions" className={cn("flex flex-wrap items-center justify-end gap-2", className)}>
      {hint && <span className="text-caption text-ink-3">{hint}</span>}
      {children}
    </div>
  );
}
