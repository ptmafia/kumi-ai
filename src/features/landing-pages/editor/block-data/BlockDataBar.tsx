import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, Sparkles } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { CanvasBlock, DataLayerModel } from "./DataLayer";
import { LANE_AI_W, LANE_W } from "./DataLayer";
import { barNote, blockAriaLabel, fmtMetric, METRIC_KEYS, metricDefinition, metricShort, shadeColor, type BarView, type MetricKey } from "./model";

/** 一行最矮多高（一行数字）；块更矮或挨得太近时往下顺排，不叠在一起 */
const MIN_H = 20;
const GAP = 2;
const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;

type Box = { top: number; height: number };

/** 每行的实际位置：顶对齐它的块、高度跟块走；太矮或挨得太近时往下顺排（数字始终放得下） */
function layout(boxes: Box[]): Box[] {
  let floor = -Infinity;
  return boxes.map((b) => {
    const top = Math.max(b.top + 1, floor);
    const height = Math.max(MIN_H, b.top + b.height - 1 - top);
    floor = top + height + GAP;
    return { top, height };
  });
}

/**
 * 焦点帧里各块在屏幕上的位置（相对数据条表体的顶，已乘缩放）：跟着相机（平移 / 缩放改帧的 transform）、帧内容、表体大小重新量，一帧最多量一次。
 * 只在数据条那一栏挂着时量（这个钩子就在那一栏里）。
 */
function useBlockBoxes(handle: LpEditorHandle | null, focus: "pc" | "mobile", blocks: CanvasBlock[], body: RefObject<HTMLDivElement | null>): Map<string, Box> {
  const [boxes, setBoxes] = useState<Map<string, Box>>(new Map());
  const measure = useCallback(() => {
    const fr = handle?.frame(focus);
    const el = body.current;
    if (!fr?.document?.body || !el) return;
    const ir = fr.element.getBoundingClientRect();
    const scale = fr.width ? ir.width / fr.width : 1;
    const base = el.getBoundingClientRect().top;
    const next = new Map<string, Box>();
    for (const b of blocks) {
      const r = fr.document.querySelector(sel(b.id))?.getBoundingClientRect();
      if (r) next.set(b.id, { top: Math.round(ir.top + r.top * scale - base), height: Math.round(r.height * scale) });
    }
    setBoxes((cur) => (JSON.stringify([...cur]) === JSON.stringify([...next]) ? cur : next));
  }, [handle, focus, blocks, body]);
  useEffect(() => {
    const fr = handle?.frame(focus);
    if (!fr) return;
    let raf = 0;
    const schedule = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          measure();
        });
    };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(fr.element, { attributes: true, attributeFilter: ["style"] });
    if (fr.document?.body) mo.observe(fr.document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (fr.document?.documentElement) ro?.observe(fr.document.documentElement);
    if (body.current) ro?.observe(body.current);
    window.addEventListener("resize", schedule);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [handle, focus, measure, body]);
  return boxes;
}

/**
 * 画布右边的数据条（设计 §3.2，静态稿 p2-02）：一张与块对齐的表——栏顶固定列头（曝光 / 停留 / 流失 / 转化），每块一行、顶对齐画布上那一块、跟着相机移动，
 * 每行同列同项，扫一眼就能上下比较；最左一道色条只表示曝光率（第一列）的相对高低（数字照样写着）。块的序号与名字在悬停 / 聚焦时显示。
 * 行可聚焦（Tab 依次经过），读屏读「区块 3（…） · 曝光率 62%，平均停留 8 秒，流失率 21%」；聚焦时块不在视野才移相机并描边，回车 / 点击选中那一块。
 * 表体不滚动（overflow: clip），行跟着块走；看不到的块聚焦时由相机带过来。
 * onAskAi（能编辑时）：每行右边留一个「让 AI 改这块」小按钮——红标的块一直显示（可 Tab 到），其余悬停这一行时出现（键盘从行回车进检视面板小卡里点）。
 */
export function DataLane({ dl, onAskAi, dimmed }: { dl: DataLayerModel; onAskAi?: (blockId: string) => void; /** 看改动时：数据条对的是你现在的页面、不是预览，淡下去且不可点 */ dimmed?: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const defs = useId();
  const boxes = useBlockBoxes(dl.handle, dl.focus, dl.blocks, body);
  const loading = dl.mode === "loading";
  const handle = dl.handle;
  const selected = selectedBlock(dl);
  const cols = METRIC_KEYS.filter((k) => k !== "conversionRate" || !!dl.result?.goal);
  const grid = { gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` };
  // 行与块一一对应（barViews 按块的顺序给）；这一帧里没有高度的块（这个宽度下不显示）不画
  const shown = dl.bars.map((v) => ({ v, box: boxes.get(v.id) })).filter((x): x is { v: BarView; box: Box } => !!x.box && x.box.height > 0);
  return (
    <div
      role="group"
      aria-label={t("各区块的数据")}
      aria-describedby={defs}
      aria-busy={loading || undefined}
      data-lp-data-lane={dl.mode}
      className={cn("absolute inset-y-0 right-0 flex flex-col border-l border-divider bg-canvas transition-opacity duration-fast", dimmed && "pointer-events-none opacity-40")}
      aria-hidden={dimmed || undefined}
      style={{ width: LANE_W + (onAskAi ? LANE_AI_W : 0) }}
      onKeyDown={(e) => {
        // 行上的提示框（Tooltip）也听 Esc 并标记 defaultPrevented：焦点在行上时照样关掉数据层
        if (e.key === "Escape" && e.target instanceof Element && e.currentTarget.contains(e.target)) {
          e.preventDefault();
          dl.close();
        }
      }}
    >
      <span id={defs} className="sr-only">
        {cols.map(metricDefinition).join(t("。"))}
      </span>
      {/* 列头：短名，悬停看全称与定义（读屏从上面那句定义里听） */}
      <div aria-hidden className={cn("ml-1.5 grid h-7 shrink-0 items-center gap-x-0.5 border-b border-divider pr-1.5 pl-2.5", onAskAi ? "mr-[30px]" : "mr-1.5")} style={grid} data-lp-data-head>
        {cols.map((k) => (
          <Tooltip key={k}>
            <TooltipTrigger asChild>
              <span className="cursor-help truncate text-right text-micro font-medium text-ink-3">{metricShort(k)}</span>
            </TooltipTrigger>
            <TooltipContent side="bottom">{metricDefinition(k)}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div ref={body} className="relative min-h-0 flex-1 [overflow:clip]">
        {loading ? (
          <>
            <span className="sr-only" role="status">
              {t("正在取区块数据…")}
            </span>
            {layout(dl.blocks.map((b) => boxes.get(b.id)).filter((b): b is Box => !!b && b.height > 0)).map((p, i) => (
              <Skeleton key={i} className="absolute right-1.5 left-1.5" style={{ top: p.top, height: p.height }} />
            ))}
          </>
        ) : (
          layout(shown.map((x) => x.box)).map((pos, i) => {
            const { v, box } = shown[i]!;
            return (
              <RowWithAi key={v.id} v={v} top={pos.top} onAskAi={onAskAi}>
              <Row
                v={v}
                cols={cols}
                grid={grid}
                top={pos.top}
                height={pos.height}
                selected={selected === v.id}
                version={dl.result?.version ?? null}
                onEnter={() => handle?.highlight(v.id)}
                onLeave={() => handle?.highlight(null)}
                onFocus={() => {
                  handle?.highlight(v.id);
                  // 块不在画布可视范围里才移相机（已经看得见时不动，Tab 一路过去画布不跳）
                  const h = body.current?.clientHeight ?? 0;
                  if (box.top < 0 || box.top + Math.min(box.height, h) > h) handle?.reveal(v.id);
                }}
                onPick={() => {
                  if (!handle) return;
                  handle.select(v.id);
                  if (handle.selection() === v.id) handle.openInspector(handle.inspector().tab ?? "style");
                }}
                inset={onAskAi ? 6 + LANE_AI_W : undefined}
              />
              </RowWithAi>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * 一行 + 它右边的「让 AI 改这块」：按钮紧跟在行后面（peer：悬停行时显示）；红标的块一直显示、可 Tab 到。
 * 没有数字的行（新加的、没人看到的）也能问——AI 会按内容与上下文给建议。
 */
function RowWithAi({ v, top, onAskAi, children }: { v: BarView; top: number; onAskAi?: (blockId: string) => void; children: React.ReactNode }) {
  if (!onAskAi) return <>{children}</>;
  const shown = !!v.notable;
  return (
    <>
      {children}
      <button
        type="button"
        aria-label={t("AI 改进建议：第 {n} 块「{name}」", { n: v.index, name: v.name })}
        title={t("AI 改进建议")}
        tabIndex={shown ? 0 : -1}
        data-hit-exempt="stacked-data-row"
        data-lp-data-bar-ai={v.id}
        onClick={() => onAskAi(v.id)}
        className={cn(
          "absolute right-1.5 flex size-5 items-center justify-center rounded-xs text-accent-ink outline-none transition-opacity duration-fast hover:bg-hover hover:opacity-100 focus-visible:opacity-100 focus-visible:shadow-focus peer-hover:opacity-100",
          shown ? "opacity-100" : "opacity-0",
        )}
        style={{ top }}
      >
        <Sparkles aria-hidden className="size-3.5" />
      </button>
    </>
  );
}

/** 选中的元素属于哪一块（选中块里的子元素也算这一块） */
export function selectedBlock(dl: DataLayerModel): string | null {
  const h = dl.handle;
  const target = h?.selection();
  if (!h || !target) return null;
  const doc = h.frame(h.focusFrame())?.document;
  const el = doc?.querySelector(sel(target));
  if (!doc || !el) return null;
  for (const b of dl.bars) {
    const box = doc.querySelector(sel(b.id));
    if (box && (box === el || box.contains(el))) return b.id;
  }
  return null;
}

function Row(p: {
  v: BarView;
  cols: MetricKey[];
  grid: React.CSSProperties;
  top: number;
  height: number;
  selected: boolean;
  version: number | null;
  onEnter: () => void;
  onLeave: () => void;
  onFocus: () => void;
  onPick: () => void;
  /** 右边给「让 AI 改这块」留出的宽度（px） */
  inset?: number;
}) {
  const { v } = p;
  const note = barNote(v.kind, p.version);
  const tall = p.height >= 40;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={blockAriaLabel(v, p.version)}
          aria-current={p.selected ? "true" : undefined}
          // 行至少 20px 高、整栏宽，上下紧挨着排：命中区再往外扩会压到相邻的行
          data-hit-exempt="stacked-data-row"
          data-lp-data-bar={v.id}
          data-kind={v.kind}
          data-changed={v.changed || undefined}
          onMouseEnter={p.onEnter}
          onMouseLeave={p.onLeave}
          onFocus={p.onFocus}
          onBlur={p.onLeave}
          onClick={p.onPick}
          className={cn(
            "peer absolute right-1.5 left-1.5 grid gap-x-0.5 overflow-hidden rounded-xs border pr-1.5 pl-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
            tall ? "content-start pt-1" : "content-center",
            v.changed ? "border-dashed border-ink-3" : "border-transparent",
            p.selected && "border-accent-ink",
            v.metrics ? "bg-surface" : "bg-surface-2",
          )}
          style={{ ...p.grid, top: p.top, height: p.height, ...(p.inset ? { right: p.inset } : {}) }}
        >
          {/* 色条只表示曝光率（第一列）的相对高低 */}
          <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: v.shade !== null ? shadeColor(v.shade) : "var(--color-border-strong)" }} />
          {v.metrics ? (
            p.cols.map((k) => <Cell key={k} k={k} v={v} />)
          ) : (
            // 高的条放两行（日文等较长的说明不被截断），矮的条一行截断（悬停浮层里有全文）
            <span aria-hidden className={cn("col-span-full text-micro text-ink-3", tall ? "line-clamp-2" : "truncate")}>
              {note}
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" align="start" aria-hidden className="max-w-56">
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">
            {v.index} · {v.name}
          </span>
          {note && <span className="opacity-80">{note}</span>}
          {v.notable && <span className="opacity-80">{v.notable === "exitRate" ? t("流失率明显高于全页平均") : t("停留明显短于全页平均")}</span>}
          {v.changed && <span className="opacity-80">{t("画布上改过，数字是线上版的")}</span>}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function Cell({ k, v }: { k: MetricKey; v: BarView }) {
  const s = fmtMetric(k, v.metrics!, true);
  const hot = v.notable === k;
  const Icon = k === "avgStaySec" ? ArrowDown : ArrowUp;
  return (
    <span aria-hidden className={cn("flex min-w-0 items-center justify-end gap-px text-caption tabular-nums", hot ? "font-medium text-err-fg" : v.kind === "low_sample" ? "text-ink-3" : "text-ink")}>
      {hot && <Icon className="size-2.5 shrink-0" />}
      <span className="truncate">{s ?? "—"}</span>
    </span>
  );
}
