import { Children, cloneElement, isValidElement, useId, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";
import { Field as UiField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * 表单行（从旧 common.tsx 原样迁来，spec §17 第 16 条）：只有一个子控件时，自动把 label 的 for 关联到它——
 * 子控件已有 id 就沿用，没有就注入一个；子节点是容器（一组按钮、一列勾选框）时不注入，免得 for 指向 <div>。
 * tests/field-label.test.ts 守着这条行为。
 */
export function Field({ label, help, htmlFor, children }: { label: string; help?: string; htmlFor?: string; children: ReactNode }) {
  const autoId = useId();
  let control = children;
  let target = htmlFor;
  if (!target && Children.count(children) === 1 && isValidElement(children)) {
    const { type } = children;
    const props = children.props as { id?: string };
    if (typeof type !== "string" || /^(input|textarea|select)$/.test(type)) {
      target = props.id ?? autoId;
      if (!props.id) control = cloneElement(children as ReactElement<{ id?: string }>, { id: autoId });
    }
  }
  return (
    <UiField>
      <FieldLabel htmlFor={target}>{label}</FieldLabel>
      {control}
      {help && <FieldDescription>{help}</FieldDescription>}
    </UiField>
  );
}

/**
 * 下拉选择（从旧 common.tsx 原样迁来）：空值映射成 "__none"；label 同时是 aria-label 和占位文字；
 * 多余的 props（id、aria-*、readOnlyGuard 的捕获处理函数）落在 role="combobox" 的触发器上。
 */
export function Pick({
  value,
  onChange,
  options,
  label,
  disabled = false,
  onOpenChange,
  ...triggerProps
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  label: string;
  disabled?: boolean;
  /** 下拉展开、收起。重新选中当前值时 Radix 不调用 onChange，要知道"用户又选了一次"只能看收起（SkillDrawer 的重试用它） */
  onOpenChange?: (open: boolean) => void;
} & Omit<ComponentPropsWithoutRef<typeof SelectTrigger>, "value" | "children" | "className" | "disabled" | "onChange">) {
  return (
    <Select value={value || "__none"} onValueChange={onChange} onOpenChange={onOpenChange} disabled={disabled}>
      <SelectTrigger className="w-full" aria-label={label} {...triggerProps}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map((o) => (
          <SelectItem value={o.value || "__none"} key={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
