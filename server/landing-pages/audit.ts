/**
 * 页面体检（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2「页面体检」；照 Ptengine iam-service domain/page/audit 的静态分析，去掉 Ptengine 特有部分）：
 * 回答三件事——页面向哪些外部地址发请求（按主机归组）、引用了哪些脚本、页面有多重；末尾是只读的「可优化项」。纯展示：不计分、不阻止发布、没有「应用」按钮。
 *
 * - 分析对象是「下次发布会是什么样」：草稿现编的成品经 finalizeHtml（SEO 注入、信标、动效运行时都在），不是编辑器里的源。
 * - 请求点：script[src]、link（按 rel；preconnect / dns-prefetch 单列，只握手不传数据）、img / srcset（同一元素的候选算一组，浏览器只下一张）、
 *   iframe、video / audio / source、poster、object、embed、form[action]、样式块与 style 属性里的 url()、内联脚本里的网址字面量（只说明「出现过」）。
 *   noscript 里的按「关掉脚本时」解析（jsdom 默认不执行脚本，noscript 内容就是元素），where 带 noscript> 前缀。
 * - 归类：相对路径 = 随页面发出的文件（图片按 module_media 的字节数精确计）；Kumi 自己的地址（信标、表单内嵌）单列为「Kumi」，数据留在 Kumi；
 *   脚本 / 表单 / iframe / 脚本字面量与追踪像素（已知追踪域名、强追踪参数或 3 个以上弱参数）是「可能带出数据的第三方」；其余外链只加载资源。
 * - 体积：HTML 按 brotli 压缩后的字节（精确）；随页面发出的图片精确；外链经 safeFetch 只取响应头探测 content-length（按预估大小排序：图片 / 媒体优先，
 *   单个 2 秒、并发 8、整轮 8 秒、最多 60 个）；测不到的标「未知」并说明原因（没探测 / 服务器没给长度 / 探测失败带状态码）。
 * - 可优化项：外链脚本阻塞首屏、样式表阻塞首次绘制、外链资源大小未知、外链图片不是 WebP、残留占位图。
 */
import { promisify } from "node:util";
import { brotliCompress } from "node:zlib";
import { JSDOM } from "jsdom";
import type { PageAudit, PageAuditDiagnostic, PageAuditRequest, PageAuditWeightItem } from "../../shared/landing-pages/api.ts";

const brotli = promisify(brotliCompress);

export type RequestKind = "script" | "stylesheet" | "preload" | "icon" | "img" | "iframe" | "media" | "object" | "embed" | "form" | "css-url" | "js-literal";
type Point = { kind: RequestKind; url: string; where: string; group?: string };

const REL_TO_KIND: Record<string, RequestKind> = { stylesheet: "stylesheet", preload: "preload", modulepreload: "preload", manifest: "preload", icon: "icon", "apple-touch-icon": "icon", "apple-touch-icon-precomposed": "icon" };
const CONN_RELS = new Set(["preconnect", "dns-prefetch"]);
// i18n-ignore：结构 · CSS url() 与脚本里的 http(s) 字面量（与语言无关）
const CSS_URL = String.raw`url\(\s*['"]?([^'")]+)['"]?\s*\)`;
// i18n-ignore：结构 · 脚本里的 http(s) 网址字面量
const JS_URL = String.raw`https?://[^\s'"\`)<>]+`;

/** 不发请求的写法 */
function isNonRequest(url: string): boolean {
  const u = url.trim().toLowerCase();
  return !u || ["data:", "javascript:", "mailto:", "tel:", "#", "blob:", "about:"].some((p) => u.startsWith(p));
}
const withScheme = (url: string) => (url.startsWith("//") ? `https:${url}` : url);
const isRelative = (url: string) => !url.includes("://") && !url.startsWith("//");
export function hostOf(url: string): string {
  try {
    return new URL(withScheme(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

type Collected = { points: Point[]; conns: { url: string; where: string }[]; inlineStyleBlock: number; inlineStyleAttr: number; inlineScript: number; inlineScripts: string[] };

export function collectRequestPoints(doc: Document): Collected {
  const raw: Point[] = [];
  const conns: { url: string; where: string }[] = [];
  let seq = 0;
  const group = (p: string) => `${p}-${seq++}`;
  const inNoscript = (el: Element) => !!el.closest("noscript");
  const w = (el: Element, s: string) => `${inNoscript(el) ? "noscript>" : ""}${s}`;
  const add = (kind: RequestKind, url: string | null | undefined, where: string, g?: string) => {
    const u = (url ?? "").trim();
    if (!u || isNonRequest(u)) return;
    raw.push(g ? { kind, url: u, where, group: g } : { kind, url: u, where });
  };
  const all = (sel: string) => Array.from(doc.querySelectorAll(sel));
  for (const el of all("script[src]")) add("script", el.getAttribute("src"), w(el, "script[src]"));
  const iconGroup = group("icon");
  for (const el of all("link[href]")) {
    const rel = (el.getAttribute("rel") ?? "").toLowerCase().trim();
    const href = el.getAttribute("href") ?? "";
    if (CONN_RELS.has(rel)) {
      if (!isNonRequest(href)) conns.push({ url: href.trim(), where: w(el, `link[${rel}]`) });
      continue;
    }
    const kind = REL_TO_KIND[rel] ?? rel.split(/\s+/).map((t) => REL_TO_KIND[t]).find(Boolean);
    if (kind) add(kind, href, w(el, `link[${rel}]`), kind === "icon" ? iconGroup : undefined);
  }
  for (const el of all("img")) {
    const srcset = el.getAttribute("srcset");
    const src = el.getAttribute("src");
    if (srcset) {
      const g = group("srcset");
      for (const c of srcset.split(",")) add("img", c.trim().split(/\s+/)[0], w(el, "img[srcset]"), g);
      if (src) add("img", src, w(el, "img[src]"), g);
    } else add("img", src, w(el, "img[src]"));
  }
  for (const el of all("source[srcset]")) {
    const g = group("srcset");
    for (const c of (el.getAttribute("srcset") ?? "").split(",")) add("img", c.trim().split(/\s+/)[0], w(el, "source[srcset]"), g);
  }
  for (const el of all("iframe[src]")) add("iframe", el.getAttribute("src"), w(el, "iframe"));
  for (const el of all("video[src],audio[src],source[src]")) add("media", el.getAttribute("src"), w(el, "media"));
  for (const el of all("video[poster]")) add("img", el.getAttribute("poster"), w(el, "video[poster]"));
  for (const el of all("object[data]")) add("object", el.getAttribute("data"), w(el, "object"));
  for (const el of all("embed[src]")) add("embed", el.getAttribute("src"), w(el, "embed"));
  for (const el of all("form[action]")) add("form", el.getAttribute("action"), w(el, "form"));
  let inlineStyleBlock = 0;
  for (const el of all("style")) {
    const t = el.textContent ?? "";
    const ns = inNoscript(el);
    if (!ns) inlineStyleBlock += Buffer.byteLength(t);
    for (const m of t.matchAll(new RegExp(CSS_URL, "gi"))) add("css-url", m[1], ns ? "noscript>style-block" : "style-block");
  }
  let inlineStyleAttr = 0;
  for (const el of all("[style]")) {
    const t = el.getAttribute("style") ?? "";
    const ns = inNoscript(el);
    if (!ns) inlineStyleAttr += Buffer.byteLength(t);
    for (const m of t.matchAll(new RegExp(CSS_URL, "gi"))) add("css-url", m[1], ns ? "noscript>style-attr" : "style-attr");
  }
  let inlineScript = 0;
  const inlineScripts: string[] = [];
  for (const el of all("script:not([src])")) {
    if (inNoscript(el)) continue;
    const t = el.textContent ?? "";
    if (!t) continue;
    // JSON-LD 等不执行的脚本：字节算进内联脚本，但不当作会发请求
    const type = (el.getAttribute("type") ?? "").toLowerCase().trim();
    inlineScript += Buffer.byteLength(t);
    if (type && type !== "module" && !type.includes("javascript") && !type.includes("ecmascript")) continue;
    inlineScripts.push(t);
    for (const m of t.matchAll(new RegExp(JS_URL, "g"))) add("js-literal", m[0], "inline-js");
  }
  const seen = new Set<string>();
  const points = raw.filter((p) => {
    const k = `${p.kind} ${p.url}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const seenConn = new Set<string>();
  return { points, conns: conns.filter((c) => (seenConn.has(c.url) ? false : (seenConn.add(c.url), true))), inlineStyleBlock, inlineStyleAttr, inlineScript, inlineScripts };
}

// ── 归类 ──────────────────────────────────────────────────────────────

const DATA_OUT = new Set<RequestKind>(["script", "form", "js-literal", "iframe"]);
const PIXEL_KINDS = new Set<RequestKind>(["img", "css-url"]);
/** 已知追踪 / 广告转化域名（等于或是其子域名才算；内容 CDN 不在里面） */
const TRACKING_HOSTS = [
  "facebook.com", "facebook.net", "google-analytics.com", "analytics.google.com", "googletagmanager.com", "googleadservices.com", "googlesyndication.com", "doubleclick.net",
  "analytics.twitter.com", "ads-twitter.com", "t.co", "bat.bing.com", "ads.linkedin.com", "snap.licdn.com", "ct.pinterest.com", "analytics.tiktok.com", "clarity.ms",
  "mc.yandex.ru", "criteo.com", "adnxs.com", "adsrvr.org", "hotjar.io", "matomo.cloud",
];
const STRONG_PARAMS = new Set(["tid", "cid", "ev", "events", "noscript", "gclid", "fbclid", "msclkid", "_fbp", "_fbc", "dr", "utm_source", "utm_medium", "utm_campaign", "measurement_id", "tracking_id"]);
const WEAK_PARAMS = new Set(["sid", "uid", "aid", "pid", "mid", "en", "ea", "ec", "el", "dt", "dp", "ul", "sr", "vp", "cd", "gtm", "ni", "z"]);
const isTrackingHost = (h: string) => TRACKING_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
function hasTrackingQuery(url: string): boolean {
  const at = url.indexOf("?");
  if (at < 0) return false;
  let weak = 0;
  for (const pair of url.slice(at + 1).split("#")[0]!.split("&")) {
    let name = pair.split("=")[0]!.trim();
    try {
      name = decodeURIComponent(name);
    } catch {
      /* 原样 */
    }
    name = name.toLowerCase();
    if (STRONG_PARAMS.has(name)) return true;
    if (WEAK_PARAMS.has(name)) weak++;
  }
  return weak >= 3;
}

type Bucket = "kumi" | "thirdParty" | "assets";
type Classified = { verdict: PageAudit["requests"]["verdict"]; kumi: PageAuditRequest[]; thirdParty: PageAuditRequest[]; assets: PageAuditRequest[]; relative: Point[]; preconnect: { url: string; host: string; where: string }[]; inlineVendors: { vendor: string; id: string }[] };

const RANK: Record<Bucket, number> = { thirdParty: 3, kumi: 2, assets: 1 };
const WEAK_IDENTITY = new Set<RequestKind>(["preload", "js-literal"]);

/** 按网址去重（同一网址浏览器只请求一次；where 合并），分回三档 */
export function classifyOrigins(c: Collected, ownHosts: ReadonlySet<string>): Classified {
  const relative: Point[] = [];
  const byUrl = new Map<string, { bucket: Bucket; item: PageAuditRequest & { group?: string }; wheres: string[]; unconditional: boolean }>();
  for (const p of c.points) {
    if (isRelative(p.url)) {
      relative.push(p);
      continue;
    }
    const host = hostOf(p.url);
    if (!host) {
      relative.push(p);
      continue;
    }
    const bucket: Bucket = ownHosts.has(host) ? "kumi" : DATA_OUT.has(p.kind) || (PIXEL_KINDS.has(p.kind) && (isTrackingHost(host) || hasTrackingQuery(p.url))) ? "thirdParty" : "assets";
    const item = { kind: p.kind, url: p.url, where: p.where, host, ...(p.group ? { group: p.group } : {}) };
    const key = withScheme(p.url);
    const cur = byUrl.get(key);
    if (!cur) {
      byUrl.set(key, { bucket, item, wheres: [p.where], unconditional: !p.group });
      continue;
    }
    if (!cur.wheres.includes(p.where)) cur.wheres.push(p.where);
    cur.unconditional ||= !p.group;
    const nextWeak = WEAK_IDENTITY.has(p.kind);
    const curWeak = WEAK_IDENTITY.has(cur.item.kind as RequestKind);
    if (nextWeak !== curWeak ? curWeak : RANK[bucket] > RANK[cur.bucket]) {
      cur.bucket = bucket;
      cur.item = item;
    }
  }
  const out: Record<Bucket, PageAuditRequest[]> = { kumi: [], thirdParty: [], assets: [] };
  for (const e of byUrl.values()) {
    const merged: PageAuditRequest & { group?: string } = { ...e.item, where: e.wheres.join(", ") };
    if (e.unconditional) delete merged.group;
    out[e.bucket].push(merged);
  }
  const all = c.inlineScripts.join("\n");
  const inlineVendors: { vendor: string; id: string }[] = [];
  // i18n-ignore：结构 · 内联脚本里 GA / FB 像素的初始化写法（与语言无关）
  const ga = all.match(/gtag\(\s*['"]config['"]\s*,\s*['"]([\w-]+)['"]/) ?? all.match(/ga\(\s*['"]create['"]\s*,\s*['"]([\w-]+)['"]/);
  if (ga) inlineVendors.push({ vendor: "google_analytics", id: ga[1]! });
  // i18n-ignore：结构 · 同上
  const fb = all.match(/fbq\(\s*['"]init['"]\s*,\s*['"](\d+)['"]/);
  if (fb) inlineVendors.push({ vendor: "facebook_pixel", id: fb[1]! });
  const preconnect = c.conns
    .filter((x) => !isRelative(x.url))
    .map((x) => ({ ...x, host: hostOf(x.url) }))
    .filter((x) => x.host && !ownHosts.has(x.host));
  return { verdict: out.thirdParty.length + inlineVendors.length === 0 ? "no-third-party" : "has-third-party", ...out, relative, preconnect, inlineVendors };
}

/** 外部请求按主机归组（同一主机下的不同网址只显示主机时看不出区别；使用者要判断的粒度本来就是主机） */
export function groupByHost(items: PageAuditRequest[]): { host: string; count: number; kinds: string[]; wheres: string[] }[] {
  const map = new Map<string, { count: number; kinds: Set<string>; wheres: Set<string> }>();
  for (const it of items) {
    const cur = map.get(it.host) ?? { count: 0, kinds: new Set<string>(), wheres: new Set<string>() };
    cur.count++;
    cur.kinds.add(it.kind);
    for (const w of it.where.split(", ")) cur.wheres.add(w);
    map.set(it.host, cur);
  }
  return [...map].map(([host, v]) => ({ host, count: v.count, kinds: [...v.kinds], wheres: [...v.wheres] })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}

// ── 阻塞 ──────────────────────────────────────────────────────────────

type Position = "head" | "body-early" | "body-end";
function positionOf(el: Element): Position {
  if (el.closest("head")) return "head";
  let cur: Element | null = el;
  while (cur && cur.tagName !== "BODY") {
    if (cur.nextElementSibling) return "body-early";
    cur = cur.parentElement;
  }
  return "body-end";
}
const executable = (type: string | null) => {
  if (!type) return true;
  const t = type.toLowerCase().trim();
  return t === "module" || t === "text/javascript" || t === "application/javascript" || t === "text/ecmascript";
};
const mediaBlocks = (media: string | null) => {
  if (!media) return true;
  const m = media.toLowerCase().trim();
  // i18n-ignore：结构 · 媒体查询里的 print / speech（与语言无关；没命中就按会阻塞首次绘制算）
  return m === "" || m === "all" || m === "screen" || !/\b(print|speech)\b/.test(m);
};

export function collectBlocking(doc: Document): { scripts: PageAudit["scripts"]; stylesheets: PageAudit["stylesheets"] } {
  const scripts: PageAudit["scripts"] = [];
  for (const el of Array.from(doc.querySelectorAll("script"))) {
    if (el.closest("noscript")) continue;
    const src = el.getAttribute("src");
    const type = el.getAttribute("type");
    const isModule = (type ?? "").toLowerCase().trim() === "module";
    const blocking = executable(type) ? (src ? !el.hasAttribute("async") && !el.hasAttribute("defer") && !isModule : !isModule) : false;
    scripts.push({ ...(src ? { src: src.trim() } : { bytes: Buffer.byteLength(el.textContent ?? "") }), ...(type ? { type } : {}), position: positionOf(el), blocking });
  }
  const stylesheets: PageAudit["stylesheets"] = [];
  for (const el of Array.from(doc.querySelectorAll("link[rel]"))) {
    if (!(el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet")) continue;
    const href = el.getAttribute("href");
    if (!href) continue;
    const media = el.getAttribute("media");
    stylesheets.push({ href: href.trim(), ...(media ? { media } : {}), position: positionOf(el), blocking: !el.hasAttribute("disabled") && mediaBlocks(media) });
  }
  return { scripts, stylesheets };
}

// ── 探测 ──────────────────────────────────────────────────────────────

export type ProbeResult = { ok: boolean; status?: number; contentLength?: number };
export type Probe = (urls: string[]) => Promise<Map<string, ProbeResult>>;

const PROBE_TIMEOUT_MS = 2_000;
const PROBE_CONCURRENCY = 8;
const PROBE_DEADLINE_MS = 8_000;
const PROBE_MAX = 60;

/** 只取响应头的探测（经 safeFetch：不连内网、不跟跳转）；过了整轮时限还没开始的不写（= 没探测，不是失败） */
export function safeProbe(): Probe {
  return async (urls) => {
    const { safeFetch } = await import("../network.ts");
    const list = [...new Set(urls)].slice(0, PROBE_MAX);
    const out = new Map<string, ProbeResult>();
    const until = Date.now() + PROBE_DEADLINE_MS;
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(PROBE_CONCURRENCY, list.length) }, async () => {
        while (i < list.length) {
          if (Date.now() >= until) return;
          const u = list[i++]!;
          try {
            const r = await safeFetch(u, { method: "HEAD", timeoutMs: PROBE_TIMEOUT_MS, headers: { "accept-encoding": "br, gzip" } });
            const len = r.headers.get("content-length");
            out.set(u, { ok: r.status >= 200 && r.status < 300, status: r.status, ...(len && /^\d+$/.test(len) ? { contentLength: Number(len) } : {}) });
          } catch {
            out.set(u, { ok: false });
          }
        }
      }),
    );
    return out;
  };
}

const PROBE_PRIORITY: Partial<Record<RequestKind, number>> = { img: 0, media: 0, object: 0, embed: 0, preload: 1, "css-url": 1, stylesheet: 2, script: 2, icon: 3, iframe: 3, form: 3 };

// ── 体积与可优化项 ──────────────────────────────────────────────────────

const PLACEHOLDER_HOSTS = new Set(["placehold.co", "via.placeholder.com", "placehold.it", "dummyimage.com"]);
// i18n-ignore：结构 · 非 WebP 图片的扩展名（与语言无关；没命中就不报这一条）
const NON_WEBP = /\.(jpe?g|png|gif|bmp|tiff?)(\?|#|$)/i;

function diagnose(r: Omit<PageAudit, "diagnostics" | "hosts">, used: number[]): PageAuditDiagnostic[] {
  const out: PageAuditDiagnostic[] = [];
  const blockingSrc = r.scripts.filter((s) => s.blocking && !!s.src).length;
  if (blockingSrc) out.push({ key: "blocking-script", severity: "suggestion", count: blockingSrc });
  const sheets = r.stylesheets.filter((s) => s.blocking).length;
  if (sheets) out.push({ key: "blocking-stylesheet", severity: "info", count: sheets });
  const unknown = r.weight.payload.breakdown.filter((b) => b.precision === "unknown").length;
  if (unknown) out.push({ key: "unknown-size-resource", severity: "suggestion", count: unknown });
  const nonWebp = r.requests.assets.filter((a) => (a.kind === "img" || a.kind === "css-url") && NON_WEBP.test(a.url)).length;
  if (nonWebp) out.push({ key: "non-webp-external-image", severity: "suggestion", count: nonWebp });
  if (r.weight.placeholderImages) out.push({ key: "placeholder-remaining", severity: "suggestion", count: r.weight.placeholderImages });
  const fonts = narrowableFonts(r, used);
  if (fonts.length) out.push({ key: "font-weight-narrowable", severity: "suggestion", families: fonts });
  return out;
}

/**
 * 可收窄的字重：Google Fonts 样式表声明的字重比页面用到的多（页面 class 里的 font-* 字重与样式里的 font-weight 都算用到）。
 * 只对 Google Fonts 的 css / css2 地址判断；页面没声明 font-weight 时按 400 计；拿不准时不报。
 */
function narrowableFonts(r: Omit<PageAudit, "diagnostics" | "hosts">, used: number[]): string[] {
  const out: string[] = [];
  for (const it of [...r.requests.assets, ...r.requests.kumi]) {
    let u: URL;
    try {
      u = new URL(withScheme(it.url));
    } catch {
      continue;
    }
    if (u.hostname !== "fonts.googleapis.com" || !/^\/css2?$/.test(u.pathname)) continue;
    for (const fam of u.searchParams.getAll("family")) {
      const [name, spec] = fam.split(":");
      // i18n-ignore：结构 · Google Fonts 的字重写法 wght@400;700（与语言无关）
      const m = spec?.match(/wght@([\d;.,]+)/);
      const weights = m ? [...new Set(m[1]!.split(/[;,]/).map((x) => Number(x.split("..")[0])).filter((n) => Number.isFinite(n)))] : [];
      if (weights.length > 1 && weights.some((w) => !used.includes(w))) out.push(name!.replace(/\+/g, " "));
    }
  }
  return [...new Set(out)];
}

// i18n-ignore：结构 · Tailwind 字重类名与 CSS font-weight 声明（与语言无关）
const WEIGHT_CLASS: Record<string, number> = { thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
function usedWeights(doc: Document): number[] {
  const out = new Set<number>([400]);
  for (const el of Array.from(doc.querySelectorAll("[class]")))
    for (const c of (el.getAttribute("class") ?? "").split(/\s+/)) {
      // i18n-ignore：结构 · Tailwind 字重类名（与语言无关；没命中就不算用到这个字重）
      const m = /(?:^|:)font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/.exec(c);
      if (m) out.add(WEIGHT_CLASS[m[1]!]!);
    }
  for (const el of Array.from(doc.querySelectorAll("style")))
    for (const m of (el.textContent ?? "").matchAll(/font-weight\s*:\s*(\d{3})/g)) out.add(Number(m[1]));
  if (doc.querySelector("h1,h2,h3,h4,h5,h6,b,strong,th")) out.add(700);
  return [...out].sort((a, b) => a - b);
}

export type AuditInput = {
  /** 发布产物（finalizeHtml 之后） */
  html: string;
  /** 随页面发出的文件（相对路径，例如 img/<sha>.webp）→ 精确字节数 */
  localSizes: ReadonlyMap<string, number>;
  /** Kumi 自己的主机（信标、表单内嵌） */
  ownHosts: ReadonlySet<string>;
  noIndex: boolean;
  /** 不给 = 外链一律「没探测」 */
  probe?: Probe;
};

export async function auditHtml(i: AuditInput): Promise<PageAudit> {
  const doc = new JSDOM(i.html).window.document;
  const collected = collectRequestPoints(doc);
  const classified = classifyOrigins(collected, i.ownHosts);
  const blocking = collectBlocking(doc);
  const external = [...classified.kumi, ...classified.thirdParty, ...classified.assets].filter((p) => p.kind !== "js-literal");
  const targets = [...external].sort((a, b) => (PROBE_PRIORITY[a.kind as RequestKind] ?? 4) - (PROBE_PRIORITY[b.kind as RequestKind] ?? 4)).map((p) => withScheme(p.url));
  const probed = i.probe && targets.length ? await i.probe(targets) : new Map<string, ProbeResult>();

  const breakdown: PageAuditWeightItem[] = [{ kind: "document", bytes: (await brotli(Buffer.from(i.html, "utf8"))).length, precision: "exact" }];
  // 随页面发出的文件（相对路径）：精确
  const seenLocal = new Set<string>();
  for (const p of classified.relative) {
    const key = p.url.replace(/^\.\//, "").split(/[?#]/)[0]!;
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    const n = i.localSizes.get(key);
    if (n !== undefined) breakdown.push({ kind: p.kind, host: "", bytes: n, precision: "exact" });
  }
  // 同一组候选（srcset、多个图标）只算一张：取测得最大的
  const sizeOf = (u: string) => probed.get(withScheme(u))?.contentLength ?? -1;
  const groups = new Map<string, PageAuditRequest & { group?: string }>();
  const singles: PageAuditRequest[] = [];
  for (const p of external as (PageAuditRequest & { group?: string })[]) {
    if (!p.group) singles.push(p);
    else if (!groups.has(p.group) || sizeOf(p.url) > sizeOf(groups.get(p.group)!.url)) groups.set(p.group, p);
  }
  let placeholderImages = 0;
  for (const p of [...singles, ...groups.values()]) {
    const r = probed.get(withScheme(p.url));
    const item: PageAuditWeightItem =
      r?.contentLength !== undefined
        ? { kind: p.kind, host: p.host, bytes: r.contentLength, precision: "probed" }
        : { kind: p.kind, host: p.host, bytes: 0, precision: "unknown", unknownReason: !r ? "notProbed" : r.ok ? "noContentLength" : "probeFailed", ...(r && !r.ok && r.status ? { unknownStatus: r.status } : {}) };
    if (PLACEHOLDER_HOSTS.has(p.host)) {
      placeholderImages++;
      item.kind = "placeholder";
    }
    breakdown.push(item);
  }
  const base: Omit<PageAudit, "diagnostics" | "hosts"> = {
    requests: { verdict: classified.verdict, kumi: classified.kumi, thirdParty: classified.thirdParty, assets: classified.assets, preconnect: classified.preconnect, inlineVendors: classified.inlineVendors },
    libraries: libraries(classified),
    scripts: blocking.scripts,
    stylesheets: blocking.stylesheets,
    weight: {
      code: { htmlBytes: Buffer.byteLength(i.html), inlineStyleBlock: collected.inlineStyleBlock, inlineStyleAttr: collected.inlineStyleAttr, inlineScript: collected.inlineScript },
      payload: { totalBytes: breakdown.reduce((s, b) => s + b.bytes, 0), requestCount: breakdown.length, breakdown },
      placeholderImages,
    },
    noIndex: i.noIndex,
  };
  return { ...base, hosts: { thirdParty: groupByHost(classified.thirdParty), assets: groupByHost(classified.assets), kumi: groupByHost(classified.kumi) }, diagnostics: diagnose(base, usedWeights(doc)) };
}

/** 外链脚本库：主流 CDN 路径里带包名与版本时认出来；认不出只给主机与地址，不猜 */
function libraries(c: Classified): PageAudit["libraries"] {
  const external: PageAudit["libraries"]["external"] = [];
  for (const it of [...c.thirdParty, ...c.assets]) {
    if (it.kind !== "script") continue;
    let path = "";
    try {
      path = new URL(withScheme(it.url)).pathname;
    } catch {
      /* 认不出 */
    }
    let m: RegExpMatchArray | null = null;
    // i18n-ignore：结构 · jsDelivr / unpkg / cdnjs 的主机与路径格式（与语言无关；没命中就只给主机与地址）
    if (/(^|\.)jsdelivr\.net$/.test(it.host)) m = path.match(/^\/npm\/(@[^/@]+\/[^/@]+|[^/@]+)(?:@([^/]+))?/);
    // i18n-ignore：结构 · 同上（没命中就只给主机与地址）
    else if (/(^|\.)unpkg\.com$/.test(it.host)) m = path.match(/^\/(@[^/@]+\/[^/@]+|[^/@]+)(?:@([^/]+))?/);
    // i18n-ignore：结构 · 同上（没命中就只给主机与地址）
    else if (/(^|\.)cdnjs\.cloudflare\.com$/.test(it.host)) m = path.match(/^\/ajax\/libs\/([^/]+)\/([^/]+)/);
    external.push({ url: it.url, host: it.host, ...(m?.[1] ? { name: m[1] } : {}), ...(m?.[2] ? { version: m[2] } : {}) });
  }
  return { external };
}

/** 体检结果缓存多久（内容与设置没变时，几分钟内再打开不重新探测外链） */
export const AUDIT_CACHE_MS = 5 * 60_000;
/** 每个工作空间 10 分钟内最多真正做几次体检（每次最多探测 60 个外链；命中缓存不算） */
export const AUDIT_RATE = { limit: 20, windowMs: 10 * 60_000 };

/**
 * 这份页面的页面体检：草稿现编（与发布同一条编译），按现在的 SEO 与分享设置做成发布产物，再静态分析；随页面发出的图片按登记的字节数精确计。
 * 读权限即可（纯展示）。外链探测经 safeFetch。
 * 结果按「草稿哈希 + SEO 快照 + 对外地址」缓存 5 分钟（正文在对象存储，settings.auditCache 记指针，多节点共用）；fresh = 不用缓存（「重新检测」）。
 * 真正做体检按工作空间共享限流（server/cluster/ratelimit.ts），超了 429。
 */
export async function pageAudit(ctx: import("../store").Context, id: string, o: { probe?: Probe; fresh?: boolean } = {}): Promise<PageAudit> {
  const { loadPage } = await import("./service.ts");
  const { compileFor, finalizeHtml } = await import("./compile.ts");
  const { snapshotFor } = await import("./seo.ts");
  const { publicBaseUrl } = await import("../oauth.ts");
  const { altsOf } = await import("../images/service.ts");
  const { repo } = await import("../db/data-source.ts");
  const { ModuleMedia } = await import("../db/entities.ts");
  const { IMAGE_EXT } = await import("../../shared/images.ts");
  const { row } = await loadPage(ctx, id);
  const c = await compileFor(ctx, row.draft);
  if (!c.document) {
    const { fail } = await import("../store");
    fail(409, "页面没能生成成品，请在编辑器里检查页面结构", undefined, { code: "lp_not_compiled" });
  }
  const base = publicBaseUrl();
  const snapshot = await snapshotFor(ctx, row);
  const { createHash } = await import("node:crypto");
  const { snapshotKey } = await import("../../shared/landing-pages/seo.ts");
  const S = await import("./seo.ts");
  const { putBlob, getBlobText } = await import("../blobs/store.ts");
  const key = createHash("sha256").update([row.draftSha, snapshotKey(snapshot), base, row.publishedUrl ?? ""].join("\n")).digest("hex").slice(0, 32);
  const cached = S.settingsOf(row).auditCache;
  if (!o.fresh && cached && cached.key === key && Date.now() - cached.at < AUDIT_CACHE_MS) {
    const text = await getBlobText(ctx.workspaceId, cached.sha).catch(() => null);
    if (text) {
      try {
        return JSON.parse(text) as PageAudit;
      } catch {
        /* 坏的重新做 */
      }
    }
  }
  const { rateLimit } = await import("../cluster/ratelimit.ts");
  const rl = await rateLimit(`lp_audit:${ctx.workspaceId}`, AUDIT_RATE.limit, AUDIT_RATE.windowMs);
  if (!rl.ok) {
    const { fail } = await import("../store");
    fail(429, "页面体检做得太频繁了，{s} 秒后再试", { s: rl.retryAfter }, { code: "rate_limited" });
  }
  const html = finalizeHtml(c.document, row.id, base, await altsOf(ctx.workspaceId, row.id), { snapshot, pageUrl: row.publishedUrl, icons: null });
  const media = await repo(ModuleMedia).find({ where: { workspaceId: ctx.workspaceId, ownerAssetId: row.id }, select: { id: true, sha256: true, mime: true, bytes: true } });
  const localSizes = new Map(media.filter((m) => IMAGE_EXT[m.mime]).map((m) => [`img/${m.sha256}.${IMAGE_EXT[m.mime]}`, Number(m.bytes)]));
  const result = await auditHtml({ html, localSizes, ownHosts: new Set([hostOf(base)].filter(Boolean)), noIndex: snapshot.seo.noIndex, probe: o.probe ?? safeProbe() });
  const ref = await putBlob(ctx.workspaceId, JSON.stringify(result));
  await S.casSettings(ctx, row.id, (cur) => ({ ...cur, auditCache: { key, sha: ref.sha, at: Date.now() } }), { touch: false }).catch(() => undefined);
  return result;
}
