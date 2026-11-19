/**
 * 表单草稿上的结构操作（照 survey-form web/src/editor/ops.ts）：一律不改传入的表单，返回改好的新表单（编辑器的撤销栈存的是整份快照）。
 * 删题 / 删步骤 / 删结束页时，引用它们的跳转规则一起清掉，免得条件悄悄指向不存在的东西。
 */
import {
  allQuestions,
  createEnding,
  createStep,
  createQuestion,
  hasOptions,
  isMultiChoice,
  KEY_PATTERN,
  newId,
  nextKey,
  type ChoiceOption,
  type Condition,
  type ConditionOp,
  type FormDef,
  type LText,
  type Question,
  type QuestionType,
  type StepItem,
  slugify,
  uniqueValue,
} from "../../../../shared/forms/form.ts";
import { msg } from "../../../../shared/i18n/index.ts";

const edit = (f: FormDef, fn: (d: FormDef) => void): FormDef => {
  const d = structuredClone(f);
  fn(d);
  return d;
};

export function findItem(d: FormDef, id: string): { stepIndex: number; index: number; item: StepItem } | null {
  for (let si = 0; si < d.steps.length; si++) {
    const idx = d.steps[si]!.items.findIndex((i) => i.id === id);
    if (idx >= 0) return { stepIndex: si, index: idx, item: d.steps[si]!.items[idx]! };
  }
  return null;
}

/** 在第 stepIndex 步 afterId 之后插入（afterId 为空或找不到就插到末尾） */
export function insertItem(f: FormDef, stepIndex: number, afterId: string | null, item: StepItem): FormDef {
  return edit(f, (d) => {
    const step = d.steps[stepIndex] ?? d.steps[d.steps.length - 1];
    if (!step) return;
    const at = afterId ? step.items.findIndex((i) => i.id === afterId) : -1;
    if (at >= 0) step.items.splice(at + 1, 0, item);
    else step.items.push(item);
  });
}

/** 上移 / 下移；到了步骤边界就移到相邻步骤里 */
export function moveItem(f: FormDef, id: string, dir: -1 | 1): FormDef {
  return edit(f, (d) => {
    const hit = findItem(d, id);
    if (!hit) return;
    const items = d.steps[hit.stepIndex]!.items;
    const to = hit.index + dir;
    if (to >= 0 && to < items.length) {
      [items[hit.index], items[to]] = [items[to]!, items[hit.index]!];
      return;
    }
    const other = d.steps[hit.stepIndex + dir];
    if (!other) return;
    items.splice(hit.index, 1);
    if (dir < 0) other.items.push(hit.item);
    else other.items.unshift(hit.item);
  });
}

/** 能不能再往这个方向移 */
export function canMove(f: FormDef, id: string, dir: -1 | 1): boolean {
  const hit = findItem(f, id);
  if (!hit) return false;
  const to = hit.index + dir;
  return (to >= 0 && to < f.steps[hit.stepIndex]!.items.length) || !!f.steps[hit.stepIndex + dir];
}

function dropRefs(d: FormDef, questionId: string): void {
  for (const s of d.steps) {
    for (const r of s.logic) r.conditions = r.conditions.filter((c) => c.questionId !== questionId);
    s.logic = s.logic.filter((r) => r.conditions.length > 0);
    // 显示条件里引用它的条件一起去掉，一条不剩就去掉整个显示条件（照 survey-form repairAfterChange）
    for (const it of s.items) {
      if (it.kind !== "question" || !it.showIf) continue;
      it.showIf.conditions = it.showIf.conditions.filter((c) => c.questionId !== questionId);
      if (!it.showIf.conditions.length) it.showIf = null;
    }
  }
  d.events = d.events.filter((e) => e.condition?.questionId !== questionId);
}

/** 「否则去」指向被删掉的步骤 / 结束页时回到默认去处（下一步） */
function dropFallback(d: FormDef, targetId: string): void {
  for (const s of d.steps) if (s.fallback === targetId) delete s.fallback;
}

export function removeItem(f: FormDef, id: string): FormDef {
  return edit(f, (d) => {
    const hit = findItem(d, id);
    if (!hit) return;
    d.steps[hit.stepIndex]!.items.splice(hit.index, 1);
    dropRefs(d, id);
  });
}

/** 复制一题 / 一段说明：新 id、新字段名，插在原来那项后面 */
export function duplicateItem(f: FormDef, id: string): { form: FormDef; id: string | null } {
  const hit = findItem(f, id);
  if (!hit) return { form: f, id: null };
  const copy = structuredClone(hit.item);
  copy.id = newId(copy.kind === "note" ? "n" : "q");
  if (copy.kind === "question") {
    copy.key = nextKey(f, `${copy.key.replace(/_?\d+$/, "") || "q"}_`);
    if ("options" in copy) copy.options = copy.options.map((o) => ({ ...o, id: newId("o") }));
    if (copy.type === "matrix") {
      copy.rows = copy.rows.map((r) => ({ ...r, id: newId("r") }));
      copy.columns = copy.columns.map((c) => ({ ...c, id: newId("c") }));
    }
  }
  return { form: insertItem(f, hit.stepIndex, id, copy), id: copy.id };
}

function conditionsOf(d: FormDef, questionId: string): Condition[] {
  const out: Condition[] = [];
  for (const s of d.steps) {
    for (const r of s.logic) for (const c of r.conditions) if (c.questionId === questionId) out.push(c);
    for (const it of s.items) if (it.kind === "question") for (const c of it.showIf?.conditions ?? []) if (c.questionId === questionId) out.push(c);
  }
  for (const e of d.events) if (e.condition?.questionId === questionId) out.push(e.condition);
  return out;
}

const SINGLE_TO_MULTI: Partial<Record<ConditionOp, ConditionOp>> = { eq: "includes", neq: "excludes" };
const MULTI_TO_SINGLE: Partial<Record<ConditionOp, ConditionOp>> = { includes: "eq", excludes: "neq" };

/** 换题型：同族保留标题 / 选项 / 文字，其余用新题型的默认内容；key 不变 */
export function convertQuestion(f: FormDef, id: string, type: QuestionType): FormDef {
  return edit(f, (d) => {
    const hit = findItem(d, id);
    if (!hit || hit.item.kind !== "question") return;
    const old = hit.item;
    const fresh = createQuestion(type, old.key);
    const next = { ...fresh, id: old.id, key: old.key, title: old.title, description: old.description, required: old.required } as Question;
    if (old.name) next.name = old.name;
    if (old.userTags?.length) next.userTags = old.userTags;
    if ("options" in old && "options" in next) next.options = next.type === "image" ? old.options.filter((o) => !o.isOther) : old.options;
    if ("placeholder" in old && "placeholder" in next) next.placeholder = old.placeholder;
    if ("lowLabel" in old && "lowLabel" in next) {
      next.lowLabel = old.lowLabel;
      next.highLabel = old.highLabel;
    }
    d.steps[hit.stepIndex]!.items[hit.index] = next;
    if (hasOptions(old) && hasOptions(next) && isMultiChoice(old) !== isMultiChoice(next)) {
      const map = isMultiChoice(next) ? SINGLE_TO_MULTI : MULTI_TO_SINGLE;
      for (const c of conditionsOf(d, id)) c.op = map[c.op] ?? c.op;
    }
  });
}

export function addStep(f: FormDef, afterIndex: number): { form: FormDef; id: string } {
  const step = createStep(f.steps.length + 1);
  return { form: edit(f, (d) => d.steps.splice(afterIndex + 1, 0, step)), id: step.id };
}

export function removeStep(f: FormDef, index: number): FormDef {
  const step = f.steps[index];
  if (!step || f.steps.length <= 1) return f;
  return edit(f, (d) => {
    for (const it of step.items) dropRefs(d, it.id);
    d.steps.splice(index, 1);
    for (const s of d.steps) s.logic = s.logic.filter((r) => r.goTo !== step.id);
    dropFallback(d, step.id);
    d.events = d.events.filter((e) => e.stepId !== step.id);
  });
}

export function moveStep(f: FormDef, index: number, dir: -1 | 1): FormDef {
  const to = index + dir;
  if (to < 0 || to >= f.steps.length) return f;
  return edit(f, (d) => {
    [d.steps[index], d.steps[to]] = [d.steps[to]!, d.steps[index]!];
  });
}

export function addEnding(f: FormDef): { form: FormDef; id: string } {
  const e = createEnding();
  return { form: edit(f, (d) => d.endings.push(e)), id: e.id };
}

export function removeEnding(f: FormDef, id: string): FormDef {
  if (f.endings.length <= 1) return f;
  return edit(f, (d) => {
    d.endings = d.endings.filter((e) => e.id !== id);
    for (const s of d.steps) s.logic = s.logic.filter((r) => r.goTo !== id);
    dropFallback(d, id);
  });
}

/** 改一项（题 / 说明）：fn 就地改副本 */
export function updateItem<T extends StepItem>(f: FormDef, id: string, fn: (it: T) => void): FormDef {
  return edit(f, (d) => {
    const hit = findItem(d, id);
    if (hit) fn(hit.item as T);
  });
}

/** 改表单的任意部分（标题、外观、语言……）：fn 就地改副本 */
export const updateForm = (f: FormDef, fn: (d: FormDef) => void): FormDef => edit(f, fn);

/** 改一段多语言文字的某个语言；清空时删掉这门语言（缺译文按默认语言回退） */
export function setText(text: LText | undefined, locale: string, value: string): LText {
  const next = { ...(text ?? {}) } as Record<string, string>;
  if (value) next[locale] = value;
  else delete next[locale];
  return next as LText;
}

/** 选项值：选项改值时，引用旧值的条件跟着改 */
export function renameOptionValue(d: FormDef, questionId: string, from: string, to: string): void {
  if (from === to) return;
  for (const c of conditionsOf(d, questionId)) if (c.value === from) c.value = to;
}

/** 选项值的生成规则和 AI 新建、AI 改动共用一份（shared/forms/form.ts，照 survey-form 1.16） */
export { slugify, uniqueValue };

export function newOption(existing: ChoiceOption[], label: LText): ChoiceOption {
  return { id: newId("o"), value: uniqueValue(existing.map((o) => o.value), `option_${existing.length + 1}`), label };
}

/** 字段名（key）校验：返回中文原文（调用方过 t()），通过返回 null */
export function keyError(d: FormDef, id: string, key: string): string | null {
  if (!KEY_PATTERN.test(key)) return msg("只能用小写字母、数字和下划线，以字母开头，最多 40 个字符");
  if (allQuestions(d).some((x) => x.q.id !== id && x.q.key === key)) return msg("和别的题重名了");
  return null;
}
