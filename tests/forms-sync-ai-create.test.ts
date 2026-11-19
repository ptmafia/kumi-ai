/**
 * AI 新建：编排可以超过 10 页、带上分支说明；建表单时题目 id 沿用 AI 起的（分支说明按它指题）。
 */
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import {
    applyCopy, blankDraft, buildFormFromAi, defaultStyle, MAX_LAYOUT_STEPS, mergeLayout, sanitizeBlockers, sanitizeCopy, sanitizeLayout, sanitizePlan, sanitizeQuestions, toolboxDrops, TOOLBOX_ONLY_TYPES, toQuestion,
    type AiPlan, type AiQuestion, type PageCopy, type QuestionDrop
} from '../shared/forms/ai.ts';
import { lintForm } from '../shared/forms/lint.ts';
import { pipeToken } from '../shared/forms/piping.ts';
import { allQuestions, tx, type Question } from '../shared/forms/form.ts';

const aq = (id: string, extra: Partial<AiQuestion> = {}): AiQuestion =>
    ({ id, type: 'single', title: id, options: ['a', 'b'], required: true, purpose: '', selected: true, ...extra });

const style = defaultStyle('d');
const layout = (steps: Array<{ title: string; questionIds: string[] }>) =>
    ({ title: 'T', steps, ending: { title: '', message: '' } });
/** 建出来的表单里，每一步的题干（按默认语言）。 */
const titles = (f: ReturnType<typeof buildFormFromAi>) =>
    f.steps.map(s => s.items.map(it => tx((it as Question).title, f.defaultLocale, f.defaultLocale)));

describe('sanitizeLayout', () => {
    it('最多保留 MAX_LAYOUT_STEPS 步（原来是 10）', () => {
        const ids = Array.from({ length: 40 }, (_, i) => `q${i}`);
        const layout = sanitizeLayout({ title: 'T', steps: ids.map(id => ({ title: id, questionIds: [id] })), ending: {} }, ids)!;
        expect(MAX_LAYOUT_STEPS).toBeGreaterThan(10);
        expect(layout.steps).toHaveLength(MAX_LAYOUT_STEPS);
    });

});

/**
 * 选项值会进 CSV 的单元格。原来一律写死 `option_1`、`option_2`，于是每一份 AI 建的问卷
 * 导出来都是一张看不懂的表 —— 现在和编辑器里手打选项走同一份规则（slugify）。
 */
describe('buildFormFromAi：选项值按标签生成', () => {
    const optionsOf = (f: ReturnType<typeof buildFormFromAi>, si = 0, qi = 0) =>
        (f.steps[si]!.items[qi] as Extract<Question, { options: unknown }>).options.map(o => o.value);

    it('拉丁文标签 → 小写下划线', () => {
        const qs = [aq('cat', { options: ['High heels', 'Flats', 'Closed-toe shoes'] })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['cat'] }]), 'en-US', style);
        expect(optionsOf(f)).toEqual(['high_heels', 'flats', 'closed_toe_shoes']);
    });

    it('中日韩标签出不来 ASCII，照旧退回 option_n', () => {
        const qs = [aq('cat', { options: ['高跟鞋', '平底鞋'] })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['cat'] }]), 'zh-CN', style);
        expect(optionsOf(f)).toEqual(['option_1', 'option_2']);
    });

    it('两个标签撞到同一个值时加后缀，不会重复', () => {
        const qs = [aq('cat', { options: ['Other', 'other', 'OTHER'] })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['cat'] }]), 'en-US', style);
        const vals = optionsOf(f);
        expect(new Set(vals).size).toBe(3);
        expect(vals[0]).toBe('other');
    });

    it('矩阵的行同样按标签生成', () => {
        const qs = [aq('m', { type: 'matrix', rows: ['Delivery speed', 'Packaging'], options: ['Bad', 'OK', 'Good'] })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['m'] }]), 'en-US', style);
        const m = f.steps[0]!.items[0] as Extract<Question, { type: 'matrix' }>;
        expect(m.rows.map(r => r.value)).toEqual(['delivery_speed', 'packaging']);
        // 列是计分用的 1..n，不走标签。
        expect(m.columns.map(c => c.value)).toEqual(['1', '2', '3']);
    });
});

describe('buildFormFromAi', () => {
    it('题目 id 沿用 AI 起的，key 仍按顺序 q1、q2…', () => {
        const qs = [aq('motivation'), aq('trips_a'), aq('trips_b')];
        const f = buildFormFromAi(qs, { title: 'T', steps: [{ title: 'S', questionIds: ['motivation', 'trips_a', 'trips_b'] }], ending: { title: '', message: '' } }, 'en-US', defaultStyle('d'));
        const items = f.steps[0]!.items as Array<{ id: string; key: string }>;
        expect(items.map(i => i.id)).toEqual(['motivation', 'trips_a', 'trips_b']);
        expect(items.map(i => i.key)).toEqual(['q1', 'q2', 'q3']);
    });
});

/**
 * AI 出题那一步还不知道会怎么分页，所以它写的引用可能指到同一步甚至后面的题。
 * 提示词只是请求，真正保证发布不被拦的是 buildFormFromAi 里的兜底。
 */
describe('buildFormFromAi：AI 写的引用', () => {
    /**
     * 真实踩到的：AI 写英文题干时把占位符和后面的词粘在一起，填写端显示成 `the Flatsyou purchased`。
     * 提示词补了说明，这里是兜底 —— 中文不分词，一个字都不能动。
     */
    it('英文题干里粘住的占位符补空格，中文不动', () => {
        const qs = [
            aq('cat'),
            aq('why', { title: `Regarding the ${pipeToken('cat')}you purchased, anything to improve?` })
        ];
        const f = buildFormFromAi(qs, layout([{ title: 'A', questionIds: ['cat'] }, { title: 'B', questionIds: ['why'] }]), 'en-US', style);
        expect(titles(f)[1]![0]).toBe(`Regarding the ${pipeToken('cat')} you purchased, anything to improve?`);

        const zh = [aq('cat'), aq('why', { title: `关于${pipeToken('cat')}，你最在意什么？` })];
        const g = buildFormFromAi(zh, layout([{ title: 'A', questionIds: ['cat'] }, { title: 'B', questionIds: ['why'] }]), 'zh-CN', style);
        expect(titles(g)[1]![0]).toBe(`关于${pipeToken('cat')}，你最在意什么？`);
    });

    it('来源题的「其他」自动改成必须填内容', () => {
        // 引用时放的是他填的那个词，不填就没东西可替换。和强制 required 是同一类兜底。
        const qs = [
            aq('mod', { options: ['模块A', '模块B', '其他'] }),
            aq('why', { title: `您对${pipeToken('mod')}的满意度如何？` })
        ];
        const f = buildFormFromAi(qs, layout([{ title: 'A', questionIds: ['mod'] }, { title: 'B', questionIds: ['why'] }]), 'zh-CN', style);
        const mod = f.steps[0]!.items[0] as (Question & { type: 'single'; options: import('../shared/forms/form.ts').ChoiceOption[] });
        const other = mod.options.find(o => o.isOther)!;
        expect(other.allowOther).toBe(true);
        expect(other.detailOptional).toBeUndefined();
        expect(lintForm(f).filter(i => i.code.startsWith('PIPE_'))).toEqual([]);
    });

    it('没被引用的题，「其他」保持 AI 给的样子', () => {
        const qs = [aq('mod', { options: ['模块A', '其他'] }), aq('why')];
        const f = buildFormFromAi(qs, layout([{ title: 'A', questionIds: ['mod', 'why'] }]), 'zh-CN', style);
        const mod = f.steps[0]!.items[0] as (Question & { type: 'single'; options: import('../shared/forms/form.ts').ChoiceOption[] });
        expect(mod.options.find(o => o.isOther)!.allowOther).toBe(true);
        expect(mod.required).toBe(true);   // aq 默认必填，这里只是确认没被额外改动
    });

    it('引用同一步靠前的题 → 拆成两步，引用保留，来源被设成必填', () => {
        const qs = [aq('cat', { required: false }), aq('why', { title: `关于${pipeToken('cat')}，你最在意什么？` }), aq('more')];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['cat', 'why', 'more'] }]), 'zh-CN', style);
        expect(f.steps.map(s => s.items.map(it => it.id))).toEqual([['cat'], ['why', 'more']]);
        expect(titles(f)[1]![0]).toBe(`关于${pipeToken('cat')}，你最在意什么？`);
        expect((f.steps[0]!.items[0] as Question).required).toBe(true);
        expect(lintForm(f).filter(i => i.code.startsWith('PIPE_'))).toEqual([]);
    });

    it('AI 已经排对了就一个字都不动（跨步引用）', () => {
        const qs = [aq('cat'), aq('a1'), aq('why', { title: `关于${pipeToken('cat')}？` }), aq('a2')];
        const pages = layout([{ title: 'A', questionIds: ['cat', 'a1'] }, { title: 'B', questionIds: ['why', 'a2'] }]);
        const f = buildFormFromAi(qs, pages, 'zh-CN', style);
        expect(f.steps.map(s => s.items.map(it => it.id))).toEqual([['cat', 'a1'], ['why', 'a2']]);
        expect(titles(f)[1]![0]).toBe(`关于${pipeToken('cat')}？`);
    });

    it('一个引用都没有时，分页和必填原样不动', () => {
        const qs = [aq('a'), aq('b', { required: false }), aq('c'), aq('d', { required: false })];
        const pages = layout([{ title: 'A', questionIds: ['a', 'b'] }, { title: 'B', questionIds: ['c', 'd'] }]);
        const f = buildFormFromAi(qs, pages, 'zh-CN', style);
        expect(f.steps.map(s => s.items.map(it => it.id))).toEqual([['a', 'b'], ['c', 'd']]);
        expect(f.steps.flatMap(s => s.items.map(it => (it as Question).required))).toEqual([true, false, true, false]);
    });

    it('引用后面步骤的题 / 多选题 / 不存在的题 → 去掉占位符', () => {
        const qs = [
            aq('later_ref', { title: `关于${pipeToken('cat')}？` }),
            aq('cat'),
            aq('picks', { type: 'multiple' }),
            aq('bad1', { title: `关于${pipeToken('picks')}？` }),
            aq('bad2', { title: `关于${pipeToken('gone')}？` })
        ];
        const f = buildFormFromAi(qs, layout([
            { title: 'A', questionIds: ['later_ref'] },
            { title: 'B', questionIds: ['cat', 'picks'] },
            { title: 'C', questionIds: ['bad1', 'bad2'] }
        ]), 'zh-CN', style);
        expect(titles(f)[0]![0]).toBe('关于？');
        expect(titles(f)[2]).toEqual(['关于？', '关于？']);
        expect(lintForm(f).filter(i => i.code.startsWith('PIPE_'))).toEqual([]);
    });

    it('自己引用自己 → 去掉占位符，不拆页', () => {
        const qs = [aq('self', { title: `关于${pipeToken('self')}？` })];
        const f = buildFormFromAi(qs, layout([{ title: 'A', questionIds: ['self'] }]), 'zh-CN', style);
        expect(f.steps).toHaveLength(1);
        expect(titles(f)[0]![0]).toBe('关于？');
    });

    it('不改调用方手上的那份题目清单', () => {
        const qs = [aq('cat', { required: false }), aq('why', { title: `关于${pipeToken('cat')}？` })];
        buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['cat', 'why'] }]), 'zh-CN', style);
        expect(qs[0]!.required).toBe(false);
    });
});

describe('选项继承的确定性兜底（fixRefs）', () => {
    const multi = (id: string, opts: string[]) => aq(id, { type: 'multiple', options: opts, required: false });

    it('来源在同一步靠前 → 切一刀分成两步，并把来源题设为必填', () => {
        const qs = [multi('scene', ['通勤', '运动']), aq('main', { optionsFrom: 'scene' })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['scene', 'main'] }]), 'zh-CN', style);
        expect(titles(f)).toEqual([['scene'], ['main']]);
        const src = f.steps[0]!.items[0] as Question;
        const dst = f.steps[1]!.items[0] as Question & { optionsFrom?: { questionId: string } };
        expect(src.required).toBe(true);
        expect(dst.optionsFrom?.questionId).toBe('scene');
        expect(lintForm(f)).toEqual([]);
    });

    it('来源已经在前面的步 → 原样保留，不多切', () => {
        const qs = [multi('scene', ['通勤', '运动']), aq('main', { optionsFrom: 'scene' })];
        const f = buildFormFromAi(qs, layout([
            { title: 'S1', questionIds: ['scene'] }, { title: 'S2', questionIds: ['main'] }
        ]), 'zh-CN', style);
        expect(titles(f)).toEqual([['scene'], ['main']]);
        expect(lintForm(f)).toEqual([]);
    });

    it('来源在后面 / 不是多选 / 不存在 → 降级成写死选项的普通题，不留空壳', () => {
        const later = buildFormFromAi(
            [aq('main', { optionsFrom: 'scene' }), multi('scene', ['通勤', '运动'])],
            layout([{ title: 'S1', questionIds: ['main'] }, { title: 'S2', questionIds: ['scene'] }]), 'zh-CN', style);
        const q = later.steps[0]!.items[0] as Question & { optionsFrom?: unknown; options: unknown[] };
        expect(q.optionsFrom).toBeUndefined();
        // 抄了来源题的选项，而不是一个选项都没有（那样会被 OPTIONS_EMPTY 拦下）。
        expect(q.options).toHaveLength(2);
        expect(lintForm(later)).toEqual([]);

        for (const bad of [
            [aq('scene', { options: ['通勤'] }), aq('main', { optionsFrom: 'scene' })],   // 来源是单选
            [aq('main', { optionsFrom: 'nope' })]                                          // 来源不存在
        ]) {
            const f = buildFormFromAi(bad, layout([{ title: 'S', questionIds: bad.map(x => x.id) }]), 'zh-CN', style);
            for (const s of f.steps) for (const it of s.items) {
                expect((it as { optionsFrom?: unknown }).optionsFrom).toBeUndefined();
            }
            expect(lintForm(f)).toEqual([]);
        }
    });

    it('矩阵继承的是行，列照常保留', () => {
        const qs = [multi('cat', ['护肤', '彩妆']), aq('rate', { type: 'matrix', optionsFrom: 'cat', options: ['差', '一般', '好'], rows: ['不该用的行'] })];
        const f = buildFormFromAi(qs, layout([{ title: 'S1', questionIds: ['cat'] }, { title: 'S2', questionIds: ['rate'] }]), 'zh-CN', style);
        const m = f.steps[1]!.items[0] as Question & { rows: unknown[]; columns: unknown[]; optionsFrom?: unknown };
        expect(m.optionsFrom).toBeTruthy();
        expect(m.rows).toHaveLength(0);
        expect(m.columns).toHaveLength(3);
        expect(lintForm(f)).toEqual([]);
    });
});

describe('sanitizeQuestions 对选项继承的处理', () => {
    const raw = (x: Record<string, unknown>) => ({ type: 'single', title: 't', required: true, selected: true, ...x });

    it('optionsFrom 要原样留下 —— 这个函数是逐字段重建的，漏写一行提示词就白改了', () => {
        const [q] = sanitizeQuestions([raw({ id: 'main', optionsFrom: 'scene', options: [] })]);
        expect(q!.optionsFrom).toBe('scene');
    });

    it('继承题没有选项是正常的，不能按「选项不足 2 个」把整道题丢掉', () => {
        expect(sanitizeQuestions([raw({ id: 'main', optionsFrom: 'scene' })])).toHaveLength(1);
        // 没继承又没选项的，照旧丢掉（这条规则是用来挡 AI 漏写选项的）。
        expect(sanitizeQuestions([raw({ id: 'main' })])).toHaveLength(0);
    });

    it('空字符串 / 非字符串的 optionsFrom 当没写', () => {
        expect(sanitizeQuestions([raw({ id: 'a', optionsFrom: '  ', options: ['x', 'y'] })])[0]!.optionsFrom).toBeUndefined();
        expect(sanitizeQuestions([raw({ id: 'b', optionsFrom: 123, options: ['x', 'y'] })])[0]!.optionsFrom).toBeUndefined();
    });
});

describe('选择上限与选项随机（1.20.2 新加的字段）', () => {
    const raw = (x: Record<string, unknown>) => ({ type: 'multiple', title: 't', options: ['a', 'b', 'c'], required: true, selected: true, ...x });

    it('maxSelect / minSelect / randomize 要原样留下 —— 这个函数逐字段重建，漏一行就等于没加', () => {
        const [q] = sanitizeQuestions([raw({ id: 'm', minSelect: 2, maxSelect: 3, randomize: true })]);
        expect([q!.minSelect, q!.maxSelect, q!.randomize]).toEqual([2, 3, true]);
    });

    it('不是正整数、超出 1–50 的一律当没写', () => {
        const [q] = sanitizeQuestions([raw({ id: 'm', minSelect: 0, maxSelect: 1.5, randomize: 'yes' })]);
        expect([q!.minSelect, q!.maxSelect, q!.randomize]).toEqual([undefined, undefined, undefined]);
        expect(sanitizeQuestions([raw({ id: 'n', maxSelect: 999 })])[0]!.maxSelect).toBeUndefined();
    });

    it('落到真实题目上：多选题带上上限，选项随机也写上', () => {
        const q = toQuestion(aq('m', { type: 'multiple', options: ['a', 'b', 'c'], maxSelect: 2, randomize: true }), 'q1', 'zh-CN') as Question & { maxSelect?: number | null; randomize?: boolean };
        expect(q.maxSelect).toBe(2);
        expect(q.randomize).toBe(true);
    });

    it('上限超过选项数就夹到选项数（填写页不能要求选 5 个里的 9 个）', () => {
        const q = toQuestion(aq('m', { type: 'multiple', options: ['a', 'b'], maxSelect: 9 }), 'q1', 'zh-CN') as Question & { maxSelect?: number | null };
        expect(q.maxSelect).toBe(2);
    });

    it('单选题不写 maxSelect（平台的单选没有这个字段），但选项随机照常', () => {
        const q = toQuestion(aq('s', { type: 'single', options: ['a', 'b'], maxSelect: 2, randomize: true }), 'q1', 'zh-CN') as Question & { maxSelect?: number | null; randomize?: boolean };
        expect(q.maxSelect).toBeUndefined();
        expect(q.randomize).toBe(true);
    });
});

describe('卡点（clarify）', () => {
    it('三个字段都清洗、截断，workaround 可以没有', () => {
        const out = sanitizeBlockers([
            { what: ' Q7 要隐藏上一题已选的选项 ', why: '继承只支持「选中的那几项」', workaround: '把款式全列出来' },
            { what: 'x'.repeat(400), why: '', workaround: '' }
        ]);
        expect(out[0]).toEqual({ what: 'Q7 要隐藏上一题已选的选项', why: '继承只支持「选中的那几项」', workaround: '把款式全列出来' });
        expect(out[1]).toEqual({ what: 'x'.repeat(300), why: '' });
        expect('workaround' in out[1]!).toBe(false);
    });

    it('空壳条目和非对象丢掉，最多 6 条', () => {
        expect(sanitizeBlockers([{ what: ' ', why: '', workaround: '' }, null, 'x', 7])).toEqual([]);
        expect(sanitizeBlockers(Array.from({ length: 9 }, (_, i) => ({ what: `w${i}`, why: 'y' })))).toHaveLength(6);
        expect(sanitizeBlockers('不是数组')).toEqual([]);
    });

    it('图片 / 同意条款 / 说明文字那几道题挑得出来（要合并成一条卡点）', () => {
        const drops: QuestionDrop[] = [
            { index: 0, type: 'image', reason: 'unsupported_type' },
            { index: 1, type: '乱写的题型', reason: 'unsupported_type' },
            { index: 2, type: 'consent', reason: 'unsupported_type' },
            { index: 3, type: 'single', reason: 'no_options' }
        ];
        expect(toolboxDrops(drops).map(d => d.type)).toEqual(['image', 'consent']);
    });
});

describe('blankDraft：问卷还没生成的那份空壳', () => {
    it('一步、零题、一个结束页 —— 画布靠「整份零题」认出还没生成', () => {
        const d = blankDraft('zh-CN', style, '27FW 鞋类调研');
        expect(d.steps).toHaveLength(1);
        expect(d.steps[0]!.items).toEqual([]);
        expect(d.endings).toHaveLength(1);
        expect(allQuestions(d)).toHaveLength(0);
        // 标题给用户自己的说法，否则表单列表里认不出这是哪一份
        expect(tx(d.title, 'zh-CN', 'zh-CN')).toBe('27FW 鞋类调研');
    });

    it('不给标题也能建（列表里显示成未命名）', () => {
        expect(allQuestions(blankDraft('en-US', style))).toHaveLength(0);
    });
});

describe('sanitizeQuestions 丢题时要说清丢了什么（drops）', () => {
    const raw = (x: Record<string, unknown>) => ({ type: 'single', title: 't', options: ['a', 'b'], required: true, selected: true, ...x });

    it('图片 / 同意条款 / 说明文字这三种题被丢掉时，记下是第几道、什么题型', () => {
        const drops: QuestionDrop[] = [];
        const kept = sanitizeQuestions([
            raw({ id: 'q1' }),
            raw({ id: 'q2', type: 'image' }),
            raw({ id: 'q3', type: 'consent' }),
            raw({ id: 'q4', type: 'note' })
        ], drops);
        expect(kept.map(q => q.id)).toEqual(['q1']);
        expect(drops).toEqual([
            { index: 1, type: 'image', reason: 'unsupported_type' },
            { index: 2, type: 'consent', reason: 'unsupported_type' },
            { index: 3, type: 'note', reason: 'unsupported_type' }
        ]);
        // 三种全在「编辑器工具箱里自己加」那一类里，报错文案就是按这个判的
        expect(drops.every(d => (TOOLBOX_ONLY_TYPES as readonly string[]).includes(d.type))).toBe(true);
    });

    it('没题干 / 不是对象 / 选项不够，原因各自分开记', () => {
        const drops: QuestionDrop[] = [];
        sanitizeQuestions([null, raw({ title: '  ' }), raw({ options: ['only-one'] })], drops);
        expect(drops.map(d => d.reason)).toEqual(['bad_shape', 'no_title', 'no_options']);
    });

    it('不传 drops 照常能用（老调用方不受影响）', () => {
        expect(sanitizeQuestions([raw({ id: 'q1' }), raw({ type: 'image' })])).toHaveLength(1);
    });
});

describe('骨架与文字分开（结构先行）', () => {
    const multi = (id: string, opts: string[]) => aq(id, { type: 'multiple', options: opts, required: true });

    it('sanitizePlan：认不出的题目 id 丢掉，漏掉的题补到最后一步', () => {
        const plan = sanitizePlan({ steps: [{ questionIds: ['a', '不存在'] }, { questionIds: ['b'] }] }, ['a', 'b', 'c'])!;
        expect(plan.steps.map(s => s.questionIds)).toEqual([['a'], ['b', 'c']]);
    });

    it('sanitizePlan：同一道题只能出现一次', () => {
        const plan = sanitizePlan({ steps: [{ questionIds: ['a'] }, { questionIds: ['a', 'b'] }] }, ['a', 'b'])!;
        expect(plan.steps.map(s => s.questionIds)).toEqual([['a'], ['b']]);
    });

    it('sanitizeCopy：只收文字，questionIds 这种结构字段一概不认', () => {
        const copy = sanitizeCopy({
            title: 'T', steps: [{ title: 'S1', questionIds: ['乱写的'] }], ending: { title: 'E', message: 'M' },
            questions: [{ id: 'a', title: '打磨过的题干' }, { id: '不存在', title: 'x' }]
        }, ['a'])!;
        expect(copy.steps).toEqual([{ title: 'S1', description: undefined }]);
        expect(copy.questions!.map(q => q.id)).toEqual(['a']);
    });

    it('applyCopy：题干和选项措辞都能改，但选项个数必须一致', () => {
        const qs = [aq('a', { title: '原题干', options: ['x', 'y'] })];
        const copy = { title: 'T', steps: [], ending: { title: '', message: '' },
            questions: [{ id: 'a', title: '新题干', options: ['新x', '新y'] }] } as PageCopy;
        expect(applyCopy(qs, copy)[0]).toMatchObject({ title: '新题干', options: ['新x', '新y'] });

        // 个数对不上就整个不采纳 —— 条件按序号认选项，个数一变序号就指错了。
        const bad = { ...copy, questions: [{ id: 'a', options: ['只有一个'] }] } as PageCopy;
        expect(applyCopy(qs, bad)[0]!.options).toEqual(['x', 'y']);
    });

    it('mergeLayout：步按位置对齐，questionIds 永远来自骨架', () => {
        const plan: AiPlan = { steps: [{ questionIds: ['a'] }, { questionIds: ['b'] }] };
        const copy = { title: 'T', steps: [{ title: 'S1' }], ending: { title: '', message: '' } } as PageCopy;
        const l = mergeLayout(plan, copy);
        expect(l.steps.map(s => [s.title, s.questionIds])).toEqual([['S1', ['a']], ['', ['b']]]);
    });
});

describe('askWhen 与 jumps 的确定性翻译', () => {
    const multi = (id: string, opts: string[]) => aq(id, { type: 'multiple', options: opts, required: true });

    it('askWhen → showIf，条件里的选项文字换成生成出来的选项值', () => {
        const qs = [aq('newold', { options: ['首次', '复购'] }), aq('why', { askWhen: { questionId: 'newold', op: 'eq', value: '首次' } })];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['newold', 'why'] }]), 'zh-CN', style);
        const why = f.steps[0]!.items[1] as Question;
        // AI 写的是选项**文字**，而选项值是按标签生成的 slug —— 不换的话条件永远匹配不上，
        // 发布前检查会报「显示条件已失效」。
        const newold = f.steps[0]!.items[0] as Question & { options: { value: string }[] };
        expect(why.showIf).toEqual({ match: 'all', conditions: [{ questionId: 'newold', op: 'eq', value: newold.options[0]!.value }] });
        expect(lintForm(f)).toEqual([]);
    });

    it('askWhen 指向后面的题 → 丢掉（显示条件只能引用前面的）', () => {
        const qs = [aq('why', { askWhen: { questionId: 'newold', op: 'eq', value: '首次' } }), aq('newold')];
        const f = buildFormFromAi(qs, layout([{ title: 'S', questionIds: ['why', 'newold'] }]), 'zh-CN', style);
        expect((f.steps[0]!.items[0] as Question).showIf).toBeUndefined();
        expect(lintForm(f)).toEqual([]);
    });

    it('被引用 / 被继承的题自己不能带 askWhen：撞上时保引用、丢显示条件', () => {
        const qs = [
            { ...aq('gate', { options: ['是', '否'] }) },
            multi('scene', ['通勤', '运动']),
            aq('main', { optionsFrom: 'scene' })
        ];
        qs[1] = { ...qs[1]!, askWhen: { questionId: 'gate', op: 'eq', value: '是' } };
        const f = buildFormFromAi(qs, layout([
            { title: 'A', questionIds: ['gate', 'scene'] }, { title: 'B', questionIds: ['main'] }
        ]), 'zh-CN', style);
        const scene = f.steps[0]!.items[1] as Question;
        expect(scene.showIf).toBeUndefined();
        expect((f.steps[1]!.items[0] as Question & { optionsFrom?: unknown }).optionsFrom).toBeTruthy();
        expect(lintForm(f)).toEqual([]);
    });

    it('jumps → 步级跳转；往后跳落到目标步，没给目标就跳结束页', () => {
        const qs = [aq('sex', { options: ['女', '男'] }), aq('mid'), aq('profile')];
        const l = {
            ...layout([{ title: 'A', questionIds: ['sex'] }, { title: 'B', questionIds: ['mid'] }, { title: 'C', questionIds: ['profile'] }]),
            jumps: [{ fromQuestionId: 'sex', match: 'all' as const, conditions: [{ questionId: 'sex', op: 'eq' as const, value: '女' }], toQuestionId: 'profile' }]
        };
        const f = buildFormFromAi(qs, l, 'zh-CN', style);
        expect(f.steps[0]!.logic).toHaveLength(1);
        expect(f.steps[0]!.logic[0]!.goTo).toBe(f.steps[2]!.id);
        expect(lintForm(f)).toEqual([]);

        const toEnding = buildFormFromAi(qs, { ...l, jumps: [{ ...l.jumps[0]!, toQuestionId: undefined }] }, 'zh-CN', style);
        expect(toEnding.steps[0]!.logic[0]!.goTo).toBe(toEnding.endings[0]!.id);
    });
});

describe('sanitizeQuestions 对 askWhen 的处理', () => {
    const raw = (x: Record<string, unknown>) => ({ type: 'single', title: 't', options: ['a', 'b'], required: true, selected: true, ...x });

    it('askWhen 要原样留下 —— 1.18.0 漏过 optionsFrom，1.19.0 又漏了它一次', () => {
        const [q] = sanitizeQuestions([raw({ id: 'why', askWhen: { questionId: 'newold', op: 'eq', value: '首次' } })]);
        expect(q!.askWhen).toEqual({ questionId: 'newold', op: 'eq', value: '首次' });
    });

    it('op 不认识、questionId 不是字符串，一律当没写', () => {
        expect(sanitizeQuestions([raw({ id: 'a', askWhen: { questionId: 'x', op: '乱写' } })])[0]!.askWhen).toBeUndefined();
        expect(sanitizeQuestions([raw({ id: 'b', askWhen: { questionId: 7, op: 'eq' } })])[0]!.askWhen).toBeUndefined();
        expect(sanitizeQuestions([raw({ id: 'c' })])[0]!.askWhen).toBeUndefined();
    });
});

describe('条件里的选项对不上时的宽松匹配', () => {
    const show = (f: ReturnType<typeof buildFormFromAi>, si: number, qi: number) =>
        (f.steps[si]!.items[qi] as Question).showIf?.conditions[0]?.value;

    /** Q4 的选项写成「是，第一次购买」，而 AI 在条件里写「首次购买」—— 上平台实测到的。 */
    const build = (value: string) => buildFormFromAi(
        [aq('newold', { options: ['是，第一次购买', '不是，之前买过'] }), aq('why', { askWhen: { questionId: 'newold', op: 'eq', value } })],
        layout([{ title: 'S', questionIds: ['newold', 'why'] }]), 'zh-CN', style);

    it('一字不差、去标点、互相包含，三档都能对上', () => {
        const target = ((build('是，第一次购买').steps[0]!.items[0] as Question) as Question & { options: { value: string }[] }).options[0]!.value;
        for (const v of ['是，第一次购买', '是 第一次购买', '第一次购买']) {
            expect(show(build(v), 0, 1)).toBe(target);
        }
        expect(lintForm(build('第一次购买'))).toEqual([]);
    });

    it('实在对不上就原样留着，让发布前检查拦下 —— 不悄悄丢掉分支', () => {
        const f = build('完全无关的说法');
        expect(show(f, 0, 1)).toBe('完全无关的说法');
        expect(lintForm(f).map(i => i.code)).toContain('SHOW_IF_CONDITION_INVALID');
    });
});

describe('条件按序号认选项 —— 扛得住第二步润色措辞', () => {
    const show = (f: ReturnType<typeof buildFormFromAi>) => (f.steps[0]!.items[1] as Question).showIf?.conditions[0]?.value;
    const valueOf = (f: ReturnType<typeof buildFormFromAi>, i: number) =>
        ((f.steps[0]!.items[0] as Question) as Question & { options: { value: string }[] }).options[i]!.value;

    /** 第 ① 步写的选项是「第一次购买 / 回购」，条件指第 0 项。 */
    const build = (optionsAfterCopy: string[], askWhen: AiQuestion['askWhen']) => {
        const qs = [aq('newold', { options: ['第一次购买', '回购'] }), aq('why', { askWhen })];
        const copy = { title: 'T', steps: [{ title: 'S' }], ending: { title: '', message: '' },
            questions: [{ id: 'newold', options: optionsAfterCopy }] } as PageCopy;
        return buildFormFromAi(applyCopy(qs, copy), layout([{ title: 'S', questionIds: ['newold', 'why'] }]), 'zh-CN', style);
    };

    it('第二步把选项润色成另一种说法，条件照样指得准（靠序号）', () => {
        const f = build(['是，第一次购买这个品牌', '不是，之前买过'], { questionId: 'newold', op: 'eq', optionIndex: 0, value: '第一次购买' });
        expect(show(f)).toBe(valueOf(f, 0));
        expect(lintForm(f)).toEqual([]);
    });

    it('选项没被改动时按原文对，序号写歪了也救得回来', () => {
        const f = build(['第一次购买', '回购'], { questionId: 'newold', op: 'eq', optionIndex: 1, value: '第一次购买' });
        expect(show(f)).toBe(valueOf(f, 0));
    });

    it('只给序号、不给原文也能用', () => {
        const f = build(['是，第一次买', '买过了'], { questionId: 'newold', op: 'eq', optionIndex: 1 });
        expect(show(f)).toBe(valueOf(f, 1));
    });

    it('序号越界、原文也对不上 → 留着让发布前检查拦，不悄悄丢掉分支', () => {
        const f = build(['是，第一次买', '买过了'], { questionId: 'newold', op: 'eq', optionIndex: 9, value: '完全无关的说法' });
        expect(lintForm(f).map(i => i.code)).toContain('SHOW_IF_CONDITION_INVALID');
    });
});
