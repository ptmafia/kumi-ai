// 照 survey-form tests/web/logicMap.test.ts（逻辑图的纯逻辑：src/features/forms/logicmap/graph.ts）。
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import type { Condition, Question } from '../shared/forms/form.ts';
import {
    applyConnection, classifyConnection, endNodeId, fallbackNext, optionTargets, parseEdgeId, qIn, qOut, reachable, removeEdge, retargetJump,
    setFallback, setOptionTarget, stepColumns, stepNodeId
} from '../src/features/forms/logicmap/graph.ts';
import { ending, form, q, rule, step } from './helpers/form-fixtures.ts';

const C = (questionId: string, op: Condition['op'], value?: Condition['value']): Condition => ({ questionId, op, value });
const mk = (x: Question): Condition => ({ questionId: x.id, op: 'answered' });

// s1: a(单选) b(矩阵)   s2: c(单选) d(文本)   s3: e(日期)   结束页 e1 e2
const base = () => form([
    step('s1', [q.single('a'), q.matrix('b')]),
    step('s2', [q.single('c'), q.text('d')]),
    step('s3', [q.date('e')])
], [ending('e1'), ending('e2')]);

describe('classifyConnection', () => {
    it('step exit → later step / ending is a jump; backwards is refused', () => {
        const f = base();
        expect(classifyConnection(f, { source: stepNodeId('s1'), sourceHandle: 'out', target: stepNodeId('s3'), targetHandle: 'in' }))
            .toEqual({ kind: 'jump', stepIndex: 0, goTo: 's3', questionId: null });
        expect(classifyConnection(f, { source: stepNodeId('s2'), sourceHandle: 'out', target: endNodeId('e2'), targetHandle: 'in' }).kind).toBe('jump');
        expect(classifyConnection(f, { source: stepNodeId('s2'), sourceHandle: 'out', target: stepNodeId('s1'), targetHandle: 'in' }))
            .toEqual({ kind: 'invalid', reason: 'jump_backward' });
        expect(classifyConnection(f, { source: stepNodeId('s2'), sourceHandle: 'out', target: stepNodeId('s2'), targetHandle: 'in' }))
            .toEqual({ kind: 'invalid', reason: 'jump_backward' });
    });

    it('question exit → step is a jump conditioned on that question', () => {
        const f = base();
        expect(classifyConnection(f, { source: stepNodeId('s2'), sourceHandle: qOut('q_c'), target: endNodeId('e1'), targetHandle: 'in' }))
            .toEqual({ kind: 'jump', stepIndex: 1, goTo: 'e1', questionId: 'q_c' });
    });

    it('question → later question is a display condition; earlier or unusable types are refused', () => {
        const f = base();
        expect(classifyConnection(f, { source: stepNodeId('s1'), sourceHandle: qOut('q_a'), target: stepNodeId('s2'), targetHandle: qIn('q_d') }))
            .toEqual({ kind: 'showIf', sourceId: 'q_a', targetId: 'q_d' });
        expect(classifyConnection(f, { source: stepNodeId('s2'), sourceHandle: qOut('q_c'), target: stepNodeId('s1'), targetHandle: qIn('q_a') }))
            .toEqual({ kind: 'invalid', reason: 'show_backward' });
        expect(classifyConnection(f, { source: stepNodeId('s1'), sourceHandle: qOut('q_b'), target: stepNodeId('s2'), targetHandle: qIn('q_c') }))
            .toEqual({ kind: 'invalid', reason: 'not_condition' });
        expect(classifyConnection(f, { source: stepNodeId('s1'), sourceHandle: 'out', target: stepNodeId('s2'), targetHandle: qIn('q_c') }))
            .toEqual({ kind: 'invalid', reason: 'unsupported' });
    });

    it('a step with no usable question before it gets an "always go to" instead of a rule', () => {
        const f = form([step('s1', [q.date('x')]), step('s2', [q.text('y')])]);
        const intent = classifyConnection(f, { source: stepNodeId('s1'), sourceHandle: 'out', target: endNodeId('e1'), targetHandle: 'in' });
        expect(intent).toEqual({ kind: 'fallback', stepIndex: 0, goTo: 'e1' });
        expect(applyConnection(f, intent, mk)).toBe('d:s1');
        expect(f.steps[0]!.fallback).toBe('e1');
        expect(f.steps[0]!.logic).toEqual([]);
    });
});

describe('applyConnection / removeEdge / retargetJump', () => {
    it('adds a rule using the nearest usable question, and removes it again', () => {
        const f = base();
        const id = applyConnection(f, { kind: 'jump', stepIndex: 2, goTo: 'e2', questionId: null }, mk)!;
        // 第 3 步只有日期题，往前找到第 2 步的文本题 d
        expect(f.steps[2]!.logic).toHaveLength(1);
        expect(f.steps[2]!.logic[0]!.conditions[0]!.questionId).toBe('q_d');
        expect(parseEdgeId(id)).toEqual({ kind: 'jump', ruleId: f.steps[2]!.logic[0]!.id });
        expect(removeEdge(f, id)).toBe(true);
        expect(f.steps[2]!.logic).toHaveLength(0);
    });

    it('appends display conditions and drops showIf when the last one is removed', () => {
        const f = base();
        const a = applyConnection(f, { kind: 'showIf', sourceId: 'q_a', targetId: 'q_d' }, mk)!;
        const b = applyConnection(f, { kind: 'showIf', sourceId: 'q_c', targetId: 'q_d' }, mk)!;
        const d = f.steps[1]!.items[1] as Question;
        expect(d.showIf!.conditions.map(c => c.questionId)).toEqual(['q_a', 'q_c']);
        expect(parseEdgeId(b)).toEqual({ kind: 'showIf', questionId: 'q_d', index: 1 });
        removeEdge(f, b);
        removeEdge(f, a);
        expect(d.showIf).toBeNull();
    });

    it('retargets forward only', () => {
        const f = form([step('s1', [q.single('a')], [rule('s2', [C('q_a', 'eq', 'a')])]), step('s2', [q.text('t')]), step('s3', [])]);
        expect(retargetJump(f, 'r_s2', stepNodeId('s3'))).toBe(true);
        expect(f.steps[0]!.logic[0]!.goTo).toBe('s3');
        expect(retargetJump(f, 'r_s2', stepNodeId('s1'))).toBe(false);
        expect(f.steps[0]!.logic[0]!.goTo).toBe('s3');
    });
});

describe('reachable', () => {
    it('follows rules and the default route; a step only skipped over stays reachable via the default', () => {
        const f = form([
            step('s1', [q.single('a')], [rule('e2', [C('q_a', 'eq', 'a')])]),
            step('s2', [q.text('t')], [rule('e1', [C('q_t', 'answered')])]),
        ], [ending('e1'), ending('e2'), ending('e3')]);
        const r = reachable(f);
        expect([...r].sort()).toEqual(['e1', 'e2', 's1', 's2']);
        expect(r.has('e3')).toBe(false);
    });
});

describe('branch layout (TIDEWE 结构：分支 → 汇合)', () => {
    // a 分叉到 b1 / b2，b1 答完跳 c，b2 默认到 c；c 分叉到 d1 / d2，d1 答完跳 z
    const req = (x: Question) => ({ ...x, required: true }) as Question;
    const f = form([
        step('a', [req(q.single('m'))], [rule('b2', [C('q_m', 'neq', 'a')], 'all', 'r1')]),
        step('b1', [req(q.single('x'))], [rule('c', [C('q_x', 'answered')], 'all', 'r2')]),
        step('b2', [req(q.single('y'))]),
        step('c', [req(q.single('p'))], [rule('d2', [C('q_p', 'eq', 'b')], 'all', 'r3')]),
        step('d1', [req(q.single('u'))], [rule('z', [C('q_u', 'answered')], 'all', 'r4')]),
        step('d2', [q.text('v')]),
        step('z', [q.textarea('w')])
    ]);

    it('a rule everyone matches (required question in this step answered) hides the fallback', () => {
        expect(fallbackNext(f, 1)).toBeNull();
        expect(fallbackNext(f, 4)).toBeNull();
        expect(fallbackNext(f, 0)).toBe('b1');
        expect(fallbackNext(f, 2)).toBe('c');
    });

    it('optional questions do not count as always answered', () => {
        const g = form([step('a', [q.single('m')], [rule('b', [C('q_m', 'answered')], 'all', 'r')]), step('a2', []), step('b', [])]);
        expect(fallbackNext(g, 0)).toBe('a2');
    });

    it('branches share a column, the merge page sits to their right', () => {
        const c = stepColumns(f);
        expect([c.get('a'), c.get('b1'), c.get('b2'), c.get('c'), c.get('d1'), c.get('d2'), c.get('z')]).toEqual([0, 1, 1, 2, 3, 3, 4]);
    });
});

describe('fallback ("otherwise go to" / "always go to")', () => {
    const f3 = () => form([step('s1', [q.single('a')], [rule('s3', [C('q_a', 'eq', 'a')])]), step('s2', []), step('s3', [])], [ending('e1'), ending('e2')]);

    it('setFallback accepts later steps / endings, refuses backwards, and stores nothing for the default', () => {
        const f = f3();
        expect(setFallback(f, 's1', 'e2')).toBe(true);
        expect(f.steps[0]!.fallback).toBe('e2');
        expect(fallbackNext(f, 0)).toBe('e2');
        expect(setFallback(f, 's2', 's1')).toBe(false);
        expect(setFallback(f, 's1', 's2')).toBe(true); // 等于默认去处：不存
        expect(f.steps[0]!.fallback).toBeUndefined();
    });

    it('the fallback edge can be reset with Delete, and reachability follows it', () => {
        const f = f3();
        setFallback(f, 's1', 'e2');
        expect(reachable(f).has('s2')).toBe(false);
        expect(parseEdgeId('d:s1')).toEqual({ kind: 'fallback', stepId: 's1' });
        expect(removeEdge(f, 'd:s1')).toBe(true);
        expect(reachable(f).has('s2')).toBe(true);
    });
});

describe('option branching', () => {
    it('one simple rule per option; changing and clearing keeps other rules intact', () => {
        const f = form([
            step('s1', [q.single('a'), q.multiple('m')], [rule('e1', [C('q_a', 'eq', 'a'), C('q_m', 'includes', 'b')], 'all', 'keep')]),
            step('s2', []), step('s3', [])
        ], [ending('e1'), ending('e2')]);
        expect(setOptionTarget(f, 'q_a', 'b', 's3')).toBe(true);
        expect(setOptionTarget(f, 'q_a', 'c', 'e2')).toBe(true);
        expect([...optionTargets(f, 'q_a')]).toEqual([['b', 's3'], ['c', 'e2']]);
        expect(setOptionTarget(f, 'q_a', 'b', 'e1')).toBe(true);
        expect(optionTargets(f, 'q_a').get('b')).toBe('e1');
        expect(f.steps[0]!.logic).toHaveLength(3);
        expect(setOptionTarget(f, 'q_a', 'b', null)).toBe(true);
        expect(optionTargets(f, 'q_a').has('b')).toBe(false);
        expect(f.steps[0]!.logic.map(r => r.id)).toContain('keep');
        expect(setOptionTarget(f, 'q_a', 'c', 's1')).toBe(false); // 不能往回
        // 多选题用「包含」
        setOptionTarget(f, 'q_m', 'a', 's2');
        expect(f.steps[0]!.logic.at(-1)!.conditions[0]).toEqual({ questionId: 'q_m', op: 'includes', value: 'a' });
    });
});
