/**
 * 测试用的表单构造器：id / key 全部写死，结果可预期（不用 createQuestion 的随机 id）。
 */
import {
    defaultSettings, defaultTheme,
    type ChoiceOption, type Condition, type Ending, type FormDef, type LogicRule, type Question, type Step, type StepItem
} from '../../shared/forms/form.ts';

export const T = (s: string) => ({ 'zh-CN': s });

export function opt(value: string, extra: Partial<ChoiceOption> = {}): ChoiceOption {
    return { id: `o_${value}`, value, label: T(value), ...extra };
}

type Q<K extends Question['type']> = Extract<Question, { type: K }> extends never ? Question & { type: K } : Extract<Question, { type: K }>;
type Extra<K extends Question['type']> = Partial<Omit<Q<K>, 'type'>>;

const base = (key: string) => ({ kind: 'question' as const, id: `q_${key}`, key, title: T(key), required: false });

export const q = {
    single: (key: string, values: string[] = ['a', 'b', 'c'], extra: Extra<'single'> = {}): Question =>
        ({ ...base(key), type: 'single', options: values.map(v => opt(v)), ...extra }) as Question,
    dropdown: (key: string, values: string[] = ['a', 'b'], extra: Extra<'dropdown'> = {}): Question =>
        ({ ...base(key), type: 'dropdown', options: values.map(v => opt(v)), ...extra }) as Question,
    multiple: (key: string, values: string[] = ['a', 'b', 'c'], extra: Extra<'multiple'> = {}): Question =>
        ({ ...base(key), type: 'multiple', options: values.map(v => opt(v)), minSelect: null, maxSelect: null, ...extra }) as Question,
    image: (key: string, values: string[] = ['i1', 'i2'], extra: Extra<'image'> = {}): Question =>
        ({ ...base(key), type: 'image', options: values.map(v => opt(v)), multiple: false, showLabels: true, ...extra }) as Question,
    nps: (key: string, extra: Extra<'nps'> = {}): Question =>
        ({ ...base(key), type: 'nps', lowLabel: T('low'), highLabel: T('high'), ...extra }) as Question,
    rating: (key: string, max = 5, extra: Extra<'rating'> = {}): Question =>
        ({ ...base(key), type: 'rating', max, ...extra }) as Question,
    scale: (key: string, min = 1, max = 5, extra: Extra<'scale'> = {}): Question =>
        ({ ...base(key), type: 'scale', min, max, lowLabel: T('l'), highLabel: T('h'), ...extra }) as Question,
    matrix: (key: string, rows = ['r1', 'r2'], cols = ['1', '2', '3'], extra: Extra<'matrix'> = {}): Question =>
        ({ ...base(key), type: 'matrix', rows: rows.map(v => ({ id: `r_${v}`, value: v, label: T(v) })), columns: cols.map(v => ({ id: `c_${v}`, value: v, label: T(v) })), ...extra }) as Question,
    text: (key: string, extra: Extra<'text'> = {}): Question =>
        ({ ...base(key), type: 'text', minLength: null, maxLength: null, ...extra }) as Question,
    textarea: (key: string, extra: Extra<'textarea'> = {}): Question =>
        ({ ...base(key), type: 'textarea', minLength: null, maxLength: null, ...extra }) as Question,
    email: (key: string, extra: Extra<'email'> = {}): Question => ({ ...base(key), type: 'email', ...extra }) as Question,
    phone: (key: string, extra: Extra<'phone'> = {}): Question => ({ ...base(key), type: 'phone', ...extra }) as Question,
    number: (key: string, extra: Extra<'number'> = {}): Question =>
        ({ ...base(key), type: 'number', min: null, max: null, ...extra }) as Question,
    date: (key: string, extra: Extra<'date'> = {}): Question => ({ ...base(key), type: 'date', ...extra }) as Question,
    consent: (key: string, extra: Extra<'consent'> = {}): Question => ({ ...base(key), type: 'consent', ...extra }) as Question
};

export function step(id: string, items: StepItem[], logic: LogicRule[] = []): Step {
    return { id, title: T(id), items, logic };
}

export function rule(goTo: string, conditions: Condition[], match: 'all' | 'any' = 'all', id = `r_${goTo}`): LogicRule {
    return { id, match, conditions, goTo };
}

export function ending(id: string, extra: Partial<Ending> = {}): Ending {
    return { id, title: T(id), message: T(id), redirectUrl: null, ...extra };
}

export function form(steps: Step[], endings: Ending[] = [ending('e1')], extra: Partial<FormDef> = {}): FormDef {
    return {
        schema: 1, title: T('form'), defaultLocale: 'zh-CN', locales: ['zh-CN'],
        steps, endings, theme: defaultTheme(), settings: defaultSettings(), events: [], ...extra
    };
}
