import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, Maximize, Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/StatusPill";
import { edgeLabelBox, fitWidth, offscreenGroups, selectionBarAt, textWidth, zoomAt } from "./graphLayout";
import { CROSS_HEAD_W, crossStatus, mapFocus, mapLayout, type MapEdge, type MapGroup, type MapLayout, type MapNode } from "./mapModel";
import { DATA_GROUP_LABEL, type DataGroup } from "./readable";

type View = { scale: number; x: number; y: number };

/** 打开时最多缩到这么小（再小字就读不清）；放不下的部分拖动画布看，边上有「右边还有…」 */
const FIT_MIN = 0.75;
/** 画布最矮（18rem）；最高占视口的 80%，缩到下限还放不下的部分往下拖着看 */
const MIN_H = 288;
const MAX_H_VH = 0.8;

/** 适应宽度（也不超过画布最高的高度）：宽度放得下时水平居中，图比画布矮时垂直居中 */
function fitMap(layout: MapLayout, width: number, height: number, maxH: number): View {
  const f = fitWidth(layout, width, FIT_MIN, maxH);
  const h = layout.height * f.scale;
  return { scale: f.scale, x: f.x, y: h < height ? Math.round((height - h) / 2) : 0 };
}

const groupLabel = (g: MapGroup) => (g === "cross" ? t("跨来源指标") : DATA_GROUP_LABEL[g]);

/** 各组的底色与标题色（只用设计 token）；跨来源指标区是画布底色加虚线框 */
const GROUP_STYLE: Record<MapGroup, { fill: string; ink: string }> = {
  team: { fill: "var(--surface-2)", ink: "var(--ink-2)" },
  ads: { fill: "var(--agent-blue-bg)", ink: "var(--agent-blue-fg)" },
  store: { fill: "var(--agent-teal-bg)", ink: "var(--agent-teal-fg)" },
  analytics: { fill: "var(--agent-violet-bg)", ink: "var(--agent-violet-fg)" },
  other: { fill: "var(--neutral-bg)", ink: "var(--neutral-fg)" },
  cross: { fill: "var(--surface)", ink: "var(--ink-2)" },
};
const DOT: Record<Tone, string> = { ok: "var(--ok-fg)", warn: "var(--warn-fg)", err: "var(--err-fg)", info: "var(--info-fg)", neutral: "var(--ink-4)" };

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
 * 业务地图（计划 §F.1，M1-14 打磨）：按数据来源分组的对象类型与指标、关系（线上写短句）、每个节点的数据状态；
 * 用到多个来源的指标在各组下面的「跨来源指标」区，写上状态（暂不可算）。
 * - 打开时**适应宽度**（不小于 75%），画布高度跟着缩放后的图高走（最高占视口 70%）；宽度实在放不下时拖动画布看，
 *   画布右边（拖过去后左边）有「右边还有：来自分析工具」按钮，点一下平移过去；下面还有内容时底部也有按钮。
 * - 指标到它用到的类型的虚线**默认不画**：鼠标指向（或 Tab 聚焦）一个指标或类型时只画相关的虚线、亮相关的节点与关系，其余变淡；
 *   点一下就选中（触屏点一下只选中，再点一下或点「查看详情」打开抽屉；鼠标点一下选中并打开抽屉），图下面写着选中的是什么、用到哪些数据。
 *   点画布空白处取消选中。
 * - 拖动画布平移，触控板捏合 / 按住 ⌘ 或 Ctrl 滚动缩放；图下面一行是图例和放大、缩小、适配。节点和关系都能 Tab 聚焦、Enter 打开。
 *   场景页里引用的核心类型用虚线框。
 */
export function BusinessMap({
  nodes,
  edges,
  onNode,
  onEdge,
  label,
}: {
  nodes: MapNode[];
  edges: MapEdge[];
  onNode: (id: string, kind: MapNode["kind"]) => void;
  onEdge: (id: string) => void;
  label: string;
}) {
  const layout = useMemo(() => mapLayout(nodes, edges), [nodes, edges]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [maxH, setMaxH] = useState(() => (typeof window === "undefined" ? 640 : Math.max(MIN_H, Math.round(window.innerHeight * MAX_H_VH))));
  const [view, setView] = useState<View | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  /** 用户平移 / 缩放过就不再自动适配 */
  const touched = useRef(false);
  /** 指向 / 键盘聚焦的节点，和点选的节点；亮的是前者，没有就是后者 */
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const pointer = useRef<string>("mouse");

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    const onResize = () => setMaxH(Math.max(MIN_H, Math.round(window.innerHeight * MAX_H_VH)));
    window.addEventListener("resize", onResize);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);
  // 画布高度：适配后的图高，夹在 18rem 与视口 80% 之间
  const fitScale = size.width ? fitWidth(layout, size.width, FIT_MIN, maxH).scale : 1;
  const canvasH = Math.round(Math.min(maxH, Math.max(MIN_H, layout.height * fitScale + 2)));
  useEffect(() => {
    if (size.width && size.height && (!touched.current || !view)) setView(fitMap(layout, size.width, size.height, maxH));
  }, [layout, size.width, size.height, maxH]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (selected && !layout.nodes.some((n) => n.id === selected)) setSelected(null);
  }, [layout, selected]);

  const v = view ?? { scale: 1, x: 0, y: 0 };
  const zoom = (factor: number) => {
    touched.current = true;
    setView(zoomAt(v, factor, size.width / 2, size.height / 2));
  };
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
    pointer.current = e.pointerType || "mouse";
    if ((e.target as Element).closest("[data-graph-hit], [data-map-overlay]")) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) touched.current = d.moved = true;
    if (d.moved) setView({ ...v, x: d.vx + dx, y: d.vy + dy });
  };
  const onUp = () => {
    // 点空白处（没拖动）取消选中
    if (drag.current && !drag.current.moved) setSelected(null);
    drag.current = null;
  };
  const key = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };
  /** 点节点：触屏 / 笔第一次点只选中；鼠标点一下选中并打开抽屉 */
  const clickNode = (n: MapNode) => {
    if (pointer.current !== "mouse" && selected !== n.id) return setSelected(n.id);
    setSelected(n.id);
    onNode(n.id, n.kind);
  };
  const focus = mapFocus(layout.edges, hover ?? selected);
  const dim = (on: boolean) => ({ opacity: focus && !on ? 0.25 : 1, transition: "opacity 120ms" });
  const platformsOf = (g: DataGroup) => [...new Set(layout.nodes.filter((n) => n.group === g && n.kind === "type").flatMap((n) => n.platforms ?? []))];
  const present = layout.groups.map((g) => g.group);
  const statuses = new Set(layout.nodes.map((n) => n.status?.tone).filter(Boolean));
  const nodeOf = (id: string) => layout.nodes.find((n) => n.id === id);

  // 放不下时：哪边还有哪些组；下面还有没有内容
  const columns = layout.groups.filter((g) => g.group !== "cross");
  const off = size.width ? offscreenGroups(columns, v, size.width) : { left: [], right: [] };
  const below = size.height > 0 && v.y + (layout.height - 12) * v.scale > size.height + 1;
  const pan = (dx: number, dy: number) => {
    touched.current = true;
    const minX = Math.min(0, size.width - layout.width * v.scale);
    const minY = Math.min(0, size.height - layout.height * v.scale);
    setView({ ...v, x: Math.round(Math.min(0, Math.max(minX, v.x + dx))), y: Math.round(Math.min(Math.max(v.y, 0), Math.max(minY, v.y + dy))) });
  };

  const sel = selected ? nodeOf(selected) : undefined;
  /** 说明条浮在画布里：选中的节点在下半边就放顶上 */
  const barAt = selectionBarAt(sel ?? null, v, size.height);
  const selSummary = (n: MapNode) => {
    const uses = layout.edges.filter((e) => e.kind === "uses");
    if (n.kind === "metric") {
      const types = uses.filter((e) => e.from === n.id).map((e) => nodeOf(e.to)?.label ?? e.to);
      return t("{metric} 用到：{types}", { metric: n.label, types: joinList(types) });
    }
    const metrics = uses.filter((e) => e.to === n.id).map((e) => nodeOf(e.from)?.label ?? e.from);
    return metrics.length ? t("用到{type}的指标：{metrics}", { type: n.label, metrics: joinList(metrics) }) : t("还没有指标用到{type}", { type: n.label });
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={box}
        data-ontology-graph
        className="relative cursor-grab touch-none overflow-hidden rounded-lg border border-border-soft bg-surface select-none active:cursor-grabbing"
        style={{ height: canvasH }}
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
            {/* 组：底色框 + 标题（组名 · 平台）；跨来源指标区：虚线框 + 一行说明 */}
            {layout.groups.map((g) => {
              const st = GROUP_STYLE[g.group];
              const ps = g.group === "cross" ? [] : platformsOf(g.group);
              const sub = g.group === "cross" ? t("用到多个来源的数据") : ps.join(" · ");
              const title = sub ? `${groupLabel(g.group)} · ${sub}` : groupLabel(g.group);
              return (
                <g key={g.group} data-ontology-map-group={g.group}>
                  <title>{title}</title>
                  <rect
                    x={g.x}
                    y={g.y}
                    width={g.w}
                    height={g.h}
                    rx={12}
                    strokeWidth={g.group === "cross" ? 1.25 : 0}
                    strokeDasharray={g.group === "cross" ? "6 4" : undefined}
                    style={{ fill: st.fill, stroke: "var(--border-strong)" }}
                  />
                  <text x={g.x + 14} y={g.y + 22} className="text-caption font-semibold" style={{ fill: st.ink }}>
                    {clip(groupLabel(g.group), (g.group === "cross" ? CROSS_HEAD_W : g.w) - 24)}
                  </text>
                  {sub && (
                    <text x={g.x + 14} y={g.y + 38} className="text-micro" style={{ fill: g.group === "cross" ? "var(--ink-3)" : st.ink }}>
                      {clip(sub, (g.group === "cross" ? CROSS_HEAD_W : g.w) - 24)}
                    </text>
                  )}
                </g>
              );
            })}
            {/* 关系：先画线，再画标签（带画布同色的底框，不被别的线压住） */}
            {layout.edges
              .filter((e) => e.kind === "link")
              .map((e) => (
                <g key={e.id} data-graph-hit data-ontology-edge-line={e.id} className="cursor-pointer [&:hover_.edge-line]:stroke-[2.5]" style={dim(!!focus?.edges.has(e.id))} onClick={() => onEdge(e.id)}>
                  <path d={e.path} fill="none" strokeWidth={14} style={{ stroke: "transparent" }} />
                  <path className="edge-line" d={e.path} fill="none" strokeWidth={1.5} strokeDasharray={e.dashed ? "5 4" : undefined} markerEnd="url(#onto-arrow)" style={{ stroke: "var(--ink-3)" }} />
                </g>
              ))}
            {/* 指标用到的类型：只画指向 / 选中的那个节点相关的虚线 */}
            {layout.edges
              .filter((e) => e.kind === "uses" && focus?.edges.has(e.id))
              .map((e) => (
                <path key={e.id} data-ontology-map-uses={e.id} d={e.path} fill="none" strokeWidth={1.75} strokeDasharray="4 3" className="pointer-events-none" style={{ stroke: "var(--accent-ink)" }}>
                  <title>{e.title}</title>
                </path>
              ))}
            {layout.edges
              .filter((e) => e.kind === "link")
              .map((e) => {
                const shown = clip(e.label ?? "", 112);
                const b = edgeLabelBox(shown, e.labelX, e.labelY);
                return (
                  <g
                    key={e.id}
                    data-graph-hit
                    data-ontology-edge={e.id}
                    data-user-content
                    role="button"
                    tabIndex={0}
                    aria-label={e.title}
                    className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[1.5] [&:hover_rect]:stroke-[1.5]"
                    style={dim(!!focus?.edges.has(e.id))}
                    onClick={() => onEdge(e.id)}
                    onKeyDown={key(() => onEdge(e.id))}
                  >
                    <title>{e.title}</title>
                    <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} strokeWidth={0} style={{ fill: "var(--surface)", stroke: "var(--border-strong)" }} />
                    <text x={e.labelX} y={b.cy} dy="0.35em" textAnchor="middle" className="fill-ink-2 text-micro">
                      <tspan data-user-content>{shown}</tspan>
                    </text>
                  </g>
                );
              })}
            {layout.nodes.map((n) => {
              const metric = n.kind === "metric";
              const cross = n.group === "cross";
              const full = [n.label, n.sub, n.status?.detail].filter(Boolean).join(" · ");
              const lit = !!focus?.nodes.has(n.id);
              const active = n.id === (hover ?? selected);
              const st = cross ? crossStatus(n) : "";
              const labelRoom = n.w - 28 - (n.status && n.status.key !== "live" ? 12 : 0) - (st ? Math.ceil((textWidth(st) * 11) / 13) + 14 : 0);
              const shownLabel = clip(n.label, labelRoom);
              return (
                <g
                  key={n.id}
                  data-graph-hit
                  data-ontology-node={n.id}
                  data-ontology-node-kind={n.kind}
                  data-ontology-node-status={n.status?.key}
                  data-ontology-node-lit={focus ? (lit ? "on" : "off") : undefined}
                  data-ontology-node-selected={selected === n.id ? "" : undefined}
                  data-user-content
                  role="button"
                  tabIndex={0}
                  aria-label={full}
                  aria-pressed={selected === n.id}
                  className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[2.5] [&:hover_rect]:stroke-[2]"
                  style={dim(lit)}
                  onPointerEnter={(e) => e.pointerType === "mouse" && setHover(n.id)}
                  onPointerLeave={(e) => e.pointerType === "mouse" && setHover((h) => (h === n.id ? null : h))}
                  onFocus={() => setHover(n.id)}
                  onBlur={() => setHover((h) => (h === n.id ? null : h))}
                  onClick={() => clickNode(n)}
                  onKeyDown={key(() => {
                    setSelected(n.id);
                    onNode(n.id, n.kind);
                  })}
                >
                  <title>{full}</title>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx={metric ? n.h / 2 : 8}
                    strokeWidth={active || selected === n.id ? 2 : 1.25}
                    strokeDasharray={n.dashed ? "5 4" : undefined}
                    style={
                      metric
                        ? { fill: "var(--accent-soft)", stroke: active || selected === n.id ? "var(--accent-ink)" : "var(--accent-ring)" }
                        : { fill: n.dashed ? "var(--surface-2)" : "var(--surface)", stroke: active || selected === n.id ? "var(--accent-ink)" : "var(--border-strong)" }
                    }
                  />
                  {metric ? (
                    <text x={n.x + 14} y={n.y + n.h / 2} dy="0.35em" className="text-caption font-medium" style={{ fill: "var(--accent-ink)" }}>
                      <tspan data-user-content>{shownLabel}</tspan>
                      {st && (
                        <tspan dx={8} className="text-micro font-normal" data-ontology-node-status-text style={{ fill: n.status?.tone === "err" ? "var(--err-fg)" : n.status?.tone === "warn" ? "var(--warn-fg)" : "var(--ink-3)" }}>
                          {st}
                        </tspan>
                      )}
                    </text>
                  ) : (
                    <>
                      <text data-user-content x={n.x + 12} y={n.y + n.h / 2 - 8} dy="0.35em" className="fill-ink text-caption font-medium">
                        {clip(n.label, n.w - 24)}
                      </text>
                      <text x={n.x + (n.status ? 24 : 12)} y={n.y + n.h / 2 + 10} dy="0.35em" className="fill-ink-3 text-micro">
                        {clip(n.sub ?? "", n.w - 36)}
                      </text>
                    </>
                  )}
                  {n.status && (metric ? n.status.key !== "live" : true) && (
                    <circle cx={metric ? n.x + n.w - 14 : n.x + 15} cy={metric ? n.y + n.h / 2 : n.y + n.h / 2 + 10} r={3.5} style={{ fill: DOT[n.status.tone] }} />
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        {/* 放不下时的提示：边上渐隐 + 按钮，点一下平移过去 */}
        {off.right.length > 0 && (
          <div data-map-overlay data-ontology-map-more="right" className="pointer-events-none absolute inset-y-0 right-0 flex w-16 items-center justify-end bg-linear-to-l from-surface via-surface/70 to-transparent pr-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="pointer-events-auto h-auto flex-col gap-0.5 px-1.5 py-2 shadow-pop"
              aria-label={t("右边还有：{groups}", { groups: joinList(off.right.map(groupLabel)) })}
              title={t("右边还有：{groups}", { groups: joinList(off.right.map(groupLabel)) })}
              onClick={() => pan(-Math.round(size.width * 0.8), 0)}
            >
              <ArrowRight />
              <span className="text-micro">{t("还有 {n} 组", { n: off.right.length })}</span>
            </Button>
          </div>
        )}
        {off.left.length > 0 && (
          <div data-map-overlay data-ontology-map-more="left" className="pointer-events-none absolute inset-y-0 left-0 flex w-20 items-center bg-linear-to-r from-surface via-surface/80 to-transparent pl-2">
            <Button size="icon-sm" variant="secondary" className="pointer-events-auto shadow-pop" aria-label={t("左边还有：{groups}", { groups: joinList(off.left.map(groupLabel)) })} title={t("左边还有：{groups}", { groups: joinList(off.left.map(groupLabel)) })} onClick={() => pan(Math.round(size.width * 0.8), 0)}>
              <ArrowLeft />
            </Button>
          </div>
        )}
        {below && !(sel && barAt === "bottom") && (
          <div data-map-overlay data-ontology-map-more="below" className="pointer-events-none absolute inset-x-0 bottom-0 flex h-14 items-end justify-center bg-linear-to-t from-surface via-surface/80 to-transparent pb-2">
            <Button size="sm" variant="secondary" className="pointer-events-auto shadow-pop" onClick={() => pan(0, -Math.round(size.height * 0.7))}>
              {t("下面还有内容")}
              <ArrowDown />
            </Button>
          </div>
        )}
        {sel && (
          <div
            data-map-overlay
            data-ontology-map-selection
            data-at={barAt}
            role="status"
            className={cn("absolute inset-x-2 z-10 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border-soft bg-surface/95 px-3 py-2 text-caption text-ink-2 shadow-pop", barAt === "top" ? "top-2" : "bottom-2")}
          >
            <span data-user-content className="min-w-0 flex-1">
              {selSummary(sel)}
              {sel.status && sel.status.key !== "live" && <span className="text-ink-3">{` · ${sel.status.label}`}</span>}
            </span>
            <div className="flex gap-1">
              <Button size="sm" variant="secondary" onClick={() => onNode(sel.id, sel.kind)}>
                {t("查看详情")}
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label={t("取消选择")} title={t("取消选择")} onClick={() => setSelected(null)}>
                <X />
              </Button>
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <MapLegend groups={present} statuses={statuses.size > 0} />
        <div className="flex shrink-0 items-center gap-2">
          <span className={cn("text-micro text-ink-3", size.width < 640 && "hidden")}>{t("拖动画布平移，捏合或按住 ⌘ / Ctrl 滚动缩放")}</span>
          <div className="flex gap-1">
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
                setView(fitMap(layout, size.width, size.height, maxH));
              }}
            >
              <Maximize />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 图例：组的颜色、跨来源指标区、对象与指标的形状、关系线、点选指标看它用到的数据（虚线）、状态点 */
function MapLegend({ groups, statuses }: { groups: MapGroup[]; statuses: boolean }) {
  return (
    <ul aria-label={t("图例")} data-ontology-map-legend className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 text-caption text-ink-3">
      {groups.map((g) => (
        <li key={g} className="flex items-center gap-1.5">
          <span aria-hidden className={cn("inline-block size-3 rounded-xs border", g === "cross" ? "border-dashed border-border-strong" : "border-border-soft")} style={{ background: GROUP_STYLE[g].fill }} />
          {groupLabel(g)}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-4 rounded-xs border border-border-strong bg-surface" />
        {t("对象类型")}
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-5 rounded-full border" style={{ background: "var(--accent-soft)", borderColor: "var(--accent-ring)" }} />
        {t("指标")}
      </li>
      <li className="flex items-center gap-1.5">
        <svg aria-hidden width="22" height="8">
          <line x1="0" y1="4" x2="22" y2="4" strokeWidth="1.5" style={{ stroke: "var(--ink-3)" }} />
        </svg>
        {t("关系")}
      </li>
      <li className="flex items-center gap-1.5" data-ontology-map-legend-uses>
        <svg aria-hidden width="22" height="8">
          <line x1="0" y1="4" x2="22" y2="4" strokeWidth="1.75" strokeDasharray="4 3" style={{ stroke: "var(--accent-ink)" }} />
        </svg>
        {t("点选指标查看它用到的数据")}
      </li>
      {statuses && (
        <>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: DOT.ok }} />
            {t("有数据")}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: DOT.warn }} />
            {t("要先处理")}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: DOT.neutral }} />
            {t("还没有数据")}
          </li>
        </>
      )}
    </ul>
  );
}
