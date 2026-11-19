// 照 survey-form tests/shared/shopifyPush.test.ts（Kumi：ShopifySync 多一个 integrationId，用工作空间里哪个 Shopify 集成）。
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import { defaultSettings, normalizeForm, type Answers, type FormDef, type Question } from '../shared/forms/form.ts';
import {
    looksLikeEmail, maskEmail, normalizeShopDomain, normalizeShopifySync, sanitizeTag, uniqueTags, type ShopifySync
} from '../shared/forms/shopify.ts';
import { allowedTargets, bindingIssue, planShopifyPush, pruneShopifySync, syncIssues } from '../shared/forms/shopifyPush.ts';
import { form, opt, q, step } from './helpers/form-fixtures.ts';

function withSync(questions: Question[], sync: Partial<ShopifySync>): FormDef {
    const f = form([step('s1', questions)]);
    return {
        ...f,
        settings: {
            ...defaultSettings(),
            shopify: { enabled: true, emailQuestionId: 'q_mail', createIfMissing: false, constTags: [], bindings: [], pushTestData: false, ...sync } as ShopifySync
        }
    };
}

const mail = q.email('mail');

describe('shopify 小工具', () => {
    it('标签清洗：逗号换空格、合并空白、截 255', () => {
        expect(sanitizeTag(' a, b，c ')).toBe('a b c');
        expect(sanitizeTag('  ,, ')).toBeNull();
        expect(sanitizeTag('x'.repeat(300))).toHaveLength(255);
    });

    it('标签去重不分大小写，保持顺序', () => {
        expect(uniqueTags(['VIP', 'vip', ' new ', 'New', ''])).toEqual(['VIP', 'new']);
    });

    it('邮箱粗校验', () => {
        expect(looksLikeEmail('a@b.co')).toBe(true);
        for (const bad of ['', 'a', 'a@b', 'a@@b.co', '@b.co', 'a@.b.co', 'a@b.co.', 'a b@c.co']) expect(looksLikeEmail(bad)).toBe(false);
    });

    it('店铺域名归一，只认 myshopify.com', () => {
        expect(normalizeShopDomain('https://My-Shop.myshopify.com/admin/settings')).toBe('my-shop.myshopify.com');
        expect(normalizeShopDomain('shop.myshopify.com/')).toBe('shop.myshopify.com');
        expect(normalizeShopDomain('shop.example.com')).toBeNull();
        expect(normalizeShopDomain('evil.com/x.myshopify.com')).toBeNull();
        expect(normalizeShopDomain('a.b.myshopify.com')).toBeNull();
    });

    it('邮箱脱敏', () => {
        expect(maskEmail('hello@example.com')).toBe('h***@example.com');
        expect(maskEmail('bad')).toBe('***');
    });

    it('normalizeShopifySync 丢掉不合法的绑定和字段', () => {
        const s = normalizeShopifySync({
            enabled: true, emailQuestionId: 'q_mail', constTags: ['A', 'a', 'b,c'], extra: 1,
            bindings: [
                { questionId: 'q1', target: { kind: 'tag', prefix: 'p,', byChoice: { a: ['x', ''], b: [] } } },
                { questionId: 'q2', target: { kind: 'metafield', namespace: 'custom', key: 'k', type: 'bad' } },
                { questionId: 'q3', target: { kind: 'metafield', namespace: 'custom', key: 'size', type: 'number_integer' } },
                { questionId: '', target: { kind: 'tag' } }
            ]
        });
        expect(s).toEqual({
            enabled: true, integrationId: '', emailQuestionId: 'q_mail', createIfMissing: false, constTags: ['A', 'b c'],
            bindings: [
                { questionId: 'q1', target: { kind: 'tag', prefix: 'p ', byChoice: { a: ['x'] } } },
                { questionId: 'q3', target: { kind: 'metafield', namespace: 'custom', key: 'size', type: 'number_integer' } }
            ],
            pushTestData: false
        });
        expect(normalizeShopifySync(null)).toBeUndefined();
        expect(normalizeShopifySync({ enabled: true, pushTestData: true })?.pushTestData).toBe(true);
        expect(normalizeShopifySync({ enabled: true, pushTestData: 'yes' })?.pushTestData).toBe(false);
    });

    it('normalizeForm 整理 settings.shopify，没有时保持缺省', () => {
        const f = form([step('s1', [mail])]);
        expect(normalizeForm(f).settings.shopify).toBeUndefined();
        const raw = { ...f, settings: { ...f.settings, shopify: { enabled: 'yes', bindings: 'x' } } } as unknown as FormDef;
        expect(normalizeForm(raw).settings.shopify).toEqual({ enabled: false, integrationId: '', emailQuestionId: '', createIfMissing: false, constTags: [], bindings: [], pushTestData: false });
    });
});

describe('allowedTargets：题型 → 能推到哪', () => {
    it('选择题能打标签，单选写单行文本，多选写列表', () => {
        expect(allowedTargets(q.single('s'))).toEqual({ tag: true, metafieldTypes: ['single_line_text_field', 'multi_line_text_field'] });
        expect(allowedTargets(q.multiple('m')).metafieldTypes).toContain('list.single_line_text_field');
        expect(allowedTargets(q.image('i', ['a'], { multiple: true })).metafieldTypes).toContain('list.single_line_text_field');
    });
    it('数值题能打标签和写数字', () => {
        expect(allowedTargets(q.nps('n'))).toEqual({ tag: true, metafieldTypes: ['number_integer', 'number_decimal', 'single_line_text_field'] });
    });
    it('自由文本不能打标签；邮箱、矩阵什么都不能推', () => {
        expect(allowedTargets(q.text('t')).tag).toBe(false);
        expect(allowedTargets(q.email('e'))).toEqual({ tag: false, metafieldTypes: [] });
        expect(allowedTargets(q.matrix('x'))).toEqual({ tag: false, metafieldTypes: [] });
        expect(allowedTargets(q.consent('c'))).toEqual({ tag: true, metafieldTypes: ['boolean'] });
        expect(allowedTargets(q.date('d')).metafieldTypes).toEqual(['date', 'single_line_text_field']);
    });
});

describe('planShopifyPush', () => {
    it('没开 / 没选邮箱题时返回 null（不推）', () => {
        const f = form([step('s1', [mail])]);
        expect(planShopifyPush(f, { mail: 'a@b.co' })).toBeNull();
        expect(planShopifyPush(withSync([mail], { enabled: false }), { mail: 'a@b.co' })).toBeNull();
        expect(planShopifyPush(withSync([mail], { emailQuestionId: '' }), { mail: 'a@b.co' })).toBeNull();
    });

    it('没留邮箱 / 邮箱不对 → 跳过', () => {
        const f = withSync([mail], { constTags: ['x'] });
        expect(planShopifyPush(f, {})!.skipReason).toBe('no_email');
        expect(planShopifyPush(f, { mail: 'nope' })!.skipReason).toBe('invalid_email');
    });

    it('什么都不写、也不新建 → nothing_to_write；开了新建就照样推', () => {
        expect(planShopifyPush(withSync([mail], {}), { mail: 'a@b.co' })!.skipReason).toBe('nothing_to_write');
        const p = planShopifyPush(withSync([mail], { createIfMissing: true }), { mail: ' a@b.co ' })!;
        expect(p.skipReason).toBeNull();
        expect(p.email).toBe('a@b.co');
    });

    it('选择题：有映射用映射，没映射用前缀 + 选项文字；固定标签在最前；不分大小写去重', () => {
        const color = q.multiple('color', ['red', 'blue', 'green']);
        const f = withSync([mail, color], {
            constTags: ['Campaign'],
            bindings: [{ questionId: 'q_color', target: { kind: 'tag', prefix: 'c_', byChoice: { red: ['warm', 'CAMPAIGN'] } } }]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co', color: ['red', 'blue'] })!;
        expect(p.tags).toEqual(['Campaign', 'warm', 'c_blue']);
        expect(p.skipReason).toBeNull();
    });

    it('「其他」里手填的文字不进标签，但会写进文本字段', () => {
        const pick = q.single('pick', [], { options: [opt('a'), opt('other', { isOther: true, allowOther: true })] });
        const f = withSync([mail, pick], {
            bindings: [
                { questionId: 'q_pick', target: { kind: 'tag' } },
                { questionId: 'q_pick', target: { kind: 'metafield', namespace: 'custom', key: 'pick', type: 'single_line_text_field' } }
            ]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co', pick: 'other', pick_other: '我自己写的' })!;
        expect(p.tags).toEqual(['other']);
        expect(p.metafields).toEqual([{ namespace: 'custom', key: 'pick', type: 'single_line_text_field', value: 'other, 我自己写的' }]);
    });

    it('数值题打「前缀 + 数字」标签，写数字字段', () => {
        const nps = q.nps('nps');
        const f = withSync([mail, nps], {
            bindings: [
                { questionId: 'q_nps', target: { kind: 'tag', prefix: 'nps_' } },
                { questionId: 'q_nps', target: { kind: 'metafield', namespace: 'custom', key: 'nps', type: 'number_integer' } }
            ]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co', nps: 9 })!;
        expect(p.tags).toEqual(['nps_9']);
        expect(p.metafields[0]!.value).toBe('9');
    });

    it('取值换算：列表、小数、日期、布尔、多行', () => {
        const color = q.multiple('color', ['red', 'blue']);
        const num = q.number('num');
        const day = q.date('day');
        const ok = q.consent('ok');
        const note = q.textarea('note');
        const mf = (questionId: string, key: string, type: string, byChoice?: Record<string, string>) =>
            ({ questionId, target: { kind: 'metafield', namespace: 'custom', key, type, ...(byChoice ? { byChoice } : {}) } }) as ShopifySync['bindings'][number];
        const f = withSync([mail, color, num, day, ok, note], {
            bindings: [
                mf('q_color', 'colors', 'list.single_line_text_field', { red: '红' }),
                mf('q_num', 'amount', 'number_decimal'),
                mf('q_day', 'day', 'date'),
                mf('q_ok', 'agreed', 'boolean'),
                mf('q_note', 'note', 'multi_line_text_field')
            ]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co', color: ['red', 'blue'], num: 1.5, day: '2026-11-03', ok: true, note: '第一行\n第二行' })!;
        expect(Object.fromEntries(p.metafields.map(m => [m.key, m.value]))).toEqual({
            colors: '["红","blue"]', amount: '1.5', day: '2026-11-03', agreed: 'true', note: '第一行\n第二行'
        });
        expect(p.issues).toEqual([]);
    });

    it('换算失败记 invalid_value，不影响其它绑定', () => {
        const num = q.number('num');
        const f = withSync([mail, num], {
            constTags: ['x'],
            bindings: [{ questionId: 'q_num', target: { kind: 'metafield', namespace: 'custom', key: 'n', type: 'number_integer' } }]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co', num: 1.5 })!;
        expect(p.metafields).toEqual([]);
        expect(p.issues).toEqual([{ questionId: 'q_num', code: 'invalid_value', target: 'custom.n' }]);
        expect(p.tags).toEqual(['x']);
    });

    it('题目被删 / 题型不兼容的绑定记 issue 并跳过；没答的题不写', () => {
        const text = q.text('t');
        const f = withSync([mail, text], {
            constTags: ['x'],
            bindings: [
                { questionId: 'q_gone', target: { kind: 'tag' } },
                { questionId: 'q_t', target: { kind: 'tag' } },
                { questionId: 'q_t', target: { kind: 'metafield', namespace: 'custom', key: 't', type: 'single_line_text_field' } }
            ]
        });
        const p = planShopifyPush(f, { mail: 'a@b.co' } as Answers)!;
        expect(p.issues.map(i => i.code)).toEqual(['question_missing', 'incompatible']);
        expect(p.metafields).toEqual([]);
    });

    it('同一个字段被绑两次，后面的覆盖前面的', () => {
        const a = q.text('a');
        const b = q.text('b');
        const target = { kind: 'metafield', namespace: 'custom', key: 'same', type: 'single_line_text_field' } as const;
        const f = withSync([mail, a, b], { bindings: [{ questionId: 'q_a', target }, { questionId: 'q_b', target }] });
        const p = planShopifyPush(f, { mail: 'a@b.co', a: 'A', b: 'B' })!;
        expect(p.metafields).toEqual([{ namespace: 'custom', key: 'same', type: 'single_line_text_field', value: 'B' }]);
    });
});

describe('配置健康度', () => {
    it('bindingIssue', () => {
        const f = withSync([mail, q.text('t')], {});
        expect(bindingIssue(f, { questionId: 'q_x', target: { kind: 'tag' } })).toBe('question_missing');
        expect(bindingIssue(f, { questionId: 'q_t', target: { kind: 'tag' } })).toBe('incompatible');
        expect(bindingIssue(f, { questionId: 'q_t', target: { kind: 'metafield', namespace: 'custom', key: 'k', type: 'single_line_text_field' } })).toBeNull();
    });

    it('syncIssues', () => {
        expect(syncIssues(withSync([q.text('t')], { emailQuestionId: '' }))).toEqual(['no_email_question', 'nothing_bound']);
        expect(syncIssues(withSync([mail], { emailQuestionId: '' }))).toEqual(['email_not_chosen', 'nothing_bound']);
        expect(syncIssues(withSync([mail], { emailQuestionId: 'q_gone', constTags: ['x'] }))).toEqual(['email_question_missing']);
        expect(syncIssues(withSync([mail], { createIfMissing: true }))).toEqual([]);
    });
});

describe('pruneShopifySync：删题后清理推送配置', () => {
    const nps = q.nps('score');

    it('去掉指向已删题目的规则；认顾客的邮箱题被删就清空', () => {
        const def = withSync([nps], {
            bindings: [{ questionId: nps.id, target: { kind: 'tag' } }, { questionId: 'q_gone', target: { kind: 'tag' } }]
        });
        const out = pruneShopifySync(def);
        expect(out.settings.shopify?.bindings).toEqual([{ questionId: nps.id, target: { kind: 'tag' } }]);
        expect(out.settings.shopify?.emailQuestionId).toBe('');
        expect(def.settings.shopify?.bindings).toHaveLength(2);
    });

    it('没有要清理的返回原对象', () => {
        const def = withSync([mail, nps], { bindings: [{ questionId: nps.id, target: { kind: 'tag' } }] });
        expect(pruneShopifySync(def)).toBe(def);
        const none = form([step('s1', [mail])]);
        expect(pruneShopifySync(none)).toBe(none);
    });
});
