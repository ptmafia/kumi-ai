import type { ReactNode } from "react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type RowA11y = { id: string; "aria-invalid"?: true; "aria-describedby"?: string };

/**
 * 抽屉表单的一行（连接、记忆、模型连接、成员、API Key 共用）：label 用 for 关联控件；
 * 有错误时错误文字替代说明文字，控件带 aria-invalid，aria-describedby 指向错误；counter 放在右下角。
 * 与 M2 编辑器的 FormField 同一套写法，区别只是 id 由调用方给（不绑 Agent 字段名）。
 */
export function FormRow({
  id,
  label,
  help,
  error,
  counter,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  error?: string | null;
  counter?: ReactNode;
  className?: string;
  children: (a11y: RowA11y) => ReactNode;
}) {
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  const a11y: RowA11y = { id, ...(error ? { "aria-invalid": true as const } : {}), ...(note ? { "aria-describedby": note } : {}) };
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(a11y)}
      {(error || help || counter) && (
        <div className="flex items-start gap-3">
          {error ? (
            <FieldError id={`${id}-error`} className="flex-1">
              {error}
            </FieldError>
          ) : help ? (
            <FieldDescription id={`${id}-help`} className="flex-1">
              {help}
            </FieldDescription>
          ) : (
            <span className="flex-1" />
          )}
          {counter && <span className="shrink-0 text-micro tabular-nums text-ink-4">{counter}</span>}
        </div>
      )}
    </div>
  );
}

/** 开关行：标题 + 一句说明，右侧放 Switch（调用前确认、启用工具）。 */
export function SwitchRow({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-t border-divider pt-3">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        {description && <p className="m-0 text-caption text-ink-3">{description}</p>}
      </div>
      {children}
    </div>
  );
}
