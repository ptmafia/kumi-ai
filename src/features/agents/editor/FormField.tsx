import type { ReactNode } from "react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fieldDomId, sectionDomId, type SectionId } from "../sections";

export type ControlA11y = { id: string; "aria-invalid"?: true; "aria-describedby"?: string };

/**
 * 表单行：标签用 for 关联控件（spec §17 第 16 条的要求同样适用于新编辑器）；
 * 有错误时错误替代说明文字出现在控件下方，并通过 aria-describedby 关联；counter 显示在右下角。
 */
export function FormField({
  field,
  label,
  help,
  error,
  counter,
  className,
  children,
}: {
  field: string;
  label: ReactNode;
  help?: ReactNode;
  error?: string;
  counter?: ReactNode;
  className?: string;
  children: (a11y: ControlA11y) => ReactNode;
}) {
  const id = fieldDomId(field);
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  const a11y: ControlA11y = { id, ...(error ? { "aria-invalid": true as const } : {}), ...(note ? { "aria-describedby": note } : {}) };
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
          {counter && <span className="shrink-0 text-micro tabular-nums text-ink-3">{counter}</span>}
        </div>
      )}
    </div>
  );
}

/** 左栏的一个分区：无衬线分区标题 + 一句说明。scroll-mt 让锚点跳转时标题不贴着顶边。 */
export function Section({ id, title, description, children }: { id: SectionId; title: string; description?: ReactNode; children: ReactNode }) {
  const dom = sectionDomId(id);
  return (
    <section id={dom} aria-labelledby={`${dom}-title`} className="scroll-mt-3 border-b border-divider py-6 last:border-0">
      <h2 id={`${dom}-title`} className="m-0 text-heading font-semibold text-ink">
        {title}
      </h2>
      {description && <p className="mt-1 mb-0 text-caption text-ink-3">{description}</p>}
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </section>
  );
}
