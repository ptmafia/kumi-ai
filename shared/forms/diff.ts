/**
 * 两份表单差异的文字摘要（AI 编辑层 module_edit 的返回、发布确认卡、版本对比）：aiEdit.ts 的 diffForms 每条是固定模板 + 占位值，
 * 模板登记在 officialModules 词表里，这里按界面语言翻好、填上占位值，一条一行（「新增题目「…」」「修改结束页「…」」「新增语言 en-US」）。
 */
import { diffForms } from './aiEdit.ts';
import type { FormDef } from './form.ts';
import { translate, type Locale } from '../i18n/index.ts';

export function formDiffSummary(before: FormDef, after: FormDef, locale: Locale = 'zh'): string[] {
    return diffForms(before, after).map(c => translate(locale, c.text, c.vars));
}
