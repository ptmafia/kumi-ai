/**
 * 表单编辑器的纯函数（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「编辑器」、静态稿 03；tests/forms-ui.test.ts）：
 *   questionTree        左栏题目树：按步骤分组、步骤上写跳转规则数、题号与题型；开始页、结束页单列
 *   addQuestion         加一道题：字段名（key）不和已有的撞，插在选中项后面
 *   missingTranslations 语言页：每种已启用的非默认语言还缺几段译文
 * 题型名、选择编辑语言的显示文字也在这里。
 */
import { allQuestions, collectTexts, createQuestion, nextKey, pageTexts, ptx, type FormDef, type LText, type Locale, type QuestionType } from "../../../shared/forms/form.ts";
import { pipeNumbered } from "../../../shared/forms/piping.ts";
import { t } from "@/lib/i18n";
import { insertItem } from "./editor/ops.ts";

/** 题型（编辑器里的分组与名字，照 survey-form 的题型面板） */
export const QUESTION_TYPES: { type: QuestionType; group: "choice" | "score" | "input" }[] = [
  { type: "single", group: "choice" },
  { type: "multiple", group: "choice" },
  { type: "dropdown", group: "choice" },
  { type: "image", group: "choice" },
  { type: "nps", group: "score" },
  { type: "rating", group: "score" },
  { type: "scale", group: "score" },
  { type: "matrix", group: "score" },
  { type: "text", group: "input" },
  { type: "textarea", group: "input" },
  { type: "email", group: "input" },
  { type: "phone", group: "input" },
  { type: "number", group: "input" },
  { type: "date", group: "input" },
  { type: "consent", group: "input" },
];

const TYPE_LABEL: Record<QuestionType, () => string> = {
  single: () => t("form-type::单选"),
  multiple: () => t("form-type::多选"),
  dropdown: () => t("form-type::下拉"),
  image: () => t("form-type::图片选择"),
  nps: () => t("form-type::NPS"),
  rating: () => t("form-type::评分"),
  scale: () => t("form-type::量表"),
  matrix: () => t("form-type::矩阵"),
  text: () => t("form-type::单行文本"),
  textarea: () => t("form-type::多行文本"),
  email: () => t("form-type::邮箱"),
  phone: () => t("form-type::电话"),
  number: () => t("form-type::数字"),
  date: () => t("form-type::日期"),
  consent: () => t("form-type::同意条款"),
};
export const typeLabel = (type: QuestionType): string => TYPE_LABEL[type]();

export const TYPE_GROUP_LABEL: Record<"choice" | "score" | "input", () => string> = {
  choice: () => t("form-type-group::选择"),
  score: () => t("form-type-group::打分"),
  input: () => t("form-type-group::填写"),
};

/** 换题型时可选的：同一族之间（选项类 ↔ 选项类、打分类 ↔ 打分类、填写类 ↔ 填写类） */
export function convertibleTypes(type: QuestionType): QuestionType[] {
  const group = QUESTION_TYPES.find((x) => x.type === type)?.group;
  return QUESTION_TYPES.filter((x) => x.group === group).map((x) => x.type);
}

/** 一段多语言文字在编辑语言下显示什么（缺译文回退默认语言） */
/** 编辑器里显示一段文字（编辑语言，缺译文用默认语言）：题干里引用别的题时显示成「〔第 2 题的答案〕」，不露 {{a:…}} 原文（照 survey-form useLText） */
export const show = (text: LText | undefined, locale: Locale, form: FormDef): string => pipeNumbered(form, ptx(text, locale, form.defaultLocale));

export type TreeItem = { kind: "question" | "note"; id: string; number: number | null; title: string; type: QuestionType | null };
export type TreeStep = { id: string; index: number; title: string; logicCount: number; items: TreeItem[] };
export type QuestionTree = {
  /** 表单标题（编辑语言） */
  title: string;
  welcome: { enabled: boolean; title: string } | null;
  steps: TreeStep[];
  /** incoming：有几条跳转规则跳到这个结束页 */
  endings: { id: string; title: string; incoming: number }[];
  questionCount: number;
};

export function questionTree(form: FormDef, locale: Locale): QuestionTree {
  let n = 0;
  const steps: TreeStep[] = form.steps.map((s, index) => ({
    id: s.id,
    index,
    title: show(s.title, locale, form),
    logicCount: s.logic.length,
    items: s.items.map((it) =>
      it.kind === "note"
        ? { kind: "note" as const, id: it.id, number: null, title: show(it.content, locale, form), type: null }
        : { kind: "question" as const, id: it.id, number: ++n, title: show(it.title, locale, form), type: it.type },
    ),
  }));
  const incoming = new Map<string, number>();
  for (const s of form.steps) for (const r of s.logic) incoming.set(r.goTo, (incoming.get(r.goTo) ?? 0) + 1);
  // 开始 / 结束页设过文字列表时显示第一段（填写端也是显示它，不再显示 title）
  const pageTitle = (p: Parameters<typeof pageTexts>[0]) => show(pageTexts(p)[0]?.text, locale, form);
  return {
    title: show(form.title, locale, form),
    welcome: form.welcome ? { enabled: form.welcome.enabled, title: pageTitle(form.welcome) } : null,
    steps,
    endings: form.endings.map((e) => ({ id: e.id, title: pageTitle(e), incoming: incoming.get(e.id) ?? 0 })),
    questionCount: n,
  };
}

/** 加一道题（字段名 q1、q2… 不撞），默认插在第 stepIndex 步 afterId 之后；返回新表单与新题 id */
export function addQuestion(form: FormDef, type: QuestionType, at: { stepIndex: number; afterId?: string | null }): { form: FormDef; id: string } {
  const q = createQuestion(type, nextKey(form));
  return { form: insertItem(form, at.stepIndex, at.afterId ?? null, q), id: q.id };
}

export type TranslationRow = { locale: Locale; total: number; done: number; missing: number };

/** 每种已启用的非默认语言：一共几段文字、译了几段、缺几段（翻译进度与「AI 补译」） */
export function missingTranslations(form: FormDef): TranslationRow[] {
  const texts = collectTexts(form);
  return form.locales
    .filter((l) => l !== form.defaultLocale)
    .map((locale) => {
      const done = texts.filter((x) => !!x.text[locale]).length;
      return { locale, total: texts.length, done, missing: texts.length - done };
    });
}

/** 新加的题选在哪里插：选中的是题 / 说明就插在它后面，选中的是步骤就插到那一步末尾，否则插到最后一步 */
export function insertPoint(form: FormDef, selected: { kind: string; id: string } | null): { stepIndex: number; afterId: string | null } {
  if (selected?.kind === "step") {
    const i = form.steps.findIndex((s) => s.id === selected.id);
    if (i >= 0) return { stepIndex: i, afterId: null };
  }
  if (selected && (selected.kind === "question" || selected.kind === "note")) {
    const i = form.steps.findIndex((s) => s.items.some((it) => it.id === selected.id));
    if (i >= 0) return { stepIndex: i, afterId: selected.id };
  }
  return { stepIndex: Math.max(0, form.steps.length - 1), afterId: null };
}

export const questionCount = (form: FormDef): number => allQuestions(form).length;
