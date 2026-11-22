import { ArrowUp } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { BlockBox, DataLayerModel } from "./DataLayer";
import { LANE_W } from "./DataLayer";
import { barNote, blockAriaLabel, fmtMetric, METRIC_KEYS, metricLabel, shadeColor, visibleMetrics, type BarView, type MetricKey } from "./model";

/** 数据条最矮多高（再矮放不下一行数字；块更矮时往下顺排，不叠在一起） */
const MIN_H = 24;
const GAP = 2;

/** 每条的实际位置：顶对齐它的块、高度跟块走；块太矮或挨得太近时往下顺排（数字始终放得下） */
function layout(boxes: { top: number; height: number }[]): { top: number; height: number }[] {
  let floor = -Infinity;
  return boxes.map((b) => {
    const top = Math.max(b.top + 1, floor);
    const height = Math.max(MIN_H, b.top + b.height - 1 - top);
    floor = top + height + GAP;
    return { top, height };
  });
}

/**
 * 画布右边一栏数据条（设计 §3.2）：每个顶层区块一条，顶对齐画布上那一块、跟着相机移动；左边色条深浅表示曝光率相对高低，数字始终写着。
 * 条可聚焦（Tab 依次经过），读屏读「区块 3（…）· 曝光率 62%，平均停留 8 秒，流失率 21%」；聚焦时画布把那一块移进视野并描边，回车 / 点击选中那一块。
 * 这一栏不滚动（overflow: clip），条跟着块走；看不到的块聚焦时由相机带过来。
 */
export function DataLane({ dl }: { dl: DataLayerModel }) {
  const loading = dl.mode === "loading";
  // 条与量到的块一一对应（barViews 按块的顺序给）；这一帧里没有高度的块（这个宽度下不显示）不画条
  const shown = dl.bars.map((v, i) => ({ v, box: dl.lastBoxes[i] })).filter((x): x is { v: BarView; box: BlockBox } => !!x.box && x.box.id === x.v.id && x.box.height > 0);
  const handle = dl.handle;
  const selected = selectedBlock(dl);
  const hasConversion = !!dl.result?.goal;
  return (
    <div
      ref={dl.laneRef}
      role="group"
      aria-label={t("各区块的数据")}
      aria-busy={loading || undefined}
      data-lp-data-lane={dl.mode}
      className="absolute inset-y-0 right-0 border-l border-divider bg-canvas [overflow:clip]"
      style={{ width: LANE_W }}
      onKeyDown={(e) => {
        // 条上的提示框（Tooltip）也听 Esc 并标记 defaultPrevented：焦点在条上时照样关掉数据层
        if (e.key === "Escape" && e.target instanceof Element && e.currentTarget.contains(e.target)) {
          e.preventDefault();
          dl.close();
        }
      }}
    >
      {loading ? (
        <SkeletonBars dl={dl} />
      ) : (
        layout(shown.map((x) => x.box)).map((pos, i) => {
          const v = shown[i]!.v;
          return (
            <Bar
              key={v.id}
              v={v}
              top={pos.top}
              height={pos.height}
              selected={selected === v.id}
              hasConversion={hasConversion}
              version={dl.result?.version ?? null}
              onEnter={() => handle?.highlight(v.id)}
              onLeave={() => handle?.highlight(null)}
              onFocus={() => {
                handle?.highlight(v.id);
                // 块不在画布可视范围里才移相机（已经看得见时不动，Tab 一路过去画布不跳）
                const box = shown[i]!.box;
                const h = dl.laneRef.current?.clientHeight ?? 0;
                if (box.top < 0 || box.top + Math.min(box.height, h) > h) handle?.reveal(v.id);
              }}
              onPick={() => {
                if (!handle) return;
                handle.select(v.id);
                if (handle.selection() === v.id) handle.openInspector(handle.inspector().tab ?? "style");
              }}
            />
          );
        })
      )}
    </div>
  );
}

/** 骨架：先按画布上的块占住位置（切时间范围、设备时同样显示），画布不跳 */
function SkeletonBars({ dl }: { dl: DataLayerModel }) {
  const handle = dl.handle;
  const boxes = handle ? dl.lastBoxes.filter((b) => b.height > 0) : [];
  return (
    <>
      <span className="sr-only" role="status">
        {t("正在取区块数据…")}
      </span>
      {layout(boxes).map((p, i) => (
        <Skeleton key={i} className="absolute right-2 left-2" style={{ top: p.top, height: p.height }} />
      ))}
    </>
  );
}

/** 选中的元素属于哪一块（选中块里的子元素也算这一块） */
export function selectedBlock(dl: DataLayerModel): string | null {
  const h = dl.handle;
  const target = h?.selection();
  if (!h || !target) return null;
  const doc = h.frame(h.focusFrame())?.document;
  const el = doc?.querySelector(`[data-pt-id="${target.replace(/["\\]/g, "\\$&")}"]`);
  if (!doc || !el) return null;
  for (const b of dl.bars) {
    const box = doc.querySelector(`[data-pt-id="${b.id.replace(/["\\]/g, "\\$&")}"]`);
    if (box && (box === el || box.contains(el))) return b.id;
  }
  return null;
}

function Bar(p: { v: BarView; top: number; height: number; selected: boolean; hasConversion: boolean; version: number | null; onEnter: () => void; onLeave: () => void; onFocus: () => void; onPick: () => void }) {
  const { v } = p;
  const keys = v.metrics ? visibleMetrics(v, p.height, p.hasConversion) : [];
  const note = barNote(v.kind, p.version);
  const all = v.metrics ? METRIC_KEYS.filter((k) => fmtMetric(k, v.metrics!) !== null) : [];
  const truncated = keys.length < all.length || (!v.metrics && p.height < 40);
  const showHead = p.height >= (v.metrics ? 18 * keys.length + 26 : 40);
  const button = (
    <button
      type="button"
      aria-label={blockAriaLabel(v, p.version)}
      aria-current={p.selected ? "true" : undefined}
      // 条至少 24px 高、整栏宽，上下紧挨着排：命中区再往外扩会压到相邻的条
      data-hit-exempt="stacked-data-bar"
      data-lp-data-bar={v.id}
      data-kind={v.kind}
      data-changed={v.changed || undefined}
      onMouseEnter={p.onEnter}
      onMouseLeave={p.onLeave}
      onFocus={p.onFocus}
      onBlur={p.onLeave}
      onClick={p.onPick}
      className={cn(
        "absolute right-2 left-2 flex flex-col gap-px overflow-hidden rounded-md border bg-surface py-1 pr-2 pl-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
        v.changed ? "border-dashed border-ink-3" : "border-border-soft",
        p.selected && "border-accent-ink",
        !v.metrics && "bg-surface-2",
        // 高的条内容贴顶（与块的标题同一高度读），矮的居中
        p.height >= 80 ? "justify-start pt-2" : "justify-center",
      )}
      style={{ top: p.top, height: p.height }}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: v.shade !== null ? shadeColor(v.shade) : "var(--color-border-strong)" }} />
      {showHead && (
        <span aria-hidden className="flex min-w-0 items-center gap-1 text-micro text-ink-3">
          <span className="tabular-nums">{v.index}</span>
          <span className="truncate">· {v.name}</span>
          {v.kind === "low_sample" && <span className="ml-auto shrink-0 text-warn-fg">{t("样本少")}</span>}
        </span>
      )}
      {v.metrics ? (
        <span aria-hidden className={cn("grid grid-cols-[auto_1fr] gap-x-2", v.kind === "low_sample" && "text-ink-3")}>
          {keys.map((k) => (
            <Metric key={k} k={k} v={v} />
          ))}
        </span>
      ) : (
        <span aria-hidden className="line-clamp-2 text-micro text-ink-3">
          {note}
        </span>
      )}
    </button>
  );
  if (!truncated) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="left" align="start" aria-hidden className="max-w-56">
        <BarDetail v={v} note={note} />
      </TooltipContent>
    </Tooltip>
  );
}

function Metric({ k, v }: { k: MetricKey; v: BarView }) {
  const s = fmtMetric(k, v.metrics!);
  if (s === null) return null;
  const hot = v.notable === k;
  return (
    <>
      <span className="text-micro text-ink-3">{metricLabel(k)}</span>
      <span className={cn("flex items-center justify-end gap-0.5 text-caption font-medium tabular-nums", hot ? "text-err-fg" : v.kind === "low_sample" ? "text-ink-2" : "text-ink")}>
        {hot && <ArrowUp aria-hidden className={cn("size-3", k === "avgStaySec" && "rotate-180")} />}
        {s}
      </span>
    </>
  );
}

/** 悬停 / 聚焦时展开的全部内容（条太矮、放不下时） */
function BarDetail({ v, note }: { v: BarView; note: string | null }) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium">
        {v.index} · {v.name}
      </span>
      {v.metrics &&
        METRIC_KEYS.map((k) => {
          const s = fmtMetric(k, v.metrics!);
          return s === null ? null : (
            <span key={k} className="flex justify-between gap-3 tabular-nums">
              <span className="opacity-80">{metricLabel(k)}</span>
              <span>{s}</span>
            </span>
          );
        })}
      {note && <span className="opacity-80">{note}</span>}
      {v.changed && <span className="opacity-80">{t("画布上改过，数字是线上版的")}</span>}
    </span>
  );
}
