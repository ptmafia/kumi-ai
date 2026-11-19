// 照 survey-form tests/shared/rtl.test.ts（画布部分改成 Kumi 的编辑器结构）。
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import {
    BLOCK_DEFAULTS, CONSENT_EXAMPLE, createBlankForm, createEnding, createNote, createQuestion, createStep, createWelcome,
    dirOf, isRtlLocale, LOCALES, matchLocale, normalizeForm, OTHER_LABEL, type FormDef, type QuestionType
} from '../shared/forms/form.ts';
import { toQuestion } from '../shared/forms/ai.ts';
import { sys, type SysKey } from '../server/forms/runtime/src/i18n.ts';
import { CSS } from '../server/forms/runtime/src/style.ts';
import { form } from './helpers/form-fixtures.ts';

describe('阿拉伯语：语言与方向', () => {
    it('只有阿拉伯语是从右往左', () => {
        expect(isRtlLocale('ar')).toBe(true);
        expect(dirOf('ar')).toBe('rtl');
        for (const l of LOCALES.filter(x => x !== 'ar')) expect(dirOf(l)).toBe('ltr');
        expect(dirOf(null)).toBe('ltr');
    });
    it('浏览器 / 网页语言 ar-SA、ar-AE、ar 都落到 ar', () => {
        for (const tag of ['ar', 'ar-SA', 'ar-ae', 'AR_KW']) expect(matchLocale(tag, ['en-US', 'ar'])).toBe('ar');
        expect(matchLocale('ar-SA', ['en-US'])).toBeNull();
    });
    it('normalizeForm 保留阿拉伯语，可以当默认语言', () => {
        const f = normalizeForm({ ...form([]), locales: ['en-US', 'ar'], defaultLocale: 'ar' } as unknown as FormDef);
        expect(f.defaultLocale).toBe('ar');
        expect(f.locales).toEqual(['ar', 'en-US']);
    });
});

describe('阿拉伯语：填写端系统文案', () => {
    // 每个 key 都有阿拉伯语由类型保证（Dict = Record<SysKey, string>）；这里抽查不是英语原文、数字写法。
    const all: SysKey[] = ['next', 'back', 'submit', 'submitting', 'stepOf', 'requiredMark', 'chooseUpTo', 'chooseAtLeast', 'chooseRange',
        'redirecting', 'fixErrors', 'required', 'too_few', 'too_many', 'too_short', 'too_long', 'out_of_range', 'other_required', 'doneMessage'];
    it('不回退到英语', () => {
        for (const k of all) {
            const s = sys('ar', k);
            expect(s).not.toBe('');
            expect(s).not.toBe(sys('en-US', k));
        }
    });
    it('数字一律 0–9，不用阿拉伯-印度数字', () => {
        expect(sys('ar', 'stepOf', { x: 2, y: 5 })).toBe('الخطوة 2 من 5');
        expect(sys('ar', 'out_of_range', { min: 0, max: 10 })).toContain('0');
        for (const k of all) expect(sys('ar', k, { x: 1, y: 2, min: 1, max: 3, n: 3, opt: 'x' })).not.toMatch(/[٠-٩۰-۹]/);
    });
});

describe('RTL：样式不写死左右', () => {
    // 写死方向的写法：margin/padding/border-left|right、left:/right:、text-align: left|right。
    const PHYSICAL = /(margin|padding|border)-(left|right)\s*:|(^|[\s;{])(left|right)\s*:|text-align:\s*(left|right)/;
    const offenders = (css: string, allowed: RegExp[]) => css.split('\n').filter(l => PHYSICAL.test(l) && !allowed.some(a => a.test(l)));

    it('填写端（runtime/src/style.ts）', () => {
        // 小方框里的勾是居中定位，不随方向翻转。
        expect(offenders(CSS, [/\.mk\.sq::after/])).toEqual([]);
    });
    // Kumi 的编辑器画布就是填写端渲染器（server/forms/runtime/src/editor.ts 套一层），上面那条已经覆盖；
    // 编辑器面板跟界面语言走（中英日），不翻转。内容输入框按内容语言设 dir，见 src/features/forms/editor/fields.tsx。
    it('编辑器里的内容输入框按语言设方向', () => {
        const src = readFileSync(new URL('../src/features/forms/editor/fields.tsx', import.meta.url), 'utf8');
        expect(src).toMatch(/dirOf\(/);
    });
});

describe('内置默认文字：每种语言都要有', () => {
    // 缺了某种语言，那种语言的表单里新加的题会冒出别的语言（AI 生成时甚至会退到中文）。
    const TYPES: QuestionType[] = ['single', 'multiple', 'dropdown', 'image', 'nps', 'rating', 'scale', 'matrix',
        'text', 'textarea', 'email', 'phone', 'number', 'date', 'consent'];
    /** 找出所有「带 en-US 的文字对象」里缺语言的地方。 */
    const gaps = (v: unknown, path: string, out: string[] = []): string[] => {
        if (!v || typeof v !== 'object') return out;
        const o = v as Record<string, unknown>;
        if (typeof o['en-US'] === 'string') {
            for (const l of LOCALES) if (typeof o[l] !== 'string' || !o[l]) out.push(`${path} 缺 ${l}`);
            return out;
        }
        for (const [k, x] of Object.entries(o)) gaps(x, `${path}.${k}`, out);
        return out;
    };
    it('新建题目、步骤、说明块、结束页、开始页、展示块、空白表单', () => {
        const all = {
            ...Object.fromEntries(TYPES.map(t => [t, createQuestion(t, 'q1')])),
            step: createStep(1), note: createNote(), ending: createEnding(), welcome: createWelcome(),
            blocks: BLOCK_DEFAULTS, other: OTHER_LABEL, consent: CONSENT_EXAMPLE, blank: createBlankForm('en-US')
        };
        expect(gaps(all, '')).toEqual([]);
    });
    it('阿拉伯语的默认文字数字是 0–9', () => {
        expect(createStep(3).title.ar).toBe('الخطوة 3');
        expect(JSON.stringify(TYPES.map(t => createQuestion(t, 'q1')))).not.toMatch(/[٠-٩]/);
    });
});

describe('AI 生成阿拉伯语题目', () => {
    const base = { id: 'a1', title: 'سؤال', required: true, purpose: '', selected: true };
    it('最后一项是「أخرى」时设成「其他」选项', () => {
        for (const other of ['أخرى', 'أخرى (يرجى التحديد)', 'غير ذلك']) {
            const q = toQuestion({ ...base, type: 'single', options: ['نعم', 'لا', other] }, 'q1', 'ar');
            const last = q.kind === 'question' && 'options' in q ? q.options[q.options.length - 1] : undefined;
            expect(last?.isOther, other).toBe(true);
        }
        const q = toQuestion({ ...base, type: 'single', options: ['نعم', 'لا'] }, 'q1', 'ar');
        expect('options' in q && q.options.some(o => o.isOther)).toBe(false);
    });
    it('AI 没给 NPS 两端说明时用阿拉伯语默认，不退到中文', () => {
        const q = toQuestion({ ...base, type: 'nps' }, 'q1', 'ar');
        expect(q.type === 'nps' && q.lowLabel.ar).toBe('غير محتمل إطلاقًا');
        expect(q.type === 'nps' && q.highLabel.ar).toBe('محتمل للغاية');
    });
});
