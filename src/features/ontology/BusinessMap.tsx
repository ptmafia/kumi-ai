import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ChevronRight, Maximize, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/StatusPill";
import { clipText, MIN_ZOOM, textWidth, zoomAt } from "./graphLayout";
import { capsuleStatus, statusLine, CROSS_FOLD, EDGE_LABEL_SIZE, fitPack, isBigMap, mapBlocks, mapFocus, neighborhood, ORPHAN_HEAD, placeLabels, visibleMap, type MapData, type MapHit, type MapLayout, type MapMetric, type MapNode, type PlacedMapNode } from "./mapModel";
import { MapSearch } from "./MapSearch";
import { MapSidebar } from "./MapSidebar";
import { DATA_GROUP_LABEL, DATA_GROUPS, type DataGroup } from "./readable";

type View = { scale: number; x: number; y: number };

/** 画布最矮（18rem）；最高占视口的 80%，打开时缩到 75% 还放不下的部分往下滚着看 */
const MIN_H = 288;
const MAX_H_VH = 0.8;
/** 侧栏宽；窗口窄于 1024（或画布窄于 640）时不用侧栏，改用抽屉 */
const SIDEBAR_W = 360;
const SIDEBAR_MIN_WINDOW = 1024;
const SIDEBAR_MIN_H = 480;
/** 一张图里的关系多于这么多时，线上的短句只在指向 / 选中时显示（整句一直在提示和侧栏里） */
const DENSE_LABELS = 16;
/** 小地图（只在最小缩放下还放不下时出现） */
const MINI_W = 80;
const MINI_H = 60;

/** 数据来源的颜色（卡片顶上的色条、图例） */
const SOURCE_COLOR: Record<DataGroup, string> = {
  team: "var(--ink-3)",
  ads: "var(--agent-blue-fg)",
  store: "var(--agent-teal-fg)",
  analytics: "var(--agent-violet-fg)",
  other: "var(--neutral-fg)",
};
const DOT: Record<Tone, string> = { ok: "var(--ok-fg)", warn: "var(--warn-fg)", err: "var(--err-fg)", info: "var(--info-fg)", neutral: "var(--ink-4)" };

/** 12px 文字的估算宽度 */
const w12 = (s: string) => Math.ceil((textWidth(s) * 12) / 13);

/** 放不下一行时折成两行（英文按词、中日文按字），第二行再放不下就截断 */
function wrap2(s: string, width: number): string[] {
  if (textWidth(s) <= width) return [s];
  const words = /\s/.test(s) ? s.split(/(?<=\s)/) : [...s];
  let first = "";
  for (const w of words) {
    if (textWidth(first + w) > width) break;
    first += w;
  }
  return [first.trimEnd(), clipText(s.slice(first.length).trimStart(), width)];
}

/** 只有一种来源时工具栏里的一句话 */
function singleSourceNote(g: DataGroup, platforms: string[]): string {
  const p = { platforms: platforms.join(" · ") };
  const has = platforms.length > 0;
  switch (g) {
    case "team":
      return t("数据都由团队维护（上传的文件或在 Kumi 里录入）");
    case "ads":
      return has ? t("数据都来自广告平台（{platforms}）", p) : t("数据都来自广告平台");
    case "store":
      return has ? t("数据都来自店铺（{platforms}）", p) : t("数据都来自店铺");
    case "analytics":
      return has ? t("数据都来自分析工具（{platforms}）", p) : t("数据都来自分析工具");
    default:
      return has ? t("数据都来自其他系统（{platforms}）", p) : t("数据都来自其他系统");
  }
}

/**
 * 关系图（计划 §F.1；改版见 docs/research/2026-10-11-ontology-map-viz.md）：
 * - 按关系布局：连通块分层（「一」在上、「多」在下），块按画布宽度从左到右换行，没有关系的类型在最右的「还没有关系」区
 *   （能编辑的人有「+ 让助手补关系」）；关系线从「一」指向「多」，线上的短句顺着箭头读，整句在提示里；
 * - 类型是小卡片：名字、数据状态 · 平台、「指标 N · 前两个指标名」；来源只作卡片顶上的色条与图例，只有一种来源时不上色、只写一句话；
 * - 只有用到多个类型的指标才是胶囊（细虚线连到它用到的类型）；超过 6 个时收成工具栏里的「跨类型指标 N」，点开再画；
 * - 点类型：选中并在右侧栏列出关系、指标与一句话公式（窗口窄于 1024 时直接打开抽屉）；侧栏「查看详情」打开抽屉；
 * - 搜索框搜类型或指标，命中后居中、选中；
 * - 大图（40 个类型起）：打开时先看连通块概览（块名、类型数、指标数），点进一块看它的完整布局；选中类型时只画它两跳以内的，
 *   有「显示全部」；只有最小缩放下还放不下时才出小地图；
 * - 拖动画布平移，⌘ / Ctrl + 滚轮缩放；内容比画布高时滚轮在画布里上下滚（到头了交还给页面）；节点和关系都能 Tab 聚焦、Enter 打开。
 */
export function BusinessMap({
  data,
  onNode,
  onMetric,
  onEdge,
  onAskLinks,
  label,
}: {
  data: MapData;
  /** 打开类型 / 跨类型指标的抽屉 */
  onNode: (id: string, kind: MapNode["kind"]) => void;
  /** 打开指标抽屉（侧栏里的指标、窄屏搜索命中的指标） */
  onMetric: (name: string) => void;
  onEdge: (id: string) => void;
  /** 「还没有关系」区的「+ 让助手补关系」（能编辑的人才有） */
  onAskLinks?: (types: string[]) => void;
  label: string;
}) {
  const [crossOpen, setCrossOpen] = useState(false);
  const crossCount = useMemo(() => data.nodes.filter((n) => n.kind === "metric").length, [data]);
  const vis = useMemo(() => visibleMap(data, { cross: crossOpen }), [data, crossOpen]);
  const big = useMemo(() => isBigMap(vis.nodes), [vis]);
  const ask = !!onAskLinks;
  const blocks = useMemo(() => mapBlocks(vis.nodes, vis.edges, { ask }), [vis, ask]);
  /** 大图里点进的那一块（null = 概览） */
  const [block, setBlock] = useState<string | null>(null);
  const chunked = big && blocks.length > 1;
  const overview = chunked && !block;
  const shown = useMemo(() => (chunked ? blocks.filter((b) => b.id === block) : blocks), [chunked, blocks, block]);
  useEffect(() => {
    if (block && !blocks.some((b) => b.id === block)) setBlock(null);
  }, [blocks, block]);

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [maxH, setMaxH] = useState(() => (typeof window === "undefined" ? 640 : Math.max(MIN_H, Math.round(window.innerHeight * MAX_H_VH))));
  const [wideWindow, setWideWindow] = useState(() => typeof window === "undefined" || window.innerWidth >= SIDEBAR_MIN_WINDOW);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    return () => ro.disconnect();
  }, [overview]);
  useEffect(() => {
    const onResize = () => {
      setMaxH(Math.max(MIN_H, Math.round(window.innerHeight * MAX_H_VH)));
      setWideWindow(window.innerWidth >= SIDEBAR_MIN_WINDOW);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const sideMode = wideWindow && size.width >= 640;

  // 打开时：在 75%–100% 里挑最大的、整张图放得进画布的缩放，按「宽 ÷ 缩放」打包（块换行）
  const fit = useMemo(() => fitPack(shown, size.width || 1000, maxH), [shown, size.width, maxH]);
  const layout: MapLayout = fit.layout;
  const [selected, setSelected] = useState<string | null>(null);
  // 侧栏打开时画布至少高到侧栏放得下关系和几个指标
  const baseH = Math.round(Math.min(maxH, Math.max(MIN_H, layout.height * fit.scale + 2)));
  const canvasH = Math.max(baseH, selected && sideMode ? Math.min(maxH, SIDEBAR_MIN_H) : 0);
  const fitView = (): View => {
    const w = layout.width * fit.scale;
    const h = layout.height * fit.scale;
    return { scale: fit.scale, x: w < size.width ? Math.round((size.width - w) / 2) : 0, y: h < baseH ? Math.round((baseH - h) / 2) : 0 };
  };
  const [view, setView] = useState<View | null>(null);
  const touched = useRef(false);
  useEffect(() => {
    if (size.width && (!touched.current || !view)) setView(fitView());
  }, [layout, size.width, baseH]); // eslint-disable-line react-hooks/exhaustive-deps

  const [hover, setHover] = useState<string | null>(null);
  const [hoverMetric, setHoverMetric] = useState<MapMetric | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  /** 要居中的节点（搜索命中、选中后被侧栏挡住时） */
  const [centerOn, setCenterOn] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  const nodeById = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);
  const labelOf = useMemo(() => {
    const m = new Map(data.nodes.map((n) => [n.id, n.label]));
    return (id: string) => m.get(id) ?? id;
  }, [data]);
  useEffect(() => {
    if (selected && !data.nodes.some((n) => n.id === selected)) setSelected(null);
  }, [data, selected]);
  useEffect(() => setShowAll(false), [selected]);

  const v = view ?? { scale: fit.scale, x: 0, y: 0 };
  const viewRef = useRef(v);
  viewRef.current = v;
  const side = selected && sideMode ? SIDEBAR_W : 0;
  const room = size.width - side;
  const clampView = (nv: View): View => {
    const w = layout.width * nv.scale;
    const h = layout.height * nv.scale;
    const x = w <= room ? nv.x : Math.min(24, Math.max(room - w - 24, nv.x));
    const y = h <= canvasH ? nv.y : Math.min(24, Math.max(canvasH - h - 24, nv.y));
    return { scale: nv.scale, x: Math.round(x), y: Math.round(y) };
  };
  // 定位（搜索命中、选中后被侧栏挡住）：节点已经整个看得见就不动；否则把它移到可见区域中间
  useEffect(() => {
    if (!centerOn || !size.width) return;
    const n = nodeById.get(centerOn);
    if (!n) return;
    setCenterOn(null);
    const cur = viewRef.current;
    const s = Math.max(cur.scale, fit.scale);
    const [x0, y0] = [cur.x + n.x * cur.scale, cur.y + n.y * cur.scale];
    if (s === cur.scale && x0 >= 8 && y0 >= 8 && x0 + n.w * s <= room - 8 && y0 + n.h * s <= canvasH - 8) return;
    touched.current = true;
    setView(clampView({ scale: s, x: Math.round(room / 2 - (n.x + n.w / 2) * s), y: Math.round(canvasH / 2 - (n.y + n.h / 2) * s) }));
  }, [centerOn, nodeById, size.width, room, canvasH, fit.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (selected && sideMode) setCenterOn(selected);
  }, [selected, sideMode]);

  const zoom = (factor: number) => {
    touched.current = true;
    setView(zoomAt(v, factor, room / 2, canvasH / 2));
  };
  const contentH = Math.round(layout.height * v.scale);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest?.("[data-ontology-map-sidebar]")) return;
      const cur = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        touched.current = true;
        const r = el.getBoundingClientRect();
        setView(zoomAt(cur, e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top));
        return;
      }
      // 内容比画布高：滚轮在画布里上下滚，到头了交还给页面
      const h = Number(el.dataset.contentH);
      if (!(h > el.clientHeight + 1) || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const minY = el.clientHeight - h - 24;
      const ny = Math.round(Math.min(Math.max(cur.y, 24), Math.max(minY, cur.y - e.deltaY)));
      if (ny === cur.y) return;
      e.preventDefault();
      touched.current = true;
      setView({ ...cur, y: ny });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [overview]);
  const onDown = (e: ReactPointerEvent) => {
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
    if (drag.current && !drag.current.moved) setSelected(null);
    drag.current = null;
  };
  const key = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };
  /** 点节点：选中；宽屏在右侧栏展开，窄屏直接打开抽屉 */
  const openNode = (n: MapNode, viaKeyboard: boolean) => {
    setSelected(n.id);
    setHighlight(null);
    setKeyboardOpen(viaKeyboard);
    if (!sideMode) onNode(n.id, n.kind);
  };
  /** 搜索命中：大图里先进到它所在的块；选中、居中；命中指标时侧栏滚到它（窄屏直接打开抽屉） */
  const pick = (h: MapHit) => {
    const capsule = h.node.startsWith("metric:");
    if (!sideMode && h.metric && !capsule) return onMetric(h.metric);
    const cross = crossOpen || (capsule && !vis.nodes.some((n) => n.id === h.node));
    if (cross !== crossOpen) setCrossOpen(true);
    if (big) {
      const v2 = visibleMap(data, { cross });
      const all = mapBlocks(v2.nodes, v2.edges, { ask });
      const b = all.find((x) => x.nodes.some((n) => n.id === h.node));
      if (b && all.length > 1) setBlock(b.id);
    }
    setSelected(h.node);
    setHighlight(h.metric ?? null);
    setKeyboardOpen(false);
    setCenterOn(h.node);
    if (!sideMode) {
      const n = data.nodes.find((x) => x.id === h.node);
      if (n) onNode(n.id, n.kind);
    }
  };

  // 亮哪些：指向侧栏里的指标 → 它用到的类型；否则指向 / 选中的节点和相连的
  const focus = useMemo(() => {
    if (hoverMetric) return { nodes: new Set([...hoverMetric.types, hoverMetric.id]), edges: new Set(layout.edges.filter((e) => e.to === hoverMetric.id).map((e) => e.id)) };
    return mapFocus(layout.edges, hover ?? selected);
  }, [hoverMetric, hover, selected, layout]);
  // 大图里选中类型：只画两跳以内的（「显示全部」时其余淡出）
  const near = useMemo(() => (big && selected && nodeById.has(selected) ? neighborhood(layout.edges, selected, 2) : null), [big, selected, layout, nodeById]);
  const hidden = (id: string) => !!near && !showAll && !near.has(id);
  // 两跳聚焦：把这些类型放大到画布里（不超过 100%）
  useEffect(() => {
    if (!near || showAll || !size.width) return;
    const ns = layout.nodes.filter((n) => near.has(n.id));
    if (!ns.length) return;
    const [x0, y0] = [Math.min(...ns.map((n) => n.x)), Math.min(...ns.map((n) => n.y))];
    const [x1, y1] = [Math.max(...ns.map((n) => n.x + n.w)), Math.max(...ns.map((n) => n.y + n.h))];
    const s = Math.max(MIN_ZOOM, Math.min(1, (room - 48) / (x1 - x0), (canvasH - 48) / (y1 - y0)));
    touched.current = true;
    setView({ scale: s, x: Math.round(room / 2 - ((x0 + x1) / 2) * s), y: Math.round(canvasH / 2 - ((y0 + y1) / 2) * s) });
  }, [near, showAll]); // eslint-disable-line react-hooks/exhaustive-deps
  const faded = (id: string) => !!near && showAll && !near.has(id);
  const dim = (on: boolean, id: string) => ({ opacity: (focus && !on) || faded(id) ? 0.35 : 1, transition: "opacity 120ms" });

  const types = vis.nodes.filter((n) => n.kind === "type");
  const groups = DATA_GROUPS.filter((g) => types.some((n) => n.group === g));
  const multi = groups.length > 1;
  const platformsOf = (g: DataGroup) => [...new Set(types.filter((n) => n.group === g).flatMap((n) => n.platforms ?? []))];
  const statuses = types.some((n) => n.status);
  const sel = selected ? (data.nodes.find((n) => n.id === selected) ?? null) : null;
  const currentBlock = block ? blocks.find((b) => b.id === block) : undefined;
  const mini = !overview && size.width > 0 && (layout.width * MIN_ZOOM > room + 1 || layout.height * MIN_ZOOM > canvasH + 1);
  const below = !overview && canvasH > 0 && v.y + (layout.height - 12) * v.scale > canvasH + 1;
  const askTypes = (id: string) => layout.nodes.filter((n) => n.block === id).map((n) => n.label);

  const toolbar = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <MapSearch data={data} onPick={pick} className="w-60 max-w-full" />
      {crossCount > CROSS_FOLD && (
        <Button size="sm" variant={crossOpen ? "secondary" : "ghost"} aria-pressed={crossOpen} data-ontology-map-cross-chip onClick={() => setCrossOpen((x) => !x)} title={crossOpen ? t("收起跨类型指标") : t("在地图上画出跨类型指标")}>
          <span aria-hidden className="inline-block h-3 w-5 rounded-full border border-dashed" style={{ background: "var(--accent-soft)", borderColor: "var(--accent-ink)" }} />
          {t("跨类型指标 {n}", { n: crossCount })}
        </Button>
      )}
      {multi ? (
        <ul aria-label={t("数据来源")} data-ontology-map-sources className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-4 gap-y-1 p-0 text-caption text-ink-3">
          {groups.map((g) => (
            <li key={g} className="flex items-center gap-1.5" data-ontology-map-source={g}>
              <span aria-hidden className="inline-block h-1.5 w-4 rounded-full" style={{ background: SOURCE_COLOR[g] }} />
              <span>
                {DATA_GROUP_LABEL[g]}
                {platformsOf(g).length > 0 && <span className="text-ink-4">{` · ${platformsOf(g).join(" · ")}`}</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        groups[0] && (
          <span className="text-caption text-ink-3" data-ontology-map-source-note>
            {singleSourceNote(groups[0], platformsOf(groups[0]))}
          </span>
        )
      )}
    </div>
  );

  const crumbs = chunked && (
    <nav aria-label={t("位置")} data-ontology-map-breadcrumb className="flex min-h-7 flex-wrap items-center gap-1 text-caption text-ink-3">
      {overview ? (
        <span>{t("共 {blocks} 块、{types} 个类型。点一块看它的完整关系。", { blocks: blocks.length, types: types.length })}</span>
      ) : (
        <>
          <button
            type="button"
            data-ontology-map-breadcrumb-all
            className="relative hit-area rounded-xs px-1 text-accent-ink outline-none hover:underline focus-visible:shadow-focus"
            onClick={() => {
              setBlock(null);
              setSelected(null);
              touched.current = false;
            }}
          >
            {t("全部")}
          </button>
          <ChevronRight aria-hidden className="size-3.5 text-ink-4" />
          <span data-user-content className={cn(!sel && "text-ink-2")}>
            {currentBlock?.kind === "orphans" ? t("还没有关系") : currentBlock?.title}
          </span>
          {sel && near && (
            <>
              <ChevronRight aria-hidden className="size-3.5 text-ink-4" />
              <span data-user-content className="text-ink-2">
                {sel.label}
              </span>
              <span className="ml-2">{showAll ? t("其余的已变淡") : t("只显示两步以内相连的")}</span>
              <Button size="sm" variant="ghost" className="h-6 px-2" data-ontology-map-showall aria-pressed={showAll} onClick={() => setShowAll((x) => !x)}>
                {showAll ? t("只看相连的") : t("显示全部")}
              </Button>
            </>
          )}
        </>
      )}
    </nav>
  );

  if (overview)
    return (
      <div className="flex flex-col gap-2">
        {toolbar}
        {crumbs}
        <ul aria-label={label} data-ontology-map-overview className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3 rounded-lg border border-border-soft bg-surface p-3">
          {blocks.map((b) => {
            const names = b.nodes.filter((n) => n.kind === "type").map((n) => n.label);
            return (
              <li key={b.id}>
                <button
                  type="button"
                  data-ontology-map-overview-block={b.id}
                  onClick={() => {
                    touched.current = false;
                    setBlock(b.id);
                  }}
                  className={cn("flex h-full w-full flex-col gap-1 rounded-md border bg-surface px-3 py-2.5 text-left outline-none hover:border-accent-ring hover:bg-hover focus-visible:shadow-focus", b.kind === "orphans" ? "border-dashed border-border-strong" : "border-border-strong")}
                >
                  <span data-user-content className="truncate text-heading font-semibold text-ink">
                    {b.kind === "orphans" ? t("还没有关系") : b.title}
                  </span>
                  <span className="text-caption text-ink-3">{t("{types} 个类型 · {metrics} 个指标", { types: b.typeCount, metrics: b.metricCount })}</span>
                  <span data-user-content className="line-clamp-2 text-caption text-ink-4">
                    {joinList(names.slice(0, 5))}
                    {names.length > 5 ? " …" : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <MapLegend statuses={statuses} cross={false} />
      </div>
    );

  const visibleNodes = near && !showAll ? layout.nodes.filter((n) => near.has(n.id)) : layout.nodes;
  const dense = layout.edges.filter((e) => e.kind === "link").length > DENSE_LABELS;
  const visibleEdges = near && !showAll ? layout.edges.filter((e) => !hidden(e.from) && !hidden(e.to)) : layout.edges;
  // 关系短句：线多（大图）时只写聚焦的那几条——只对这几条重新沿各自的线摆一次（布局时是按全部短句摆的，会给不显示的让位）
  const labelEdges = dense
    ? focus
      ? placeLabels(visibleEdges.filter((e) => e.kind === "link" && focus.edges.has(e.id)), visibleNodes).filter((e) => e.labelBox)
      : []
    : visibleEdges.filter((e) => e.kind === "link" && e.labelBox);
  return (
    <div className="flex flex-col gap-2">
      {toolbar}
      {crumbs}
      <div
        ref={box}
        data-ontology-graph
        data-content-h={contentH}
        className="relative cursor-grab touch-none overflow-hidden rounded-lg border border-border-soft bg-surface select-none active:cursor-grabbing"
        style={{ height: canvasH }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={(e) => {
          if (e.key === "Escape" && selected) setSelected(null);
        }}
      >
        <svg role="group" aria-label={label} width="100%" height="100%" className="block">
          <defs>
            <marker id="onto-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--ink-3)" }} />
            </marker>
          </defs>
          <g transform={`translate(${v.x} ${v.y}) scale(${v.scale})`}>
            {layout.blocks
              .filter((b) => b.kind === "orphans")
              .map((b) => (
                <g key={b.id} data-ontology-map-block={b.id} data-ontology-map-orphans>
                  <text x={b.x} y={b.y + ORPHAN_HEAD / 2} dy="0.35em" className="fill-ink-3 text-caption font-semibold">
                    {t("还没有关系")}
                  </text>
                  {b.ask && onAskLinks && (
                    <g
                      data-graph-hit
                      data-ontology-map-ask
                      role="button"
                      tabIndex={0}
                      aria-label={t("让助手补关系")}
                      className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[2.5] [&:hover_rect]:stroke-[2]"
                      onClick={() => onAskLinks(askTypes(b.id))}
                      onKeyDown={key(() => onAskLinks(askTypes(b.id)))}
                    >
                      <title>{t("打开 Kumi，让它看看这些类型和谁有关")}</title>
                      <rect x={b.ask.x} y={b.ask.y} width={b.ask.w} height={b.ask.h} rx={8} strokeWidth={1.25} strokeDasharray="5 4" style={{ fill: "var(--surface)", stroke: "var(--accent-ring)" }} />
                      <text x={b.ask.x + b.ask.w / 2} y={b.ask.y + b.ask.h / 2} textAnchor="middle" className="text-ui font-medium" style={{ fill: "var(--accent-ink)" }}>
                        {wrap2(t("+ 让助手补关系"), b.ask.w - 24).map((line, i, all) => (
                          <tspan key={i} x={b.ask!.x + b.ask!.w / 2} dy={i ? "1.4em" : `${0.35 - (all.length - 1) * 0.7}em`}>
                            {line}
                          </tspan>
                        ))}
                      </text>
                    </g>
                  )}
                </g>
              ))}
            {/* 关系线；跨类型指标的细虚线 */}
            {visibleEdges.map((e) =>
              e.kind === "link" ? (
                <g key={e.id} data-graph-hit data-ontology-edge-line={e.id} className="cursor-pointer [&:hover_.edge-line]:stroke-[2.5]" style={dim(!!focus?.edges.has(e.id), e.from)} onClick={() => onEdge(e.id)}>
                  <path d={e.path} fill="none" strokeWidth={14} style={{ stroke: "transparent" }} />
                  <path
                    className="edge-line"
                    d={e.path}
                    fill="none"
                    strokeWidth={1.5}
                    strokeDasharray={e.dashed ? "5 4" : undefined}
                    markerEnd={e.arrow === "end" || e.arrow === "both" ? "url(#onto-arrow)" : undefined}
                    markerStart={e.arrow === "start" || e.arrow === "both" ? "url(#onto-arrow)" : undefined}
                    style={{ stroke: "var(--ink-3)" }}
                  />
                </g>
              ) : (
                <path
                  key={e.id}
                  data-ontology-map-uses={e.id}
                  d={e.path}
                  fill="none"
                  strokeWidth={focus?.edges.has(e.id) ? 2.25 : 1.5}
                  strokeDasharray="4 4"
                  className="pointer-events-none"
                  style={{ stroke: "var(--accent-ink)", ...dim(!!focus?.edges.has(e.id), e.from) }}
                >
                  <title>{e.title}</title>
                </path>
              ),
            )}
            {labelEdges.map((e) => (
                <g
                  key={e.id}
                  data-graph-hit
                  data-ontology-edge={e.id}
                  data-user-content
                  role="button"
                  tabIndex={0}
                  aria-label={e.title}
                  className="cursor-pointer outline-none [&:focus-visible_rect]:stroke-[1.5] [&:hover_rect]:stroke-[1.5]"
                  style={dim(!!focus?.edges.has(e.id), e.from)}
                  onClick={() => onEdge(e.id)}
                  onKeyDown={key(() => onEdge(e.id))}
                >
                  <title>{e.title}</title>
                  {/* 命中区（界面扫描 I7）：缩小后标签只有十几像素高，透明的框撑到屏幕上至少 32px；放在组里第一个（看得见的标签框下面）、无描边 */}
                  <HitRect box={e.labelBox!} scale={v.scale} />
                  <rect x={e.labelBox!.x} y={e.labelBox!.y} width={e.labelBox!.w} height={e.labelBox!.h} rx={4} strokeWidth={0} style={{ fill: "var(--surface)", stroke: "var(--border-strong)" }} />
                  <text x={e.labelX} y={e.labelBox!.y + e.labelBox!.h / 2} dy="0.35em" textAnchor="middle" className="fill-ink-2" style={{ fontSize: EDGE_LABEL_SIZE }}>
                    <tspan data-user-content>{e.shown}</tspan>
                  </text>
                </g>
              ))}
            {visibleNodes.map((n) => (
              <MapNodeShape
                key={n.id}
                n={n}
                multi={multi}
                lit={!!focus?.nodes.has(n.id)}
                focused={!!focus}
                faded={faded(n.id)}
                active={n.id === (hover ?? selected)}
                selected={selected === n.id}
                scale={v.scale}
                onHover={setHover}
                onOpen={openNode}
              />
            ))}
          </g>
        </svg>
        {below && !side && (
          <div data-map-overlay data-ontology-map-more="below" className="pointer-events-none absolute inset-x-0 bottom-0 flex h-14 items-end justify-center bg-linear-to-t from-surface via-surface/80 to-transparent pb-2">
            <Button
              size="sm"
              variant="secondary"
              className="pointer-events-auto shadow-pop"
              onClick={() => {
                touched.current = true;
                setView(clampView({ ...v, y: v.y - Math.round(canvasH * 0.7) }));
              }}
            >
              {t("下面还有内容")}
              <ArrowDown />
            </Button>
          </div>
        )}
        {mini && (
          <MiniMap
            layout={layout}
            view={v}
            box={{ width: room, height: canvasH }}
            right={side + 8}
            onJump={(x, y) => {
              touched.current = true;
              setView(clampView({ ...v, x: Math.round(room / 2 - x * v.scale), y: Math.round(canvasH / 2 - y * v.scale) }));
            }}
          />
        )}
        {sel && sideMode && (
          <MapSidebar
            node={sel}
            data={data}
            edges={vis.edges}
            label={labelOf}
            focusOnOpen={keyboardOpen}
            highlight={highlight}
            onClose={() => {
              const id = sel.id;
              setSelected(null);
              setHoverMetric(null);
              if (keyboardOpen) box.current?.querySelector<SVGGElement>(`[data-ontology-node="${CSS.escape(id)}"]`)?.focus();
            }}
            onDetails={() => onNode(sel.id, sel.kind)}
            onMetric={onMetric}
            onEdge={onEdge}
            onHoverMetric={setHoverMetric}
          />
        )}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <MapLegend statuses={statuses} cross={vis.nodes.some((n) => n.kind === "metric")} shared={vis.nodes.some((n) => n.kind === "type" && n.dashed)} />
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
                setView(fitView());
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

/** 类型卡片（色条、名字、状态 · 平台、「指标 N · 前两个名字」）或跨类型指标胶囊 */
function MapNodeShape({
  n,
  multi,
  lit,
  focused,
  faded,
  active,
  selected,
  scale,
  onHover,
  onOpen,
}: {
  n: PlacedMapNode;
  /** 画布当前的缩放：指标胶囊缩小后不到 32px 高时用透明框撑命中区 */
  scale: number;
  multi: boolean;
  lit: boolean;
  focused: boolean;
  faded: boolean;
  active: boolean;
  selected: boolean;
  onHover: (fn: (h: string | null) => string | null) => void;
  onOpen: (n: MapNode, keyboard: boolean) => void;
}) {
  const metric = n.kind === "metric";
  const ms = n.metrics ?? [];
  const line = statusLine(n);
  const pill = t("指标 {n}", { n: ms.length });
  const full = metric
    ? [n.label, n.formula, n.status && n.status.key !== "live" ? n.status.label : ""].filter(Boolean).join(" · ")
    : [n.label, line, ms.length ? t("指标 {n}：{names}", { n: ms.length, names: joinList(ms.map((m) => m.label)) }) : t("还没有指标")].filter(Boolean).join(" · ");
  const stroke = active || selected ? "var(--accent-ink)" : metric ? "var(--accent-ring)" : "var(--border-strong)";
  const pillW = w12(pill) + 16;
  const st = metric ? capsuleStatus(n) : "";
  return (
    <g
      data-graph-hit
      data-ontology-node={n.id}
      data-ontology-node-kind={n.kind}
      data-ontology-node-status={n.status?.key}
      data-ontology-node-lit={focused ? (lit ? "on" : "off") : undefined}
      data-ontology-node-selected={selected ? "" : undefined}
      data-ontology-node-metrics={metric ? undefined : ms.length}
      data-ontology-node-source={metric ? undefined : n.group}
      data-user-content
      role="button"
      tabIndex={0}
      aria-label={full}
      aria-pressed={selected}
      className="cursor-pointer outline-none [&:focus-visible>rect:first-of-type]:stroke-[2.5]"
      style={{ opacity: (focused && !lit) || faded ? 0.35 : 1, transition: "opacity 120ms" }}
      onPointerEnter={(e) => e.pointerType === "mouse" && onHover(() => n.id)}
      onPointerLeave={(e) => e.pointerType === "mouse" && onHover((h) => (h === n.id ? null : h))}
      onFocus={() => onHover(() => n.id)}
      onBlur={() => onHover((h) => (h === n.id ? null : h))}
      onClick={() => onOpen(n, false)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(n, true);
        }
      }}
    >
      <title>{full}</title>
      <rect
        x={n.x}
        y={n.y}
        width={n.w}
        height={n.h}
        rx={metric ? n.h / 2 : 8}
        strokeWidth={active || selected ? 2 : 1.25}
        strokeDasharray={metric ? "4 3" : n.dashed ? "5 4" : undefined}
        style={{ fill: metric ? "var(--accent-soft)" : n.dashed ? "var(--surface-2)" : "var(--surface)", stroke }}
      />
      {metric ? (
        <text x={n.x + 14} y={n.y + n.h / 2} dy="0.35em" className="text-ui font-medium" style={{ fill: "var(--accent-ink)" }}>
          <tspan data-user-content>{clipText(n.label, n.w - 28 - (st ? w12(st) + 10 : 0))}</tspan>
          {st && (
            <tspan dx={8} className="text-caption font-normal" data-ontology-node-status-text style={{ fill: n.status?.tone === "err" ? "var(--err-fg)" : n.status?.tone === "warn" ? "var(--warn-fg)" : "var(--ink-3)" }}>
              {st}
            </tspan>
          )}
        </text>
      ) : (
        <>
          {multi && <path data-ontology-node-bar d={`M ${n.x} ${n.y + 8} A 8 8 0 0 1 ${n.x + 8} ${n.y} H ${n.x + n.w - 8} A 8 8 0 0 1 ${n.x + n.w} ${n.y + 8} Z`} style={{ fill: SOURCE_COLOR[n.group] }} />}
          <text x={n.x + 14} y={n.y + 29} dy="0.35em" className="fill-ink text-heading font-semibold">
            <tspan data-user-content>{clipText(n.label, n.w - 28, 15)}</tspan>
          </text>
          {n.status && <circle cx={n.x + 18} cy={n.y + 51} r={3.5} style={{ fill: DOT[n.status.tone] }} />}
          <text x={n.x + (n.status ? 28 : 14)} y={n.y + 51} dy="0.35em" className="fill-ink-3 text-caption">
            {clipText(line, n.w - (n.status ? 42 : 28), 12)}
          </text>
          <line x1={n.x + 12} x2={n.x + n.w - 12} y1={n.y + 65} y2={n.y + 65} strokeWidth={1} style={{ stroke: "var(--divider)" }} />
          {ms.length ? (
            <>
              <rect x={n.x + 12} y={n.y + 70} width={pillW} height={18} rx={9} style={{ fill: "var(--accent-soft)" }} />
              <text x={n.x + 12 + pillW / 2} y={n.y + 79} dy="0.35em" textAnchor="middle" className="text-caption font-medium" style={{ fill: "var(--accent-ink)" }}>
                {pill}
              </text>
              <text x={n.x + 20 + pillW} y={n.y + 79} dy="0.35em" className="fill-ink-2 text-caption">
                <tspan data-user-content>{clipText(joinList(ms.slice(0, 2).map((m) => m.label)), n.w - pillW - 34, 12)}</tspan>
              </text>
            </>
          ) : (
            <text x={n.x + 14} y={n.y + 79} dy="0.35em" className="text-caption" style={{ fill: "var(--ink-4)" }}>
              {t("还没有指标")}
            </text>
          )}
        </>
      )}
      {metric && <HitRect box={{ x: n.x, y: n.y, w: n.w, h: n.h }} scale={scale} last />}
    </g>
  );
}

/**
 * SVG 里的命中区（界面扫描 I7，docs/ui-patterns.md「点击目标」）：以框为中心、屏幕上至少 32px（触屏也按 32，缩放由画布控制）的透明矩形，
 * 没有描边、看不见；放在组里第一个（关系标签）或最后一个（节点：第一个 rect 是看得见的外框，焦点描边选它）。
 */
const HIT_PX = 32;
function HitRect({ box, scale, last = false }: { box: { x: number; y: number; w: number; h: number }; scale: number; last?: boolean }) {
  const min = HIT_PX / Math.max(scale, 0.05);
  const w = Math.max(box.w, min);
  const h = Math.max(box.h, min);
  if (w === box.w && h === box.h) return null;
  return <rect data-hit-rect={last ? "last" : "first"} x={box.x + box.w / 2 - w / 2} y={box.y + box.h / 2 - h / 2} width={w} height={h} style={{ fill: "transparent", stroke: "none" }} />;
}

/** 小地图：块的轮廓 + 当前视口；点一下把那里移到画布中间 */
function MiniMap({ layout, view, box, right, onJump }: { layout: MapLayout; view: View; box: { width: number; height: number }; right: number; onJump: (x: number, y: number) => void }) {
  const k = Math.min(MINI_W / layout.width, MINI_H / layout.height);
  return (
    <svg
      data-map-overlay
      data-ontology-map-minimap
      role="img"
      aria-label={t("小地图")}
      width={MINI_W + 8}
      height={MINI_H + 8}
      className="absolute bottom-2 cursor-pointer rounded-md border border-border-soft bg-surface shadow-pop"
      style={{ right }}
      onPointerDown={(e) => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        onJump((e.clientX - r.left - 4) / k, (e.clientY - r.top - 4) / k);
      }}
    >
      <g transform="translate(4 4)">
        {layout.blocks.map((b) => (
          <rect key={b.id} x={b.x * k} y={b.y * k} width={Math.max(1, b.w * k)} height={Math.max(1, b.h * k)} rx={1} strokeWidth={0.5} style={{ fill: "var(--surface-2)", stroke: "var(--border-strong)" }} />
        ))}
        {layout.nodes.map((n) => (
          <rect key={n.id} x={n.x * k} y={n.y * k} width={Math.max(1, n.w * k)} height={Math.max(1, n.h * k)} style={{ fill: "var(--ink-4)" }} />
        ))}
        <rect x={(-view.x / view.scale) * k} y={(-view.y / view.scale) * k} width={(box.width / view.scale) * k} height={(box.height / view.scale) * k} fill="none" strokeWidth={1.25} style={{ stroke: "var(--accent-ink)" }} />
      </g>
    </svg>
  );
}

/** 图例（画布下面）：卡片、引用的公共类型（虚线框）、关系线（从「一」指向「多」）、跨类型指标的虚线、状态点 */
function MapLegend({ statuses, cross, shared = false }: { statuses: boolean; cross: boolean; /** 图上有引用的公共类型（虚线框；走查 12：图例没说明虚线框） */ shared?: boolean }) {
  return (
    <ul aria-label={t("图例")} data-ontology-map-legend className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 text-caption text-ink-3">
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-4 rounded-xs border border-border-strong bg-surface" />
        {t("对象类型")}
      </li>
      {shared && (
        <li className="flex items-center gap-1.5" data-ontology-map-legend-shared>
          <span aria-hidden className="inline-block h-3 w-4 rounded-xs border border-dashed border-border-strong bg-surface-2" />
          {t("虚线框：引用的公共类型")}
        </li>
      )}
      <li className="flex items-center gap-1.5">
        <svg aria-hidden width="26" height="10">
          <line x1="0" y1="5" x2="20" y2="5" strokeWidth="1.5" style={{ stroke: "var(--ink-3)" }} />
          <path d="M 19 1.5 L 26 5 L 19 8.5 z" style={{ fill: "var(--ink-3)" }} />
        </svg>
        {t("关系：从「一」指向「多」")}
      </li>
      {cross && (
        <li className="flex items-center gap-1.5" data-ontology-map-legend-uses>
          <svg aria-hidden width="22" height="8">
            <line x1="0" y1="4" x2="22" y2="4" strokeWidth="1.5" strokeDasharray="4 4" style={{ stroke: "var(--accent-ink)" }} />
          </svg>
          {t("跨类型指标用到的类型")}
        </li>
      )}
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
