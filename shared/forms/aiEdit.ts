/**
 * 编辑器里的 AI 助手：让 AI 改整份表单的设计（题目、分步、结束页、跳转逻辑、外观、语言）。
 *
 * AI 拿到的是「可编辑部分」（不含收集规则 settings 与自定义事件 events —— 那两块在「发布设置」页，
 * 涉及提交密钥和外部转发，不交给 AI），返回改好的完整一份。
 * 回来的东西一律过 repairForm：补齐缺省字段、去重 id、保住老题的字段名、清掉指向不存在目标的逻辑。
 * 字段名（key）是答卷数据的列名，老题必须沿用，否则已收的答卷会对不上。
 */

import { repairLogic } from './lint.ts';
import { msg } from '../i18n/index.ts';
import {
    createEnding, createQuestion, createStep, isLocale, KEY_PATTERN, LOCALES, newId, normalizeForm,
    type Ending, type FormDef, type Locale, type LText, type PageBlocks, type Question, type QuestionType, type Step, type StepItem, type Welcome
} from './form.ts';

const QUESTION_TYPES: QuestionType[] = [
    'single', 'multiple', 'dropdown', 'image', 'nps', 'rating', 'scale', 'matrix',
    'text', 'textarea', 'email', 'phone', 'number', 'date', 'consent'
];

/** 交给 AI 的部分。 */
export type EditableForm = Pick<FormDef, 'title' | 'description' | 'defaultLocale' | 'locales' | 'steps' | 'endings' | 'theme' | 'welcome'>;

export function editableOf(def: FormDef): EditableForm {
    const { title, description, defaultLocale, locales, steps, endings, theme, welcome } = def;
    return { title, description, defaultLocale, locales, steps, endings, theme, welcome };
}

/** 给模型看的结构说明。与 shared/form.ts 的类型保持一致。 */
export const FORM_SCHEMA_DOC = `表单结构（JSON）：
FormDef = { title: LText, description?: LText, defaultLocale: Locale, locales: Locale[], steps: Step[], endings: Ending[], theme: Theme, welcome?: Welcome | null }
Locale 只能是：${LOCALES.join(' / ')}。locales 是启用的语言，默认语言排第一。
LText = { "<Locale>": "文字" }。每段给填写者看的文字，都要为 locales 里的每种语言写上译文。
Step = { id, title: LText, description?: LText, items: Array<Question | Note>, logic: LogicRule[] }
Note = { kind: "note", id, content: LText }（说明文字，不是题目）
Question 公共字段 = { kind: "question", id, key, type, title: LText, description?: LText, required: boolean }
  key 是答卷数据的列名，已有的题绝对不能改 key；新题的 key 用小写字母、数字、下划线，字母开头，全表唯一。
按 type 的额外字段：
  single / dropdown：options: Option[]，randomize?: boolean
  multiple：options: Option[]，minSelect?: number|null，maxSelect?: number|null，randomize?: boolean
  image：options: Option[]（每项带 image: https 图片地址），multiple: boolean，showLabels: boolean
  nps：lowLabel: LText，highLabel: LText（0–10 分）
  rating：max: 3–10（星星个数）
  scale：min: 0 或 1，max: 2–10，lowLabel: LText，highLabel: LText
  matrix：rows: Row[]（要评价的方面），columns: Row[]（从差到好，value 依次是 "1".."n"）
  text / textarea：placeholder?: LText，minLength?: number|null，maxLength?: number|null
  email / phone：placeholder?: LText
  number：placeholder?: LText，min?: number|null，max?: number|null
  date：无
  consent：无（title 就是勾选框旁的文字，通常 required: true）
Option = { id, value, label: LText, isOther?: boolean, exclusive?: boolean, allowOther?: boolean, detailPlaceholder?: LText, detailOptional?: boolean }。value 是统计用的值，题内唯一，已有选项不要改 value。isOther: true 表示「其他」选项：每题最多一个，放在最后（随机排序时也固定在最后），文字可以是「其他」也可以是别的说法（如「以上都不是」）。allowOther 只能用在「其他」选项上，表示选中后追加一个自由填写框；detailPlaceholder?: LText 是填写框里的提示文字；detailOptional?: true 表示这个填写可以不填（默认必填）。exclusive?: true 只用在多选题的「其他」选项上，表示不与其他选项同时选中（适合「以上都不是」）。
Row = { id, value, label: LText }
LogicRule = { id, match: "all" | "any", conditions: Condition[], goTo: 某个 Step 的 id 或某个 Ending 的 id }
  跳转规则挂在步骤上：填完这一步后自上而下判断，命中第一条就跳到 goTo；都不命中去下一步，最后一步之后去第一个结束页。
  条件只能引用本步或之前步骤里的题。
Condition = { questionId, op, value? }，op：
  answered / notAnswered（不需要 value）
  eq / neq：单选、下拉填选项的 value；数值题填数字
  includes / excludes：多选填选项的 value
  gt / lt：数值题（nps / rating / scale / number）填数字；between：value 是 [低, 高]（含两端）
  contains / notContains：文本题填关键词
Ending = { id, title: LText, message: LText, image?: "https://…" | null（顶部图片，替换默认对勾；用户没给图片地址时保持原样，不要编造） }。可以有多个结束页，配合逻辑把不同的人送到不同结束页。
展示块（开始页和结束页都可以有，都可选）：imageLayout?: "top" | "side"（图片在上方 / 左右分栏）；texts?: Array<{ id, size: "lg" | "md" | "sm", text: LText, color?: "#RRGGBB" | "accent" | null }>（页面上的文字，按顺序显示；有 texts 时标题和说明以 texts 为准）；coupon?: { label?: LText, code: string }（优惠码，code 不翻译）；button?: { label: LText, url: "https://…" }（只在结束页，跳转按钮）；note?: LText（按钮下注释）。
Welcome = { enabled: boolean, title: LText, message?: LText, image?: "https://…" | null, startLabel?: LText（开始按钮文字）, …展示块 }。开始页显示在第一步之前。用户没提到的展示块保持原样；用户没给链接或图片地址时不要编造。
Theme = { accent: "#RRGGBB"（按钮、进度条、选中态）, radius: "none" | "md" | "lg" | "pill"（pill = 胶囊）, showProgress, showStepCount?（顶部「第 x 步，共 y 步」文字，缺省显示）, showDescriptions?（表单/步骤/题目标题下方的说明，缺省显示；false 时全部隐藏）, showNumbers, showLanguageSwitcher, showBranding: boolean, autoAdvance?: boolean（单选后自动跳到下一题，缺省开）, background?: "#RRGGBB", foreground?: "#RRGGBB"（正文文字色）, fontFamily?: CSS 字体名 }`;

// ── 修复 ─────────────────────────────────────────────────────────────

function isObj(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 任意值 → LText。给了纯字符串就当默认语言。 */
function toLText(v: unknown, locale: Locale, fallback?: LText): LText {
    if (typeof v === 'string') return { [locale]: v };
    if (isObj(v)) {
        const out: LText = {};
        for (const [k, s] of Object.entries(v)) if (isLocale(k) && typeof s === 'string') out[k] = s;
        if (Object.keys(out).length) return out;
    }
    return fallback ?? { [locale]: '' };
}

function optLText(v: unknown, locale: Locale): LText | undefined {
    if (v === undefined || v === null) return undefined;
    const lt = toLText(v, locale);
    return Object.values(lt).some(s => s?.trim()) ? lt : undefined;
}

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * 把 AI 返回的表单修成一份合法的 FormDef。
 * - settings / events 用原表单的（events 里指向被删题目 / 步骤的规则去掉）。
 * - 原表单里有的题（按 id 对上）沿用原来的 key；新题的 key 不合法或重复就重新起。
 * - id 重复的补新 id；选项 / 行列的 id、value 缺了补上；老选项 / 老行（按 id 对上）沿用原来的 value（Kumi 加）。
 * - 逻辑里引用不存在的题、跳转到不存在的目标，整条丢掉。
 */
export function repairForm(original: FormDef, raw: unknown): FormDef {
    if (!isObj(raw)) throw new Error('not an object');
    const def0 = original.defaultLocale;
    const locales = Array.isArray(raw.locales) ? raw.locales.filter(isLocale) : original.locales;
    const defaultLocale = def0;
    const allLocales = [defaultLocale, ...locales.filter(l => l !== defaultLocale)];

    const origQuestions = new Map<string, Question>();
    for (const s of original.steps) for (const it of s.items) if (it.kind === 'question') origQuestions.set(it.id, it);

    const usedIds = new Set<string>();
    const uid = (v: unknown, prefix: string) => {
        let id = typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : newId(prefix);
        while (usedIds.has(id)) id = newId(prefix);
        usedIds.add(id);
        return id;
    };
    const usedKeys = new Set<string>();

    const rawSteps = Array.isArray(raw.steps) ? raw.steps.filter(isObj) : [];
    if (!rawSteps.length) throw new Error('no steps');

    // 先过一遍题目：老题先占住自己的 key，新题再起名，避免新题抢走老 key。
    for (const rs of rawSteps) {
        for (const it of Array.isArray(rs.items) ? rs.items.filter(isObj) : []) {
            if (it.kind === 'question' && typeof it.id === 'string' && origQuestions.has(it.id)) usedKeys.add(origQuestions.get(it.id)!.key);
        }
    }
    const freshKey = (want: unknown) => {
        if (typeof want === 'string' && KEY_PATTERN.test(want) && !usedKeys.has(want)) { usedKeys.add(want); return want; }
        let n = usedKeys.size + 1;
        while (usedKeys.has(`q${n}`)) n++;
        usedKeys.add(`q${n}`);
        return `q${n}`;
    };

    // Kumi：老选项 / 老行（按 id 对上原题里的）沿用原来的 value——value 是答卷里存的值，改了已收的答卷就对不上（设计 §6.3）。
    const fixRows = (v: unknown, prefix: string, valuePrefix: string, orig?: ReadonlyArray<{ id: string; value: string }>): Array<{ id: string; value: string; label: LText }> => {
        const rows = (Array.isArray(v) ? v : []).filter(isObj).slice(0, 50);
        const locked = new Map<string, string>();
        for (const o of orig ?? []) if (rows.some(r => r.id === o.id)) locked.set(o.id, o.value);
        const seen = new Set<string>(locked.values());
        return rows.map((r, i) => {
            const keep = typeof r.id === 'string' ? locked.get(r.id) : undefined;
            let value = keep ?? (typeof r.value === 'string' && r.value.trim() ? r.value.trim().slice(0, 60) : `${valuePrefix}${i + 1}`);
            if (keep === undefined) {
                while (seen.has(value)) value = `${value}_${i + 1}`;
                seen.add(value);
            } else locked.delete(r.id as string);
            return { ...r, id: uid(r.id, prefix), value, label: toLText(r.label, defaultLocale) };
        });
    };

    const fixQuestion = (it: Record<string, unknown>): Question | null => {
        const type = it.type as QuestionType;
        if (!QUESTION_TYPES.includes(type)) return null;
        const id = uid(it.id, 'q');
        const orig = origQuestions.get(id);
        const key = orig && !usedKeysTaken.has(orig.key) ? (usedKeysTaken.add(orig.key), orig.key) : freshKey(it.key);
        const base = createQuestion(type, key) as unknown as Record<string, unknown>;
        const q: Record<string, unknown> = { ...base, ...it, kind: 'question', id, key, type };
        q.title = toLText(it.title, defaultLocale, base.title as LText);
        q.description = optLText(it.description, defaultLocale);
        q.required = it.required === true;
        if ('options' in base) {
            const opts = fixRows(it.options, 'o', 'option_', orig && 'options' in orig && orig.type === type ? orig.options : undefined);
            q.options = opts.length >= (type === 'image' ? 1 : 2) ? opts.map((o, i) => {
                const src = (it.options as Record<string, unknown>[])[i] ?? {};
                const allow = src.allowOther === true;
                return {
                    ...o,
                    isOther: src.isOther === true || allow ? true : undefined,
                    allowOther: allow ? true : undefined,
                    detailPlaceholder: allow ? optLText(src.detailPlaceholder, defaultLocale) : undefined,
                    detailOptional: allow && src.detailOptional === true ? true : undefined,
                    exclusive: type === 'multiple' && (src.isOther === true || allow) && src.exclusive === true ? true : undefined
                };
            }) : base.options;
        }
        if (type === 'matrix') {
            const rows = fixRows(it.rows, 'r', 'row_', orig?.type === 'matrix' ? orig.rows : undefined);
            const cols = fixRows(it.columns, 'c', '');
            q.rows = rows.length ? rows : base.rows;
            q.columns = cols.length >= 2 ? cols.map((c, i) => ({ ...c, value: String(i + 1) })) : base.columns;
        }
        for (const k of ['lowLabel', 'highLabel'] as const) if (k in base) q[k] = toLText(it[k], defaultLocale, base[k] as LText);
        if ('placeholder' in it) q.placeholder = optLText(it.placeholder, defaultLocale);
        return q as unknown as Question;
    };
    const usedKeysTaken = new Set<string>();

    const steps: Step[] = rawSteps.map((rs, i) => {
        const step = createStep(i + 1);
        step.id = uid(rs.id, 's');
        step.title = toLText(rs.title, defaultLocale, step.title);
        step.description = optLText(rs.description, defaultLocale);
        step.items = (Array.isArray(rs.items) ? rs.items.filter(isObj) : []).flatMap((it): StepItem[] => {
            if (it.kind === 'note') return [{ kind: 'note', id: uid(it.id, 'n'), content: toLText(it.content, defaultLocale) }];
            const q = fixQuestion(it);
            return q ? [q] : [];
        });
        step.logic = (Array.isArray(rs.logic) ? rs.logic.filter(isObj) : []) as unknown as Step['logic'];
        return step;
    });

    const rawEndings = Array.isArray(raw.endings) ? raw.endings.filter(isObj) : [];
    const endings: Ending[] = rawEndings.map(re => {
        const e = createEnding();
        e.id = uid(re.id, 'e');
        e.title = toLText(re.title, defaultLocale, e.title);
        e.message = toLText(re.message, defaultLocale, e.message);
        e.redirectUrl = null;
        // AI 没提 image 时沿用原结束页的图片（用户在编辑器里选的 Drive 图片不能因为一次 AI 修改就丢了）。
        const image = 'image' in re ? re.image : original.endings.find(o => o.id === e.id)?.image;
        // 没有图片就不写这个字段（写成 null 会让改动清单把没动过的结束页也算成「修改」）。
        if (typeof image === 'string' && /^https:\/\//.test(image)) e.image = image;
        Object.assign(e, fixBlocks(re, original.endings.find(o => o.id === e.id), defaultLocale, true));
        return e;
    });
    if (!endings.length) endings.push(...(original.endings.length ? structuredClone(original.endings) : [createEnding()]));

    // 逻辑：只留引用有效的。条件里的题必须出现在本步或之前。
    const targets = new Set([...steps.map(s => s.id), ...endings.map(e => e.id)]);
    const seenQ = new Set<string>();
    for (const s of steps) {
        for (const it of s.items) if (it.kind === 'question') seenQ.add(it.id);
        s.logic = s.logic.flatMap(r => {
            if (typeof r.goTo !== 'string' || !targets.has(r.goTo)) return [];
            const conditions = (Array.isArray(r.conditions) ? r.conditions : [])
                .filter(c => isObj(c) && typeof c.questionId === 'string' && seenQ.has(c.questionId) && typeof c.op === 'string');
            if (!conditions.length) return [];
            return [{ id: uid(r.id, 'l'), match: r.match === 'any' ? 'any' : 'all', conditions, goTo: r.goTo }];
        });
    }

    const rt = isObj(raw.theme) ? raw.theme : {};
    const theme = { ...original.theme };
    if (typeof rt.accent === 'string' && HEX.test(rt.accent)) theme.accent = rt.accent;
    if (rt.radius === 'none' || rt.radius === 'md' || rt.radius === 'lg' || rt.radius === 'pill') theme.radius = rt.radius;
    for (const k of ['showProgress', 'showNumbers', 'showLanguageSwitcher', 'showBranding'] as const) {
        if (typeof rt[k] === 'boolean') theme[k] = rt[k] as boolean;
    }
    for (const k of ['autoAdvance', 'showStepCount', 'showDescriptions'] as const) {
        if (typeof rt[k] === 'boolean') theme[k] = rt[k] as boolean;
    }
    for (const k of ['background', 'foreground'] as const) {
        if (rt[k] === null || rt[k] === '') theme[k] = undefined;
        else if (typeof rt[k] === 'string' && HEX.test(rt[k] as string)) theme[k] = rt[k] as string;
    }
    if (rt.fontFamily === null || rt.fontFamily === '') theme.fontFamily = undefined;
    else if (typeof rt.fontFamily === 'string') theme.fontFamily = rt.fontFamily.slice(0, 200);

    const allIds = new Set(seenQ);
    const events = original.events.filter(e =>
        (!e.condition || allIds.has(e.condition.questionId)) &&
        (!e.stepId || e.stepId === '*' || steps.some(s => s.id === e.stepId)));

    // 先规范化（夹数值范围、去掉图片题的「其他」、语言去重），再按同一套规则修逻辑：
    // 往回跳、引用后面步骤的题、运算符 / 取值对不上的条件一律去掉（见 shared/lint.ts）。
    return repairLogic(normalizeForm({
        schema: 1,
        title: toLText(raw.title, defaultLocale, original.title),
        description: optLText(raw.description, defaultLocale),
        defaultLocale,
        locales: allLocales,
        steps,
        endings,
        theme,
        welcome: fixWelcome(raw.welcome, original.welcome, defaultLocale),
        settings: original.settings,
        events
    })).form;
}

// ── 开始页 / 结束页的展示块 ──────────────────────────────────────────

/** 展示块：AI 给了就按它的（校验过），没提的沿用原来的。 */
function fixBlocks(raw: Record<string, unknown>, prev: PageBlocks | null | undefined, locale: Locale, withButton: boolean): PageBlocks {
    const out: PageBlocks = {};
    const pick = <K extends keyof PageBlocks>(k: K, fix: (v: unknown) => PageBlocks[K]) => {
        const v = k in raw ? fix(raw[k]) : prev?.[k];
        if (v !== undefined && v !== null) out[k] = v as PageBlocks[K];
    };
    pick('imageLayout', v => (v === 'side' || v === 'top' ? v : undefined));
    pick('texts', v => (Array.isArray(v) ? v.filter(isObj).slice(0, 20).map((x, i) => ({
        id: typeof x.id === 'string' && x.id ? x.id.slice(0, 40) : `t_ai_${i + 1}`,
        size: x.size === 'lg' || x.size === 'md' ? x.size : 'sm' as const,
        text: toLText(x.text, locale),
        color: typeof x.color === 'string' && (x.color === 'accent' || HEX.test(x.color)) ? x.color : null
    })) : undefined));
    pick('coupon', v => (isObj(v) && typeof v.code === 'string' && v.code.trim() ? { label: optLText(v.label, locale), code: v.code.trim().slice(0, 60) } : null));
    if (withButton) pick('button', v => (isObj(v) && typeof v.url === 'string' && /^https:\/\//.test(v.url) ? { label: toLText(v.label, locale), url: v.url } : null));
    pick('note', v => optLText(v, locale) ?? null);
    return out;
}

function fixWelcome(raw: unknown, prev: Welcome | null | undefined, locale: Locale): Welcome | null | undefined {
    if (raw === undefined) return prev;
    if (!isObj(raw)) return raw === null ? null : prev;
    const image = 'image' in raw ? raw.image : prev?.image;
    return {
        enabled: raw.enabled !== false,
        title: toLText(raw.title, locale, prev?.title),
        message: optLText(raw.message, locale),
        image: typeof image === 'string' && /^https:\/\//.test(image) ? image : null,
        startLabel: optLText(raw.startLabel, locale),
        ...fixBlocks(raw, prev, locale, false)
    };
}

// ── 差异 ─────────────────────────────────────────────────────────────

/** 一处变化。text 是中文原文模板（界面上过 t()），vars 是其中的占位值。 */
export interface FormChange {
    op: 'add' | 'remove' | 'change';
    text: string;
    vars?: Record<string, string | number>;
}

function label(v: LText | undefined, locale: Locale): string {
    if (!v) return '';
    const s = v[locale] || Object.values(v).find(Boolean) || '';
    return s.length > 28 ? `${s.slice(0, 28)}…` : s;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 两份表单之间的变化，按「整体 → 步骤 → 题目 → 逻辑 → 结束页 → 外观 → 语言」排列。 */
export function diffForms(before: FormDef, after: FormDef): FormChange[] {
    const L = before.defaultLocale;
    const out: FormChange[] = [];
    if (!same(before.title, after.title)) out.push({ op: 'change', text: msg('表单标题改为「{v}」'), vars: { v: label(after.title, L) } });
    if (!same(before.description, after.description)) out.push({ op: 'change', text: msg('修改了表单说明') });

    const bSteps = new Map(before.steps.map(s => [s.id, s]));
    const aSteps = new Map(after.steps.map(s => [s.id, s]));
    for (const s of after.steps) {
        const b = bSteps.get(s.id);
        if (!b) out.push({ op: 'add', text: msg('新增步骤「{v}」'), vars: { v: label(s.title, L) } });
        else if (!same(b.title, s.title) || !same(b.description, s.description)) out.push({ op: 'change', text: msg('步骤「{v}」改了标题或说明'), vars: { v: label(s.title, L) } });
    }
    for (const s of before.steps) if (!aSteps.has(s.id)) out.push({ op: 'remove', text: msg('删除步骤「{v}」'), vars: { v: label(s.title, L) } });

    // 按所在步骤的 id 判断「移动」：前面插入或删掉一步时，后面步骤的序号会变，但题目并没有动。
    const items = (d: FormDef) => new Map(d.steps.flatMap((s, si) => s.items.map(it => [it.id, { it, si, stepId: s.id }] as const)));
    const bItems = items(before);
    const aItems = items(after);
    for (const [id, { it, si }] of aItems) {
        const b = bItems.get(id);
        const name = it.kind === 'question' ? label(it.title, L) : label(it.content, L);
        if (!b) out.push({ op: 'add', text: it.kind === 'question' ? msg('新增题目「{v}」') : msg('新增说明文字「{v}」'), vars: { v: name } });
        else if (!same(b.it, it)) out.push({ op: 'change', text: it.kind === 'question' ? msg('修改题目「{v}」') : msg('修改说明文字「{v}」'), vars: { v: name } });
        else if (b.stepId !== aItems.get(id)!.stepId) out.push({ op: 'change', text: msg('题目「{v}」移到了第 {n} 步'), vars: { v: name, n: si + 1 } });
    }
    for (const [id, { it }] of bItems) {
        if (!aItems.has(id)) out.push({ op: 'remove', text: it.kind === 'question' ? msg('删除题目「{v}」') : msg('删除说明文字「{v}」'), vars: { v: it.kind === 'question' ? label(it.title, L) : label(it.content, L) } });
    }
    const order = (d: FormDef) => d.steps.map(s => s.items.map(i => i.id).join(',')).join('|');
    if (order(before) !== order(after) && !out.some(c => c.text.includes('移到'))) {
        const keptOrderChanged = [...aItems.keys()].filter(id => bItems.has(id)).join() !== [...bItems.keys()].filter(id => aItems.has(id)).join();
        if (keptOrderChanged) out.push({ op: 'change', text: msg('调整了题目顺序') });
    }

    const rules = (d: FormDef) => d.steps.flatMap(s => s.logic);
    const bRules = rules(before), aRules = rules(after);
    if (!same(bRules, aRules)) {
        out.push(bRules.length === aRules.length
            ? { op: 'change', text: msg('调整了跳转逻辑（共 {n} 条）'), vars: { n: aRules.length } }
            : { op: aRules.length > bRules.length ? 'add' : 'remove', text: msg('跳转逻辑从 {a} 条变为 {b} 条'), vars: { a: bRules.length, b: aRules.length } });
    }

    const bEnd = new Map(before.endings.map(e => [e.id, e]));
    const aEnd = new Map(after.endings.map(e => [e.id, e]));
    for (const e of after.endings) {
        const b = bEnd.get(e.id);
        if (!b) out.push({ op: 'add', text: msg('新增结束页「{v}」'), vars: { v: label(e.title, L) } });
        else if (!same(b, e)) out.push({ op: 'change', text: msg('修改结束页「{v}」'), vars: { v: label(e.title, L) } });
    }
    for (const e of before.endings) if (!aEnd.has(e.id)) out.push({ op: 'remove', text: msg('删除结束页「{v}」'), vars: { v: label(e.title, L) } });

    // Kumi：每项一条固定模板（可翻译），不再把名字拼进模板
    const th: Array<[keyof FormDef['theme'], string]> = [
        ['accent', msg('外观：强调色 {a} → {b}')],
        ['background', msg('外观：背景色 {a} → {b}')],
        ['foreground', msg('外观：文字色 {a} → {b}')],
        ['fontFamily', msg('外观：字体 {a} → {b}')],
        ['radius', msg('外观：圆角 {a} → {b}')],
        ['showProgress', msg('外观：进度条 {a} → {b}')],
        ['showNumbers', msg('外观：题号 {a} → {b}')],
        ['showLanguageSwitcher', msg('外观：语言切换 {a} → {b}')],
        ['showBranding', msg('外观：品牌标识 {a} → {b}')],
        ['autoAdvance', msg('外观：单选后自动跳题 {a} → {b}')],
        ['showStepCount', msg('外观：步数文字 {a} → {b}')],
        ['showDescriptions', msg('外观：说明文字 {a} → {b}')],
    ];
    for (const [k, text] of th) {
        if (!same(before.theme[k], after.theme[k])) out.push({ op: 'change', text, vars: { a: String(before.theme[k] ?? '—'), b: String(after.theme[k] ?? '—') } });
    }

    {
        const was = !!before.welcome?.enabled, now = !!after.welcome?.enabled;
        if (!was && now) out.push({ op: 'add', text: msg('新增开始页') });
        else if (was && !now) out.push({ op: 'remove', text: msg('移除开始页') });
        else if (now && !same(before.welcome, after.welcome)) out.push({ op: 'change', text: msg('修改了开始页') });
    }
    for (const l of after.locales) if (!before.locales.includes(l)) out.push({ op: 'add', text: msg('新增语言 {v}'), vars: { v: l } });
    for (const l of before.locales) if (!after.locales.includes(l)) out.push({ op: 'remove', text: msg('移除语言 {v}'), vars: { v: l } });
    return out;
}

/** 第一处改动在哪：用来把画布切到那一步、把对比弹窗放到那道题旁边。整体设置（外观、语言等）的改动返回 null。 */
export type ChangeFocus = { kind: 'step'; index: number; itemId?: string } | { kind: 'ending'; id: string };

export function firstChange(before: FormDef, after: FormDef): ChangeFocus | null {
    const bSteps = new Map(before.steps.map(s => [s.id, s]));
    for (let i = 0; i < after.steps.length; i++) {
        const s = after.steps[i]!;
        const b = bSteps.get(s.id);
        if (!b) return { kind: 'step', index: i };
        const bItems = new Map(b.items.map(it => [it.id, it]));
        const changed = s.items.find(it => !same(bItems.get(it.id), it));
        if (changed) return { kind: 'step', index: i, itemId: changed.id };
        if (!same(b.title, s.title) || !same(b.description, s.description) || !same(b.logic, s.logic) || b.items.length !== s.items.length) return { kind: 'step', index: i };
    }
    if (before.steps.length !== after.steps.length) return { kind: 'step', index: Math.max(0, after.steps.length - 1) };
    const bEnd = new Map(before.endings.map(e => [e.id, e]));
    const end = after.endings.find(e => !same(bEnd.get(e.id), e));
    if (end) return { kind: 'ending', id: end.id };
    return null;
}
