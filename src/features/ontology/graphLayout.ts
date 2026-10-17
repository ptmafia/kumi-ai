/**
 * 图的通用小工具（关系图 mapModel.ts、数据视图用；纯函数，node 测试直接加载）：估算文字宽度、按宽度截断、连线标签的底框、矩形重叠、
 * 缩放到容器（有下限）、以指针为中心缩放。
 */
import { graphemes } from "../../../shared/text/segment.ts";
import { WIDE } from "../../../shared/text/script.ts";

/** 估算文字宽度（px，界面字号 13）：按字素量（泰文、越南文的组合符号不另占宽度，审计第 155 行）；东亚宽字与 emoji 按全宽，其余按半宽 */
export function textWidth(s: string): number {
  let w = 0;
  for (const g of graphemes(s)) w += WIDE.test(g) ? 13 : 7.2;
  return Math.ceil(w);
}

/**
 * 边的文字标签的底框（和画布同色）：画在所有连线之上，连线从框后面穿过，文字不会被压住。
 * 标签字号是 micro（11px，按 textWidth 的 13px 估算等比缩小），框在标签点正上方（文字在曲线上方一点），左右各留 4px。
 */
export function edgeLabelBox(text: string, labelX: number, labelY: number): { x: number; y: number; w: number; h: number; cy: number } {
  const w = Math.ceil((textWidth(text) * 11) / 13) + 8;
  const h = 16;
  const y = labelY - h;
  return { x: Math.round(labelX - w / 2), y, w, h, cy: y + h / 2 };
}

/** 两个节点矩形是否重叠（测试与自查用） */
type Box = { x: number; y: number; w: number; h: number };
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 把整张图缩放到容器里（不放大超过 1）。minScale：缩到这里就不再缩小（字太小读不了），放不下的部分靠平移看；
 * 这时放不下的那个方向从左上角开始（第一组、第一行先看到）。
 */
export function fitView(layout: { width: number; height: number }, box: { width: number; height: number }, minScale = 0): { scale: number; x: number; y: number } {
  if (!layout.width || !layout.height || !box.width || !box.height) return { scale: 1, x: 0, y: 0 };
  const scale = Math.max(minScale, Math.min(1, box.width / layout.width, box.height / layout.height));
  const free = (room: number, size: number) => (size * scale > room ? 0 : Math.round((room - size * scale) / 2));
  return { scale, x: free(box.width, layout.width), y: free(box.height, layout.height) };
}

/**
 * 适应宽度（关系图打开时用，M1-14）：按宽度缩放（不放大超过 1、不小于 minScale），放得下时水平居中；
 * 给了 maxHeight（画布最高能多高）时也不超过它——容器按缩放后的图高调整，整张图一眼看全；到了下限还放不下的才拖着看。
 */
export function fitWidth(layout: { width: number; height: number }, boxWidth: number, minScale = 0, maxHeight = Infinity): { scale: number; x: number } {
  if (!layout.width || !boxWidth) return { scale: 1, x: 0 };
  const scale = Math.max(minScale, Math.min(1, boxWidth / layout.width, layout.height ? maxHeight / layout.height : 1));
  return { scale, x: layout.width * scale > boxWidth ? 0 : Math.round((boxWidth - layout.width * scale) / 2) };
}

/**
 * SVG 文字没有省略号：按估算宽度截断（size 是字号，按 13px 的估算等比换算），全文放进 <title>。
 */
export function clipText(s: string, width: number, size = 13): string {
  const w = (x: string) => (textWidth(x) * size) / 13;
  if (w(s) <= width) return s;
  let out = "";
  for (const ch of graphemes(s)) {
    if (w(out + ch + "…") > width) break;
    out += ch;
  }
  return out + "…";
}

/** 缩小的下限：再小字就读不清了 */
export const MIN_ZOOM = 0.6;

/** 以 (cx, cy) 为中心缩放，限制在 MIN_ZOOM–2.5 */
export function zoomAt(view: { scale: number; x: number; y: number }, factor: number, cx: number, cy: number): { scale: number; x: number; y: number } {
  const scale = Math.max(MIN_ZOOM, Math.min(2.5, view.scale * factor));
  const k = scale / view.scale;
  return {
    scale,
    x: Math.round(cx - (cx - view.x) * k),
    y: Math.round(cy - (cy - view.y) * k),
  };
}
