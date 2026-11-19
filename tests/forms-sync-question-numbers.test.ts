/**
 * 填写页上的题号：「这是你被问到的第几道题」。
 *
 * 以前数的是整份表里所有没被显示条件藏掉的题，不管填写者有没有走到那一步 ——
 * 第 1 步答完就被跳转送到第 4 步的人，自己只答了 5 道题，下一题却显示「14.」。
 * 现在只数走过的步骤（和提交时的 path 同一份口径）。
 */

import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import type { Condition, Question } from '../shared/forms/form.ts';
import { questionNumbers } from '../shared/forms/form.ts';
import { form, q, step } from './helpers/form-fixtures.ts';

const C = (questionId: string, op: Condition['op'], value?: Condition['value']): Condition => ({ questionId, op, value });
const shownIf = (x: Question, ...conditions: Condition[]): Question =>
    ({ ...x, showIf: { match: 'all', conditions } }) as Question;

/** 4 步：第 1 步 2 题，第 2 步 2 题（第二道带显示条件），第 3 步 2 题，第 4 步 2 题。 */
const f = () => form([
    step('s1', [q.single('m', ['a', 'b']), q.text('t1')]),
    step('s2', [q.text('t2'), shownIf(q.text('t3'), C('q_m', 'eq', 'b'))]),
    step('s3', [q.text('t4'), q.text('t5')]),
    step('s4', [q.text('t6'), q.text('t7')])
]);

const nums = (visited: number[], answers: Record<string, unknown>) =>
    Object.fromEntries(questionNumbers(f(), visited, answers as never));

describe('题号 = 被问到的第几道题', () => {
    it('一路走下来就是 1..n', () => {
        expect(nums([0, 1, 2, 3], { m: 'b' })).toEqual({
            q_m: 1, q_t1: 2, q_t2: 3, q_t3: 4, q_t4: 5, q_t5: 6, q_t6: 7, q_t7: 8
        });
    });

    it('被显示条件藏掉的题不占号，后面的往前补', () => {
        // t3 不显示 → t4 从 5 变 4
        expect(nums([0, 1, 2, 3], { m: 'a' })).toEqual({
            q_m: 1, q_t1: 2, q_t2: 3, q_t4: 4, q_t5: 5, q_t6: 6, q_t7: 7
        });
    });

    it('跳转跳过的步骤也不占号 —— 这条是本次修的', () => {
        // 第 1 步直接跳到第 4 步：答了 2 道，下一道是 3，不是 7
        expect(nums([0, 3], { m: 'a' })).toEqual({ q_m: 1, q_t1: 2, q_t6: 3, q_t7: 4 });
    });

    it('只排走过的步骤，没走到的那些题根本不在表里', () => {
        const out = nums([0], { m: 'a' });
        expect(out).toEqual({ q_m: 1, q_t1: 2 });
        expect(out.q_t6).toBeUndefined();
    });

    it('按走的顺序排，不是按步骤下标排', () => {
        // 真往回跳的问卷：先 s1 再 s3 再 s2
        expect(nums([0, 2, 1], { m: 'a' })).toEqual({
            q_m: 1, q_t1: 2, q_t4: 3, q_t5: 4, q_t2: 5
        });
    });

    it('下标越界不崩，直接跳过', () => {
        expect(nums([0, 99], { m: 'a' })).toEqual({ q_m: 1, q_t1: 2 });
        expect(nums([], { m: 'a' })).toEqual({});
    });
});
