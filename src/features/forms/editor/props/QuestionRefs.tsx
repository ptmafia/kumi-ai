import type { RefObject } from "react";
import { Plus } from "lucide-react";
import { allQuestions, type Condition, type FormDef, type Locale, type LText, type Question } from "../../../../../shared/forms/form.ts";
import { opsForQuestion, questionOrder, showIfProblem } from "../../../../../shared/forms/lint.ts";
import { pipeSources, pipeToken, questionLabel, type PipeSourceProblem } from "../../../../../shared/forms/piping.ts";
import { Button } from "@/components/ui/button";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { show } from "../../model";
import { ConditionRow, defaultValue } from "../LogicPanel";
import { findItem, setText } from "../ops";
import { SwitchField } from "../fields";

/**
 * 「按条件显示」（照 survey-form 1.9 Question.showIf）：满足时才显示这道题，不满足时不显示、不校验、答案不提交。
 * 条件只能引用排在它前面的题（前面步骤的，或同一步里在它上面的）；条件行和「逻辑」页同一套。
 */
export function ShowIfSection({ q, form, locale, disabled, set }: { q: Question; form: FormDef; locale: Locale; disabled: boolean; set: (fn: (q: Question) => void) => void }) {
  const before = allQuestions(form)
    .map((x) => x.q)
    .slice(0, Math.max(0, allQuestions(form).findIndex((x) => x.q.id === q.id)))
    .filter((x) => x.type !== "matrix" && x.type !== "date");
  const showIf = q.showIf;
  const newCondition = (src: Question): Condition => {
    const op = opsForQuestion(src)[0]!;
    return { questionId: src.id, op, value: defaultValue(src, op, form) };
  };
  const order = questionOrder(form);
  const later = showIf?.conditions.some((c) => showIfProblem(c, q.id, form, order) === "question_later");
  return (
    <div className="flex flex-col gap-2" data-show-if>
      <SwitchField
        label={t("按条件显示")}
        hint={t("满足条件才显示这道题；不显示时不用回答，答案也不提交")}
        checked={!!showIf}
        disabled={disabled || (!showIf && !before.length)}
        onChange={(on) => set((it) => void (it.showIf = on && before.length ? { match: "all", conditions: [newCondition(before[before.length - 1]!)] } : null))}
      />
      {!showIf && !before.length && <p className="m-0 text-micro text-ink-3">{t("前面还没有能做条件的题。")}</p>}
      {showIf && (
        <div className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface-2 p-3">
          {showIf.conditions.length > 1 && (
            <Pick
              label={t("匹配方式")}
              value={showIf.match}
              disabled={disabled}
              options={[
                { value: "all", label: t("下面全部满足") },
                { value: "any", label: t("任一满足") },
              ]}
              onChange={(v) => set((it) => void (it.showIf!.match = v as "all" | "any"))}
            />
          )}
          {showIf.conditions.map((c, ci) => (
            <ConditionRow
              key={ci}
              form={form}
              cond={c}
              questions={before}
              disabled={disabled}
              locale={locale}
              onChange={(next) => set((it) => void (it.showIf!.conditions[ci] = next))}
              onRemove={showIf.conditions.length > 1 ? () => set((it) => void it.showIf!.conditions.splice(ci, 1)) : undefined}
            />
          ))}
          {later && <p className="m-0 text-micro text-err-fg">{t("条件只能引用排在这道题前面的题。")}</p>}
          {!disabled && before.length > 0 && (
            <Button size="sm" variant="ghost" className="self-start" onClick={() => set((it) => void it.showIf!.conditions.push(newCondition(before[before.length - 1]!)))}>
              <Plus />
              {t("再加一个条件")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** 为什么这道题不能被引用（下拉里置灰并说明；口径同 shared/forms/piping.ts） */
export function pipeProblemText(p: PipeSourceProblem): string {
  switch (p) {
    case "missing":
      return t("题目已删除");
    case "not_earlier":
      return t("要在更前面的步骤里");
    case "type":
      return t("多选 / 矩阵 / 同意条款不能引用");
    case "other_blank":
      return t("「其他」没要求必填追加内容");
    case "optional":
      return t("不是必填");
    case "conditional":
      return t("自己带显示条件");
    case "carry_empty":
      return t("可能一项都继承不到");
    case "skippable":
      return t("所在步骤可能被跳转绕过");
  }
}

/**
 * 引用前面题的答案（照 survey-form 1.16 answer piping）：在题干 / 说明里插入 {{a:题目id}}，填写时换成那个人自己的答案。
 * 只列前面步骤的题；不能引用的置灰并写明原因，「不是必填」带「设为必填」的快捷操作。下方把这句话按编辑器的写法（〔第 2 题的答案〕）显示一遍。
 */
export function PipeInsert({
  form,
  itemId,
  locale,
  disabled,
  text,
  onInsert,
  onMakeRequired,
  inputRef,
}: {
  /** 题目输入框：按它的光标 / 选区位置插入（没有焦点过就接在末尾） */
  inputRef?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  form: FormDef;
  itemId: string;
  locale: Locale;
  disabled: boolean;
  text: LText | undefined;
  onInsert: (next: LText) => void;
  onMakeRequired: (questionId: string) => void;
}) {
  const stepIndex = findItem(form, itemId)?.stepIndex ?? 0;
  const sources = pipeSources(form, stepIndex);
  const piped = /\{\{a:/.test(text?.[locale] ?? "");
  const optional = sources.filter((s) => s.problem === "optional");
  if (!sources.length) return null;
  return (
    <div className="flex flex-col gap-1" data-pipe-insert>
      <Pick
        label={t("插入前面题的答案")}
        value=""
        placeholder={t("插入前面题的答案…")}
        disabled={disabled}
        options={sources.map((s) => ({ value: s.q.id, label: questionLabel(form, s.q) || s.q.key, hint: s.problem ? pipeProblemText(s.problem) : undefined, disabled: !!s.problem }))}
        onChange={(id) => {
          const cur = text?.[locale] ?? "";
          const el = inputRef?.current;
          const start = el && el.selectionStart !== null ? Math.min(el.selectionStart, cur.length) : cur.length;
          const end = el && el.selectionEnd !== null ? Math.min(Math.max(el.selectionEnd, start), cur.length) : start;
          const before = cur.slice(0, start);
          const after = cur.slice(end);
          // 拉丁文字的句子里两边留空格（占位符会被整段换成答案原文）；中日韩不加
          const token = `${before && /[A-Za-z0-9]$/.test(before) ? " " : ""}${pipeToken(id)}${after && /^[A-Za-z0-9]/.test(after) ? " " : ""}`;
          onInsert(setText(text, locale, before + token + after));
          // 插完把光标放到占位符后面，接着打字
          if (el)
            requestAnimationFrame(() => {
              el.focus();
              const at = before.length + token.length;
              el.setSelectionRange(at, at);
            });
        }}
      />
      {optional.length > 0 && !disabled && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-micro text-ink-3">{t("不是必填的题不能引用：")}</span>
          {optional.slice(0, 3).map((s) => (
            <Button key={s.q.id} size="sm" variant="ghost" className="h-6 px-1.5 text-micro" onClick={() => onMakeRequired(s.q.id)}>
              {t("把「{title}」设为必填", { title: (questionLabel(form, s.q) || s.q.key).slice(0, 16) })}
            </Button>
          ))}
        </div>
      )}
      {piped && <p className="m-0 text-micro text-ink-3">{t("填写时显示为：{text}", { text: show(text, locale, form) })}</p>}
    </div>
  );
}
