import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/StatusPill";
import { edgeLabelBox, fitView, textWidth, zoomAt } from "./graphLayout";
import { GROUP_HEADER, mapLayout, type MapEdge, type MapNode } from "./mapModel";
import { DATA_GROUP_LABEL, type DataGroup } from "./readable";

type View = { scale: number; x: number; y: number };

/** 打开时最多缩到这么小（再小字就读不清）；放不下的部分拖动画布看 */
const FIT_MIN = 0.75;

/** 各组的底色与标题色（只用设计 token） */
const GROUP_STYLE: Record<DataGroup, { fill: string; ink: string }> = {
  team: { fill: "var(--surface-2)", ink: "var(--ink-2)" },
  ads: { fill: "var(--agent-blue-bg)", ink: "var(--agent-blue-fg)" },
  store: { fill: "var(--agent-teal-bg)", ink: "var(--agent-teal-fg)" },
  analytics: { fill: "var(--agent-violet-bg)", ink: "var(--agent-violet-fg)" },
  other: { fill: "var(--neutral-bg)", ink: "var(--neutral-fg)" },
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
 * 业务地图（计划 §F.1）：按数据来源分组的对象类型与指标、关系（线上写短句）、指标用到的类型（细虚线）、每个节点的数据状态。
 * 打开时缩放到容器里，但不小于 75%（窄屏上拖动画布看其余部分）；拖动画布平移，触控板捏合 / 按住 ⌘ 或 Ctrl 滚动缩放，
 * 右上角放大、缩小、适配。点类型打开类型抽屉，点指标打开指标抽屉，点关系打开关系抽屉；都能用 Tab 聚焦、Enter 打开。
 * 下面有图例。场景页里引用的核心类型用虚线框。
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
  const [view, setView] = useState<View | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  /** 用户平移 / 缩放过就不再自动适配 */
  const touched = useRef(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (size.width && size.height && (!touched.current || !view)) setView(fitView(layout, size, FIT_MIN));
  }, [layout, size.width, size.height]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if ((e.target as Element).closest("[data-graph-hit]")) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) touched.current = true;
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
  const platformsOf = (g: DataGroup) => [...new Set(layout.nodes.filter((n) => n.group === g && n.kind === "type").flatMap((n) => n.platforms ?? []))];
  const present = layout.groups.map((g) => g.group);
  const statuses = new Set(layout.nodes.map((n) => n.status?.tone).filter(Boolean));

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={box}
        data-ontology-graph
        className="relative h-[clamp(18rem,62vh,40rem)] cursor-grab touch-none overflow-hidden rounded-lg border border-border-soft bg-surface select-none active:cursor-grabbing"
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
            {/* 组：底色框 + 标题（组名 · 平台） */}
            {layout.groups.map((g) => {
              const st = GROUP_STYLE[g.group];
              const ps = platformsOf(g.group);
              const title = ps.length ? `${DATA_GROUP_LABEL[g.group]} · ${ps.join(" · ")}` : DATA_GROUP_LABEL[g.group];
              return (
                <g key={g.group} data-ontology-map-group={g.group}>
                  <title>{title}</title>
                  <rect x={g.x} y={g.y} width={g.w} height={g.h} rx={12} style={{ fill: st.fill }} />
                  <text x={g.x + 14} y={g.y + 22} className="text-caption font-semibold" style={{ fill: st.ink }}>
                    {clip(DATA_GROUP_LABEL[g.group], g.w - 24)}
                  </text>
                  {ps.length > 0 && (
                    <text x={g.x + 14} y={g.y + 38} className="text-micro" style={{ fill: st.ink }}>
                      {clip(ps.join(" · "), g.w - 24)}
                    </text>
                  )}
                </g>
              );
            })}
            {/* 指标用到的类型：细虚线，没有箭头、没有标签 */}
            {layout.edges
              .filter((e) => e.kind === "uses")
              .map((e) => (
                <path key={e.id} data-ontology-map-uses={e.id} d={e.path} fill="none" strokeWidth={1} strokeDasharray="3 3" style={{ stroke: "var(--accent-ring)" }}>
                  <title>{e.title}</title>
                </path>
              ))}
            {/* 关系：先画线，再画标签（带画布同色的底框，不被别的线压住） */}
            {layout.edges
              .filter((e) => e.kind === "link")
              .map((e) => (
                <g key={e.id} data-graph-hit data-ontology-edge-line={e.id} className="cursor-pointer [&:hover_.edge-line]:stroke-[2.5]" onClick={() => onEdge(e.id)}>
                  <path d={e.path} fill="none" strokeWidth={14} style={{ stroke: "transparent" }} />
                  <path className="edge-line" d={e.path} fill="none" strokeWidth={1.5} strokeDasharray={e.dashed ? "5 4" : undefined} markerEnd="url(#onto-arrow)" style={{ stroke: "var(--ink-3)" }} />
                </g>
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
              const full = [n.label, n.sub, n.status?.detail].filter(Boolean).join(" · ");
              return (
                <g
                  key={n.id}
                  data-graph-hit
                  data-ontology-node={n.id}
                  data-ontology-node-kind={n.kind}
                  data-ontology-node-status={n.status?.key}
                  data-user-content
                  role="button"
                  tabIndex={0}
                  aria-label={full}
                  className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[2.5] [&:hover_rect]:stroke-[2]"
                  onClick={() => onNode(n.id, n.kind)}
                  onKeyDown={key(() => onNode(n.id, n.kind))}
                >
                  <title>{full}</title>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx={metric ? n.h / 2 : 8}
                    strokeWidth={1.25}
                    strokeDasharray={n.dashed ? "5 4" : undefined}
                    style={metric ? { fill: "var(--accent-soft)", stroke: "var(--accent-ring)" } : { fill: n.dashed ? "var(--surface-2)" : "var(--surface)", stroke: "var(--border-strong)" }}
                  />
                  {metric ? (
                    <text x={n.x + 14} y={n.y + n.h / 2} dy="0.35em" className="text-caption font-medium" style={{ fill: "var(--accent-ink)" }}>
                      <tspan data-user-content>{clip(n.label, n.w - 28 - (n.status && n.status.key !== "live" ? 12 : 0))}</tspan>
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
              setView(fitView(layout, size, FIT_MIN));
            }}
          >
            <Maximize />
          </Button>
        </div>
        <p className={cn("pointer-events-none absolute bottom-2 left-3 m-0 rounded-xs bg-surface/90 px-1 text-micro text-ink-3", size.width < 480 && "hidden")}>{t("拖动画布平移，捏合或按住 ⌘ / Ctrl 滚动缩放")}</p>
      </div>
      <MapLegend groups={present} statuses={statuses.size > 0} />
    </div>
  );
}

/** 图例：组的颜色、对象与指标的形状、两种线、状态点 */
function MapLegend({ groups, statuses }: { groups: DataGroup[]; statuses: boolean }) {
  return (
    <ul aria-label={t("图例")} data-ontology-map-legend className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 text-caption text-ink-3">
      {groups.map((g) => (
        <li key={g} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-3 rounded-xs border border-border-soft" style={{ background: GROUP_STYLE[g].fill }} />
          {DATA_GROUP_LABEL[g]}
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
      <li className="flex items-center gap-1.5">
        <svg aria-hidden width="22" height="8">
          <line x1="0" y1="4" x2="22" y2="4" strokeWidth="1" strokeDasharray="3 3" style={{ stroke: "var(--accent-ring)" }} />
        </svg>
        {t("指标用到")}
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
