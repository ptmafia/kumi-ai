import { describe, it } from 'node:test';
import { expect } from './helpers/expect.ts';
import { normalizeForm, showsDescription, type NoteBlock } from '../shared/forms/form.ts';
import { editableOf, repairForm } from '../shared/forms/aiEdit.ts';
import { form, q, step } from './helpers/form-fixtures.ts';

describe('showsDescription: form / step / question descriptions are separate, old forms keep their setting', () => {
    it('defaults to shown; the old all-in-one switch still applies until a separate one is set', () => {
        const f = form([step('s1', [q.text('a')])]);
        expect(['form', 'step', 'question'].map(k => showsDescription(f.theme, k as never))).toEqual([true, true, true]);
        f.theme.showDescriptions = false;
        expect(['form', 'step', 'question'].map(k => showsDescription(f.theme, k as never))).toEqual([false, false, false]);
        f.theme.showQuestionDescription = true;
        expect(['form', 'step', 'question'].map(k => showsDescription(f.theme, k as never))).toEqual([false, false, true]);
    });
});

describe('note size and colour survive AI edits', () => {
    it('keeps the original size / colour when the AI does not mention them, and takes valid new ones', () => {
        const note: NoteBlock = { kind: 'note', id: 'n1', content: { 'zh-CN': 'hi' }, size: 'lg', color: 'accent' };
        const f = normalizeForm(form([step('s1', [note, q.text('a')])]));
        const raw = structuredClone(editableOf(f)) as unknown as { steps: Array<{ items: Array<Record<string, unknown>> }> };
        delete raw.steps[0]!.items[0]!.size; delete raw.steps[0]!.items[0]!.color;
        expect(repairForm(f, raw).steps[0]!.items[0]).toMatchObject({ size: 'lg', color: 'accent' });
        raw.steps[0]!.items[0]!.size = 'sm'; raw.steps[0]!.items[0]!.color = '#FF0000';
        expect(repairForm(f, raw).steps[0]!.items[0]).toMatchObject({ size: 'sm', color: '#FF0000' });
    });
});

import { progressTtlMs } from '../shared/forms/form.ts';

describe('progressTtlMs', () => {
    it('defaults to 7 days, supports 14 / 30 days and forever, ignores unknown values', () => {
        const day = 24 * 3600 * 1000;
        expect(progressTtlMs({})).toBe(7 * day);
        expect(progressTtlMs({ progressDays: 14 })).toBe(14 * day);
        expect(progressTtlMs({ progressDays: 30 })).toBe(30 * day);
        expect(progressTtlMs({ progressDays: 0 })).toBe(Infinity);
        expect(progressTtlMs({ progressDays: 99 as never })).toBe(7 * day);
    });
});
