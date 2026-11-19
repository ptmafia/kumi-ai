import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import type { Condition, Question } from '../shared/forms/form.ts';
import { resolveNext } from '../shared/forms/form.ts';
import { computePath } from '../shared/forms/lint.ts';
import { form, q, rule, step } from './helpers/form-fixtures.ts';

const C = (questionId: string, op: Condition['op'], value?: Condition['value']): Condition => ({ questionId, op, value });
const shownIf = (x: Question, ...conditions: Condition[]): Question => ({ ...x, showIf: { match: 'all', conditions } }) as Question;

// 和用户的 Hunter Insights 问卷同一种结构：一步里只有一道带显示条件的题。
const f = () => form([
    step('s1', [q.single('m', ['a', 'b'])]),
    step('s2', [shownIf(q.text('only_b'), C('q_m', 'eq', 'b'))]),
    step('s3', [shownIf(q.text('only_b2'), C('q_m', 'eq', 'b'))]),
    step('s4', [q.text('all')])
]);

describe('steps whose questions are all hidden are skipped', () => {
    it('passes through consecutive blank steps', () => {
        expect(resolveNext(f(), 0, { m: 'a' })).toEqual({ kind: 'step', index: 3 });
        expect(resolveNext(f(), 0, { m: 'b' })).toEqual({ kind: 'step', index: 1 });
        expect(computePath(f(), { m: 'a' }).stepIds).toEqual(['s1', 's4']);
        expect(computePath(f(), { m: 'b' }).stepIds).toEqual(['s1', 's2', 's3', 's4']);
    });

    it('follows the skipped step’s own rules, and goes to the ending if everything after is blank', () => {
        const g = f();
        g.steps[1]!.logic = [rule('e1', [C('q_m', 'eq', 'a')])];
        expect(resolveNext(g, 0, { m: 'a' })).toEqual({ kind: 'ending', id: 'e1' });
        const h = form([step('s1', [q.single('m', ['a', 'b'])]), step('s2', [shownIf(q.text('x'), C('q_m', 'eq', 'b'))])]);
        expect(resolveNext(h, 0, { m: 'a' })).toEqual({ kind: 'ending', id: 'e1' });
    });

    it('keeps notes and empty steps, and does not loop on a (legacy) backward rule', () => {
        const g = form([
            step('s1', [q.single('m', ['a', 'b'])]),
            step('s2', [{ kind: 'note', id: 'n1', content: { 'zh-CN': 'hi' } }, shownIf(q.text('x'), C('q_m', 'eq', 'b'))]),
            step('s3', [])
        ]);
        expect(resolveNext(g, 0, { m: 'a' })).toEqual({ kind: 'step', index: 1 });
        expect(resolveNext(g, 1, { m: 'a' })).toEqual({ kind: 'step', index: 2 });
        const loop = f();
        loop.steps[1]!.logic = [rule('s1', [C('q_m', 'eq', 'a')])];
        expect(resolveNext(loop, 0, { m: 'a' })).toEqual({ kind: 'step', index: 0 });
    });
});
