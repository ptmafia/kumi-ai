/**
 * 页面用到的字体：缺字体检测、自动解析、批量替换、字重匹配、子集化用字（设计 2026-11-19 §7「字体」，照 Ptengine frontend-base
 * components/landing-pages/fonts/{fontMissingDetector,fontResolution,fontReplace,fontWeights,languagePacks}.ts 的口径改写成 v4 源）。
 *
 * v4 源里引用字体的三处（检测取并集，替换三处一起改）：
 *   1. 主题块里字体段之外的字体 token：`--font-heading: 'Noto Serif JP', serif;`（AI 写的、导入 / Figma 来的），元素用 `font-heading`；
 *   2. 元素 class 里的任意值字体：`font-['Noto_Serif_JP']`（Tailwind 任意值，下划线是空格）；
 *   3. 页面样式里的 `font-family:` 声明（主题块字体段之外、不在 @font-face 里）与转换服务写的字体清单 `<meta name="lpx-font-dependencies">`。
 * 「有」= 本页字体段里声明了（Google / 上传 / 字体库），或页面样式自带同名 @font-face。generic 家族（sans-serif、system-ui…）与系统栈的
 * -apple-system / BlinkMacSystemFont 不算；Arial 之类 web-safe 字体照上游定案算缺（安卓上没有真字体文件）。
 * 只用 DOM 与字符串：编辑器（浏览器）与服务端（jsdom）共用。
 */
import { CLASS_OF_WEIGHT, FONT_WEIGHTS, WEIGHT_CLASS, declaredOf, sameFamilyName, sortWeights, splitSegment, type FontFamilyInput, type FontWeight } from "./declaration.ts";

// i18n-ignore-start：CSS 家族关键字与结构正则（与语言无关）
export const GENERIC_FAMILY_NAMES = new Set([
  "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "ui-rounded",
  "emoji", "math", "fangsong", "inherit", "initial", "unset", "revert", "revert-layer", "-apple-system", "blinkmacsystemfont",
  "var", "theme",
]);
export const FONT_DEPENDENCIES_META = "lpx-font-dependencies";
const IMPORTANT = /\s*!\s*important\s*$/i;
// i18n-ignore-end

/** font-family 值里的每个家族（去引号、空白、!important） */
export function familiesOf(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .replace(IMPORTANT, "")
    .split(",")
    .map((p) => p.trim().replace(/^['"]|['"]$/g, "").replace(/\\(.)/g, "$1").trim())
    .filter(Boolean);
}
export const primaryFamilyOf = (value: string | null | undefined) => familiesOf(value)[0] ?? "";
export const isGenericFamily = (f: string) => GENERIC_FAMILY_NAMES.has(f.trim().toLowerCase()) || /^var\(/i.test(f.trim());

/** family 写进 CSS：单个标识符裸写，其余加单引号 */
export function cssFamilyToken(family: string): string {
  const name = family.trim();
  if (/^[a-zA-Z_][\w-]*$/.test(name)) return name;
  return `'${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** 只换 font-family 列表的第一个家族，后面的兜底链与 !important 原样保留 */
export function replacePrimaryFamily(value: string, next: string): string {
  const m = IMPORTANT.exec(value);
  const bare = m ? value.slice(0, m.index) : value;
  const bang = m ? m[0] : "";
  const parts = bare.split(",");
  const head = parts[0] ?? "";
  const lead = /^\s*/.exec(head)?.[0] ?? "";
  const trail = parts.length > 1 ? "" : (/\s*$/.exec(head)?.[0] ?? "");
  parts[0] = `${lead}${cssFamilyToken(next)}${trail}`;
  return `${parts.join(",")}${bang}`;
}

/**
 * 按 CSS Fonts Level 4 的 font-weight 匹配顺序从 weights 里挑一档（与浏览器实际渲染的那一档一致，规则不对称，别改成绝对值最近）：
 * target ∈ [400,500]：先 (target,500] 升序，再 < target 降序，最后 > 500 升序；target < 400：先 < target 降序再 > target 升序；
 * target > 500：先 > target 升序再 < target 降序。空列表 null。
 */
export function matchWeight(weights: number[], target: number): number | null {
  const avail = [...new Set(weights)].sort((a, b) => a - b);
  if (!avail.length) return null;
  if (avail.includes(target)) return target;
  const asc = (a: number, b: number) => a - b;
  const desc = (a: number, b: number) => b - a;
  const order: number[] = [];
  if (target >= 400 && target <= 500) {
    order.push(...avail.filter((w) => w > target && w <= 500).sort(asc));
    order.push(...avail.filter((w) => w < target).sort(desc));
    order.push(...avail.filter((w) => w > 500).sort(asc));
  } else if (target < 400) {
    order.push(...avail.filter((w) => w < target).sort(desc));
    order.push(...avail.filter((w) => w > target).sort(asc));
  } else {
    order.push(...avail.filter((w) => w > target).sort(asc));
    order.push(...avail.filter((w) => w < target).sort(desc));
  }
  return order[0] ?? null;
}

const bareOf = (cls: string) => cls.slice(cls.lastIndexOf(":") + 1);
const classesOf = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
const weightsIn = (classes: string[]) => classes.map((c) => WEIGHT_CLASS[bareOf(c)]).filter((w): w is FontWeight => w !== undefined);
/** 元素自己的字重 class；没有时按祖先继承，都没有 400 */
function weightOf(el: Element): FontWeight[] {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const w = weightsIn(classesOf(cur));
    if (w.length) return w;
  }
  return [400];
}

/** 元素 class 里的任意值字体 `font-['A_B']` / `font-[A_B]`（纯数字是字重，不算） */
// i18n-ignore：结构 · Tailwind 任意值 class 的形状
const ARBITRARY_FAMILY = /^font-\[(?:'([^']+)'|"([^"]+)"|([^\]\d][^\]]*))\]$/;
export function arbitraryFamilyOf(cls: string): string | null {
  const m = ARBITRARY_FAMILY.exec(bareOf(cls));
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? m[3] ?? "").replace(/_/g, " ").trim();
  // i18n-ignore：结构 · Tailwind 任意值的类型提示（family-name: / length: / var(…)；没命中就当字体名）
  if (!raw || /^\d+$/.test(raw) || /^(?:family-name|length|var)\b/i.test(raw)) return null;
  return primaryFamilyOf(raw) || null;
}

const stripCss = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@font-face\s*\{[^}]*\}/g, "");

/** 主题文本里全部 `--font-<token>: <值>`（含字体段；token → 原值），解析别名用 */
function tokenValues(theme: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of stripCss(theme).matchAll(/--font-([a-z0-9-]+)\s*:\s*([^;{}]+);/gi)) {
    const token = m[1]!.toLowerCase();
    // i18n-ignore：结构 · 不是字体的 --font-* token（字重、字号；没命中就当字体 token 看）
    if (token.includes("--") || /^(?:weight|size)/.test(token)) continue;
    out.set(token, m[2]!.trim());
  }
  return out;
}

/** 一个 font-family 值的第一个家族；是 `var(--font-x)` 时沿主题 token 解（最多 4 层），解不出空串 */
function resolveFamily(value: string, values: Map<string, string>, depth = 0): string {
  const first = (value.replace(/\s*!\s*important\s*$/i, "").split(",")[0] ?? "").trim();
  // i18n-ignore：结构 · CSS 变量引用 var(--font-x)（没命中就按字面家族名）
  const v = /^var\(\s*--font-([a-z0-9-]+)\s*(?:,[^)]*)?\)$/i.exec(first);
  if (v) {
    const next = values.get(v[1]!.toLowerCase());
    return next !== undefined && depth < 4 ? resolveFamily(next, values, depth + 1) : "";
  }
  const fam = primaryFamilyOf(value);
  return fam && !isGenericFamily(fam) ? fam : "";
}

/** 主题文本里字体段之外的 `--font-<token>: <值>;`（token → 第一个家族；`var(--font-x)` 别名沿整个主题解到家族） */
function themeTokenFamilies(rest: string, theme: string = rest): Map<string, string> {
  const values = tokenValues(theme);
  const out = new Map<string, string>();
  for (const [token, raw] of tokenValues(rest)) {
    const fam = resolveFamily(raw, values);
    if (fam) out.set(token, fam);
  }
  return out;
}

/** 页面样式里自带的 @font-face 家族（字体段之外：页面自己的 webfont） */
function ownFaceFamilies(rest: string): string[] {
  const out: string[] = [];
  for (const m of rest.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const f = /font-family\s*:\s*([^;}]+)/i.exec(m[1]!);
    if (f) out.push(primaryFamilyOf(f[1]!));
  }
  return out;
}

/** 页面样式里的 font-family 声明（不在 @font-face 里；含 @layer base 等；`var(--font-x)` 沿主题解到家族） */
function cssDeclFamilies(rest: string, theme: string = rest): string[] {
  const values = tokenValues(theme);
  const out: string[] = [];
  for (const m of stripCss(rest).matchAll(/(?:^|[;{\s])font-family\s*:\s*([^;}]+)/gi)) {
    const fam = resolveFamily(m[1]!, values);
    if (fam) out.push(fam);
  }
  return out;
}

type ManifestEntry = { family: string; weight?: number };
function manifestOf(doc: Document): ManifestEntry[] {
  const meta = doc.querySelector(`meta[name="${FONT_DEPENDENCIES_META}"]`);
  const raw = meta?.getAttribute("content") ?? "";
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&")) as unknown;
    return Array.isArray(arr) ? arr.filter((e): e is ManifestEntry => !!e && typeof (e as ManifestEntry).family === "string") : [];
  } catch {
    return [];
  }
}

export type FontRefSource = "theme" | "class" | "css";
/** 页面引用的一款字体 */
export type FontRef = { family: string; weights: FontWeight[]; elements: number; sources: FontRefSource[]; token?: string };

const themeText = (doc: Document) => doc.querySelector('[data-pt-id="theme"]')?.textContent ?? "";

/** 页面引用的全部字体（三处并集，按家族归并；已声明的字体段 token 不在这里） */
export function fontRefsOf(doc: Document): FontRef[] {
  const seg = splitSegment(themeText(doc));
  const rest = seg.rest;
  const refs = new Map<string, FontRef>();
  const add = (family: string, src: FontRefSource, weights: FontWeight[], elements: number, token?: string) => {
    if (!family || isGenericFamily(family)) return;
    const key = family.toLowerCase().replace(/\s+/g, " ");
    const cur = refs.get(key) ?? { family, weights: [], elements: 0, sources: [] };
    cur.weights = sortWeights([...cur.weights, ...weights]);
    cur.elements += elements;
    if (!cur.sources.includes(src)) cur.sources.push(src);
    if (token && !cur.token) cur.token = token;
    refs.set(key, cur);
  };
  const tokens = themeTokenFamilies(rest, themeText(doc));
  const body = doc.body;
  const all = body ? Array.from(body.querySelectorAll("[class]")) : [];
  for (const [token, family] of tokens) {
    const els = all.filter((el) => classesOf(el).some((c) => bareOf(c) === `font-${token}`));
    add(family, "theme", sortWeights(els.flatMap(weightOf)), els.length, token);
  }
  for (const el of all)
    for (const c of classesOf(el)) {
      const fam = arbitraryFamilyOf(c);
      if (fam) add(fam, "class", weightOf(el), 1);
    }
  for (const fam of cssDeclFamilies(rest, themeText(doc))) add(fam, "css", [400], 0);
  for (const e of manifestOf(doc)) add(e.family, "css", [(FONT_WEIGHTS as number[]).includes(Number(e.weight)) ? (Number(e.weight) as FontWeight) : 400], 0);
  return [...refs.values()];
}

/** 缺的字体：引用了、但本页字体段没声明、页面样式也没自带 @font-face 的（generic 除外） */
export function missingFontsOf(doc: Document): FontRef[] {
  const declared = (declaredOf(doc) ?? []).map((d) => d.family);
  const own = ownFaceFamilies(splitSegment(themeText(doc)).rest);
  const have = [...declared, ...own];
  return fontRefsOf(doc).filter((r) => !have.some((h) => sameFamilyName(h, r.family)));
}

/** 字体库里的一款字体（家族 → 各字重的 face） */
export type LibraryFamily = { family: string; faces: Extract<FontFamilyInput, { source: "upload" | "library" }>["faces"] };
/** 字体库里的一个字体文件（server/fonts/service.ts FontItem 的子集） */
export type LibraryFont = { assetId: string; family: string; weight: number; style: "normal" | "italic"; kind: "woff2" | "woff" | "ttf" | "otf"; url: string };
/** 字体库按家族归并（同家族同字重同样式只取第一个，调用方按新的在前排好） */
export function libraryFamiliesOf(items: LibraryFont[]): LibraryFamily[] {
  const out: LibraryFamily[] = [];
  for (const it of items) {
    if (!(FONT_WEIGHTS as number[]).includes(it.weight)) continue;
    let fam = out.find((f) => sameFamilyName(f.family, it.family));
    if (!fam) out.push((fam = { family: it.family, faces: [] }));
    if (!fam.faces.some((x) => x.weight === it.weight && x.style === it.style)) fam.faces.push({ assetId: it.assetId, weight: it.weight as FontWeight, style: it.style, format: it.kind, url: it.url });
  }
  for (const f of out) f.faces.sort((a, b) => a.weight - b.weight || a.style.localeCompare(b.style));
  return out;
}

/** Google 目录里的一款 */
export type GoogleFamily = { family: string; weights: number[] };

/** Google 字体要声明的字重：常规与粗体（就近）+ 页面用到的各档（就近），都过目录里有的档 */
export function googleWeightsFor(available: number[], used: number[] = []): FontWeight[] {
  const avail = available.length ? available : [400];
  const pick = (w: number) => matchWeight(avail, w) ?? avail[0]!;
  return sortWeights([pick(400), pick(700), ...used.map(pick)].filter((w) => (FONT_WEIGHTS as number[]).includes(w)));
}

export type FontResolution = { inputs: FontFamilyInput[]; library: string[]; google: string[]; unresolved: FontRef[] };

/**
 * 解析级联（打开编辑器时、服务端写字体时）：字体库里有（按家族名）→ 绑定整族；Google 目录里有 → 声明（字重按 googleWeightsFor）；都没有才算缺。
 * inputs 是要追加的声明（交给 declareWith 合进现有声明）。
 */
export function resolveFonts(missing: FontRef[], o: { library: (family: string) => LibraryFamily | null; google: (family: string) => GoogleFamily | null }): FontResolution {
  const out: FontResolution = { inputs: [], library: [], google: [], unresolved: [] };
  for (const r of missing) {
    const lib = o.library(r.family);
    if (lib && lib.faces.length) {
      out.inputs.push({ source: "library", family: lib.family, faces: lib.faces });
      out.library.push(lib.family);
      continue;
    }
    const g = o.google(r.family);
    if (g) {
      out.inputs.push({ source: "google", family: g.family, weights: googleWeightsFor(g.weights, r.weights) });
      out.google.push(g.family);
      continue;
    }
    out.unresolved.push(r);
  }
  return out;
}

/** 替换的一行：把 from 换成 to（to 已经在本页声明、token 已知），字重按 weights 映射（from 用到的字重 → 落点字重） */
export type ReplacePlan = { from: string; to: { family: string; token: string }; weights: Record<number, number> };

/** 落点字重（替换对话框预填）：from 用到的每一档按 L4 匹配到 to 有的字重 */
export function landingWeights(used: number[], toWeights: number[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const w of used.length ? used : [400]) out[w] = matchWeight(toWeights, w) ?? w;
  return out;
}

/** 把元素上的字重 class 按映射改（基线与 md: / max-md: 各槽分别改）；元素自己没写字重、落点不是 400 时写上落点 */
function remapWeight(el: Element, map: Record<number, number>): void {
  const cls = classesOf(el);
  let own = false;
  const next = cls.map((c) => {
    const w = WEIGHT_CLASS[bareOf(c)];
    if (w === undefined) return c;
    own = true;
    const to = map[w];
    if (to === undefined || to === w) return c;
    return c.slice(0, c.lastIndexOf(":") + 1) + CLASS_OF_WEIGHT[to]!;
  });
  if (!own) {
    const inherited = weightOf(el)[0] ?? 400;
    const to = map[inherited];
    if (to !== undefined && to !== inherited) next.push(CLASS_OF_WEIGHT[to]!);
  }
  const v = [...new Set(next)].join(" ");
  if (v !== cls.join(" ")) el.setAttribute("class", v);
}

/**
 * 批量替换（单趟扫描：先把三处的目标全采集，再逐个改，同一处不会被两条计划重复命中）：
 *   1. 主题块字体段之外 `--font-x` 的第一个家族是 from → 换成 to，用 `font-x` 的元素按字重映射改字重；
 *   2. 元素 class `font-['From']` → `font-<to.token>`，同元素的字重按映射改；
 *   3. 页面样式里 `font-family:` 的第一个家族是 from → 换成 to；字体清单 meta 里的 from 换成 to。
 * @font-face 块（字体的声明处）一律不动。直接改 doc，返回改了几处。
 */
export function replaceFonts(doc: Document, plans: ReplacePlan[]): number {
  if (!plans.length) return 0;
  const planOf = (family: string) => plans.find((p) => sameFamilyName(p.from, family));
  const theme = doc.querySelector('[data-pt-id="theme"]');
  const seg = splitSegment(theme?.textContent ?? "");
  let count = 0;
  // 采集
  const tokenHits: { token: string; plan: ReplacePlan }[] = [];
  for (const [token, fam] of themeTokenFamilies(seg.rest, theme?.textContent ?? "")) {
    const p = planOf(fam);
    if (p) tokenHits.push({ token, plan: p });
  }
  const body = doc.body;
  const all = body ? Array.from(body.querySelectorAll("[class]")) : [];
  const classHits: { el: Element; cls: string; plan: ReplacePlan }[] = [];
  const tokenEls: { el: Element; plan: ReplacePlan }[] = [];
  for (const el of all) {
    for (const c of classesOf(el)) {
      const fam = arbitraryFamilyOf(c);
      const p = fam ? planOf(fam) : undefined;
      if (p) classHits.push({ el, cls: c, plan: p });
      const tk = tokenHits.find((h) => bareOf(c) === `font-${h.token}`);
      if (tk) tokenEls.push({ el, plan: tk.plan });
    }
  }
  // 1 + 3：主题文本（字体段之外；字体段原样留在原位）
  if (theme) {
    const transform = (text: string) =>
      text
        .split(/(@font-face\s*\{[^}]*\}|\/\*[\s\S]*?\*\/)/)
        .map((part, i) => {
          if (i % 2 === 1) return part;
          const s = part.replace(/(--font-([a-z0-9-]+)\s*:\s*)([^;{}]+)(;)/gi, (m, pre: string, token: string, value: string, end: string) => {
            if (!tokenHits.some((h) => h.token === token.toLowerCase())) return m;
            const p = planOf(primaryFamilyOf(value));
            if (!p) return m;
            count++;
            return `${pre}${replacePrimaryFamily(value, p.to.family)}${end}`;
          });
          return s.replace(/((?:^|[;{\s])font-family\s*:\s*)([^;}]+)/gi, (m, pre: string, value: string) => {
            const p = planOf(primaryFamilyOf(value));
            if (!p) return m;
            count++;
            return `${pre}${replacePrimaryFamily(value, p.to.family)}`;
          });
        })
        .join("");
    const orig = theme.textContent ?? "";
    const at = seg.text ? orig.indexOf(seg.text) : -1;
    const rebuilt = at < 0 ? transform(orig) : transform(orig.slice(0, at)) + seg.text + transform(orig.slice(at + seg.text.length));
    if (rebuilt !== orig) theme.textContent = rebuilt;
  }
  // 2：元素 class
  for (const h of classHits) {
    const cls = classesOf(h.el).map((c) => (c === h.cls ? c.slice(0, c.lastIndexOf(":") + 1) + `font-${h.plan.to.token}` : c));
    h.el.setAttribute("class", [...new Set(cls)].join(" "));
    remapWeight(h.el, h.plan.weights);
    count++;
  }
  for (const h of tokenEls) remapWeight(h.el, h.plan.weights);
  // 3：字体清单
  const meta = doc.querySelector(`meta[name="${FONT_DEPENDENCIES_META}"]`);
  if (meta) {
    const entries = manifestOf(doc);
    let hit = false;
    const next = entries.map((e) => {
      const p = planOf(e.family);
      if (!p) return e;
      hit = true;
      const w = e.weight !== undefined ? (p.weights[e.weight] ?? e.weight) : undefined;
      return { ...e, family: p.to.family, ...(w !== undefined ? { weight: w } : {}) };
    });
    if (hit) {
      meta.setAttribute("content", JSON.stringify(next));
      count++;
    }
  }
  return count;
}

// ── 子集化用字（发布时） ────────────────────────────────────────

/** 语言包（照上游 languagePacks.ts）：页面里出现了这一类文字时，把这一段的常用字一起放进子集（访客输入、动态文字不至于缺字） */
const PACKS: { key: string; test: (cp: number) => boolean; ranges: [number, number][] }[] = [
  { key: "ascii", test: (cp) => cp >= 0x20 && cp <= 0x7e, ranges: [[0x20, 0x7e]] },
  { key: "latin-extended", test: (cp) => cp >= 0xa0 && cp <= 0x24f, ranges: [[0xa0, 0x24f]] },
  { key: "japanese-kana", test: (cp) => (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3000 && cp <= 0x303f), ranges: [[0x3000, 0x30ff], [0xff01, 0xff60]] },
  { key: "korean", test: (cp) => cp >= 0xac00 && cp <= 0xd7af, ranges: [[0x3130, 0x318f]] },
  { key: "arabic", test: (cp) => cp >= 0x600 && cp <= 0x6ff, ranges: [[0x600, 0x6ff]] },
  { key: "cjk-punct", test: (cp) => cp >= 0x4e00 && cp <= 0x9fff, ranges: [[0x3000, 0x303f], [0xff01, 0xff60]] },
];

/** 页面文字需要的语言包（ascii 恒在） */
export function languagePacksOf(text: string): string[] {
  const out = new Set(["ascii"]);
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    for (const p of PACKS) if (p.test(cp)) out.add(p.key);
  }
  return [...out];
}

/** 子集要保留的码点：页面实际用字 + 语言包的范围（汉字不整段放进来：只按实际用字，否则子集没有意义） */
export function subsetCodepoints(text: string): number[] {
  const set = new Set<number>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x20) set.add(cp);
  }
  for (const key of languagePacksOf(text)) for (const [a, b] of PACKS.find((p) => p.key === key)!.ranges) for (let cp = a; cp <= b; cp++) set.add(cp);
  return [...set].sort((a, b) => a - b);
}

/** 这款字体在页面上的别名 token：自己的 token + 主题块里（解完别名）第一个家族是它的别的 token */
function aliasTokens(sourceDoc: Document, token: string, family: string): Set<string> {
  const theme = themeText(sourceDoc);
  const rest = splitSegment(theme).rest;
  return new Set([token, ...[...themeTokenFamilies(rest, theme)].filter(([, f]) => sameFamilyName(f, family)).map(([t]) => t)]);
}

const usesFont = (tokens: Set<string>, family: string) => (el: Element) =>
  classesOf(el).some((c) => {
    const bare = bareOf(c);
    if (bare.startsWith("font-") && tokens.has(bare.slice(5))) return true;
    const fam = arbitraryFamilyOf(c);
    return !!fam && sameFamilyName(fam, family);
  });

/** 用到这款字体的元素（class 里有它的 `font-<token>`、主题块里第一个家族是它的别的 token（含 var 别名）、任意值 `font-['X']`；任何槽） */
export function elementsUsingFont(doc: Document, token: string, family: string): Element[] {
  const body = doc.body;
  if (!body) return [];
  return Array.from(body.querySelectorAll("[class]")).filter(usesFont(aliasTokens(doc, token, family), family));
}

/** 伪元素的任意值文字：`before:content-['★新品']`、`after:content-["…"]`（下划线是空格，`\_` 是下划线） */
function pseudoContent(el: Element): string {
  const out: string[] = [];
  for (const c of classesOf(el)) {
    // i18n-ignore：结构 · Tailwind content 任意值 class（没命中就是没有伪元素文字）
    const m = /(?:^|:)content-\[(?:'([^']*)'|"([^"]*)")\]$/.exec(c);
    if (m) out.push((m[1] ?? m[2] ?? "").replace(/(?<!\\)_/g, " ").replace(/\\_/g, "_"));
  }
  return out.join(" ");
}

/**
 * 某款字体在页面上覆盖的文字（子集化用）：用到这款字体的元素及其子孙的文字、属性里的可见文字（placeholder、alt、value、title）、
 * 伪元素的 content 任意值。「用到」= `font-<token>`、别名 token（`--font-brand: 'X'`、`--font-brand: var(--font-x)`，批量替换后常见）、任意值 `font-['X']`。
 * 页面样式里有 `font-family` 指向它（含 @layer base、var 别名；选择器对不上元素）、或它被设成全页默认（--font-sans 指向它、html / body 用了它）时取全页文字。
 * sourceDoc 看主题（别名、样式）；textDoc 是取字的文档（发布时用成品文档：库组件已展开），不给就是 sourceDoc。
 * Kumi 表单是独立页面嵌在 iframe 里（用表单自己的外观字体），页面的 @font-face 不作用到表单里，不收表单文案。
 */
export function textForFont(sourceDoc: Document, token: string, family: string, textDoc: Document = sourceDoc): string {
  const theme = themeText(sourceDoc);
  const rest = splitSegment(theme).rest;
  const tokens = aliasTokens(sourceDoc, token, family);
  const isDefault = tokens.has("sans") || new RegExp(`--font-sans\\s*:\\s*var\\(--font-(?:${[...tokens].map((t) => t.replace(/[^a-z0-9-]/g, "")).join("|")})\\)`, "i").test(rest);
  const inCss = cssDeclFamilies(rest, theme).some((f) => sameFamilyName(f, family)) || manifestOf(sourceDoc).some((e) => sameFamilyName(e.family, family));
  const body = textDoc.body;
  if (!body) return "";
  const extra = (root: Element) =>
    [root, ...Array.from(root.querySelectorAll("*"))]
      .flatMap((el) => [...["placeholder", "alt", "value", "title"].map((a) => el.getAttribute(a) ?? ""), pseudoContent(el)])
      .filter(Boolean)
      .join(" ");
  const uses = usesFont(tokens, family);
  if (isDefault || inCss || uses(textDoc.documentElement) || uses(body)) return `${textDoc.title ?? ""} ${body.textContent ?? ""} ${extra(body)}`;
  const roots = Array.from(body.querySelectorAll("[class]")).filter(uses);
  return roots.map((el) => `${el.textContent ?? ""} ${extra(el)}`).join(" ");
}
