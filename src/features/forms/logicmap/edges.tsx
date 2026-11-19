/**
 * 逻辑图的三种线（照 survey-form logicmap/edges.tsx）：
 *   - jump：跳转规则，实线；跨过中间步骤时从上方绕过去，标签可点；
 *   - fallback：都不命中时去哪（「否则去」，没有规则时是「总是去」）。默认的下一步是虚线，改过的是深色实线；拖箭头端换目标，选中按 Delete 回到默认；
 *   - showIf：显示条件，点线；同一步里的两道题之间从右侧画一个括号形的弯；标签悬停 / 选中才出现。
 * 颜色一律用设计 token（箭头是 SVG 元素的 style，认 CSS 变量；暗色主题跟着换）。
 */
import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, MarkerType, type Edge, type EdgeProps } from "@xyflow/react";
import { cn } from "@/lib/utils";
import { useLogicMap } from "./selection";

export const COLORS = {
  jump: "var(--ok-fg)",
  showIf: "var(--info-fg)",
  fallback: "var(--ink-4)",
  fallbackCustom: "var(--ink-2)",
  danger: "var(--err-fg)",
};

/** 线上标签的最大宽度（与 logicmap.css 的 .lm-edge-label 一致） */
export const LABEL_W = 112;

export const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 16, height: 16 });

export type JumpData = { label: string; order: number; lane: number; broken: boolean; stepId: string; ruleId: string };
export type ShowIfData = { label: string; sameNode: boolean; broken: boolean; questionId: string; index: number };
/** custom：用户改过的「否则去 / 总是去」（实线、可删）；默认的下一步是虚线 */
export type FallbackData = { label: string | null; custom: boolean; stepId: string };

export type JumpEdgeT = Edge<JumpData, "jump">;
export type ShowIfEdgeT = Edge<ShowIfData, "showIf">;
export type FallbackEdgeT = Edge<FallbackData, "fallback">;

/** 三次贝塞尔在 t=0.5 处的点（标签放这里） */
const mid = (p0: number, p1: number, p2: number, p3: number) => (p0 + 3 * p1 + 3 * p2 + p3) / 8;

/** 起点到终点之间隔得远（跨过了别的步骤）就往上拱，避免线压在中间的步骤上 */
function jumpPath(sx: number, sy: number, tx: number, ty: number, lane: number) {
  const dx = tx - sx;
  if (dx < 260) {
    const c = Math.max(40, Math.abs(dx) / 2);
    return { d: `M${sx},${sy} C${sx + c},${sy} ${tx - c},${ty} ${tx},${ty}`, lx: mid(sx, sx + c, tx - c, tx), ly: mid(sy, sy, ty, ty) };
  }
  const h = Math.min(90 + dx * 0.1, 260) + lane * 22;
  const c1x = sx + 90,
    c1y = sy - h,
    c2x = tx - 90,
    c2y = Math.min(ty, sy) - h;
  return { d: `M${sx},${sy} C${c1x},${c1y} ${c2x},${c2y} ${tx},${ty}`, lx: mid(sx, c1x, c2x, tx), ly: mid(sy, c1y, c2y, ty) };
}

function Label({ x, y, text, color, selected, onClick, dashed, align = "center" }: { x: number; y: number; text: string; color: string; selected: boolean; onClick?: () => void; dashed?: boolean; align?: "center" | "start" }) {
  return (
    <EdgeLabelRenderer>
      {/* 画布可缩放，线上标签跟着缩放；点线本身（interactionWidth 16–18）同样能选中，标签只是附带入口 */}
      <button
        type="button"
        data-hit-exempt="zoomable-canvas"
        onClick={onClick}
        title={text}
        className={cn("lm-edge-label nodrag nopan", selected && "is-selected", dashed && "is-muted")}
        style={{ transform: `translate(${align === "center" ? "-50%" : "0"}, -50%) translate(${x}px, ${y}px)`, borderColor: color, pointerEvents: onClick ? "all" : "none" }}
      >
        {text}
      </button>
    </EdgeLabelRenderer>
  );
}

export function JumpEdge({ id, sourceX, sourceY, targetX, targetY, data, selected, markerEnd }: EdgeProps<JumpEdgeT>) {
  const { select } = useLogicMap();
  const d = data!;
  const color = d.broken ? COLORS.danger : COLORS.jump;
  const p = jumpPath(sourceX, sourceY, targetX, targetY, d.lane);
  return (
    <>
      <BaseEdge id={id} path={p.d} markerEnd={markerEnd} interactionWidth={18} style={{ stroke: color, strokeWidth: selected ? 2.6 : 1.6 }} />
      <Label x={p.lx} y={p.ly} text={d.label} color={color} selected={!!selected} onClick={() => select({ kind: "step", stepId: d.stepId, ruleId: d.ruleId })} />
    </>
  );
}

export function FallbackEdge({ id, sourceX, sourceY, targetX, targetY, data, selected, markerEnd }: EdgeProps<FallbackEdgeT>) {
  const { select } = useLogicMap();
  const d = data!;
  const color = d.custom ? COLORS.fallbackCustom : COLORS.fallback;
  const p = jumpPath(sourceX, sourceY, targetX, targetY, 0);
  const pick = d.stepId ? () => select({ kind: "step", stepId: d.stepId, fallback: true }) : undefined;
  return (
    <>
      <BaseEdge id={id} path={p.d} markerEnd={markerEnd} interactionWidth={d.stepId ? 16 : 0} style={{ stroke: color, strokeWidth: selected ? 2.4 : 1.4, strokeDasharray: d.custom ? undefined : "5 4" }} />
      {d.label && <Label x={p.lx} y={p.ly} text={d.label} color={color} selected={!!selected} dashed={!d.custom} onClick={pick} />}
    </>
  );
}

export function ShowIfEdge({ id, sourceX, sourceY, targetX, targetY, data, selected, markerEnd }: EdgeProps<ShowIfEdgeT>) {
  const { select } = useLogicMap();
  const [hover, setHover] = useState(false);
  const d = data!;
  const color = d.broken ? COLORS.danger : COLORS.showIf;
  let path: string, lx: number, ly: number;
  if (d.sameNode) {
    // 同一步：终点挪到目标题的右边，从右侧绕一个括号形的弯
    const bulge = 34 + Math.min(Math.abs(targetY - sourceY) * 0.15, 40);
    const ex = sourceX + 4;
    path = `M${sourceX},${sourceY} C${sourceX + bulge},${sourceY} ${ex + bulge},${targetY} ${ex},${targetY}`;
    lx = mid(sourceX, sourceX + bulge, ex + bulge, ex) + 4;
    ly = (sourceY + targetY) / 2;
  } else {
    const c = Math.max(50, Math.abs(targetX - sourceX) / 3);
    path = `M${sourceX},${sourceY} C${sourceX + c},${sourceY} ${targetX - c},${targetY} ${targetX},${targetY}`;
    // 标签贴在终点前：同一道题连出好几条线时，起点附近会叠在一起，终点各不相同
    lx = targetX - 14 - LABEL_W / 2;
    ly = targetY - 1;
  }
  // 显示条件线常常一道题连出好几条：平时只画线，悬停、选中或失效时才出标签
  return (
    <>
      <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={16} style={{ stroke: color, strokeWidth: selected || hover ? 2.4 : 1.4, strokeDasharray: "2 4", strokeLinecap: "round" }} />
      </g>
      {(selected || hover || d.broken) && (
        <Label x={lx} y={ly} text={d.label} color={color} selected={!!selected} align={d.sameNode ? "start" : "center"} onClick={() => select({ kind: "question", questionId: d.questionId, conditionIndex: d.index })} />
      )}
    </>
  );
}

export const EDGE_TYPES = { jump: JumpEdge, showIf: ShowIfEdge, fallback: FallbackEdge };
