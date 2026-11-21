/**
 * Google Fonts 目录快照（shared/fonts/googleFontsCatalog.json，照 Ptengine frontend-base components/landing-pages/fonts/googleFontsCatalog.ts：
 * 约 1900 个家族、只记静态字重；构建期快照（scripts/gen-google-fonts-catalog.mjs），运行时不调 webfonts API）。
 * 编辑器（src/features/landing-pages/fonts/googleFonts.ts 按需加载成单独的块）与服务端（server/fonts/declare.ts）共用这里的解析与查找。
 * 界面上叫「Google 字体」（产品现有叫法，与编辑器包一致）。
 */
import { sameFamilyName, sortWeights, type FontWeight } from "./declaration.ts";
import { matchWeight } from "./usage.ts";

export type GoogleFontEntry = { family: string; category: string; weights: number[]; japanese: boolean; italic: boolean };
type Raw = { f: string; c: string; w: number[]; j?: 1; i?: 1 };

/** 快照 JSON → 目录 */
export function parseCatalog(raw: unknown): GoogleFontEntry[] {
  const fonts = ((raw as { fonts?: Raw[] } | null)?.fonts ?? []) as Raw[];
  return fonts.map((e) => ({ family: e.f, category: e.c, weights: e.w, japanese: e.j === 1, italic: e.i === 1 }));
}

/** 目录里的这个字体（名字不分大小写、空白归一）；没有 null */
export const findGoogleFont = (catalog: GoogleFontEntry[], family: string): GoogleFontEntry | null => catalog.find((e) => sameFamilyName(e.family, family)) ?? null;

/** 声明时要的字重：常规 400 与粗体 700（目录里没有的按 CSS Fonts L4 就近），去重升序 */
export function declareWeights(e: Pick<GoogleFontEntry, "weights">): FontWeight[] {
  const avail = e.weights.length ? e.weights : [400];
  return sortWeights([matchWeight(avail, 400) ?? avail[0]!, matchWeight(avail, 700) ?? avail[0]!]);
}

/** 字体选择器里的分类（目录里的 category） */
export const GOOGLE_CATEGORIES = ["sans-serif", "serif", "display", "handwriting", "monospace"] as const;
