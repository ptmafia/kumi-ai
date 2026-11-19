/**
 * 逻辑图的节点位置：默认从左到右按分支排（开始 → 各步骤 → 结束页一列竖排）。
 * 用户拖过的位置存在本机浏览器（localStorage，按表单分开），不进表单、不影响填写；「整理布局」清掉回到默认。
 */

import type { FormDef } from '../../../../shared/forms/form.ts';
import { endNodeId, START_ID, stepColumns, stepNodeId } from './graph.ts';

export type XY = { x: number; y: number };
export type Positions = Record<string, XY>;

export const NODE_W = 264;
/** 列间距要放得下一个线上标签（edges.tsx LABEL_W）再留出两侧连接点的空隙。 */
const COL = NODE_W + 170;
const START_W = 96;
const ROW_GAP = 48;
/** 节点高度的估算（真实高度要等画到页面上才量得到）：标题行 + 每道题一行。 */
const HEAD_H = 42;
const ROW_H = 24;
const ENDING_H = 64;

const stepHeight = (questions: number) => HEAD_H + 10 + Math.max(1, questions) * ROW_H;

/**
 * 默认排法：按分支分列（graph.ts stepColumns），同一列里按步骤顺序上下排开、整列上下居中；
 * 结束页单独一列放在最右边。
 */
export function autoLayout(form: FormDef): Positions {
    const p: Positions = {};
    const cols = stepColumns(form);
    const byCol = new Map<number, Array<{ id: string; h: number }>>();
    form.steps.forEach(s => {
        const c = cols.get(s.id) ?? 0;
        const h = stepHeight(s.items.filter(it => it.kind === 'question').length);
        byCol.set(c, [...(byCol.get(c) ?? []), { id: stepNodeId(s.id), h }]);
    });
    const lastCol = Math.max(-1, ...byCol.keys()) + 1;
    byCol.set(lastCol, form.endings.map(e => ({ id: endNodeId(e.id), h: ENDING_H })));
    for (const [c, list] of byCol) {
        const total = list.reduce((n, x) => n + x.h, 0) + ROW_GAP * Math.max(0, list.length - 1);
        let y = -total / 2;
        for (const x of list) { p[x.id] = { x: c * COL, y }; y += x.h + ROW_GAP; }
    }
    const first = form.steps[0] ? p[stepNodeId(form.steps[0].id)] : undefined;
    p[START_ID] = { x: -START_W - 110, y: (first?.y ?? 0) + 6 };
    return p;
}

const key = (formId: string) => `kumi-form:logic-map:${formId}`;

export function loadPositions(formId: string): Positions {
    try {
        const v = JSON.parse(localStorage.getItem(key(formId)) ?? '{}');
        return v && typeof v === 'object' ? v as Positions : {};
    } catch {
        return {};
    }
}

export function savePositions(formId: string, p: Positions): void {
    try {
        if (Object.keys(p).length) localStorage.setItem(key(formId), JSON.stringify(p));
        else localStorage.removeItem(key(formId));
    } catch { /* 存不了就只在本次有效 */ }
}
