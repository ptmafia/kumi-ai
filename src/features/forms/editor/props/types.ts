import type { FormDef, Locale, Question } from "../../../../../shared/forms/form.ts";

/** 各题型属性编辑器共用的参数：update 就地改这道题的副本（key 相同的连续输入在撤销栈里并成一步） */
export type QuestionFieldsProps<Q extends Question = Question> = {
  q: Q;
  form: FormDef;
  locale: Locale;
  /** 只能填译文（编辑语言不是默认语言）：结构（增删选项、排序、数值）不能改 */
  translating: boolean;
  disabled: boolean;
  update: (fn: (q: Q) => void, key?: string) => void;
  /** 改整份表单（选项值改名时条件跟着改） */
  updateForm: (fn: (d: FormDef) => void, key?: string) => void;
};
