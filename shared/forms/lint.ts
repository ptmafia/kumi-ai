/**
 * 表单的结构规则 —— 编辑器（标红提示）、AI 修复（repairForm）、发布前校验（checkPublishable）、
 * 填写页与后端（按真实路径校验、丢掉没走过的分支）共用同一份，免得几处各守一半。
 *
 *   computePath   从第 1 步按跳转规则推算填写者实际经过的步骤（前后端共用，后端以它为准）
 *   pathAnswers   只留路径上、且按显示条件显示的题目的答案（退回改走别的分支后，旧分支的答案不再提交、不再入库）
 *   repairLogic   把跳转规则修到合法：去掉往回跳、引用无效题目 / 选项 / 运算符的条件
 *   lintForm      列出发布前必须解决的问题
 */

import { isImageAssetUrl } from '../images.ts';
import {
    allQuestions, carryOf, detailKey, findQuestion, hasOptions, isMultiChoice, isShown, KEY_PATTERN, EVENT_NAME_PATTERN, ptx,
    resolveNext, type Answers, type Condition, type ConditionOp, type DisplayCondition, type FormDef, type LogicRule, type Question
} from './form.ts';
import { carryUsages, type CarrySourceProblem } from './carryForward.ts';
import { pipeSlotSkippable, pipeUsages, stripPipes, type PipeSourceProblem } from './piping.ts';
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

/** 只保留路径上那些步骤里、按显示条件显示的题目的答案（含追加填写字段）。 */
export function pathAnswers(form: FormDef, answers: Answers, stepIds: readonly string[]): Answers {
    const on = new Set(stepIds);
    const out: Answers = {};
    for (const s of form.steps) {
        if (!on.has(s.id)) continue;
        for (const it of s.items) {
            if (it.kind !== 'question' || !isShown(form, it, answers)) continue;
            for (const f of answerFieldsOf(it)) if (answers[f] !== undefined) out[f] = answers[f]!;
        }
    }
    return out;
}

/**
 * 路径会随答案变：路径外的答案可能让推算出的路径不同（条件引用了别的分支的题）；
 * 隐藏题的答案去掉后，引用它的显示条件也可能跟着变。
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

// ── 显示条件 ──────────────────────────────────────────────────────────

/** 每道题在整份表单里的先后位置（跨步骤连续编号）。显示条件只能引用位置在自己前面的题。 */
export function questionOrder(form: FormDef): Map<string, number> {
    const m = new Map<string, number>();
    allQuestions(form).forEach((x, i) => m.set(x.q.id, i));
    return m;
}

/** 显示条件里一条条件的问题；null = 有效。 */
export function showIfProblem(c: Condition, selfId: string, form: FormDef, order = questionOrder(form)): 'question_missing' | 'op_invalid' | 'value_invalid' | 'question_later' | null {
    const p = conditionProblem(c, form);
    if (p) return p;
    return (order.get(c.questionId) ?? Infinity) < (order.get(selfId) ?? -1) ? null : 'question_later';
}

/** 去掉失效的条件；一条不剩就返回 null（= 总是显示）。 */
function repairShowIf(sc: DisplayCondition | null | undefined, selfId: string, form: FormDef, order: Map<string, number>): { showIf: DisplayCondition | null; removed: number } {
    if (!sc) return { showIf: null, removed: 0 };
    const all = Array.isArray(sc.conditions) ? sc.conditions : [];
    const conditions = all.filter(c => c && showIfProblem(c, selfId, form, order) === null);
    const removed = all.length - conditions.length;
    return { showIf: conditions.length ? { match: sc.match === 'any' ? 'any' : 'all', conditions } : null, removed };
}

// ── 逻辑修复 ──────────────────────────────────────────────────────────

/**
 * 把跳转规则修到合法（编辑器调整结构后、AI 改完后调用）：
 *   - 目标必须是后面的步骤或结束页（往回跳会让填写者在两步之间打转）；
 *   - 条件里的题必须在本步或之前（否则离开本步时还没作答，条件永远不成立）；
 *   - 运算符适用于题型、取值有效（选项值存在等）；
 *   - 一条条件都不剩的规则整条去掉；
 *   - 「否则去」的目标必须是后面的步骤或结束页，否则去掉（回到默认去处）。
 * 自定义事件里的条件：题目必须存在、条件有效，否则去掉该事件的条件触发。
 * 题目的显示条件：去掉失效或引用了后面题目的条件，一条不剩就去掉显示条件（题目改为总是显示）。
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
        // 「否则去」指向已删除或不在后面的目标：去掉，回到默认去处。
        if (s.fallback) {
            const ti = stepIndex.get(s.fallback);
            if (!(endingIds.has(s.fallback) || (ti !== undefined && ti > si))) { delete s.fallback; removed++; }
        } else if (s.fallback === null) delete s.fallback;
    });

    const order = questionOrder(f);
    for (const s of f.steps) {
        for (const it of s.items) {
            if (it.kind !== 'question' || it.showIf === undefined) continue;
            const r = repairShowIf(it.showIf, it.id, f, order);
            removed += r.removed;
            if (r.showIf) it.showIf = r.showIf; else delete it.showIf;
        }
    }

    f.events = f.events.filter(e => {
        if (e.trigger === 'answer_match' && (!e.condition || conditionProblem(e.condition, f) !== null)) { removed++; return false; }
        if (e.trigger === 'step_complete' && e.stepId && e.stepId !== '*' && !stepIndex.has(e.stepId)) { removed++; return false; }
        return true;
    });
    return { form: f, removed };
}

// ── 题干里的引用 ───────────────────────────────────────────────────────

/** 一段要先翻译、再填进外层句子的短语（Kumi：引用 / 继承的提示语由「位置」与「原因」两段拼成）。 */
export interface IssuePart { text: string; vars?: Params }

/** 引用所在的位置，用在提示语里：「第 2 步的标题」「『你最常买什么』」「结束页」。 */
function pipeWhere(def: FormDef, path: string): { at: IssuePart; questionId?: string } {
    // i18n-ignore：解析程序生成的引用位置路径（结构：没命中就当作结束页）
    const m = /^steps\.(\d+)(?:\.items\.(\d+))?\.(\w+)/.exec(path);
    if (!m) return { at: { text: msg('结束页') } };
    const si = Number(m[1]);
    const n = si + 1;
    if (m[2] === undefined) return { at: m[3] === 'title' ? { text: msg('第 {n} 步的标题'), vars: { n } } : { text: msg('第 {n} 步的说明'), vars: { n } } };
    const it = def.steps[si]?.items[Number(m[2])];
    if (!it) return { at: { text: msg('第 {n} 步'), vars: { n } } };
    if (it.kind === 'note') return { at: { text: msg('第 {n} 步的说明文字'), vars: { n } } };
    return { at: { text: msg('「{title}」'), vars: { title: stripPipes(ptx(it.title, def.defaultLocale, def.defaultLocale) || it.key) } }, questionId: it.id };
}

/** 为什么这道题不能被引用 —— 接在「引用的题」后面的半句。 */
const PIPE_SOURCE_REASON: Record<Exclude<PipeSourceProblem, 'missing' | 'not_earlier'>, string> = {
    type: msg('是多选 / 矩阵 / 同意条款，答案拼不进一句话'),
    other_blank: msg('有「其他」选项但没要求必填追加内容，选了它的人没有文字可以替换进句子'),
    optional: msg('不是必填，填写者可以跳过'),
    conditional: msg('自己带显示条件，条件不满足时不显示、答案也不提交'),
    carry_empty: msg('的选项继承自一道带互斥选项（如「以上都不是」）的题，只选了那一项的人一项都继承不到，这道题整道不显示'),
    skippable: msg('所在的步骤有跳转规则能绕过去，走那条路的人看不到它')
};

/** 为什么这道题不能当继承来源 —— 接在「选项来源」后面的半句。 */
const CARRY_SOURCE_REASON: Record<Exclude<CarrySourceProblem, 'missing' | 'not_earlier'>, string> = {
    type: msg('不是多选题，没有「选中的那几项」可以继承'),
    optional: msg('不是必填，填写者可以跳过'),
    conditional: msg('自己带显示条件，条件不满足时不显示、答案也不提交'),
    skippable: msg('所在的步骤有跳转规则能绕过去，走那条路的人看不到它')
};

type AddIssue = (i: Omit<FormIssue, 'message'>) => void;

/** 选项继承（optionsFrom）有没有问题。 */
function lintCarry(def: FormDef, add: AddIssue): void {
    for (const u of carryUsages(def)) {
        const title = stripPipes(ptx(u.q.title, def.defaultLocale, def.defaultLocale) || u.q.key);
        if (u.problem === 'missing') {
            add({ code: 'CARRY_QUESTION_MISSING', questionId: u.q.id, text: msg('「{title}」的选项来源是一道已删除的题。'), vars: { title } });
        } else if (u.problem === 'not_earlier') {
            add({ code: 'CARRY_QUESTION_LATER', questionId: u.q.id, text: msg('「{title}」的选项来源在同一步或后面的步骤，显示这道题时它还没提交。选项只能继承前面步骤的题。'), vars: { title } });
        } else if (u.problem) {
            add({ code: 'CARRY_SOURCE_INVALID', questionId: u.q.id, carryProblem: u.problem, text: msg('「{title}」的选项来源{reason}——选项会是空的。'), vars: { title }, parts: { reason: { text: CARRY_SOURCE_REASON[u.problem] } } });
        }
    }
}

/** 题干等文字里引用别的题的答案（`{{a:题目id}}`）有没有问题。 */
function lintPipes(def: FormDef, add: AddIssue): void {
    for (const u of pipeUsages(def)) {
        const { at, questionId } = pipeWhere(def, u.path);
        const parts = { at };
        if (!u.slotAllowed) {
            add({ code: 'PIPE_SLOT_INVALID', questionId, text: msg('{at}不能引用别的题的答案（选项文字、矩阵行列标签和开始页都不支持）。'), parts });
        } else if (u.problem === 'carry_empty' && pipeSlotSkippable(u.path)) {
            // 来源是继承题、有可能一项都继承不到 —— 但引用它的是题目 / 说明块自己的文字，
            // 填写时 `isShown` 会把它整个跳过，不会出现残句。不拦。
        } else if (u.problem === 'missing') {
            add({ code: 'PIPE_QUESTION_MISSING', questionId, text: msg('{at}引用了一道已删除的题。'), parts });
        } else if (u.problem === 'not_earlier') {
            add({ code: 'PIPE_QUESTION_LATER', questionId, text: msg('{at}引用了同一步或后面步骤的题，显示时它还没提交。只能引用前面步骤的题。'), parts });
        } else if (u.problem) {
            // pipeProblem 带上**具体是哪一条**不满足：五条准入条件的提示语差别很大，
            // 只说「可能不会被作答」的话，用户得自己一条条试。
            add({ code: 'PIPE_SOURCE_INVALID', questionId, pipeProblem: u.problem, text: msg('{at}引用的题{reason}——引用会落空。'), parts: { at, reason: { text: PIPE_SOURCE_REASON[u.problem] } } });
        }
    }
}

// ── 发布前检查 ────────────────────────────────────────────────────────

export type FormIssueCode =
    | 'NO_QUESTIONS' | 'KEY_INVALID' | 'KEY_DUPLICATED' | 'DETAIL_KEY_CONFLICT'
    | 'OPTIONS_EMPTY' | 'OPTION_VALUE_INVALID' | 'MATRIX_EMPTY' | 'RANGE_INVALID'
    | 'LOGIC_TARGET_MISSING' | 'LOGIC_BACKWARD' | 'LOGIC_QUESTION_MISSING' | 'LOGIC_QUESTION_LATER' | 'LOGIC_CONDITION_INVALID' | 'LOGIC_FALLBACK_INVALID'
    | 'SHOW_IF_QUESTION_MISSING' | 'SHOW_IF_QUESTION_LATER' | 'SHOW_IF_CONDITION_INVALID'
    | 'PIPE_QUESTION_MISSING' | 'PIPE_QUESTION_LATER' | 'PIPE_SOURCE_INVALID' | 'PIPE_SLOT_INVALID'
    | 'CARRY_QUESTION_MISSING' | 'CARRY_QUESTION_LATER' | 'CARRY_SOURCE_INVALID'
    | 'EVENT_NAME_INVALID' | 'EVENT_QUESTION_MISSING' | 'EVENT_CONDITION_INVALID'
    | 'REDIRECT_INVALID' | 'ENDING_IMAGE_INVALID' | 'FORWARD_URL_INVALID';

export interface FormIssue {
    code: FormIssueCode;
    /** 说明的源文案模板（Kumi：登记在 officialModules 词表里，界面 t(text, vars)、服务端 translate(locale, text, vars)）。 */
    text: string;
    vars?: Params;
    /** 先翻译再填进 text 的短语（{at}「第 2 步的标题」、{reason}「不是必填…」）。 */
    parts?: Record<string, IssuePart>;
    /** 填好占位值的中文说明。 */
    message: string;
    stepId?: string;
    questionId?: string;
    ruleId?: string;
    /** 自定义事件相关的问题：事件规则的 id。 */
    eventId?: string;
    /** PIPE_SOURCE_INVALID：五条准入条件里具体是哪一条不满足（管理端据此给出对应的提示语）。 */
    pipeProblem?: Exclude<PipeSourceProblem, 'missing' | 'not_earlier'>;
    /** CARRY_SOURCE_INVALID：选项继承的来源题具体差在哪一条。 */
    carryProblem?: Exclude<CarrySourceProblem, 'missing' | 'not_earlier'>;
}

/** 把一条问题渲染成一句话：parts 里的短语先经 render（翻译）再和 vars 一起填进 text。 */
export function issueMessage(i: Pick<FormIssue, 'text' | 'vars' | 'parts'>, render: (p: IssuePart) => string): string {
    const vars: Params = { ...(i.vars ?? {}) };
    for (const [k, p] of Object.entries(i.parts ?? {})) vars[k] = render(p);
    return render({ text: i.text, vars });
}

/** 列出所有让表单不能发布的问题。空数组 = 可以发布。 */
export function lintForm(def: FormDef): FormIssue[] {
    const issues: FormIssue[] = [];
    const add = (i: Omit<FormIssue, 'message'>) => issues.push({ ...i, message: issueMessage(i, (p) => interpolate(p.text, p.vars)) });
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

        // 继承选项的题自己没有 options / rows，那是正常的 —— 选项填写时才按来源题的作答算出来。
        const carried = !!carryOf(q);
        if (hasOptions(q)) {
            if (!q.options.length && !carried) add({ code: 'OPTIONS_EMPTY', questionId: q.id, text: msg('「{title}」没有选项。'), vars: { title } });
            const vals = new Set<string>();
            for (const o of q.options) {
                if (!o.value || vals.has(o.value)) { add({ code: 'OPTION_VALUE_INVALID', questionId: q.id, text: msg('「{title}」的选项值为空或重复。'), vars: { title } }); break; }
                vals.add(o.value);
            }
        }
        if (q.type === 'matrix' && ((!q.rows.length && !carried) || !q.columns.length)) add({ code: 'MATRIX_EMPTY', questionId: q.id, text: msg('「{title}」的行或列为空。'), vars: { title } });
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
        if (s.fallback) {
            const ti = stepIndex.get(s.fallback);
            if (!(endingIds.has(s.fallback) || (ti !== undefined && ti > si))) {
                add({ stepId: s.id, code: 'LOGIC_FALLBACK_INVALID', text: msg('第 {n} 步的「否则去」指向了不存在或不在后面的步骤，填写时会改走默认去处（下一步）。'), vars: { n } });
            }
        }
    });

    const order = questionOrder(def);
    for (const { q } of qs) {
        const title = ptx(q.title, def.defaultLocale, def.defaultLocale) || q.key;
        for (const c of q.showIf?.conditions ?? []) {
            const p = showIfProblem(c, q.id, def, order);
            if (p === 'question_missing') add({ code: 'SHOW_IF_QUESTION_MISSING', questionId: q.id, text: msg('「{title}」的显示条件引用了已删除的题目。'), vars: { title } });
            else if (p === 'question_later') add({ code: 'SHOW_IF_QUESTION_LATER', questionId: q.id, text: msg('「{title}」的显示条件引用了它自己或排在它后面的题，显示它时那道题还没作答。'), vars: { title } });
            else if (p) add({ code: 'SHOW_IF_CONDITION_INVALID', questionId: q.id, text: msg('「{title}」的显示条件已失效（选项被删除、改了选项值或换了题型），请重新设置。'), vars: { title } });
        }
    }

    lintPipes(def, add);
    lintCarry(def, add);

    for (const e of def.events) {
        if (!EVENT_NAME_PATTERN.test(e.name)) add({ code: 'EVENT_NAME_INVALID', eventId: e.id, text: msg('事件名「{name}」不合法：以字母开头，只能包含字母、数字和 _ : . -，不能以 kumi_ 开头（留给内置事件）。'), vars: { name: e.name } });
        if (e.condition) {
            const p = conditionProblem(e.condition, def);
            if (p === 'question_missing') add({ code: 'EVENT_QUESTION_MISSING', eventId: e.id, text: msg('事件「{name}」引用了已删除的题目。'), vars: { name: e.name } });
            else if (p) add({ code: 'EVENT_CONDITION_INVALID', eventId: e.id, questionId: e.condition.questionId, text: msg('事件「{name}」的条件已失效（选项被删除、改了选项值或换了题型），请重新设置。'), vars: { name: e.name } });
        }
    }
    for (const e of def.endings) {
        if (e.redirectUrl && !/^https:\/\//i.test(e.redirectUrl)) add({ code: 'REDIRECT_INVALID', text: msg('结束页的跳转地址必须以 https:// 开头。') });
        if (e.image && !/^https:\/\//i.test(e.image) && !isImageAssetUrl(e.image)) add({ code: 'ENDING_IMAGE_INVALID', text: msg('结束页的图片地址必须以 https:// 开头。') });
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
