/**
 * 推送到 Shopify：答卷 → 推送计划（要打哪些标签、写哪些字段）。纯函数，前后端共用。
 *
 * 后端真推送和管理端「推送预览」走的是同一个 planShopifyPush，结果才不会对不上。
 *
 * 规则（参照 ptform 的 ShopifyPushPlanner）：
 *   - 只有选择题、数值题、同意勾选能打标签；自由文本（包括「其他」里手填的文字）永远不进标签；
 *   - 选择题按选项值映射（改选项文字不会断开），没映射的用「前缀 + 选项文字（默认语言）」；
 *   - 字段值一律是字符串，按字段类型换算；换算不了的记 invalid_value，不影响别的绑定；
 *   - 同一个字段被绑两次，后面的覆盖前面的；
 *   - 固定标签排在最前面，标签不分大小写去重。
 */

import { detailKey, findQuestion, hasOptions, isEmptyAnswer, isMultiChoice, ptx, type AnswerValue, type Answers, type ChoiceOption, type FormDef, type Question } from './form.ts';
import {
    looksLikeEmail, uniqueTags, type MetafieldType, type ShopifyBinding, type ShopifyMetafieldTarget, type ShopifySkipReason,
    type ShopifySync, type ShopifyTagTarget, type ShopifyTarget
} from './shopify.ts';

export interface AllowedTargets {
    tag: boolean;
    /** 能绑的字段类型，第一个是推荐的。 */
    metafieldTypes: MetafieldType[];
}

const NONE: AllowedTargets = { tag: false, metafieldTypes: [] };

/** 题型 → 能推到哪。 */
export function allowedTargets(q: Question): AllowedTargets {
    switch (q.type) {
        case 'single':
        case 'dropdown':
            return { tag: true, metafieldTypes: ['single_line_text_field', 'multi_line_text_field'] };
        case 'multiple':
            return { tag: true, metafieldTypes: ['list.single_line_text_field', 'single_line_text_field', 'multi_line_text_field'] };
        case 'image':
            return isMultiChoice(q)
                ? { tag: true, metafieldTypes: ['list.single_line_text_field', 'single_line_text_field', 'multi_line_text_field'] }
                : { tag: true, metafieldTypes: ['single_line_text_field', 'multi_line_text_field'] };
        case 'nps':
        case 'rating':
        case 'scale':
        case 'number':
            return { tag: true, metafieldTypes: ['number_integer', 'number_decimal', 'single_line_text_field'] };
        case 'consent':
            return { tag: true, metafieldTypes: ['boolean'] };
        case 'date':
            return { tag: false, metafieldTypes: ['date', 'single_line_text_field'] };
        case 'text':
        case 'textarea':
        case 'phone':
            return { tag: false, metafieldTypes: ['single_line_text_field', 'multi_line_text_field'] };
        default:
            // email 只用来认人；matrix 没有合适的字段类型。
            return NONE;
    }
}

export function isCompatible(q: Question, target: ShopifyTarget): boolean {
    const allowed = allowedTargets(q);
    return target.kind === 'tag' ? allowed.tag : allowed.metafieldTypes.includes(target.type);
}

// ── 配置健康度（管理端标红用）────────────────────────────────────────

export type BindingIssue = 'question_missing' | 'incompatible';

export function bindingIssue(def: FormDef, b: ShopifyBinding): BindingIssue | null {
    const q = findQuestion(def, b.questionId);
    if (!q) return 'question_missing';
    return isCompatible(q, b.target) ? null : 'incompatible';
}

export type SyncIssue = 'no_email_question' | 'email_not_chosen' | 'email_question_missing' | 'nothing_bound';

export function emailQuestions(def: FormDef): Question[] {
    return def.steps.flatMap(s => s.items.filter((it): it is Question => it.kind === 'question' && it.type === 'email'));
}

export function syncIssues(def: FormDef, sync: ShopifySync | undefined = def.settings.shopify): SyncIssue[] {
    if (!sync) return [];
    const out: SyncIssue[] = [];
    const emails = emailQuestions(def);
    if (!emails.length) out.push('no_email_question');
    else if (!sync.emailQuestionId) out.push('email_not_chosen');
    else if (!emails.some(e => e.id === sync.emailQuestionId)) out.push('email_question_missing');
    if (!sync.constTags.length && !sync.bindings.length && !sync.createIfMissing) out.push('nothing_bound');
    return out;
}

/**
 * 删掉题目后清理推送配置：去掉指向已删题目的规则；认顾客的邮箱题被删了就清空选择。
 * 没有要清理的返回原对象（不改入参）。
 */
export function pruneShopifySync(def: FormDef): FormDef {
    const sync = def.settings.shopify;
    if (!sync) return def;
    const bindings = sync.bindings.filter(b => findQuestion(def, b.questionId));
    const emailGone = !!sync.emailQuestionId && !findQuestion(def, sync.emailQuestionId);
    if (bindings.length === sync.bindings.length && !emailGone) return def;
    return {
        ...def,
        settings: { ...def.settings, shopify: { ...sync, bindings, emailQuestionId: emailGone ? '' : sync.emailQuestionId } }
    };
}

// ── 推送计划 ─────────────────────────────────────────────────────────

export interface PlannedMetafield {
    namespace: string;
    key: string;
    type: MetafieldType;
    value: string;
}

export interface PlanIssue {
    questionId: string;
    code: BindingIssue | 'invalid_value';
    /** 'tag' 或 'namespace.key'。 */
    target: string;
}

export interface ShopifyPlan {
    email: string | null;
    createIfMissing: boolean;
    tags: string[];
    metafields: PlannedMetafield[];
    issues: PlanIssue[];
    /** 非 null = 整份不推。 */
    skipReason: ShopifySkipReason | null;
}

function asNumber(v: AnswerValue | undefined): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return null;
}

interface Picked {
    option: ChoiceOption;
    /** 选项上「其他」的手填文字。 */
    detail: string | null;
}

/** 选择题选中的选项（按题目里的顺序无关，按答案顺序）。认不出的值丢掉。 */
function pickedOptions(q: Question, answers: Answers): Picked[] {
    if (!hasOptions(q)) return [];
    const v = answers[q.key];
    const values = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
    const out: Picked[] = [];
    for (const value of values) {
        const option = q.options.find(o => o.value === value);
        if (!option) continue;
        const d = answers[detailKey(q, option)];
        out.push({ option, detail: typeof d === 'string' && d.trim() ? d.trim() : null });
    }
    return out;
}

function labelOf(def: FormDef, o: ChoiceOption): string {
    return ptx(o.label, def.defaultLocale, def.defaultLocale).trim() || o.value;
}

function tagsFor(def: FormDef, q: Question, answers: Answers, t: ShopifyTagTarget): string[] {
    const prefix = t.prefix ?? '';
    if (hasOptions(q)) {
        return pickedOptions(q, answers).flatMap(p => t.byChoice?.[p.option.value] ?? [`${prefix}${labelOf(def, p.option)}`]);
    }
    if (q.type === 'consent') {
        // 同意勾选：映射键是 'true' / 'false'；勾上了但没映射时打「前缀 + 字段名」。
        const checked = answers[q.key] === true;
        return t.byChoice?.[String(checked)] ?? (checked ? [`${prefix}${q.key}`] : []);
    }
    const n = asNumber(answers[q.key]);
    return n === null ? [] : [`${prefix}${n}`];
}

/** 选择题的写入值：映射值或选项文字，后面跟上「其他」的手填文字。 */
function choiceValues(def: FormDef, q: Question, answers: Answers, byChoice: Record<string, string> | undefined): string[] {
    return pickedOptions(q, answers).flatMap(p => {
        const v = byChoice?.[p.option.value] ?? labelOf(def, p.option);
        return p.detail ? [v, p.detail] : [v];
    });
}

/** 按字段类型换算成字符串。换算不了返回 null。 */
function metafieldValue(def: FormDef, q: Question, answers: Answers, t: ShopifyMetafieldTarget): string | null {
    const raw = answers[q.key];
    const texts = hasOptions(q) ? choiceValues(def, q, answers, t.byChoice) : typeof raw === 'string' ? [raw.trim()] : [];
    switch (t.type) {
        case 'single_line_text_field':
            if (texts.length) return texts.join(', ').replace(/\s*\n\s*/g, ' ');
            return asNumber(raw) === null ? null : String(asNumber(raw));
        case 'multi_line_text_field':
            return texts.length ? texts.join('\n') : null;
        case 'list.single_line_text_field':
            return texts.length ? JSON.stringify(texts) : null;
        case 'number_integer': {
            const n = asNumber(raw);
            return n !== null && Number.isInteger(n) ? String(n) : null;
        }
        case 'number_decimal': {
            const n = asNumber(raw);
            return n === null ? null : String(n);
        }
        case 'date':
            return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? raw.trim() : null;
        case 'boolean':
            return typeof raw === 'boolean' ? String(raw) : null;
        default:
            return null;
    }
}

function targetLabel(t: ShopifyTarget): string {
    return t.kind === 'tag' ? 'tag' : `${t.namespace}.${t.key}`;
}

function emailOf(def: FormDef, sync: ShopifySync, answers: Answers): { email: string | null; reason: ShopifySkipReason | null } {
    const q = findQuestion(def, sync.emailQuestionId);
    const v = q ? answers[q.key] : undefined;
    if (typeof v !== 'string' || !v.trim()) return { email: null, reason: 'no_email' };
    const email = v.trim();
    return looksLikeEmail(email) ? { email, reason: null } : { email: null, reason: 'invalid_email' };
}

/**
 * 答卷 → 推送计划。表单没开推送、或没选邮箱题时返回 null（= 不推，也不留记录）。
 * `answers` 是服务端校验过的答案（以题目 key 为键）。
 */
export function planShopifyPush(def: FormDef, answers: Answers): ShopifyPlan | null {
    const sync = def.settings.shopify;
    if (!sync?.enabled || !sync.emailQuestionId) return null;

    const tags: string[] = [...sync.constTags];
    const metafields = new Map<string, PlannedMetafield>();
    const issues: PlanIssue[] = [];

    for (const b of sync.bindings) {
        const target = targetLabel(b.target);
        const q = findQuestion(def, b.questionId);
        if (!q) { issues.push({ questionId: b.questionId, code: 'question_missing', target }); continue; }
        if (!isCompatible(q, b.target)) { issues.push({ questionId: b.questionId, code: 'incompatible', target }); continue; }
        if (isEmptyAnswer(answers[q.key]) && q.type !== 'consent') continue;

        if (b.target.kind === 'tag') {
            tags.push(...tagsFor(def, q, answers, b.target));
            continue;
        }
        const value = metafieldValue(def, q, answers, b.target);
        if (value === null) { issues.push({ questionId: b.questionId, code: 'invalid_value', target }); continue; }
        const { namespace, key, type } = b.target;
        metafields.set(target, { namespace, key, type, value });
    }

    const { email, reason } = emailOf(def, sync, answers);
    const plan = { tags: uniqueTags(tags), metafields: [...metafields.values()] };
    const nothing = !plan.tags.length && !plan.metafields.length && !sync.createIfMissing;
    return {
        email,
        createIfMissing: sync.createIfMissing,
        ...plan,
        issues,
        skipReason: reason ?? (nothing ? 'nothing_to_write' : null)
    };
}
