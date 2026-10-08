import { useRef, useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SchemaForm, focusFirstError } from "@/components/SchemaForm";
import { coerceFormValues, defaultsOf, validateFormValues, type FormError, type FormSchema, type FormValues } from "../../../shared/schema-form.ts";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";

/**
 * 选中带参数的模板时，输入框上方弹出的参数表单（docs/superpowers/specs/2026-10-08-composer-design.md §2「模板参数」）。
 * 表单本身是通用的 SchemaForm；这里只放模板相关的：标题行、「取消 / 填好了」、Esc 关闭、提交前校验。
 * 填好后由输入框把参数写回「/模板名 参数…」，手打与表单互通。
 */
export function TemplateParamsForm({
  name,
  description,
  schema,
  initial,
  initialErrors,
  maxHeight,
  onSubmit,
  onCancel,
}: {
  name: string;
  description?: string;
  schema: FormSchema;
  initial: FormValues;
  /** 发送时发现缺必填参数：一打开就标出来 */
  initialErrors?: Record<string, FormError>;
  maxHeight?: number;
  onSubmit: (values: FormValues) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<FormValues>(() => ({ ...defaultsOf(schema), ...initial }));
  const [errors, setErrors] = useState<Record<string, FormError>>(initialErrors ?? {});
  const ref = useRef<HTMLFormElement>(null);
  const submit = () => {
    const e = validateFormValues(schema, values);
    setErrors(e);
    if (Object.keys(e).length) return focusFirstError(ref.current, schema, e);
    onSubmit(coerceFormValues(schema, values));
  };
  return (
    <form
      ref={ref}
      data-template-form
      noValidate
      aria-label={t("填写模板参数")}
      className="flex flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-pop"
      style={maxHeight ? { maxHeight } : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || isImeComposing(e)) return;
        // 下拉选项的弹层打开着时 Esc 先关它（Radix 自己处理，不会冒泡到这里）
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-divider px-3 py-2 text-caption text-ink-3">
        <FileText className="size-3.5 shrink-0" />
        <span className="shrink-0 font-mono text-ink-2">/{name}</span>
        <span className="min-w-0 truncate">{description || t("填写模板参数")}</span>
      </div>
      <div className="min-h-0 overflow-y-auto px-3 py-3">
        <SchemaForm
          schema={schema}
          value={values}
          onChange={(next) => {
            setValues(next);
            // 改了哪个字段就清掉它的错误
            setErrors((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => next[k] === values[k])));
          }}
          errors={errors}
          compact
          idPrefix="template-param"
          autoFocus
          onSubmit={submit}
        />
      </div>
      <div className="flex items-center gap-2 border-t border-divider px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-micro text-ink-3">{t("Enter 填好 · Esc 取消")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" variant="primary" size="sm">
          {t("填好了")}
        </Button>
      </div>
    </form>
  );
}
