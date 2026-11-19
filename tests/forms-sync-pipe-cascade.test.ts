/**
 * 「引用落空就跳过」这一串（1.21.0）。
 *
 * 起因是一份真实问卷：Q6 场景多选带互斥项「为他人购买，本人不穿着」，Q7 继承它，
 * 后面 5 道题的题干引用 Q7。发布前检查拦下 5 条「引用会落空」，可那条路**根本走不到** ——
 * Q6 所在步骤挂着「选了互斥项就跳到职业题」的规则，这些人离开那一步时就被送走了。
 *
 * 三件事一起改：
 * - 带不下去的选项多了一种：**没开追加填写的「其他」**（继承过去只剩「其他」两个字）；
 * - 引用落空时，引用它的那道题 / 说明块**整个跳过**，不再渲染成残句；
 * - `carryMayBeEmpty` 把跳转规则算进来，不再把走不到的分支当成会落空。
 */
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import {
    carryDropped, carryMayBeEmpty, isShown, resolveNext, resolvedQuestion, stepHasVisibleItems,
    type Answers, type FormDef, type Question
} from '../shared/forms/form.ts';
import { lintForm } from '../shared/forms/lint.ts';
import { pipeSourceProblem, pipeToken } from '../shared/forms/piping.ts';
import { ending, form, opt, q, rule, step, T } from './helpers/form-fixtures.ts';

const SCENE = 'q_scene';
const MAIN = 'q_main';

/**
 * s1: 必填多选 scene（可带互斥 / 其他）→ s2: 继承它的必填单选 main → s3: 题干引用 main 的开放题。
 * `logic` 挂在 s1 上，用来试「选了带不下去的那一项就被跳走」。
 */
function chain(opts: {
    options?: ReturnType<typeof opt>[];
    logic?: Parameters<typeof step>[2];
    extraSteps?: ReturnType<typeof step>[];
} = {}): FormDef {
    const scene = {
        ...q.multiple('scene', ['commute', 'weekend']),
        required: true,
        ...(opts.options ? { options: opts.options } : {})
    } as Question;
    const main = {
        ...q.single('main', []),
        options: [], required: true, optionsFrom: { questionId: SCENE, mode: 'selected' as const }
    } as Question;
    const why = { ...q.textarea('why'), title: T(`在${pipeToken(MAIN)}里，你穿什么鞋？`) } as Question;
    return form([
        step('s1', [scene], opts.logic ?? []),
        step('s2', [main]),
        step('s3', [why]),
        ...(opts.extraSteps ?? [])
    ]);
}

const itemOf = (f: FormDef, si: number, ii = 0) => f.steps[si]!.items[ii] as Question;

/** 「选了带不下去的那一项就跳到 s4」+ 一个排在引用之后的 s4 —— 真实问卷的形状。 */
function jumpTo(goTo: string) {
    return {
        logic: [rule(goTo, [{ questionId: SCENE, op: 'includes' as const, value: 'none' }])],
        extraSteps: [step('s4', [q.text('tail')])]
    };
}

describe('带不下去的选项', () => {
    it('互斥项不继承，没开追加填写的「其他」也不继承', () => {
        const f = chain({ options: [opt('commute'), opt('none', { exclusive: true }), opt('other', { isOther: true })] });
        const src = itemOf(f, 0);
        expect(carryDropped(src as never).map(o => o.value)).toEqual(['none', 'other']);
        expect(isShown(f, itemOf(f, 1), { scene: ['other'] })).toBe(false);
        expect(isShown(f, itemOf(f, 1), { scene: ['none'] })).toBe(false);
        expect(isShown(f, itemOf(f, 1), { scene: ['commute'] })).toBe(true);
    });

    it('开了追加填写的「其他」照常继承，带过去的是他自己填的那个词', () => {
        const f = chain({ options: [opt('commute'), opt('other', { isOther: true, allowOther: true })] });
        const a: Answers = { scene: ['other'], scene_other: '露营' };
        expect(isShown(f, itemOf(f, 1), a)).toBe(true);
        const r = resolvedQuestion(f, itemOf(f, 1), a, 'zh-CN') as Question & { options: { label: Record<string, string> }[] };
        expect(r.options.map(o => o.label['zh-CN'])).toEqual(['露营']);
    });
});

describe('引用落空 → 引用它的那道题跟着跳过', () => {
    const f = chain({ options: [opt('commute'), opt('none', { exclusive: true })] });

    it('来源题这次没显示 → 引用它的题也不显示', () => {
        expect(isShown(f, itemOf(f, 1), { scene: ['none'] })).toBe(false);
        expect(isShown(f, itemOf(f, 2), { scene: ['none'] })).toBe(false);
    });

    it('来源题显示且答了 → 照常显示', () => {
        expect(isShown(f, itemOf(f, 2), { scene: ['commute'], main: 'commute' })).toBe(true);
    });

    it('来源题显示但还没答 → 也先不显示（占位符换出来会是空的）', () => {
        expect(isShown(f, itemOf(f, 2), { scene: ['commute'] })).toBe(false);
    });

    it('会递推：A 引用 B、B 引用 C，C 落空时三道全跳', () => {
        const g = chain({
            options: [opt('commute'), opt('none', { exclusive: true })],
            extraSteps: [step('s4', [{ ...q.textarea('more'), title: T(`再说说${pipeToken('q_why')}`) } as Question])]
        });
        const a: Answers = { scene: ['none'] };
        expect(isShown(g, itemOf(g, 2), a)).toBe(false);
        expect(isShown(g, itemOf(g, 3), a)).toBe(false);
    });

    it('说明文字块的 content 也算', () => {
        const g = chain({
            options: [opt('commute'), opt('none', { exclusive: true })],
            extraSteps: [step('s4', [{ kind: 'note', id: 'n1', content: T(`关于${pipeToken(MAIN)}的说明`) }])]
        });
        expect(isShown(g, g.steps[3]!.items[0]!, { scene: ['none'] })).toBe(false);
        expect(isShown(g, g.steps[3]!.items[0]!, { scene: ['commute'], main: 'commute' })).toBe(true);
    });

    it('整步的东西都跳光了，那一步会被自动穿过去，不会出现空白页', () => {
        const a: Answers = { scene: ['none'] };
        expect(stepHasVisibleItems(f, 1, a)).toBe(false);
        expect(stepHasVisibleItems(f, 2, a)).toBe(false);
        expect(resolveNext(f, 0, a)).toEqual({ kind: 'ending', id: 'e1' });
    });
});

describe('carryMayBeEmpty 把跳转规则算进来', () => {
    const exclusiveOptions = [opt('commute'), opt('none', { exclusive: true })];

    it('没有跳转规则时照旧：有可能落空', () => {
        const f = chain({ options: exclusiveOptions });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(true);
        expect(pipeSourceProblem(f, MAIN, 2)).toBe('carry_empty');
    });

    it('选了互斥项就被跳到继承题之后 → 不可能落空', () => {
        // 真实问卷的形状：跳转目标在「引用它的那道题」之后，所以跳走的人既没答继承题、
        // 也看不到引用它的题 —— 来源题的所在步仍然是必经的（stepDominates），不会变成 skippable。
        const f = chain({ options: exclusiveOptions, ...jumpTo('s4') });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(false);
        expect(pipeSourceProblem(f, MAIN, 2)).toBeNull();
    });

    it('跳转正好落在「引用它的那道题」那一步 → 那些人没答过来源题，仍然拦着（skippable）', () => {
        // 这种形状下级联也兜得住（来源题没答 → 引用它的题跳过），但 skippable 另有含义：
        // 「这道题该不该出现在这条路上」是作者的设计问题，不是渲染问题，所以照旧拦下。
        const f = chain({
            options: exclusiveOptions,
            logic: [rule('s3', [{ questionId: SCENE, op: 'includes', value: 'none' }])]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(false);
        expect(pipeSourceProblem(f, MAIN, 2)).toBe('skippable');
    });

    it('跳去结束页也算跳过了', () => {
        const f = chain({
            options: exclusiveOptions,
            logic: [rule('e1', [{ questionId: SCENE, op: 'includes', value: 'none' }])]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(false);
    });

    it('跳转目标没越过继承题 → 还是可能落空', () => {
        const f = chain({
            options: exclusiveOptions,
            logic: [rule('s2', [{ questionId: SCENE, op: 'includes', value: 'none' }])]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(true);
    });

    it('条件里掺了别的题 → 证不出一定命中，保守当它会落空', () => {
        const f = chain({
            options: exclusiveOptions,
            ...jumpTo('s4'),
            logic: [rule('s4', [{ questionId: SCENE, op: 'includes', value: 'none' }, { questionId: 'q_other', op: 'eq', value: 'x' }])]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(true);
    });

    it('前面压着一条可能先命中、又不跳过继承题的规则 → 保守当它会落空', () => {
        const f = chain({
            options: exclusiveOptions,
            ...jumpTo('s4'),
            logic: [
                rule('s2', [{ questionId: SCENE, op: 'includes', value: 'commute' }], 'all', 'r_first'),
                rule('s4', [{ questionId: SCENE, op: 'includes', value: 'none' }], 'all', 'r_second')
            ]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(true);
    });

    it('前面那条也越过了继承题 → 两条怎么走都跳过，仍然判不会落空', () => {
        const f = chain({
            options: exclusiveOptions,
            ...jumpTo('s4'),
            logic: [
                rule('e1', [{ questionId: SCENE, op: 'includes', value: 'commute' }], 'all', 'r_first'),
                rule('s4', [{ questionId: SCENE, op: 'includes', value: 'none' }], 'all', 'r_second')
            ]
        });
        expect(carryMayBeEmpty(f, itemOf(f, 1))).toBe(false);
    });
});

describe('发布前检查：按位置分开对待', () => {
    const exclusiveOptions = [opt('commute'), opt('none', { exclusive: true })];
    const codes = (f: FormDef) => lintForm(f).map(i => i.code);

    it('题干里的引用不拦：填写时那道题会被整个跳过，看不到残句', () => {
        const f = chain({ options: exclusiveOptions });
        expect(codes(f)).not.toContain('PIPE_SOURCE_INVALID');
    });

    it('步骤标题里的引用照拦：整步不会因为一句话就不显示', () => {
        const f = chain({ options: exclusiveOptions });
        f.steps[2]!.title = T(`关于${pipeToken(MAIN)}`);
        expect(codes(f)).toContain('PIPE_SOURCE_INVALID');
    });

    it('结束页里的引用照拦', () => {
        const f = chain({ options: exclusiveOptions });
        f.endings = [ending('e1', { message: T(`谢谢你聊了${pipeToken(MAIN)}`) })];
        expect(codes(f)).toContain('PIPE_SOURCE_INVALID');
    });

    it('跳转规则兜住之后，连步骤标题里的引用也不再报', () => {
        const f = chain({ options: exclusiveOptions, ...jumpTo('s4') });
        f.steps[2]!.title = T(`关于${pipeToken(MAIN)}`);
        expect(codes(f)).not.toContain('PIPE_SOURCE_INVALID');
    });
});
