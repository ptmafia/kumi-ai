/**
 * 一份能通过校验的示例答案（照 survey-form backend/src/public.ts sampleAnswers）：每道题都答上，
 * 选择题取第一个普通选项（不选「其他」、不选互斥项），多选按最少选几项，文字按最短字数，数值取合法值。
 * 两处用：发布面「提交接口」的调用示例（src/features/forms/publish/snippets.ts）、「发送测试答卷」（server/forms/public.ts testSubmission）。
 */
import { allQuestions, type Answers, type ChoiceOption, type FormDef, type Question } from './form.ts';

const plain = (options: ChoiceOption[]) => {
    const ok = options.filter(o => !o.isOther && !o.exclusive);
    return ok.length ? ok : options;
};

export function sampleAnswer(q: Question, today = new Date()): Answers[string] | undefined {
    switch (q.type) {
        case 'single':
        case 'dropdown':
            return plain(q.options)[0]?.value;
        case 'image': {
            const o = plain(q.options)[0];
            return o ? (q.multiple ? [o.value] : o.value) : undefined;
        }
        case 'multiple':
            return plain(q.options).slice(0, Math.max(1, q.minSelect ?? 1)).map(o => o.value);
        case 'nps':
            return 9;
        case 'rating':
            return q.max;
        case 'scale':
            return q.max;
        case 'number':
            return q.min ?? q.max ?? 1;
        case 'matrix':
            return Object.fromEntries(q.rows.map(r => [r.value, q.columns[q.columns.length - 1]?.value ?? '']));
        case 'text':
        case 'textarea':
            return 'test'.padEnd(Math.max(4, q.minLength ?? 0), '.');
        case 'email':
            return 'test@example.com';
        case 'phone':
            return '+81 3 1234 5678';
        case 'date':
            return today.toISOString().slice(0, 10);
        case 'consent':
            return true;
    }
}

export function sampleAnswers(def: FormDef): Answers {
    const a: Answers = {};
    for (const { q } of allQuestions(def)) {
        const v = sampleAnswer(q);
        if (v !== undefined) a[q.key] = v;
    }
    return a;
}
