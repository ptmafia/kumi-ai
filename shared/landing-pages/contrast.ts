/**
 * 文字对比度（WCAG 2.x）的静态检查：按元素上的颜色 class 与主题块的 token 算，不渲染（jsdom 与浏览器都能跑）。
 * 站内触达的发布前检查（server/onsite/envelope.ts，计划 2026-11-22-ptengine-native Task 27）在用；落地页的页面检查以后要加同一条规则时引用这里。
 */
/** #rgb / #rrggbb / #rrggbbaa → [r, g, b, a]（0–255, 0–1）；认不出 null */
export function parseHex(v: string): [number, number, number, number] | null {
  const s = v.trim().replace(/^#/, "");
  // i18n-ignore：结构 · 十六进制颜色（与语言无关）
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return null;
  const full = s.length <= 4 ? s.replace(/./g, (x) => x + x) : s;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
}
const channel = (c: number) => {
  const x = c / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
export const relativeLuminance = ([r, g, b]: readonly number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
export function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
/** 前景（带透明度）叠在背景上 */
export const blend = (fg: readonly number[], bg: readonly number[], alpha: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(fg[i]! * alpha + bg[i]! * (1 - alpha))) as [number, number, number];
export const toHex = (c: readonly number[]) => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

/** 把文字色往深（或浅）调到对比度够为止（「一键加深」）：保持色相，混黑或混白，步进 5% */
export function fixedTextColor(fg: string, bg: string, min: number): string | null {
  const f = parseHex(fg);
  const b = parseHex(bg);
  if (!f || !b) return null;
  const towardBlack = relativeLuminance(b) > 0.4;
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const target = towardBlack ? [0, 0, 0] : [255, 255, 255];
    const c = blend(target, f, t);
    if (contrastRatio(c, b) >= min) return toHex(c);
  }
  return toHex(towardBlack ? [0, 0, 0] : [255, 255, 255]);
}

/** 主题块里的颜色 token（--color-x: #hex 或 var(--color-y)），解析出最终的 hex */
export function themeColors(theme: string): Map<string, string> {
  const raw = new Map<string, string>();
  // i18n-ignore：结构 · 主题块里的颜色 token 声明（与语言无关）
  for (const m of theme.matchAll(/--color-([a-z0-9-]+)\s*:\s*([^;]+);/gi)) raw.set(m[1]!.toLowerCase(), m[2]!.trim());
  const out = new Map<string, string>();
  const resolve = (name: string, depth = 0): string | null => {
    const v = raw.get(name);
    if (!v || depth > 6) return null;
    // i18n-ignore：结构 · var(--color-x) 引用（与语言无关）
    const ref = /^var\(\s*--color-([a-z0-9-]+)\s*\)$/i.exec(v);
    if (ref) return resolve(ref[1]!.toLowerCase(), depth + 1);
    return parseHex(v) ? v : null;
  };
  for (const k of raw.keys()) {
    const v = resolve(k);
    if (v) out.set(k, v);
  }
  return out;
}

/** 一个元素上某类颜色 class（text- / bg-）的取值：主题 token（可带 /透明度）或任意值 [#hex]；不是颜色（text-xl 这类）或认不出 null */
export function colorClassOf(el: Element, prefix: "text" | "bg", colors: Map<string, string>): { hex: string; alpha: number; cls: string } | null {
  const classes = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  // 后写的赢（同一端的基线 class；带 md: / max-md: 的分端值按 PC 读 md:，没有就基线）
  let hit: { hex: string; alpha: number; cls: string } | null = null;
  for (const cls of classes) {
    const bare = cls.replace(/^md:/, "");
    if (bare.startsWith("max-md:") || bare.includes(":")) continue;
    if (!bare.startsWith(`${prefix}-`)) continue;
    const body = bare.slice(prefix.length + 1);
    const [name, alphaRaw] = body.split("/");
    const alpha = alphaRaw ? Math.min(1, Math.max(0, Number(alphaRaw) / 100)) : 1;
    // i18n-ignore：结构 · 任意值颜色 [#hex]（与语言无关）
    const arb = /^\[(#[0-9a-f]{3,8})\]$/i.exec(name ?? "");
    const hex = arb ? arb[1]! : name === "white" ? "#ffffff" : name === "black" ? "#000000" : colors.get((name ?? "").toLowerCase()) ?? null;
    if (hex && parseHex(hex) && Number.isFinite(alpha)) hit = { hex, alpha, cls };
  }
  return hit;
}

/** 大字（WCAG：≥ 24px，或 ≥ 18.66px 且粗体）只要 3:1 */
// i18n-ignore：结构 · Tailwind 字号 / 字重 class（与语言无关；没命中就按正文 4.5:1 算）
const LARGE_TEXT = /^(?:md:)?text-(?:2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)$/;
// i18n-ignore：结构 · 字重 class（没命中就按不是粗体算）
const BOLD = /^(?:md:)?font-(?:bold|extrabold|black|semibold)$/;
// i18n-ignore：结构 · 字号 class（没命中就按不是大字算）
const LARGE_BOLD = /^(?:md:)?text-xl$/;

export type ContrastProblem = { ptId: string; ratio: number; min: number; text: string; fg: string; bg: string; cls: string | null };

/**
 * 文字对比度（静态，按 class 与主题算，不渲染）：每个有字的叶子（文字 / 按钮），文字色 = 自己或最近祖先的 text- 颜色（没有用主题 ink，再没有黑），
 * 背景 = 自己或最近祖先的 bg- 颜色（半透明的叠在更外层上），到根还没有就用弹窗盒子的背景（信封 bg 是纯色时，否则白）。
 * 低于 4.5:1（大字 3:1）的报出来。认不出的颜色（渐变、图片背景）跳过，不报错也不误报。
 */
export function contrastProblems(doc: Document, boxBg: string): ContrastProblem[] {
  const theme = doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "";
  const colors = themeColors(theme);
  const fallbackBg = parseHex(boxBg) ? boxBg : "#ffffff";
  const out: ContrastProblem[] = [];
  const leaves = Array.from(doc.body.querySelectorAll('[data-pt-type="text"], [data-pt-type="button"]')).filter((el) => !el.closest('[data-pt-component="lib"]'));
  for (const el of leaves) {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || text === "×") continue;
    let fg: { hex: string; alpha: number; cls: string } | null = null;
    for (let n: Element | null = el; n && !fg; n = n.parentElement) fg = colorClassOf(n, "text", colors);
    const fgHex = fg?.hex ?? colors.get("ink") ?? "#000000";
    // 背景：由近到远收集半透明层，直到遇到不透明的
    const layers: { hex: string; alpha: number }[] = [];
    let opaque: string | null = null;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const bg = colorClassOf(n, "bg", colors);
      if (!bg) continue;
      const a = (parseHex(bg.hex)?.[3] ?? 1) * bg.alpha;
      if (a >= 0.999) {
        opaque = bg.hex;
        break;
      }
      layers.push({ hex: bg.hex, alpha: a });
    }
    let base = parseHex(opaque ?? fallbackBg)!.slice(0, 3);
    for (const l of layers.reverse()) base = blend(parseHex(l.hex)!, base, l.alpha);
    const fgRgb = parseHex(fgHex)!;
    const shown = blend(fgRgb, base, (fg?.alpha ?? 1) * fgRgb[3]);
    const ratio = Math.round(contrastRatio(shown, base) * 10) / 10;
    const classes = (el.getAttribute("class") ?? "").split(/\s+/);
    const large = classes.some((c) => LARGE_TEXT.test(c)) || (classes.some((c) => LARGE_BOLD.test(c)) && classes.some((c) => BOLD.test(c)));
    const min = large ? 3 : 4.5;
    if (ratio < min) out.push({ ptId: el.getAttribute("data-pt-id") ?? "", ratio, min, text: text.slice(0, 40), fg: toHex(shown), bg: toHex(base), cls: el === null ? null : (colorClassOf(el, "text", colors)?.cls ?? null) });
  }
  return out;
}

