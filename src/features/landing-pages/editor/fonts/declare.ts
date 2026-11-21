/**
 * 编辑器里写本页字体：一律经编辑器包的 `setFontFamilies`（一个事务、进撤销栈、Google 链接与主题块字体段一起改）。
 * 整份声明由 Kumi 按现有声明拼（shared/fonts/declaration.ts declareWith：上传 / 字体库字体的 faces 从字体段里读回来，所以本页有上传字体时也能整份重写）。
 *
 * 字体库字体的地址是绝对 https 地址（编辑器包只收 https 的 face 地址）；本地开发环境没配 https 的 KUMI_PUBLIC_URL 时写不进去，报 insecure。
 */
import type { FontFamilyInput as EditorFontInput, LpEditorHandle } from "@ptengine/lp-editor";
import { declareWith, declaredOf, inputProblem, sameFamilyName, type DeclaredFont, type FontFamilyInput } from "../../../../../shared/fonts/declaration.ts";
import { declareWeights, findGoogleFont, type GoogleFontEntry } from "../../../../../shared/fonts/google.ts";
import { missingFontsOf, resolveFonts, type FontRef, type LibraryFamily } from "../../../../../shared/fonts/usage.ts";

/** 编辑器现在的源 → 文档（只读，算声明 / 缺字体用） */
export const docOf = (handle: LpEditorHandle): Document => new DOMParser().parseFromString(handle.getHtml(), "text/html");

/** 本页字体（带 faces）；字体段坏了 null */
export const currentDeclared = (handle: LpEditorHandle): DeclaredFont[] | null => declaredOf(docOf(handle));

export type WriteOutcome = { ok: true; changed: boolean } | { ok: false; reason: "locked" | "insecure" | "invalid" | "rejected" | "broken" };

/** 整份写本页字体；force：移除还有元素在用的字体时一并去掉那些元素上的字体 */
export function writeFonts(handle: LpEditorHandle, families: FontFamilyInput[], o: { force?: boolean } = {}): WriteOutcome {
  if (handle.aiLocked()) return { ok: false, reason: "locked" };
  const problem = inputProblem(families);
  if (problem) {
    const insecure = families.some((f) => f.source !== "google" && f.faces.some((x) => /^http:\/\//.test(x.url)));
    return { ok: false, reason: insecure && /faces/.test(problem) ? "insecure" : "invalid" };
  }
  const before = JSON.stringify(handle.fontFamilies());
  const out = handle.setFontFamilies(families as EditorFontInput[], o.force ? { force: true } : undefined);
  // 编辑器拒了（还有元素在用、入参不合格）：返回的是没改的现状
  const wanted = families.map((f) => f.family);
  if (!wanted.every((f) => out.some((v) => v.family === f)) || out.length !== families.length) return { ok: false, reason: "rejected" };
  return { ok: true, changed: JSON.stringify(out) !== before };
}

/** 在现有声明上加字体（同名的合并字重 / faces） */
export function addFonts(handle: LpEditorHandle, additions: FontFamilyInput[]): WriteOutcome {
  const cur = currentDeclared(handle);
  if (!cur) return { ok: false, reason: "broken" };
  return writeFonts(handle, declareWith(cur, additions));
}

/** 字体选择器选中的一款 → 声明入参 */
export function inputForGoogle(e: GoogleFontEntry, weights?: number[]): FontFamilyInput {
  return { source: "google", family: e.family, weights: (weights?.length ? weights : declareWeights(e)) as never };
}
export const inputForLibrary = (f: LibraryFamily): FontFamilyInput => ({ source: "library", family: f.family, faces: f.faces });

export type AutoResolve = { library: string[]; google: string[]; unresolved: FontRef[]; outcome: WriteOutcome | null };

/**
 * 缺字体的自动解析（打开编辑器时、AI 改完一轮后）：字体库有 → 绑定；Google 目录有 → 声明；都没有才算缺（unresolved 留给替换对话框）。
 * 一个事务；没有可补的不写。
 */
export function autoResolve(handle: LpEditorHandle, o: { library: (family: string) => LibraryFamily | null; catalog: GoogleFontEntry[] }): AutoResolve {
  const doc = docOf(handle);
  const missing = missingFontsOf(doc);
  const res = resolveFonts(missing, { library: o.library, google: (f) => findGoogleFont(o.catalog, f) });
  if (!res.inputs.length) return { library: [], google: [], unresolved: res.unresolved, outcome: null };
  const cur = declaredOf(doc);
  if (!cur) return { library: [], google: [], unresolved: missing, outcome: { ok: false, reason: "broken" } };
  const outcome = writeFonts(handle, declareWith(cur, res.inputs));
  if (!outcome.ok) return { library: [], google: [], unresolved: missing, outcome };
  return { library: res.library, google: res.google, unresolved: res.unresolved, outcome };
}

/** 字体库按家族名找 */
export const libraryLookup = (fams: LibraryFamily[]) => (family: string) => fams.find((f) => sameFamilyName(f.family, family)) ?? null;
