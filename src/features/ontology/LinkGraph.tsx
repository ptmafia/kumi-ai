import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { NODE_H, edgeLabelBox, fitView, graphLayout, textWidth, zoomAt, type GraphEdge, type GraphNode } from "./graphLayout";

type View = { scale: number; x: number; y: number };

/** SVG 文字没有省略号：按估算宽度截断，全文放进 <title> */
function clip(s: string, width: number): string {
  if (textWidth(s) <= width) return s;
  let out = "";
  for (const ch of s) {
    if (textWidth(out + ch + "…") > width) break;
    out += ch;
  }
  return out + "…";
}

/**
 * 关系图（设计 §5.1 第 3 条，计划 M1-10）：节点 = 对象类型，边 = 关系（名称 · 基数）。自动分层布局（graphLayout.ts），
 * 打开时缩放到容器里；拖动画布平移，触控板捏合 / 按住 ⌘ 或 Ctrl 滚动缩放，右上角有放大、缩小、适配。
 * 点节点打开类型抽屉，点边打开关系抽屉；节点和边都能用 Tab 聚焦、Enter 打开。场景页里引用的核心类型用虚线框。
 */
export function LinkGraph({ nodes, edges, onNode, onEdge, label }: { nodes: GraphNode[]; edges: GraphEdge[]; onNode: (id: string) => void; onEdge: (id: string) => void; label: string }) {
  const layout = useMemo(() => graphLayout(nodes, edges), [nodes, edges]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<View | null>(null);
  const drag = useRef<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  /** 用户平移 / 缩放过就不再自动适配（窗口变化时只在没动过时重新适配） */
  const touched = useRef(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  // 量到尺寸、尺寸或布局变了：没动过就适配
  useEffect(() => {
    if (size.width && size.height && (!touched.current || !view)) setView(fitView(layout, size));
  }, [layout, size.width, size.height]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = view ?? { scale: 1, x: 0, y: 0 };
  const zoom = (factor: number) => {
    touched.current = true;
    setView(zoomAt(v, factor, size.width / 2, size.height / 2));
  };
  // 只在捏合（浏览器给 ctrlKey）或按住 ⌘ / Ctrl 时缩放；普通滚动留给页面。要 preventDefault，React 的 onWheel 是被动监听，所以自己挂
  const viewRef = useRef(v);
  viewRef.current = v;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      touched.current = true;
      const r = el.getBoundingClientRect();
      setView(zoomAt(viewRef.current, e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const onDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest("[data-graph-hit]")) return;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      vx: v.x,
      vy: v.y,
      moved: false,
    };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = touched.current = true;
    setView({ ...v, x: d.vx + dx, y: d.vy + dy });
  };
  const onUp = () => {
    drag.current = null;
  };
  const key = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };

  return (
    <div
      ref={box}
      data-ontology-graph
      className="relative h-[clamp(15rem,55vh,34rem)] cursor-grab touch-none overflow-hidden rounded-lg border border-border-soft bg-surface select-none active:cursor-grabbing"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <svg role="group" aria-label={label} width="100%" height="100%" className="block">
        <defs>
          <marker id="onto-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--ink-3)" }} />
          </marker>
        </defs>
        <g transform={`translate(${v.x} ${v.y}) scale(${v.scale})`}>
          {/* 先画全部连线，再画标签（带画布同色的底框），标签不会被别的连线压住 */}
          {layout.edges.map((e) => (
            <g key={e.id} data-graph-hit data-ontology-edge-line={e.id} className="cursor-pointer [&:hover_.edge-line]:stroke-[2.5]" onClick={() => onEdge(e.id)}>
              <path d={e.path} fill="none" strokeWidth={14} style={{ stroke: "transparent" }} />
              <path className="edge-line" d={e.path} fill="none" strokeWidth={1.5} strokeDasharray={e.dashed ? "5 4" : undefined} markerEnd="url(#onto-arrow)" style={{ stroke: "var(--ink-3)" }} />
            </g>
          ))}
          {layout.edges.map((e) => {
            const shown = clip(e.label, e.note ? 96 : 160);
            const b = edgeLabelBox(e.note ? `${shown} · ${e.note}` : shown, e.labelX, e.labelY);
            return (
              <g
                key={e.id}
                data-graph-hit
                data-ontology-edge={e.id}
                role="button"
                tabIndex={0}
                aria-label={e.note ? `${e.label} · ${e.note}` : e.label}
                className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[1.5] [&:hover_rect]:stroke-[1.5]"
                onClick={() => onEdge(e.id)}
                onKeyDown={key(() => onEdge(e.id))}
              >
                <title>{e.note ? `${e.label} · ${e.note}` : e.label}</title>
                <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} strokeWidth={0} style={{ fill: "var(--surface)", stroke: "var(--border-strong)" }} />
                <text x={e.labelX} y={b.cy} dy="0.35em" textAnchor="middle" className="fill-ink-2 text-micro">
                  <tspan data-user-content>{shown}</tspan>
                  {e.note && <tspan> · {e.note}</tspan>}
                </text>
              </g>
            );
          })}
          {layout.nodes.map((n) => (
            <g
              key={n.id}
              data-graph-hit
              data-ontology-node={n.id}
              role="button"
              tabIndex={0}
              aria-label={n.label}
              data-user-content
              className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[2.5] [&:hover_rect]:stroke-[2]"
              onClick={() => onNode(n.id)}
              onKeyDown={key(() => onNode(n.id))}
            >
              <title>{n.label}</title>
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={8}
                strokeWidth={1.25}
                strokeDasharray={n.dashed ? "5 4" : undefined}
                style={{
                  fill: n.dashed ? "var(--surface-2)" : "var(--surface)",
                  stroke: "var(--border-strong)",
                }}
              />
              <text data-user-content x={n.x + n.w / 2} y={n.y + (n.sub ? NODE_H / 2 - 7 : NODE_H / 2)} dy="0.35em" textAnchor="middle" className="fill-ink text-caption font-medium">
                {clip(n.label, n.w - 20)}
              </text>
              {n.sub && (
                <text x={n.x + n.w / 2} y={n.y + NODE_H / 2 + 10} dy="0.35em" textAnchor="middle" className="fill-ink-3 text-micro">
                  {clip(n.sub, n.w - 20)}
                </text>
              )}
            </g>
          ))}
        </g>
      </svg>
      <div className="absolute top-2 right-2 flex gap-1 rounded-md bg-surface/90 p-0.5">
        <Button variant="ghost" size="icon-sm" aria-label={t("放大")} title={t("放大")} onClick={() => zoom(1.25)}>
          <Plus />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={t("缩小")} title={t("缩小")} onClick={() => zoom(0.8)}>
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("适配")}
          title={t("适配")}
          onClick={() => {
            touched.current = false;
            setView(fitView(layout, size));
          }}
        >
          <Maximize />
        </Button>
      </div>
      <p className={cn("pointer-events-none absolute bottom-2 left-3 m-0 text-micro text-ink-3", size.width < 480 && "hidden")}>{t("拖动画布平移，捏合或按住 ⌘ / Ctrl 滚动缩放")}</p>
    </div>
  );
}
