import type { ReactNode } from "react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fieldDomId } from "../sections";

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

/**
 * 页签里的一组设置：无衬线小标题（可选）+ 最多一句说明。页签内的组之间用分隔线隔开。
 * aside：标题行右侧（数量、管理入口）。
 */
export function Group({ id, title, description, aside, children }: { id: string; title?: string; description?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  const dom = `agent-group-${id}`;
  return (
    <section id={dom} aria-labelledby={title ? `${dom}-title` : undefined} className="flex flex-col gap-4 border-b border-divider py-5 first:pt-4 last:border-0">
      {(title || aside) && (
        <div className="-mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          {title && (
            <h2 id={`${dom}-title`} className="m-0 text-ui font-semibold text-ink">
              {title}
            </h2>
          )}
          {aside}
        </div>
      )}
      {description && <p className="-mt-2 mb-0 text-caption text-ink-3">{description}</p>}
      {children}
    </section>
  );
}

/** 开关行：标题 + 一句说明（打开后会怎样）+ 可选的状态提示，开关在右。id 给保存校验定位用 */
export function SwitchRow({ id, title, description, note, children }: { id?: string; title: string; description: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <div id={id} className="flex items-start gap-3 border-b border-divider py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">{description}</p>
        {note && <p className="mt-0.5 mb-0 text-caption text-ink-3">{note}</p>}
      </div>
      {children}
    </div>
  );
}
