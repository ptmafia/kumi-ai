/**
 * 编辑器里「套用设计规范」时声明规范的字体（设计 2026-11-19 §4、§7）：与服务端建页时同一条级联（server/fonts/declare.ts）——
 *   - 字体库（工作空间里上传的字体，按家族名）里有：绑定整族；
 *   - Google 目录里有：声明（常规 + 粗体两档，目录里没有的取最接近的字重）；
 *   - 都没有：未命中，提示。
 * 已经声明过的不重复；一个编辑器事务（进撤销栈）。编辑器被 AI 锁着时这次不做（skipped）。
 * 新建页面套规范时字体已经在服务端写进页面，不用编辑器第一次打开时再声明。
 */
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { planFonts } from "../../../../shared/design-spec/theme.ts";
import { libraryFamiliesOf } from "../../../../shared/fonts/usage.ts";
import type { FontFamilyInput } from "../../../../shared/fonts/declaration.ts";
import { declareWeights, findGoogleFont, loadGoogleFonts } from "../fonts/googleFonts";
import { addFonts, inputForLibrary, libraryLookup } from "./fonts/declare";
import { loadFontLibrary } from "./fonts/useFontLibrary";

/** skipped：编辑器正被 AI 锁着（这一轮还在写页面），这次没做，不算没找到 */
export type FontsOutcome = { declared: string[]; missed: string[]; skipped?: boolean; error?: string };

export async function declareSpecFonts(handle: LpEditorHandle, families: string[]): Promise<FontsOutcome> {
  if (!families.length) return { declared: [], missed: [] };
  if (handle.aiLocked()) return { declared: [], missed: [], skipped: true };
  const [catalog, items] = await Promise.all([loadGoogleFonts(), loadFontLibrary().catch(() => [])]);
  if (handle.aiLocked()) return { declared: [], missed: [], skipped: true };
  const lib = libraryLookup(libraryFamiliesOf(items));
  const plan = planFonts(families, { google: (f) => (lib(f) ? null : (findGoogleFont(catalog, f)?.family ?? null)), library: (f) => !!lib(f), declared: handle.fontFamilies().map((v) => v.family) });
  const add: FontFamilyInput[] = [...plan.library.map((f) => inputForLibrary(lib(f)!)), ...plan.google.map((family) => ({ source: "google" as const, family, weights: declareWeights(findGoogleFont(catalog, family)!) }))];
  if (!add.length) return { declared: [], missed: plan.missed };
  const r = addFonts(handle, add);
  if (!r.ok) return { declared: [], missed: [...add.map((a) => a.family), ...plan.missed], ...(r.reason === "insecure" ? { error: "insecure" } : {}) };
  return { declared: add.map((a) => a.family), missed: plan.missed };
}
