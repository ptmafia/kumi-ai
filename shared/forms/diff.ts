/**
 * 两份表单差异的文字摘要（AI 编辑层 module_edit 的返回、发布确认卡、版本对比）：按 aiEdit.ts 的 diffForms 逐条把占位值填进去，
 * 一条一行（「新增题目「…」」「修改结束页「…」」「新增语言 en-US」）。界面要按界面语言显示时用 diffForms 的 text + vars 过 t()。
 */
import { diffForms } from './aiEdit.ts';
import type { FormDef } from './form.ts';

export function formDiffSummary(before: FormDef, after: FormDef): string[] {
    return diffForms(before, after).map(c => c.text.replace(/\{(\w+)\}/g, (m, k: string) => (c.vars && k in c.vars ? String(c.vars[k]) : m)));
}
