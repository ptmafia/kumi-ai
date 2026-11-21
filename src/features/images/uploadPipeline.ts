/**
 * 浏览器端图片压缩（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3，照 Ptengine image-assets/imageUploadPipeline.ts）：
 * - 源文件 ≤ 100MB（这道闸只防浏览器解码时内存爆掉；压缩后的成品要 ≤ 10MB，服务端同一上限）。
 * - GIF 原样上传（转 WebP 会丢动画），但任一边 > 8000 像素拒收。
 * - SVG 不收（能带脚本，服务端也不收）；ICO 服务端不认，同样不收。
 * - JPEG / PNG / WebP / AVIF → WebP（质量 0.95）、长边 ≤ 4096、保留透明。Worker + OffscreenCanvas，失败回退 DOM canvas。
 *   （Kumi 补的一条：不用缩、转完反而更大时用原文件——压缩不该让图变大。）
 *   画布编不了 WebP 的浏览器（Safari 回 PNG）：不用缩就传原文件；要缩就按源类型重编（JPEG 源编 JPEG 0.92、其余 PNG），
 *   编出来比原文件大或超 10MB 而原文件不超时仍传原文件（chooseOutput、fallbackEncodeType）。
 * 纯函数（planUpload、constrainedImageSize、outputFilename、keptDimensionError、pickSmaller、chooseOutput）有测试（tests/images-ui.test.ts）。
 */
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../shared/attachments";
import { imageSize } from "../../../shared/images.ts";

export const IMAGE_SOURCE_MAX_BYTES = 100 * 1024 * 1024;
/** 成品上限：与服务端 IMAGE_MAX_BYTES 一致 */
export const IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_MAX_EDGE = 4096;
export const IMAGE_WEBP_QUALITY = 0.95;
/** 原样上传的图（GIF）单边像素上限 */
export const IMAGE_MAX_DIMENSION = 8000;

const KEPT_TYPES = new Set(["image/gif"]);
const CONVERTIBLE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
/** 文件选择框 accept 用 */
export const IMAGE_ACCEPT = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].join(",");

type FileLike = { name: string; size: number; type: string };

/** 浏览器给的类型为空时按扩展名认 */
export function normalizeImageType(file: Pick<FileLike, "name" | "type">): string {
  const type = (file.type || "").split(";")[0]!.trim().toLowerCase();
  if (type) return type === "image/jpg" ? "image/jpeg" : type;
  const ext = file.name.split(".").pop()?.toLowerCase();
  const byExt: Record<string, string> = { svg: "image/svg+xml", gif: "image/gif", ico: "image/x-icon", avif: "image/avif", webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
  return (ext && byExt[ext]) || "";
}

export type UploadPlan = { action: "reject"; reason: string } | { action: "keep"; type: string } | { action: "convert"; type: string };

/** 压缩决策（看大小与类型，还没读像素） */
export function planUpload(file: FileLike): UploadPlan {
  if (file.size <= 0) return { action: "reject", reason: t("文件是空的") };
  if (file.size > IMAGE_SOURCE_MAX_BYTES) return { action: "reject", reason: t("原图超过 100MB，先缩小再传") };
  const type = normalizeImageType(file);
  if (type === "image/svg+xml") return { action: "reject", reason: t("不支持 SVG（可能带脚本），请导出成 PNG 再传") };
  if (KEPT_TYPES.has(type)) return { action: "keep", type };
  if (CONVERTIBLE_TYPES.has(type)) return { action: "convert", type };
  return { action: "reject", reason: t("只支持 PNG、JPG、GIF、WebP、AVIF 图片") };
}

/** 原样上传的图超过单边像素上限时的原因；没超（或读不出尺寸）返回 null */
export function keptDimensionError(dim: { width: number; height: number } | null): string | null {
  if (!dim || (dim.width <= IMAGE_MAX_DIMENSION && dim.height <= IMAGE_MAX_DIMENSION)) return null;
  return t("动图 {width}×{height} 太大了，每边不能超过 {max} 像素", { width: dim.width, height: dim.height, max: IMAGE_MAX_DIMENSION });
}

/** 成品太大时的原因；没超返回 null */
export function outputSizeError(bytes: number): string | null {
  return bytes > IMAGE_UPLOAD_MAX_BYTES ? t("压缩后仍有 {size}，超过 10MB，先缩小再传", { size: formatBytes(bytes) }) : null;
}

export function constrainedImageSize(width: number, height: number, maxEdge = IMAGE_MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}


/** 没缩、转完反而更大（已经压得很小的 PNG / JPEG / WebP）：用原文件；缩过的一定用转出来的（长边要 ≤ 4096） */
export function pickSmaller(_sourceType: string, sourceBytes: number, out: { bytes: number; resized: boolean }): "source" | "output" {
  return !out.resized && out.bytes >= sourceBytes ? "source" : "output";
}

/** 画布编不了 WebP（Safari）时按源类型重编：不透明的 JPEG 源编 JPEG（质量 0.92），其余编 PNG（保留透明） */
export const FALLBACK_JPEG_QUALITY = 0.92;
export function fallbackEncodeType(sourceType: string): "image/jpeg" | "image/png" {
  return sourceType === "image/jpeg" ? "image/jpeg" : "image/png";
}

/**
 * 用原文件还是画布编出来的。是 WebP 时按 pickSmaller。编出来的不是 WebP（Safari，按 fallbackEncodeType 重编过）时：
 * 没缩用原文件（服务端也收 PNG / JPEG / WebP / AVIF）；缩过用编出来的——但它比原文件大、或超过 10MB 而原文件不超时，退回原文件
 * （长边会超过 4096，服务端照样收；比传一张变大好几倍或被拒的图好）。
 */
export function chooseOutput(sourceType: string, sourceBytes: number, out: { type: string; bytes: number; resized: boolean }): "source" | "output" {
  if (out.type === "image/webp") return pickSmaller(sourceType, sourceBytes, out);
  if (!out.resized) return "source";
  const worse = out.bytes > sourceBytes || out.bytes > IMAGE_UPLOAD_MAX_BYTES;
  return worse && sourceBytes <= IMAGE_UPLOAD_MAX_BYTES ? "source" : "output";
}

const EXT_OF: Record<string, string> = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };
/** 换扩展名：编出来是什么类型就用什么扩展名 */
export function outputFilename(filename: string, type: string): string {
  return `${filename.replace(/\.[^.]+$/, "") || "image"}.${EXT_OF[type] ?? "webp"}`;
}

export type PreparedImage = { blob: Blob; filename: string; contentType: string; width?: number; height?: number; sourceBytes: number };

const aborted = () => new DOMException("Cancelled", "AbortError");

/** 准备一张图：按上面的规则原样 / 压缩；不能传时抛出带原因的错误，取消时抛 AbortError */
export async function prepareImage(file: File, signal?: AbortSignal): Promise<PreparedImage> {
  const plan = planUpload(file);
  if (plan.action === "reject") throw new Error(plan.reason);
  if (signal?.aborted) throw aborted();
  if (plan.action === "keep") {
    const dim = imageSize(new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer()));
    const err = keptDimensionError(dim) ?? outputSizeError(file.size);
    if (err) throw new Error(err);
    return { blob: file, filename: file.name, contentType: plan.type, ...(dim ?? {}), sourceBytes: file.size };
  }
  let out: { blob: Blob; width: number; height: number; resized: boolean };
  try {
    out = await optimizeInWorker(file, plan.type, signal);
  } catch (e) {
    if (signal?.aborted) throw e;
    out = await optimizeInDom(file, signal);
  }
  const outType = out.blob.type || "image/png";
  if (chooseOutput(plan.type, file.size, { type: outType, bytes: out.blob.size, resized: out.resized }) === "source") {
    const err = outputSizeError(file.size);
    if (err) throw new Error(err);
    return { blob: file, filename: file.name, contentType: plan.type, width: out.width, height: out.height, sourceBytes: file.size };
  }
  const err = outputSizeError(out.blob.size);
  if (err) throw new Error(err);
  return { blob: out.blob, filename: outputFilename(file.name, outType), contentType: outType, width: out.width, height: out.height, sourceBytes: file.size };
}

/** Worker 里压缩。executor 必须是同步函数：写成 async 时里面抛的错不会让外层 promise 失败（Ptengine 踩过） */
function optimizeInWorker(file: File, type: string, signal?: AbortSignal) {
  return new Promise<{ blob: Blob; width: number; height: number; resized: boolean }>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./optimize.worker.ts", import.meta.url), { type: "module" });
    } catch (e) {
      reject(e);
      return;
    }
    const abort = () => {
      worker.terminate();
      reject(aborted());
    };
    signal?.addEventListener("abort", abort, { once: true });
    const settle = (run: () => void) => {
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      run();
    };
    worker.onmessage = (event) => settle(() => (event.data?.ok ? resolve(event.data) : reject(new Error(event.data?.error || "optimize failed"))));
    worker.onerror = (event) => settle(() => reject(new Error(event.message || "worker failed")));
    file
      .arrayBuffer()
      .then((buffer) => worker.postMessage({ buffer, type, maxEdge: IMAGE_MAX_EDGE, quality: IMAGE_WEBP_QUALITY, fallbackType: fallbackEncodeType(type), fallbackQuality: FALLBACK_JPEG_QUALITY }, [buffer]))
      .catch((e) => settle(() => reject(e)));
  });
}

async function optimizeInDom(file: File, signal?: AbortSignal) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl, signal);
    const { width, height } = constrainedImageSize(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error(t("浏览器没法处理这张图片，换个浏览器再试"));
    context.clearRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const encode = (type: string, quality: number) =>
      new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t("浏览器没法处理这张图片，换个浏览器再试")))), type, quality));
    let blob = await encode("image/webp", IMAGE_WEBP_QUALITY);
    // 不会编 WebP 的浏览器（Safari 回 PNG）：按源类型重编（JPEG 源编 JPEG），用不用由 chooseOutput 决定
    if (blob.type !== "image/webp") {
      const fb = fallbackEncodeType(file.type || normalizeImageType(file));
      if (blob.type !== fb) blob = await encode(fb, FALLBACK_JPEG_QUALITY);
    }
    canvas.width = 1;
    canvas.height = 1;
    return { blob, width, height, resized: width < image.naturalWidth };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function loadImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const abort = () => {
      image.src = "";
      reject(aborted());
    };
    signal?.addEventListener("abort", abort, { once: true });
    image.onload = () => {
      signal?.removeEventListener("abort", abort);
      resolve(image);
    };
    image.onerror = () => {
      signal?.removeEventListener("abort", abort);
      reject(new Error(t("图片坏了，打不开")));
    };
    image.src = url;
  });
}
