/// <reference lib="webworker" />
/**
 * 浏览器端压缩（照 Ptengine image-assets/imageOptimize.worker.ts）：解码 → 长边缩到 maxEdge 以内 → 编码成 WebP。
 * 画布从透明开始、不铺底色，PNG 的透明保留下来。没有 OffscreenCanvas / createImageBitmap 时回报失败，由主线程用 DOM canvas 兜底。
 * 编出来的不一定是 WebP（Safari 的画布编不了 WebP，回 PNG）：按主线程给的 fallbackType 重编（JPEG 源编 JPEG），回给主线程决定。
 */
type OptimizeRequest = { buffer: ArrayBuffer; type: string; maxEdge: number; quality: number; fallbackType: string; fallbackQuality: number };

self.onmessage = async (event: MessageEvent<OptimizeRequest>) => {
  let bitmap: ImageBitmap | null = null;
  try {
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") throw new Error("OffscreenCanvas unavailable");
    bitmap = await createImageBitmap(new Blob([event.data.buffer], { type: event.data.type }));
    const scale = Math.min(1, event.data.maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("Canvas unavailable");
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    let blob = await canvas.convertToBlob({ type: "image/webp", quality: event.data.quality });
    // 不会编 WebP 的浏览器（Safari）回 PNG：按源类型重编（JPEG 源编 JPEG），用不用由主线程 chooseOutput 决定
    if (blob.type !== "image/webp" && blob.type !== event.data.fallbackType) blob = await canvas.convertToBlob({ type: event.data.fallbackType, quality: event.data.fallbackQuality });
    self.postMessage({ ok: true, blob, width, height, resized: scale < 1 });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : "Optimize failed" });
  } finally {
    bitmap?.close();
  }
};

export {};
