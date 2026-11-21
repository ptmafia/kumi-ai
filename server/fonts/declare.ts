/**
 * 服务端写字体声明（Task 5 遗留「设计规范的字体在服务端写不进页面」的解决；格式与编辑器包一致，见 shared/fonts/declaration.ts 与往返测试）。
 * 用在：新建落地页套设计规范（空白页、搭建会话 module_create）、企划交接建页、Agent 在落地页搭建会话里改字体（module_edit change.fonts）。
 *
 * 每款字体按同一条级联认（与编辑器打开时的自动解析一致）：字体库（调用人看得到的上传字体，按家族名）→ 绑定整族；Google 目录里有 → 声明（常规 / 粗体）；
 * 都没有 → 未命中（调用方说明）。已经声明过的不重复；只增不删。
 */
import type { Context } from "../store";
import { declareWith, declaredOf, sameFamilyName, setFontFamiliesOn, sortWeights, type FontFamilyInput } from "../../shared/fonts/declaration.ts";
import { declareWeights, findGoogleFont, parseCatalog, type GoogleFontEntry } from "../../shared/fonts/google.ts";
import { matchWeight, missingFontsOf, resolveFonts, type LibraryFamily } from "../../shared/fonts/usage.ts";

let catalog: GoogleFontEntry[] | null = null;
/** Google 字体目录（随服务端打包；第一次用时解析一次） */
export async function googleCatalog(): Promise<GoogleFontEntry[]> {
  if (catalog) return catalog;
  const m = (await import("../../shared/fonts/googleFontsCatalog.json", { with: { type: "json" } })) as { default?: unknown };
  return (catalog = parseCatalog(m.default ?? m));
}

export type DeclareOutcome = { changed: boolean; declared: string[]; library: string[]; missed: string[] };

type Wanted = { family: string; source?: "google" | "library"; weights?: number[] };

/**
 * 在文档上声明这些字体（直接改 doc）。wanted 里给了 source 时只按那一种认（Agent 明确要 Google 字体 / 字体库字体），
 * 没给按级联。weights 只对 Google 字体有用（就近取目录里有的档）。
 */
export async function declareFamiliesOn(ctx: Context, doc: Document, wanted: (string | Wanted)[], o: { library?: (family: string) => LibraryFamily | null } = {}): Promise<DeclareOutcome> {
  const out: DeclareOutcome = { changed: false, declared: [], library: [], missed: [] };
  const list = wanted.map((w) => (typeof w === "string" ? { family: w } : w)).filter((w) => w.family.trim());
  if (!list.length) return out;
  const current = declaredOf(doc);
  // 字体段坏了（起止标记不成对）：编辑器也不读不改，这里一样不动
  if (!current) return { ...out, missed: list.map((w) => w.family) };
  const cat = await googleCatalog();
  const library = o.library ?? (await (await import("./service.ts")).libraryLookup(ctx));
  const additions: FontFamilyInput[] = [];
  for (const w of list) {
    if (current.some((d) => sameFamilyName(d.family, w.family)) && !w.weights) continue;
    const lib = w.source === "google" ? null : library(w.family);
    if (lib && lib.faces.length) {
      additions.push({ source: "library", family: lib.family, faces: lib.faces });
      out.library.push(lib.family);
      continue;
    }
    const g = w.source === "library" ? null : findGoogleFont(cat, w.family);
    if (g) {
      additions.push({ source: "google", family: g.family, weights: w.weights?.length ? sortWeights(w.weights.map((x) => matchWeight(g.weights, x) ?? 400)) : declareWeights(g) });
      out.declared.push(g.family);
      continue;
    }
    out.missed.push(w.family);
  }
  if (!additions.length) return out;
  const r = setFontFamiliesOn(doc, declareWith(current, additions), { httpsOnly: false });
  if (!r.ok) return { changed: false, declared: [], library: [], missed: list.map((w) => w.family) };
  out.changed = r.changed;
  return out;
}

/** 源里声明这些字体：返回新源（没变化原样）与结果 */
export async function declareFamiliesInSource(ctx: Context, source: string, wanted: (string | Wanted)[]): Promise<DeclareOutcome & { source: string }> {
  const { core } = await import("../landing-pages/core.ts");
  const doc = core.parse(source);
  const r = await declareFamiliesOn(ctx, doc, wanted);
  return { ...r, source: r.changed ? core.serialize(doc) : source };
}

/** 页面缺的字体按级联补上（字体库 → Google）：Agent 读字体时报的「缺的」与编辑器打开时的自动解析同一条规则 */
export async function resolveMissingOn(ctx: Context, doc: Document): Promise<DeclareOutcome> {
  const missing = missingFontsOf(doc);
  if (!missing.length) return { changed: false, declared: [], library: [], missed: [] };
  const cat = await googleCatalog();
  const lib = await (await import("./service.ts")).libraryLookup(ctx);
  const res = resolveFonts(missing, { library: lib, google: (f) => findGoogleFont(cat, f) });
  const current = declaredOf(doc);
  if (!current || !res.inputs.length) return { changed: false, declared: [], library: [], missed: missing.map((m) => m.family) };
  const r = setFontFamiliesOn(doc, declareWith(current, res.inputs), { httpsOnly: false });
  return { changed: r.ok && r.changed, declared: res.google, library: res.library, missed: res.unresolved.map((u) => u.family) };
}
