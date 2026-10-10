/**
 * 提示（sonner toast）放在哪（计划 M1-12 第 2 项，docs/ui-patterns.md「提示」）：
 * 平时在右下角，抬高 72px 避开页面与抽屉的底栏；打开了对话框 / 抽屉时不能挡住里面的按钮——
 *   1. 宽屏先看对话框 / 抽屉两边的空白（遮罩上）放不放得下（宽度可以收窄到 260px）：放得下就放那边，完全不挡；
 *   2. 放不下时在右侧（再左侧）一列里找按钮之间的空档，离默认位置最近的那个；
 *   3. 窄屏（≤ 600px，sonner 让提示占满宽度）只找上下的空档；
 *   4. 都没有空档时退回默认位置。
 * soft：最好也别挡的东西（表单标签、小节标题、正在输入的那一格）：先连它们一起避开找空档，找不到再只避开按钮（计划 M1-13，
 *   窄屏上提示曾经盖住正在填的那一项的标签）。
 * 纯函数，只吃几何（视口、提示高度、层与按钮的矩形），由 src/components/ui/sonner.tsx 量好传进来。
 */
export type Box = { left: number; top: number; right: number; bottom: number };
export type ToastPlacement = { position: "bottom-right" | "bottom-left"; offset: { bottom: number; right: number; left: number }; mobileOffset: { bottom: number; right: number; left: number }; width: number };

/** sonner 的默认宽度与窄屏断点 */
export const TOAST_WIDTH = 356;
export const TOAST_MOBILE_MAX = 600;
const SIDE = 24;
const MOBILE_SIDE = 16;
const BOTTOM = 72;
const MOBILE_BOTTOM = 16;
const MIN_WIDTH = 260;
/** 提示与按钮、层边缘之间至少留这么多 */
const GAP = 8;

export const TOAST_DEFAULT: ToastPlacement = {
  position: "bottom-right",
  offset: { bottom: BOTTOM, right: SIDE, left: SIDE },
  mobileOffset: { bottom: MOBILE_BOTTOM, right: MOBILE_SIDE, left: MOBILE_SIDE },
  width: TOAST_WIDTH,
};

type View = { vw: number; vh: number; height: number };

/** 这个位置上提示（含叠起来的几条）占的矩形 */
export function toastBox(p: ToastPlacement, v: View): Box {
  if (v.vw <= TOAST_MOBILE_MAX) return { left: p.mobileOffset.left, right: v.vw - p.mobileOffset.right, bottom: v.vh - p.mobileOffset.bottom, top: v.vh - p.mobileOffset.bottom - v.height };
  const bottom = v.vh - p.offset.bottom;
  return p.position === "bottom-left"
    ? { left: p.offset.left, right: p.offset.left + p.width, bottom, top: bottom - v.height }
    : { left: v.vw - p.offset.right - p.width, right: v.vw - p.offset.right, bottom, top: bottom - v.height };
}

/** 一列（横向范围 [x0, x1]）里离 preferBottom 最近、放得下 h 高的提示底边；没有返回 null */
function findSlot(x0: number, x1: number, h: number, vh: number, preferBottom: number, controls: Box[]): number | null {
  const blocked = controls
    .filter((c) => c.left < x1 + GAP && x0 - GAP < c.right)
    .map((c) => [c.top - GAP, c.bottom + GAP] as const)
    .sort((a, b) => a[0] - b[0]);
  const free: [number, number][] = [];
  let y = GAP;
  for (const [a, b] of blocked) {
    if (a > y) free.push([y, a]);
    y = Math.max(y, b);
  }
  if (vh - GAP > y) free.push([y, vh - GAP]);
  let best: number | null = null;
  for (const [a, b] of free) {
    if (b - a < h) continue;
    const bottom = Math.min(b, Math.max(a + h, preferBottom));
    if (best === null || Math.abs(bottom - preferBottom) < Math.abs(best - preferBottom)) best = bottom;
  }
  return best;
}

export function placeToasts(o: View & { layers: Box[]; controls: Box[]; soft?: Box[] }): ToastPlacement {
  if (o.soft?.length) {
    const strict = placeHard({ ...o, controls: [...o.controls, ...o.soft] });
    if (strict) return strict;
  }
  return placeHard(o) ?? TOAST_DEFAULT;
}

/** 按 controls 找位置；找不到空档返回 null（层两边的空白总是放得下就用） */
function placeHard(o: View & { layers: Box[]; controls: Box[] }): ToastPlacement | null {
  const { vw, vh, height: h, layers, controls } = o;
  if (!layers.length) return TOAST_DEFAULT;
  if (vw <= TOAST_MOBILE_MAX) {
    const bottom = findSlot(MOBILE_SIDE, vw - MOBILE_SIDE, h, vh, vh - MOBILE_BOTTOM, controls);
    return bottom === null ? null : { ...TOAST_DEFAULT, mobileOffset: { ...TOAST_DEFAULT.mobileOffset, bottom: Math.round(vh - bottom) } };
  }
  // 1. 层两边的空白
  const left = Math.min(...layers.map((l) => l.left));
  const right = Math.max(...layers.map((l) => l.right));
  for (const side of ["right", "left"] as const) {
    const free = side === "right" ? vw - right : left;
    const width = Math.min(TOAST_WIDTH, Math.floor(free - SIDE - GAP * 1.5));
    if (width >= MIN_WIDTH) return { ...TOAST_DEFAULT, position: side === "right" ? "bottom-right" : "bottom-left", width };
  }
  // 2. 右侧 / 左侧一列里按钮之间的空档
  const prefer = vh - BOTTOM;
  const r = findSlot(vw - SIDE - TOAST_WIDTH, vw - SIDE, h, vh, prefer, controls);
  const l = findSlot(SIDE, SIDE + TOAST_WIDTH, h, vh, prefer, controls);
  if (r === null && l === null) return null;
  const useLeft = r === null || (l !== null && Math.abs(l - prefer) < Math.abs(r - prefer));
  const bottom = Math.round(vh - (useLeft ? l! : r!));
  return { ...TOAST_DEFAULT, position: useLeft ? "bottom-left" : "bottom-right", offset: { ...TOAST_DEFAULT.offset, bottom } };
}

/** sonner 的默认时长 */
export const TOAST_DURATION = 4000;
/** 到点后再等这么久才兜底收掉（正常情况下 sonner 自己先收） */
const OVERDUE_SLACK = 1000;

/**
 * 该收掉的提示（M1-14）：提示换位置（右下 ↔ 左下）时 sonner 按位置重新挂载，计时从头算，打开 / 关闭抽屉、窗口变化几次
 * 提示就一直留着压住页面。这里按第一次看到的时间兜底：超过它的时长 + 1 秒还在就收。鼠标指着提示时不收；无限时长、加载中的不收。
 * seen 记第一次看到的时间（调用方持有），已经不在的会被删掉。
 */
export function overdueToasts(list: { id: string | number; duration?: number; type?: string }[], seen: Map<string | number, number>, now: number, hovered: boolean): (string | number)[] {
  const ids = new Set(list.map((x) => x.id));
  for (const id of [...seen.keys()]) if (!ids.has(id)) seen.delete(id);
  const out: (string | number)[] = [];
  for (const x of list) {
    if (!seen.has(x.id)) seen.set(x.id, now);
    const d = x.duration ?? TOAST_DURATION;
    if (x.type === "loading" || !Number.isFinite(d) || hovered) continue;
    if (now - seen.get(x.id)! > d + OVERDUE_SLACK) out.push(x.id);
  }
  return out;
}
