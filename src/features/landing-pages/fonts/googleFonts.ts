/**
 * Google 字体目录快照的按需加载（快照与解析在 shared/fonts/google.ts；JSON 单独成块，第一次打开字体选择器 / 声明字体时才加载）。
 * 加载失败当空目录（选择器少一组，不报错）。
 */
import { parseCatalog, type GoogleFontEntry } from "../../../../shared/fonts/google.ts";

export { declareWeights, findGoogleFont, type GoogleFontEntry } from "../../../../shared/fonts/google.ts";

let cache: GoogleFontEntry[] | null = null;
let inflight: Promise<GoogleFontEntry[]> | null = null;

export function loadGoogleFonts(): Promise<GoogleFontEntry[]> {
  if (cache) return Promise.resolve(cache);
  inflight ??= import("../../../../shared/fonts/googleFontsCatalog.json")
    .then((m) => (cache = parseCatalog((m as { default?: unknown }).default ?? m)))
    .catch(() => {
      inflight = null;
      return [] as GoogleFontEntry[];
    });
  return inflight;
}
