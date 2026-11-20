/**
 * 设计规范的字体声明到落地页（设计 2026-11-19 §4「字体：Google 目录有就声明、字体资产有就绑定、都没有提示未命中」，
 * 照 frontend-base v4/editor-host/designSpecTheme.ts 的 declareSpecFonts）：
 *   - Google 目录里有的：在本页字体里声明（常规 + 粗体两档，目录里没有的取最接近的字重）——编辑器一个事务，进撤销栈；
 *   - 字体库（上传的字体资产）里有的：绑定——字体资产随字体任务（Task 12）接上，这里先留接口（library 恒为否），按未命中报；
 *   - 已经声明过的不重复；本页有上传 / 字体库字体时 Kumi 改不了整份声明（FontsPanel 同一条规则），全部按未命中报，不动页面。
 */
import type { FontFamilyInput, LpEditorHandle } from "@ptengine/lp-editor";
import { planFonts } from "../../../../shared/design-spec/theme.ts";
import { declareWeights, findGoogleFont, loadGoogleFonts } from "../fonts/googleFonts";
import { declarationOf } from "./left/FontsPanel";

/** skipped：编辑器正被 AI 锁着（这一轮还在写页面），这次没做，不算没找到；解锁后再声明 */
export type FontsOutcome = { declared: string[]; missed: string[]; skipped?: boolean };

export async function declareSpecFonts(handle: LpEditorHandle, families: string[]): Promise<FontsOutcome> {
  if (!families.length) return { declared: [], missed: [] };
  if (handle.aiLocked()) return { declared: [], missed: [], skipped: true };
  const catalog = await loadGoogleFonts();
  if (handle.aiLocked()) return { declared: [], missed: [], skipped: true };
  const views = handle.fontFamilies();
  const plan = planFonts(families, { google: (f) => findGoogleFont(catalog, f)?.family ?? null, library: () => false, declared: views.map((v) => v.family) });
  const missed = [...plan.library, ...plan.missed];
  if (!plan.google.length) return { declared: [], missed };
  const decl = declarationOf(views);
  if (!decl) return { declared: [], missed: [...plan.google, ...missed] };
  const add: FontFamilyInput[] = plan.google.map((family) => ({ source: "google", family, weights: declareWeights(findGoogleFont(catalog, family)!) }));
  const out = handle.setFontFamilies([...decl, ...add]);
  const ok = plan.google.filter((f) => out.some((v) => v.family === f));
  return { declared: ok, missed: [...plan.google.filter((f) => !ok.includes(f)), ...missed] };
}
