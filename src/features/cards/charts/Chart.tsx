import { useMemo, useState, type PointerEvent } from "react";
import { gapText, useCardCellGaps, useCardGaps, type GapKind } from "../gaps";
import type { CardData } from "../../../../shared/cards/types";
import { formatDateText, formatNumber } from "../format";
import { useWidth } from "../useWidth";
import { arcPath, axisLabels, barPath, labelEveryFor, linear, niceTicks } from "./scale";
import { extentOf, rightAxisKeys } from "./axes";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

type ChartData = CardData["chart"];
export const CHART_HEIGHT = 240;
/** 系列色按系列在卡片里的顺序固定分配（不随隐藏、筛选重排）；超过 8 个的不画（卡片结构最多 8 个） */
export const seriesColor = (i: number) => `var(--data-${(i % 8) + 1})`;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * 卡片里的图表（spec §3.4.3、§3.8）：折线 / 柱状 / 堆叠柱 / 环形。宽度跟随容器（ResizeObserver），高度固定 240；
 * 细线 2px、柱子数据端 4px 圆角、相邻柱之间 2px 空隙、网格线淡；悬停显示这一列的所有数值；
 * 图例可以点击开关系列，换行不截断（≥ 2 个系列才显示）。
 */
/** 环形图最多 8 个扇区（8 个数据色）：按值排序后第 8 个起合成「其他」，颜色不循环、不重复 */
export function foldDonut(data: ChartData, other: string): ChartData {
  const key = data.series[0]?.key;
  if (!key || data.rows.length <= 8) return data;
  // 数据里本来就有「其他」这一类时并进去，不出现两个「其他」
  const isOther = (r: ChartData["rows"][number]) => String(r[data.x.key] ?? "") === other;
  const sorted = data.rows.filter((r) => !isOther(r)).sort((a, b) => (num(b[key]) ?? 0) - (num(a[key]) ?? 0));
  const rest = [...sorted.slice(7), ...data.rows.filter(isOther)].reduce((sum, r) => sum + (num(r[key]) ?? 0), 0);
  return { ...data, rows: [...sorted.slice(0, 7), { [data.x.key]: other, [key]: rest }] };
}

/** integer：纵轴刻度只取整数（次数、人数这类计数） */
export function Chart({ data: raw, title, integer = false }: { data: ChartData; title: string; integer?: boolean }) {
  const data = raw.kind === "donut" ? foldDonut(raw, t("chart::其他")) : raw;
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const visible = data.series.map((s, i) => ({ ...s, i })).filter((s) => !hidden.has(s.key));
  // 量级差 10 倍以上的系列分到右轴（复测 P1-4）：按可见系列算，关掉一个系列后轴跟着变
  const right = useMemo(() => rightAxisKeys(data.kind, data.rows, visible.map((s) => s.key)), [data.kind, data.rows, visible]);
  const legendItems = data.kind === "donut" ? data.rows.map((r, i) => ({ key: String(i), label: label(r[data.x.key], data.x.type), i })) : data.series.map((s, i) => ({ key: s.key, label: right?.has(s.key) ? t("{label} · 右轴", { label: s.label }) : s.label, i }));
  const showLegend = legendItems.length >= 2;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div ref={ref} className="relative w-full min-w-0" style={{ height: CHART_HEIGHT }}>
        {width > 0 &&
          (data.kind === "donut" ? (
            <Donut data={data} width={width} hidden={hidden} hover={hover} setHover={setHover} title={title} />
          ) : (
            <Cartesian data={data} width={width} visible={visible} right={right} hover={hover} setHover={setHover} title={title} integer={integer} />
          ))}
      </div>
      {showLegend && (
        <ul aria-label={t("图例")} className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
          {legendItems.map((s) => {
            const off = hidden.has(s.key);
            return (
              <li key={s.key} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={!off}
                  onClick={() =>
                    setHidden((h) => {
                      const n = new Set(h);
                      if (n.has(s.key)) n.delete(s.key);
                      else if (legendItems.length - n.size > 1) n.add(s.key);
                      return n;
                    })
                  }
                  className={cn("relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-xs px-1 text-caption outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", off ? "text-ink-4 line-through" : "text-ink-2")}
                >
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: off ? "var(--border-strong)" : seriesColor(s.i) }} />
                  <span className="break-words">{s.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function label(v: unknown, type: "category" | "time"): string {
  if (v === null || v === undefined) return "";
  return type === "time" ? formatDateText(String(v)) : String(v);
}

function Tooltip({ x, width, title, rows }: { x: number; width: number; title: string; rows: { label: string; value: string; color: string }[] }) {
  const w = 180;
  const left = Math.max(0, Math.min(width - w, x + 12 > width - w ? x - w - 12 : x + 12));
  return (
    <div role="tooltip" className="pointer-events-none absolute top-1 z-10 flex flex-col gap-0.5 rounded-md border border-border-soft bg-surface px-2.5 py-1.5 shadow-pop" style={{ left, width: w }}>
      <span className="truncate text-caption font-medium text-ink" title={title}>{title}</span>
      {rows.map((r) => (
        <span key={r.label} className="flex items-center gap-1.5 text-caption text-ink-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: r.color }} />
          <span className="min-w-0 flex-1 truncate" title={r.label}>{r.label}</span>
          <span className="tabular-nums text-ink">{r.value}</span>
        </span>
      ))}
    </div>
  );
}

export function Cartesian({
  data,
  width,
  visible,
  right,
  hover,
  setHover,
  title,
  integer = false,
}: {
  integer?: boolean;
  data: ChartData;
  width: number;
  visible: { key: string; label: string; unit?: string; i: number }[];
  /** 画在右轴上的系列（量级比其余的小 10 倍以上）；null = 只有一根纵轴 */
  right: Set<string> | null;
  hover: number | null;
  setHover: (i: number | null) => void;
  title: string;
}) {
  const rows = data.rows;
  const gaps = useCardGaps();
  const cellGaps = useCardCellGaps();
  /** 第 i 个点没给数：按格子（核对时认出的）或按横轴的值（出处里没取全的日子） */
  const gapAt = (i: number): GapKind | undefined => visible.map((s) => cellGaps[`data/rows/${i}/${s.key}`]).find(Boolean) ?? gaps.get(String(rows[i]?.[data.x.key] ?? ""));
  const stacked = data.kind === "stacked_bar";
  const { min, max } = useMemo(() => {
    let lo = 0;
    let hi = 0;
    for (const r of rows) {
      if (stacked) {
        let pos = 0;
        let neg = 0;
        for (const s of visible) {
          const v = num(r[s.key]) ?? 0;
          if (v >= 0) pos += v;
          else neg += v;
        }
        hi = Math.max(hi, pos);
        lo = Math.min(lo, neg);
      } else
        for (const s of visible) {
          const v = num(r[s.key]);
          if (v !== null) {
            hi = Math.max(hi, v);
            lo = Math.min(lo, v);
          }
        }
    }
    return { min: lo, max: hi };
  }, [rows, visible, stacked]);
  const leftSeries = right ? visible.filter((s) => !right.has(s.key)) : visible;
  const rightSeries = right ? visible.filter((s) => right.has(s.key)) : [];
  /** 每个系列的单位：自己写了用自己的，否则用图表的 */
  const unitOf = (s: { unit?: string }) => s.unit ?? data.unit;
  const leftExtent = right ? extentOf(rows, leftSeries.map((s) => s.key)) : { min, max };
  const ticks = niceTicks(leftExtent.min, leftExtent.max, 4, integer);
  const leftUnit = right && leftSeries[0] ? unitOf(leftSeries[0]) : data.unit;
  const tickLabels = ticks.map((v) => formatNumber(v, leftUnit, { compact: true }));
  const rightTicks = right ? (({ min: a, max: b }) => niceTicks(a, b, 4))(extentOf(rows, rightSeries.map((s) => s.key))) : null;
  const rightUnit = rightSeries[0] ? unitOf(rightSeries[0]) : undefined;
  const rightLabels = rightTicks ? rightTicks.map((v) => formatNumber(v, rightUnit, { compact: true })) : [];
  const left = Math.min(72, Math.max(28, Math.max(...tickLabels.map((l) => l.length)) * 7 + 8));
  const rightPad = rightTicks ? Math.min(72, Math.max(28, Math.max(...rightLabels.map((l) => l.length)) * 7 + 8)) : 8;
  const top = 8;
  const bottom = 24;
  const plotW = Math.max(10, width - left - rightPad);
  const plotH = CHART_HEIGHT - top - bottom;
  const y = linear(ticks[0], ticks.at(-1)!, top + plotH, top);
  const yRight = rightTicks ? linear(rightTicks[0], rightTicks.at(-1)!, top + plotH, top) : y;
  /** 这个系列用哪根轴的比例尺 */
  const yOf = (key: string) => (right?.has(key) ? yRight : y);
  const n = rows.length;
  const band = n ? plotW / n : plotW;
  const isBar = data.kind !== "line";
  const cx = (i: number) => left + (isBar ? band * i + band / 2 : n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  // 横轴标签：同一年的日期写「10/2」；按标签实际的长度隔几个标一个，不重叠
  const xLabels = axisLabels(rows.map((r) => r[data.x.key]), data.x.type);
  const every = labelEveryFor(xLabels, plotW);
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    if (!n) return;
    const box = (e.currentTarget.ownerSVGElement ?? e.currentTarget).getBoundingClientRect();
    const px = e.clientX - box.left - left;
    const i = isBar ? Math.floor(px / band) : Math.round(n <= 1 ? 0 : (px / plotW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  return (
    <>
      <svg width={width} height={CHART_HEIGHT} role="img" aria-label={title} className="block overflow-hidden">
        {ticks.map((v, k) => (
          <g key={k}>
            <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} style={{ stroke: v === 0 ? "var(--border-strong)" : "var(--divider)" }} strokeWidth={1} />
            <text x={left - 6} y={y(v)} dy="0.32em" textAnchor="end" className="fill-ink-3 text-micro tabular-nums">
              {tickLabels[k]}
            </text>
          </g>
        ))}
        {rightTicks?.map((v, k) => (
          <text key={`r${k}`} data-axis="right" x={left + plotW + 6} y={yRight(v)} dy="0.32em" textAnchor="start" className="fill-ink-3 text-micro tabular-nums">
            {rightLabels[k]}
          </text>
        ))}
        {rows.map((r, i) =>
          i % every === 0 ? (
            <text key={i} x={cx(i)} y={CHART_HEIGHT - 6} textAnchor={isBar ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="fill-ink-3 text-micro">
              {xLabels[i]}
            </text>
          ) : null,
        )}
        {rows.map((r, i) => {
          const g = gapAt(i);
          if (!g) return null;
          const w = isBar ? Math.max(2, band * 0.72) : Math.max(6, Math.min(16, n > 1 ? plotW / (n - 1) : 16));
          return (
            <rect key={`gap${i}`} data-chart-gap={g} x={cx(i) - w / 2} y={top} width={w} height={plotH} strokeDasharray="3 3" strokeWidth={1} style={{ fill: "var(--warn-surface)", stroke: "var(--warn-border)" }}>
              <title>{gapText(g)}</title>
            </rect>
          );
        })}
        {hover !== null && <rect x={isBar ? left + band * hover : cx(hover) - 0.5} y={top} width={isBar ? band : 1} height={plotH} style={{ fill: isBar ? "var(--hover)" : "var(--border-strong)" }} />}
        {data.kind === "line" &&
          visible.map((s) => {
            const ys = yOf(s.key);
            const pts = rows.map((r, i) => (num(r[s.key]) === null ? null : `${cx(i)},${ys(num(r[s.key])!)}`));
            const d = pts.reduce<string>((acc, p, i) => (p ? acc + (acc && pts[i - 1] ? "L" : "M") + p : acc), "");
            return (
              <g key={s.key}>
                <path d={d} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" style={{ stroke: seriesColor(s.i) }} />
                {n <= 2 && rows.map((r, i) => (num(r[s.key]) === null ? null : <circle key={i} cx={cx(i)} cy={ys(num(r[s.key])!)} r={4} style={{ fill: seriesColor(s.i) }} />))}
                {hover !== null && num(rows[hover]?.[s.key]) !== null && (
                  <circle cx={cx(hover)} cy={ys(num(rows[hover][s.key])!)} r={4.5} strokeWidth={2} style={{ fill: seriesColor(s.i), stroke: "var(--surface)" }} />
                )}
              </g>
            );
          })}
        {isBar &&
          rows.map((r, i) => {
            const inner = Math.max(1, band * 0.72);
            const x0 = left + band * i + (band - inner) / 2;
            if (stacked) {
              let pos = 0;
              let neg = 0;
              return (
                <g key={i}>
                  {visible.map((s) => {
                    const v = num(r[s.key]) ?? 0;
                    if (!v) return null;
                    const from = v >= 0 ? pos : neg;
                    const to = from + v;
                    if (v >= 0) pos = to;
                    else neg = to;
                    const top = visible.filter((x) => (num(r[x.key]) ?? 0) * Math.sign(v) > 0).at(-1)?.key === s.key;
                    // 堆叠段之间留 2px 表面色的缝；只有最外一段带圆角
                    const ya = y(from);
                    const yb = y(to) + (v >= 0 ? (top ? 0 : 1) : top ? 0 : -1);
                    return <path key={s.key} d={barPath(x0, ya + (from === 0 ? 0 : v >= 0 ? -1 : 1), yb, inner, top ? 4 : 0)} style={{ fill: seriesColor(s.i) }} />;
                  })}
                </g>
              );
            }
            const k = visible.length || 1;
            const w = Math.max(1, (inner - 2 * (k - 1)) / k);
            return (
              <g key={i}>
                {visible.map((s, j) => {
                  const v = num(r[s.key]);
                  return v === null ? null : <path key={s.key} d={barPath(x0 + j * (w + 2), yOf(s.key)(0), yOf(s.key)(v), w)} style={{ fill: seriesColor(s.i) }} />;
                })}
              </g>
            );
          })}
        <rect x={left} y={top} width={plotW} height={plotH} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {hover !== null && rows[hover] && (
        <Tooltip
          x={cx(hover)}
          width={width}
          title={label(rows[hover][data.x.key], data.x.type)}
          rows={visible.map((s) => {
            const g = num(rows[hover][s.key]) === null ? (cellGaps[`data/rows/${hover}/${s.key}`] ?? gapAt(hover)) : undefined;
            return { label: s.label, value: g ? gapText(g) : formatNumber(num(rows[hover][s.key]), unitOf(s)), color: seriesColor(s.i) };
          })}
        />
      )}
    </>
  );
}


function Donut({ data, width, hidden, hover, setHover, title }: { data: ChartData; width: number; hidden: Set<string>; hover: number | null; setHover: (i: number | null) => void; title: string }) {
  const key = data.series[0]?.key;
  const values = data.rows.map((r, i) => (hidden.has(String(i)) ? 0 : Math.max(0, num(r[key]) ?? 0)));
  const total = values.reduce((a, b) => a + b, 0);
  const r1 = Math.min(CHART_HEIGHT / 2 - 8, width / 2 - 8);
  const r0 = r1 * 0.62;
  const cx = width / 2;
  const cy = CHART_HEIGHT / 2;
  let a = 0;
  return (
    <>
      <svg width={width} height={CHART_HEIGHT} role="img" aria-label={title} className="block">
        {values.map((v, i) => {
          if (!v || !total) return null;
          const a0 = a;
          a += (v / total) * Math.PI * 2;
          return (
            <path
              key={i}
              d={arcPath(cx, cy, r0, r1 + (hover === i ? 3 : 0), a0, a)}
              strokeWidth={2}
              style={{ fill: seriesColor(i), stroke: "var(--surface)" }}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
            />
          );
        })}
        <text x={cx} y={cy} textAnchor="middle" dy="-0.2em" className="fill-ink text-heading font-semibold tabular-nums">
          {formatNumber(total, data.unit, { compact: true })}
        </text>
        <text x={cx} y={cy} textAnchor="middle" dy="1.3em" className="fill-ink-3 text-micro">
          {data.series[0]?.label}
        </text>
      </svg>
      {hover !== null && data.rows[hover] && (
        <Tooltip
          x={cx}
          width={width}
          title={label(data.rows[hover][data.x.key], data.x.type)}
          rows={[{ label: data.series[0]?.label ?? "", value: `${formatNumber(values[hover], data.unit)} · ${formatNumber(total ? values[hover] / total : 0, "percent")}`, color: seriesColor(hover) }]}
        />
      )}
    </>
  );
}
