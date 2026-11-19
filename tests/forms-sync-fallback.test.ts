import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import type { Condition } from '../shared/forms/form.ts';
import { resolveNext } from '../shared/forms/form.ts';
import { computePath, lintForm, repairLogic } from '../shared/forms/lint.ts';
import { removeStep } from '../src/features/forms/editor/ops.ts';
import { ending, form, q, rule, step } from './helpers/form-fixtures.ts';

const C = (questionId: string, op: Condition['op'], value?: Condition['value']): Condition => ({ questionId, op, value });

const f = () => {
    const x = form([
        step('s1', [q.single('a')], [rule('s3', [C('q_a', 'eq', 'a')])]),
        step('s2', [q.text('t')]),
        step('s3', [q.text('u')]),
        step('s4', [])
    ], [ending('e1'), ending('e2')]);
    x.steps[0]!.fallback = 'e2';
    x.steps[1]!.fallback = 's4';
    return x;
};

describe('Step.fallback', () => {
    it('rules first, then the fallback, then the default', () => {
        expect(resolveNext(f(), 0, { a: 'a' })).toEqual({ kind: 'step', index: 2 });
        expect(resolveNext(f(), 0, { a: 'b' })).toEqual({ kind: 'ending', id: 'e2' });
        expect(resolveNext(f(), 1, {})).toEqual({ kind: 'step', index: 3 });
        expect(computePath(f(), { a: 'b' })).toEqual({ stepIds: ['s1'], endingId: 'e2' });
    });

    it('an invalid fallback (backwards / missing) falls back to the default, is reported and repaired', () => {
        const x = f();
        x.steps[2]!.fallback = 's1';
        x.steps[3]!.fallback = 'gone';
        expect(resolveNext(x, 2, {})).toEqual({ kind: 'step', index: 3 });
        expect(resolveNext(x, 3, {})).toEqual({ kind: 'ending', id: 'e1' });
        expect(lintForm(x).filter(i => i.code === 'LOGIC_FALLBACK_INVALID').map(i => i.stepId)).toEqual(['s3', 's4']);
        const fixed = repairLogic(x);
        expect(fixed.removed).toBe(2);
        expect(fixed.form.steps.map(s => s.fallback)).toEqual(['e2', 's4', undefined, undefined]);
    });

    it('deleting the target step in the editor resets the fallback', () => {
        const prev = f();
        // Kumi：编辑器的结构操作在 src/features/forms/editor/ops.ts，删步骤时把指向它的「否则去」一起清掉
        const r = removeStep(prev, 3);
        expect(r.steps[1]!.fallback).toBeUndefined();
        expect(r.steps[0]!.fallback).toBe('e2');
    });
});
