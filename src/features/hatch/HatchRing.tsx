/**
 * 孵化的环（2026-10-26 孵化闭环，docs/superpowers/specs/2026-10-26-r-design.md）：四段弧围着名字的首字，12 点起顺时针
 * 界面（12→3）、连接（3→6）、本体（6→9）、规则（9→12）。lit 实线 / sample 点线（示例，不算进度）/ skipped 虚线细线（先跳过了）/
 * waiting 灰色细轨；四样都是真的画成整圆（合上的环，也是诞生记录标题、会话标签上的记号）。
 * closing：合上那一刻的 1.2 秒动画（src/styles/base.css 的 hatch-ring-*）：补上最后一段 → 光绕一圈 → 合拢 → 定格；减少动态效果时直接是结果。
 * 环与动画对读屏隐藏（文字在旁边）。
 */
import { HATCH_CELLS, type HatchCell } from "../../../shared/hatch.ts";
import { cn } from "@/lib/utils";
import { KumiMark } from "@/components/brand/KumiLogo";
import { ringGlyph, type RingState } from "./model";

const C = 16;
const R = 14;
/** 段与段之间的缝（度） */
const GAP = 14;

const point = (deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return `${(C + R * Math.cos(a)).toFixed(3)} ${(C + R * Math.sin(a)).toFixed(3)}`;
};
/** 第 i 段（0 = 界面，12 点起顺时针）的弧 */
export const arcPath = (i: number) => `M ${point(i * 90 + GAP / 2)} A ${R} ${R} 0 0 1 ${point((i + 1) * 90 - GAP / 2)}`;

/** 每种状态的线：颜色、粗细、线型（点线 = 圆头 + 极短的实段） */
const STROKE: Record<RingState, { cls: string; width: number; dash?: string }> = {
  lit: { cls: "stroke-accent-ink", width: 2.5 },
  sample: { cls: "stroke-accent-ink", width: 2.5, dash: "0.01 4" },
  skipped: { cls: "stroke-ink-3", width: 1.25, dash: "2.5 2.5" },
  waiting: { cls: "stroke-ink-4/40", width: 1.5 },
};

export function HatchRing({
  name,
  states,
  closed,
  closing = false,
  drawCell = "rule",
  hot = null,
  size = 30,
  className,
}: {
  name: string;
  states: Record<HatchCell, RingState>;
  /** 四样都是真的：画成整圆 */
  closed: boolean;
  /** 正在播合上的动画（1.2 秒） */
  closing?: boolean;
  /** 合上时补上的那一段（最后长出来的；不知道时是规则，缺口正好在 12 点） */
  drawCell?: HatchCell;
  /** 悬停卡里正指着的那一格：这一段加粗 */
  hot?: HatchCell | null;
  size?: number;
  className?: string;
}) {
  const glyph = ringGlyph(name);
  // 环心的字按环的坐标单位（环宽 32）给字号，换算到实际像素
  const fontPx = glyph ? (glyph.size * size) / 32 : 0;
  return (
    <span aria-hidden data-hatch-ring data-closed={closed ? "" : undefined} data-closing={closing ? "" : undefined} className={cn("relative inline-flex shrink-0 items-center justify-center", className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 32 32" width={size} height={size} className="hatch-ring absolute inset-0 overflow-visible" fill="none">
        {(!closed || closing) && (
          <g className="hatch-ring-segs">
            {HATCH_CELLS.map((c, i) => {
              const st = STROKE[states[c]];
              const draw = closing && c === drawCell;
              return (
                <path
                  key={c}
                  data-ring-cell={c}
                  data-state={states[c]}
                  d={arcPath(i)}
                  className={cn(st.cls, draw && "hatch-ring-draw")}
                  strokeWidth={hot === c ? st.width + 1 : st.width}
                  strokeLinecap="round"
                  strokeDasharray={draw ? "100" : st.dash}
                  pathLength={draw ? 100 : undefined}
                />
              );
            })}
          </g>
        )}
        {closed && (
          <>
            <circle data-ring-closed cx={C} cy={C} r={R} className="hatch-ring-full stroke-accent-ink" strokeWidth={2.5} />
            {closing && <circle cx={C} cy={C} r={R} className="hatch-ring-light stroke-accent-ink" strokeWidth={6} strokeLinecap="round" pathLength={100} strokeDasharray="14 86" />}
          </>
        )}
      </svg>
      {glyph ? (
        <span data-ring-glyph className="relative font-sans leading-none font-semibold text-ink" style={{ fontSize: fontPx }}>
          {glyph.text}
        </span>
      ) : (
        <span data-ring-logo className="relative inline-flex">
          <KumiMark size={Math.round(size * 0.5)} />
        </span>
      )}
    </span>
  );
}

/** 诞生记录里每一项前面的小图标：只画这一格的那一段（其余三段是浅色细轨），和侧栏的环是同一个记号 */
export function HatchSegmentIcon({ cell, state = "lit", size = 14 }: { cell: HatchCell; state?: RingState; size?: number }) {
  const i = HATCH_CELLS.indexOf(cell);
  const st = STROKE[state];
  return (
    <svg aria-hidden data-segment-icon={cell} viewBox="0 0 32 32" width={size} height={size} fill="none" className="shrink-0">
      {HATCH_CELLS.map((c, j) => (
        <path key={c} d={arcPath(j)} className={j === i ? st.cls : "stroke-ink-4/30"} strokeWidth={j === i ? 4 : 2.5} strokeLinecap="round" strokeDasharray={j === i ? st.dash : undefined} />
      ))}
    </svg>
  );
}

/**
 * 会话列表里「开始使用 Kumi」的小标签：「孵化中」/ 合上的小环 +「已孵化」（hatchListTag）。compact：会话名放不下时只留记号
 * （孵化中是没合上的小环），文字放进悬停提示与读屏——会话名优先，不被标签挤成省略号。
 */
export function HatchTag({ tag, className, compact = false }: { tag: { text: string; closed: boolean }; className?: string; compact?: boolean }) {
  return (
    <span data-session-hatch data-compact={compact ? "" : undefined} title={compact ? tag.text : undefined} className={cn("inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 text-micro leading-4 text-ink-3", compact ? "px-1 py-[3px]" : "px-1.5", className)}>
      {tag.closed ? (
        <svg aria-hidden viewBox="0 0 32 32" width={10} height={10} fill="none" className="shrink-0">
          <circle cx={C} cy={C} r={R - 1} className="stroke-accent-ink" strokeWidth={6} />
          <circle cx={C} cy={C} r={5.5} className="fill-accent-ink" />
        </svg>
      ) : (
        compact && (
          <svg aria-hidden viewBox="0 0 32 32" width={10} height={10} fill="none" className="shrink-0">
            <path d={`M ${point(0)} A ${R} ${R} 0 1 1 ${point(-80)}`} className="stroke-ink-3" strokeWidth={5} strokeLinecap="round" />
          </svg>
        )
      )}
      <span className={compact ? "sr-only" : undefined}>{tag.text}</span>
    </span>
  );
}
