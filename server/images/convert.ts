/**
 * 服务端来源的图片转 WebP（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3：Figma 导出、外链下载、粘贴地址、AI 生成）。
 * 规则同浏览器端上传管线：gif 原样；jpeg / png → WebP q0.95、长边 ≤ 4096、保留透明；webp / avif 原样。
 * 编解码用纯 wasm 的 @jsquash/*（不引入原生模块）。wasm 在 Node 里从包目录读文件编译（包默认用 fetch 取，Node 里不可用）。
 * 转换失败、像素太多（解码要占大量内存）时保留原图，不报错。
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { imageSize } from "../../shared/images.ts";

const LONG_EDGE_MAX = 4096;
const QUALITY = 95;
/** 解码前按文件头看像素数：超过这个就不转（RGBA 一像素 4 字节，4000 万像素约 160MB） */
const PIXELS_MAX = 40_000_000;

type Raw = { data: Uint8ClampedArray; width: number; height: number };
type Codecs = {
  png: (b: ArrayBuffer) => Promise<Raw>;
  jpeg: (b: ArrayBuffer) => Promise<Raw>;
  webp: (img: Raw, o: { quality: number }) => Promise<ArrayBuffer>;
  resize: (img: Raw, o: { width: number; height: number }) => Promise<Raw>;
};

let loading: Promise<Codecs> | null = null;

async function codecs(): Promise<Codecs> {
  loading ??= (async () => {
    // 解码器返回 ImageData：Node 没有这个全局，补一个只有数据与宽高的
    const g = globalThis as { ImageData?: unknown };
    g.ImageData ??= class ImageData {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    };
    const require = createRequire(import.meta.url);
    const root = (p: string) => dirname(require.resolve(`@jsquash/${p}/package.json`));
    const wasm = async (path: string) => WebAssembly.compile(await readFile(path));
    const [png, jpeg, webp, resize] = await Promise.all([import("@jsquash/png/decode.js"), import("@jsquash/jpeg/decode.js"), import("@jsquash/webp/encode.js"), import("@jsquash/resize")]);
    await png.init(await wasm(join(root("png"), "codec/pkg/squoosh_png_bg.wasm")));
    await jpeg.init(await wasm(join(root("jpeg"), "codec/dec/mozjpeg_dec.wasm")));
    // Node 都支持 wasm SIMD：编码器按 SIMD 版加载
    await webp.init(await wasm(join(root("webp"), "codec/enc/webp_enc_simd.wasm")));
    await resize.initResize(await wasm(join(root("resize"), "lib/resize/pkg/squoosh_resize_bg.wasm")));
    return {
      png: (b) => png.default(b) as Promise<Raw>,
      jpeg: (b) => jpeg.default(b) as Promise<Raw>,
      webp: (img, o) => webp.default(img as never, o),
      resize: (img, o) => resize.default(img as never, o) as Promise<Raw>,
    };
  })();
  try {
    return await loading;
  } catch (e) {
    loading = null;
    throw e;
  }
}

export type Converted = { bytes: Uint8Array; mime: string; width: number; height: number; converted: boolean };

/** 按长边缩到 max 以内的尺寸（不放大） */
export function fitLongEdge(width: number, height: number, max = LONG_EDGE_MAX): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** jpeg / png → WebP（缩到长边 ≤ 4096）；其余类型、转换失败、像素太多原样返回 */
export async function toWebp(bytes: Uint8Array, mime: string): Promise<Converted> {
  const size = imageSize(bytes);
  const keep: Converted = { bytes, mime, width: size?.width ?? 0, height: size?.height ?? 0, converted: false };
  if (mime !== "image/png" && mime !== "image/jpeg") return keep;
  if (!size || size.width * size.height > PIXELS_MAX) return keep;
  try {
    const c = await codecs();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    let img = mime === "image/png" ? await c.png(buf) : await c.jpeg(buf);
    const fit = fitLongEdge(img.width, img.height);
    if (fit.width !== img.width || fit.height !== img.height) img = await c.resize(img, fit);
    const out = new Uint8Array(await c.webp(img, { quality: QUALITY }));
    return { bytes: out, mime: "image/webp", width: img.width, height: img.height, converted: true };
  } catch {
    return keep;
  }
}
