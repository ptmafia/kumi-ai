/**
 * 设计规范 → 落地页主题 / 表单外观（设计 §4「映射到主题」，照 Ptengine frontend-base v4/editor-host/designSpecTheme.ts）。纯函数，前后端共用。
 *
 * - 颜色：按占比降序（同占比保持原序）、重复 hex 取先出现的 → `--color-brand-1…N`（注释「名称 · 用途」）；
 *   末尾追加别名 `--color-primary: var(--color-brand-1)`，以及 `--color-accent`（规范原序里第一个名称 / 用途命中 CTA 的颜色所在的 brand-N；没命中不出）。
 * - 写进主题块（`@theme { … }`）：同名 token 就地覆盖（连同行尾注释），新 token 追加在块末尾，其余原样保留；
 *   同一套规范重复套用结果不变（幂等）。
 * - 字体：规范里的字体名（去重）；Google 目录里有的由编辑器声明、字体库里有的绑定（字体资产在 Task 12），都没有的报「未命中」。
 * - 表单外观：强调色取 CTA 色（没有就主色），背景 / 文字取名称或用途命中「背景」「文字」的颜色，字体取正文（没有就第一个）。
 */
import { normalizeHex, specFamilies, type DesignSpecColor, type DesignSpecFields } from "./schema.ts";

/**
 * 颜色角色（照 frontend-base ai/new/design/designSpecRoles.ts ROLE_RE）：按规范里颜色的名称与用途认 CTA / 背景 / 文字。
 * i18n-ignore：快路——认规范里写的颜色角色（中日英常见写法）；没命中只是不出 accent / 表单不填背景与文字色，主色照常映射
 */
export const ROLE_RE = {
  // i18n-ignore：快路，见上（没命中只是不出 accent）
  cta: /cta|call[\s-]?to[\s-]?action|按钮|按鈕|ボタン|button|行动|行動/i,
  // i18n-ignore：快路，见上（没命中表单背景留默认）
  background: /背景|底色|background|surface/i,
  // i18n-ignore：快路，见上（没命中表单文字色留默认）
  text: /文字|正文|本文|テキスト|body\s*text|text\s*colou?r|foreground/i,
} as const;
/** 正文字体（表单字体取它）。i18n-ignore：快路——认字体角色；没命中就取第一个字体 */
const BODY_FONT_RE = /body|正文|本文/i;

export type ThemeToken = { name: string; value: string; comment: string };

/**
 * 规范 → brand-N token：占比降序（稳定排序，同占比保持原序）、重复 hex 取先出现的；末尾追加 primary 与 accent 别名。
 * 不合法的 hex 丢掉。没有颜色返回空数组。
 */
export function specToBrandTokens(spec: Pick<DesignSpecFields, "colors">): ThemeToken[] {
  const colors = spec.colors.flatMap((c) => {
    const hex = normalizeHex(c.hex);
    return hex ? [{ ...c, hex }] : [];
  });
  const sorted = colors.map((c, i) => [c, i] as const).sort((a, b) => b[0].percentage - a[0].percentage || a[1] - b[1]).map(([c]) => c);
  const seen = new Set<string>();
  const tokens: ThemeToken[] = sorted
    .filter((c) => !seen.has(c.hex) && !!seen.add(c.hex))
    .map((c, i) => ({ name: `brand-${i + 1}`, value: c.hex, comment: commentOf(c) }));
  if (!tokens.length) return tokens;
  const cta = colors.find((c) => ROLE_RE.cta.test(`${c.name} ${c.usage}`));
  const ctaIdx = cta ? tokens.findIndex((t) => t.value === cta.hex) : -1;
  return [...tokens, { name: "primary", value: "var(--color-brand-1)", comment: "" }, ...(ctaIdx >= 0 ? [{ name: "accent", value: `var(--color-brand-${ctaIdx + 1})`, comment: "" }] : [])];
}

/** 注释「名称 · 用途」：去掉会提前结束注释的 *\/、换行与花括号（主题块是 CSS） */
function commentOf(c: Pick<DesignSpecColor, "name" | "usage">): string {
  return [c.name, c.usage]
    .filter(Boolean)
    .join(" · ")
    .replace(/\*\//g, "* /")
    .replace(/[{}<>\r\n]+/g, " ")
    .trim()
    .slice(0, 120);
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 把 token 合进主题块文本（`@theme { … }`）：同名的就地换值（连行尾注释一起），新的追加在最后一个 } 之前；其余原样保留。
 * 主题块没有 } 时（坏了）原样返回。
 */
export function mergeThemeTokens(theme: string, tokens: ThemeToken[]): string {
  let out = theme;
  for (const t of tokens) {
    const line = `--color-${t.name}: ${t.value};${t.comment ? ` /* ${t.comment} */` : ""}`;
    const existing = new RegExp(`--color-${escRe(t.name)}\\s*:[^;]*;[ \\t]*(?:/\\*[\\s\\S]*?\\*/)?`);
    if (existing.test(out)) {
      out = out.replace(existing, () => line);
      continue;
    }
    const close = themeBlockEnd(out);
    if (close < 0) continue;
    const head = out.slice(0, close).replace(/\s*$/, "");
    out = `${head}\n  ${line}\n${out.slice(close)}`;
  }
  return out;
}

/**
 * `@theme { … }` 的收尾 } 的位置（按花括号配对；块后面可能还有字体段的 @font-face）。没有 @theme 时退回最后一个 }；坏了 -1。
 */
function themeBlockEnd(text: string): number {
  const at = text.indexOf("@theme");
  if (at < 0) return text.lastIndexOf("}");
  const open = text.indexOf("{", at);
  if (open < 0) return -1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

/** 主题块套上规范的颜色：返回新的主题文本与有没有变化（同一套规范再套一次 changed = false） */
export function themeWithSpec(theme: string, spec: Pick<DesignSpecFields, "colors">): { theme: string; changed: boolean; tokens: ThemeToken[] } {
  const tokens = specToBrandTokens(spec);
  // 这套规范没有 CTA 色，而主题里的 accent 是上次套规范时指向某个 brand-N 的：brand 编号已经换了，改指 brand-1（用户自己写的 accent 不动）
  if (tokens.length && !tokens.some((t) => t.name === "accent") && /--color-accent\s*:\s*var\(--color-brand-\d+\)/.test(theme)) tokens.push({ name: "accent", value: "var(--color-brand-1)", comment: "" });
  const next = tokens.length ? mergeThemeTokens(theme, tokens) : theme;
  return { theme: next, changed: next !== theme, tokens };
}

/** 落地页源里的主题块文本（`<style data-pt-id="theme">` 的内容）；找不到 null */
export function themeOfSource(source: string): string | null {
  const m = /<style\b[^>]*\bdata-pt-id=["']theme["'][^>]*>([\s\S]*?)<\/style>/i.exec(source);
  return m ? m[1]! : null;
}

/** 规范要声明的字体名（去重）：编辑器按 Google 目录 / 字体库逐个认，都没有的报未命中 */
export const specFontFamilies = (spec: Pick<DesignSpecFields, "fonts">): string[] => specFamilies(spec);

/** 名称不分大小写、多个空白当一个 */
export const sameFamily = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * 字体分三类（设计 §4）：Google 目录里有的 → 声明；字体库里有的 → 绑定（字体资产是 Task 12，这里只留接口）；都没有 → 未命中。
 * 已经在本页声明过的不再重复。
 */
export function planFonts(wanted: string[], o: { google: (family: string) => string | null; library?: (family: string) => boolean; declared: string[] }): { google: string[]; library: string[]; missed: string[] } {
  const out = { google: [] as string[], library: [] as string[], missed: [] as string[] };
  for (const name of wanted) {
    if (o.declared.some((d) => sameFamily(d, name))) continue;
    const g = o.google(name);
    if (g) out.google.push(g);
    else if (o.library?.(name)) out.library.push(name);
    else out.missed.push(name);
  }
  return out;
}

export type FormThemePatch = { accent?: string; background?: string; foreground?: string; fontFamily?: string };

/** 规范 → 表单外观：强调色 = CTA 色（没有就占比最大的），背景 / 文字 = 命中角色的颜色，字体 = 正文字体（没有就第一个） */
export function specToFormTheme(spec: Pick<DesignSpecFields, "colors" | "fonts">): FormThemePatch {
  const colors = spec.colors.flatMap((c) => {
    const hex = normalizeHex(c.hex);
    return hex ? [{ ...c, hex }] : [];
  });
  const out: FormThemePatch = {};
  const label = (c: DesignSpecColor) => `${c.name} ${c.usage}`;
  const cta = colors.find((c) => ROLE_RE.cta.test(label(c)));
  const top = [...colors].sort((a, b) => b.percentage - a.percentage)[0];
  const bg = colors.find((c) => ROLE_RE.background.test(label(c)));
  const fg = colors.find((c) => ROLE_RE.text.test(label(c)) && c !== bg);
  const accent = cta ?? (top && top !== bg && top !== fg ? top : colors.find((c) => c !== bg && c !== fg));
  if (accent) out.accent = accent.hex;
  if (bg) out.background = bg.hex;
  if (fg) out.foreground = fg.hex;
  const body = spec.fonts.find((f) => BODY_FONT_RE.test(f.role) && f.family.trim()) ?? spec.fonts.find((f) => f.family.trim());
  if (body) out.fontFamily = body.family.trim();
  return out;
}
