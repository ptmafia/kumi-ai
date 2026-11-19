/**
 * 逻辑图的纯逻辑（不含界面）：表单 → 节点与连线、拖出来的一条线代表什么、把它写进表单。
 *
 * 图上有三种线，都直接对应表单里已有的数据，逻辑图本身不存任何东西（节点位置除外，见 layout.ts）：
 *   - 跳转线：某一步的跳转规则 LogicRule（step.logic），从这一步连到后面的步骤或结束页；
 *   - 默认线：都不命中时去下一步（最后一步去第一个结束页），虚线，不能编辑；
 *   - 显示条件线：题目 B 的 showIf 里引用了题目 A，就从 A 连到 B，一个条件一条线。
 *
 * 节点 id：'start'、`step:<步骤 id>`、`end:<结束页 id>`。
 * 连接点 id：步骤的入口 'in' / 出口 'out'；题目的入口 `qin:<题目 id>` / 出口 `qout:<题目 id>`。
 */

import { fallbackTarget, findQuestion, hasOptions, isMultiChoice, newId, type Condition, type FormDef, type LogicRule, type Question } from '../../../../shared/forms/form.ts';
import { conditionProblem, questionOrder, showIfProblem } from '../../../../shared/forms/lint.ts';

export const START_ID = 'start';
export const stepNodeId = (stepId: string) => `step:${stepId}`;
export const endNodeId = (endingId: string) => `end:${endingId}`;
export const qIn = (qid: string) => `qin:${qid}`;
export const qOut = (qid: string) => `qout:${qid}`;

export const jumpEdgeId = (ruleId: string) => `j:${ruleId}`;
export const showIfEdgeId = (targetQid: string, index: number) => `s:${targetQid}:${index}`;
export const fallbackEdgeId = (stepId: string) => `d:${stepId}`;

/** 可以当条件的题（与跳转规则、显示条件一致：矩阵和日期不行）。 */
export function canBeCondition(q: Question): boolean {
    return q.type !== 'matrix' && q.type !== 'date';
}

/** 节点 id 对应的跳转目标 id（步骤 id 或结束页 id）；开始节点或不认识的返回 null。 */
export function targetOf(nodeId: string): string | null {
    if (nodeId.startsWith('step:')) return nodeId.slice(5);
    if (nodeId.startsWith('end:')) return nodeId.slice(4);
    return null;
}

function stepIndexOfQuestion(form: FormDef, qid: string): number {
    return form.steps.findIndex(s => s.items.some(it => it.id === qid));
}

// ── 拖出来的线代表什么 ────────────────────────────────────────────────

export interface Connection {
    source: string | null;
    sourceHandle?: string | null;
    target: string | null;
    targetHandle?: string | null;
}

export type ConnectionIntent =
    /** 从步骤出口（或某道题的出口）连到后面的步骤 / 结束页 = 加一条跳转规则。questionId 有值时条件用这道题。 */
    | { kind: 'jump'; stepIndex: number; goTo: string; questionId: string | null }
    /** 从步骤出口连到后面的步骤 / 结束页，但这一步及之前没有能做条件的题 = 设「否则去」（没有规则时就是「总是去」）。 */
    | { kind: 'fallback'; stepIndex: number; goTo: string }
    /** 从题目 A 的出口连到题目 B 的入口 = 给 B 的显示条件加一个「看 A 的答案」的条件。 */
    | { kind: 'showIf'; sourceId: string; targetId: string }
    | { kind: 'invalid'; reason: InvalidReason };

export type InvalidReason =
    /** 跳转只能往后：连到了本步或前面的步骤。 */
    | 'jump_backward'
    /** 显示条件只能看前面的题：连到了排在前面的题（或自己）。 */
    | 'show_backward'
    /** 这道题的题型不能做条件（矩阵、日期）。 */
    | 'not_condition'
    /** 其他连法（例如步骤出口连到题目入口）。 */
    | 'unsupported';

/** 判断一条连线的意图。只读，不改表单。 */
export function classifyConnection(form: FormDef, c: Connection): ConnectionIntent {
    const sh = c.sourceHandle ?? '';
    const th = c.targetHandle ?? '';
    if (!c.source || !c.target) return { kind: 'invalid', reason: 'unsupported' };

    // 题目 → 题目：显示条件
    if (sh.startsWith('qout:') && th.startsWith('qin:')) {
        const sourceId = sh.slice(5);
        const targetId = th.slice(4);
        const src = findQuestion(form, sourceId);
        if (!src || !findQuestion(form, targetId)) return { kind: 'invalid', reason: 'unsupported' };
        if (!canBeCondition(src)) return { kind: 'invalid', reason: 'not_condition' };
        const order = questionOrder(form);
        if ((order.get(sourceId) ?? Infinity) >= (order.get(targetId) ?? -1)) return { kind: 'invalid', reason: 'show_backward' };
        return { kind: 'showIf', sourceId, targetId };
    }

    // 步骤出口 / 题目出口 → 步骤 / 结束页：跳转
    if ((sh === 'out' || sh.startsWith('qout:')) && th === 'in') {
        const goTo = targetOf(c.target);
        if (!goTo) return { kind: 'invalid', reason: 'unsupported' };
        let stepIndex: number;
        let questionId: string | null = null;
        if (sh === 'out') {
            const sid = targetOf(c.source);
            stepIndex = form.steps.findIndex(s => s.id === sid);
        } else {
            questionId = sh.slice(5);
            const q = findQuestion(form, questionId);
            if (!q) return { kind: 'invalid', reason: 'unsupported' };
            if (!canBeCondition(q)) return { kind: 'invalid', reason: 'not_condition' };
            stepIndex = stepIndexOfQuestion(form, questionId);
        }
        if (stepIndex < 0) return { kind: 'invalid', reason: 'unsupported' };
        const ti = form.steps.findIndex(s => s.id === goTo);
        if (ti >= 0 && ti <= stepIndex) return { kind: 'invalid', reason: 'jump_backward' };
        if (ti < 0 && !form.endings.some(e => e.id === goTo)) return { kind: 'invalid', reason: 'unsupported' };
        // 这一步及之前没有能做条件的题：加不了规则，就设成「总是去」。
        if (!questionId && !lastConditionQuestion(form, stepIndex)) return { kind: 'fallback', stepIndex, goTo };
        return { kind: 'jump', stepIndex, goTo, questionId };
    }

    return { kind: 'invalid', reason: 'unsupported' };
}

/** 本步及之前、离出口最近的一道可做条件的题（从步骤出口拖线时，新规则的条件默认看它）。 */
export function lastConditionQuestion(form: FormDef, stepIndex: number): Question | null {
    for (let i = stepIndex; i >= 0; i--) {
        const items = form.steps[i]?.items ?? [];
        for (let j = items.length - 1; j >= 0; j--) {
            const it = items[j]!;
            if (it.kind === 'question' && canBeCondition(it)) return it;
        }
    }
    return null;
}

// ── 写进表单（就地修改传入的草稿副本） ────────────────────────────────

/** 按一条连线的意图改表单。返回新建的线的 id（选中它、打开右栏编辑）；无效时返回 null 不改动。 */
export function applyConnection(form: FormDef, intent: ConnectionIntent, makeCondition: (q: Question) => Condition): string | null {
    if (intent.kind === 'jump') {
        const q = intent.questionId ? findQuestion(form, intent.questionId) : lastConditionQuestion(form, intent.stepIndex);
        if (!q) return null;
        const rule: LogicRule = { id: newId('l'), match: 'all', conditions: [makeCondition(q)], goTo: intent.goTo };
        form.steps[intent.stepIndex]!.logic.push(rule);
        return jumpEdgeId(rule.id);
    }
    if (intent.kind === 'fallback') {
        return setFallback(form, form.steps[intent.stepIndex]!.id, intent.goTo) ? fallbackEdgeId(form.steps[intent.stepIndex]!.id) : null;
    }
    if (intent.kind === 'showIf') {
        const target = findQuestion(form, intent.targetId);
        const src = findQuestion(form, intent.sourceId);
        if (!target || !src) return null;
        const sc = target.showIf && target.showIf.conditions.length ? target.showIf : { match: 'all' as const, conditions: [] };
        sc.conditions.push(makeCondition(src));
        target.showIf = sc;
        return showIfEdgeId(target.id, sc.conditions.length - 1);
    }
    return null;
}

/** 把跳转线的终点拖到别的节点上：改这条规则的目标。目标不合法返回 false 不改动。 */
export function retargetJump(form: FormDef, ruleId: string, targetNodeId: string): boolean {
    const goTo = targetOf(targetNodeId);
    if (!goTo) return false;
    const si = form.steps.findIndex(s => s.logic.some(r => r.id === ruleId));
    if (si < 0) return false;
    const ti = form.steps.findIndex(s => s.id === goTo);
    if (ti >= 0 && ti <= si) return false;
    if (ti < 0 && !form.endings.some(e => e.id === goTo)) return false;
    form.steps[si]!.logic.find(r => r.id === ruleId)!.goTo = goTo;
    return true;
}

/**
 * 改一步的「否则去」。goTo 是步骤 id 或结束页 id，必须在这一步后面；等于默认去处时不存（保持默认）。
 * 目标不合法返回 false 不改动。
 */
export function setFallback(form: FormDef, stepId: string, goTo: string): boolean {
    const si = form.steps.findIndex(s => s.id === stepId);
    if (si < 0) return false;
    const ti = form.steps.findIndex(s => s.id === goTo);
    if (ti >= 0 ? ti <= si : !form.endings.some(e => e.id === goTo)) return false;
    const step = form.steps[si]!;
    if (goTo === defaultNext(form, si)) delete step.fallback; else step.fallback = goTo;
    return true;
}

/** 删掉一条线对应的数据：跳转线删整条规则；显示条件线删那一个条件（删光了 = 总是显示）；「否则」线回到默认去处。 */
export function removeEdge(form: FormDef, edgeId: string): boolean {
    const ref = parseEdgeId(edgeId);
    if (ref?.kind === 'fallback') {
        const s = form.steps.find(x => x.id === ref.stepId);
        if (!s?.fallback) return false;
        delete s.fallback;
        return true;
    }
    if (ref?.kind === 'jump') {
        for (const s of form.steps) {
            const i = s.logic.findIndex(r => r.id === ref.ruleId);
            if (i >= 0) { s.logic.splice(i, 1); return true; }
        }
        return false;
    }
    if (ref?.kind === 'showIf') {
        const q = findQuestion(form, ref.questionId);
        if (!q?.showIf?.conditions[ref.index]) return false;
        q.showIf.conditions.splice(ref.index, 1);
        if (!q.showIf.conditions.length) q.showIf = null;
        return true;
    }
    return false;
}

export type EdgeRef = { kind: 'jump'; ruleId: string } | { kind: 'showIf'; questionId: string; index: number } | { kind: 'fallback'; stepId: string };

export function parseEdgeId(id: string): EdgeRef | null {
    if (id.startsWith('j:')) return { kind: 'jump', ruleId: id.slice(2) };
    if (id.startsWith('d:')) return { kind: 'fallback', stepId: id.slice(2) };
    const m = /^s:(.+):(\d+)$/.exec(id);
    if (m) return { kind: 'showIf', questionId: m[1]!, index: Number(m[2]) };
    return null;
}

// ── 只读的整体情况 ────────────────────────────────────────────────────

/** 一条跳转规则有没有问题：目标往回跳 / 已删除，或条件失效。 */
export function ruleProblem(form: FormDef, stepIndex: number, r: LogicRule): 'target' | 'condition' | null {
    const ti = form.steps.findIndex(s => s.id === r.goTo);
    if (ti >= 0 ? ti <= stepIndex : !form.endings.some(e => e.id === r.goTo)) return 'target';
    for (const c of r.conditions) {
        if (conditionProblem(c, form)) return 'condition';
        if (stepIndexOfQuestion(form, c.questionId) > stepIndex) return 'condition';
    }
    return r.conditions.length ? null : 'condition';
}

export function showIfConditionBroken(form: FormDef, targetId: string, c: Condition, order = questionOrder(form)): boolean {
    return showIfProblem(c, targetId, form, order) !== null;
}

/**
 * 这条规则是不是对每个人都成立：条件只有「已作答」，而且看的是本步一道必填、没有显示条件的题
 * （填写者离开这一步时它一定答了）。常见于「这一页答完 → 跳到汇合页」。
 */
export function ruleAlwaysMatches(form: FormDef, si: number, r: LogicRule): boolean {
    const always = (c: Condition) => {
        if (c.op !== 'answered') return false;
        const item = form.steps[si]?.items.find(it => it.id === c.questionId);
        return item?.kind === 'question' && item.required && !item.showIf?.conditions.length;
    };
    if (!r.conditions.length || ruleProblem(form, si, r)) return false;
    return r.match === 'any' ? r.conditions.some(always) : r.conditions.every(always);
}

/**
 * 第 si 步规则都不命中时去哪：自定义的「否则去」，没设就是下一步（最后一步去第一个结束页）。
 * 有一条规则对每个人都成立时，「否则」永远走不到，返回 null（图上不画这条线）。
 */
export function fallbackNext(form: FormDef, si: number): string | null {
    const step = form.steps[si];
    if (step?.logic.some(r => ruleAlwaysMatches(form, si, r))) return null;
    const custom = fallbackTarget(form, si);
    if (custom) return custom.kind === 'step' ? form.steps[custom.index]!.id : custom.id;
    return defaultNext(form, si) || null;
}

/** 第 si 步的「否则去」是不是用户改过的（有效的自定义目标）。 */
export function hasCustomFallback(form: FormDef, si: number): boolean {
    return fallbackTarget(form, si) !== null;
}

/** 规则都不命中时的下一站（不管走不走得到）。 */
export function defaultNext(form: FormDef, si: number): string {
    return form.steps[si + 1]?.id ?? form.endings[0]?.id ?? '';
}

/** 第 si 步的所有出路：每条有效规则的目标 + 默认去处（走得到的话）。 */
export function exitsOf(form: FormDef, si: number): string[] {
    const out = form.steps[si]!.logic.filter(r => !ruleProblem(form, si, r)).map(r => r.goTo);
    const fb = fallbackNext(form, si);
    if (fb) out.push(fb);
    return out;
}

/**
 * 哪些步骤和结束页有路可到（按连线算，不看几个条件能不能同时成立）。到不了的会在图上标灰。
 */
export function reachable(form: FormDef): Set<string> {
    const seen = new Set<string>();
    if (!form.steps.length) return seen;
    const queue = [form.steps[0]!.id];
    while (queue.length) {
        const id = queue.shift()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const si = form.steps.findIndex(s => s.id === id);
        if (si >= 0) queue.push(...exitsOf(form, si));
    }
    return seen;
}

/**
 * 每一步排在第几列：沿着连线走的最长距离（跳转只往后，所以图没有回路）。
 * 分支出来的几个版本落在同一列、上下排开，汇合页排在它们右边一列。到不了的步骤接在前一步后面。
 */
export function stepColumns(form: FormDef): Map<string, number> {
    const col = new Map<string, number>();
    form.steps.forEach((s, si) => {
        if (!col.has(s.id)) col.set(s.id, si === 0 ? 0 : (col.get(form.steps[si - 1]!.id) ?? 0) + 1);
        const c = col.get(s.id)!;
        for (const t of exitsOf(form, si)) {
            if (form.steps.some(x => x.id === t)) col.set(t, Math.max(col.get(t) ?? 0, c + 1));
        }
    });
    return col;
}

// ── 按选项跳转（参考 Typeform 选项旁的分支图标） ──────────────────────────

/** 「选了某个选项」用的运算符：单选类是等于，多选类是包含。 */
export function optionOp(q: Question): 'eq' | 'includes' {
    return isMultiChoice(q) ? 'includes' : 'eq';
}

/** 只看「这道题选了这个选项」一个条件的规则（按选项跳转设出来的就是这种）。 */
function isOptionRule(r: LogicRule, q: Question, value: string): boolean {
    if (r.conditions.length !== 1) return false;
    const c = r.conditions[0]!;
    return c.questionId === q.id && c.op === optionOp(q) && c.value === value;
}

/** 每个选项现在跳到哪（选项值 → 目标 id）；没有单独设置的选项不在里面。取同类规则里排最前的一条。 */
export function optionTargets(form: FormDef, questionId: string): Map<string, string> {
    const out = new Map<string, string>();
    const si = stepIndexOfQuestion(form, questionId);
    const q = findQuestion(form, questionId);
    if (si < 0 || !q || !hasOptions(q)) return out;
    for (const o of q.options) {
        const r = form.steps[si]!.logic.find(x => isOptionRule(x, q, o.value));
        if (r) out.set(o.value, r.goTo);
    }
    return out;
}

/**
 * 设一个选项跳到哪。goTo = null：去掉这个选项的单独设置。
 * 已有同类规则就改目标（多余的同类规则去掉），没有就加在最后。目标不合法返回 false 不改动。
 */
export function setOptionTarget(form: FormDef, questionId: string, value: string, goTo: string | null): boolean {
    const si = stepIndexOfQuestion(form, questionId);
    const q = findQuestion(form, questionId);
    if (si < 0 || !q || !hasOptions(q) || !q.options.some(o => o.value === value)) return false;
    const step = form.steps[si]!;
    if (goTo !== null) {
        const ti = form.steps.findIndex(s => s.id === goTo);
        if (ti >= 0 ? ti <= si : !form.endings.some(e => e.id === goTo)) return false;
    }
    const first = step.logic.findIndex(r => isOptionRule(r, q, value));
    step.logic = step.logic.filter((r, i) => i === first || !isOptionRule(r, q, value));
    if (goTo === null) {
        if (first >= 0) step.logic = step.logic.filter(r => !isOptionRule(r, q, value));
        return true;
    }
    const existing = step.logic.find(r => isOptionRule(r, q, value));
    if (existing) existing.goTo = goTo;
    else step.logic.push({ id: newId('l'), match: 'all', conditions: [{ questionId: q.id, op: optionOp(q), value }], goTo });
    return true;
}
