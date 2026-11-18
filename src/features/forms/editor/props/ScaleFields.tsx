import type { NpsQuestion, RatingQuestion, ScaleQuestion } from "../../../../../shared/forms/form.ts";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { LTextField, PropRow } from "../fields";
import type { QuestionFieldsProps } from "./types";

type Q = NpsQuestion | RatingQuestion | ScaleQuestion;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));

/** NPS（两端文字）、评分（星星个数）、量表（起止与两端文字） */
export function ScaleFields({ q, form, locale, translating, disabled, update }: QuestionFieldsProps<Q>) {
  const structural = disabled || translating;
  return (
    <div className="flex flex-col gap-3">
      {q.type === "rating" && !translating && (
        <PropRow label={t("星星个数")}>
          <Pick label={t("星星个数")} value={String(q.max)} disabled={structural} options={range(3, 10).map((v) => ({ value: v, label: v }))} onChange={(v) => update((it) => void ((it as RatingQuestion).max = Number(v)))} />
        </PropRow>
      )}
      {q.type === "scale" && !translating && (
        <div className="grid grid-cols-2 gap-2">
          <PropRow label={t("从")} className="grid-cols-[2rem_minmax(0,1fr)]">
            <Pick label={t("最小值")} value={String(q.min)} disabled={structural} options={range(0, 1).map((v) => ({ value: v, label: v }))} onChange={(v) => update((it) => void ((it as ScaleQuestion).min = Number(v)))} />
          </PropRow>
          <PropRow label={t("到")} className="grid-cols-[2rem_minmax(0,1fr)]">
            <Pick label={t("最大值")} value={String(q.max)} disabled={structural} options={range(2, 10).map((v) => ({ value: v, label: v }))} onChange={(v) => update((it) => void ((it as ScaleQuestion).max = Number(v)))} />
          </PropRow>
        </div>
      )}
      {(q.type === "nps" || q.type === "scale") && (
        <>
          <LTextField label={t("最低分那端的文字")} value={q.lowLabel} locale={locale} defaultLocale={form.defaultLocale} disabled={disabled} onChange={(v) => update((it) => void ((it as NpsQuestion).lowLabel = v), `low:${locale}`)} />
          <LTextField label={t("最高分那端的文字")} value={q.highLabel} locale={locale} defaultLocale={form.defaultLocale} disabled={disabled} onChange={(v) => update((it) => void ((it as NpsQuestion).highLabel = v), `high:${locale}`)} />
        </>
      )}
    </div>
  );
}
