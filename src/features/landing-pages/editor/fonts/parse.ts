/**
 * 浏览器端解析字体文件（设计 2026-11-19 §7「浏览器端解析家族名、字重、样式、字形数并预览样张」）：解析同服务端（shared/fonts/sfnt.ts），
 * WOFF2 用 woff2-encoder 的解压（只加载解压那一半的 wasm，按需加载）。样张用 FontFace 接口在本页面加载（别名，不影响别处）。
 */
import { FONT_MAX_BYTES, fontMeta, type FontMeta } from "../../../../../shared/fonts/sfnt.ts";

const decompress = async (b: Uint8Array) => (await import("woff2-encoder/decompress")).default(b);

export type ParsedFont = { meta: FontMeta | null; error: "too_large" | "invalid" | null };

export async function parseFontFile(file: File): Promise<ParsedFont> {
  if (file.size > FONT_MAX_BYTES) return { meta: null, error: "too_large" };
  try {
    return { meta: await fontMeta(new Uint8Array(await file.arrayBuffer()), decompress), error: null };
  } catch {
    return { meta: null, error: "invalid" };
  }
}

let seq = 0;
/** 在本页面加载一个字体文件做样张：返回别名（CSS 里用它），失败 null */
export async function loadPreviewFace(source: File | string, o: { weight?: number; style?: string } = {}): Promise<string | null> {
  const alias = `kumi-font-preview-${++seq}`;
  try {
    const data = typeof source === "string" ? `url(${JSON.stringify(source)})` : await source.arrayBuffer();
    const face = new FontFace(alias, data, { weight: String(o.weight ?? 400), style: o.style ?? "normal" });
    await face.load();
    document.fonts.add(face);
    return alias;
  } catch {
    return null;
  }
}
