// 照 survey-form tests/shared/formName.test.ts（Kumi：表单列表用资产名；未发布改动的判定在 server/forms/service.ts，aiPatch 不搬）。
import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import { formName } from '../shared/forms/form.ts';
import { form, q, step } from './helpers/form-fixtures.ts';

describe('form name (admin-only, separate from the public title)', () => {
    it('falls back to the default-locale title until a name is set', () => {
        const f = form([step('s1', [q.text('a')])]);
        expect(formName(f)).toBe('form');
        f.name = '  Internal name  ';
        expect(formName(f)).toBe('Internal name');
        expect(f.title['zh-CN']).toBe('form');
        f.name = '   ';
        expect(formName(f)).toBe('form');
    });

});

import { normalizeForm } from '../shared/forms/form.ts';
import { repairForm, editableOf } from '../shared/forms/aiEdit.ts';
import { buildFormFromAi, defaultStyle } from '../shared/forms/ai.ts';

describe('form name stays independent of the title and of AI', () => {
    it('a form without a name gets one fixed from its title, so later title edits do not move it', () => {
        const f = normalizeForm(form([step('s1', [q.text('a')])]));
        expect(f.name).toBe('form');
        const edited = normalizeForm({ ...f, title: { 'zh-CN': 'New public title' } });
        expect(formName(edited)).toBe('form');
    });

    it('AI edits keep the name, even when the AI rewrites the title or tries to set a name', () => {
        const f = normalizeForm({ ...form([step('s1', [q.text('a')])]), name: 'Admin name' });
        const raw = { ...editableOf(f), title: { 'zh-CN': 'AI title' }, name: 'AI name' };
        const out = repairForm(f, raw);
        expect(out.name).toBe('Admin name');
        expect(out.title['zh-CN']).toBe('AI title');
    });

    it('AI 新建：后台名称用 AI 写的标题，不是用户那段 brief', () => {
        // 前端建表单时不传 name（web/src/create/AiCreate.tsx），由 normalizeForm 用标题定下来。
        // 以前传的是 brief 第一行截 40 字，列表里同一个模板建几份就全是一样的长名字。
        const def = buildFormFromAi(
            [{ id: 'q1', type: 'text', title: 'Q', required: false, selected: true } as never],
            { title: '健身房会员年度满意度调研', steps: [{ title: 'S', questionIds: ['q1'] }], ending: { title: 'E', message: 'M' } },
            'zh-CN', defaultStyle('default'));
        expect(def.name).toBeUndefined();
        expect(formName(normalizeForm(def))).toBe('健身房会员年度满意度调研');
    });

    it('AI create does not write a form description', () => {
        const def = buildFormFromAi(
            [{ id: 'q1', type: 'text', title: 'Q', required: false, selected: true } as never],
            { title: 'T', description: 'AI intro paragraph', steps: [{ title: 'S', questionIds: ['q1'] }], ending: { title: 'E', message: 'M' } },
            'zh-CN', defaultStyle('default'));
        expect(def.description).toBeUndefined();
    });
});
