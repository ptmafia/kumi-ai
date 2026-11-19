import { CornerDownRight } from "lucide-react";
import { carryCandidates, carryDropped, carryMayBeEmpty, carryOf, findQuestion, type ChoiceOption, type FormDef, type Locale, type Question } from "../../../../../shared/forms/form.ts";
import { carrySources, type CarrySourceProblem } from "../../../../../shared/forms/carryForward.ts";
import { questionLabel } from "../../../../../shared/forms/piping.ts";
import { Button } from "@/components/ui/button";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { show } from "../../model";
import { findItem, updateForm } from "../ops";
import { SwitchField } from "../fields";

/** 为什么这道题不能当选项来源（下拉里置灰并说明；口径同 shared/forms/carryForward.ts） */
export function carryProblemText(p: CarrySourceProblem): string {
  switch (p) {
    case "missing":
      return t("来源题已删除");
    case "not_earlier":
      return t("要在更前面的步骤里");
    case "type":
      return t("不是多选题");
    case "optional":
      return t("不是必填");
    case "conditional":
      return t("自己带显示条件");
    case "skippable":
      return t("所在步骤可能被跳转绕过");
  }
}

type Carryable = Question & { options?: ChoiceOption[]; optionsFrom?: { questionId: string; mode: "selected" } | null };

/**
 * 选项继承（照 survey-form CarrySection，1.18）：选项区标题行一个「选项来自前面的题」开关（矩阵是「行来自前面的题」）。
 * 开启后选项列表原地换成来源题选项的只读预览（每项一个 ↳），设计者看得见候选全集，才能接着设显示条件、跳转、在后面的题干里引用它。
 * 来源下拉里不能用的题置灰并写明原因；「不是必填」带「把来源题设为必填」的快捷操作；来源题有带不下去的选项时把后果写出来。
 */
export function CarrySection({
  q,
  form,
  locale,
  disabled,
  onChange,
}: {
  q: Carryable;
  form: FormDef;
  locale: Locale;
  disabled: boolean;
  /** 改整份表单（开关继承时选项 / 行一起换；设来源为必填改的是另一道题） */
  onChange: (fn: (d: FormDef) => FormDef) => void;
}) {
  const matrix = q.type === "matrix";
  const from = carryOf(q);
  const stepIndex = findItem(form, q.id)?.stepIndex ?? 0;
  const sources = carrySources(form, stepIndex);
  const usable = sources.filter((s) => !s.problem);
  const current = from ? sources.find((s) => s.q.id === from.questionId) : undefined;
  const set = (fn: (it: Carryable) => void) =>
    onChange((f) =>
      updateForm(f, (d) => {
        const hit = findItem(d, q.id);
        if (hit && hit.item.kind === "question") fn(hit.item as Carryable);
      }),
    );
  const toggle = (on: boolean) =>
    set((it) => {
      if (on) {
        const src = usable[0] ?? sources[0];
        it.optionsFrom = { questionId: src?.q.id ?? "", mode: "selected" };
        if (matrix) (it as Extract<Question, { type: "matrix" }>).rows = [];
        else it.options = [];
        return;
      }
      // 关掉时把候选全集抄过来，退回成一道写死选项的题（不会一个选项都没有）
      const cands = carryCandidates(form, q);
      it.optionsFrom = null;
      if (matrix) (it as Extract<Question, { type: "matrix" }>).rows = cands.map((o) => ({ id: o.id, value: o.value, label: o.label }));
      else it.options = cands.map((o) => ({ id: o.id, value: o.value, label: o.label }));
    });
  if (!sources.length && !from) return null;
  const candidates = from ? carryCandidates(form, q) : [];
  const src = from ? findQuestion(form, from.questionId) : null;
  const dropped = src && "options" in src ? carryDropped(src as Question & { options: ChoiceOption[] }) : [];
  const empty = from && carryMayBeEmpty(form, q);
  return (
    <div className="flex flex-col gap-2" data-carry-section>
      <SwitchField
        label={matrix ? t("行来自前面的题") : t("选项来自前面的题")}
        hint={matrix ? t("只列出他在前面那道多选题里选中的几项，逐项打分") : t("只显示他在前面那道多选题里选中的几项")}
        checked={!!from}
        disabled={disabled || (!from && !usable.length)}
        onChange={toggle}
      />
      {!from && !usable.length && <p className="m-0 text-micro text-ink-3">{t("前面的步骤里还没有能当来源的必填多选题。")}</p>}
      {from && (
        <>
          <Pick
            label={t("来源题")}
            value={current ? from.questionId : ""}
            placeholder={t("（来源题已删除，请重新选择）")}
            disabled={disabled}
            options={sources.map((s) => ({ value: s.q.id, label: questionLabel(form, s.q) || s.q.key, hint: s.problem ? carryProblemText(s.problem) : undefined, disabled: !!s.problem }))}
            onChange={(id) => set((it) => void (it.optionsFrom = { questionId: id, mode: "selected" }))}
          />
          {current?.problem && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="m-0 text-micro text-err-fg">{t("这道来源题用不了：{reason}", { reason: carryProblemText(current.problem) })}</p>
              {current.problem === "optional" && !disabled && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onChange((f) =>
                      updateForm(f, (d) => {
                        const hit = findItem(d, current.q.id);
                        if (hit && hit.item.kind === "question") hit.item.required = true;
                      }),
                    )
                  }
                >
                  {t("把来源题设为必填")}
                </Button>
              )}
            </div>
          )}
          {candidates.length > 0 && (
            <ul aria-label={matrix ? t("会继承的行") : t("会继承的选项")} className="m-0 flex list-none flex-col gap-1 rounded-md border border-dashed border-border-soft p-2">
              {candidates.map((o) => (
                <li key={o.id} className="flex items-center gap-1.5 text-caption text-ink-3">
                  <CornerDownRight aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{show(o.label, locale, form) || o.value}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="m-0 text-micro text-ink-3">{matrix ? t("填写时只出现他在来源题里选中的那几行。") : t("填写时只出现他在来源题里选中的那几项。")}</p>
          {empty && dropped.length > 0 && (
            <p className="m-0 text-micro text-warn-fg">
              {t("只选了「{options}」的人一项都继承不到，看不到这道题；引用这道题的题目也会跟着跳过。", { options: dropped.map((o) => show(o.label, locale, form) || o.value).join(t("、")) })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
