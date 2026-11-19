/** 表单 → 逻辑图的节点和连线（只读，每次草稿变化重新算；照 survey-form logicmap/build.ts）。 */

import type { Edge, Node } from "@xyflow/react";
import { allQuestions, carryCandidates, carryOf, hasOptions, type Condition, type FormDef, type LText, type Question } from '../../../../shared/forms/form.ts';
import { questionOrder } from '../../../../shared/forms/lint.ts';
import { opLabel } from '../editor/LogicPanel';
import { arrow, COLORS, type FallbackData, type JumpData, type ShowIfData } from './edges';
import {
    canBeCondition, endNodeId, fallbackEdgeId, fallbackNext, hasCustomFallback, jumpEdgeId, qIn, qOut, reachable, ruleProblem, showIfConditionBroken, showIfEdgeId, START_ID, stepNodeId
} from './graph';
import type { EndingData, QuestionRow, StepData } from './nodes';
import type { Positions } from './layout';
import type { MapSelection as Selection } from './selection';

type T = (zh: string, vars?: Record<string, string | number>) => string;
type Show = (v: LText | undefined) => string;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 一个条件的简短说法，例如「Q3 选了 满意」「Q5 介于 0–6」。 */
export function conditionText(form: FormDef, c: Condition, no: Map<string, number>, t: T, show: Show): string {
    const q = allQuestions(form).find(x => x.q.id === c.questionId)?.q;
    if (!q) return t('（题目已删除）');
    const head = `Q${no.get(q.id) ?? '?'} ${opLabel(q, c.op)}`;
    if (c.op === 'answered' || c.op === 'notAnswered') return head;
    if (Array.isArray(c.value)) return `${head} ${c.value[0]}–${c.value[1]}`;
    if (hasOptions(q)) {
        const o = (carryOf(q) ? carryCandidates(form, q) : q.options).find(o => o.value === c.value);
        return `${head} ${clip(o ? show(o.label) || o.value : String(c.value ?? ''), 12)}`;
    }
    return `${head} ${clip(String(c.value ?? ''), 12)}`;
}

function conditionsText(form: FormDef, conds: Condition[], match: 'all' | 'any', no: Map<string, number>, t: T, show: Show): string {
    if (!conds.length) return t('（没有条件）');
    const first = conditionText(form, conds[0]!, no, t, show);
    if (conds.length === 1) return first;
    const joiner = match === 'all' ? t('且') : t('或');
    return `${first} ${joiner} +${conds.length - 1}`;
}

export interface BuildOptions {
    positions: Positions;
    showJumps: boolean;
    showShowIf: boolean;
    selection: Selection;
}

export function buildGraph(form: FormDef, o: BuildOptions, t: T, show: Show): { nodes: Node[]; edges: Edge[] } {
    const no = new Map(allQuestions(form).map((x, i) => [x.q.id, i + 1]));
    const order = questionOrder(form);
    const reach = reachable(form);
    const stepOfQ = new Map(allQuestions(form).map(x => [x.q.id, x.stepIndex]));
    const pos = (id: string) => o.positions[id] ?? { x: 0, y: 0 };

    const nodes: Node[] = [
        { id: START_ID, type: 'start', position: pos(START_ID), data: { label: form.welcome?.enabled ? t('开始页') : t('开始') }, deletable: false, connectable: false }
    ];
    form.steps.forEach((s, i) => {
        const questions: QuestionRow[] = s.items.filter((it): it is Question => it.kind === 'question').map(q => ({
            id: q.id,
            no: no.get(q.id)!,
            title: show(q.title) || t('未命名'),
            type: q.type,
            showIf: q.showIf?.conditions.length ? (q.showIf.conditions.some(c => showIfConditionBroken(form, q.id, c, order)) ? 'broken' : 'ok') : null,
            canSource: canBeCondition(q)
        }));
        const data: StepData = {
            stepId: s.id, index: i, title: show(s.title), questions, ruleCount: s.logic.length,
            broken: s.logic.some(r => ruleProblem(form, i, r) !== null), unreachable: !reach.has(s.id)
        };
        nodes.push({ id: stepNodeId(s.id), type: 'step', position: pos(stepNodeId(s.id)), data, deletable: false });
    });
    form.endings.forEach((e, i) => {
        const data: EndingData = {
            endingId: e.id, title: show(e.title),
            label: form.endings.length > 1 ? t('结束页 {n}', { n: i + 1 }) : t('结束页'),
            unreachable: !reach.has(e.id)
        };
        nodes.push({ id: endNodeId(e.id), type: 'ending', position: pos(endNodeId(e.id)), data, deletable: false });
    });

    const edges: Edge[] = [];
    if (form.steps[0]) {
        edges.push({ id: 'start', type: 'fallback', source: START_ID, sourceHandle: 'start', target: stepNodeId(form.steps[0].id), targetHandle: 'in',
            data: { label: null, custom: false, stepId: '' } satisfies FallbackData, selectable: false, reconnectable: false, deletable: false, markerEnd: arrow(COLORS.fallback) });
    }
    const nodeOf = (id: string) => form.steps.some(s => s.id === id) ? stepNodeId(id) : endNodeId(id);

    form.steps.forEach((s, si) => {
        // 有规则对每个人都成立时「否则」走不到，不画。
        const next = fallbackNext(form, si);
        if (next) {
            const custom = hasCustomFallback(form, si);
            // 没有规则时这条线就是「总是去」；有规则时是「否则去」。改过的才标出来，默认的下一步不加标签。
            const label = s.logic.length && o.showJumps ? t('否则') : custom ? t('总是') : null;
            const selected = o.selection.kind === 'step' && o.selection.stepId === s.id && o.selection.fallback === true;
            edges.push({ id: fallbackEdgeId(s.id), type: 'fallback', source: stepNodeId(s.id), sourceHandle: 'out', target: nodeOf(next), targetHandle: 'in',
                data: { label, custom, stepId: s.id } satisfies FallbackData,
                selected, deletable: custom, reconnectable: 'target', markerEnd: arrow(custom ? COLORS.fallbackCustom : COLORS.fallback) });
        }
        if (!o.showJumps) return;
        const lanes = new Map<string, number>();
        s.logic.forEach((r, ri) => {
            const target = form.steps.some(x => x.id === r.goTo) || form.endings.some(x => x.id === r.goTo) ? nodeOf(r.goTo) : null;
            if (!target) return; // 目标已删除：图上画不出来，右栏和步骤上的红色标记会提示
            const lane = lanes.get(target) ?? 0;
            lanes.set(target, lane + 1);
            const broken = ruleProblem(form, si, r) !== null;
            const selected = o.selection.kind === 'step' && o.selection.ruleId === r.id;
            edges.push({
                id: jumpEdgeId(r.id), type: 'jump', source: stepNodeId(s.id), sourceHandle: 'out', target, targetHandle: 'in',
                data: { label: `${ri + 1}. ${conditionsText(form, r.conditions, r.match, no, t, show)}`, order: ri, lane, broken, stepId: s.id, ruleId: r.id } satisfies JumpData,
                selected, reconnectable: 'target', markerEnd: arrow(broken ? COLORS.danger : COLORS.jump)
            });
        });
    });

    if (o.showShowIf) {
        for (const { q, stepIndex } of allQuestions(form)) {
            q.showIf?.conditions.forEach((c, ci) => {
                if (!stepOfQ.has(c.questionId)) return;
                const broken = showIfConditionBroken(form, q.id, c, order);
                const selected = o.selection.kind === 'question' && o.selection.questionId === q.id
                    && (o.selection.conditionIndex === undefined || o.selection.conditionIndex === ci);
                const srcStep = form.steps[stepOfQ.get(c.questionId)!]!;
                edges.push({
                    id: showIfEdgeId(q.id, ci), type: 'showIf',
                    source: stepNodeId(srcStep.id), sourceHandle: qOut(c.questionId),
                    target: stepNodeId(form.steps[stepIndex]!.id), targetHandle: qIn(q.id),
                    data: { label: conditionText(form, c, no, t, show), sameNode: srcStep.id === form.steps[stepIndex]!.id, broken, questionId: q.id, index: ci } satisfies ShowIfData,
                    selected, markerEnd: arrow(broken ? COLORS.danger : COLORS.showIf)
                });
            });
        }
    }
    return { nodes, edges };
}
