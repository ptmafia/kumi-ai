/**
 * 逻辑图打开时，左栏「逻辑」页的内容（照 survey-form logicmap/SidePanel.tsx）：随图上选中的东西变。
 *   - 没选 / 步骤 / 跳转线 / 「否则」线：这一步的跳转规则（就是「逻辑」页的面板），选中的那条描边；
 *   - 题目 / 显示条件线：选择题先列「按选项跳转」和这一步的「否则去」，再是这道题的显示条件；
 *   - 结束页：从哪些步骤会到这里。
 */
import type { ReactNode } from "react";
import { ArrowUpRight, Flag, GitBranch } from "lucide-react";
import { allQuestions, carryCandidates, carryOf, findQuestion, hasOptions, isMultiChoice, type Question } from "../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { show } from "../model";
import { LogicPanel } from "../editor/LogicPanel";
import { ShowIfSection } from "../editor/props/QuestionRefs";
import { updateItem } from "../editor/ops";
import type { FormEditor } from "../editor/useFormEditor";
import { fallbackNext, optionTargets, setOptionTarget } from "./graph";
import { useLogicMap } from "./selection";

export function MapSidePanel({ editor, fallbackStepId }: { editor: FormEditor; fallbackStepId: string | null }) {
  const { selection, select } = useLogicMap();
  const form = editor.value!;
  const stepOf = (id: string | undefined) => (id && form.steps.some((s) => s.id === id) ? id : null);
  if (selection.kind === "question" && findQuestion(form, selection.questionId)) return <QuestionPane editor={editor} questionId={selection.questionId} />;
  if (selection.kind === "ending" && form.endings.some((e) => e.id === selection.endingId)) return <EndingPane editor={editor} endingId={selection.endingId} />;
  const stepId = selection.kind === "step" ? stepOf(selection.stepId) : stepOf(fallbackStepId ?? undefined);
  return (
    <LogicPanel
      editor={editor}
      stepId={stepId}
      onStepChange={(id) => select({ kind: "step", stepId: id })}
      highlight={selection.kind === "step" ? { ruleId: selection.ruleId, fallback: selection.fallback } : undefined}
    />
  );
}

function Pane({ icon, title, action, children }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4" data-logic-map-side>
      <div className="flex items-start justify-between gap-2">
        <h2 className="m-0 flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
          {icon}
          <span className="min-w-0 break-words">{title}</span>
        </h2>
        {action}
      </div>
      {children}
    </div>
  );
}

function OpenInEditor(target: { stepId?: string; questionId?: string; endingId?: string }) {
  const { openInEditor } = useLogicMap();
  return (
    <Button size="sm" variant="ghost" className="shrink-0" onClick={() => openInEditor(target)}>
      <ArrowUpRight />
      {t("去编辑")}
    </Button>
  );
}

function QuestionPane({ editor, questionId }: { editor: FormEditor; questionId: string }) {
  const form = editor.value!;
  const q = findQuestion(form, questionId)!;
  const no = allQuestions(form).findIndex((x) => x.q.id === q.id) + 1;
  const disabled = editor.readOnly || editor.translating;
  const name = show(q.title, editor.locale, form) || t("未命名");
  return (
    <Pane icon={<GitBranch className="size-4 shrink-0 text-ok-fg" aria-hidden />} title={`Q${no} ${name}`} action={<OpenInEditor questionId={q.id} />}>
      <OptionBranching editor={editor} q={q} />
      <div className={hasOptions(q) ? "border-t border-divider pt-4" : undefined}>
        <ShowIfSection q={q} form={form} locale={editor.locale} disabled={disabled} set={(fn) => editor.update((f) => updateItem<Question>(f, q.id, fn))} />
      </div>
    </Pane>
  );
}

/** 按选项跳转（照 survey-form OptionBranching，参考 Typeform 选项旁的分支图标）：每个选项一条「选了这个选项」的跳转规则，和逻辑页手动加的规则是同一份数据 */
function OptionBranching({ editor, q }: { editor: FormEditor; q: Question }) {
  const form = editor.value!;
  const si = allQuestions(form).find((x) => x.q.id === q.id)?.stepIndex ?? -1;
  if (!hasOptions(q) || si < 0) return null;
  const disabled = editor.readOnly || editor.translating;
  const txt = (v: Parameters<typeof show>[0]) => show(v, editor.locale, form);
  const targets = [
    ...form.steps.map((s, i) => ({ value: s.id, label: t("第 {n} 步 · {title}", { n: i + 1, title: txt(s.title) || t("未命名") }), disabled: i <= si })),
    ...form.endings.map((e, i) => ({ value: e.id, label: i === 0 ? t("结束页（默认）· {title}", { title: txt(e.title) }) : t("结束页 {n} · {title}", { n: i + 1, title: txt(e.title) }), disabled: false })),
  ];
  const current = optionTargets(form, q.id);
  const options = carryOf(q) ? carryCandidates(form, q) : q.options;
  const mutate = (fn: (d: typeof form) => void) =>
    editor.update((f) => {
      const d = structuredClone(f);
      fn(d);
      return d;
    });
  const isLast = si === form.steps.length - 1;
  return (
    <div className="flex flex-col gap-2" data-option-branching>
      <span className="text-caption font-medium text-ink-2">{isMultiChoice(q) ? t("选中这些选项时去") : t("按选项跳转")}</span>
      <div className="flex flex-col gap-1.5 rounded-lg border border-border-soft bg-surface-2 p-3">
        {options.map((o) => (
          <div key={o.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-2">
            <span className="truncate text-caption text-ink" title={txt(o.label) || o.value} dir="auto">
              {txt(o.label) || o.value}
            </span>
            <Pick
              label={t("「{name}」去", { name: txt(o.label) || o.value })}
              value={current.get(o.value) ?? ""}
              disabled={disabled}
              options={[{ value: "", label: t("（不单独设置）") }, ...targets]}
              onChange={(v) => mutate((d) => void setOptionTarget(d, q.id, o.value, v || null))}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-caption font-medium text-ink-2">{form.steps[si]!.logic.length ? t("否则去") : t("总是去")}</span>
        <Pick
          label={t("否则去")}
          value={form.steps[si]!.fallback ?? ""}
          disabled={disabled}
          options={[{ value: "", label: isLast ? t("默认：第一个结束页") : t("默认：下一步（第 {n} 步）", { n: si + 2 }) }, ...targets.filter((x) => !x.disabled)]}
          onChange={(v) =>
            mutate((d) => {
              const s = d.steps[si]!;
              if (v) s.fallback = v;
              else delete s.fallback;
            })
          }
        />
      </div>
    </div>
  );
}

function EndingPane({ editor, endingId }: { editor: FormEditor; endingId: string }) {
  const form = editor.value!;
  const { select } = useLogicMap();
  const ending = form.endings.find((e) => e.id === endingId)!;
  const txt = (v: Parameters<typeof show>[0]) => show(v, editor.locale, form);
  const from = form.steps.flatMap((s, si) => {
    const rules = s.logic.filter((r) => r.goTo === endingId).length;
    const byDefault = fallbackNext(form, si) === endingId;
    return rules || byDefault ? [{ s, si, rules, byDefault }] : [];
  });
  return (
    <Pane icon={<Flag className="size-4 shrink-0" aria-hidden />} title={txt(ending.title) || t("未命名")} action={<OpenInEditor endingId={ending.id} />}>
      {from.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink-2">{t("从这些步骤到达")}</span>
          {from.map((x) => (
            <button key={x.s.id} type="button" className="rounded-md bg-surface-2 px-3 py-2 text-start text-caption text-ink hover:bg-hover" onClick={() => select({ kind: "step", stepId: x.s.id })}>
              {t("第 {n} 步 · {title}", { n: x.si + 1, title: txt(x.s.title) || t("未命名") })}
              <span className="block text-ink-3">{[x.rules ? t("{n} 条跳转规则", { n: x.rules }) : "", x.byDefault ? t("默认去处") : ""].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("没有路线会到达这个结束页")}</p>
      )}
    </Pane>
  );
}
