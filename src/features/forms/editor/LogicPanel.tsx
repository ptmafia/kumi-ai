import { ArrowDown, ArrowUp, Plus, Trash2, Waypoints, X } from "lucide-react";
import { carryCandidates, carryOf, findQuestion, hasOptions, newId, type ChoiceOption, type Condition, type ConditionOp, type FormDef, type LogicRule, type Question } from "../../../../shared/forms/form.ts";
import { conditionProblem, opsForQuestion } from "../../../../shared/forms/lint.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { show } from "../model";
import { SectionTitle } from "./fields";
import type { FormEditor } from "./useFormEditor";

/** 运算符在这道题上的叫法（照 survey-form LogicPanel） */
export function opLabel(q: Question, op: ConditionOp): string {
  if (q.type === "consent") return op === "answered" ? t("logic-op::已勾选") : op === "notAnswered" ? t("logic-op::未勾选") : op;
  const choice = hasOptions(q);
  switch (op) {
    case "answered":
      return t("logic-op::已作答");
    case "notAnswered":
      return t("logic-op::未作答");
    case "eq":
      return choice ? t("logic-op::选了") : t("logic-op::等于");
    case "neq":
      return choice ? t("logic-op::没选") : t("logic-op::不等于");
    case "includes":
      return t("logic-op::包含");
    case "excludes":
      return t("logic-op::不包含");
    case "between":
      return t("logic-op::介于");
    case "gt":
      return t("logic-op::大于");
    case "lt":
      return t("logic-op::小于");
    case "contains":
      return t("logic-op::包含文字");
    case "notContains":
      return t("logic-op::不包含文字");
  }
}

/** 条件里能选的选项：选项继承的题用来源题的候选全集（它自己没写选项） */
export function conditionOptions(form: FormDef, q: Question): ChoiceOption[] {
  if (!hasOptions(q)) return [];
  return carryOf(q) ? carryCandidates(form, q) : q.options;
}

export function defaultValue(q: Question, op: ConditionOp, form?: FormDef): Condition["value"] {
  if (op === "answered" || op === "notAnswered") return undefined;
  if (hasOptions(q)) return (form ? conditionOptions(form, q) : q.options)[0]?.value ?? "";
  if (op === "between") return q.type === "nps" ? [0, 6] : [1, 3];
  if (q.type === "nps" || q.type === "rating" || q.type === "scale" || q.type === "number") return q.type === "nps" ? 6 : 3;
  return "";
}

/** 能做条件的题：本步及之前的（矩阵、日期不支持） */
const conditionQuestions = (form: FormDef, upto: number): Question[] =>
  form.steps
    .slice(0, upto + 1)
    .flatMap((s) => s.items)
    .filter((it): it is Question => it.kind === "question" && it.type !== "matrix" && it.type !== "date");

/**
 * 「逻辑」页（照 survey-form LogicPanel）：选一步，设这一步结束后按答案跳到哪（后面的步骤或某个结束页）。
 * 自上而下匹配，命中第一条即停；都不命中去下一步（最后一步之后去第一个结束页）。引用失效的条件标红写明原因，不悄悄改成别的。
 */
export function LogicPanel({
  editor,
  stepId,
  onStepChange,
  highlight,
  onOpenMap,
}: {
  editor: FormEditor;
  stepId: string | null;
  onStepChange: (id: string) => void;
  /** 逻辑图里点了某条线：把对应的规则或「否则去」描边并滚到眼前 */
  highlight?: { ruleId?: string; fallback?: boolean };
  /** 打开逻辑图（没打开时在顶上放入口） */
  onOpenMap?: () => void;
}) {
  const form = editor.value!;
  const disabled = editor.readOnly || editor.translating;
  const si = Math.max(0, form.steps.findIndex((s) => s.id === stepId));
  const step = form.steps[si]!;
  const questions = conditionQuestions(form, si);
  const isLast = si === form.steps.length - 1;
  const txt = (v: Parameters<typeof show>[0]) => show(v, editor.locale, form);
  const setRules = (fn: (rules: LogicRule[]) => void) =>
    editor.update((f) => {
      const d = structuredClone(f);
      fn(d.steps[si]!.logic);
      d.steps[si]!.logic = d.steps[si]!.logic.filter(Boolean);
      return d;
    });
  const targets = [
    ...form.steps.map((s, i) => ({ value: s.id, label: t("第 {n} 步 · {title}", { n: i + 1, title: txt(s.title) || t("未命名") }), disabled: i <= si })),
    ...form.endings.map((e, i) => ({ value: e.id, label: i === 0 ? t("结束页（默认）· {title}", { title: txt(e.title) }) : t("结束页 {n} · {title}", { n: i + 1, title: txt(e.title) }), disabled: false })),
  ];
  const fallbackValid = !!step.fallback && targets.some((x) => x.value === step.fallback && !x.disabled);
  const newCondition = (q: Question): Condition => {
    const op = opsForQuestion(q)[0]!;
    return { questionId: q.id, op, value: defaultValue(q, op, form) };
  };
  const addRule = () => {
    const q = questions[questions.length - 1];
    if (!q) return;
    const goTo = targets.find((x) => !x.disabled)?.value ?? form.endings[0]!.id;
    setRules((rules) => void rules.push({ id: newId("l"), match: "all", conditions: [newCondition(q)], goTo }));
  };

  return (
    <div className="flex flex-col gap-4" data-logic-panel>
      {onOpenMap && (
        <Button size="sm" variant="secondary" className="self-start" onClick={onOpenMap} data-logic-map-open>
          <Waypoints />
          {t("打开逻辑图")}
        </Button>
      )}
      <p className="m-0 text-caption text-ink-3">{t("按答案决定填写者下一步去哪。规则自上而下匹配，命中第一条就停。")}</p>
      {form.steps.length > 1 && (
        <Pick
          label={t("哪一步结束后")}
          value={step.id}
          options={form.steps.map((s, i) => ({ value: s.id, label: t("第 {n} 步 · {title}", { n: i + 1, title: txt(s.title) || t("未命名") }) }))}
          onChange={onStepChange}
        />
      )}
      {step.logic.map((r, ri) => {
        const target = targets.find((x) => x.value === r.goTo);
        const badTarget = !target || target.disabled;
        return (
          <section
            key={r.id}
            ref={(el) => void (highlight?.ruleId === r.id && el?.scrollIntoView({ block: "nearest" }))}
            aria-label={t("规则 {n}", { n: ri + 1 })}
            data-logic-rule={r.id}
            className={cn("flex flex-col gap-2.5 rounded-lg border border-border-soft bg-surface-2 p-3", highlight?.ruleId === r.id && "border-ok-fg ring-1 ring-ok-fg")}
          >
            <SectionTitle
              actions={
                <div className="flex shrink-0 items-center">
                  <Button size="icon-sm" variant="ghost" aria-label={t("上移")} disabled={disabled || ri === 0} onClick={() => setRules((rs) => void ([rs[ri - 1], rs[ri]] = [rs[ri]!, rs[ri - 1]!]))}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={t("下移")} disabled={disabled || ri === step.logic.length - 1} onClick={() => setRules((rs) => void ([rs[ri + 1], rs[ri]] = [rs[ri]!, rs[ri + 1]!]))}>
                    <ArrowDown />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={t("删除规则")} disabled={disabled} onClick={() => setRules((rs) => void rs.splice(ri, 1))}>
                    <Trash2 />
                  </Button>
                </div>
              }
            >
              {t("如果")}
            </SectionTitle>
            {r.conditions.length > 1 && (
              <Pick
                label={t("匹配方式")}
                value={r.match}
                disabled={disabled}
                options={[
                  { value: "all", label: t("下面全部满足") },
                  { value: "any", label: t("任一满足") },
                ]}
                onChange={(v) => setRules((rs) => void (rs[ri]!.match = v as LogicRule["match"]))}
              />
            )}
            {r.conditions.map((c, ci) => (
              <ConditionRow
                key={ci}
                form={form}
                cond={c}
                questions={questions}
                disabled={disabled}
                locale={editor.locale}
                onChange={(next) => setRules((rs) => void (rs[ri]!.conditions[ci] = next))}
                onRemove={r.conditions.length > 1 ? () => setRules((rs) => void rs[ri]!.conditions.splice(ci, 1)) : undefined}
              />
            ))}
            {!disabled && questions.length > 0 && (
              <Button size="sm" variant="ghost" className="self-start" onClick={() => setRules((rs) => void rs[ri]!.conditions.push(newCondition(questions[questions.length - 1]!)))}>
                <Plus />
                {t("再加一个条件")}
              </Button>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-caption font-medium text-ink-2">{t("就跳到")}</span>
              <Pick label={t("跳到")} value={target ? r.goTo : ""} placeholder={t("（目标已删除，请重新选择）")} disabled={disabled} options={targets} onChange={(v) => setRules((rs) => void (rs[ri]!.goTo = v))} />
              {badTarget && <p className="m-0 text-micro text-err-fg">{target ? t("只能跳到后面的步骤或结束页。") : t("跳转目标已删除，请重新选择。")}</p>}
            </div>
          </section>
        );
      })}
      {/* 「否则去 / 总是去」（照 survey-form 1.10 Step.fallback）：规则都不命中时去这里；缺省 = 下一步（最后一步去第一个结束页） */}
      <div
        ref={(el) => void (highlight?.fallback && el?.scrollIntoView({ block: "nearest" }))}
        className={cn("flex flex-col gap-1 rounded-lg border border-dashed border-border-soft px-3 py-2", highlight?.fallback && "border-solid border-ok-fg ring-1 ring-ok-fg")}
        data-logic-fallback
      >
        <span className="text-caption font-medium text-ink-2">{step.logic.length ? t("否则去") : t("总是去")}</span>
        <Pick
          label={step.logic.length ? t("否则去") : t("总是去")}
          value={fallbackValid ? step.fallback! : ""}
          disabled={disabled}
          options={[
            { value: "", label: isLast ? t("默认：第一个结束页") : t("默认：下一步（第 {n} 步）", { n: si + 2 }) },
            ...targets.filter((x) => !x.disabled),
          ]}
          onChange={(v) =>
            editor.update((f) => {
              const d = structuredClone(f);
              if (v) d.steps[si]!.fallback = v;
              else delete d.steps[si]!.fallback;
              return d;
            })
          }
        />
        {step.fallback && !fallbackValid && <p className="m-0 text-micro text-err-fg">{t("原来设的去处已删除或不在后面，填写时改走默认去处。")}</p>}
      </div>
      {!disabled &&
        (questions.length ? (
          <Button size="sm" variant="secondary" className="self-start" onClick={addRule} data-logic-add>
            <Plus />
            {t("添加规则")}
          </Button>
        ) : (
          <p className="m-0 text-caption text-ink-3">{t("这一步及之前还没有能做条件的题。")}</p>
        ))}
      {editor.translating && <p className="m-0 text-micro text-ink-3">{t("跳转规则在默认语言下改。")}</p>}
    </div>
  );
}

export function ConditionRow({
  form,
  cond,
  questions,
  disabled,
  locale,
  onChange,
  onRemove,
}: {
  form: FormDef;
  cond: Condition;
  questions: Question[];
  disabled: boolean;
  locale: FormEditor["locale"];
  onChange: (c: Condition) => void;
  onRemove?: () => void;
}) {
  const q = questions.find((x) => x.id === cond.questionId);
  const problem = conditionProblem(cond, form);
  const later = !q && !!findQuestion(form, cond.questionId);
  const message = !q
    ? later
      ? t("条件引用了后面步骤的题：离开这一步时还没作答，条件不会成立。请换一道题。")
      : t("条件引用的题已删除，请重新选择。")
    : problem === "op_invalid"
      ? t("换了题型，这个条件失效了，请重新设置。")
      : problem === "value_invalid"
        ? hasOptions(q)
          ? t("选的选项已经不在了，请重新选择。")
          : t("这个条件还没填完整。")
        : null;
  const ops = q ? opsForQuestion(q) : [];
  const numeric = !!q && (q.type === "nps" || q.type === "rating" || q.type === "scale" || q.type === "number");
  const value = () => {
    if (!q || cond.op === "answered" || cond.op === "notAnswered") return null;
    if (hasOptions(q))
      return (
        <Pick
          label={t("选项")}
          value={conditionOptions(form, q).some((o) => o.value === cond.value) ? String(cond.value) : ""}
          placeholder={t("（选项已不在，请重新选择）")}
          disabled={disabled}
          options={conditionOptions(form, q).map((o) => ({ value: o.value, label: show(o.label, locale, form) || o.value }))}
          onChange={(v) => onChange({ ...cond, value: v })}
        />
      );
    if (cond.op === "between") {
      const [lo, hi] = Array.isArray(cond.value) ? cond.value : [0, 0];
      return (
        <div className="flex items-center gap-1.5 text-caption text-ink-3">
          <Input aria-label={t("下限")} type="number" className="w-16 tabular-nums" disabled={disabled} value={lo} onChange={(e) => onChange({ ...cond, value: [Number(e.target.value), hi] })} />
          {t("到")}
          <Input aria-label={t("上限")} type="number" className="w-16 tabular-nums" disabled={disabled} value={hi} onChange={(e) => onChange({ ...cond, value: [lo, Number(e.target.value)] })} />
        </div>
      );
    }
    return (
      <Input
        aria-label={t("取值")}
        type={numeric ? "number" : "text"}
        className={cn(numeric && "w-20 tabular-nums")}
        disabled={disabled}
        value={cond.value === undefined || Array.isArray(cond.value) ? "" : String(cond.value)}
        onChange={(e) => onChange({ ...cond, value: numeric ? Number(e.target.value) : e.target.value })}
      />
    );
  };
  return (
    <div className="flex flex-col gap-1.5" data-logic-condition>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <Pick
            label={t("题目")}
            value={q?.id ?? ""}
            placeholder={later ? t("（后面步骤的题，请重新选择）") : t("（题目已删除，请重新选择）")}
            disabled={disabled}
            options={questions.map((x, i) => ({ value: x.id, label: `Q${i + 1} ${show(x.title, locale, form)}` }))}
            onChange={(id) => {
              const nq = questions.find((x) => x.id === id);
              if (!nq) return;
              const op = opsForQuestion(nq)[0]!;
              onChange({ questionId: nq.id, op, value: defaultValue(nq, op, form) });
            }}
          />
        </div>
        {onRemove && (
          <Button size="icon-sm" variant="ghost" aria-label={t("删除条件")} disabled={disabled} onClick={onRemove}>
            <X />
          </Button>
        )}
      </div>
      {q && (
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="w-28 shrink-0">
            <Pick label={t("条件")} value={ops.includes(cond.op) ? cond.op : ""} placeholder={t("（请重新选择）")} disabled={disabled} options={ops.map((op) => ({ value: op, label: opLabel(q, op) }))} onChange={(v) => onChange({ ...cond, op: v as ConditionOp, value: defaultValue(q, v as ConditionOp, form) })} />
          </div>
          <div className="min-w-0 flex-1">{value()}</div>
        </div>
      )}
      {message && <p className="m-0 text-micro text-err-fg">{message}</p>}
    </div>
  );
}
