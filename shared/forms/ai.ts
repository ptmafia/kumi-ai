/**
 * AI 创建表单 —— 前后端共用的类型与组装逻辑。
 *
 * 两步：
 *   1. 问题设计：AI 按诉求给出一组候选问题（AiQuestion），用户勾选、改写。
 *   2. 生成页面：AI 只决定「页面怎么排」（PageLayout：标题、分几步、结束语），
 *      题目本身用第 1 步确认过的内容，由 buildFormFromAi 确定性地组装成 FormDef ——
 *      这样用户确认过的题目不会在第 2 步被 AI 悄悄改掉。
 */

import {
    createEnding, createQuestion, createStep, defaultSettings, defaultTheme, newId,
    type FormDef, type Locale, type LText, type Question, type QuestionType, type Theme
} from './form.ts';

/** AI 可以出的题型（图片选择、同意勾选需要额外素材或法务文本，不让 AI 出）。 */
export const AI_QUESTION_TYPES = [
    'single', 'multiple', 'dropdown', 'nps', 'rating', 'scale', 'matrix',
    'text', 'textarea', 'email', 'phone', 'number', 'date'
] as const satisfies readonly QuestionType[];
export type AiQuestionType = (typeof AI_QUESTION_TYPES)[number];

export function isAiQuestionType(v: unknown): v is AiQuestionType {
    return typeof v === 'string' && (AI_QUESTION_TYPES as readonly string[]).includes(v);
}

export interface AiQuestion {
    id: string;
    type: AiQuestionType;
    title: string;
    description?: string;
    /** single / multiple / dropdown 的选项；matrix 的列（不给就用 5 级满意度）。 */
    options?: string[];
    /** matrix 的行（要评价的各个方面）。 */
    rows?: string[];
    /** scale / nps 两端的说明。 */
    lowLabel?: string;
    highLabel?: string;
    required: boolean;
    /** 为什么问这一题：这题的答案能帮用户判断什么。 */
    purpose: string;
    /** 用户是否保留这一题。 */
    selected: boolean;
}

export interface PageLayout {
    title: string;
    description?: string;
    steps: Array<{ title: string; description?: string; questionIds: string[] }>;
    ending: { title: string; message: string };
}

/** 用户随诉求附上的文件：文档是浏览器里提取的文字，图片是缩小后的 JPEG data URL。 */
export interface AiAttachment {
    name: string;
    kind: 'document' | 'image';
    text?: string;
    dataUrl?: string;
}

export interface AiChatTurn {
    role: 'user' | 'assistant';
    content: string;
}

/** 从设计规范里取出、能套到表单上的样式。 */
export interface StyleChoice {
    /** 设计规范的资产 id；null = Ptengine 默认样式。 */
    specId: string | null;
    name: string;
    accent: string;
    background?: string;
    foreground?: string;
    fontFamily?: string;
    radius: Theme['radius'];
}

export function defaultStyle(name: string): StyleChoice {
    const t = defaultTheme();
    return { specId: null, name, accent: t.accent, radius: t.radius };
}

/** 设计规范资产（kind = design_spec）的内容结构，见 apps/x 的 DesignSpecContent。 */
export interface DesignSpecContent {
    brandName?: string;
    colors?: Array<{ name?: string; hex?: string; usage?: string; percentage?: number }>;
    fonts?: Array<{ role?: string; family?: string; note?: string }>;
}

const HEX = /^#[0-9a-f]{6}$/i;

function normHex(v: string | undefined): string | null {
    if (!v) return null;
    let h = v.trim();
    if (/^#[0-9a-f]{3}$/i.test(h)) h = '#' + [...h.slice(1)].map(c => c + c).join('');
    return HEX.test(h) ? h.toUpperCase() : null;
}

function luminance(hex: string): number {
    const n = parseInt(hex.slice(1), 16);
    const lin = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function saturation(hex: string): number {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return max === 0 ? 0 : (max - min) / max;
}

/**
 * 设计规范 → 表单样式。按颜色的名称与用途说明找角色：
 *   强调色 = 写着主色 / CTA / 按钮 / アクセント 的那个；找不到就取最鲜艳的。
 *   背景 = 写着背景 / ベース 且足够浅的；文字色 = 写着文字 / 本文 且足够深的。
 *   字体 = 正文 / 本文 那条；没有就取第一条。
 */
export function styleFromSpec(specId: string, name: string, c: DesignSpecContent): StyleChoice {
    const colors = (c.colors ?? [])
        .map(x => ({ hex: normHex(x.hex), text: `${x.name ?? ''} ${x.usage ?? ''}`.toLowerCase() }))
        .filter((x): x is { hex: string; text: string } => !!x.hex);
    const find = (re: RegExp, ok: (h: string) => boolean = () => true) => colors.find(x => re.test(x.text) && ok(x.hex))?.hex;

    // i18n-ignore：按设计规范里颜色 / 字体的名字认用途（快路：没命中只会退回按饱和度、亮度挑，或用默认外观）——下面四条同理
    const accent =
        find(/accent|cta|button|primary|brand|主色|强调|按钮|ボタン|アクセント|メイン|キー/, h => saturation(h) > 0.25) ??
        [...colors].sort((a, b) => saturation(b.hex) - saturation(a.hex))[0]?.hex ??
        defaultTheme().accent;
    // i18n-ignore：按名字认背景色（快路：没命中就不改背景）
    const background = find(/background|base|背景|底色|ベース|地色/, h => luminance(h) > 0.75);
    // i18n-ignore：按名字认文字色（快路：没命中就不改文字色）
    const foreground = find(/text|body|font|文字|正文|本文|テキスト/, h => luminance(h) < 0.2);
    const fonts = (c.fonts ?? []).filter(f => f.family?.trim());
    // i18n-ignore：按角色认正文字体（快路：没命中就用第一种字体）
    const font = fonts.find(f => /body|正文|本文|text/i.test(`${f.role ?? ''} ${f.note ?? ''}`)) ?? fonts[0];

    return {
        specId,
        name: c.brandName?.trim() || name,
        accent,
        background: background ?? undefined,
        foreground: foreground ?? undefined,
        fontFamily: font?.family ? quoteFont(font.family) : undefined,
        radius: 'md'
    };
}

/** `Noto Sans JP` → `"Noto Sans JP"`；已经是一串字体栈就原样保留。 */
function quoteFont(family: string): string {
    const f = family.trim();
    if (f.includes(',') || /^["']/.test(f)) return f;
    return /\s/.test(f) ? `"${f.replace(/"/g, '')}"` : f;
}

export function themeFromStyle(s: StyleChoice): Theme {
    return {
        ...defaultTheme(),
        accent: normHex(s.accent) ?? defaultTheme().accent,
        radius: s.radius,
        background: normHex(s.background) ?? undefined,
        foreground: normHex(s.foreground) ?? undefined,
        fontFamily: s.fontFamily || undefined,
        styleSource: s.specId ? s.name : undefined,
        styleSpecId: s.specId ?? undefined
    };
}

// ── 组装 ─────────────────────────────────────────────────────────────

function lt(locale: Locale, s: string | undefined): LText {
    return { [locale]: (s ?? '').trim() };
}

function values(labels: string[], prefix: string): Array<{ id: string; value: string; label: string }> {
    return labels.map((label, i) => ({ id: newId(prefix), value: `${prefix === 'o' ? 'option' : prefix === 'r' ? 'row' : 'col'}_${i + 1}`, label }));
}

/** 「其他」的各种写法（六种语言）。 */
// i18n-ignore：认 AI 题目里的「其他」选项（快路：没命中只是不自动设成「其他」选项，题目照常可用）
const OTHER_RE = /^(其他|其它|其他（请注明）|その他|other|others|기타|sonstige|andere|autre|autres)\b|^(其他|其它|その他|기타)/i;

/** 一道 AiQuestion → 表单里的 Question。key 由调用方按顺序给。 */
export function toQuestion(a: AiQuestion, key: string, locale: Locale): Question {
    const q = createQuestion(a.type, key);
    q.title = lt(locale, a.title);
    q.description = a.description?.trim() ? lt(locale, a.description) : undefined;
    q.required = a.required;
    const opts = (a.options ?? []).map(s => s.trim()).filter(Boolean);
    if ((q.type === 'single' || q.type === 'multiple' || q.type === 'dropdown') && opts.length) {
        q.options = values(opts, 'o').map(o => ({ id: o.id, value: o.value, label: lt(locale, o.label) }));
        // 最后一项是「其他」这类说法：设成「其他」选项（固定在最后），并开启自由填写。
        const last = q.options[q.options.length - 1];
        if (last && OTHER_RE.test(opts[opts.length - 1]!)) Object.assign(last, { isOther: true, allowOther: true });
    }
    if (q.type === 'matrix') {
        const rows = (a.rows ?? []).map(s => s.trim()).filter(Boolean);
        if (rows.length) q.rows = values(rows, 'r').map(r => ({ id: r.id, value: r.value, label: lt(locale, r.label) }));
        // 列从左到右计分 1..n，value 用分值。
        if (opts.length >= 2) q.columns = opts.map((label, i) => ({ id: newId('c'), value: String(i + 1), label: lt(locale, label) }));
        else q.columns = q.columns.map(c => ({ ...c, label: { [locale]: c.label[locale] ?? Object.values(c.label)[0] ?? '' } }));
    }
    if ((q.type === 'nps' || q.type === 'scale')) {
        if (a.lowLabel?.trim()) q.lowLabel = lt(locale, a.lowLabel);
        else q.lowLabel = { [locale]: q.lowLabel[locale] ?? Object.values(q.lowLabel)[0] ?? '' };
        if (a.highLabel?.trim()) q.highLabel = lt(locale, a.highLabel);
        else q.highLabel = { [locale]: q.highLabel[locale] ?? Object.values(q.highLabel)[0] ?? '' };
    }
    if ('placeholder' in q && q.placeholder) q.placeholder = { [locale]: q.placeholder[locale] ?? Object.values(q.placeholder)[0] ?? '' };
    return q;
}

/**
 * 确认过的题目 + 页面编排 + 样式 → 一份完整的 FormDef。
 * 编排里漏掉的题目补到最后一步，编排里多出来的 id 忽略 —— 题目以第 1 步确认的为准。
 */
export function buildFormFromAi(questions: AiQuestion[], layout: PageLayout, locale: Locale, style: StyleChoice): FormDef {
    const picked = questions.filter(q => q.selected);
    const byId = new Map(picked.map(q => [q.id, q]));
    const used = new Set<string>();
    const groups = layout.steps
        .map(s => ({ ...s, questionIds: s.questionIds.filter(id => byId.has(id) && !used.has(id) && (used.add(id), true)) }))
        .filter(s => s.questionIds.length);
    const rest = picked.filter(q => !used.has(q.id)).map(q => q.id);
    if (rest.length) {
        if (groups.length) groups[groups.length - 1]!.questionIds.push(...rest);
        else groups.push({ title: layout.title, questionIds: rest });
    }

    let n = 0;
    const steps = groups.map((g, i) => {
        const step = createStep(i + 1);
        step.title = lt(locale, g.title);
        if (g.description?.trim()) step.description = lt(locale, g.description);
        step.items = g.questionIds.map(id => toQuestion(byId.get(id)!, `q${++n}`, locale));
        return step;
    });
    if (!steps.length) steps.push({ ...createStep(1), title: lt(locale, layout.title) });

    const ending = createEnding();
    if (layout.ending.title) ending.title = lt(locale, layout.ending.title);
    if (layout.ending.message) ending.message = lt(locale, layout.ending.message);

    return {
        schema: 1,
        title: lt(locale, layout.title),
        description: layout.description?.trim() ? lt(locale, layout.description) : undefined,
        defaultLocale: locale,
        locales: [locale],
        steps,
        endings: [ending],
        theme: themeFromStyle(style),
        settings: defaultSettings(),
        events: []
    };
}

/** 清洗 AI 返回的题目：丢掉题型不认识、没有题目文字的；补 id 与默认值。 */
export function sanitizeQuestions(raw: unknown): AiQuestion[] {
    if (!Array.isArray(raw)) return [];
    const out: AiQuestion[] = [];
    const seen = new Set<string>();
    // 上限放宽到 100 题：用户给了现成的题目清单时要原样照用，不能悄悄截掉。
    for (const r of raw.slice(0, 100)) {
        if (!r || typeof r !== 'object') continue;
        const x = r as Record<string, unknown>;
        if (!isAiQuestionType(x.type) || typeof x.title !== 'string' || !x.title.trim()) continue;
        const strs = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim()).slice(0, 50) : undefined;
        let id = typeof x.id === 'string' && x.id.trim() ? x.id.trim().slice(0, 40) : newId('aq');
        if (seen.has(id)) id = newId('aq');
        seen.add(id);
        const needsOptions = x.type === 'single' || x.type === 'multiple' || x.type === 'dropdown';
        const options = strs(x.options);
        if (needsOptions && (!options || options.length < 2)) continue;
        out.push({
            id,
            type: x.type,
            title: x.title.trim().slice(0, 300),
            description: typeof x.description === 'string' && x.description.trim() ? x.description.trim().slice(0, 300) : undefined,
            options,
            rows: x.type === 'matrix' ? strs(x.rows) : undefined,
            lowLabel: typeof x.lowLabel === 'string' ? x.lowLabel.trim().slice(0, 60) : undefined,
            highLabel: typeof x.highLabel === 'string' ? x.highLabel.trim().slice(0, 60) : undefined,
            required: x.required === true,
            purpose: typeof x.purpose === 'string' ? x.purpose.trim().slice(0, 300) : '',
            selected: typeof x.selected === 'boolean' ? x.selected : true
        });
    }
    return out;
}

export function sanitizeLayout(raw: unknown, questionIds: string[]): PageLayout | null {
    if (!raw || typeof raw !== 'object') return null;
    const x = raw as Record<string, unknown>;
    if (typeof x.title !== 'string' || !x.title.trim()) return null;
    const known = new Set(questionIds);
    const steps = Array.isArray(x.steps)
        ? x.steps.slice(0, 10).flatMap(s => {
            if (!s || typeof s !== 'object') return [];
            const y = s as Record<string, unknown>;
            const ids = Array.isArray(y.questionIds) ? y.questionIds.filter((id): id is string => typeof id === 'string' && known.has(id)) : [];
            return [{
                title: typeof y.title === 'string' ? y.title.trim().slice(0, 120) : '',
                description: typeof y.description === 'string' && y.description.trim() ? y.description.trim().slice(0, 300) : undefined,
                questionIds: ids
            }];
        })
        : [];
    const e = (x.ending && typeof x.ending === 'object' ? x.ending : {}) as Record<string, unknown>;
    return {
        title: x.title.trim().slice(0, 200),
        description: typeof x.description === 'string' && x.description.trim() ? x.description.trim().slice(0, 500) : undefined,
        steps,
        ending: {
            title: typeof e.title === 'string' && e.title.trim() ? e.title.trim().slice(0, 120) : '',
            message: typeof e.message === 'string' ? e.message.trim().slice(0, 500) : ''
        }
    };
}
