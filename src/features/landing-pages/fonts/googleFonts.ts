/**
 * Google Fonts 目录快照（googleFontsCatalog.json，照 Ptengine frontend-base components/landing-pages/fonts/googleFontsCatalog.ts：
 * 约 1900 个家族、只记静态字重；构建期快照、运行时不调 webfonts API）。按需动态加载（单独成块），加载失败当空目录。
 * 设计规范套用到落地页时按它判断「Google 目录里有没有这个字体」（设计 2026-11-19 §4）；字体任务（Task 12）的选择器也用它。
 */
import type { FontWeight } from "@ptengine/lp-editor";
import { sameFamily } from "../../../../shared/design-spec/theme.ts";

export type GoogleFontEntry = { family: string; category: string; weights: number[]; japanese: boolean };
type Raw = { f: string; c: string; w: number[]; j?: 1 };

let cache: GoogleFontEntry[] | null = null;
let inflight: Promise<GoogleFontEntry[]> | null = null;

export function loadGoogleFonts(): Promise<GoogleFontEntry[]> {
  if (cache) return Promise.resolve(cache);
  inflight ??= import("./googleFontsCatalog.json")
    .then((m) => {
      const raw = ((m as { default?: { fonts?: Raw[] } }).default?.fonts ?? []) as Raw[];
      cache = raw.map((e) => ({ family: e.f, category: e.c, weights: e.w, japanese: e.j === 1 }));
      return cache;
    })
    .catch(() => {
      inflight = null;
      return [] as GoogleFontEntry[];
    });
  return inflight;
}

/** 目录里的这个字体（名字不分大小写、空白归一）；没有 null */
export const findGoogleFont = (catalog: GoogleFontEntry[], family: string): GoogleFontEntry | null => catalog.find((e) => sameFamily(e.family, family)) ?? null;

/** 声明时要的字重：常规 400 与粗体 700（目录里没有的取最接近的可用字重），去重升序 */
export function declareWeights(e: GoogleFontEntry): FontWeight[] {
  const avail = e.weights.length ? e.weights : [400];
  const near = (w: number) => avail.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
  return [...new Set([near(400), near(700)])].sort((a, b) => a - b) as FontWeight[];
}
