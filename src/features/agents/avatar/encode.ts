// 浏览器里把裁好的一块画成 256px 与 64px 两份 data URL（spec 2026-10-09-agent-create §5.4）：优先 WebP，浏览器不支持时 JPEG；
// 超出服务端上限就降质量再试。只有这两份离开浏览器，原图不上传。
import { AVATAR_DATA_MAX_BYTES, AVATAR_SIZE, AVATAR_THUMB_MAX_BYTES, AVATAR_THUMB_SIZE, AVATAR_UPLOAD_MAX_BYTES, AVATAR_UPLOAD_TYPES } from "../../../../shared/agent-avatar.ts";
import { t } from "@/lib/i18n";

/** 选文件时的检查（类型、大小）；不合格返回要显示的原因 */
export function uploadProblem(file: { type: string; size: number }): string | null {
  if (!(AVATAR_UPLOAD_TYPES as readonly string[]).includes(file.type)) return t("只支持 PNG、JPG、WebP 图片");
  if (file.size > AVATAR_UPLOAD_MAX_BYTES) return t("图片不能超过 2 MB");
  return null;
}

const bytesOf = (dataUrl: string) => Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);

function render(img: CanvasImageSource, rect: { sx: number; sy: number; size: number }, edge: number, maxBytes: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = edge;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  // JPEG 没有透明：先铺白底，透明 PNG 不会变黑
  g.fillStyle = "white";
  g.fillRect(0, 0, edge, edge);
  g.drawImage(img, rect.sx, rect.sy, rect.size, rect.size, 0, 0, edge, edge);
  for (const q of [0.88, 0.8, 0.7, 0.6, 0.5]) {
    let url = canvas.toDataURL("image/webp", q);
    if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", q);
    if (bytesOf(url) <= maxBytes) return url;
  }
  return canvas.toDataURL("image/jpeg", 0.4);
}

export function encodeAvatar(img: CanvasImageSource, rect: { sx: number; sy: number; size: number }): { type: "image"; data: string; thumb: string } {
  return { type: "image", data: render(img, rect, AVATAR_SIZE, AVATAR_DATA_MAX_BYTES - 1024), thumb: render(img, rect, AVATAR_THUMB_SIZE, AVATAR_THUMB_MAX_BYTES - 512) };
}

/** 读文件成可画的图片；读不出（文件坏了、其实不是图片）时报错 */
export function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(t("没能读取这张图片，换一张试试")));
    };
    img.src = url;
  });
}
