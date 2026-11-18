/**
 * 表单的结构规则 —— 编辑器（标红提示）、AI 修复（repairForm）、发布前校验（checkPublishable）、
 * 填写页与后端（按真实路径校验、丢掉没走过的分支）共用同一份，免得几处各守一半。
 *
 *   computePath   从第 1 步按跳转规则推算填写者实际经过的步骤（前后端共用，后端以它为准）
 *   pathAnswers   只留路径上题目的答案（退回改走别的分支后，旧分支的答案不再提交、不再入库）
 *   repairLogic   把跳转规则修到合法：去掉往回跳、引用无效题目 / 选项 / 运算符的条件
 *   lintForm      列出发布前必须解决的问题
 */

import {
    allQuestions, detailKey, findQuestion, hasOptions, isMultiChoice, KEY_PATTERN, EVENT_NAME_PATTERN, ptx,
    resolveNext, type Answers, type Condition, type ConditionOp, type FormDef, type LogicRule, type Question
} from './form.ts';
import { interpolate, msg, type Params } from '../i18n/index.ts';

// ── 运算符 ────────────────────────────────────────────────────────────

/** 某道题能用哪些运算符（顺序 = 编辑器里的默认优先级）。 */
export function opsForQuestion(q: Question): ConditionOp[] {
    if (hasOptions(q)) return isMultiChoice(q) ? ['includes', 'excludes', 'answered', 'notAnswered'] : ['eq', 'neq', 'answered', 'notAnswered'];
    switch (q.type) {
        case 'nps': case 'rating': case 'scale': case 'number':
            return ['between', 'eq', 'gt', 'lt', 'answered', 'notAnswered'];
        case 'text': case 'textarea': case 'email': case 'phone':
            return ['contains', 'notContains', 'answered', 'notAnswered'];
        default:
            return ['answered', 'notAnswered'];
    }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 条件对这道题是否成立得了：运算符适用于题型、取值形状对、选项值存在。不合法的条件求值会静默永不命中。 */
export function conditionProblem(c: Condition, form: FormDef): 'question_missing' | 'op_invalid' | 'value_invalid' | null {
    const q = findQuestion(form, c.questionId);
    if (!q) return 'question_missing';
    if (!opsForQuestion(q).includes(c.op)) return 'op_invalid';
    switch (c.op) {
        case 'answered': case 'notAnswered':
            return null;
        case 'eq': case 'neq': case 'includes': case 'excludes':
            if (hasOptions(q)) return typeof c.value === 'string' && q.options.some(o => o.value === c.value) ? null : 'value_invalid';
            return isNum(c.value) ? null : 'value_invalid';
        case 'gt': case 'lt':
            return isNum(c.value) ? null : 'value_invalid';
        case 'between':
            return Array.isArray(c.value) && c.value.length === 2 && isNum(c.value[0]) && isNum(c.value[1]) ? null : 'value_invalid';
        case 'contains': case 'notContains':
            return typeof c.value === 'string' && c.value.trim() !== '' ? null : 'value_invalid';
    }
}

// ── 路径 ─────────────────────────────────────────────────────────────

export interface FormPath {
    /** 经过的步骤 id，按顺序。 */
    stepIds: string[];
    /** 落到的结束页 id（推算到底时）。 */
    endingId: string | null;
}

/**
 * 按当前答案，从第 1 步起逐步应用跳转规则，得到填写者「应当」经过的步骤。
 * 后续步骤还没作答时，它们的规则按空答案求值（通常走默认的下一步），所以对半途的答卷也成立。
 * 防环：同一步第二次出现就停（发布校验已禁止往回跳，这里只是兜底）。
 */
export function computePath(form: FormDef, answers: Answers): FormPath {
    const stepIds: string[] = [];
    const seen = new Set<number>();
    let i = 0;
    while (i >= 0 && i < form.steps.length && !seen.has(i)) {
        seen.add(i);
        stepIds.push(form.steps[i]!.id);
        const next = resolveNext(form, i, answers);
        if (next.kind === 'ending') return { stepIds, endingId: next.id || null };
        i = next.index;
    }
    return { stepIds, endingId: null };
}

/** 一道题的答案占用的所有字段：题目 key 本身 + 各选项的追加填写（含旧版 `${key}_other`）。 */
export function answerFieldsOf(q: Question): string[] {
    const out = [q.key];
    if (hasOptions(q)) {
        for (const o of q.options) if (o.allowOther) out.push(detailKey(q, o));
        if (q.options.some(o => o.allowOther)) out.push(`${q.key}_other`);
    }
    return out;
}

/** 只保留路径上那些步骤里题目的答案（含追加填写字段）。 */
export function pathAnswers(form: FormDef, answers: Answers, stepIds: readonly string[]): Answers {
    const on = new Set(stepIds);
    const out: Answers = {};
    for (const s of form.steps) {
        if (!on.has(s.id)) continue;
        for (const it of s.items) {
            if (it.kind !== 'question') continue;
            for (const f of answerFieldsOf(it)) if (answers[f] !== undefined) out[f] = answers[f]!;
        }
    }
    return out;
}

/**
 * 路径会随答案变：路径外的答案可能让推算出的路径不同（条件引用了别的分支的题）。
 * 反复「推算 → 过滤」直到稳定，最多几轮。返回最终路径和过滤后的答案。
 */
export function resolveAnswers(form: FormDef, answers: Answers): { path: FormPath; answers: Answers } {
    let cur = answers;
    let path = computePath(form, cur);
    for (let round = 0; round < 5; round++) {
        const next = pathAnswers(form, cur, path.stepIds);
        const nextPath = computePath(form, next);
        const stable = nextPath.stepIds.join('|') === path.stepIds.join('|') && Object.keys(next).length === Object.keys(cur).length;
        cur = next;
        path = nextPath;
        if (stable) break;
    }
    return { path, answers: cur };
}

// ── 逻辑修复 ──────────────────────────────────────────────────────────

/**
 * 把跳转规则修到合法（编辑器调整结构后、AI 改完后调用）：
 *   - 目标必须是后面的步骤或结束页（往回跳会让填写者在两步之间打转）；
 *   - 条件里的题必须在本步或之前（否则离开本步时还没作答，条件永远不成立）；
 *   - 运算符适用于题型、取值有效（选项值存在等）；
 *   - 一条条件都不剩的规则整条去掉。
 * 自定义事件里的条件：题目必须存在、条件有效，否则去掉该事件的条件触发。
 * 返回新表单（不改入参）和去掉了几条。
 */
export function repairLogic(form: FormDef): { form: FormDef; removed: number } {
    const f = structuredClone(form);
    let removed = 0;
    const stepIndex = new Map(f.steps.map((s, i) => [s.id, i]));
    const endingIds = new Set(f.endings.map(e => e.id));
    const qStep = new Map<string, number>();
    f.steps.forEach((s, i) => { for (const it of s.items) if (it.kind === 'question') qStep.set(it.id, i); });

    f.steps.forEach((s, si) => {
        const kept: LogicRule[] = [];
        for (const r of s.logic ?? []) {
            const ti = stepIndex.get(r.goTo);
            const targetOk = endingIds.has(r.goTo) || (ti !== undefined && ti > si);
            const conditions = (Array.isArray(r.conditions) ? r.conditions : []).filter(c =>
                c && conditionProblem(c, f) === null && (qStep.get(c.questionId) ?? Infinity) <= si);
            if (!targetOk || !conditions.length) { removed++; continue; }
            if (conditions.length !== r.conditions.length) removed++;
            kept.push({ ...r, match: r.match === 'any' ? 'any' : 'all', conditions });
        }
        s.logic = kept;
    });

    f.events = f.events.filter(e => {
        if (e.trigger === 'answer_match' && (!e.condition || conditionProblem(e.condition, f) !== null)) { removed++; return false; }
        if (e.trigger === 'step_complete' && e.stepId && e.stepId !== '*' && !stepIndex.has(e.stepId)) { removed++; return false; }
        return true;
    });
    return { form: f, removed };
}

// ── 发布前检查 ────────────────────────────────────────────────────────

export type FormIssueCode =
    | 'NO_QUESTIONS' | 'KEY_INVALID' | 'KEY_DUPLICATED' | 'DETAIL_KEY_CONFLICT'
    | 'OPTIONS_EMPTY' | 'OPTION_VALUE_INVALID' | 'MATRIX_EMPTY' | 'RANGE_INVALID'
    | 'LOGIC_TARGET_MISSING' | 'LOGIC_BACKWARD' | 'LOGIC_QUESTION_MISSING' | 'LOGIC_QUESTION_LATER' | 'LOGIC_CONDITION_INVALID'
    | 'EVENT_NAME_INVALID' | 'EVENT_QUESTION_MISSING' | 'EVENT_CONDITION_INVALID'
    | 'REDIRECT_INVALID' | 'ENDING_IMAGE_INVALID' | 'FORWARD_URL_INVALID';

export interface FormIssue {
    code: FormIssueCode;
    /** 说明的源文案模板（Kumi：登记在 officialModules 词表里，界面 t(text, vars)、服务端 translate(locale, text, vars)）。 */
    text: string;
    vars?: Params;
    /** 填好占位值的中文说明。 */
    message: string;
    stepId?: string;
    questionId?: string;
    ruleId?: string;
    /** 自定义事件相关的问题：事件规则的 id。 */
    eventId?: string;
}

/** 列出所有让表单不能发布的问题。空数组 = 可以发布。 */
export function lintForm(def: FormDef): FormIssue[] {
    const issues: FormIssue[] = [];
    const add = (i: Omit<FormIssue, 'message'>) => issues.push({ ...i, message: interpolate(i.text, i.vars) });
    const qs = allQuestions(def);
    if (!qs.length) add({ code: 'NO_QUESTIONS', text: msg('表单里至少要有一道题才能发布。') });

    // 字段名：题目 key 与追加填写字段放在同一个命名空间里，任何两者都不能撞。
    // 只有两道题的 key 本身相同才算「字段名重复」；涉及追加填写字段的都是 DETAIL_KEY_CONFLICT（与题目顺序无关）。
    const owner = new Map<string, { qid: string; isKey: boolean; title: string }>();
    for (const { q } of qs) {
        const title = ptx(q.title, def.defaultLocale, def.defaultLocale) || q.key;
        if (!KEY_PATTERN.test(q.key)) add({ code: 'KEY_INVALID', questionId: q.id, text: msg('字段名「{key}」不合法：只能用小写字母、数字和下划线，并以字母开头。'), vars: { key: q.key } });
        for (const f of answerFieldsOf(q)) {
            const isKey = f === q.key;
            const prev = owner.get(f);
            if (prev && prev.qid !== q.id) {
                if (isKey && prev.isKey) {
                    add({ code: 'KEY_DUPLICATED', questionId: q.id, text: msg('字段名「{key}」重复了，每道题的字段名必须唯一。'), vars: { key: q.key } });
                } else {
                    // 报在带追加填写的那道题上：要改的是它的选项值（或另一道题的字段名）。
                    const detailOwner = isKey ? { id: prev.qid, title: prev.title } : { id: q.id, title };
                    add({ code: 'DETAIL_KEY_CONFLICT', questionId: detailOwner.id,
                        text: msg('「{title}」的追加填写字段「{field}」和另一道题的字段名冲突，请改字段名或选项值。'), vars: { title: detailOwner.title, field: f } });
                }
            }
            if (!prev) owner.set(f, { qid: q.id, isKey, title });
        }

        if (hasOptions(q)) {
            if (!q.options.length) add({ code: 'OPTIONS_EMPTY', questionId: q.id, text: msg('「{title}」没有选项。'), vars: { title } });
            const vals = new Set<string>();
            for (const o of q.options) {
                if (!o.value || vals.has(o.value)) { add({ code: 'OPTION_VALUE_INVALID', questionId: q.id, text: msg('「{title}」的选项值为空或重复。'), vars: { title } }); break; }
                vals.add(o.value);
            }
        }
        if (q.type === 'matrix' && (!q.rows.length || !q.columns.length)) add({ code: 'MATRIX_EMPTY', questionId: q.id, text: msg('「{title}」的行或列为空。'), vars: { title } });
        const range = rangeProblem(q);
        if (range) add({ code: 'RANGE_INVALID', questionId: q.id, text: range, vars: { title } });
    }

    const stepIndex = new Map(def.steps.map((s, i) => [s.id, i]));
    const endingIds = new Set(def.endings.map(e => e.id));
    const qStep = new Map<string, number>();
    def.steps.forEach((s, i) => { for (const it of s.items) if (it.kind === 'question') qStep.set(it.id, i); });

    def.steps.forEach((s, si) => {
        const n = si + 1;
        for (const r of s.logic) {
            const base = { stepId: s.id, ruleId: r.id };
            const ti = stepIndex.get(r.goTo);
            if (ti === undefined && !endingIds.has(r.goTo)) add({ ...base, code: 'LOGIC_TARGET_MISSING', text: msg('第 {n} 步有一条跳转规则指向了不存在的步骤或结束页。'), vars: { n } });
            else if (ti !== undefined && ti <= si) add({ ...base, code: 'LOGIC_BACKWARD', text: msg('第 {n} 步有一条跳转规则跳回了本步或之前的步骤，填写者会在几步之间打转。只能跳到后面的步骤或结束页。'), vars: { n } });
            if (!r.conditions.length) add({ ...base, code: 'LOGIC_CONDITION_INVALID', text: msg('第 {n} 步有一条跳转规则没有条件。'), vars: { n } });
            for (const c of r.conditions) {
                const p = conditionProblem(c, def);
                if (p === 'question_missing') add({ ...base, code: 'LOGIC_QUESTION_MISSING', text: msg('第 {n} 步有一条跳转规则引用了已删除的题目。'), vars: { n } });
                else if (p) add({ ...base, code: 'LOGIC_CONDITION_INVALID', questionId: c.questionId, text: msg('第 {n} 步有一条跳转规则的条件已失效（选项被删除、改了选项值或换了题型），请重新设置。'), vars: { n } });
                else if ((qStep.get(c.questionId) ?? -1) > si) add({ ...base, code: 'LOGIC_QUESTION_LATER', questionId: c.questionId, text: msg('第 {n} 步有一条跳转规则引用了后面步骤的题目，离开本步时它还没作答，条件不会成立。'), vars: { n } });
            }
        }
    });

    for (const e of def.events) {
        if (!EVENT_NAME_PATTERN.test(e.name)) add({ code: 'EVENT_NAME_INVALID', eventId: e.id, text: msg('事件名「{name}」不合法：以字母开头，只能包含字母、数字和 _ : . -。'), vars: { name: e.name } });
        if (e.condition) {
            const p = conditionProblem(e.condition, def);
            if (p === 'question_missing') add({ code: 'EVENT_QUESTION_MISSING', eventId: e.id, text: msg('事件「{name}」引用了已删除的题目。'), vars: { name: e.name } });
            else if (p) add({ code: 'EVENT_CONDITION_INVALID', eventId: e.id, questionId: e.condition.questionId, text: msg('事件「{name}」的条件已失效（选项被删除、改了选项值或换了题型），请重新设置。'), vars: { name: e.name } });
        }
    }
    for (const e of def.endings) {
        if (e.redirectUrl && !/^https:\/\//i.test(e.redirectUrl)) add({ code: 'REDIRECT_INVALID', text: msg('结束页的跳转地址必须以 https:// 开头。') });
        if (e.image && !/^https:\/\//i.test(e.image)) add({ code: 'ENDING_IMAGE_INVALID', text: msg('结束页的图片地址必须以 https:// 开头。') });
    }
    if (def.settings.forward.enabled && !/^https:\/\//i.test(def.settings.forward.url)) add({ code: 'FORWARD_URL_INVALID', text: msg('转发地址必须以 https:// 开头。') });
    return issues;
}

/** 数值设置是否在可渲染、可作答的范围内（normalizeForm 已经夹过，这里兜住手写的 API 数据）。 */
function rangeProblem(q: Question): string | null {
    switch (q.type) {
        case 'rating':
            return Number.isInteger(q.max) && q.max >= 3 && q.max <= 10 ? null : msg('「{title}」的星星个数必须是 3–10。');
        case 'scale':
            return (q.min === 0 || q.min === 1) && Number.isInteger(q.max) && q.max >= 2 && q.max <= 10 && q.max > q.min ? null : msg('「{title}」的量表范围不对：起点是 0 或 1，终点 2–10。');
        case 'multiple': {
            const n = q.options.length;
            const lo = q.minSelect ?? null, hi = q.maxSelect ?? null;
            if (lo !== null && (!Number.isInteger(lo) || lo < 0 || lo > n)) return msg('「{title}」的最少选择数超过了选项数。');
            if (hi !== null && (!Number.isInteger(hi) || hi < 1 || hi > n)) return msg('「{title}」的最多选择数不对。');
            if (lo !== null && hi !== null && lo > hi) return msg('「{title}」的最少选择数大于最多选择数。');
            return null;
        }
        case 'number':
            return q.min != null && q.max != null && q.min > q.max ? msg('「{title}」的最小值大于最大值。') : null;
        case 'text': case 'textarea':
            return q.minLength != null && q.maxLength != null && q.minLength > q.maxLength ? msg('「{title}」的最少字数大于最多字数。') : null;
        default:
            return null;
    }
}
