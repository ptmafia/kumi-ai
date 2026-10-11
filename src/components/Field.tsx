import { Children, cloneElement, isValidElement, useId, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";
import { Field as UiField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Combobox, COMBO_SEARCH_THRESHOLD, type ComboOption } from "@/components/Combobox";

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
 * 选项超过 8 个时自动换成可搜索的 Combobox（docs/ui-lists.md）：选项可以带第二行描述与搜索关键词。
 */
export function Pick({
  value,
  onChange,
  options,
  label,
  disabled = false,
  onOpenChange,
  placeholder,
  groups,
  ...triggerProps
}: {
  value: string;
  onChange: (v: string) => void;
  /** hint：选项右侧的补充（下拉展开时显示，选中后触发器里只显示 label；选项多时作第二行）；disabled：置灰、不能选 */
  options: { value: string; label: string; description?: string; hint?: string; disabled?: boolean; keywords?: string[]; group?: string }[];
  /** 选项多时（Combobox）的分组 */
  groups?: { key: string; title: string }[];
  label: string;
  disabled?: boolean;
  /** 下拉展开、收起。重新选中当前值时 Radix 不调用 onChange，要知道"用户又选了一次"只能看收起（SkillDrawer 的重试用它） */
  onOpenChange?: (open: boolean) => void;
  /** 还没选时显示的文字（不传用 label）；只在没有「空值」选项时生效 */
  placeholder?: string;
} & Omit<ComponentPropsWithoutRef<typeof SelectTrigger>, "value" | "children" | "className" | "disabled" | "onChange">) {
  // 选项里没有空值时，空值就是「还没选」：交给 Radix 显示占位文字（之前映射成不存在的 "__none"，显示成空白）
  const hasEmptyOption = options.some((o) => !o.value);
  if (options.length > COMBO_SEARCH_THRESHOLD) {
    const items: ComboOption[] = options.map(({ hint, ...o }) => ({ ...o, description: o.description ?? hint, value: o.value || "__none" }));
    return (
      <Combobox
        {...(triggerProps as Record<string, unknown>)}
        options={items}
        groups={groups}
        label={label}
        placeholder={placeholder ?? label}
        value={value || (hasEmptyOption ? "__none" : "")}
        onChange={onChange}
        onOpenChange={onOpenChange}
        disabled={disabled}
      />
    );
  }
  return (
    <Select value={value || (hasEmptyOption ? "__none" : "")} onValueChange={onChange} onOpenChange={onOpenChange} disabled={disabled}>
      <SelectTrigger className="w-full" aria-label={label} {...triggerProps}>
        <SelectValue placeholder={placeholder ?? label} />
      </SelectTrigger>
      <SelectContent position="popper" className={options.some((o) => o.hint) ? "max-w-[calc(100vw-1rem)]" : undefined}>
        {options.map((o) => (
          <SelectItem value={o.value || "__none"} key={o.value} disabled={o.disabled} hint={o.hint}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
