import { useId, type ReactNode, type Ref } from "react";
import { dirOf, type LText, type Locale } from "../../../../shared/forms/form.ts";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { setText } from "./ops";

/**
 * 表单内容（填写者看的文字）的书写方向：跟内容语言走，阿拉伯语从右往左（照 survey-form 1.15）。编辑器自己的界面不翻转。
 * 空着时按占位的原文判断（auto），免得阿拉伯语框里的中文占位贴右。
 */
export const contentDir = (locale: Locale, value: string | undefined): "rtl" | "ltr" | "auto" => (value ? dirOf(locale) : dirOf(locale) === "rtl" ? "rtl" : "auto");

/**
 * 编辑器左栏的小部件：多语言文字框（按编辑语言读写，切到别的语言时占位显示默认语言原文，照着译）、一行设置、开关行。
 * 文字框不自己存状态：值就是草稿里的值（撤销栈按 key 把连续输入并成一步）。
 */
export function LTextField({
  label,
  value,
  locale,
  defaultLocale,
  onChange,
  multiline = false,
  placeholder,
  disabled,
  hint,
  inputRef,
}: {
  label: ReactNode;
  /** 多行时是 textarea、单行时是 input（「插入前面题的答案」按光标位置插入时读它的选区） */
  inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement>;
  value: LText | undefined;
  locale: Locale;
  defaultLocale: Locale;
  onChange: (next: LText) => void;
  multiline?: boolean;
  placeholder?: string;
  disabled?: boolean;
  hint?: ReactNode;
}) {
  const id = useId();
  const source = locale !== defaultLocale ? (value?.[defaultLocale] ?? "") : "";
  const props = {
    id,
    ref: inputRef,
    dir: contentDir(locale, value?.[locale]),
    value: value?.[locale] ?? "",
    disabled,
    placeholder: source || placeholder,
    onChange: (e: { target: { value: string } }) => onChange(setText(value, locale, e.target.value)),
  };
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-caption text-ink-2">
        {label}
      </Label>
      {multiline ? <Textarea rows={2} className="min-h-0 resize-y text-ui" {...props} /> : <Input {...props} />}
      {hint && <p className="m-0 text-micro text-ink-3">{hint}</p>}
    </div>
  );
}

/** 一行：左边短标签、右边控件（静态稿 03 左下「选中的题」那种） */
export function PropRow({ label, htmlFor, children, className }: { label: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2", className)}>
      <Label htmlFor={htmlFor} className="text-caption text-ink-2">
        {label}
      </Label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function SwitchField({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="text-caption text-ink-2">
          {label}
        </Label>
        {hint && <p className="m-0 text-micro text-ink-3">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

/** 可空的整数框：空 = null */
export function NumberField({ id, value, onChange, disabled, min, max, label }: { id?: string; value: number | null | undefined; onChange: (v: number | null) => void; disabled?: boolean; min?: number; max?: number; label?: string }) {
  return (
    <Input
      id={id}
      aria-label={label}
      type="number"
      inputMode="numeric"
      className="tabular-nums"
      min={min}
      max={max}
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : Math.round(Number(e.target.value)))}
    />
  );
}

/** 左栏一节的小标题 */
export function SectionTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2">
      <h3 className="m-0 min-w-0 flex-1 truncate text-micro font-medium tracking-wide text-ink-3">{children}</h3>
      {actions}
    </div>
  );
}
