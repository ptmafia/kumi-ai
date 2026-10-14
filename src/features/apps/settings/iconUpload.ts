/**
 * 上传应用图标前在浏览器里处理（docs/APPS.md「应用设置 → 图标」）：只接 PNG / JPEG / WebP / GIF 等位图（不接 SVG），
 * 居中裁成正方形、重绘成 256×256（WebP，浏览器不支持时 PNG），超过服务端上限就降质量、缩小再试。
 * 重绘本身去掉了原图的元数据与附加内容；服务端还会按文件头再查一遍并去掉元数据块（server/engine/apps/icon-image.ts）。
 */
import { APP_ICON_SOURCE_MAX_BYTES, APP_ICON_UPLOAD_MAX_BYTES } from "../../../../shared/app-icon-custom.ts";
import { t } from "@/lib/i18n";

export const ICON_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

/** 选的文件能不能用（类型、大小）：不能用时返回原因 */
export function iconFileProblem(f: Pick<File, "type" | "size" | "name">): string | null {
  if (/svg/i.test(f.type) || /\.svg$/i.test(f.name)) return t("不支持 SVG 图片（它可以带脚本），请换成 PNG、JPEG 或 WebP");
  if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return t("只支持 PNG、JPEG、WebP 图片");
  if (f.size > APP_ICON_SOURCE_MAX_BYTES) return t("图片太大了，请选 10 MB 以内的");
  return null;
}

const toBlob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q));
const toDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

/** 文件 → 可以直接交给 PATCH /apps/:ref/settings 的 data URL */
export async function iconFromFile(file: File): Promise<string> {
  const problem = iconFileProblem(file);
  if (problem) throw new Error(problem);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(t("这张图片打不开，可能已损坏"));
  }
  if (bitmap.width < 16 || bitmap.height < 16) throw new Error(t("图片太小了，至少要 {min}×{min} 像素", { min: 16 }));
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  for (const size of [256, 192, 128]) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const g = canvas.getContext("2d");
    if (!g) break;
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
    for (const q of [0.88, 0.75, 0.6]) {
      const blob = (await toBlob(canvas, "image/webp", q)) ?? (await toBlob(canvas, "image/png", 1));
      if (blob && blob.size <= APP_ICON_UPLOAD_MAX_BYTES && /^image\/(webp|png)$/.test(blob.type)) return toDataUrl(blob);
      // 浏览器不会编 WebP（给的是 PNG）：PNG 不吃质量参数，直接换小一档
      if (blob?.type === "image/png") break;
    }
  }
  throw new Error(t("图片压不到 {kb} KB 以内，请换一张简单些的图片", { kb: Math.floor(APP_ICON_UPLOAD_MAX_BYTES / 1000) }));
}
