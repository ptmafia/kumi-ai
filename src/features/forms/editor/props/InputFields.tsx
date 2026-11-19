import type { ContactQuestion, NumberQuestion, TextQuestion } from "../../../../../shared/forms/form.ts";
import { t } from "@/lib/i18n";
import { LTextField, NumberField, PropRow } from "../fields";
import type { QuestionFieldsProps } from "./types";

type Q = TextQuestion | ContactQuestion | NumberQuestion;

/** 单行 / 多行文本（字数限制）、邮箱、电话、数字（取值范围）：占位文字 */
export function InputFields({ q, form, locale, translating, disabled, update }: QuestionFieldsProps<Q>) {
  const structural = disabled || translating;
  return (
    <div className="flex flex-col gap-3">
      <LTextField
        label={t("占位文字")}
        value={q.placeholder}
        locale={locale}
        defaultLocale={form.defaultLocale}
        disabled={disabled}
        placeholder={t("输入框里灰色的提示")}
        onChange={(v) => update((it) => void (it.placeholder = v), `ph:${locale}`)}
      />
      {!translating && (q.type === "text" || q.type === "textarea") && (
        <div className="grid grid-cols-2 gap-2">
          <PropRow label={t("最少字数")} className="grid-cols-[4rem_minmax(0,1fr)]">
            <NumberField label={t("最少字数")} value={q.minLength} min={0} disabled={structural} onChange={(v) => update((it) => void ((it as TextQuestion).minLength = v))} />
          </PropRow>
          <PropRow label={t("最多字数")} className="grid-cols-[4rem_minmax(0,1fr)]">
            <NumberField label={t("最多字数")} value={q.maxLength} min={1} disabled={structural} onChange={(v) => update((it) => void ((it as TextQuestion).maxLength = v))} />
          </PropRow>
        </div>
      )}
      {!translating && q.type === "number" && (
        <div className="grid grid-cols-2 gap-2">
          <PropRow label={t("最小值")} className="grid-cols-[4rem_minmax(0,1fr)]">
            <NumberField label={t("最小值")} value={q.min} disabled={structural} onChange={(v) => update((it) => void ((it as NumberQuestion).min = v))} />
          </PropRow>
          <PropRow label={t("最大值")} className="grid-cols-[4rem_minmax(0,1fr)]">
            <NumberField label={t("最大值")} value={q.max} disabled={structural} onChange={(v) => update((it) => void ((it as NumberQuestion).max = v))} />
          </PropRow>
        </div>
      )}
    </div>
  );
}
