import { useId, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { LOCKUP, SYMBOL_GEOMETRY as G, WORDMARK } from "./kumi-logo.generated";

/**
 * Kumi 的标志（docs/brand.md）。全产品唯一的品牌标记组件：
 * - KumiMark：只有标志（三个圆点 + 三段弧）。侧栏收起、窄屏顶栏、启动页这类小位置用它。
 * - KumiLogo：标志 + 字标「Kumi」（字标是 Newsreader 转成的轮廓，不依赖字体加载）。有空间的地方用它。
 * 颜色全部来自 tokens.css 的 --logo-* / --brand-ink（这里不写色值，design-lint 规则 1）；几何由 scripts/brand/gen-brand.mjs 生成。
 */
export type KumiMarkVariant = "color" | "mono" | "white" | "app-icon";
export type KumiLogoVariant = "color" | "mono" | "white";

const stop = (v: string): CSSProperties => ({ stopColor: `var(--${v})` });
const r2 = (v: number) => Math.round(v * 100) / 100;

function Gradient({
  id,
  from,
  to,
  coords,
  user,
}: {
  id: string;
  from: string;
  to: string;
  coords?: { x1: number; y1: number; x2: number; y2: number };
  user?: boolean;
}) {
  const c = coords ?? { x1: 0.35, y1: 0, x2: 0.65, y2: 1 };
  return (
    <linearGradient
      id={id}
      {...c}
      gradientUnits={user ? "userSpaceOnUse" : undefined}
    >
      <stop offset="0" style={stop(from)} />
      <stop offset="1" style={stop(to)} />
    </linearGradient>
  );
}

/** 240×240 坐标里的标志本体（含它用到的渐变） */
function SymbolArt({
  variant,
  uid,
}: {
  variant: "color" | "mono" | "white";
  uid: string;
}) {
  if (variant === "mono")
    return (
      <g>
        {G.dots.map((d, i) => (
          <circle key={i} cx={d.cx} cy={d.cy} r={d.r} fill="currentColor" />
        ))}
        {G.arcs.map((a, i) => (
          <path key={i} d={a.d} fill="currentColor" />
        ))}
      </g>
    );
  const w = variant === "white";
  const id = (s: string) => `${uid}-${s}`;
  return (
    <g>
      <defs>
        <Gradient
          id={id("d")}
          from={w ? "logo-white-dot-from" : "logo-dot-from"}
          to={w ? "logo-white-dot-to" : "logo-dot-to"}
        />
        <Gradient
          id={id("dl")}
          from={w ? "logo-white-dot-light-from" : "logo-dot-light-from"}
          to={w ? "logo-white-dot-light-to" : "logo-dot-light-to"}
        />
        {G.arcs.map((a, i) => (
          <Gradient
            key={i}
            id={id(`a${i}`)}
            user
            from={w ? "logo-white-arc-from" : `logo-arc-${i + 1}-from`}
            to={w ? "logo-white-arc-to" : `logo-arc-${i + 1}-to`}
            coords={w ? { x1: 0, y1: 0, x2: 0, y2: 240 } : a.grad}
          />
        ))}
      </defs>
      {/* 第二个圆点（右下）是浅色的那个 */}
      {G.dots.map((d, i) => (
        <circle
          key={i}
          cx={d.cx}
          cy={d.cy}
          r={d.r}
          fill={`url(#${id(i === 1 ? "dl" : "d")})`}
        />
      ))}
      {G.arcs.map((a, i) => (
        <path key={i} d={a.d} fill={`url(#${id(`a${i}`)})`} />
      ))}
    </g>
  );
}

/** 名字：给了 title 就是有名字的图片，不给就是装饰（旁边已有文字时） */
const a11y = (title?: string) =>
  title ? { role: "img", "aria-label": title } : { "aria-hidden": true };

/** 只有标志。size 是边长（px），标志在正方形里居中、等比 */
export function KumiMark({
  size = 22,
  variant = "color",
  title,
  className,
}: {
  size?: number;
  variant?: KumiMarkVariant;
  title?: string;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const icon = variant === "app-icon";
  // 应用图标：圆角方块（边长 × 22.5%，iOS 比例）里放 64% 大小的浅色标志
  const k = 0.64;
  return (
    <svg
      viewBox="0 0 240 240"
      width={size}
      height={size}
      fill="none"
      focusable="false"
      className={cn("shrink-0", className)}
      {...a11y(title)}
    >
      {icon ? (
        <>
          <defs>
            <Gradient
              id={`${uid}-tile`}
              from="logo-tile-from"
              to="logo-tile-to"
              coords={{ x1: 0, y1: 0, x2: 1, y2: 1 }}
            />
          </defs>
          <rect width="240" height="240" rx="54" fill={`url(#${uid}-tile)`} />
          <g
            transform={`translate(${r2((240 - 240 * k) / 2)} ${r2((240 - 240 * k) / 2)}) scale(${k})`}
          >
            <SymbolArt variant="white" uid={uid} />
          </g>
        </>
      ) : (
        <SymbolArt variant={variant} uid={uid} />
      )}
    </svg>
  );
}

/** 横版 / 竖版的 viewBox 与各部分的位置（与 scripts/brand/gen-brand.mjs 的 logo.svg、logo-mono.svg 同一套比例） */
function lockup(layout: "horizontal" | "stacked") {
  const H = G.inkHeight;
  const [bx0, , bx1, by1] = WORDMARK.bbox;
  const { capRatio, gapRatio } = LOCKUP[layout];
  const kH = capRatio * H;
  const s = kH / WORDMARK.kHeight;
  const wordW = (bx1 - bx0) * s;
  if (layout === "horizontal") {
    const x = G.inkWidth + gapRatio * H;
    return {
      w: x + wordW,
      h: 240,
      symbolX: -(240 - G.inkWidth) / 2,
      word: { x: x - bx0 * s, y: 120 + kH / 2, s },
    };
  }
  const W = Math.max(wordW, G.inkWidth);
  const baseline = 240 + gapRatio * H + kH;
  return {
    w: W,
    h: baseline + by1 * s,
    symbolX: (W - 240) / 2,
    word: { x: (W - wordW) / 2 - bx0 * s, y: baseline, s },
  };
}

/** 标志 + 字标。height 是整体高度（px），宽按比例算，不会被拉伸 */
export function KumiLogo({
  height = 22,
  variant = "color",
  layout = "horizontal",
  title = "Kumi",
  className,
}: {
  height?: number;
  variant?: KumiLogoVariant;
  layout?: "horizontal" | "stacked";
  /** 读屏念的名字；传空串表示装饰（旁边已有「Kumi」文字） */
  title?: string;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const L = lockup(layout);
  const vw = r2(L.w);
  const vh = r2(L.h);
  const fill =
    variant === "color"
      ? "var(--brand-ink)"
      : variant === "white"
        ? "var(--logo-white-dot-from)"
        : "currentColor";
  return (
    <svg
      viewBox={`0 0 ${vw} ${vh}`}
      width={r2((height * vw) / vh)}
      height={height}
      fill="none"
      focusable="false"
      className={cn("shrink-0", className)}
      {...a11y(title || undefined)}
    >
      <g transform={`translate(${r2(L.symbolX)} 0)`}>
        <SymbolArt variant={variant} uid={uid} />
      </g>
      <path
        transform={`translate(${r2(L.word.x)} ${r2(L.word.y)}) scale(${r2(L.word.s * 1e5) / 1e5})`}
        fill={fill}
        d={WORDMARK.d}
      />
    </svg>
  );
}
