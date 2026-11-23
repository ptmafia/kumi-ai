/**
 * 导入网页的解析与转换核心（设计 2026-11-19 §7「导入」；调用方 server/landing-pages/import.ts）。
 *
 * 在 worker 线程里跑（jsdom 解析与样式计算是同步的、可能很慢，超时只能整个结束 worker）：importCore 整个函数被 toString 后放进 eval worker，
 * 所以**函数体里不能引用外面的任何变量或 import**（类型除外）；测试里直接在本进程调用同一个函数。
 *
 *   discover：入口 HTML → 样式表地址、图片地址、脚本（原样）、noscript、标题 / 语言 / 描述、Google 字体链接。
 *   convert：HTML + 样式表全文（已改成绝对地址）+ 资源对照表（地址 → 资产键）→
 *     - draft：v4 初稿（body › 区块 › 容器 › 叶子；按桌面宽度算出的样式转成 Tailwind class，颜色 / 字体进 @theme token；横排在手机上改竖排、
 *       多列改单列、大字号分两档；图片写 kumi-asset:<键> 占位，提交时换成图片资产地址）。服务端确定性转换文本、图片、链接、基本布局，
 *       Agent 之后用 import_page 对照原页补齐与润色（Task 11 的教训：能确定性转换的不让模型逐块从零搬）；
 *     - structure：给 import_page 的精简结构（逐区块的文字、图片、按钮、排版要点，带截断）；
 *     - preview：审阅页预览用的原页（去掉脚本、事件属性、iframe、外链；样式内联，图片写 kumi-asset:<键>，出预览时换成 data:）；
 *     - risks：还原不了的（iframe、canvas、表单、轮播、动画、悬浮、渐变……），按区块记。
 */

export type CoreAsset = { key: string; kind: "image" | "svg"; svg?: string; width?: number; height?: number };
export type CoreLabels = { header: string; footer: string; nav: string; section: string; hero: string; imageFrom: string };
export type DiscoverInput = { html: string; baseUrl: string };
export type DiscoverOutput = {
  title: string;
  lang: string;
  description: string;
  stylesheets: { href: string; media: string }[];
  /** 页面里一共几个外链样式表（超过上限的没取，算「样式不全」） */
  stylesheetCount: number;
  inlineCss: string;
  images: string[];
  googleFonts: string[];
  scripts: { src?: string; code?: string; position: "head" | "bodyStart" | "bodyEnd"; attrs: Record<string, string> }[];
  noscripts: string[];
  elements: number;
};
export type ConvertInput = {
  html: string;
  baseUrl: string;
  /** 外链样式表全文（按页面里的顺序；url() 已改成绝对地址） */
  css: { href: string; text: string; media: string }[];
  /** 地址（绝对）→ 资产 */
  assets: Record<string, CoreAsset>;
  /** 取不到的图片地址（网址导入时保留原地址，交给保存时再取；压缩包里的写占位） */
  keepRemote: boolean;
  labels: CoreLabels;
  /** 测试用：不算样式（样式太多时的退路也走这条） */
  noStyles?: boolean;
  maxElements?: number;
  maxSections?: number;
};
export type CoreRisk = { kind: string; count: number; detail?: string; ptId?: string; section?: string };
export type StructureSection = {
  index: number;
  ptId: string;
  name: string;
  tag: string;
  layout: string;
  background?: string;
  texts: { tag: string; text: string }[];
  images: { src: string; alt: string; width?: number; height?: number }[];
  buttons: { text: string; href: string }[];
  risks: string[];
  truncated?: true;
};
export type ConvertOutput = {
  draft: string;
  preview: string;
  structure: { title: string; lang: string; description: string; theme: { colors: Record<string, string>; fonts: Record<string, string> }; sections: StructureSection[] };
  risks: CoreRisk[];
  usedAssets: string[];
  missingImages: string[];
  /** 每个区块里原页面的脚本（内联代码开头 80 字或外链地址），页面脚本没保留时风险能挂到区块上 */
  sectionScripts: { ptId: string; name: string; keys: string[] }[];
  /** 服务端降级处理过的区块 ptId */
  degraded: string[];
  fonts: string[];
  stats: { sections: number; texts: number; images: number; buttons: number; elements: number; truncated: boolean; styles: boolean };
};

import type { isPlainWrapperStyle as PlainWrapperStyle } from "./wrapper.ts";

/* eslint-disable */
export type UnzipInput = { bytes: Uint8Array; allowed: Record<string, number>; maxEntry: number; maxTotal: number };
/** isPlainWrapperStyle：普通包裹层的判定（server/landing-pages/wrapper.ts，与落地页顶层区块同一条规则）；按参数传进来，worker 里同样按 toString 注入 */
export function importCore(JSDOM: any, fflate: any, isPlainWrapperStyle: typeof PlainWrapperStyle) {
  // ── 小工具 ───────────────────────────────────────────────────────────
  const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr", "font", "label", "del", "ins", "big", "tt", "nobr"]);
  const SKIP = new Set(["script", "style", "noscript", "template", "link", "meta", "title", "base", "head", "object", "embed", "audio", "map", "area", "dialog", "slot", "param", "source", "track", "option", "datalist", "optgroup"]);
  const TEXT_BLOCK = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "figcaption", "dt", "dd", "caption", "address", "summary", "legend"]);
  const FIELD = new Set(["input", "select", "textarea", "button", "fieldset", "output", "progress", "meter"]);
  const INLINE_KEEP: Record<string, string> = { b: "strong", strong: "strong", em: "em", i: "em", u: "u", s: "s", del: "s", small: "small", sup: "sup", sub: "sub", mark: "mark", code: "code", br: "br", span: "span", a: "a", font: "span", big: "span", label: "span", time: "span", abbr: "span", cite: "em", q: "span", nobr: "span", tt: "code", kbd: "code", samp: "code", var: "em", dfn: "em", ins: "u", bdi: "span", bdo: "span", data: "span" };
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escA = (s: string) => esc(s).replace(/"/g, "&quot;");
  const clean = (s: string) => s.replace(/\s+/g, " ").trim();
  const PT_ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
  const taken = new Set<string>(["root", "theme"]);
  const freshId = () => {
    for (;;) {
      let s = "pt-";
      for (let i = 0; i < 8; i++) s += PT_ALPHA[Math.floor(Math.random() * PT_ALPHA.length)];
      if (!taken.has(s)) {
        taken.add(s);
        return s;
      }
    }
  };
  const abs = (raw: string | null | undefined, base: string): string | null => {
    const v = (raw ?? "").trim();
    if (!v || v.startsWith("data:") || v.startsWith("#") || v.startsWith("javascript:") || v.startsWith("about:")) return null;
    try {
      const u = new URL(v, base);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  };
  /** srcset 里最大的一张（按 w / x 描述符；没有描述符取最后一个） */
  const bestOfSrcset = (srcset: string | null | undefined): string | null => {
    if (!srcset) return null;
    let best: string | null = null;
    let score = -1;
    for (const part of srcset.split(/,\s+(?=\S)/)) {
      const [url, d] = part.trim().split(/\s+/);
      if (!url) continue;
      const n = d ? parseFloat(d) * (d.endsWith("x") ? 1000 : 1) : 0;
      if (n >= score) {
        score = n;
        best = url;
      }
    }
    return best;
  };
  const LAZY_ATTRS = ["data-src", "data-lazy-src", "data-original", "data-lazy", "data-url"];
  const imgSrcOf = (el: Element): string | null => {
    for (const a of LAZY_ATTRS) if (el.getAttribute(a)) return el.getAttribute(a);
    const set = bestOfSrcset(el.getAttribute("data-srcset") || el.getAttribute("srcset"));
    const src = el.getAttribute("src");
    if (src && !src.startsWith("data:")) return src;
    return set ?? src;
  };
  const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  /** 写进 <style> 的文本不能提前闭合 style（序列化时 style 里的文字原样输出） */
  const styleSafe = (css: string) => css.replace(/<\/(style)/gi, "\\3c/$1");

  // ── discover ─────────────────────────────────────────────────────────
  function discover(input: DiscoverInput): DiscoverOutput {
    const dom = new JSDOM(input.html, { url: input.baseUrl });
    const doc = dom.window.document as Document;
    const base = doc.baseURI || input.baseUrl;
    const stylesheets: { href: string; media: string }[] = [];
    const googleFonts: string[] = [];
    for (const l of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href], link[rel="preload"][as="style"][href]'))) {
      const href = abs(l.getAttribute("href"), base);
      if (!href) continue;
      const media = (l.getAttribute("media") || "").trim();
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (/fonts\.googleapis\.com\//.test(href)) googleFonts.push(href);
      else if (media !== "print" && !stylesheets.some((s) => s.href === href)) stylesheets.push({ href, media });
    }
    let inlineCss = "";
    for (const s of Array.from(doc.querySelectorAll("style"))) inlineCss += (s.textContent ?? "") + "\n";
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    for (const m of inlineCss.matchAll(/@import\s+(?:url\()?\s*['"]?(https:\/\/fonts\.googleapis\.com\/[^'")\s;]+)/gi)) googleFonts.push(m[1]!);
    const images = new Set<string>();
    const addImg = (raw: string | null | undefined) => {
      const u = abs(raw, base);
      if (u) images.add(u);
    };
    // noscript / template 里的不算（追踪像素：不能替页面去请求它）
    const live = (el: Element) => !el.closest("noscript,template");
    for (const img of Array.from(doc.querySelectorAll("img, input[type=image]"))) if (live(img)) addImg(imgSrcOf(img));
    for (const s of Array.from(doc.querySelectorAll("picture source[srcset], picture source[data-srcset]"))) addImg(bestOfSrcset(s.getAttribute("data-srcset") || s.getAttribute("srcset")));
    for (const v of Array.from(doc.querySelectorAll("video[poster]"))) addImg(v.getAttribute("poster"));
    for (const el of Array.from(doc.querySelectorAll("[style*='url(']"))) for (const m of (el.getAttribute("style") ?? "").matchAll(CSS_URL)) addImg(m[2]);
    for (const el of Array.from(doc.querySelectorAll("[data-bg], [data-background], [data-bg-src]"))) addImg(el.getAttribute("data-bg") || el.getAttribute("data-background") || el.getAttribute("data-bg-src"));
    const scripts: DiscoverOutput["scripts"] = [];
    for (const s of Array.from(doc.querySelectorAll("script"))) {
      const type = (s.getAttribute("type") || "").trim().toLowerCase();
      // 结构化数据、模板：不是要运行的脚本
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (type && !/^(?:text\/javascript|application\/javascript|module|text\/ecmascript)$/.test(type)) continue;
      const attrs: Record<string, string> = {};
      for (const a of Array.from(s.attributes)) attrs[a.name] = a.value;
      const src = s.getAttribute("src");
      const position = s.closest("head") ? "head" : "bodyEnd";
      if (src) {
        const u = abs(src, base);
        if (u) scripts.push({ src: u, position, attrs });
      } else {
        const code = (s.textContent ?? "").trim();
        if (code) scripts.push({ code: code.slice(0, 64 * 1024), position, attrs });
      }
    }
    const noscripts = Array.from(doc.querySelectorAll("noscript"))
      .map((n) => (n as Element).outerHTML)
      .filter((h) => h.length <= 4096);
    const title = clean(doc.title || "").slice(0, 200);
    const lang = (doc.documentElement.getAttribute("lang") || "").trim().slice(0, 20);
    const description = clean(doc.querySelector('meta[name="description"]')?.getAttribute("content") || "").slice(0, 500);
    const elements = doc.getElementsByTagName("*").length;
    dom.window.close();
    return { title, lang, description, stylesheets: stylesheets.slice(0, 80), stylesheetCount: stylesheets.length, inlineCss: inlineCss.slice(0, 2 * 1024 * 1024), images: [...images].slice(0, 400), googleFonts: [...new Set(googleFonts)], scripts: scripts.slice(0, 120), noscripts: noscripts.slice(0, 40), elements };
  }

  // ── convert ──────────────────────────────────────────────────────────
  function convert(input: ConvertInput): ConvertOutput {
    const maxElements = input.maxElements ?? 5000;
    const maxSections = input.maxSections ?? 60;
    const dom = new JSDOM(input.html, { url: input.baseUrl });
    const win = dom.window;
    try {
      // 按桌面宽度算样式（媒体查询按这个宽度判断）
      Object.defineProperty(win, "innerWidth", { value: 1280, configurable: true });
      Object.defineProperty(win, "innerHeight", { value: 900, configurable: true });
    } catch {}
    const doc = win.document as Document;
    const base = doc.baseURI || input.baseUrl;
    const risks: CoreRisk[] = [];
    const risk = (kind: string, sec: Sec | null, detail?: string) => {
      const cur = risks.find((r) => r.kind === kind && r.ptId === (sec?.id ?? undefined));
      if (cur) {
        cur.count++;
        if (detail && cur.detail && !cur.detail.split(", ").includes(detail) && cur.detail.length < 200) cur.detail += `, ${detail}`;
        else if (detail && !cur.detail) cur.detail = detail;
        return;
      }
      risks.push({ kind, count: 1, ...(detail ? { detail } : {}), ...(sec ? { ptId: sec.id, section: sec.name } : {}) });
    };

    // 外链样式表换成内联 <style>（原位置；媒体属性保留），算样式与出预览都用它
    const cssBy = new Map(input.css.map((c) => [c.href, c]));
    for (const l of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href], link[rel="preload"][as="style"][href]'))) {
      const href = abs(l.getAttribute("href"), base);
      const c = href ? cssBy.get(href) : undefined;
      if (c) {
        const st = doc.createElement("style");
        st.setAttribute("data-kumi-href", href!);
        if (c.media) st.setAttribute("media", c.media);
        st.textContent = styleSafe(c.text);
        l.replaceWith(st);
      } else l.remove();
    }
    const allCss = Array.from(doc.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");
    let styled = !input.noStyles;
    if (input.noStyles) for (const s of Array.from(doc.querySelectorAll("style"))) s.remove();
    if (/@keyframes\s/.test(allCss)) risk("animation", null);

    // ── 计算样式（缓存；出错按没有样式） ──
    type St = Record<string, string>;
    const PROPS = ["display", "visibility", "position", "flexDirection", "flexWrap", "justifyContent", "alignItems", "gap", "rowGap", "columnGap", "gridTemplateColumns", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginBottom", "marginLeft", "marginRight", "maxWidth", "width", "minHeight", "height", "backgroundColor", "backgroundImage", "backgroundSize", "backgroundPosition", "color", "fontSize", "fontWeight", "fontFamily", "fontStyle", "textAlign", "lineHeight", "letterSpacing", "textTransform", "textDecorationLine", "borderTopWidth", "borderTopStyle", "borderTopColor", "borderRadius", "boxShadow", "objectFit", "opacity", "animationName", "aspectRatio", "listStyleType", "left", "top", "clip", "clipPath", "overflow", "transform", "overflowX", "scrollSnapType"];
    const EMPTY: St = {};
    const cache = new Map<Element, St>();
    const css = (el: Element): St => {
      if (!styled) return EMPTY;
      let s = cache.get(el);
      if (s) return s;
      try {
        const cs = win.getComputedStyle(el);
        s = {};
        for (const p of PROPS) s[p] = String(cs[p] ?? "");
      } catch {
        s = EMPTY;
      }
      cache.set(el, s);
      return s;
    };
    const px = (v: string | undefined): number => {
      const m = /^(-?[\d.]+)px$/.exec((v ?? "").trim());
      return m ? parseFloat(m[1]!) : NaN;
    };

    // ── 颜色与字体 → 主题 token ──
    type Use = { n: number; role: "text" | "bg" | "border" | "button" };
    const colorUse = new Map<string, Use[]>();
    const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    const toHex = (v: string | undefined): string | null => {
      const s = (v ?? "").trim();
      let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(s);
      if (m) {
        let a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        if (!(a > 0.02)) return null;
        return `#${hex2(+m[1]!)}${hex2(+m[2]!)}${hex2(+m[3]!)}${a < 0.99 ? hex2(a * 255) : ""}`;
      }
      m = /^#([0-9a-f]{3,8})$/i.exec(s);
      if (m) {
        const h = m[1]!.toLowerCase();
        return h.length === 3 ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : `#${h}`;
      }
      // oklch() / oklab()（现代站点的写法；var() 已由样式计算解开）→ sRGB
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      m = /^(oklch|oklab)\(\s*([\d.]+%?)\s+(-?[\d.]+%?)\s+(-?[\d.]+(?:deg)?%?)\s*(?:\/\s*([\d.]+%?))?\s*\)$/i.exec(s);
      if (m) {
        const num = (v: string, pctOf = 1) => (v.endsWith("%") ? (parseFloat(v) / 100) * pctOf : parseFloat(v));
        const L = num(m[2]!);
        let A: number;
        let B: number;
        if (m[1]!.toLowerCase() === "oklch") {
          const C = num(m[3]!, 0.4);
          const h = (parseFloat(m[4]!) * Math.PI) / 180;
          A = C * Math.cos(h);
          B = C * Math.sin(h);
        } else {
          A = num(m[3]!, 0.4);
          B = num(m[4]!, 0.4);
        }
        const alpha = m[5] === undefined ? 1 : num(m[5]);
        if (!(alpha > 0.02)) return null;
        const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
        const mm = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
        const sx = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
        const lin = [4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * sx, -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * sx, -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * sx];
        const gam = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055);
        return `#${lin.map((c) => hex2(gam(Math.max(0, Math.min(1, c))))).join("")}${alpha < 0.99 ? hex2(alpha * 255) : ""}`;
      }
      return null;
    };
    const noteColor = (hex: string | null, role: Use["role"]) => {
      if (!hex) return;
      const list = colorUse.get(hex) ?? [];
      const u = list.find((x) => x.role === role);
      if (u) u.n++;
      else list.push({ n: 1, role });
      colorUse.set(hex, list);
    };
    /** 字体家族名只留字母、数字、空格、点、下划线、连字符（会写进主题的 <style> 与 class，不能带出引号、尖括号、斜杠） */
    const safeFamily = (v: string) => v.replace(/[^\p{L}\p{N} _.-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    const familyOf = (v: string | undefined): string => {
      const first = safeFamily((v ?? "").split(",")[0]?.trim().replace(/^['"]|['"]$/g, "") ?? "");
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      return /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|-apple-system|BlinkMacSystemFont|inherit|initial)$/i.test(first) ? "" : first;
    };
    const stackOf = new Map<string, string>();
    const fontUse = new Map<string, number>();
    const headingFontUse = new Map<string, number>();

    // ── 区块与树 ──
    type Sec = { id: string; name: string; el: Element; risks: Set<string> };
    type Leaf = { t: "leaf"; html: string; kind: "text" | "media" | "button" | "shape"; el: Element };
    type Box = { t: "box"; cls: string[]; kids: Node2[]; el: Element; visual: boolean; layout: boolean };
    type Node2 = Leaf | Box;
    let visited = 0;
    let truncated = false;
    const usedAssets = new Set<string>();
    const missingImages = new Set<string>();
    /** body 开头的几个元素（跳到正文的链接只在这里找） */
    const earlyEls = new Set<Element>(Array.from(doc.body?.querySelectorAll("*") ?? []).slice(0, 12));
    const anchorTargets = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href^="#"]'))) {
      const id = (a.getAttribute("href") ?? "").slice(1);
      if (/^[A-Za-z][\w-]{0,60}$/.test(id)) anchorTargets.add(id);
    }
    let ctaN = 0;
    const counts = { texts: 0, images: 0, buttons: 0 };

    /**
     * transform 把元素整个平移出视野（读屏专用的藏法）：平移 ≤ -100%（含 calc(-100% …)）或 ≤ -999px，matrix 平移绝对值 ≥ 自身宽 / 高；
     * 居中叠层（left / top 50% + translate(-50%, -50%)、translateX(-50%)）不算——left / top 是正的百分比或像素时一律不算
     */
    const offscreenTranslate = (s: St) => {
      const v = (s.transform ?? "").trim();
      if (!v || v === "none") return false;
      const positive = (x: string | undefined) => /^\d*\.?\d+(?:px|%)$/.test((x ?? "").trim()) && parseFloat(x!) > 0;
      if (positive(s.left) || positive(s.top)) return false;
      const far = (arg: string) => {
        const a = arg.trim();
        if (/^calc\(\s*-100%/.test(a)) return true;
        const n = parseFloat(a);
        if (a.endsWith("%")) return n <= -100;
        return n <= -999;
      };
      for (const m of v.matchAll(/translate(X|Y|3d)?\(([^)]*)\)/g)) if (m[2]!.split(",").some(far)) return true;
      const mm = /^matrix\(([^)]+)\)$/.exec(v);
      if (mm) {
        const n = mm[1]!.split(",").map((x) => parseFloat(x));
        const w = px(s.width);
        const h = px(s.height);
        const tx = n[4] ?? 0;
        const ty = n[5] ?? 0;
        if (tx <= -999 || ty <= -999) return true;
        if ((w > 0 && tx < 0 && Math.abs(tx) >= w) || (h > 0 && ty < 0 && Math.abs(ty) >= h)) return true;
      }
      return false;
    };
    const hidden = (el: Element, s: St) => {
      if (el.hasAttribute("hidden")) return true;
      if (s.display === "none" || s.visibility === "hidden") return true;
      const cls = (el.getAttribute("class") ?? "").toLowerCase();
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (/(?:^|\s)(?:sr-only|screen-reader-text|visually-hidden|visuallyhidden)(?:\s|$)/.test(cls)) return true;
      if (el.getAttribute("aria-hidden") === "true" && !el.querySelector("img,svg,picture") && !clean(el.textContent ?? "")) return true;
      // 跑马灯 / 无限轮播复制出来给视觉用的那一份（读屏隐藏、和前一个同类）
      if (el.getAttribute("aria-hidden") === "true" && el.previousElementSibling && el.previousElementSibling.getAttribute("class") === el.getAttribute("class")) return true;
      if (el.hasAttribute("inert")) return true;
      if (el.localName === "dialog" && !el.hasAttribute("open")) return true;
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (el.getAttribute("aria-hidden") === "true" && (/^(?:nav|aside|dialog)$/.test(el.localName) || el.getAttribute("role") === "dialog")) return true;
      // 跳到正文的链接：body 开头几个元素里、指向页内 id、悬浮定位或类名含 skip
      if (el.localName === "a" && earlyEls.has(el) && /^#[\w-]+$/.test(el.getAttribute("href") ?? "") && doc.getElementById((el.getAttribute("href") ?? "").slice(1))) {
        const tucked = (s.position === "fixed" || s.position === "absolute") && (px(s.top) < 0 || px(s.left) < 0 || /translate[XY]?\(\s*(?:calc\(\s*)?-/.test(s.transform ?? ""));
        if (tucked || /skip/i.test(el.getAttribute("class") ?? "")) return true;
      }
      // 只给读屏的（移出屏幕、裁成 1px、平移出去）：跳到正文之类的链接
      if (s.position === "absolute" || s.position === "fixed") {
        if (px(s.left) <= -999 || px(s.top) <= -999) return true;
        if (offscreenTranslate(s)) return true;
        if (/rect\(\s*0/.test(s.clip ?? "") || /inset\(\s*50%/.test(s.clipPath ?? "")) return true;
        if (px(s.width) <= 1 && px(s.height) <= 1 && s.overflow === "hidden") return true;
      }
      return false;
    };
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const isInlineEl = (el: Element, s: St) => INLINE.has(el.localName) && !/^(?:block|flex|grid|list-item|table)$/.test(s.display || "inline");
    const hasText = (el: Element) => clean(el.textContent ?? "").length > 0;
    const inlineOnly = (el: Element): boolean => {
      for (const c of Array.from(el.children)) {
        if (!INLINE.has(c.localName)) return false;
        if (!inlineOnly(c)) return false;
      }
      return true;
    };
    /** 只有内联元素与小图标（svg / img）：按钮里常带一个箭头图标 */
    const inlineOrIcon = (el: Element): boolean => Array.from(el.children).every((c) => c.localName === "svg" || c.localName === "img" || (INLINE.has(c.localName) && inlineOrIcon(c)));
    const MEDIA_SEL = "img,svg,picture,video,iframe,canvas";
    const containsMedia = (el: Element) => el.matches(MEDIA_SEL) || !!el.querySelector(MEDIA_SEL);

    // ── 样式 → class ──
    const SPACING = (n: number): string => {
      const v = Math.round(n);
      if (v <= 0) return "0";
      if (v % 4 === 0 && v <= 384) return String(v / 4);
      if (v === 2) return "0.5";
      if (v === 6) return "1.5";
      if (v === 10) return "2.5";
      if (v === 14) return "3.5";
      return `[${v}px]`;
    };
    const sp = (prefix: string, n: number) => `${prefix}-${SPACING(n)}`;
    const colorClass = (prefix: string, hex: string | null) => (hex ? `${prefix}-[color:${hex}]` : "");
    const paddingClasses = (s: St, out: string[], mobileShrink = true) => {
      const t = px(s.paddingTop), r = px(s.paddingRight), b = px(s.paddingBottom), l = px(s.paddingLeft);
      const add = (axis: string, v: number, cap: number) => {
        if (!(v > 0)) return;
        if (mobileShrink && v > cap) out.push(sp(axis, Math.round((v * 0.5) / 4) * 4 || 4), `md:${sp(axis, v)}`);
        else out.push(sp(axis, v));
      };
      if (t === b && r === l) {
        add("py", t, 48);
        add("px", r, 24);
      } else {
        add("pt", t, 48);
        add("pb", b, 48);
        add("pl", l, 24);
        add("pr", r, 24);
      }
    };
    const bgClasses = (el: Element, s: St, out: string[], sec: Sec | null): boolean => {
      let visual = false;
      const bg = toHex(s.backgroundColor);
      if (bg) {
        noteColor(bg, "bg");
        out.push(colorClass("bg", bg));
        visual = true;
      }
      const bi = s.backgroundImage ?? "";
      const lazyBg = abs(el.getAttribute("data-bg") || el.getAttribute("data-background") || el.getAttribute("data-bg-src"), base);
      const um = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(bi);
      const url = um ? abs(um[1], base) : lazyBg;
      if (url) {
        const a = input.assets[url];
        if (a && a.kind === "image") {
          usedAssets.add(a.key);
          out.push(`bg-[url(kumi-asset:${a.key})]`, /contain/.test(s.backgroundSize ?? "") ? "bg-contain" : "bg-cover", "bg-center", "bg-no-repeat");
          visual = true;
        } else if (input.keepRemote && /^https:\/\//.test(url) && !/[\s()'"]/.test(url) && !/\.svg(?:$|\?)/i.test(url)) {
          out.push(`bg-[url(${url})]`, "bg-cover", "bg-center", "bg-no-repeat");
          missingImages.add(url);
          visual = true;
        } else {
          // 同一张图用在几处只算一张
          if (!missingImages.has(url)) risk("image_missing", sec, url.split("/").pop()?.slice(0, 60));
          missingImages.add(url);
        }
      } else if (/gradient\(/.test(bi)) {
        // 渐变：颜色换成十六进制、空格换下划线，写成任意值背景
        const g = bi.replace(/rgba?\([^)]*\)/g, (c) => toHex(c) ?? "transparent").replace(/\s*,\s*/g, ",").replace(/\s+/g, "_");
        if (g.length <= 300 && !/["'\[\]]/.test(g)) {
          out.push(`bg-[${g}]`);
          visual = true;
        } else risk("gradient", sec);
      }
      const bw = px(s.borderTopWidth);
      if (bw > 0 && s.borderTopStyle && s.borderTopStyle !== "none") {
        const bc = toHex(s.borderTopColor);
        noteColor(bc, "border");
        out.push(bw === 1 ? "border" : `border-[${Math.round(bw)}px]`, colorClass("border", bc));
        visual = true;
      }
      const rad = px(s.borderRadius);
      if (rad > 0) {
        out.push(rad >= 500 ? "rounded-full" : `rounded-[${Math.round(rad)}px]`);
        visual = visual || !!bg;
      }
      if (s.boxShadow && !/(?:^|\s)none(?:\s|$)/.test(s.boxShadow)) {
        out.push("shadow-md");
        visual = true;
      }
      return visual;
    };
    const textClasses = (s: St, out: string[], isHeading: boolean, button = false) => {
      const fs = px(s.fontSize);
      if (fs > 0 && Math.abs(fs - bodySize) >= 1) {
        if (fs >= 28) out.push(`text-[${Math.max(22, Math.round(fs * 0.68))}px]`, `md:text-[${Math.round(fs)}px]`);
        else out.push(`text-[${Math.round(fs)}px]`);
      }
      const fw = parseInt(s.fontWeight || "400", 10);
      if (fw >= 700) out.push("font-bold");
      else if (fw >= 600) out.push("font-semibold");
      else if (fw >= 500) out.push("font-medium");
      else if (fw <= 300 && fw > 0) out.push("font-light");
      else if (isHeading && fw < 500) out.push("font-normal");
      const c = toHex(s.color);
      if (c && c !== bodyColor) {
        noteColor(c, "text");
        out.push(colorClass("text", c));
      } else if (c) noteColor(c, "text");
      if (s.textAlign === "center") out.push("text-center");
      else if (s.textAlign === "right" || s.textAlign === "end") out.push("text-right");
      const lh = px(s.lineHeight);
      if (lh > 0 && fs > 0) {
        const ratio = Math.round((lh / fs) * 100) / 100;
        if (ratio >= 0.9 && ratio <= 3 && Math.abs(ratio - 1.5) > 0.05) out.push(`leading-[${ratio}]`);
      }
      const ls = px(s.letterSpacing);
      if (ls && fs > 0 && Math.abs(ls) >= 0.3) out.push(`tracking-[${Math.round((ls / fs) * 1000) / 1000}em]`);
      if (s.textTransform === "uppercase") out.push("uppercase");
      if (s.fontStyle === "italic") out.push("italic");
      if (!button && /underline/.test(s.textDecorationLine ?? "")) out.push("underline");
      const fam = familyOf(s.fontFamily);
      if (fam) {
        fontUse.set(fam, (fontUse.get(fam) ?? 0) + 1);
        if (!stackOf.has(fam)) stackOf.set(fam, s.fontFamily);
        if (isHeading) headingFontUse.set(fam, (headingFontUse.get(fam) ?? 0) + 1);
        if (fam !== bodyFamily) out.push(`font-[family:${fam.replace(/\s+/g, "_").replace(/[\[\]'"]/g, "")}]`);
      }
    };

    // ── 叶子 ──
    const safeHref = (raw: string | null): string => {
      const v = (raw ?? "").trim();
      if (!v) return "#";
      if (/^#[A-Za-z][\w-]{0,60}$/.test(v)) return v;
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (/^(?:mailto|tel):[^\s"'<>]{1,200}$/i.test(v)) return v;
      const u = abs(v, base);
      if (!u) return "#";
      // 上传的页面里的相对链接没有可去的地方
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (/\.kumi-import\.invalid\//.test(u)) return "#";
      return u.length <= 1000 ? u : "#";
    };
    /** 内联内容（文字 + 允许的内联标签）→ 安全 HTML；图片等丢掉 */
    const inlineHtml = (el: Element, depth = 0): string => inlineNodes(Array.from(el.childNodes), depth);
    const inlineNodes = (nodes: Node[], depth = 0): string => {
      let out = "";
      for (const n of nodes) {
        if (n.nodeType === 3) {
          out += esc((n.textContent ?? "").replace(/\s+/g, " "));
          continue;
        }
        if (n.nodeType !== 1) continue;
        const c = n as Element;
        const tag = c.localName;
        if (SKIP.has(tag) || FIELD.has(tag) || tag === "img" || tag === "svg" || tag === "picture" || tag === "video" || tag === "iframe") continue;
        if (hidden(c, css(c))) continue;
        if (depth > 8) {
          out += esc(clean(c.textContent ?? ""));
          continue;
        }
        if (tag === "br") {
          out += "<br>";
          continue;
        }
        const inner = inlineHtml(c, depth + 1);
        if (!inner.replace(/<br>/g, "").trim()) {
          out += inner;
          continue;
        }
        const keep = INLINE_KEEP[tag];
        if (tag === "a") {
          out += `<a href="${escA(safeHref(c.getAttribute("href")))}">${inner}</a>`;
          continue;
        }
        if (keep && keep !== "span") {
          out += `<${keep}>${inner}</${keep}>`;
          continue;
        }
        // span 等：颜色、加粗与外面不同才带 class
        const sp2 = css(c);
        const ps = c.parentElement ? css(c.parentElement) : EMPTY;
        const cls: string[] = [];
        const col = toHex(sp2.color);
        if (col && col !== toHex(ps.color)) {
          noteColor(col, "text");
          cls.push(colorClass("text", col));
        }
        if (parseInt(sp2.fontWeight || "400", 10) >= 600 && parseInt(ps.fontWeight || "400", 10) < 600) cls.push("font-bold");
        const fs = px(sp2.fontSize), pfs = px(ps.fontSize);
        if (fs > 0 && pfs > 0 && Math.abs(fs - pfs) >= 2) cls.push(`text-[${Math.round(fs)}px]`);
        out += cls.length ? `<span class="${cls.join(" ")}">${inner}</span>` : inner;
      }
      return out;
    };
    /** id 只写在区块上（区块与里面的元素同 id 会重复）：叶子不带 */
    const idAttr = (_el: Element) => "";
    /** 文字叶子：样式按 el 算；nodes 给了就只取这些子节点的内容（块里散落的文字） */
    const textLeaf = (el: Element, tagWanted?: string, sec?: Sec | null, nodes?: Node[]): Leaf | null => {
      const html = (nodes ? inlineNodes(nodes) : inlineHtml(el)).replace(/^(?:\s|<br>)+|(?:\s|<br>)+$/g, "");
      if (!html.replace(/<[^>]+>/g, "").trim()) return null;
      const tag0 = tagWanted ?? el.localName;
      const tag = /^h[1-6]$/.test(tag0) ? tag0 : "p";
      const cls: string[] = [];
      const s = css(el);
      textClasses(s, cls, /^h[1-6]$/.test(tag));
      const vis: string[] = [];
      if (!nodes && bgClasses(el, s, vis, sec ?? null)) {
        cls.push(...vis);
        paddingClasses(s, cls, false);
      }
      if (el.localName === "pre") cls.push("whitespace-pre-wrap");
      counts.texts++;
      return { t: "leaf", kind: "text", el, html: `<${tag} data-pt-type="text"${idAttr(el)}${cls.length ? ` class="${cls.filter(Boolean).join(" ")}"` : ""}>${html}</${tag}>` };
    };
    const listLeaf = (el: Element): Leaf | null => {
      const items = Array.from(el.children).filter((c) => c.localName === "li" && !hidden(c, css(c)));
      const lis = items.map((li) => inlineHtml(li).trim()).filter(Boolean);
      if (!lis.length) return null;
      const tag = el.localName === "ol" ? "ol" : "ul";
      const s = css(el);
      const cls: string[] = [];
      textClasses(s, cls, false);
      const ls = items[0] ? css(items[0]) : EMPTY;
      const none = /none/.test(s.listStyleType ?? "") || /none/.test(ls.listStyleType ?? "");
      if (none) cls.push("list-none");
      else cls.push(tag === "ol" ? "list-decimal" : "list-disc", "pl-5");
      // 横排的列表（ul 是 flex / grid 横排，或 li 是 inline）：带上横排、换行、间距与对齐
      const rowList = (/flex/.test(s.display || "") && !/column/.test(s.flexDirection || "row")) || /grid/.test(s.display || "") || /^inline/.test(ls.display || "");
      if (rowList) {
        cls.push("flex", "flex-row", "flex-wrap");
        const g = px(s.columnGap) || px(s.gap) || px(ls.marginRight) || px(ls.paddingRight) || 0;
        if (g > 0) cls.push(sp("gap", g));
        if (/center/.test(s.justifyContent ?? "") || s.textAlign === "center") cls.push("justify-center");
        else if (/space-between/.test(s.justifyContent ?? "")) cls.push("justify-between");
        if (/center/.test(s.alignItems ?? "")) cls.push("items-center");
      }
      counts.texts++;
      return { t: "leaf", kind: "text", el, html: `<${tag} data-pt-type="text"${idAttr(el)}${cls.length ? ` class="${cls.filter(Boolean).join(" ")}"` : ""}>${lis.map((x) => `<li>${x}</li>`).join("")}</${tag}>` };
    };
    // SVG 白名单：只留 SVG 命名空间里的图形元素与属性；<use> 只能指向本 SVG 里的 #id；desc / title 里只留文字
    const SVG_NS = "http://www.w3.org/2000/svg";
    const SVG_TAGS = new Set(["svg", "g", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect", "defs", "lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "symbol", "use", "title", "desc", "text", "tspan"]);
    const SVG_ATTRS = new Set(["xmlns", "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "d", "points", "transform", "fill", "fill-rule", "fill-opacity", "clip-rule", "clip-path", "mask", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity", "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "spreadmethod", "patternunits", "patterncontentunits", "patterntransform", "maskunits", "maskcontentunits", "clippathunits", "preserveaspectratio", "version", "id", "role", "aria-hidden", "aria-label", "focusable", "font-size", "font-family", "font-weight", "text-anchor", "dominant-baseline", "dx", "dy", "vector-effect", "paint-order", "visibility", "shape-rendering", "overflow", "href", "xlink:href", "xmlns:xlink"]);
    const sanitizeSvg = (svg: Element): string | null => {
      const clone = svg.cloneNode(true) as Element;
      // 颜色常写在 style 属性或 SVG 里的 <style>（.cls-1{fill:…}）：白名单里的表现属性先转成属性，再删 style（不然 logo 变黑）
      const decls = (text: string) =>
        text
          .split(";")
          .map((d) => d.split(":"))
          .filter((d) => d.length === 2)
          .map(([k, v]) => [k!.trim().toLowerCase(), v!.trim().replace(/\s*!important$/i, "")] as [string, string])
          .filter(([k, v]) => SVG_ATTRS.has(k) && k !== "href" && v && !/javascript:|expression\(|[<>"]/i.test(v) && (!/url\(/i.test(v) || /^url\(\s*['"]?#[\w-]+['"]?\s*\)$/i.test(v)));
      const byClass = new Map<string, [string, string][]>();
      for (const st of Array.from(clone.querySelectorAll("style")))
        for (const m of (st.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g))
          for (const sel of m[1]!.split(",").map((x) => x.trim()))
            if (/^\.[\w-]+$/.test(sel)) byClass.set(sel.slice(1), [...(byClass.get(sel.slice(1)) ?? []), ...decls(m[2]!)]);
      for (const e of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
        const fromClass = (e.getAttribute("class") ?? "").split(/\s+/).flatMap((c) => byClass.get(c) ?? []);
        for (const [k, v] of [...fromClass, ...decls(e.getAttribute("style") ?? "")]) e.setAttribute(k, v);
      }
      const walkSvg = (e: Element) => {
        for (const c of Array.from(e.children)) {
          const n = c.localName.toLowerCase();
          if (c.namespaceURI !== SVG_NS || !SVG_TAGS.has(n)) {
            c.remove();
            continue;
          }
          // desc / title：只留文字
          if (n === "desc" || n === "title") {
            c.textContent = c.textContent ?? "";
            continue;
          }
          walkSvg(c);
        }
      };
      if (clone.namespaceURI !== SVG_NS) return null;
      walkSvg(clone);
      for (const e of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
        for (const a of Array.from(e.attributes)) {
          const n = a.name.toLowerCase();
          const v = a.value;
          const bad =
            !SVG_ATTRS.has(n) ||
            ((n === "href" || n === "xlink:href") && (e.localName.toLowerCase() !== "use" || !/^#[\w-]+$/.test(v))) ||
            (/url\(/i.test(v) && !/^url\(\s*['"]?#[\w-]+['"]?\s*\)$/i.test(v.trim())) ||
            /javascript:|data:|&#|expression\(/i.test(v);
          if (bad) e.removeAttribute(a.name);
        }
      }
      const html = clone.outerHTML;
      return html.length <= 40 * 1024 ? html : null;
    };
    const svgLeaf = (svgHtml: string, el: Element, cls: string[]): Leaf | null => {
      const box = JSDOM.fragment(svgHtml).firstElementChild as Element | null;
      if (!box || box.localName !== "svg") return null;
      const clean2 = sanitizeSvg(box);
      if (!clean2) return null;
      const out = clean2.replace(/^<svg\b/, `<svg data-pt-type="media"${cls.length ? ` class="${cls.join(" ")}"` : ""}`);
      counts.images++;
      return { t: "leaf", kind: "media", el, html: out };
    };
    const sizeClasses = (el: Element, s: St, out: string[], natural?: { width?: number; height?: number }) => {
      const w = px(s.width) || Number(el.getAttribute("width")) || NaN;
      const h = px(s.height) || Number(el.getAttribute("height")) || NaN;
      const pct = /^([\d.]+)%$/.exec((s.width ?? "").trim());
      // 没写像素宽：按图片本身的宽度封顶（大图多半是 2 倍图，按一半算），避免小图被拉满整行
      const nw = natural?.width ?? 0;
      const cap = nw >= 1200 ? Math.round(nw / 2) : nw;
      if (w > 0 && w < 640) out.push("w-full", `max-w-[${Math.round(w)}px]`);
      else if (pct && parseFloat(pct[1]!) < 100) out.push(`w-[${Math.round(parseFloat(pct[1]!) * 100) / 100}%]`);
      else if (!(w > 0) && cap > 0 && cap < 1000) out.push("w-full", `max-w-[${cap}px]`);
      else out.push("w-full");
      if (s.objectFit === "cover" && w > 0 && h > 0) out.push(`aspect-[${Math.round(w)}/${Math.round(h)}]`, "object-cover");
      else if (s.objectFit === "contain") out.push("object-contain");
      else out.push("h-auto");
      return { w, h };
    };
    const mediaLeaf = (el: Element, sec: Sec | null): Leaf | null => {
      const img = el.localName === "picture" ? el.querySelector("img") : el;
      if (!img) return null;
      const s = css(img);
      const raw = imgSrcOf(img) ?? (el.localName === "picture" ? bestOfSrcset(el.querySelector("source")?.getAttribute("srcset")) : null);
      const url = abs(raw, base);
      const alt = clean(img.getAttribute("alt") || "").slice(0, 200);
      const cls: string[] = [];
      const a = url ? input.assets[url] : undefined;
      const { w, h } = sizeClasses(img, s, cls, a);
      const rad = px(s.borderRadius);
      if (rad > 0) cls.push(rad >= 500 ? "rounded-full" : `rounded-[${Math.round(rad)}px]`);
      if (a?.kind === "svg" && a.svg) {
        usedAssets.add(a.key);
        const sc = w > 0 ? [`w-[${Math.round(w)}px]`, "h-auto", "max-w-full"] : ["h-auto", "max-w-full"];
        const leaf = svgLeaf(a.svg, el, sc);
        if (leaf) return leaf;
      }
      counts.images++;
      if (a?.kind === "image") {
        usedAssets.add(a.key);
        return { t: "leaf", kind: "media", el, html: `<img data-pt-type="media" src="kumi-asset:${a.key}" alt="${escA(alt)}" class="${cls.join(" ")}">` };
      }
      const firstMiss = !url || !missingImages.has(url);
      if (url) missingImages.add(url);
      // 取不到的外链图保留原地址（保存时会再取一次）；SVG 不行（不收成图片资产，编辑器也加载不了外链），写占位
      if (url && input.keepRemote && /^https:\/\//.test(url) && !/\.svg(?:$|\?)/i.test(url)) return { t: "leaf", kind: "media", el, html: `<img data-pt-type="media" src="${escA(url)}" alt="${escA(alt)}" class="${cls.join(" ")}">` };
      if ((url || raw) && firstMiss) risk("image_missing", sec, (url ?? raw ?? "").split("/").pop()?.slice(0, 60));
      const aspect = w > 0 && h > 0 ? `aspect-[${Math.round(w)}/${Math.round(h)}]` : "aspect-[4/3]";
      const prompt = alt || input.labels.imageFrom.replace("{name}", (url ?? raw ?? "").split("/").pop()?.slice(0, 60) ?? "");
      return { t: "leaf", kind: "media", el, html: `<img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="${escA(prompt)}" src="" alt="${escA(alt)}" class="${["w-full", aspect, "object-cover"].join(" ")}">` };
    };
    const isButtonish = (el: Element, s: St): boolean => {
      if (el.localName === "button") return true;
      if (el.getAttribute("role") === "button") return true;
      const cls = (el.getAttribute("class") ?? "").toLowerCase();
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (/(?:^|[\s_-])(?:btn|button|cta)(?:$|[\s_-])/.test(cls)) return true;
      const bg = toHex(s.backgroundColor);
      const pad = (px(s.paddingLeft) || 0) + (px(s.paddingTop) || 0);
      const bordered = px(s.borderTopWidth) > 0 && s.borderTopStyle !== "none";
      return (!!bg || bordered) && pad >= 12;
    };
    const buttonLeaf = (el: Element, sec: Sec | null): Leaf | null => {
      const label = clean(el.textContent ?? "").slice(0, 120) || clean(el.getAttribute("aria-label") ?? "") || clean(el.querySelector("img")?.getAttribute("alt") ?? "");
      if (!label) {
        // 只有一张图的链接按钮（横幅图）：当图片
        if (el.querySelector("img,picture")) return mediaLeaf(el.querySelector("picture") ?? el.querySelector("img")!, sec);
        return null;
      }
      const s = css(el);
      const cls = ["inline-flex", "items-center", "justify-center", "text-center"];
      const vis: string[] = [];
      const visual = bgClasses(el, s, vis, sec);
      cls.push(...vis);
      paddingClasses(s, cls, false);
      textClasses(s, cls, false, true);
      const btnBg = toHex(s.backgroundColor);
      if (btnBg) noteColor(btnBg, "button");
      if (!visual) cls.push("underline");
      const align = el.parentElement ? css(el.parentElement).textAlign : "";
      cls.push(align === "center" ? "self-center" : align === "right" ? "self-end" : "self-start");
      const w = px(s.width);
      if (w >= 200) cls.push(`w-full`, `max-w-[${Math.round(w)}px]`);
      ctaN++;
      counts.buttons++;
      const href = el.localName === "a" ? safeHref(el.getAttribute("href")) : "#";
      return { t: "leaf", kind: "button", el, html: `<a data-pt-type="button" href="${escA(href)}" data-pt-track='{"eventName":"cta_${ctaN}","properties":[]}' class="${cls.filter(Boolean).join(" ")}">${esc(label)}</a>` };
    };
    const tableLeaf = (el: Element): Leaf | null => {
      const rows = Array.from(el.querySelectorAll("tr")).slice(0, 60);
      if (!rows.length) return null;
      const body = rows
        .map((tr) => `<tr>${Array.from(tr.children).filter((c) => c.localName === "td" || c.localName === "th").slice(0, 12).map((c) => `<${c.localName}>${inlineHtml(c).trim()}</${c.localName}>`).join("")}</tr>`)
        .join("");
      counts.texts++;
      const cls: string[] = ["w-full", "border-collapse", "text-left"];
      textClasses(css(el), cls, false);
      return { t: "leaf", kind: "text", el, html: `<table data-pt-type="text" data-pt-opaque="text" class="${cls.join(" ")}"><tbody>${body}</tbody></table>` };
    };

    // ── 容器 ──
    const layoutClasses = (el: Element, s: St, kids: Node2[], out: string[]): boolean => {
      const gap = px(s.rowGap) || px(s.gap) || 0;
      const cgap = px(s.columnGap) || px(s.gap) || 0;
      if (s.display === "grid" || s.display === "inline-grid") {
        const cols = gridCols(s.gridTemplateColumns);
        out.push("grid", "grid-cols-1");
        if (cols >= 2) out.push(`md:grid-cols-${Math.min(cols, 12)}`);
        if (gap || cgap) out.push(sp("gap", Math.max(gap, cgap)));
        if (s.alignItems === "center") out.push("items-center");
        return true;
      }
      if (s.display === "flex" || s.display === "inline-flex") {
        const row = !/column/.test(s.flexDirection || "row");
        out.push("flex");
        const big = kids.filter((k) => (k.t === "box" ? true : k.kind === "media" ? true : k.html.replace(/<[^>]+>/g, "").length > 40)).length;
        if (row) {
          // 横排：内容多（区块、图、长文字）手机上改竖排；按钮、图标、短文字一排的保持横排并允许换行
          if (big >= 2) out.push("flex-col", "md:flex-row");
          else out.push("flex-row", "flex-wrap");
        } else out.push("flex-col");
        const g = row ? cgap : gap;
        if (g) out.push(sp("gap", g));
        const jc = s.justifyContent;
        if (/center/.test(jc)) out.push("justify-center");
        else if (/space-between/.test(jc)) out.push("justify-between");
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        else if (/space-around|space-evenly/.test(jc)) out.push("justify-around");
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        else if (/flex-end|end/.test(jc)) out.push("justify-end");
        const ai = s.alignItems;
        if (/center/.test(ai)) out.push(row && big >= 2 ? "md:items-center" : "items-center");
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        else if (/flex-end|end/.test(ai)) out.push("items-end");
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        else if (/flex-start|start/.test(ai) && row) out.push("items-start");
        return true;
      }
      // 普通块：竖排，子元素之间的间距取它们上下外边距的中位数
      const ms: number[] = [];
      for (const k of kids) {
        const ks = css(k.el);
        const m = Math.max(px(ks.marginTop) || 0, px(ks.marginBottom) || 0);
        if (m > 0) ms.push(m);
      }
      out.push("flex", "flex-col");
      if (s.textAlign === "center") out.push("items-center");
      if (ms.length) {
        ms.sort((a, b) => a - b);
        out.push(sp("gap", ms[Math.floor(ms.length / 2)]!));
      }
      return false;
    };
    const gridCols = (v: string | undefined): number => {
      const t = (v ?? "").trim();
      if (!t || t === "none") return 1;
      const rep = /repeat\(\s*(\d+)\s*,/.exec(t);
      if (rep) return parseInt(rep[1]!, 10);
      let depth = 0, n = 0, cur = "";
      for (const ch of t + " ") {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (ch === " " && depth === 0) {
          if (cur.trim()) n++;
          cur = "";
        } else cur += ch;
      }
      return n || 1;
    };
    const widthClasses = (el: Element, s: St, out: string[], parentRow: boolean) => {
      const mw = px(s.maxWidth);
      const w = px(s.width);
      const auto = s.marginLeft === "auto" && s.marginRight === "auto";
      if (mw > 0 && mw < 2000) out.push("w-full", `max-w-[${Math.round(mw)}px]`);
      else if (w > 0 && w < 1400 && w >= 280 && !parentRow) out.push("w-full", `max-w-[${Math.round(w)}px]`);
      if (auto || (mw > 0 && mw < 2000)) out.push("mx-auto");
      const pct = /^([\d.]+)%$/.exec((s.width ?? "").trim());
      if (parentRow && pct) {
        const p = parseFloat(pct[1]!);
        if (p > 0 && p < 100) out.push(`md:w-[${Math.round(p * 100) / 100}%]`);
      } else if (parentRow && w > 0 && w < 900) out.push(`md:w-[${Math.round(w)}px]`, "md:shrink-0");
      const mh = px(s.minHeight);
      if (mh >= 120) out.push(`md:min-h-[${Math.min(900, Math.round(mh))}px]`);
    };

    const iframeHost = (el: Element) => {
      const u = abs(el.getAttribute("src") || el.getAttribute("data-src"), base);
      try {
        return u ? new URL(u).hostname : "";
      } catch {
        return "";
      }
    };
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const CAROUSEL = /(?:^|[\s_-])(?:swiper|slick|carousel|slider|splide|glide|owl|flickity|keen-slider)(?:$|[\s_-])/i;

    function walk(el: Element, sec: Sec | null, depth: number, parentRow: boolean): Node2[] {
      if (truncated) return [];
      if (++visited > maxElements) {
        truncated = true;
        return [];
      }
      const tag = el.localName;
      if (SKIP.has(tag)) return [];
      const s = css(el);
      if (hidden(el, s)) return [];
      if (tag === "iframe" || tag === "frame") {
        risk("iframe", sec, iframeHost(el) || undefined);
        return [];
      }
      if (tag === "canvas") {
        risk("canvas", sec);
        return [];
      }
      if (tag === "form") {
        risk("form", sec);
        if (sec) degraded.add(sec.id);
        // 表单里的标题、说明照常转；输入框、按钮不转，原位置留一个 Kumi 表单区块（还没选表单，页面检查里提示选一份）
        const inner = childrenOf(el, sec, depth, false, true);
        const shell: Leaf = { t: "leaf", kind: "media", el, html: `<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-component-settings='{"form":""}'></div>` };
        return [...inner, shell];
      }
      if (FIELD.has(tag)) {
        if (tag === "button" && !el.closest("form")) {
          const b = buttonLeaf(el, sec);
          return b ? [b] : [];
        }
        return [];
      }
      if (s.position === "fixed") risk("fixed", sec);
      // 横向画廊 / 轮播 → 内置轮播组件；同类图块很多 → 缩略网格
      const g = galleryOf(el, sec);
      if (g) {
        if (sec) degraded.add(sec.id);
        return [g];
      }
      if (tag === "img" || tag === "picture" || (tag === "input" && el.getAttribute("type") === "image")) {
        const m = mediaLeaf(el, sec);
        return m ? [m] : [];
      }
      if (tag === "svg") {
        const cls: string[] = [];
        const w = px(s.width), h = px(s.height);
        if (w > 0) cls.push(`w-[${Math.round(w)}px]`);
        if (h > 0) cls.push(`h-[${Math.round(h)}px]`);
        const leaf = svgLeaf(el.outerHTML, el, cls);
        return leaf ? [leaf] : [];
      }
      if (tag === "video") {
        const src = abs(el.getAttribute("src") || el.querySelector("source")?.getAttribute("src"), base);
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        if (src && /^https:\/\//.test(src) && !/\.kumi-import\.invalid\//.test(src)) {
          const poster = abs(el.getAttribute("poster"), base);
          const pa = poster ? input.assets[poster] : undefined;
          if (pa) usedAssets.add(pa.key);
          counts.images++;
          return [{ t: "leaf", kind: "media", el, html: `<video data-pt-type="media" src="${escA(src)}"${pa ? ` poster="kumi-asset:${pa.key}"` : ""} controls playsinline class="w-full h-auto"></video>` }];
        }
        risk("video", sec);
        return [];
      }
      if (tag === "hr") {
        const c = toHex(s.borderTopColor) ?? toHex(s.backgroundColor);
        noteColor(c, "border");
        return [{ t: "leaf", kind: "shape", el, html: `<div data-pt-type="shape" class="h-px w-full ${c ? colorClass("bg", c) : "bg-[color:#e5e5e5]"}"></div>` }];
      }
      if (tag === "table") {
        const t = tableLeaf(el);
        return t ? [t] : [];
      }
      // 没有可见文字的覆盖链接（整块卡片可点的透明层）：有图就当图，没图丢掉，不出空按钮
      if (tag === "a" && !clean(el.textContent ?? "") && (el.getAttribute("tabindex") === "-1" || s.position === "absolute" || s.position === "fixed")) {
        const im = el.querySelector("picture") ?? el.querySelector("img");
        const m = im ? mediaLeaf(im, sec) : null;
        return m ? [m] : [];
      }
      if ((tag === "a" || el.getAttribute("role") === "button") && isButtonish(el, s) && inlineOrIcon(el)) {
        const b = buttonLeaf(el, sec);
        return b ? [b] : [];
      }
      if (tag === "ul" || tag === "ol") {
        const lis = Array.from(el.children).filter((c) => c.localName === "li");
        if (lis.every((li) => inlineOnly(li) && !containsMedia(li) && !li.querySelector("a[class*=btn],a[class*=button]"))) {
          const l = listLeaf(el);
          return l ? [l] : [];
        }
      }
      if (TEXT_BLOCK.has(tag) && !containsMedia(el) && inlineOnly(el)) {
        const t = textLeaf(el, tag, sec);
        return t ? [t] : [];
      }
      if (!TEXT_BLOCK.has(tag) && inlineOnly(el) && !containsMedia(el) && hasText(el) && !isLayout(s)) {
        // 带底色的小块（徽章、标签）：文字叶子自己带底色与内边距（textLeaf 里处理）
        const t = textLeaf(el, undefined, sec);
        return t ? [t] : [];
      }
      return childrenOf(el, sec, depth, parentRow, false);
    }

    /**
     * 画廊识别：直接子元素（或唯一包裹层的子元素）里有 ≥ 3 个同类、带图的子项。
     *   - 自己或包裹层像轮播（类名、scroll-snap、overflow-x auto / scroll）→ 内置轮播组件（每项一张 slide：图、标题、说明、按钮）；
     *   - 不像轮播但同类图块 ≥ 4 → 两列 / 四列的缩略网格（每项照常转）。
     */
    function galleryOf(el: Element, sec: Sec | null): Node2 | null {
      if (!sec) return null;
      const visibleKids = (e: Element) => Array.from(e.children).filter((c) => !SKIP.has(c.localName) && !hidden(c, css(c)));
      let holder = el;
      let kids = visibleKids(el);
      if (kids.length === 1 && visibleKids(kids[0]!).length >= 3) {
        holder = kids[0]!;
        kids = visibleKids(holder);
      }
      if (kids.length < 3) return null;
      const groups = new Map<string, Element[]>();
      for (const k of kids) {
        if (!k.querySelector("img,picture") && !/url\(/.test(css(k).backgroundImage ?? "")) continue;
        const key = `${k.localName}.${(k.getAttribute("class") ?? "").trim().split(/\s+/)[0] ?? ""}`;
        groups.set(key, [...(groups.get(key) ?? []), k]);
      }
      const items = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
      if (items.length < 3) return null;
      const scrolls = (e: Element) => {
        const st = css(e);
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        return (!!st.scrollSnapType && st.scrollSnapType !== "none") || /auto|scroll/.test(st.overflowX ?? "");
      };
      const carousel = [el, holder, items[0]!].some((e) => CAROUSEL.test(e.getAttribute("class") ?? "")) || scrolls(el) || scrolls(holder);
      if (carousel) {
        const slides = items.slice(0, 12).map((it) => {
          const img = it.querySelector("img") as Element | null;
          const raw = img ? imgSrcOf(img) : (/url\(\s*["']?([^"')]+)/.exec(css(it).backgroundImage ?? "")?.[1] ?? null);
          const url = abs(raw, base);
          const a = url ? input.assets[url] : undefined;
          if (a?.kind === "image") usedAssets.add(a.key);
          const image = a?.kind === "image" ? `kumi-asset:${a.key}` : url && input.keepRemote && /^https:\/\//.test(url) && !/\.svg(?:$|\?)/i.test(url) ? url : "";
          if (!image && url) missingImages.add(url);
          const title = clean(it.querySelector("h1,h2,h3,h4,h5,h6,strong")?.textContent ?? "").slice(0, 120);
          const subtitle = clean(it.querySelector("p")?.textContent ?? "").slice(0, 200);
          const link = it.localName === "a" ? it : it.querySelector("a[href]");
          const buttonUrl = link ? safeHref(link.getAttribute("href")) : "";
          const buttonText = link ? clean(link.textContent ?? "").slice(0, 40) : "";
          counts.images++;
          return { type: "slide", settings: { image, title, subtitle, buttonText: buttonUrl && buttonUrl !== "#" ? buttonText || title : "", buttonUrl: buttonUrl === "#" ? "" : buttonUrl } };
        });
        const settings = { layout: "image", autoplay: false, showDots: true, showArrows: true, _blocks: slides };
        const json = JSON.stringify(settings).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
        return { t: "leaf", kind: "media", el, html: `<div data-pt-component="carousel" data-pt-component-settings='${json}'></div>` };
      }
      if (items.length < 4) return null;
      // 缩略网格只给「原本竖排、子项基本只是图」的情况（文字很少、没有按钮）；原本就是多列 / 横排的照常按它的排版转
      const holderSt = css(holder);
      const vertical = !/grid/.test(holderSt.display || "") && !(/flex/.test(holderSt.display || "") && !/column/.test(holderSt.flexDirection || "row"));
      // 有文字的按钮才算按钮（没文字的覆盖链接不算）
      const mostlyImages = items.every((it) => clean(it.textContent ?? "").length <= 40 && !Array.from(it.querySelectorAll("button, a[class*=btn], a[class*=button]")).some((b) => clean(b.textContent ?? "")));
      if (!vertical || !mostlyImages) return null;
      const boxKids = items.slice(0, 24).flatMap((it) => walk(it, sec, 1, true));
      if (!boxKids.length) return null;
      return { t: "box", cls: ["grid", "grid-cols-2", "md:grid-cols-4", "gap-4", "w-full"], kids: boxKids, el, visual: false, layout: true };
    }
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const isLayout = (s: St) => /flex|grid/.test(s.display || "");

    function childrenOf(el: Element, sec: Sec | null, depth: number, parentRow: boolean, inForm: boolean): Node2[] {
      const s = css(el);
      const row = /flex/.test(s.display || "") && !/column/.test(s.flexDirection || "row");
      const kids: Node2[] = [];
      let run: ChildNode[] = [];
      const flush = () => {
        if (!run.length) return;
        const text = run.map((n) => n.textContent ?? "").join("");
        if (clean(text)) {
          // 块里散落的文字（与子块并列）：样式按所在的块算
          const t = textLeaf(el, "p", sec, run);
          if (t) kids.push(t);
        }
        run = [];
      };
      for (const n of Array.from(el.childNodes)) {
        if (truncated) break;
        if (n.nodeType === 3) {
          if (clean(n.textContent ?? "")) run.push(n as ChildNode);
          else if (run.length) run.push(n as ChildNode);
          continue;
        }
        if (n.nodeType !== 1) continue;
        const c = n as Element;
        const cs = css(c);
        if (INLINE.has(c.localName) && isInlineEl(c, cs) && !containsMedia(c) && !(c.localName === "a" && isButtonish(c, cs))) {
          run.push(c as ChildNode);
          continue;
        }
        flush();
        if (inForm && FIELD.has(c.localName)) continue;
        kids.push(...walk(c, sec, depth + 1, row));
      }
      flush();
      if (!kids.length) {
        // 空块但有背景图（横幅）：留一个带背景、最小高度的容器
        const cls: string[] = [];
        if (bgClasses(el, s, cls, sec) && /bg-\[url/.test(cls.join(" "))) {
          const h = px(s.height) || px(s.minHeight) || 240;
          cls.push(`min-h-[${Math.round(Math.min(h, 900) * 0.6)}px]`, `md:min-h-[${Math.round(Math.min(h, 900))}px]`, "w-full");
          return [{ t: "box", cls, kids: [], el, visual: true, layout: false }];
        }
        return [];
      }
      const cls: string[] = [];
      const visual = bgClasses(el, s, cls, sec);
      const layout = isLayout(s);
      const widthish = (px(s.maxWidth) > 0 && px(s.maxWidth) < 2000) || (s.marginLeft === "auto" && s.marginRight === "auto" && px(s.width) > 0);
      const padded = px(s.paddingTop) + px(s.paddingBottom) + px(s.paddingLeft) + px(s.paddingRight) >= 16;
      if (!visual && !layout && !widthish && !padded && !parentRow && !(el.getAttribute("id") && anchorTargets.has(el.getAttribute("id")!))) return kids;
      layoutClasses(el, s, kids, cls);
      paddingClasses(s, cls);
      widthClasses(el, s, cls, parentRow);
      return [{ t: "box", cls, kids, el, visual, layout }];
    }

    // ── 找区块：从 body 往下穿过只有一个子块的包裹层，展开没有样式的大包裹层 ──
    const body = doc.body;
    const bodyStyle = body ? css(body) : EMPTY;
    const bodySize = px(bodyStyle.fontSize) || 16;
    const bodyColor = toHex(bodyStyle.color) ?? "#111111";
    const bodyFamily = familyOf(bodyStyle.fontFamily);
    if (bodyFamily) stackOf.set(bodyFamily, bodyStyle.fontFamily);
    const blockKids = (el: Element) => Array.from(el.children).filter((c) => !SKIP.has(c.localName) && !hidden(c, css(c)) && (hasText(c) || containsMedia(c) || /url\(/.test(css(c).backgroundImage ?? "")));
    // 与落地页顶层区块同一条规则（server/landing-pages/wrapper.ts，参数传入）
    const plainWrapper = (el: Element) => isPlainWrapperStyle(css(el), (v) => !!toHex(v));
    let roots: Element[] = body ? [body] : [];
    for (let guard = 0; guard < 12; guard++) {
      if (roots.length !== 1) break;
      const kids = blockKids(roots[0]!);
      if (kids.length === 1 && !TEXT_BLOCK.has(kids[0]!.localName) && plainWrapper(kids[0]!)) roots = kids;
      else if (kids.length === 1) break;
      else {
        roots = kids;
        break;
      }
    }
    if (roots.length === 1 && roots[0] === body) roots = blockKids(body);
    // 没有样式的大包裹层（main、内容容器）里有多个块：展开成各自的区块（最多两层）
    // 竖排的大包裹层（站点外壳 .site / main，带底色也算）同样展开：底色交给展开出来、自己没有底色的区块
    const bgOf = new Map<Element, Element>();
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const hasBg = (el: Element) => !!toHex(css(el).backgroundColor) || /url\(|gradient/.test(css(el).backgroundImage ?? "");
    const columnish = (el: Element) => {
      const st = css(el);
      return !/grid/.test(st.display || "") && !(/flex/.test(st.display || "") && !/column/.test(st.flexDirection || "row"));
    };
    const expand = (list: Element[], level: number, bg: Element | null): Element[] =>
      list.flatMap((el) => {
        const kids = blockKids(el);
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        const semantic = /^(?:header|footer|nav|section|article|aside)$/.test(el.localName);
        const carry = hasBg(el) ? el : bg;
        if (level < 4 && !semantic && kids.length === 1 && !TEXT_BLOCK.has(kids[0]!.localName) && columnish(el)) return expand(kids, level + 1, carry);
        const big = el.getElementsByTagName("*").length > 150;
        if (level < 4 && !semantic && columnish(el) && kids.length >= 2 && (el.localName === "main" || big || (kids.length >= 3 && plainWrapper(el) && kids.some((k) => blockKids(k).length >= 2)))) return expand(kids, level + 1, carry);
        if (bg) bgOf.set(el, bg);
        return [el];
      });
    let sectionEls = expand(roots, 0, null);
    if (sectionEls.length > maxSections) {
      sectionEls = sectionEls.slice(0, maxSections);
      truncated = true;
    }

    const sectionName = (el: Element, i: number): string => {
      if (el.localName === "header" || /(?:^|[\s_-])header(?:$|[\s_-])/i.test(el.getAttribute("class") ?? "")) return input.labels.header;
      if (el.localName === "footer" || /(?:^|[\s_-])footer(?:$|[\s_-])/i.test(el.getAttribute("class") ?? "")) return input.labels.footer;
      if (el.localName === "nav") return input.labels.nav;
      const h = el.querySelector("h1,h2,h3");
      const t = clean(h?.textContent ?? "");
      if (t) return t.slice(0, 24);
      if (i === 0) return input.labels.hero;
      return input.labels.section.replace("{n}", String(i + 1));
    };

    // ── 整理成三层：区块 › 容器 › 容器 › 叶子 ──
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const LAYOUT_RE = /^(?:md:)?(?:flex|grid|flex-(?:row|col|wrap)|items-\S+|justify-\S+|gap-\S+|grid-cols-\S+)$/;
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const WRAP_KEEP = /^(?:md:)?(?:mx-auto|w-full|max-w-\S+|px-\S+|pl-\S+|pr-\S+)$/;
    /** 只有一个子容器的容器合成一层（排版取内层，外层的底色、留白、宽度保留） */
    const merge = (outer: Box, inner: Box): Box => {
      const keep = outer.cls.filter((c) => !LAYOUT_RE.test(c));
      return { t: "box", cls: [...new Set([...keep, ...inner.cls])], kids: inner.kids, el: inner.el, visual: outer.visual || inner.visual, layout: inner.layout };
    };
    const simplify = (n: Node2): Node2 => {
      if (n.t === "leaf") return n;
      let b: Box = { ...n, kids: n.kids.map(simplify) };
      while (b.kids.length === 1 && b.kids[0]!.t === "box") b = merge(b, b.kids[0] as Box);
      return b;
    };
    const depthOf = (n: Node2): number => (n.t === "leaf" ? 0 : 1 + Math.max(0, ...n.kids.map(depthOf)));
    /** 第三层以下的容器拆掉，子元素提上来 */
    /** 当前在整理哪个区块（拆掉超深容器时记成「降级处理过」） */
    let curSec: Sec | null = null;
    const dissolve = (kids: Node2[], level: number): Node2[] =>
      kids.flatMap((k) => {
        if (k.t === "leaf") return [k];
        if (level >= 2) {
          // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
          if (curSec && k.cls.some((c) => /^(?:md:)?(?:grid|flex-row|bg-|border|rounded)/.test(c))) degraded.add(curSec.id);
          return dissolve(k.kids, level);
        }
        return [{ ...k, kids: dissolve(k.kids, level + 1) }];
      });
    const flexCol = (wrap: string[], extra: string[] = []) => [...new Set([...wrap, "flex", "flex-col", ...extra])];
    /** 区块里的第一层：都是容器；太深的包裹层按「带着宽度 / 留白拆开」处理 */
    const level1 = (kids: Node2[], wrap: string[]): Box[] => {
      const out: Box[] = [];
      let leaves: Node2[] = [];
      const flushLeaves = () => {
        if (!leaves.length) return;
        out.push({ t: "box", cls: flexCol(wrap, ["gap-4"]), kids: leaves, el: leaves[0]!.el, visual: false, layout: false });
        leaves = [];
      };
      for (const k of kids) {
        if (k.t === "leaf") {
          leaves.push(k);
          continue;
        }
        flushLeaves();
        // 多列（网格、横排的几张卡片）整个留作第一层（卡片里更深的拆掉）；只是竖排包裹的拆开、各块带上它的宽度与留白
        const multi = k.kids.filter((x) => x.t === "box").length >= 2 && k.cls.some((c) => /^(?:md:)?(?:grid-cols-[2-9]|grid-cols-1\d|flex-row)$/.test(c));
        if (depthOf(k) <= 2 || multi) out.push({ ...k, cls: [...new Set([...wrap.filter((c) => !k.cls.some((x) => x.split("-")[0] === c.split("-")[0])), ...k.cls])] });
        else out.push(...level1(k.kids, [...new Set([...wrap, ...k.cls.filter((c) => WRAP_KEEP.test(c) || /^bg-|^rounded|^border|^shadow/.test(c))])]));
      }
      flushLeaves();
      return out.map((b) => ({ ...b, kids: dissolve(b.kids, 1) }));
    };
    const emit = (n: Node2): string => (n.t === "leaf" ? n.html : `<div${n.cls.length ? ` class="${[...new Set(n.cls.filter(Boolean))].join(" ")}"` : ""}>${n.kids.map(emit).join("")}</div>`);

    const sections: string[] = [];
    const structure: StructureSection[] = [];
    const sectionScripts: { ptId: string; name: string; keys: string[] }[] = [];
    const usedIds = new Set<string>();
    /** 服务端降级处理过的区块（画廊改成轮播 / 网格、拆掉了带排版的深层容器、表单换成表单区块）：开场指令列给 AI 逐个看 */
    const degraded = new Set<string>();
    const secObjs: Sec[] = [];
    sectionEls.forEach((el, i) => {
      if (truncated && visited > maxElements) return;
      const sec: Sec = { id: freshId(), name: sectionName(el, i), el, risks: new Set() };
      const before = risks.length;
      const s = css(el);
      let nodes = walk(el, sec, 0, false);
      if (!nodes.length) return;
      // 区块自己的底色、背景图、上下留白放在 section 上；内容进容器
      const secCls: string[] = [];
      let inner: Node2[] = nodes;
      if (nodes.length === 1 && nodes[0]!.t === "box" && nodes[0]!.el === el) {
        const b = simplify(nodes[0]!) as Box;
        if (b.t === "box") {
          // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
          const own = b.cls.filter((c) => /^(?:md:)?(?:bg-|py-|pt-|pb-|min-h-|border|rounded|shadow)/.test(c) || /^bg-(?:cover|contain|center|no-repeat)$/.test(c));
          secCls.push(...own);
          const rest = b.cls.filter((c) => !own.includes(c));
          inner = [{ ...b, cls: rest }];
        }
      } else {
        const vis: string[] = [];
        bgClasses(el, s, vis, sec);
        secCls.push(...vis);
      }
      // 自己没有底色：用展开前外层包裹的底色（站点外壳的底色）
      const outer = bgOf.get(el);
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (outer && !secCls.some((c) => /^bg-\[(?:color|url|linear|radial)/.test(c))) {
        const vis: string[] = [];
        bgClasses(outer, css(outer), vis, null);
        secCls.push(...vis.filter((c) => /^bg-/.test(c)));
      }
      inner = inner.map(simplify);
      // 只有一个容器、而且它只是排版（没有宽度）：直接当第一层
      curSec = sec;
      const l1 = level1(inner, []);
      if (!l1.length) return;
      // 区块里有好几个第一层容器：区块竖排、容器之间留一点间距
      if (l1.length > 1 && !secCls.some((c) => /^gap-/.test(c))) secCls.push("flex", "flex-col", "gap-6");
      // 第一层都没有左右留白：区块给手机上的左右留白
      if (!l1.some((b) => b.cls.some((c) => /^px-|^pl-|^pr-/.test(c))) && !secCls.some((c) => /^px-/.test(c))) secCls.push("px-4");
      // 页内锚点：区块自己或里面第一个被链接指着的 id 写在区块上（只写一处，不会重复）
      const anchorId = [el, ...Array.from(el.querySelectorAll("[id]"))].map((x) => x.getAttribute("id") ?? "").find((x) => x && anchorTargets.has(x) && !usedIds.has(x));
      if (anchorId) usedIds.add(anchorId);
      const html = `<section data-pt-id="${sec.id}" data-pt-name="${escA(sec.name)}"${anchorId ? ` id="${escA(anchorId)}"` : ""}${secCls.length ? ` class="${[...new Set(secCls)].join(" ")}"` : ""}>${l1.map(emit).join("")}</section>`;
      sections.push(html);
      secObjs.push(sec);
      const keys = Array.from(el.querySelectorAll("script"))
        .map((sc) => (sc.getAttribute("src") ? (abs(sc.getAttribute("src"), base) ?? "") : (sc.textContent ?? "").trim().slice(0, 80)))
        .filter(Boolean);
      if (keys.length) sectionScripts.push({ ptId: sec.id, name: sec.name, keys });
      // 精简结构
      const texts: { tag: string; text: string }[] = [];
      const images: StructureSection["images"] = [];
      const buttons: { text: string; href: string }[] = [];
      let chars = 0;
      let cut = false;
      const visit = (n: Node2) => {
        if (n.t === "box") return n.kids.forEach(visit);
        if (n.kind === "text") {
          const text = clean(n.html.replace(/<br>/g, " / ").replace(/<[^>]+>/g, "")).slice(0, 300);
          if (chars + text.length > 3000 || texts.length >= 40) {
            cut = true;
            return;
          }
          chars += text.length;
          texts.push({ tag: /^<(h[1-6]|ul|ol|table)/.exec(n.html)?.[1] ?? "p", text });
        } else if (n.kind === "media") {
          if (images.length >= 20) return void (cut = true);
          const src = /src="([^"]*)"/.exec(n.html)?.[1] ?? (n.html.startsWith("<svg") ? "inline-svg" : "");
          const alt = /alt="([^"]*)"/.exec(n.html)?.[1] ?? "";
          images.push({ src, alt });
        } else if (n.kind === "button") {
          if (buttons.length >= 20) return void (cut = true);
          buttons.push({ text: clean(n.html.replace(/<[^>]+>/g, "")).slice(0, 80), href: /href="([^"]*)"/.exec(n.html)?.[1] ?? "#" });
        }
      };
      l1.forEach(visit);
      const layoutText = l1
        .map((b) => {
          const g = b.cls.find((c) => /^md:grid-cols-/.test(c));
          if (g) return `grid ${g.slice(13)} cols`;
          if (b.cls.includes("md:flex-row")) return `row (${b.kids.length})`;
          return `column (${b.kids.length})`;
        })
        .join(" + ");
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      const bgCls = secCls.find((c) => /^bg-\[(?:url|color|linear|radial)/.test(c));
      structure.push({
        index: structure.length,
        ptId: sec.id,
        name: sec.name,
        tag: el.localName,
        layout: layoutText,
        ...(bgCls ? { background: bgCls.replace(/^bg-\[(?:color:)?|\]$/g, "").replace(/^url\((.*)\)$/, "image $1") } : {}),
        texts,
        images,
        buttons,
        risks: [...new Set(risks.slice(before).map((r) => r.kind).concat(risks.filter((r) => r.ptId === sec.id).map((r) => r.kind)))],
        ...(cut ? { truncated: true as const } : {}),
      });
    });
    if (truncated) risk("truncated", null);
    if (!styled) risk("styles_partial", null);

    // ── 主题：颜色按用途起名，字体进 --font-* ──
    const tokens = new Map<string, string>();
    const colors: Record<string, string> = {};
    const ranked = [...colorUse.entries()].map(([hex, uses]) => ({ hex, uses, n: uses.reduce((a, u) => a + u.n, 0) })).sort((a, b) => b.n - a.n);
    const pick = (role: Use["role"]) => [...ranked].filter((c) => !tokens.has(c.hex)).sort((a, b) => (b.uses.find((u) => u.role === role)?.n ?? 0) - (a.uses.find((u) => u.role === role)?.n ?? 0)).find((c) => c.uses.some((u) => u.role === role));
    const name = (hex: string, token: string) => {
      tokens.set(hex, token);
      colors[token] = hex;
    };
    name(bodyColor, "ink");
    const bodyBg = toHex(bodyStyle.backgroundColor) ?? "#ffffff";
    if (!tokens.has(bodyBg)) name(bodyBg, "surface");
    const brand = pick("button");
    if (brand) name(brand.hex, "brand");
    let ci = 0;
    for (const c of ranked) {
      if (tokens.has(c.hex)) continue;
      if (ci >= 24) break;
      const role = c.uses.sort((a, b) => b.n - a.n)[0]!.role;
      name(c.hex, `${role === "text" ? "ink" : role === "border" ? "line" : "tone"}-${++ci}`);
    }
    // 超出 24 个的颜色：就近取已有的 token
    const rgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const nearest = (hex: string): string => {
      const [r, g, b] = rgb(hex);
      let best = "ink", d = Infinity;
      for (const [h, t] of tokens) {
        const [r2, g2, b2] = rgb(h);
        const dd = (r! - r2!) ** 2 + (g! - g2!) ** 2 + (b! - b2!) ** 2;
        if (dd < d) {
          d = dd;
          best = t;
        }
      }
      return best;
    };
    const tokenOf = (hex: string) => tokens.get(hex) ?? nearest(hex);
    // 字体：正文 → --font-sans；标题用的另一款 → --font-heading；其余 → --font-f<n>
    const fontTokens = new Map<string, string>();
    const fonts: Record<string, string> = {};
    const stackText = (fam: string) => {
      const stack = (stackOf.get(fam) ?? fam).split(",").map((x) => safeFamily(x.replace(/['"]/g, ""))).filter(Boolean).slice(0, 6);
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      const q = (f: string) => (/^(?:serif|sans-serif|monospace|cursive|system-ui)$/.test(f) ? f : `'${f}'`);
      const out = stack.map(q);
      // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
      if (!out.some((f) => /^(?:serif|sans-serif|monospace|cursive|system-ui)$/.test(f))) out.push("sans-serif");
      return out.join(", ");
    };
    if (bodyFamily) {
      fontTokens.set(bodyFamily, "sans");
      fonts.sans = bodyFamily;
    }
    const heading = [...headingFontUse.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (heading && !fontTokens.has(heading)) {
      fontTokens.set(heading, "heading");
      fonts.heading = heading;
    }
    let fi = 0;
    for (const [fam] of [...fontUse.entries()].sort((a, b) => b[1] - a[1])) {
      if (fontTokens.has(fam) || fi >= 4) continue;
      const t = `f${++fi}`;
      fontTokens.set(fam, t);
      fonts[t] = fam;
    }
    const famClass = (raw: string) => {
      const fam = raw.replace(/_/g, " ");
      const t = fontTokens.get(fam);
      return t ? `font-${t}` : "";
    };
    // 把 class 里的颜色 / 字体任意值换成 token
    const tokenize = (html: string) =>
      html
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        .replace(/\b((?:md:)?(?:bg|text|border))-\[color:(#[0-9a-f]{6,8})\]/g, (_m, p: string, hex: string) => `${p}-${tokenOf(hex)}`)
        .replace(/\bfont-\[family:([^\]]+)\]/g, (_m, f: string) => famClass(f))
        .replace(/class="\s*([^"]*?)\s*"/g, (_m, c: string) => `class="${[...new Set(c.split(/\s+/).filter(Boolean))].join(" ")}"`)
        .replace(/ class=""/g, "");
    const theme = [
      ...Object.entries(colors).map(([t, h]) => `  --color-${t}: ${h};`),
      ...[...fontTokens.entries()].map(([fam, t]) => `  --font-${t}: ${stackText(fam)};`),
    ].join("\n");
    const lang = (doc.documentElement.getAttribute("lang") || "").trim();
    const langAttr = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang) ? ` lang="${lang}"` : "";
    const bodyCls = ["flex", "flex-col", "bg-surface", "text-ink", ...(bodyFamily ? ["font-sans"] : []), ...(Math.abs(bodySize - 16) >= 1 ? [`text-[${Math.round(bodySize)}px]`] : [])];
    if (!colors.surface) bodyCls[2] = `bg-${tokenOf(bodyBg)}`;
    const deps = [...fontTokens.keys()].map((family) => ({ family }));
    const draft =
      `<!DOCTYPE html><html${langAttr}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4">` +
      (deps.length ? `<meta name="lpx-font-dependencies" content="${escA(JSON.stringify(deps))}">` : "") +
      `<style type="text/tailwindcss" data-pt-id="theme">@theme {\n${styleSafe(theme)}\n}</style></head>` +
      `<body data-pt-id="root" class="${bodyCls.join(" ")}">${tokenize(sections.join(""))}</body></html>`;

    // ── 预览：原页去掉脚本、事件、外链；图片与背景写 kumi-asset:<键>（出预览时换成 data:） ──
    const mapUrl = (raw: string | null | undefined, baseFor = base): string | null => {
      const u = abs(raw, baseFor);
      if (!u) return null;
      const a = input.assets[u];
      if (!a) return null;
      return `kumi-asset:${a.key}`;
    };
    const mapCss = (text: string) => text.replace(CSS_URL, (_m, _q, u: string) => (mapUrl(u) ? `url("${mapUrl(u)}")` : "none")).replace(/@import[^;]+;/g, "");
    for (const e of Array.from(doc.querySelectorAll("script,noscript,iframe,frame,frameset,object,embed,applet,base,link,meta[http-equiv]"))) {
      if (e.localName === "iframe" || e.localName === "object" || e.localName === "embed") {
        const ph = doc.createElement("div");
        ph.setAttribute("style", "background:#eee;min-height:120px;width:100%");
        e.replaceWith(ph);
      } else e.remove();
    }
    for (const st of Array.from(doc.querySelectorAll("style"))) st.textContent = styleSafe(mapCss(st.textContent ?? ""));
    for (const e of Array.from(doc.querySelectorAll("*"))) {
      for (const a of Array.from(e.attributes)) {
        const n = a.name.toLowerCase();
        if (n.startsWith("on") || n === "srcdoc" || n === "formaction" || n === "action" || n === "ping") e.removeAttribute(a.name);
        // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
        else if ((n === "href" || n === "xlink:href") && /^\s*(?:javascript|vbscript|data):/i.test(a.value)) e.removeAttribute(a.name);
        else if (n === "style" && /url\(/i.test(a.value)) e.setAttribute("style", mapCss(a.value));
      }
      if (e.localName === "img" || (e.localName === "input" && e.getAttribute("type") === "image")) {
        const m = mapUrl(imgSrcOf(e));
        e.removeAttribute("srcset");
        e.removeAttribute("loading");
        for (const a of LAZY_ATTRS) e.removeAttribute(a);
        if (m) e.setAttribute("src", m);
        else e.removeAttribute("src");
      } else if (e.localName === "source") {
        e.remove();
      } else if (e.localName === "video") {
        e.removeAttribute("src");
        const m = mapUrl(e.getAttribute("poster"));
        if (m) e.setAttribute("poster", m);
        else e.removeAttribute("poster");
      }
      const lazy = e.getAttribute("data-bg") || e.getAttribute("data-background");
      if (lazy && mapUrl(lazy)) e.setAttribute("style", `${e.getAttribute("style") ?? ""};background-image:url("${mapUrl(lazy)}")`);
    }
    // 靠脚本才显示的动效（滚动淡入等）在预览里不运行：一律直接显示
    const fix = doc.createElement("style");
    fix.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}[data-aos],.wow,.fade-in,.fadein,.reveal,.js-fade{opacity:1!important;transform:none!important;visibility:visible!important}";
    doc.head?.appendChild(fix);
    const preview = "<!DOCTYPE html>" + doc.documentElement.outerHTML;
    win.close();
    return {
      draft,
      preview: preview.length <= 4 * 1024 * 1024 ? preview : "",
      structure: { title: clean(doc.title || "").slice(0, 200), lang, description: "", theme: { colors, fonts }, sections: structure.map((x) => (x.background && /^#[0-9a-f]{6,8}$/.test(x.background) ? { ...x, background: `${tokenOf(x.background)} (${x.background})` } : x)) },
      risks,
      usedAssets: [...usedAssets],
      missingImages: [...missingImages].slice(0, 100),
      sectionScripts,
      degraded: [...degraded],
      fonts: [...fontTokens.keys()],
      stats: { sections: sections.length, ...counts, elements: visited, truncated, styles: styled },
    };
  }

  /**
   * 限量解压（流式、按实际解出的字节计数，等同 safe-zip 的限量；tests/zip-bomb 按调用名查直接解压，这里不叫 unzip）（在 worker 里，主线程不被大包卡住）：只解 allowed 里的条目（中央目录已在主线程核对过：名字、大小、加密、压缩比）。
   * 按实际解出的字节计数：比目录里写的大（造假）、单条或合计超限、本地头里的名字不在中央目录里（两处不一致）→ 抛错（format / entry / total）。
   */
  function unzipLimited(input: UnzipInput): Record<string, Uint8Array> {
    if (!fflate) throw new Error("format");
    const out: Record<string, Uint8Array> = {};
    let error: string | null = null;
    let total = 0;
    const seen = new Set<string>();
    const unz = new fflate.Unzip((file: any) => {
      if (error) return;
      if (seen.has(file.name)) {
        error = "format";
        return;
      }
      seen.add(file.name);
      // 本地头里的名字必须是中央目录里有的（只认自有属性，名字可能是 __proto__ 之类）；-1 = 有但不要
      const limit = Object.prototype.hasOwnProperty.call(input.allowed, file.name) ? input.allowed[file.name] : undefined;
      if (typeof limit !== "number") {
        error = "format";
        return;
      }
      if (limit < 0) return;
      const chunks: Uint8Array[] = [];
      let size = 0;
      file.ondata = (err: unknown, chunk: Uint8Array, final: boolean) => {
        if (error) return;
        if (err) {
          error = "format";
          return;
        }
        size += chunk.length;
        total += chunk.length;
        if (size > limit || size > input.maxEntry || total > input.maxTotal) {
          error = size > limit ? "format" : size > input.maxEntry ? "entry" : "total";
          file.terminate();
          return;
        }
        chunks.push(chunk);
        if (final) {
          const buf = new Uint8Array(size);
          let at = 0;
          for (const c of chunks) {
            buf.set(c, at);
            at += c.length;
          }
          out[file.name] = buf;
        }
      };
      file.start();
    });
    unz.register(fflate.UnzipInflate);
    const CHUNK = 16 * 1024;
    const b = input.bytes;
    try {
      for (let off = 0; off < b.length && !error; off += CHUNK) unz.push(b.subarray(off, off + CHUNK), off + CHUNK >= b.length);
    } catch {
      error ??= "format";
    }
    if (error) throw new Error(error);
    return out;
  }

  return { discover, convert, unzip: unzipLimited };
}
/* eslint-enable */
