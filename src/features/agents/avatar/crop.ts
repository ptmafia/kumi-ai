// 头像裁剪的几何（纯函数，tests/agent-avatar-picker.test.ts）：方形取景框 box（CSS 像素），图片按「铺满」的比例 × 缩放 zoom 显示，
// offset 是图片左上角相对取景框的位置（≤ 0）。图片必须始终盖满取景框，所以 offset 被夹在 [box − 显示尺寸, 0]。

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 4;
export type Crop = { zoom: number; x: number; y: number };
export type Size = { width: number; height: number };

/** 铺满取景框的比例：短边对齐 */
export const coverScale = (img: Size, box: number): number => box / Math.min(img.width, img.height);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 把位置夹回「盖满取景框」的范围 */
export function clampCrop(c: Crop, img: Size, box: number): Crop {
  const zoom = clamp(c.zoom, ZOOM_MIN, ZOOM_MAX);
  const s = coverScale(img, box) * zoom;
  return { zoom, x: clamp(c.x, box - img.width * s, 0), y: clamp(c.y, box - img.height * s, 0) };
}

/** 初始：铺满、居中 */
export function centerCrop(img: Size, box: number): Crop {
  const s = coverScale(img, box);
  return clampCrop({ zoom: 1, x: (box - img.width * s) / 2, y: (box - img.height * s) / 2 }, img, box);
}

/** 改缩放时以取景框中心为基准（中心看到的那一点不动） */
export function zoomTo(c: Crop, zoom: number, img: Size, box: number): Crop {
  const z = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
  const ratio = z / c.zoom;
  const mid = box / 2;
  return clampCrop({ zoom: z, x: mid - (mid - c.x) * ratio, y: mid - (mid - c.y) * ratio }, img, box);
}

/** 拖动 */
export const moveCrop = (c: Crop, dx: number, dy: number, img: Size, box: number): Crop => clampCrop({ ...c, x: c.x + dx, y: c.y + dy }, img, box);

/** 取景框对应原图里的哪一块（画到 canvas 用）：正方形 */
export function sourceRect(c: Crop, img: Size, box: number): { sx: number; sy: number; size: number } {
  const s = coverScale(img, box) * c.zoom;
  return { sx: -c.x / s + 0, sy: -c.y / s + 0, size: box / s };
}
