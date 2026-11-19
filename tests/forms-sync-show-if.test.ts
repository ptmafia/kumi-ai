/**
 * 题目的显示条件：显示判断、提交时去掉隐藏题的答案、发布检查、逻辑修复。
 * 用 TIDEWE 调研的结构做例子：分流题后面同一页放几个版本，只显示对应的那一版。
 */
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import { isShown, type DisplayCondition, type FormDef, type Question } from '../shared/forms/form.ts';
import { lintForm, repairLogic, resolveAnswers } from '../shared/forms/lint.ts';
import { form, q, step } from './helpers/form-fixtures.ts';

const when = (questionId: string, value: string): DisplayCondition => ({ match: 'all', conditions: [{ questionId, op: 'eq', value }] });
const req = <Qt extends Question>(x: Qt): Qt => ({ ...x, required: true });

function tidewe(): FormDef {
    const type = req(q.single('type', ['leisure', 'heritage']));
    const focusA = req({ ...q.multiple('focus_a', ['safety', 'comfort']), showIf: when(type.id, 'leisure') } as Question);
    const focusB = req({ ...q.multiple('focus_b', ['family', 'kits']), showIf: when(type.id, 'heritage') } as Question);
    const bought = req(q.single('bought', ['yes', 'no']));
    const whyBuy = req({ ...q.single('why_buy', ['value', 'durable']), showIf: when(bought.id, 'yes') } as Question);
    const whyNot = req({ ...q.single('why_not', ['price', 'quality']), showIf: when(bought.id, 'no') } as Question);
    return form([step('s1', [type, focusA, focusB]), step('s2', [bought, whyBuy, whyNot])]);
}

const item = (f: FormDef, key: string) => f.steps.flatMap(s => s.items).find(i => i.kind === 'question' && i.key === key)!;

describe('isShown', () => {
    const f = tidewe();
    it('没有显示条件的题总是显示', () => {
        expect(isShown(f, item(f, 'type'), {})).toBe(true);
    });
    it('条件不满足（含还没作答）时不显示', () => {
        expect(isShown(f, item(f, 'focus_a'), {})).toBe(false);
        expect(isShown(f, item(f, 'focus_a'), { type: 'heritage' })).toBe(false);
    });
    it('满足时显示；any / all 都按规则', () => {
        expect(isShown(f, item(f, 'focus_a'), { type: 'leisure' })).toBe(true);
        const any = { ...item(f, 'focus_a'), showIf: { match: 'any', conditions: [...when(item(f, 'type').id, 'heritage').conditions, ...when(item(f, 'type').id, 'leisure').conditions] } } as Question;
        expect(isShown(f, any, { type: 'leisure' })).toBe(true);
        const all = { ...any, showIf: { ...any.showIf!, match: 'all' } } as Question;
        expect(isShown(f, all, { type: 'leisure' })).toBe(false);
    });
});

describe('提交时只留显示的题的答案', () => {
    const f = tidewe();
    it('切换分流答案后，另一版本填过的答案不提交', () => {
        const { answers } = resolveAnswers(f, { type: 'heritage', focus_a: ['safety'], focus_b: ['kits'], bought: 'no', why_buy: 'value', why_not: 'price' });
        expect(answers).toEqual({ type: 'heritage', focus_b: ['kits'], bought: 'no', why_not: 'price' });
    });
    it('连锁：被隐藏的题作条件时，依赖它的题也隐藏', () => {
        const g = tidewe();
        const whyBuy = item(g, 'why_buy') as Question;
        // why_buy 只在 focus_a 选了 safety 时才显示（focus_a 自己又只给 leisure 看）
        whyBuy.showIf = { match: 'all', conditions: [{ questionId: item(g, 'focus_a').id, op: 'includes', value: 'safety' }] };
        const { answers } = resolveAnswers(g, { type: 'heritage', focus_a: ['safety'], focus_b: ['kits'], bought: 'yes', why_buy: 'value' });
        expect(answers).not.toHaveProperty('focus_a');
        expect(answers).not.toHaveProperty('why_buy');
    });
});

describe('发布检查与修复', () => {
    it('结构正确时没有报错', () => {
        expect(lintForm(tidewe()).filter(i => i.code.startsWith('SHOW_IF'))).toEqual([]);
    });
    it('引用自己或后面的题 → SHOW_IF_QUESTION_LATER；修复时去掉', () => {
        const f = tidewe();
        const typeQ = item(f, 'type') as Question;
        typeQ.showIf = when(item(f, 'bought').id, 'yes');
        expect(lintForm(f).map(i => i.code)).toContain('SHOW_IF_QUESTION_LATER');
        const fixed = repairLogic(f).form;
        expect(item(fixed, 'type')).not.toHaveProperty('showIf');
        // 其他题的显示条件不受影响
        expect((item(fixed, 'focus_a') as Question).showIf?.conditions).toHaveLength(1);
    });
    it('引用的选项被删了 → SHOW_IF_CONDITION_INVALID', () => {
        const f = tidewe();
        (item(f, 'focus_a') as Question).showIf = when(item(f, 'type').id, 'gone');
        expect(lintForm(f).map(i => i.code)).toContain('SHOW_IF_CONDITION_INVALID');
    });
    it('引用的题被删了 → SHOW_IF_QUESTION_MISSING', () => {
        const f = tidewe();
        (item(f, 'focus_a') as Question).showIf = when('q_nope', 'x');
        expect(lintForm(f).map(i => i.code)).toContain('SHOW_IF_QUESTION_MISSING');
    });
});

// Kumi 编辑器（src/features/forms/editor/ops.ts、model.ts）：删题时显示条件里引用它的条件一起去掉；左栏不露 {{a:…}} 原文
import { removeItem } from '../src/features/forms/editor/ops.ts';
import { show } from '../src/features/forms/model.ts';
describe('Kumi 编辑器：显示条件与引用', () => {
    it('删掉被显示条件引用的题：条件去掉，一条不剩就去掉整个显示条件', () => {
        const a = q.single('a');
        const b = q.text('b', { showIf: { match: 'all', conditions: [{ questionId: 'q_a', op: 'eq', value: 'a' }] } });
        const out = removeItem(form([step('s1', [a, b])]), 'q_a');
        expect((out.steps[0]!.items[0] as Question).showIf).toBeNull();
    });
    it('左栏、下拉里显示题干时引用显示成「〔第 n 题的答案〕」', () => {
        const a = q.single('a', ['x'], { required: true });
        const b = q.text('b', { title: { 'zh-CN': '关于{{a:q_a}}' } });
        const f = form([step('s1', [a]), step('s2', [b])]);
        expect(show(b.title, 'zh-CN', f)).toBe('关于〔第 1 题的答案〕');
    });
});
