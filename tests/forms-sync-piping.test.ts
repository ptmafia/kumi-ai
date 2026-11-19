/**
 * 题干里引用前面题的答案（shared/piping.ts）。
 *
 * 重点在准入三条件：必填、自己没有显示条件、所在步骤必经 —— 光「必填」堵不住，
 * 带显示条件的必填题和会被跳过的步骤里的必填题，答案照样可能不存在。
 */
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import { alwaysVisitedSteps, fieldNames, type ChoiceOption, type FormDef, type Question } from '../shared/forms/form.ts';
import {
    padPipes, pipeRefs, pipeSlotAllowed, pipeSourceProblem, pipeSources, pipeTemplate, pipeToken, pipeUsages,
    questionLabel, resolvePipes, stripPipes, txPiped
} from '../shared/forms/piping.ts';
import { answerText } from '../shared/forms/answerText.ts';
import { lintForm } from '../shared/forms/lint.ts';
import { ending, form, q, rule, step, T } from './helpers/form-fixtures.ts';

/** 第 1 步一道必填单选，第 2 步的题干引用它。 */
function twoSteps(extra: Partial<Question> = {}, title = `你对${pipeToken('q_cat')}最在意什么？`): FormDef {
    return form([
        step('s1', [q.single('cat', ['coffee', 'tea'], { required: true, ...extra })]),
        step('s2', [q.textarea('why', { title: T(title) })])
    ]);
}

describe('占位符', () => {
    it('认出引用、去掉引用、按答案换成文字', () => {
        const text = `你对${pipeToken('q_cat')}和${pipeToken('q_cat')}最在意什么？`;
        expect(pipeRefs(text)).toEqual(['q_cat']);
        expect(stripPipes(text)).toBe('你对和最在意什么？');
        expect(resolvePipes(text, () => '咖啡')).toBe('你对咖啡和咖啡最在意什么？');
    });

    it('不是占位符的花括号不动', () => {
        expect(pipeRefs('价格 {{price}} 元')).toEqual([]);
        expect(stripPipes('价格 {{price}} 元')).toBe('价格 {{price}} 元');
    });

    it('报表里显示题号，不显示占位符原文，也不显示某个人的答案', () => {
        const text = `你对${pipeToken('q_cat')}最在意什么？`;
        expect(pipeTemplate(text, () => 2, 'zh-CN')).toBe('你对〔第 2 题的答案〕最在意什么？');
        expect(pipeTemplate(text, () => null, 'zh-CN')).toBe('你对〔已删除的题〕最在意什么？');
    });

    it('题号的说法跟问卷语言走，英文问卷的报表里不夹中文', () => {
        const text = `Regarding the ${pipeToken('q_cat')} you bought`;
        expect(pipeTemplate(text, () => 2, 'en-US')).toBe('Regarding the [answer to Q2] you bought');
        expect(pipeTemplate(text, () => null, 'en-US')).toBe('Regarding the [deleted question] you bought');
        expect(pipeTemplate(text, () => 2, 'ja-JP')).toBe('Regarding the 〔Q2の回答〕 you bought');
    });
});

describe('占位符两边的空格', () => {
    /**
     * AI 写英文题干时会把占位符和后面的词粘在一起（提示词里的例子一直是中文的，中文不分词）。
     * 真实踩到的那一条就是 `the {{a:q3}}you purchased` → 填写时显示成 `the Flatsyou purchased`。
     */
    it('英文里粘在一起的补一个空格', () => {
        expect(padPipes(`the ${pipeToken('q3')}you purchased`)).toBe(`the ${pipeToken('q3')} you purchased`);
        expect(padPipes(`the${pipeToken('q3')} you purchased`)).toBe(`the ${pipeToken('q3')} you purchased`);
        expect(padPipes(`the${pipeToken('q3')}you`)).toBe(`the ${pipeToken('q3')} you`);
    });

    it('中日韩一个字都不动', () => {
        const zh = `关于${pipeToken('q3')}，你最在意什么？`;
        expect(padPipes(zh)).toBe(zh);
        const ja = `${pipeToken('q3')}について教えてください`;
        expect(padPipes(ja)).toBe(ja);
    });

    it('已经有空格、或者紧挨着标点的不动', () => {
        const ok = `the ${pipeToken('q3')} you purchased, is there anything?`;
        expect(padPipes(ok)).toBe(ok);
        const punct = `（${pipeToken('q3')}）`;
        expect(padPipes(punct)).toBe(punct);
    });
});

describe('填写端取文字', () => {
    it('先按语言取译文，再把引用换成答案（填写端的 X 就是这一句）', () => {
        const text = { 'zh-CN': `关于${pipeToken('q_cat')}`, 'ja-JP': `${pipeToken('q_cat')}について` };
        const get = () => '咖啡';
        expect(txPiped(text, 'ja-JP', 'zh-CN', get)).toBe('咖啡について');
        // 缺译文回退默认语言，占位符照样换。
        expect(txPiped(text, 'en-US', 'zh-CN', get)).toBe('关于咖啡');
        // 取不到答案就留空，不会把占位符原文漏给填写者。
        expect(txPiped(text, 'zh-CN', 'zh-CN', () => '')).toBe('关于');
    });
});

describe('答案转文字', () => {
    const def = twoSteps();
    const cat = def.steps[0]!.items[0] as Question;

    it('选项取当前语言的文字，没答返回兜底', () => {
        expect(answerText(cat, { cat: 'coffee' }, { locale: 'zh-CN' })).toBe('coffee');
        expect(answerText(cat, {}, { locale: 'zh-CN' })).toBe('');
        expect(answerText(cat, {}, { locale: 'zh-CN', empty: '—' })).toBe('—');
    });

    it('多个值的连接符跟着语言走', () => {
        const multi = q.multiple('pick', ['a', 'b']);
        expect(answerText(multi, { pick: ['a', 'b'] }, { locale: 'ja-JP' })).toBe('a、b');
        expect(answerText(multi, { pick: ['a', 'b'] }, { locale: 'en-US' })).toBe('a, b');
    });
});

describe('引用「其他」时放他自己填的那个词', () => {
    /**
     * 报表要的是完整信息（`其他（模块E）`），塞进句子里要的是能读通的名词
     * （`您对模块E的满意度如何？`）—— 同一份答案，两种场合两种写法。
     */
    const withOther = () => {
        const cat = q.single('cat', ['a'], { required: true }) as (Question & { type: 'single'; options: import('../shared/forms/form.ts').ChoiceOption[] });
        cat.options.push({ id: 'o_other', value: 'other', label: T('其他'), isOther: true, allowOther: true });
        return cat;
    };
    const picked = { cat: 'other', cat_other: '模块E' };

    it('引用时只有他填的内容，没有「其他」两个字', () => {
        expect(answerText(withOther(), picked, { locale: 'zh-CN', otherAsDetail: true })).toBe('模块E');
    });

    it('报表和导出照旧带着「其他」', () => {
        expect(answerText(withOther(), picked, { locale: 'zh-CN' })).toBe('其他（模块E）');
    });

    it('没填内容时回落到选项文字，绝不返回空', () => {
        // 返回空的话，引用它的句子会变成「您对的满意度如何？」。
        expect(answerText(withOther(), { cat: 'other' }, { locale: 'zh-CN', otherAsDetail: true })).toBe('其他');
    });

    it('不是「其他」的选项不受影响', () => {
        expect(answerText(withOther(), { cat: 'a' }, { locale: 'zh-CN', otherAsDetail: true })).toBe('a');
    });
});

describe('管理端看到的题干', () => {
    /**
     * 这一组盯的是同一类 bug：**把题干直接显示给「看报表 / 配表单的人」时漏出占位符原文**。
     * 填写端要换成那个人的答案（txPiped），管理端两样都不行 —— 答卷按字段聚合，
     * 这里只能显示题号。筛选器、发布差异、发布前的问题列表都踩过。
     */
    it('题干里的引用显示成题号，不显示占位符原文', () => {
        const def = twoSteps();
        const why = def.steps[1]!.items[0] as Question;
        expect(questionLabel(def, why)).toBe('你对〔第 1 题的答案〕最在意什么？');
        // 没有引用的题原样返回题干。
        expect(questionLabel(def, def.steps[0]!.items[0] as Question)).toBe('cat');
    });

    it('字段名不把占位符带进 CSV 列名和提交接口', () => {
        const def = twoSteps();
        const why = def.steps[1]!.items[0] as Question;
        const name = fieldNames(def).get(why.id)!;
        expect(name).not.toContain('{{');
        expect(name).toBe('你对〔第 1 题的答案〕最在意什么？');
    });

    it('自己填了字段名就用填的那个，不受引用影响', () => {
        const def = twoSteps();
        const why = def.steps[1]!.items[0] as Question;
        why.name = 'care_about';
        expect(fieldNames(def).get(why.id)).toBe('care_about');
    });
});

describe('准入三条件', () => {
    it('前面步骤里的必填题可以被引用', () => {
        const def = twoSteps();
        expect(pipeSourceProblem(def, 'q_cat', 1)).toBeNull();
    });

    it('不是必填 → 填写者可以跳过不答', () => {
        const def = twoSteps({ required: false });
        expect(pipeSourceProblem(def, 'q_cat', 1)).toBe('optional');
    });

    it('自己带显示条件 → 条件不满足时整道题不显示、答案也不提交', () => {
        const def = form([
            step('s0', [q.single('who', ['new', 'old'], { required: true })]),
            step('s1', [q.single('cat', ['coffee'], { required: true, showIf: { match: 'all', conditions: [{ questionId: 'q_who', op: 'eq', value: 'new' }] } })]),
            step('s2', [q.textarea('why')])
        ]);
        expect(pipeSourceProblem(def, 'q_cat', 2)).toBe('conditional');
    });

    it('所在步骤能被跳转规则绕过 → 走那条路的人不会看到它', () => {
        const def = form([
            // 选了 b 就直接跳到第 3 步，第 2 步被绕过。
            step('s1', [q.single('who', ['a', 'b'], { required: true })], [rule('s3', [{ questionId: 'q_who', op: 'eq', value: 'b' }])]),
            step('s2', [q.single('cat', ['coffee'], { required: true })]),
            step('s3', [q.textarea('why')])
        ]);
        expect(alwaysVisitedSteps(def).has('s2')).toBe(false);
        expect(pipeSourceProblem(def, 'q_cat', 2)).toBe('skippable');
        // 第 1 步谁都会经过。
        expect(pipeSourceProblem(def, 'q_who', 2)).toBeNull();
    });

    it('跳转规则不绕过它时仍然算必经', () => {
        const def = form([
            step('s1', [q.single('who', ['a', 'b'], { required: true })], [rule('s2', [{ questionId: 'q_who', op: 'eq', value: 'b' }])]),
            step('s2', [q.single('cat', ['coffee'], { required: true })]),
            step('s3', [q.textarea('why')])
        ]);
        expect(pipeSourceProblem(def, 'q_cat', 2)).toBeNull();
    });

    it('同一步的题不能被引用（离开本步前还没提交）', () => {
        const def = form([step('s1', [q.single('cat', ['coffee'], { required: true }), q.textarea('why')])]);
        expect(pipeSourceProblem(def, 'q_cat', 0)).toBe('not_earlier');
    });

    it('多选 / 矩阵 / 同意条款不能被引用', () => {
        const def = form([
            step('s1', [q.multiple('pick', ['a'], { required: true }), q.matrix('m', ['r'], ['1'], { required: true }), q.consent('agree', { required: true })]),
            step('s2', [q.textarea('why')])
        ]);
        expect(pipeSourceProblem(def, 'q_pick', 1)).toBe('type');
        expect(pipeSourceProblem(def, 'q_m', 1)).toBe('type');
        expect(pipeSourceProblem(def, 'q_agree', 1)).toBe('type');
    });

    it('有「其他」但不让人填内容 → 没东西可替换进句子', () => {
        // 「其他」本身不该让一道题失去资格：几乎每道选择题都有它。选了的人会自己填一个词，
        // 那个词就是个名词，替换进去完全通顺 —— 前提是他真的填了。
        const withOther = (extra: Partial<ChoiceOption>) => {
            const def = form([
                step('s1', [q.single('cat', ['coffee'], { required: true })]),
                step('s2', [q.textarea('why')])
            ]);
            const cat = def.steps[0]!.items[0] as (Question & { type: 'single'; options: import('../shared/forms/form.ts').ChoiceOption[] });
            cat.options.push({ id: 'o_other', value: 'other', label: T('其他'), isOther: true, ...extra });
            return def;
        };
        expect(pipeSourceProblem(withOther({}), 'q_cat', 1)).toBe('other_blank');
        expect(pipeSourceProblem(withOther({ allowOther: true, detailOptional: true }), 'q_cat', 1)).toBe('other_blank');
        // 开了追加填写、又不能不填 → 可以引用。
        expect(pipeSourceProblem(withOther({ allowOther: true }), 'q_cat', 1)).toBeNull();
    });

    it('没有「其他」选项的题不受这条管', () => {
        expect(pipeSourceProblem(twoSteps(), 'q_cat', 1)).toBeNull();
    });

    it('题被删了', () => {
        expect(pipeSourceProblem(twoSteps(), 'q_gone', 1)).toBe('missing');
    });

    it('下拉里列出前面步骤的题，连同不能引用的原因', () => {
        const def = twoSteps({ required: false });
        expect(pipeSources(def, 1)).toMatchObject([{ problem: 'optional' }]);
        // 第 1 步前面没有题。
        expect(pipeSources(def, 0)).toEqual([]);
    });
});

describe('哪些位置能插', () => {
    it('选项文字、矩阵行列标签、表单标题、开始页不行', () => {
        expect(pipeSlotAllowed('steps.0.items.1.options.0.label')).toBe(false);
        expect(pipeSlotAllowed('steps.0.items.1.rows.0.label')).toBe(false);
        expect(pipeSlotAllowed('steps.0.items.1.columns.0.label')).toBe(false);
        expect(pipeSlotAllowed('title')).toBe(false);
        expect(pipeSlotAllowed('welcome.texts.0.text')).toBe(false);
    });

    it('题干、说明、步骤标题、量表两端、提示语、结束页可以', () => {
        for (const p of [
            'steps.1.items.0.title', 'steps.1.items.0.description', 'steps.1.items.0.content',
            'steps.1.title', 'steps.1.description', 'steps.1.items.0.lowLabel',
            'steps.1.items.0.placeholder', 'endings.0.texts.0.text'
        ]) expect(pipeSlotAllowed(p)).toBe(true);
    });
});

describe('发布前检查', () => {
    it('引用没问题时不拦', () => {
        expect(lintForm(twoSteps()).filter(i => i.code.startsWith('PIPE_'))).toEqual([]);
    });

    it('来源题不是必填 → 拦下并指出是哪道题', () => {
        const issues = lintForm(twoSteps({ required: false })).filter(i => i.code.startsWith('PIPE_'));
        expect(issues).toHaveLength(1);
        expect(issues[0]!.code).toBe('PIPE_SOURCE_INVALID');
        expect(issues[0]!.questionId).toBe('q_why');
    });

    it('来源题被删 → 拦下', () => {
        const def = form([step('s1', [q.textarea('why', { title: T(`关于${pipeToken('q_gone')}`) })])]);
        expect(lintForm(def).map(i => i.code)).toContain('PIPE_QUESTION_MISSING');
    });

    it('引用了同一步的题 → 拦下', () => {
        const def = form([step('s1', [q.single('cat', ['a'], { required: true }), q.textarea('why', { title: T(`关于${pipeToken('q_cat')}`) })])]);
        expect(lintForm(def).map(i => i.code)).toContain('PIPE_QUESTION_LATER');
    });

    it('插在选项文字里 → 拦下', () => {
        const def = form([
            step('s1', [q.single('cat', ['coffee'], { required: true })]),
            step('s2', [q.single('why', ['a'], {})])
        ]);
        const target = def.steps[1]!.items[0] as (Question & { type: 'single'; options: import('../shared/forms/form.ts').ChoiceOption[] });
        target.options[0]!.label = T(`关于${pipeToken('q_cat')}`);
        expect(lintForm(def).map(i => i.code)).toContain('PIPE_SLOT_INVALID');
    });

    it('结束页可以引用任何一步的题', () => {
        const def = form(
            [step('s1', [q.single('cat', ['coffee'], { required: true })])],
            [ending('e1', { message: T(`谢谢你告诉我们${pipeToken('q_cat')}`) })]
        );
        expect(lintForm(def).filter(i => i.code.startsWith('PIPE_'))).toEqual([]);
        expect(pipeUsages(def)).toHaveLength(1);
    });
});
