import { useId, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { createWelcome, type FormDef, type Question, type StepItem } from "../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { convertibleTypes, typeLabel } from "../model";
import { canMove, convertQuestion, duplicateItem, findItem, keyError, moveItem, moveStep, removeEnding, removeItem, removeStep, updateForm, updateItem } from "./ops";
import { PageFields } from "./props/PageFields";
import { LTextField, PropRow, SectionTitle, SwitchField } from "./fields";
import type { FormEditor, Selection } from "./useFormEditor";
import { ChoiceFields } from "./props/ChoiceFields";
import { ScaleFields } from "./props/ScaleFields";
import { MatrixFields } from "./props/MatrixFields";
import { InputFields } from "./props/InputFields";
import type { QuestionFieldsProps } from "./props/types";
import { PipeInsert, ShowIfSection } from "./props/QuestionRefs";
import { questionLabel } from "../../../../shared/forms/piping.ts";

type Props = { editor: FormEditor; selection: Selection; onSelect: (s: Selection) => void };

/**
 * 左栏下半「选中的项」（静态稿 03 左下）：题目（题型、题目、说明、必答、字段名 + 各题型自己的设置）、说明文字、步骤、结束页、开始页。
 * 删掉的东西 ⌘Z 能撤回（toast 上也有「撤销」）。切到别的语言时只填译文，结构改动在默认语言下做。
 */
export function QuestionProps({ editor, selection, onSelect }: Props) {
  const form = editor.value!;
  if (!selection) return <p className="m-0 text-caption text-ink-3">{t("在左边或预览里点一道题，这里显示它的设置。")}</p>;
  if (selection.kind === "question" || selection.kind === "note") {
    const hit = findItem(form, selection.id);
    if (!hit) return <p className="m-0 text-caption text-ink-3">{t("这一项已经不在了。")}</p>;
    return <ItemProps key={hit.item.id} editor={editor} item={hit.item} onSelect={onSelect} />;
  }
  if (selection.kind === "step") return <StepProps key={selection.id} editor={editor} id={selection.id} onSelect={onSelect} />;
  if (selection.kind === "ending") return <EndingProps key={selection.id} editor={editor} id={selection.id} onSelect={onSelect} />;
  if (selection.kind === "form") return <FormTitleProps editor={editor} />;
  return <WelcomeProps editor={editor} />;
}

function removed(editor: FormEditor, what: string) {
  toast(t("已删除{what}", { what }), { action: { label: t("撤销"), onClick: () => void editor.undo() } });
}

function ItemProps({ editor, item, onSelect }: { editor: FormEditor; item: StepItem; onSelect: (s: Selection) => void }) {
  const form = editor.value!;
  const { locale, translating, readOnly } = editor;
  const structural = readOnly || translating;
  const actions = (
    <div className="flex shrink-0 items-center">
      <Button size="icon-sm" variant="ghost" aria-label={t("上移")} disabled={structural || !canMove(form, item.id, -1)} onClick={() => editor.update((f) => moveItem(f, item.id, -1))}>
        <ArrowUp />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={t("下移")} disabled={structural || !canMove(form, item.id, 1)} onClick={() => editor.update((f) => moveItem(f, item.id, 1))}>
        <ArrowDown />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("复制")}
        disabled={structural}
        onClick={() => {
          let copied: string | null = null;
          editor.update((f) => {
            const r = duplicateItem(f, item.id);
            copied = r.id;
            return r.form;
          });
          if (copied) onSelect({ kind: item.kind, id: copied });
        }}
      >
        <Copy />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("删除")}
        disabled={structural}
        onClick={() => {
          editor.update((f) => removeItem(f, item.id));
          onSelect(null);
          removed(editor, item.kind === "note" ? t("说明文字") : t("这道题"));
        }}
      >
        <Trash2 />
      </Button>
    </div>
  );
  const set = <T extends StepItem>(fn: (it: T) => void, key?: string) => editor.update((f) => updateItem<T>(f, item.id, fn), key && `${item.id}:${key}`);
  if (item.kind === "note")
    return (
      <div className="flex flex-col gap-3">
        <SectionTitle actions={actions}>{t("说明文字")}</SectionTitle>
        <LTextField label={t("内容")} multiline value={item.content} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} onChange={(v) => set<typeof item>((it) => void (it.content = v), `note:${locale}`)} />
        {!translating && (
          <PropRow label={t("字号")}>
            <Pick
              label={t("字号")}
              value={item.size ?? "md"}
              disabled={readOnly}
              options={[
                { value: "lg", label: t("text-size::大字") },
                { value: "md", label: t("text-size::中字") },
                { value: "sm", label: t("text-size::小字") },
              ]}
              onChange={(v) => set<typeof item>((it) => void (it.size = v === "md" ? undefined : (v as "lg" | "sm")))}
            />
          </PropRow>
        )}
      </div>
    );
  return <QuestionFields editor={editor} q={item} actions={actions} set={set as never} />;
}

function QuestionFields({ editor, q, actions, set }: { editor: FormEditor; q: Question; actions: ReactNode; set: (fn: (q: Question) => void, key?: string) => void }) {
  const form = editor.value!;
  const { locale, translating, readOnly } = editor;
  const nameId = useId();
  const titleRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const keyProblem = keyError(form, q.id, q.key);
  const fieldProps: QuestionFieldsProps<never> = {
    q: q as never,
    form,
    locale,
    translating,
    disabled: readOnly,
    update: set as never,
    updateForm: (fn, key) =>
      editor.update((f) => {
        const d = structuredClone(f);
        fn(d);
        return d;
      }, key),
  };
  return (
    <div className="flex flex-col gap-3" data-question-props={q.id}>
      <SectionTitle actions={actions}>{t("选中的题")}</SectionTitle>
      {!translating && (
        <PropRow label={t("题型")}>
          <Pick
            label={t("题型")}
            value={q.type}
            disabled={readOnly || convertibleTypes(q.type).length < 2}
            options={convertibleTypes(q.type).map((type) => ({ value: type, label: typeLabel(type) }))}
            onChange={(type) => editor.update((f) => convertQuestion(f, q.id, type as Question["type"]))}
          />
        </PropRow>
      )}
      <LTextField
        label={q.type === "consent" ? t("勾选框旁的文字") : t("题目")}
        inputRef={titleRef}
        multiline
        value={q.title}
        locale={locale}
        defaultLocale={form.defaultLocale}
        disabled={readOnly}
        hint={q.type === "consent" ? t("用 [文字](https://…) 的写法把文字变成链接") : undefined}
        onChange={(v) => set((it) => void (it.title = v), `title:${locale}`)}
      />
      {q.type !== "consent" && (
        <PipeInsert
          form={form}
          itemId={q.id}
          locale={locale}
          disabled={readOnly}
          text={q.title}
          inputRef={titleRef}
          onInsert={(v) => set((it) => void (it.title = v))}
          onMakeRequired={(id) => editor.update((f) => updateItem<Question>(f, id, (it) => void (it.required = true)))}
        />
      )}
      <LTextField label={t("说明（选填）")} value={q.description} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} placeholder={t("显示在题目下方的灰色小字")} onChange={(v) => set((it) => void (it.description = v), `desc:${locale}`)} />
      {!translating && (
        <>
          <SwitchField label={t("必答")} checked={q.required} disabled={readOnly} onChange={(v) => set((it) => void (it.required = v))} />
          <ShowIfSection q={q} form={form} locale={locale} disabled={readOnly} set={(fn) => set(fn)} />
          <PropRow label={t("字段名")} htmlFor={nameId}>
            <Input
              id={nameId}
              value={q.name ?? ""}
              disabled={readOnly}
              placeholder={questionLabel(form, q) || q.key}
              onChange={(e) => set((it) => void (it.name = e.target.value || undefined), "name")}
            />
          </PropRow>
          <p className="m-0 -mt-2 text-micro text-ink-3">
            {t("导出的列名、提交接口的字段名；留空用题目。内部编号 {key} 不会变，已收到的答卷不受影响。", { key: q.key })}
            {keyProblem && <span className="block text-err-fg">{t(keyProblem)}</span>}
          </p>
        </>
      )}
      {(q.type === "single" || q.type === "multiple" || q.type === "dropdown" || q.type === "image") && <ChoiceFields {...fieldProps} />}
      {(q.type === "nps" || q.type === "rating" || q.type === "scale") && <ScaleFields {...fieldProps} />}
      {q.type === "matrix" && <MatrixFields {...fieldProps} />}
      {(q.type === "text" || q.type === "textarea" || q.type === "email" || q.type === "phone" || q.type === "number") && <InputFields {...fieldProps} />}
    </div>
  );
}

function StepProps({ editor, id, onSelect }: { editor: FormEditor; id: string; onSelect: (s: Selection) => void }) {
  const form = editor.value!;
  const index = form.steps.findIndex((s) => s.id === id);
  const step = form.steps[index];
  if (!step) return <p className="m-0 text-caption text-ink-3">{t("这一步已经不在了。")}</p>;
  const { locale, translating, readOnly } = editor;
  const structural = readOnly || translating;
  const set = (fn: (d: FormDef) => void, key?: string) =>
    editor.update((f) => {
      const d = structuredClone(f);
      fn(d);
      return d;
    }, key);
  return (
    <div className="flex flex-col gap-3">
      <SectionTitle
        actions={
          <div className="flex shrink-0 items-center">
            <Button size="icon-sm" variant="ghost" aria-label={t("上移这一步")} disabled={structural || index === 0} onClick={() => editor.update((f) => moveStep(f, index, -1))}>
              <ArrowUp />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("下移这一步")} disabled={structural || index === form.steps.length - 1} onClick={() => editor.update((f) => moveStep(f, index, 1))}>
              <ArrowDown />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("删除这一步")}
              disabled={structural || form.steps.length <= 1}
              onClick={() => {
                editor.update((f) => removeStep(f, index));
                onSelect(null);
                removed(editor, t("这一步"));
              }}
            >
              <Trash2 />
            </Button>
          </div>
        }
      >
        {t("第 {n} 步", { n: index + 1 })}
      </SectionTitle>
      <LTextField label={t("步骤标题")} value={step.title} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} onChange={(v) => set((d) => void (d.steps[index]!.title = v), `step:${id}:${locale}`)} />
      <LTextField label={t("说明（选填）")} multiline value={step.description} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} onChange={(v) => set((d) => void (d.steps[index]!.description = v), `stepd:${id}:${locale}`)} />
      <p className="m-0 text-micro text-ink-3">{step.logic.length ? t("这一步结束后有 {n} 条跳转规则，在「逻辑」里改。", { n: step.logic.length }) : t("这一步结束后去下一步；按答案跳转在「逻辑」里设。")}</p>
    </div>
  );
}

function EndingProps({ editor, id, onSelect }: { editor: FormEditor; id: string; onSelect: (s: Selection) => void }) {
  const form = editor.value!;
  const index = form.endings.findIndex((e) => e.id === id);
  const ending = form.endings[index];
  if (!ending) return <p className="m-0 text-caption text-ink-3">{t("这个结束页已经不在了。")}</p>;
  const { locale, translating, readOnly } = editor;
  return (
    <div className="flex flex-col gap-3">
      <SectionTitle
        actions={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("删除这个结束页")}
            disabled={readOnly || translating || form.endings.length <= 1}
            onClick={() => {
              editor.update((f) => removeEnding(f, id));
              onSelect(null);
              removed(editor, t("结束页"));
            }}
          >
            <Trash2 />
          </Button>
        }
      >
        {index === 0 ? t("结束页（默认）") : t("结束页 {n}", { n: index + 1 })}
      </SectionTitle>
      <PageFields
        page={ending}
        kind="ending"
        form={form}
        locale={locale}
        translating={translating}
        disabled={readOnly}
        edit={(fn, key) => editor.update((f) => updateForm(f, (d) => { const e = d.endings.find((x) => x.id === id); if (e) fn(e); }), key && `end:${id}:${key}`)}
      />
    </div>
  );
}

function WelcomeProps({ editor }: { editor: FormEditor }) {
  const form = editor.value!;
  const w = form.welcome ?? createWelcome();
  const { locale, translating, readOnly } = editor;
  return (
    <div className="flex flex-col gap-3">
      <SectionTitle>{t("开始页")}</SectionTitle>
      {!translating && (
        <SwitchField label={t("显示开始页")} hint={t("填写前先看到一段介绍和「开始」按钮")} checked={!!form.welcome?.enabled} disabled={readOnly} onChange={(v) => editor.update((f) => updateForm(f, (d) => void (d.welcome = { ...(d.welcome ?? createWelcome()), enabled: v })))} />
      )}
      <PageFields
        page={w}
        kind="welcome"
        form={form}
        locale={locale}
        translating={translating}
        disabled={readOnly}
        edit={(fn, key) => editor.update((f) => updateForm(f, (d) => { d.welcome ??= createWelcome(); fn(d.welcome); }), key && `welcome:${key}`)}
      />
    </div>
  );
}

/** 表单标题与说明（第 1 步顶上；表单级） */
function FormTitleProps({ editor }: { editor: FormEditor }) {
  const form = editor.value!;
  const { locale, readOnly } = editor;
  return (
    <div className="flex flex-col gap-3" data-form-title-props>
      <SectionTitle>{t("表单标题与说明")}</SectionTitle>
      <LTextField label={t("标题")} value={form.title} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} onChange={(v) => editor.update((f) => updateForm(f, (d) => void (d.title = v)), `ftitle:${locale}`)} />
      <LTextField label={t("说明（选填）")} multiline value={form.description} locale={locale} defaultLocale={form.defaultLocale} disabled={readOnly} placeholder={t("显示在标题下面，例如大约要几分钟、回答怎么用")} onChange={(v) => editor.update((f) => updateForm(f, (d) => void (d.description = v)), `fdesc:${locale}`)} />
      <p className="m-0 text-micro text-ink-3">{t("标题显示在第 1 步顶上，之后每一步顶上小字显示。这里改的不影响表单在列表里的名字。")}</p>
    </div>
  );
}
