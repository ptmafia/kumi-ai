/**
 * 选项继承（shared/carryForward.ts + shared/form.ts 的解析部分）。
 *
 * 三个重点：
 * - 解析口径：带过来哪几项、顺序、「其他」显示成什么、互斥选项怎么办；
 * - 空集：只勾了「以上都不是」的人会继承到 0 项，那时整道题不显示 —— 而且这条规则
 *   **不能写进 showIf**，否则这道题就当不成答案引用的来源了；
 * - 准入四条：和答案引用同一套，但题型是反的，且不要 other_blank 那条。
 */
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import {
    alwaysVisitedSteps, carryCandidates, carryMayBeEmpty, effectiveRows, isShown, normalizeForm, pruneCarriedAnswers, resolvedQuestion,
    stepDominates, validateAnswer,
    type Answers, type FormDef, type Question
} from '../shared/forms/form.ts';
import { carryExposure, carrySourceProblem, carrySources, carryUsages } from '../shared/forms/carryForward.ts';
import { answerText } from '../shared/forms/answerText.ts';
import { pipeSourceProblem, pipeToken } from '../shared/forms/piping.ts';
import { lintForm } from '../shared/forms/lint.ts';
import { ending, form, opt, q, rule, step, T } from './helpers/form-fixtures.ts';

/** 第 1 步一道必填多选，第 2 步一道继承它的单选。 */
function carried(srcExtra: Partial<Question> = {}, dstType: 'single' | 'multiple' | 'matrix' = 'single'): FormDef {
    const src = { ...q.multiple('scene', ['commute', 'weekend', 'sport']), required: true, ...srcExtra } as Question;
    const from = { questionId: 'q_scene', mode: 'selected' as const };
    const dst = dstType === 'matrix'
        ? ({ ...q.matrix('rate'), rows: [], optionsFrom: from } as Question)
        : ({ ...(dstType === 'multiple' ? q.multiple('main', []) : q.single('main', [])), options: [], optionsFrom: from } as Question);
    return form([step('s1', [src]), step('s2', [dst])]);
}

const dstOf = (f: FormDef) => f.steps[1]!.items[0] as Question;

describe('解析出来的选项', () => {
    it('只带他选中的那几项，顺序按来源题自己的选项顺序（不按勾选先后）', () => {
        const f = carried();
        const a: Answers = { scene: ['sport', 'commute'] };
        const r = resolvedQuestion(f, dstOf(f), a) as Question & { options: { value: string }[] };
        expect(r.options.map(o => o.value)).toEqual(['commute', 'sport']);
    });

    it('来源题没答 → 一项都没有', () => {
        const f = carried();
        const r = resolvedQuestion(f, dstOf(f), {}) as Question & { options: unknown[] };
        expect(r.options).toHaveLength(0);
    });

    it('value 原样带过来，所以统计和显示条件的口径天然对齐', () => {
        const f = carried();
        const r = resolvedQuestion(f, dstOf(f), { scene: ['weekend'] }) as Question & { options: { value: string; id: string }[] };
        expect(r.options[0]).toMatchObject({ value: 'weekend', id: 'o_weekend' });
    });

    it('候选全集不看作答，是来源题的选项（统计的列头用它）', () => {
        const f = carried();
        expect(carryCandidates(f, dstOf(f)).map(o => o.value)).toEqual(['commute', 'weekend', 'sport']);
    });
});

describe('「其他」和互斥选项', () => {
    const withOther = () => carried({
        options: [opt('commute'), opt('weekend'), opt('other', { isOther: true, allowOther: true })]
    });

    it('「其他」显示成他自己填的那个词，不是「其他」两个字', () => {
        const f = withOther();
        const a: Answers = { scene: ['other'], scene_other: '露营' };
        const r = resolvedQuestion(f, dstOf(f), a, 'zh-CN') as Question & { options: { label: Record<string, string> }[] };
        expect(r.options[0]!.label['zh-CN']).toBe('露营');
    });

    it('没填（老数据）就回落到选项文字本身，绝不留空', () => {
        const f = withOther();
        const r = resolvedQuestion(f, dstOf(f), { scene: ['other'] }, 'zh-CN') as Question & { options: { label: Record<string, string> }[] };
        expect(r.options[0]!.label['zh-CN']).toBe('other');
    });

    it('带过来的那一项不再要求填写：同一句话不该填两遍', () => {
        const f = withOther();
        const r = resolvedQuestion(f, dstOf(f), { scene: ['other'], scene_other: '露营' }, 'zh-CN') as Question & { options: { allowOther?: boolean }[] };
        expect(r.options[0]!.allowOther).toBeUndefined();
        // 「其他」没填追加内容照样能提交 —— 它在来源题那边已经填过了。
        expect(validateAnswer(r, ['other'], { scene: ['other'], scene_other: '露营' })).toBeNull();
    });

    it('互斥选项（「以上都不是」）不往下带', () => {
        const f = carried({ options: [opt('commute'), opt('none', { exclusive: true })] });
        const r = resolvedQuestion(f, dstOf(f), { scene: ['none'] }) as Question & { options: unknown[] };
        expect(r.options).toHaveLength(0);
        expect(carryCandidates(f, dstOf(f)).map(o => o.value)).toEqual(['commute']);
    });
});

describe('继承到 0 项', () => {
    it('整道题不显示', () => {
        const f = carried({ options: [opt('commute'), opt('none', { exclusive: true })] });
        expect(isShown(f, dstOf(f), { scene: ['none'] })).toBe(false);
        expect(isShown(f, dstOf(f), { scene: ['commute'] })).toBe(true);
    });

    it('这条规则不写进 showIf —— 继承题仍然可以当答案引用的来源', () => {
        const f = carried();
        f.steps[1]!.items[0] = { ...dstOf(f), required: true } as Question;
        f.steps.push(step('s3', [{ ...q.textarea('why'), title: T(`在${pipeToken('q_main')}里，你穿什么鞋？`) } as Question]));
        expect(dstOf(f).showIf).toBeUndefined();
        expect(pipeSourceProblem(f, 'q_main', 2)).toBeNull();
    });

    it('但来源题带互斥选项时就堵住：那样继承题可能整道消失，引用会渲染成残句', () => {
        const f = carried({ options: [opt('commute'), opt('none', { exclusive: true })] });
        f.steps[1]!.items[0] = { ...dstOf(f), required: true } as Question;
        f.steps.push(step('s3', [q.textarea('why')]));
        expect(carryMayBeEmpty(f, dstOf(f))).toBe(true);
        expect(pipeSourceProblem(f, 'q_main', 2)).toBe('carry_empty');
    });
});

describe('来源题准入', () => {
    it('四条都满足才行', () => {
        expect(carrySourceProblem(carried(), 'q_scene', 1)).toBeNull();
    });

    it('题型是反的：必须是多选，单选不行', () => {
        const f = form([step('s1', [{ ...q.single('scene'), required: true } as Question]), step('s2', [q.single('main')])]);
        expect(carrySourceProblem(f, 'q_scene', 1)).toBe('type');
    });

    it('不要 other_blank 那一条：带普通「其他」的多选照样能当来源', () => {
        const f = carried({ options: [opt('commute'), opt('other', { isOther: true })] });
        // 同一道题当答案引用的来源会被 other_blank 拦下，当继承来源则没问题。
        // 注意这里的「能当来源」只是说这道题的资格 —— 那个没开追加填写的「其他」本身带不下去
        // （见 pipeCascade.test.ts），只勾了它的人看不到继承题。
        expect(carrySourceProblem(f, 'q_scene', 1)).toBeNull();
        expect(carryMayBeEmpty(f, dstOf(f))).toBe(true);
    });

    it('不是必填 / 带显示条件 / 同一步 / 步骤会被跳过，都不行', () => {
        expect(carrySourceProblem(carried({ required: false }), 'q_scene', 1)).toBe('optional');
        expect(carrySourceProblem(carried({ showIf: { match: 'all', conditions: [{ questionId: 'q_x', op: 'answered' }] } }), 'q_scene', 1)).toBe('conditional');
        expect(carrySourceProblem(carried(), 'q_scene', 0)).toBe('not_earlier');
        expect(carrySourceProblem(carried(), 'q_nope', 1)).toBe('missing');

        const skippable = carried();
        skippable.steps.unshift(step('s0', [{ ...q.single('who'), required: true } as Question], [rule('s2', [{ questionId: 'q_who', op: 'eq', value: 'a' }])]));
        expect(carrySourceProblem(skippable, 'q_scene', 2)).toBe('skippable');
    });

    it('来源下拉只列前面步骤的题，不能用的也列出来（置灰用），不是藏起来', () => {
        const f = carried({ required: false });
        const list = carrySources(f, 1);
        expect(list.map(x => x.q.id)).toEqual(['q_scene']);
        expect(list[0]!.problem).toBe('optional');
    });
});

describe('提交校验与数量限制', () => {
    it('合法值 = 他继承到的那几项，别的值不认', () => {
        const f = carried();
        const a: Answers = { scene: ['commute'] };
        const r = resolvedQuestion(f, dstOf(f), a);
        expect(validateAnswer(r, 'commute', a)).toBeNull();
        expect(validateAnswer(r, 'sport', a)).toBe('invalid_option');
    });

    it('「最多选几项」夹到实际继承到的项数，不然成了永远满足不了的限制', () => {
        const f = carried({}, 'multiple');
        f.steps[1]!.items[0] = { ...dstOf(f), minSelect: 3, maxSelect: 3 } as Question;
        const a: Answers = { scene: ['commute', 'sport'] };
        const r = resolvedQuestion(f, dstOf(f), a) as Question & { minSelect: number; maxSelect: number };
        expect([r.minSelect, r.maxSelect]).toEqual([2, 2]);
        expect(validateAnswer(r, ['commute', 'sport'], a)).toBeNull();
    });

    it('normalizeForm 不会把继承题的 maxSelect 夹成 1（它这会儿还没有选项）', () => {
        const f = carried({}, 'multiple');
        f.steps[1]!.items[0] = { ...dstOf(f), maxSelect: 3 } as Question;
        const n = normalizeForm(f);
        expect((n.steps[1]!.items[0] as Question & { maxSelect: number }).maxSelect).toBe(3);
    });
});

describe('矩阵的行', () => {
    it('行按他选中的那几项来，列不动', () => {
        const f = carried({}, 'matrix');
        const a: Answers = { scene: ['weekend', 'commute'] };
        const m = resolvedQuestion(f, dstOf(f), a) as Question & { rows: { value: string }[]; columns: unknown[] };
        expect(m.rows.map(r => r.value)).toEqual(['commute', 'weekend']);
        expect(m.columns).toHaveLength(3);
        expect(effectiveRows(f, dstOf(f) as never, a).map(r => r.value)).toEqual(['commute', 'weekend']);
    });
});

describe('发布前检查', () => {
    const codes = (f: FormDef) => lintForm(f).map(i => i.code);

    it('继承题自己没有选项 / 没有行，不算「没有选项」', () => {
        expect(codes(carried())).not.toContain('OPTIONS_EMPTY');
        expect(codes(carried({}, 'matrix'))).not.toContain('MATRIX_EMPTY');
    });

    it('来源题不合格时拦下发布，并说清是哪一条', () => {
        const f = carried({ required: false });
        const hit = lintForm(f).find(i => i.code === 'CARRY_SOURCE_INVALID');
        expect(hit?.carryProblem).toBe('optional');
    });

    it('来源题被删 / 排在后面也拦得住', () => {
        const gone = carried();
        gone.steps[0]!.items = [];
        expect(codes(gone)).toContain('CARRY_QUESTION_MISSING');

        const sameStep = form([step('s1', [
            { ...q.multiple('scene'), required: true } as Question,
            { ...q.single('main', []), options: [], optionsFrom: { questionId: 'q_scene', mode: 'selected' } } as Question
        ])], [ending('e1')]);
        expect(codes(sameStep)).toContain('CARRY_QUESTION_LATER');
    });

    it('设计稿那条链整条是能发布的：多选 → 继承成单选 → 后面的题干引用那道单选', () => {
        const f = form([
            step('s1', [{ ...q.multiple('scene', ['commute', 'weekend']), required: true } as Question]),
            step('s2', [{ ...q.single('main', []), options: [], optionsFrom: { questionId: 'q_scene', mode: 'selected' }, required: true } as Question]),
            step('s3', [{ ...q.textarea('why'), title: T(`在${pipeToken('q_main')}里，你通常穿哪些鞋？`) } as Question])
        ]);
        expect(lintForm(f)).toEqual([]);
        expect(carryUsages(f).map(u => u.problem)).toEqual([null]);
    });
});

describe('来源题改了之后的旧答案', () => {
    it('选不到的那一项要清掉 —— 不清的话填写者会看到「一个都没选中，却说选项无效」', () => {
        const f = carried();
        // 他先选了两个场景，并在继承题里挑了「休闲逛街」。
        const a: Answers = { scene: ['weekend', 'sport'], main: 'weekend' };
        // 退回上一步，把「休闲逛街」取消掉。
        a.scene = ['sport'];
        expect(pruneCarriedAnswers(f, a)).toBe(true);
        expect(a.main).toBeUndefined();
        // 清干净之后，这道题就只是「还没答」，不会报 invalid_option。
        expect(validateAnswer(resolvedQuestion(f, dstOf(f), a), a.main, a)).toBeNull();
    });

    it('还选得到的那一项留着，没继承的题一个字都不动', () => {
        const f = carried();
        const a: Answers = { scene: ['commute', 'sport'], main: 'commute', other_q: 'keep' };
        expect(pruneCarriedAnswers(f, a)).toBe(false);
        expect(a).toEqual({ scene: ['commute', 'sport'], main: 'commute', other_q: 'keep' });
    });

    it('多选继承题只清掉失效的那几项，剩下的保留', () => {
        const f = carried({}, 'multiple');
        const a: Answers = { scene: ['commute'], main: ['commute', 'sport'] };
        expect(pruneCarriedAnswers(f, a)).toBe(true);
        expect(a.main).toEqual(['commute']);
    });

    it('矩阵按行清', () => {
        const f = carried({}, 'matrix');
        const a: Answers = { scene: ['commute'], rate: { commute: '1', sport: '2' } };
        expect(pruneCarriedAnswers(f, a)).toBe(true);
        expect(a.rate).toEqual({ commute: '1' });
    });
});

describe('来源题所在的步被跳过 —— 要看「支配」，不是「人人必经」', () => {
    /** 第 1 步有条跳转：满足条件就直接跳到第 4 步，把第 2、3 步整段跳过。 */
    const skipping = () => form([
        step('s1', [{ ...q.single('sex', ['f', 'm']), required: true } as Question],
            [rule('s4', [{ questionId: 'q_sex', op: 'eq', value: 'f' }])]),
        step('s2', [{ ...q.multiple('scene', ['commute', 'sport']), required: true } as Question]),
        step('s3', [{ ...q.single('main', []), options: [], optionsFrom: { questionId: 'q_scene', mode: 'selected' }, required: true } as Question]),
        step('s4', [q.textarea('bg')])
    ]);

    it('来源和用它的题一起被跳过时，引用是安全的 —— 不该拦下发布', () => {
        const f = skipping();
        // 第 2 步不是人人必经的（跳转绕得过去），但能走到第 3 步的人必然经过了它。
        expect(alwaysVisitedSteps(f).has('s2')).toBe(false);
        expect(stepDominates(f, 1, 2)).toBe(true);
        expect(carrySourceProblem(f, 'q_scene', 2)).toBeNull();
        expect(lintForm(f)).toEqual([]);
    });

    it('真的绕得过去时照样拦：用它的那道题在跳转落点之后', () => {
        const f = skipping();
        // 把继承题挪到第 4 步 —— 跳过去的人没答过第 2 步，这才是真落空。
        f.steps[3]!.items.unshift(f.steps[2]!.items[0]!);
        f.steps[2]!.items = [];
        expect(stepDominates(f, 1, 3)).toBe(false);
        expect(carrySourceProblem(f, 'q_scene', 3)).toBe('skippable');
    });
});

describe('题干引用一道「继承来的」题', () => {
    it('放的是选项文字，不是选项值 —— 这条链最主要的用法', () => {
        // 选项值和选项文字**故意不一样**，否则分辨不出到底拿到了哪个。
        const f = carried({ options: [opt('commute', { label: T('日常通勤') }), opt('sport', { label: T('运动健身') })] });
        const a: Answers = { scene: ['commute', 'sport'], main: 'sport' };

        // 直接拿原定义去翻：继承题自己没有 options，只能把选项值原样吐出来，
        // 题干就成了「在 sport 这个场景，您现在通常穿什么鞋？」（上平台实测到的就是这个）。
        expect(answerText(dstOf(f), a, { locale: 'zh-CN', fallback: 'zh-CN' })).toBe('sport');

        // 解析之后才拿得到文字 —— runtime 的 pipeGet 必须走这一步。
        expect(answerText(resolvedQuestion(f, dstOf(f), a, 'zh-CN'), a, { locale: 'zh-CN', fallback: 'zh-CN' })).toBe('运动健身');
    });
});

describe('逐题统计的分母：看到过这一项的人数', () => {
    /** 来源题三个选项，但「居家」只有一个人在来源题里选过 —— 只有他看得到它。 */
    const f = () => carried({
        options: [opt('commute', { label: T('日常通勤') }), opt('sport', { label: T('运动健身') }), opt('home', { label: T('居家') })]
    });
    const rows = [
        { answers: { scene: ['commute', 'sport'], main: 'commute' } },
        { answers: { scene: ['commute', 'sport'], main: 'sport' } },
        { answers: { scene: ['commute', 'home'], main: 'home' } }
    ];

    it('按来源题的作答数人头，不是按答过这题的人数', () => {
        const e = carryExposure(f(), dstOf(f()), rows)!;
        // 三个人都看到过「日常通勤」；「居家」只有一个人看到过。
        expect(e.get('commute')).toBe(3);
        expect(e.get('sport')).toBe(2);
        expect(e.get('home')).toBe(1);
        // 用「答过这题的人数」（3）当分母的话，「居家」会被算成 33%，而实际是 100%。
        expect(1 / e.get('home')!).toBe(1);
    });

    it('统计的列头用来源题的选项全集 —— 继承题自己没有选项，但全集是确定的', () => {
        expect(carryCandidates(f(), dstOf(f())).map(o => o.value)).toEqual(['commute', 'sport', 'home']);
    });

    it('不是继承题就返回 null，调用方照旧用「答过这题的人数」', () => {
        expect(carryExposure(f(), f().steps[0]!.items[0] as Question, rows)).toBeNull();
    });
});
