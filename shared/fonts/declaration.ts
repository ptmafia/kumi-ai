/**
 * 落地页的字体声明（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「字体」；Task 5 遗留「设计规范的字体在服务端写不进页面」）。
 *
 * 编辑器包 @ptengine/lp-editor 的字体面板（`setFontFamilies`）把本页字体写成两处：
 *   1. 主题块（`<style data-pt-id="theme">`）开头的字体段 `/* lpx-fonts:start *\/ … /* lpx-fonts:end *\/`：
 *      上传 / 字体库字体的 `@font-face`（每个字重一行，行尾 `/* asset:<资产 id> *\/`）、`@theme { --font-<token>: '<家族>', <默认栈>; /* <来源> *\/ }`、
 *      缺字重的回退规则（fallbackRules）；
 *   2. `<head>` 里一条 Google `css2` 的 `<link rel="stylesheet">`（所有 Google 字体合成一条）。
 * 上游包是发布的 npm 包、没有导出这些函数，这里逐行照它的 dist（src/editor/fonts.ts 与 createEditor 里的 setFontFamiliesNow / googleLinkPatch）实现，
 * 服务端（建页、套用设计规范、企划交接、Agent 改字体）与编辑器宿主都用这一份；tests/fonts.test.ts 在测试里加载上游 dist 的同一段代码做往返对照，
 * 上游一改格式测试就红。只用 DOM 与字符串，浏览器与 jsdom 都能跑。
 *
 * 比上游多的一点：`declaredOf` 能把上传 / 字体库字体的 faces 从字体段里读回来（上游 `fontFamilies()` 的视图不带 faces，宿主只能自己记），
 * 于是 Kumi 能整份重写声明而不丢已有的自定义字体。
 */

export type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
export type FontStyle = "normal" | "italic";
export type FontFormat = "woff2" | "woff" | "ttf" | "otf";
export type FontSource = "upload" | "library" | "google";
export type FontFace = { assetId: string; weight: FontWeight; style: FontStyle; format: FontFormat; url: string };
export type FontFamilyInput = { source: "upload" | "library"; family: string; faces: FontFace[] } | { source: "google"; family: string; weights: FontWeight[] };
export type FontFamilyView = { token: string; family: string; source: FontSource; weights: FontWeight[] };
/** 字体段里的一项（带 faces） */
export type DeclaredFont = FontFamilyView & { faces: FontFace[] };

// i18n-ignore-start：以下是与上游包逐字一致的格式常量与正则（结构，与语言无关）
export const SEGMENT_START = "/* lpx-fonts:start */";
export const SEGMENT_END = "/* lpx-fonts:end */";
export const DEFAULT_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'Noto Sans', Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'";
export const GOOGLE_CSS2 = "https://fonts.googleapis.com/css2?";
export const FONT_WEIGHTS: readonly FontWeight[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const STYLES: readonly FontStyle[] = ["normal", "italic"];
export const FONT_FORMATS: readonly FontFormat[] = ["woff2", "woff", "ttf", "otf"];
export const CSS_FORMAT: Record<FontFormat, string> = { woff2: "woff2", woff: "woff", ttf: "truetype", otf: "opentype" };
const FORMAT_OF_CSS: Record<string, FontFormat> = { woff2: "woff2", woff: "woff", truetype: "ttf", opentype: "otf" };
export const WEIGHT_CLASS: Record<string, FontWeight> = {
  "font-thin": 100,
  "font-extralight": 200,
  "font-light": 300,
  "font-normal": 400,
  "font-medium": 500,
  "font-semibold": 600,
  "font-bold": 700,
  "font-extrabold": 800,
  "font-black": 900,
};
export const CLASS_OF_WEIGHT: Record<number, string> = Object.fromEntries(Object.entries(WEIGHT_CLASS).map(([cls, w]) => [w, cls]));
const RESERVED_TOKENS = new Set(["sans", "serif", "mono", ...Object.keys(WEIGHT_CLASS).map((c) => c.slice(5))]);
const UNSAFE = /['"\\<>{};\n\r]|\/\*|\*\//;
const THEME_PT_ID = "theme";
// i18n-ignore-end

/** 主题文本拆成字体段与其余部分；起止标记不成对时 ok = false（上游这时不读也不改字体段） */
export function splitSegment(theme: string): { ok: boolean; text: string; rest: string } {
  const start = theme.indexOf(SEGMENT_START);
  const end = theme.indexOf(SEGMENT_END);
  if (start < 0 && end < 0) return { ok: true, text: "", rest: theme };
  if (start < 0 || end < start) return { ok: false, text: "", rest: theme };
  let stop = end + SEGMENT_END.length;
  if (theme[stop] === "\n") stop += 1;
  return { ok: true, text: theme.slice(start, stop), rest: theme.slice(0, start) + theme.slice(stop) };
}

/** `<head>` 里的 Google css2 样式表链接 */
export function googleLinksOf(doc: Document): Element[] {
  const head = doc.head;
  if (!head) return [];
  return Array.from(head.querySelectorAll('link[rel="stylesheet"]')).filter((el) => (el.getAttribute("href") ?? "").startsWith(GOOGLE_CSS2));
}

export function sortWeights(weights: number[]): FontWeight[] {
  return [...new Set(weights)].sort((a, b) => a - b) as FontWeight[];
}

function googleWeightsOf(hrefs: string[]): Map<string, FontWeight[]> {
  const out = new Map<string, FontWeight[]>();
  for (const href of hrefs) {
    const query = href.slice(GOOGLE_CSS2.length);
    for (const part of query.split("&")) {
      if (!part.startsWith("family=")) continue;
      let spec: string;
      try {
        spec = decodeURIComponent(part.slice("family=".length).replace(/\+/g, " "));
      } catch {
        continue;
      }
      const [family = "", axis = ""] = spec.split(":");
      const weights = axis.startsWith("wght@") ? axis.slice(5).split(";").map(Number).filter((w) => (FONT_WEIGHTS as number[]).includes(w)) : [400];
      out.set(family, sortWeights(weights));
    }
  }
  return out;
}

const unquote = (value: string) => {
  const v = value.trim();
  return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
};
function declOf(block: string, name: string): string {
  const hit = new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;}]+)`).exec(block);
  return hit ? hit[1]!.trim() : "";
}

function parseSegment(segment: string, googleHrefs: string[]): DeclaredFont[] {
  const faces = new Map<string, FontFace[]>();
  for (const match of segment.matchAll(/@font-face\s*\{([^}]*)\}\s*(?:\/\*\s*asset:([^*]*)\*\/)?/g)) {
    const body = match[1]!;
    const family = unquote(declOf(body, "font-family"));
    const src = /url\(\s*(['"]?)([^'")]+)\1\s*\)\s*format\(\s*['"]?([a-z0-9]+)['"]?\s*\)/i.exec(body);
    const weight = Number(declOf(body, "font-weight"));
    const style = declOf(body, "font-style") || "normal";
    if (!family || !src || !(FONT_WEIGHTS as number[]).includes(weight)) continue;
    const list = faces.get(family) ?? [];
    list.push({ assetId: (match[2] ?? "").trim(), weight: weight as FontWeight, style: style as FontStyle, format: FORMAT_OF_CSS[src[3]!.toLowerCase()] ?? (src[3] as FontFormat), url: src[2]! });
    faces.set(family, list);
  }
  const google = googleWeightsOf(googleHrefs);
  const out: DeclaredFont[] = [];
  // i18n-ignore：结构 · 上游字体段的 token 行（来源标记是固定的 upload / library / google；没命中就不算本页字体）
  const decl = /--font-([a-z0-9-]+)\s*:\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")[^;]*;\s*\/\*\s*(upload|library|google)\s*\*\//g;
  for (const match of segment.matchAll(decl)) {
    const token = match[1]!;
    const family = unquote(match[2]!);
    const source = match[3] as FontSource;
    const own = source === "google" ? [] : (faces.get(family) ?? []);
    const weights = source === "google" ? (google.get(family) ?? []) : sortWeights(own.map((f) => f.weight));
    out.push({ token, family, source, faces: own, weights });
  }
  return out;
}

/** 主题文本 + Google 链接 → 本页字体（带 faces）；字体段标记不成对时 null */
export function readDeclared(theme: string, googleHrefs: string[]): DeclaredFont[] | null {
  const seg = splitSegment(theme);
  if (!seg.ok) return null;
  return seg.text ? parseSegment(seg.text, googleHrefs) : [];
}

export const viewOf = (declared: DeclaredFont[]): FontFamilyView[] => declared.map((d) => ({ token: d.token, family: d.family, source: d.source, weights: [...d.weights] }));

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));

/** 上游对单个 face 的校验（地址必须 https、不含引号括号等） */
export function validFace(face: unknown): boolean {
  if (!isObject(face) || !onlyKeys(face, ["assetId", "weight", "style", "format", "url"])) return false;
  const { assetId, weight, style, format, url } = face;
  return (
    typeof assetId === "string" &&
    assetId.length > 0 &&
    !UNSAFE.test(assetId) &&
    (FONT_WEIGHTS as unknown[]).includes(weight) &&
    (STYLES as unknown[]).includes(style) &&
    (FONT_FORMATS as unknown[]).includes(format) &&
    typeof url === "string" &&
    /^https:\/\/\S+$/.test(url) &&
    !/['"\\<>()]/.test(url)
  );
}

/**
 * 上游 `setFontFamilies` 的入参校验（返回第一处问题的位置，没问题 null）。
 * httpsOnly = false 时 face 地址允许 http（只给本地开发环境的服务端写入用：上游编辑器只认 https，生产的 KUMI_PUBLIC_URL 一定是 https）。
 */
export function inputProblem(families: unknown, o: { httpsOnly?: boolean } = {}): string | null {
  if (!Array.isArray(families)) return "families";
  const seen = new Set<string>();
  for (const [i, item] of families.entries()) {
    if (!isObject(item)) return `#${i}`;
    const { source, family } = item;
    if (typeof family !== "string" || family.trim().length === 0 || UNSAFE.test(family)) return `#${i}.family`;
    if (seen.has(family)) return `#${i}.family`;
    seen.add(family);
    if (source === "google") {
      if (!onlyKeys(item, ["source", "family", "weights"])) return `#${i}`;
      const { weights } = item;
      if (!Array.isArray(weights) || weights.length === 0) return `#${i}.weights`;
      if (!weights.every((w) => (FONT_WEIGHTS as unknown[]).includes(w))) return `#${i}.weights`;
    } else if (source === "upload" || source === "library") {
      if (!onlyKeys(item, ["source", "family", "faces"])) return `#${i}`;
      const { faces } = item;
      if (!Array.isArray(faces) || faces.length === 0) return `#${i}.faces`;
      const ok = (f: unknown) => validFace(o.httpsOnly === false && isObject(f) && typeof f.url === "string" ? { ...f, url: f.url.replace(/^http:\/\//, "https://") } : f);
      const index = faces.findIndex((face) => !ok(face));
      if (index >= 0) return `#${i}.faces[${index}]`;
    } else return `#${i}.source`;
  }
  return null;
}

function tokenBase(family: string): string {
  const base = family
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "font";
}
function takenTokens(rest: string): Set<string> {
  const out = new Set<string>();
  for (const match of rest.matchAll(/--font-([a-z0-9-]+)\s*:/gi)) {
    const token = match[1]!.toLowerCase();
    if (!token.includes("--")) out.add(token);
  }
  return out;
}

/** 现有声明 + 新的整份入参 → 新的声明（已有的家族保留 token 与顺序，新的追加在后、按家族名派 token） */
export function nextDeclared(current: DeclaredFont[], families: FontFamilyInput[], themeRest: string): DeclaredFont[] {
  const byFamily = new Map(families.map((f) => [f.family, f]));
  const kept = current.filter((d) => byFamily.has(d.family)).map((d) => d.family);
  const added = families.map((f) => f.family).filter((name) => !kept.includes(name));
  const taken = takenTokens(themeRest);
  for (const d of current) if (byFamily.has(d.family)) taken.add(d.token);
  const out: DeclaredFont[] = [];
  for (const name of [...kept, ...added]) {
    const input = byFamily.get(name)!;
    const existing = current.find((d) => d.family === name);
    let token = existing?.token;
    if (!token) {
      const base = tokenBase(name);
      token = base;
      for (let n = 2; taken.has(token) || RESERVED_TOKENS.has(token); n += 1) token = `${base}-${n}`;
      taken.add(token);
    }
    if (input.source === "google") out.push({ token, family: name, source: "google", faces: [], weights: sortWeights(input.weights) });
    else {
      const faces = [...input.faces].map((f) => ({ assetId: f.assetId, weight: f.weight, style: f.style, format: f.format, url: f.url })).sort((a, b) => a.weight - b.weight || a.style.localeCompare(b.style));
      out.push({ token, family: name, source: input.source, faces, weights: sortWeights(faces.map((f) => f.weight)) });
    }
  }
  return out;
}

const DEVICE_SLOTS = ["md", "max-md"];
const BUILTIN_FONTS = ["sans", "serif", "mono"];
const is = (selectors: string[]) => (selectors.length === 1 ? selectors[0]! : `:is(${selectors.join(", ")})`);
const anyOf = (classes: string[]) => is(classes.map((c) => `.${c}`));
const inSlot = (slot: string, cls: string) => `${slot}\\:${cls}`;
const containsAny = (classes: string[]) => is(classes.map((c) => `[class*="${c}"]`));

/** 缺字重的回退规则：用了这款字体没声明的字重时按默认栈显示（与上游一字不差） */
function fallbackRules(d: DeclaredFont, tokens: string[]): string[] {
  const missing = FONT_WEIGHTS.filter((w) => !d.weights.includes(w)).map((w) => CLASS_OF_WEIGHT[w]!);
  if (missing.length === 0) return [];
  const present = d.weights.map((w) => CLASS_OF_WEIGHT[w]!);
  const font = `font-${d.token}`;
  const own = `'${d.family}', ${DEFAULT_FONT_STACK}`;
  const others = [...BUILTIN_FONTS, ...tokens.filter((t) => t !== d.token)].map((t) => `font-${t}`);
  const anyFont = containsAny([font, ...others]);
  const otherFont = containsAny(others);
  const anyWeight = containsAny(Object.keys(WEIGHT_CLASS));
  const rule = (fonts: string[], weights: string[], keep: string, family: string, slot?: string) => {
    const f = `${anyOf(fonts)}:not(${keep})`;
    const w = is(weights);
    const selector = [`${f}${w}`, `${f} ${w}:not(${anyFont}):not(${f} ${otherFont} *)`, `${w} ${f}:not(${anyWeight}):not(${w} ${anyWeight} *)`].join(", ");
    return slot ? `${selector} { @variant ${slot} { font-family: ${family}; } }` : `${selector} { font-family: ${family}; }`;
  };
  const miss = missing.map((m) => `.${m}`);
  const swapped = anyOf(DEVICE_SLOTS.flatMap((slot) => others.map((c) => inSlot(slot, c))));
  const lines = [rule([font], miss, swapped, DEFAULT_FONT_STACK)];
  for (const slot of DEVICE_SLOTS) {
    const fonts = [font, inSlot(slot, font)];
    const keep = anyOf(others.map((c) => inSlot(slot, c)));
    const slotMiss = missing.map((m) => `.${inSlot(slot, m)}`);
    lines.push(rule(fonts, [...miss, ...slotMiss], keep, DEFAULT_FONT_STACK, slot));
    if (present.length === 0) continue;
    const restored = `${is(miss)}${anyOf(present.map((p) => inSlot(slot, p)))}`;
    lines.push(rule(fonts, [restored], keep, own, slot));
  }
  return lines;
}

/** 声明 → 字体段文本（没有字体时空串） */
export function segmentText(declared: DeclaredFont[]): string {
  if (declared.length === 0) return "";
  const lines = [SEGMENT_START];
  for (const d of declared)
    for (const f of d.faces)
      lines.push(`@font-face { font-family: '${d.family}'; src: url('${f.url}') format('${CSS_FORMAT[f.format]}'); font-weight: ${f.weight}; font-style: ${f.style}; font-display: swap; } /* asset:${f.assetId} */`);
  lines.push("@theme {");
  for (const d of declared) lines.push(`--font-${d.token}: '${d.family}', ${DEFAULT_FONT_STACK}; /* ${d.source} */`);
  lines.push("}");
  const tokens = declared.map((d) => d.token);
  for (const d of declared) lines.push(...fallbackRules(d, tokens));
  lines.push(SEGMENT_END);
  return `${lines.join("\n")}\n`;
}

/** 声明里的 Google 字体合成的 css2 地址（没有 Google 字体 null） */
export function googleHref(declared: DeclaredFont[]): string | null {
  const google = declared.filter((d) => d.source === "google");
  if (google.length === 0) return null;
  const families = google.map((d) => `family=${d.family.replace(/ /g, "+")}:wght@${d.weights.join(";")}`);
  return `${GOOGLE_CSS2}${families.join("&")}&display=swap`;
}

const themeElementOf = (doc: Document) => doc.querySelector(`[data-pt-id="${THEME_PT_ID}"]`);

/** 文档里现在的本页字体（带 faces）；字体段坏了 null */
export function declaredOf(doc: Document): DeclaredFont[] | null {
  const hrefs = googleLinksOf(doc).map((el) => el.getAttribute("href") ?? "");
  return readDeclared(themeElementOf(doc)?.textContent ?? "", hrefs);
}

/** 本页字体 → 能原样写回的整份入参（上传 / 字体库带上读回来的 faces） */
export function inputsOf(declared: DeclaredFont[]): FontFamilyInput[] {
  return declared.map((d) => (d.source === "google" ? { source: "google" as const, family: d.family, weights: [...d.weights] } : { source: d.source, family: d.family, faces: d.faces.map((f) => ({ ...f })) }));
}

/** 按 Google 链接的增删改 `<head>`（与上游 googleLinkPatch.apply 同样的位置：换掉第一条旧链接的位置，没有旧链接时插在主题块前，主题块不在 head 里时追加到 head 末尾） */
function patchGoogleLink(doc: Document, href: string | null): boolean {
  const head = doc.head;
  if (!head) return false;
  const old = googleLinksOf(doc);
  if (old.length === (href ? 1 : 0) && (old[0]?.getAttribute("href") ?? null) === href) return false;
  const first = old[0];
  if (href) {
    const added = doc.createElement("link");
    added.setAttribute("rel", "stylesheet");
    added.setAttribute("href", href);
    if (first) first.parentNode!.insertBefore(added, first);
    else {
      const before = themeElementOf(doc);
      if (before?.parentNode === head) head.insertBefore(added, before);
      else head.appendChild(added);
    }
  }
  for (const el of old) el.remove();
  return true;
}

export type SetFontsResult = { ok: true; changed: boolean; declared: DeclaredFont[] } | { ok: false; problem: string };

/**
 * 在文档上整份设置本页字体（与上游 setFontFamiliesNow 同一结果，不含「还有元素在用的字体被移除时去掉引用」——
 * 在用的字体被移除时这里报 in_use，由调用方决定；Kumi 的服务端写入只增不删）。直接改 doc；changed = 主题块或 head 有变化。
 */
export function setFontFamiliesOn(doc: Document, families: FontFamilyInput[], o: { httpsOnly?: boolean } = {}): SetFontsResult {
  const problem = inputProblem(families, o);
  if (problem) return { ok: false, problem };
  const theme = themeElementOf(doc);
  const themeText = theme?.textContent ?? "";
  const segment = splitSegment(themeText);
  const current = segment.ok ? (declaredOf(doc) ?? []) : [];
  const next = nextDeclared(current, families, segment.rest);
  const nextTheme = segmentText(next) + segment.rest;
  let changed = false;
  if (theme && nextTheme !== themeText) {
    theme.textContent = nextTheme;
    changed = true;
  }
  if (patchGoogleLink(doc, googleHref(next))) changed = true;
  return { ok: true, changed, declared: next };
}

/** 名称不分大小写、多个空白当一个 */
export const sameFamilyName = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * 在现有声明上加字体（同名的 Google 字体字重取并集、上传 / 字体库合并 faces；新加的排在后面，已有的不动），返回整份入参。
 * 与上游宿主 declareWith 的合并规则一致（顺序上 Kumi 把新加的放后面：已有字体的 token 不变，回退规则顺序稳定）。
 */
export function declareWith(current: DeclaredFont[], additions: FontFamilyInput[]): FontFamilyInput[] {
  const out = inputsOf(current);
  for (const add of additions) {
    const i = out.findIndex((x) => sameFamilyName(x.family, add.family));
    if (i < 0) {
      out.push(add);
      continue;
    }
    const cur = out[i]!;
    if (cur.source === "google" && add.source === "google") out[i] = { ...cur, weights: sortWeights([...cur.weights, ...add.weights]) };
    else if (cur.source !== "google" && add.source !== "google") {
      const faces = [...cur.faces];
      for (const f of add.faces) if (!faces.some((x) => x.assetId === f.assetId && x.weight === f.weight && x.style === f.style)) faces.push(f);
      out[i] = { ...cur, faces };
    } else out[i] = { ...add, family: cur.family } as FontFamilyInput;
  }
  return out;
}
