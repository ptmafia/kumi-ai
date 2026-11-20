/**
 * 设计规范的解析（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4「解析」；规则照 mastra studio-asset-generator/kinds/design-spec.ts）。
 *
 * 官网地址：safeFetch 取 HTML（手动跟最多 3 次跳转，每一跳都过 safeFetch 的内网检查）与外链样式表（最多 8 个），jsdom 统计：
 *   - 颜色：color / background / border / fill / stroke / outline 等声明与行内 style 里出现的颜色，按选择器作用面加权
 *     （选择器在页面里命中的元素数；html / body / :root 上的背景、文字算大面；背景比文字、文字比边框权重高；悬停等状态打折）；
 *     自定义属性按被 var() 引用的次数加权。#rgb / rgb() / hsl() / white / black 都归一成 #RRGGBB，透明度低的不算。
 *   - 字体：h1–h3 与 body / p 上的 font-family（第一个非通用字体名）、@font-face 与 Google Fonts 链接里的字体；图标字体不算。
 *   - Logo 候选：含 logo 字样的 img、header / nav 里的 img、网站图标、og:image（SVG 与 data: 地址存不成图片资产，不进候选）。
 * 然后 completeOnce（模型能看图时附上 og:image 与前两个 Logo 候选图）按规则生成；服务端再校验一遍（sanitizeParsed）：
 *   hex 只能取自候选、去重、最多 8 色、占比整数合计 100（不是就按比例重分）、字体名只能取自候选、Logo 地址逐字取自候选、禁用 3–5 条。
 * 品牌手册（PDF / 图片）：浏览器端抽出 PDF 文字、把首页渲染成图（src/features/design-spec/pdf.ts），文字存对象存储、图存图片资产；
 *   这里把文字与图交给模型；文字里写了 hex 时颜色只能取自这些 hex，没写时按图估（说明里提醒核对）。
 * 没解析到样式（颜色候选为空）直接失败、不调模型；页面靠脚本渲染时照常生成，说明里写「只解析到静态样式，建议核对」。
 *
 * 一律是后台任务（定时任务种类 design_spec_parse，键 = 规范 id；照 server/landing-pages/seo-ai.ts）：发起只把状态改成 generating 并建任务，
 * worker 认领执行，节点挂了心跳过期换节点重跑；做完用 updateAsset 写内容（存一版，状态 generated），失败写 failed 与原因。
 */
import { JSDOM } from "jsdom";
import { repo } from "../db/data-source.ts";
import { AssetDesignSpecs, Assets } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { normalizeHex, normalizeSpec, type DesignSpecFields, type DesignSpecSource } from "../../shared/design-spec/schema.ts";
import { sameFamily } from "../../shared/design-spec/theme.ts";

export const PARSE_JOB = "design_spec_parse";
/** 一次解析最长（取页面与样式 ≤ 40 秒 + 模型 ≤ 90 秒 + 存 Logo） */
export const PARSE_TIMEOUT_MS = 4 * 60_000;
const HTML_MAX = 2 * 1024 * 1024;
const CSS_MAX = 600 * 1024;
const CSS_TOTAL_MAX = 1_500_000;
const SHEETS_MAX = 8;
const COLOR_CANDIDATES = 24;
const FONT_CANDIDATES = 12;
const LOGO_CANDIDATES = 8;
/** 作用面统计的预算（见 extractCandidates） */
const SURFACE_BUDGET_MS = 1500;
const SURFACE_MAX_SELECTORS = 1500;
const SURFACE_MAX_ELEMENTS = 5000;

// ── 取页面 ────────────────────────────────────────────────────────────

/** 读响应正文（超过上限就截断并中止连接） */
async function readText(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

/** GET 一个地址：safeFetch 不跟跳转，这里手动跟最多 3 次（每一跳都重新检查地址） */
async function get(url: string, o: { accept: string; max: number; timeoutMs: number; signal?: AbortSignal }): Promise<{ text: string; url: string; type: string }> {
  const { safeFetch } = await import("../network.ts");
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await safeFetch(cur, { timeoutMs: o.timeoutMs, headers: { accept: o.accept, "user-agent": "Mozilla/5.0 (compatible; KumiDesignSpec/1.0)" }, ...(o.signal ? { signal: o.signal } : {}) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel().catch(() => undefined);
      cur = new URL(res.headers.get("location")!, cur).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error(`HTTP ${res.status}`), { httpStatus: res.status });
    }
    return { text: await readText(res, o.max), url: cur, type: res.headers.get("content-type") ?? "" };
  }
  throw new Error("too many redirects");
}

/** 官网首页 + 外链样式表（取不到的样式表跳过） */
export async function fetchSite(url: string, signal?: AbortSignal): Promise<{ html: string; url: string; css: string[] }> {
  const page = await get(url, { accept: "text/html,application/xhtml+xml", max: HTML_MAX, timeoutMs: 15_000, ...(signal ? { signal } : {}) });
  // i18n-ignore：结构——响应的内容类型（与语言无关）；没命中就当不是网页
  if (page.type && !/html|xml|text\/plain/i.test(page.type)) throw Object.assign(new Error("not html"), { notHtml: true });
  const doc = new JSDOM(page.text).window.document;
  const hrefs = Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))
    .map((l) => l.getAttribute("href")!)
    .filter((h) => !/^data:/i.test(h))
    .map((h) => {
      try {
        return new URL(h, page.url).toString();
      } catch {
        return null;
      }
    })
    .filter((h): h is string => !!h && /^https?:/i.test(h))
    // Google Fonts 的样式表只有 @font-face：字体名从链接里读，不取
    .filter((h) => !h.startsWith("https://fonts.googleapis.com/"))
    .slice(0, SHEETS_MAX);
  let total = 0;
  const css: string[] = [];
  const got = await Promise.allSettled(hrefs.map((h) => get(h, { accept: "text/css,*/*;q=0.1", max: CSS_MAX, timeoutMs: 10_000, ...(signal ? { signal } : {}) })));
  for (const g of got) {
    if (g.status !== "fulfilled") continue;
    if (total + g.value.text.length > CSS_TOTAL_MAX) break;
    total += g.value.text.length;
    css.push(g.value.text);
  }
  return { html: page.text, url: page.url, css };
}

// ── 统计 ──────────────────────────────────────────────────────────────

export type SiteCandidates = {
  /** 颜色候选（按加权频次降序） */
  colors: { hex: string; weight: number }[];
  /** 字体候选：名字与用在哪（heading / body / face / google） */
  fonts: { family: string; roles: string[] }[];
  /** Logo 候选（绝对地址，按可能性排序）与来由 */
  logos: { url: string; why: string }[];
  title: string;
  siteName: string;
  description: string;
  ogImage: string | null;
  /** 页面像是靠脚本渲染的（正文几乎没有字、有 app 根节点或大量脚本） */
  scriptRendered: boolean;
  /** 页面正文开头（给模型判断品牌名、语气） */
  text: string;
};

/** CSS 颜色关键字里常用来做底色 / 文字色的两个（服务端不写色值字面量，按短写展开） */
const NAMED: Record<string, string> = { white: normalizeHex("fff")!, black: normalizeHex("000")! };
const GENERIC_FONTS = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong", "-apple-system", "blinkmacsystemfont", "inherit", "initial", "unset", "revert", "var", "apple color emoji", "segoe ui emoji", "segoe ui symbol", "noto color emoji"]);
// i18n-ignore：结构——图标字体的名字（与语言无关）；没命中只是多一个字体候选
const ICON_FONT = /awesome|icomoon|material.?(icons|symbols)|glyphicons|ionicons|feather|remixicon|bootstrap-icons|fontello|swiper-icons|slick/i;
// i18n-ignore：结构——CSS 属性名（与语言无关）；没命中只是少算一个声明
const COLOR_PROPS = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|fill|stroke|text-decoration-color|caret-color|column-rule-color)$/;

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${hex2(f(0) * 255)}${hex2(f(8) * 255)}${hex2(f(4) * 255)}`.toUpperCase();
}

/** 一个声明值里出现的颜色（#RRGGBB）；透明度 < 0.3 的不算 */
export function colorsIn(value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b/gi)) {
    const h = m[1]!;
    if (h.length === 8 && parseInt(h.slice(6), 16) / 255 < 0.3) continue;
    if (h.length === 4 && parseInt(h[3]! + h[3]!, 16) / 255 < 0.3) continue;
    const six = h.length === 8 ? h.slice(0, 6) : h.length === 4 ? h.slice(0, 3) : h;
    const n = normalizeHex(six);
    if (n) out.push(n);
  }
  for (const m of value.matchAll(/rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*\.?\d+)(%)?)?\s*\)/gi)) {
    const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (alpha < 0.3) continue;
    out.push(`#${hex2(Number(m[1]))}${hex2(Number(m[2]))}${hex2(Number(m[3]))}`.toUpperCase());
  }
  for (const m of value.matchAll(/hsla?\(\s*(\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%[\s,]+(\d+(?:\.\d+)?)%(?:\s*[,/]\s*(\d*\.?\d+)(%)?)?\s*\)/gi)) {
    const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (alpha < 0.3) continue;
    out.push(hslToHex(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  // i18n-ignore：结构——CSS 颜色关键字（与语言无关）；没命中只是少算这个颜色
  for (const m of value.matchAll(/(?:^|[\s,(])(white|black)(?=$|[\s,;)!])/gi)) out.push(NAMED[m[1]!.toLowerCase()]!);
  return out;
}

/** font-family 值 → 第一个不是通用名 / 图标字体的名字 */
export function firstFamily(value: string): string | null {
  for (const part of value.split(",")) {
    const name = part.trim().replace(/^['"]|['"]$/g, "").trim();
    if (!name || name.startsWith("var(") || GENERIC_FONTS.has(name.toLowerCase()) || ICON_FONT.test(name)) continue;
    return name.slice(0, 80);
  }
  return null;
}

/** font 简写里的字体部分（字号之后的那段） */
const familyOfShorthand = (v: string) => /(?:^|\s)[\d.]+(?:px|em|rem|pt|%|vw|vh)(?:\s*\/\s*[\d.a-z%]+)?\s+(.+)$/i.exec(v)?.[1] ?? "";

/** Google Fonts 链接里的字体名（css / css2 两种写法） */
function googleFamilies(href: string): string[] {
  try {
    const u = new URL(href);
    if (u.hostname !== "fonts.googleapis.com") return [];
    return u.searchParams.getAll("family").flatMap((f) => f.split("|")).map((f) => f.split(":")[0]!.replace(/\+/g, " ").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** 选择器在页面里命中几个元素（去掉伪类伪元素再查；查不了算 0） */
function matchCount(doc: Document, selector: string): number {
  const plain = selector.replace(/::?[a-z-]+(\([^)]*\))?/gi, "").trim();
  if (!plain) return 0;
  try {
    return doc.querySelectorAll(plain).length;
  } catch {
    return 0;
  }
}

// i18n-ignore：结构——CSS 选择器里的根元素（与语言无关）；没命中只是不按大面加权
const ROOT_SEL = /(^|[\s,>+~])(html|body|:root)(?=$|[\s,.#:[>+~])/i;
// i18n-ignore：结构——CSS 选择器里的状态伪类（与语言无关）；没命中只是不打折
const STATE_SEL = /:(hover|focus|active|visited|focus-visible|focus-within|disabled)/i;
const HEADING_SEL = /(^|[\s,>+~])h[1-3](?=$|[\s,.#:[>+~])/i;
// i18n-ignore：结构——CSS 选择器里的正文元素（与语言无关）；没命中只是字体少标一个角色
const BODY_SEL = /(^|[\s,>+~])(html|body|p)(?=$|[\s,.#:[>+~])/i;

/** 统计一份页面的颜色、字体、Logo 候选（纯函数：html + 样式表文本 + 页面地址） */
export function extractCandidates(html: string, cssTexts: string[], pageUrl: string): SiteCandidates {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const weights = new Map<string, number>();
  const add = (hex: string, w: number) => weights.set(hex, (weights.get(hex) ?? 0) + w);
  const vars = new Map<string, string[]>();
  const fontRoles = new Map<string, Set<string>>();
  const addFont = (family: string | null, role: string) => {
    if (!family) return;
    const key = [...fontRoles.keys()].find((k) => sameFamily(k, family)) ?? family;
    if (!fontRoles.has(key)) fontRoles.set(key, new Set());
    fontRoles.get(key)!.add(role);
  };
  // 作用面（选择器命中的元素数）的预算：规则数 × 元素数会同步爆炸（jsdom 的查询打不断，worker 会被卡死）。
  // 元素太多直接不按面积加权；查询累计超时或去重选择器太多之后，其余选择器一律按作用面 1 算（只少一点加权精度）
  const countCache = new Map<string, number>();
  const tooMany = doc.getElementsByTagName("*").length > SURFACE_MAX_ELEMENTS;
  let spentMs = 0;
  const surfaceOf = (selector: string) => {
    const hit = countCache.get(selector);
    if (hit !== undefined) return hit;
    if (tooMany || spentMs > SURFACE_BUDGET_MS || countCache.size >= SURFACE_MAX_SELECTORS) return 1;
    const t0 = performance.now();
    const n = matchCount(doc, selector);
    spentMs += performance.now() - t0;
    countCache.set(selector, n);
    return n;
  };
  // 内联 <style> 与外链样式表一起受总量上限
  const allCss: string[] = [];
  let cssTotal = 0;
  for (const css of [...Array.from(doc.querySelectorAll("style")).map((s) => s.textContent ?? ""), ...cssTexts]) {
    if (cssTotal + css.length > CSS_TOTAL_MAX) break;
    cssTotal += css.length;
    allCss.push(css);
  }
  const varUses = new Map<string, number>();
  for (const css of allCss) for (const m of css.matchAll(/var\(\s*(--[\w-]+)/g)) varUses.set(m[1]!, (varUses.get(m[1]!) ?? 0) + 1);

  const visitRules = (rules: CSSRuleList | undefined) => {
    for (const rule of Array.from(rules ?? [])) {
      const r = rule as CSSRule & { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList };
      if (r.cssRules && !r.style) {
        visitRules(r.cssRules);
        continue;
      }
      if (!r.style) continue;
      const sel = r.selectorText ?? "";
      if (rule.constructor.name === "CSSFontFaceRule" || /^@font-face/i.test(rule.cssText)) {
        addFont(firstFamily(r.style.getPropertyValue("font-family")), "face");
        continue;
      }
      const isRoot = ROOT_SEL.test(sel);
      const surface = isRoot ? 40 : Math.min(surfaceOf(sel), 50);
      const stateFactor = STATE_SEL.test(sel) ? 0.3 : 1;
      for (let i = 0; i < r.style.length; i++) {
        const prop = r.style[i]!;
        const value = r.style.getPropertyValue(prop);
        if (prop.startsWith("--")) {
          const cs = colorsIn(value);
          if (cs.length) vars.set(prop, cs);
          continue;
        }
        if (prop === "font-family" || prop === "font") {
          const fam = firstFamily(prop === "font" ? familyOfShorthand(value) : value);
          if (HEADING_SEL.test(sel)) addFont(fam, "heading");
          if (BODY_SEL.test(sel)) addFont(fam, "body");
          if (!HEADING_SEL.test(sel) && !BODY_SEL.test(sel) && surface >= 5) addFont(fam, "other");
          continue;
        }
        if (!COLOR_PROPS.test(prop)) continue;
        const kind = prop.startsWith("background") ? 2 : prop === "color" || prop === "fill" ? 1.2 : 0.5;
        const w = (1 + surface / 5) * kind * stateFactor;
        for (const hex of colorsIn(value)) add(hex, w);
      }
    }
  };
  for (const css of allCss) {
    try {
      const sheetDom = new JSDOM(`<style>${css.replace(/<\/style/gi, "")}</style>`);
      visitRules(sheetDom.window.document.styleSheets[0]?.cssRules);
      sheetDom.window.close();
    } catch {
      /* 解析不了的样式表跳过 */
    }
  }
  // 自定义属性：按被 var() 引用的次数加权
  for (const [name, cs] of vars) for (const hex of cs) add(hex, 1 + (varUses.get(name) ?? 0));
  // 行内 style：每个元素算一次
  for (const el of Array.from(doc.querySelectorAll("[style]")).slice(0, 2000)) {
    const style = el.getAttribute("style") ?? "";
    for (const decl of style.split(";")) {
      const [p, ...rest] = decl.split(":");
      const prop = (p ?? "").trim().toLowerCase();
      const value = rest.join(":");
      if (prop === "font-family") addFont(firstFamily(value), /^h[1-3]$/i.test(el.tagName) ? "heading" : "other");
      else if (COLOR_PROPS.test(prop)) for (const hex of colorsIn(value)) add(hex, prop.startsWith("background") ? 2 : 1);
    }
  }
  for (const l of Array.from(doc.querySelectorAll('link[href*="fonts.googleapis.com"]'))) for (const f of googleFamilies(l.getAttribute("href") ?? "")) addFont(f, "google");
  // i18n-ignore：结构——样式表里引入 Google Fonts 的写法（与语言无关）；没命中只是少一个字体候选
  for (const css of allCss) for (const m of css.matchAll(/@import\s+(?:url\()?["']?(https:\/\/fonts\.googleapis\.com\/[^"')\s]+)/g)) for (const f of googleFamilies(m[1]!)) addFont(f, "google");

  const abs = (u: string | null | undefined): string | null => {
    if (!u || /^data:/i.test(u.trim())) return null;
    try {
      const x = new URL(u.trim(), pageUrl);
      return /^https:$/i.test(x.protocol) || /^http:$/i.test(x.protocol) ? x.toString() : null;
    } catch {
      return null;
    }
  };
  const isSvg = (u: string) => /\.svg(?:[?#]|$)/i.test(u);
  const logos: { url: string; why: string }[] = [];
  const pushLogo = (u: string | null, why: string) => {
    if (!u || isSvg(u) || logos.some((l) => l.url === u) || logos.length >= LOGO_CANDIDATES) return;
    logos.push({ url: u, why });
  };
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const text = `${img.getAttribute("src") ?? ""} ${img.getAttribute("alt") ?? ""} ${img.getAttribute("class") ?? ""} ${img.id} ${img.parentElement?.getAttribute("class") ?? ""}`;
    if (/logo/i.test(text)) pushLogo(abs(img.getAttribute("src")), "img[logo]");
  }
  for (const img of Array.from(doc.querySelectorAll("header img, nav img, [class*='header'] img")).slice(0, 3)) pushLogo(abs(img.getAttribute("src")), "header img");
  const icons = Array.from(doc.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]'))
    .map((l) => ({ url: abs(l.getAttribute("href")), size: Number((l.getAttribute("sizes") ?? "").split("x")[0]) || (/apple/i.test(l.getAttribute("rel") ?? "") ? 180 : 32) }))
    .sort((a, b) => b.size - a.size);
  for (const i of icons) pushLogo(i.url, "icon");
  const meta = (sel: string) => doc.querySelector(sel)?.getAttribute("content")?.trim() ?? "";
  const ogImage = abs(meta('meta[property="og:image"]') || meta('meta[name="og:image"]'));
  pushLogo(ogImage, "og:image");

  const body = doc.body;
  const scripts = doc.querySelectorAll("script[src]").length;
  const appRoot = !!doc.querySelector("#root, #app, #__next, #__nuxt, [data-reactroot], [ng-version]");
  for (const el of Array.from(body?.querySelectorAll("script,style,noscript,template,svg") ?? [])) el.remove();
  const text = (body?.textContent ?? "").replace(/\s+/g, " ").trim();
  const scriptRendered = text.length < 200 && (appRoot || scripts >= 3);
  const colors = [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, COLOR_CANDIDATES)
    .map(([hex, weight]) => ({ hex, weight: Math.round(weight * 10) / 10 }));
  const fonts = [...fontRoles.entries()]
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, FONT_CANDIDATES)
    .map(([family, roles]) => ({ family, roles: [...roles] }));
  const out: SiteCandidates = {
    colors,
    fonts,
    logos,
    title: (doc.title ?? "").trim().slice(0, 200),
    siteName: meta('meta[property="og:site_name"]').slice(0, 120),
    description: (meta('meta[name="description"]') || meta('meta[property="og:description"]')).slice(0, 400),
    ogImage,
    scriptRendered,
    text: text.slice(0, 3000),
  };
  dom.window.close();
  return out;
}

// ── 模型输出的校验 ─────────────────────────────────────────────────────

/** 一组整数占比按比例重分成合计 100（最大余数）；全是 0 就平均分 */
export function rescaleTo100(values: number[]): number[] {
  if (!values.length) return [];
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  if (!sum) {
    const base = Math.floor(100 / values.length);
    return values.map((_, i) => base + (i < 100 - base * values.length ? 1 : 0));
  }
  const raw = clean.map((v) => (v / sum) * 100);
  const floor = raw.map(Math.floor);
  let rem = 100 - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - floor[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (rem <= 0) break;
    floor[i]!++;
    rem--;
  }
  return floor;
}

export type ParseAllow = {
  /** 颜色只能取自这些（null = 不限，例如品牌手册里没写 hex 时按图估） */
  colors: string[] | null;
  /** 字体名只能取自这些（null = 不限） */
  fonts: string[] | null;
  /** Logo 地址只能逐字取自这些 */
  logos: string[];
};

/**
 * 模型回的 JSON → 规范字段（服务端兜底规则，不信任模型）：hex 只能取自候选、去重、最多 8 色、占比合计 100；
 * 字体名只能取自候选；Logo 地址逐字取自候选（否则 null）；禁用最多 5 条；品牌名缺了用 fallbackBrand。
 * 返回规范字段（不含 Logo 图片资产，调用方存图后补）与选中的 Logo 地址、被丢掉的数目。
 */
export function sanitizeParsed(raw: Record<string, unknown>, allow: ParseAllow, fallbackBrand: string): { fields: DesignSpecFields; logoUrl: string | null; dropped: { colors: number; fonts: number } } {
  const allowed = allow.colors ? new Set(allow.colors.map((c) => normalizeHex(c)).filter(Boolean)) : null;
  const seen = new Set<string>();
  let droppedColors = 0;
  const colors: { name: string; hex: string; usage: string; percentage: number }[] = [];
  for (const c of Array.isArray(raw.colors) ? raw.colors : []) {
    const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const hex = normalizeHex(o.hex);
    if (!hex || (allowed && !allowed.has(hex)) || seen.has(hex)) {
      droppedColors++;
      continue;
    }
    seen.add(hex);
    colors.push({ name: String(o.name ?? "").trim(), hex, usage: String(o.usage ?? "").trim(), percentage: Math.max(0, Math.round(Number(o.percentage) || 0)) });
  }
  // 最多 8 色：占比大的留下（同占比保持原序）
  const kept = colors.length > 8 ? colors.map((c, i) => [c, i] as const).sort((a, b) => b[0].percentage - a[0].percentage || a[1] - b[1]).slice(0, 8).sort((a, b) => a[1] - b[1]).map(([c]) => c) : colors;
  droppedColors += colors.length - kept.length;
  const sum = kept.reduce((s, c) => s + c.percentage, 0);
  if (kept.length && sum !== 100) {
    const pct = rescaleTo100(kept.map((c) => c.percentage));
    kept.forEach((c, i) => (c.percentage = pct[i]!));
  }
  let droppedFonts = 0;
  const fonts: { role: string; family: string; note?: string }[] = [];
  for (const f of Array.isArray(raw.fonts) ? raw.fonts : []) {
    const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
    const family = String(o.family ?? "").trim();
    const match = allow.fonts ? allow.fonts.find((x) => sameFamily(x, family)) : family;
    if (!family || !match) {
      droppedFonts++;
      continue;
    }
    fonts.push({ role: String(o.role ?? "").trim(), family: match, ...(typeof o.note === "string" && o.note.trim() ? { note: o.note.trim() } : {}) });
  }
  const rules = (raw.logoRules && typeof raw.logoRules === "object" ? raw.logoRules : {}) as Record<string, unknown>;
  const donts = (Array.isArray(rules.donts) ? rules.donts : []).filter((d): d is string => typeof d === "string" && !!d.trim()).slice(0, 5);
  const logo = typeof raw.logoImageUrl === "string" ? raw.logoImageUrl.trim() : "";
  const logoUrl = logo && allow.logos.includes(logo) ? logo : null;
  const brand = typeof raw.brandName === "string" && raw.brandName.trim() ? raw.brandName : fallbackBrand;
  const fields = normalizeSpec({
    brandName: brand,
    logoText: raw.logoText,
    logoTagline: raw.logoTagline,
    logoRules: { clearSpace: rules.clearSpace, minSize: rules.minSize, donts },
    colors: kept,
    fonts,
    imageryStyle: raw.imageryStyle,
    tone: raw.tone,
  });
  return { fields, logoUrl, dropped: { colors: droppedColors, fonts: droppedFonts } };
}

/** 模型回的 JSON：先找代码块，再取第一个 { 到最后一个 } */
export function parseModelJson(text: string): Record<string, unknown> | null {
  let s = text;
  // i18n-ignore：结构 · Markdown 代码块（与语言无关）；没命中就按整段找花括号
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(text);
  if (fence) s = fence[1]!;
  else {
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a >= 0 && b > a) s = text.slice(a, b + 1);
  }
  try {
    const x = JSON.parse(s.trim());
    return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── 提示词 ────────────────────────────────────────────────────────────

const LANG_NAME: Record<Locale, string> = { zh: "Simplified Chinese", en: "English", ja: "Japanese" };

// i18n-ignore：提示词（给模型看，不是界面文案；照 mastra studio-asset-generator/kinds/design-spec.ts 的 FIELD_GUIDE）
const promptOf = (lang: string, siteMode: boolean) => `You extract ONE brand's design guidelines (a brandbook card) for landing-page design and copywriting.
${siteMode ? "You receive the brand site's measured styles: <page-colors> (exact authored hex, with a surface-weighted frequency), <page-fonts> (family names measured from the stylesheets, with where they are used) and <logo-candidates> (image URLs found on the page), plus the page title, description and the beginning of its visible text. Screenshots of the og:image / logo candidates may be attached." : "You receive a brand manual: its extracted text (may be partial) and/or page images. <allowed-colors> lists the hex codes written in the manual (when present)."}

Fields:
- brandName: the brand's name as it appears${siteMode ? " on the site" : " in the manual"}.
- logoText: the logo wordmark text if the logo is typographic; null for a purely graphic logo.
- logoImageUrl: ${siteMode ? "the URL of the brand's REAL logo, chosen from <logo-candidates> (prefer the actual logo mark over icons / social images). MUST be a URL from that list verbatim; null when none is genuinely the logo." : "always null."}
- logoTagline: the short tagline shown with the logo, if any; null otherwise.
- logoRules.clearSpace: the minimum clear space around the logo as a usable rule; null if you truly cannot advise one.
- logoRules.minSize: the minimum display size, ideally digital vs. print; null if not inferable.
- logoRules.donts: 3-5 concrete "do NOT" rules protecting brand recognition (stretching, recoloring, busy backgrounds, adding shadows / outlines...). General brand-guideline best practice is fine.
- colors: 5-8 entries, ONE per meaningful role (primary / brand, CTA / accent, text, background / surface, borders...). Each { name, hex, usage, percentage }:
  - name: a human name for the color and its role (e.g. "Brand primary · Navy", "Page background").
  - hex: the EXACT hex. ${siteMode ? "It MUST come from <page-colors>; never invent or approximate a hex." : "When <allowed-colors> is present it MUST come from that list; otherwise read it from the images as precisely as you can."}
  - usage: where / how the color is used (e.g. "CTA buttons / price highlights").
  - percentage: integer 0-100, this color's share of the page. All percentages MUST total exactly 100 (0 for a retained guideline color that should not be actively used). Name a color with "CTA" or "button" in name / usage when it is the call-to-action color.
- fonts: ONE entry per role { role, family, note }: role like "Heading" / "Body" / "Price"; family ${siteMode ? "MUST be an exact name from <page-fonts>; never guess a family name" : "is the font family name written in the manual; never guess"}; note: weight / usage, or null.
- imageryStyle: 1-3 sentences on photography / illustration and layout style (lighting, composition, whitespace); null if nothing is analyzable.
- tone: 2-4 sentences: the voice of the brand's copy (formality, energy, how it addresses readers) and 2-4 concrete expressions or claims to avoid (e.g. absolute superlatives, unverifiable efficacy claims). Ground it in the ${siteMode ? "site's" : "manual's"} text.

Write name, usage, note, logoRules, imageryStyle and tone in ${lang}. Keep brandName / logoText / logoTagline as written by the brand.
Output ONLY valid JSON: { "brandName": "", "logoText": null, "logoImageUrl": null, "logoTagline": null, "logoRules": { "clearSpace": null, "minSize": null, "donts": [] }, "colors": [], "fonts": [], "imageryStyle": null, "tone": "" }. No markdown, no explanation.`;

// ── 执行 ──────────────────────────────────────────────────────────────

type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** 解析的结果：规范字段（含 Logo 图片资产）与说明 */
export type ParseOutcome = { fields: DesignSpecFields };

async function ask(ctx: Context, specId: string, system: string, parts: Part[], signal?: AbortSignal): Promise<{ json: Record<string, unknown>; imagesDropped: boolean }> {
  const { completeOnce } = await import("../engine/complete.ts");
  let r: { text: string; imagesDropped: boolean };
  try {
    r = await completeOnce(ctx, { system, user: parts }, { source: "design_spec", sourceRef: specId, maxTokens: 3500, timeoutMs: 90_000, temperature: 0, ...(signal ? { signal } : {}) });
  } catch (e) {
    if ((e as { skip?: boolean })?.skip) fail(400, "还没有可用的模型：先在设置里接一个模型，再解析设计规范", undefined, { code: "no_model" });
    throw e;
  }
  const json = parseModelJson(r.text);
  if (!json) fail(502, "AI 回的内容没法读，请重新解析", undefined, { code: "ai_bad_output" });
  return { json: json!, imagesDropped: r.imagesDropped };
}

/** 取一张图给模型看（失败跳过） */
async function imagePart(url: string, signal?: AbortSignal): Promise<Part | null> {
  try {
    if (signal?.aborted) return null;
    const { safeFetch } = await import("../network.ts");
    const { sniffImage } = await import("../../shared/images.ts");
    // 跟着任务的中止信号走（超时 / 停机时不留挂着的下载）；4MB 以上的图不给模型
    const res = await safeFetch(url, { timeoutMs: 8_000, headers: { accept: "image/png,image/jpeg,image/gif,image/webp,image/avif" }, ...(signal ? { signal } : {}) });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const len = Number(res.headers.get("content-length") || 0);
    if (len > 4 * 1024 * 1024) {
      await res.body.cancel().catch(() => undefined);
      return null;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime || bytes.byteLength > 4 * 1024 * 1024) return null;
    return { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: mime };
  } catch {
    return null;
  }
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/** 官网解析：取页面 → 统计 → 模型 → 校验 → 存 Logo */
async function parseSite(ctx: Context, specId: string, url: string, ui: Locale, signal?: AbortSignal): Promise<ParseOutcome> {
  let site: Awaited<ReturnType<typeof fetchSite>>;
  try {
    site = await fetchSite(url, signal);
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    if ((e as { notHtml?: boolean })?.notHtml) fail(400, "这个网址打开的不是网页，换成官网首页的地址再试", undefined, { code: "spec_not_html" });
    const code = (e as { httpStatus?: number })?.httpStatus;
    fail(400, "没能打开这个网址（{reason}），确认能公开访问后再试", { reason: code ? `HTTP ${code}` : translate(ui, msg("连不上或超时")) }, { code: "spec_fetch_failed" });
  }
  const cand = extractCandidates(site!.html, site!.css, site!.url);
  if (!cand.colors.length)
    fail(400, "没从这个网址解析到样式：网站可能靠脚本渲染或样式取不到。可以换一个页面地址、上传品牌手册，或者手动填写", undefined, { code: "spec_no_styles" });
  const text = [
    `<site url="${site!.url}">`,
    `title: ${cand.title}`,
    cand.siteName ? `site_name: ${cand.siteName}` : "",
    cand.description ? `description: ${cand.description}` : "",
    "</site>",
    `<page-colors>\n${cand.colors.map((c) => `${c.hex} weight=${c.weight}`).join("\n")}\n</page-colors>`,
    `<page-fonts>\n${cand.fonts.map((f) => `${f.family} (${f.roles.join(", ")})`).join("\n") || "(none found)"}\n</page-fonts>`,
    `<logo-candidates>\n${cand.logos.map((l) => `${l.url} (${l.why})`).join("\n") || "(none)"}\n</logo-candidates>`,
    `<page-text>\n${cand.text}\n</page-text>`,
  ]
    .filter(Boolean)
    .join("\n");
  const imgs = (await Promise.all([cand.ogImage, ...cand.logos.filter((l) => l.url !== cand.ogImage).slice(0, 2).map((l) => l.url)].filter((u): u is string => !!u).map((u) => imagePart(u, signal)))).filter((p): p is Part => !!p);
  const { json } = await ask(ctx, specId, promptOf(LANG_NAME[ui], true), [{ type: "text", text }, ...imgs], signal);
  const fallback = cand.siteName || cand.title.split(/[|｜\-–—:：]/)[0]!.trim() || hostOf(site!.url);
  const s = sanitizeParsed(json, { colors: cand.colors.map((c) => c.hex), fonts: cand.fonts.map((f) => f.family), logos: cand.logos.map((l) => l.url) }, fallback);
  if (!s.fields.colors.length) fail(502, "AI 给的颜色都不在页面的样式里，请重新解析", undefined, { code: "ai_bad_output" });
  const notes: string[] = [];
  if (cand.scriptRendered) notes.push(translate(ui, msg("这个网站靠脚本渲染，只解析到静态样式，建议核对颜色和字体")));
  let logoImageAssetId: string | undefined;
  if (s.logoUrl) {
    try {
      // 官网可能是 http：字节自己经 safeFetch 取（storeImage 的地址入口只收 https），再按服务端来源存（转 WebP）
      const { storeImage, fetchImageBytes } = await import("../images/service.ts");
      const bytes = await fetchImageBytes(s.logoUrl, 8_000);
      const img = await storeImage(ctx, { bytes, origin: "url", ownerAssetId: specId, name: `${s.fields.brandName || "logo"}-logo` });
      logoImageAssetId = img.assetId;
    } catch (e) {
      log.warn("[design-spec] Logo 没存成图片", { err: e instanceof Error ? e.message : String(e) });
    }
  }
  // i18n-ignore：结构——页面里有没有 SVG（与语言无关）；没命中只是不加这句说明
  if (!logoImageAssetId && cand.logos.length === 0 && /<svg|\.svg/i.test(site!.html)) notes.push(translate(ui, msg("官网的 Logo 是 SVG，没有存成图片：可以在编辑里上传一张 PNG")));
  return {
    fields: normalizeSpec({ ...s.fields, ...(logoImageAssetId ? { logoImageAssetId } : {}), sourceUrl: site!.url, source: { kind: "url", url }, parseNote: notes.join(" "), parsedAt: now() }),
  };
}

/** 品牌手册（PDF 抽出的文字 + 首页图 / 上传的图片）解析 */
async function parseFile(ctx: Context, specId: string, src: Extract<DesignSpecSource, { kind: "file" }>, ui: Locale, signal?: AbortSignal): Promise<ParseOutcome> {
  const { getBlobText } = await import("../blobs/store.ts");
  const text = src.textSha ? (await getBlobText(ctx.workspaceId, src.textSha).catch(() => "")).slice(0, 30_000) : "";
  const { readAssetFile } = await import("../engine/assets.ts");
  const imgs: Part[] = [];
  for (const id of src.imageAssetIds.slice(0, 4)) {
    try {
      const f = await readAssetFile({ ...ctx, trusted: false }, id);
      // i18n-ignore：结构——图片类型（与语言无关）；没命中这张图不交给模型
      if (/^image\/(png|jpeg|webp|gif|avif)$/.test(f.mimeType) && f.bytes.byteLength <= 4 * 1024 * 1024) imgs.push({ type: "image", data: Buffer.from(f.bytes).toString("base64"), mimeType: f.mimeType });
    } catch {
      /* 读不到的图跳过 */
    }
  }
  if (!text.trim() && !imgs.length) fail(400, "这份文件里没有能读的文字或图片", undefined, { code: "spec_empty_file" });
  const hexes = [...new Set([...text.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi)].map((m) => normalizeHex(m[0])).filter((h): h is string => !!h))];
  const body = [`<manual name="${src.name.replace(/"/g, "'")}">`, text ? `<manual-text>\n${text}\n</manual-text>` : "(no extractable text)", hexes.length ? `<allowed-colors>\n${hexes.join("\n")}\n</allowed-colors>` : "", "</manual>"].filter(Boolean).join("\n");
  const { json, imagesDropped } = await ask(ctx, specId, promptOf(LANG_NAME[ui], false), [{ type: "text", text: body }, ...imgs], signal);
  if (imagesDropped && !text.trim()) fail(400, "当前模型看不了图片，这份文件里又没有能读的文字：换一个能看图的模型，或者上传带文字的 PDF", undefined, { code: "spec_needs_vision" });
  const fallback = src.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 80);
  const s = sanitizeParsed(json, { colors: hexes.length ? hexes : null, fonts: null, logos: [] }, fallback);
  const notes: string[] = [];
  if (!hexes.length && s.fields.colors.length) notes.push(translate(ui, msg("手册里没写色值，颜色是从图片里估的，建议核对")));
  return { fields: normalizeSpec({ ...s.fields, source: src, parseNote: notes.join(" "), parsedAt: now() }) };
}

export async function runParse(ctx: Context, specId: string, source: DesignSpecSource, ui: Locale, signal?: AbortSignal): Promise<ParseOutcome> {
  return source.kind === "url" ? parseSite(ctx, specId, source.url, ui, signal) : parseFile(ctx, specId, source, ui, signal);
}

/** 出错给人看的一句（按发起人的界面语言） */
export function parseErrorText(ui: Locale, e: unknown): string {
  const a = e as { source?: string; params?: Record<string, string | number>; message?: string };
  if (a?.source) return translate(ui, a.source, a.params);
  return translate(ui, msg("解析没做完：{error}"), { error: String(a?.message ?? e).slice(0, 200) });
}

/** 这条规范的明细行（状态、出错原因、状态时间） */
export async function detailOf(locatorId: string) {
  return repo(AssetDesignSpecs).findOne({ where: { id: locatorId }, select: { id: true, status: true, error: true, updatedAt: true } });
}

/** 只改状态（不存版本、不改资产的修改时间）：明细行的状态与原因 + 资产摘要里的状态 */
export async function writeStatus(workspaceId: string, assetId: string, status: "generating" | "failed" | "generated" | "draft", error: string | null, o: { onlyIf?: string } = {}): Promise<boolean> {
  const a = await repo(Assets).findOne({ where: { id: assetId, workspaceId }, select: { id: true, locatorId: true, summary: true } });
  if (!a?.locatorId) return false;
  const qb = repo(AssetDesignSpecs).createQueryBuilder().update().set({ status, error: error ? error.slice(0, 2000) : null, updatedAt: now() }).where("id = :id", { id: a.locatorId });
  if (o.onlyIf) qb.andWhere("status = :s", { s: o.onlyIf });
  const r = await qb.execute();
  if (!r.affected) return false;
  let summary: Record<string, unknown> = {};
  try {
    summary = JSON.parse(a.summary || "{}");
  } catch {
    /* 坏数据当空 */
  }
  await repo(Assets).update({ id: assetId, workspaceId }, { summary: JSON.stringify({ ...summary, status }) });
  return true;
}
