import { Plus, X } from "lucide-react";
import { carryOf, newId, type MatrixQuestion, type MatrixRow } from "../../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { setText, uniqueValue } from "../ops";
import { contentDir, SectionTitle } from "../fields";
import { CarrySection } from "./CarrySection";
import type { QuestionFieldsProps } from "./types";

/** 矩阵：行（评价对象）与列（从左到右计 1 分、2 分…；列的值按位置重编号，照 survey-form） */
export function MatrixFields({ q, form, locale, translating, disabled, update, updateForm }: QuestionFieldsProps<MatrixQuestion>) {
  const list = (which: "rows" | "columns", title: string) => {
    const items: MatrixRow[] = q[which];
    return (
      <div className="flex flex-col gap-1.5">
        <SectionTitle>{title}</SectionTitle>
        {items.map((r, i) => (
          <div key={r.id} className="flex items-center gap-1">
            <Input
              aria-label={t("{what} {n}", { what: title, n: i + 1 })}
              dir={contentDir(locale, r.label[locale])}
              value={r.label[locale] ?? ""}
              placeholder={translating ? (r.label[form.defaultLocale] ?? "") : undefined}
              disabled={disabled}
              onChange={(e) => update((it) => void (it[which][i]!.label = setText(it[which][i]!.label, locale, e.target.value)), `${which}:${r.id}:${locale}`)}
            />
            {!translating && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("删除")}
                disabled={disabled || items.length <= 1}
                onClick={() =>
                  update((it) => {
                    it[which].splice(i, 1);
                    if (which === "columns") it.columns.forEach((c, j) => (c.value = String(j + 1)));
                  })
                }
              >
                <X />
              </Button>
            )}
          </div>
        ))}
        {!translating && (
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            disabled={disabled}
            onClick={() =>
              update((it) => {
                const n = it[which].length + 1;
                const value = which === "columns" ? String(n) : uniqueValue(it.rows.map((x) => x.value), `row_${n}`);
                it[which].push({ id: newId(which === "rows" ? "r" : "c"), value, label: { [form.defaultLocale]: which === "rows" ? t("方面 {n}", { n }) : String(n) } });
              })
            }
          >
            <Plus />
            {t("添加")}
          </Button>
        )}
      </div>
    );
  };
  const carried = !!carryOf(q);
  return (
    <div className="flex flex-col gap-4">
      {!translating && <CarrySection q={q} form={form} locale={locale} disabled={disabled} onChange={(fn) => updateForm((d) => void Object.assign(d, fn(d)))} />}
      {carried ? null : list("rows", t("行（评价对象）"))}
      {list("columns", t("列（从左到右 1 分、2 分…）"))}
    </div>
  );
}
