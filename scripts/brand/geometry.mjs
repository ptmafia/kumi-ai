// Kumi 标志的几何（docs/brand.md「标志的构成」）。数值是对品牌图（docs/brand/brand-sheet.png）逐像素拟合出来的：
// 三个圆点等距排在一个圆上（互成 120°），三段弧是「外缘同心圆 − 偏心内圆」围出的月牙，
// 每段从一个圆点出发、粗端贴着它，顺时针收细到下一个圆点前；圆点与弧之间留一圈等宽的空隙。
// 拟合：在品牌图 ICON / SYMBOL 一格上，模型栅格化后与原图色块的 IoU 0.895（边缘 1–2px 的差来自原图本身不完全对称）。
// 单位是原图像素；输出时整体缩放、平移到 viewBox 里。

export const SYMBOL = {
  /** 顶上那个圆点的方向（度，屏幕坐标：0 = 向右，顺时针为正）；-90 是正上方，原图略向右偏 8° */
  rotation: -82.2,
  /** 圆点所在圆的半径 */
  dotOrbit: 93.75,
  /** 圆点半径 */
  dotRadius: 39.2,
  /** 圆点与弧之间的空隙 */
  gap: 9.75,
  /** 弧的外缘半径（与三点共圆心） */
  outerRadius: 114.9,
  /** 弧的内缘：一个偏心圆，圆心朝下一个圆点方向偏 innerOffset，半径 innerRadius */
  innerOffset: 37.2,
  innerAngle: 120,
  innerRadius: 73.2,
};

const rad = (d) => (d * Math.PI) / 180;
const pt = (cx, cy, r, deg) => [
  cx + r * Math.cos(rad(deg)),
  cy + r * Math.sin(rad(deg)),
];
const angleOf = ([x, y]) => (Math.atan2(y, x) * 180) / Math.PI;
const norm = (d) => ((d % 360) + 360) % 360;

/** 两圆交点 */
function intersect([x0, y0, r0], [x1, y1, r1]) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.hypot(dx, dy);
  const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r0 * r0 - a * a));
  const mx = x0 + (a * dx) / d;
  const my = y0 + (a * dy) / d;
  return [
    [mx + (h * dy) / d, my - (h * dx) / d],
    [mx - (h * dy) / d, my + (h * dx) / d],
  ];
}

/**
 * 圆 c 上从 a 到 b 的一段弧，取「中点更靠近 ref」的那一段。返回 SVG A 命令的参数与弧上采样点（算外框用）。
 * SVG 的 sweep=1 在 y 向下的坐标里是顺时针。
 */
function arcTo([cx, cy, r], a, b, ref) {
  const a0 = angleOf([a[0] - cx, a[1] - cy]);
  const b0 = angleOf([b[0] - cx, b[1] - cy]);
  const cw = norm(b0 - a0); // 顺时针走过的角度
  const mid = (span, dir) => pt(cx, cy, r, a0 + (dir * span) / 2);
  const dist = (p) => Math.hypot(p[0] - ref[0], p[1] - ref[1]);
  const useCw = dist(mid(cw, 1)) <= dist(mid(360 - cw, -1));
  const span = useCw ? cw : 360 - cw;
  const dir = useCw ? 1 : -1;
  const samples = Array.from({ length: 17 }, (_, i) =>
    pt(cx, cy, r, a0 + (dir * span * i) / 16),
  );
  return { r, large: span > 180 ? 1 : 0, sweep: useCw ? 1 : 0, to: b, samples };
}

/** 以圆心为原点的原始几何：圆点、三段弧（每段一组 SVG 命令）、每段弧的渐变端点 */
export function buildSymbol(g = SYMBOL) {
  const dots = [0, 1, 2].map((k) => {
    const [x, y] = pt(0, 0, g.dotOrbit, g.rotation + 120 * k);
    return { cx: x, cy: y, r: g.dotRadius };
  });
  const gapCircle = (k) => [
    dots[k % 3].cx,
    dots[k % 3].cy,
    g.dotRadius + g.gap,
  ];
  const outer = [0, 0, g.outerRadius];
  const arcs = [0, 1, 2].map((k) => {
    const t0 = g.rotation + 120 * k;
    const t1 = t0 + 120;
    const inner = [
      ...pt(0, 0, g.innerOffset, t0 + g.innerAngle),
      g.innerRadius,
    ];
    const inSector = (p) => norm(angleOf(p) - t0) < 120;
    const pick = (pts, side) =>
      pts
        .filter(inSector)
        .sort(
          (p, q) => side * (norm(angleOf(p) - t0) - norm(angleOf(q) - t0)),
        )[0];
    const p1 = pick(intersect(outer, gapCircle(k)), 1); // 外缘与出发圆点空隙圈的交点（扇区里靠前的那个）
    const p2 = pick(intersect(outer, gapCircle(k + 1)), -1); // 外缘与下一个圆点空隙圈的交点
    const p3 = pick(intersect(inner, gapCircle(k + 1)), -1);
    const p4 = pick(intersect(inner, gapCircle(k)), 1);
    const body = pt(0, 0, (g.outerRadius + g.innerRadius) / 2, t0 + 60); // 弧身中段，用来挑弧的方向
    const segs = [
      arcTo(outer, p1, p2, pt(0, 0, g.outerRadius, t0 + 60)),
      arcTo(gapCircle(k + 1), p2, p3, body),
      arcTo(inner, p3, p4, pt(0, 0, g.outerRadius, t0 + 60)),
      arcTo(gapCircle(k), p4, p1, body),
    ];
    // 渐变沿弧走：从粗端（出发圆点之后）到细端
    const grad = [pt(0, 0, 95, t0 + 30), pt(0, 0, 95, t0 + 92)];
    return { start: p1, segs, grad };
  });
  return { dots, arcs };
}

/** 外框（含圆点与弧上的采样点） */
export function bounds({ dots, arcs }) {
  const xs = [];
  const ys = [];
  for (const d of dots)
    (xs.push(d.cx - d.r, d.cx + d.r), ys.push(d.cy - d.r, d.cy + d.r));
  for (const a of arcs)
    for (const s of a.segs)
      for (const [x, y] of s.samples) (xs.push(x), ys.push(y));
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

const f = (v) => String(Math.round(v * 100) / 100);

/**
 * 放进 size×size 的正方形里（外框居中，长边留 pad）。返回圆点、弧的 path 与渐变端点（都已换算到 viewBox 坐标）。
 */
export function placeSymbol(size = 240, pad = 0, g = SYMBOL) {
  const raw = buildSymbol(g);
  const b = bounds(raw);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const s = (size - 2 * pad) / Math.max(w, h);
  const ox = (size - w * s) / 2 - b.minX * s;
  const oy = (size - h * s) / 2 - b.minY * s;
  const X = (x) => f(x * s + ox);
  const Y = (y) => f(y * s + oy);
  const dots = raw.dots.map((d) => ({
    cx: X(d.cx),
    cy: Y(d.cy),
    r: f(d.r * s),
  }));
  const arcs = raw.arcs.map((a) => ({
    d:
      `M${X(a.start[0])} ${Y(a.start[1])}` +
      a.segs
        .map(
          (sg) =>
            `A${f(sg.r * s)} ${f(sg.r * s)} 0 ${sg.large} ${sg.sweep} ${X(sg.to[0])} ${Y(sg.to[1])}`,
        )
        .join("") +
      "Z",
    grad: {
      x1: X(a.grad[0][0]),
      y1: Y(a.grad[0][1]),
      x2: X(a.grad[1][0]),
      y2: Y(a.grad[1][1]),
    },
  }));
  return { size, dots, arcs, scale: s, inkWidth: w * s, inkHeight: h * s };
}
