/**
 * 导入网页（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「导入」、§8；照 Ptengine frontend-base views/landing-pages/import/* 的检查与审阅流程，
 * 产物是 v4 可编辑页）：服务端 server/landing-pages/import.ts 与新建落地页的「导入网页」共用的类型、上限与纯函数。
 *
 * - 来源：上传 HTML（前端与服务端都先看前 4KB）/ ZIP（≤ 50MB；路径穿越、符号链接、压缩炸弹在服务端读中央目录时就拒）/ 网址（safeFetch）。
 * - 第三方脚本识别（classifyScripts）：GA / GTM / Meta Pixel / 外部表单 / 其他第三方 / 页面自己的脚本；同一个 ID 的外链 + 内联 + noscript 归成一条。
 *   保留的第三方进页面「代码」（Task 13 的页面代码标签，GTM 认出容器 ID 时用 gtm 类型，其余 custom 原样）。
 */
import type { CodePosition, CodeSnippet } from "./code.ts";

// ── 上限 ───────────────────────────────────────────────────────────────

export const IMPORT_LIMITS = {
  /** 单个 HTML 文件 */
  htmlBytes: 10 * 1024 * 1024,
  /** ZIP 包 */
  zipBytes: 50 * 1024 * 1024,
  /** ZIP：条目数（含目录） */
  zipEntries: 3000,
  /** ZIP：单个条目解压后 */
  zipEntryBytes: 30 * 1024 * 1024,
  /** ZIP：要读的条目解压后合计 */
  zipTotalBytes: 200 * 1024 * 1024,
  /** ZIP：单个条目压缩比（解压后 ÷ 压缩后，解压后超过 1MB 的条目才算） */
  zipRatio: 100,
  /** 入口 HTML 解析前的上限（超出截断并提示） */
  parseHtmlBytes: 3 * 1024 * 1024,
  /** 样式表合计 */
  cssBytes: 2 * 1024 * 1024,
  /** 外链样式表个数（有的站点拆成几十个小文件） */
  stylesheets: 80,
  /** 图片张数 */
  images: 150,
  /** 单张图片 */
  imageBytes: 10 * 1024 * 1024,
  /** 图片合计 */
  imagesTotalBytes: 80 * 1024 * 1024,
  /** 字体文件个数 */
  fonts: 8,
  /** 区块数（多的截掉，提示） */
  sections: 60,
} as const;

// ── 嗅探 ───────────────────────────────────────────────────────────────

// i18n-ignore：结构 · HTML 文件头的标记（与语言无关）
const HTML_MARKERS = ["<!doctype", "<html", "<head", "<body"];

/** 单个 .html 上传前的轻量预检（照上游 htmlSniff.ts）：去掉 BOM 与空白后以 `<` 开头，且头部有常见 HTML 标记之一 */
export function looksLikeHtml(head: string): boolean {
  const text = head.replace(/^[﻿\s]+/, "");
  if (!text.startsWith("<")) return false;
  const lower = text.toLowerCase();
  return HTML_MARKERS.some((m) => lower.includes(m));
}

/** 字节开头是不是 ZIP（本地文件头 PK\x03\x04；空包 PK\x05\x06） */
export const isZipHead = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 0x03 && b[3] === 0x04) || (b[2] === 0x05 && b[3] === 0x06));

/** ZIP 条目名哪里不安全（路径穿越、绝对路径、盘符、反斜杠、控制字符）；安全返回 null */
export function zipPathProblem(name: string): string | null {
  if (!name) return "empty";
  // i18n-ignore-start：结构 · 路径规则（与语言无关）
  if (/[\u0000-\u001f]/.test(name)) return "control";
  if (name.includes("\\")) return "backslash";
  if (name.startsWith("/")) return "absolute";
  if (/^[A-Za-z]:/.test(name)) return "drive";
  if (name.split("/").some((seg) => seg === "..")) return "traversal";
  // i18n-ignore-end
  return null;
}

// ── 状态与结果（GET /api/landing-pages/imports/:id） ─────────────────────

export type ImportSourceKind = "html" | "zip" | "url";
export type ImportStatus = "queued" | "running" | "ready" | "failed" | "committed";
/** 处理到哪一步：取网页 / 解包 / 取图片与样式 / 转换 */
export type ImportPhase = "fetch" | "unpack" | "assets" | "convert";
/**
 * 失败的原因（界面按码给人话，见 src/features/landing-pages/import/importText.ts）：
 * not_html 不是网页；no_html_entry 包里没有 HTML；zip_unsupported 加密 / ZIP64 / 不认得的压缩方式；zip_too_large 太大或压缩炸弹；zip_path 非法路径 / 符号链接；
 * too_large 文件太大；fetch_refused 内网或不合规地址；fetch_failed 打不开；fetch_http 网站回了错误；too_complex 结构异常解析不了；timeout 超时；internal 其他
 */
export type ImportErrorCode = "not_html" | "no_html_entry" | "zip_unsupported" | "zip_too_large" | "zip_path" | "too_large" | "fetch_refused" | "fetch_failed" | "fetch_http" | "too_complex" | "timeout" | "expired" | "internal";

export type ImportScriptKind = "ga" | "gtm" | "meta" | "form" | "other" | "page";

/** 识别出的一条脚本（同一个追踪 ID 的外链、内联、noscript 合成一条） */
export interface ImportScript {
  id: string;
  kind: ImportScriptKind;
  /** 给人看的名字：GA / GTM / Meta Pixel 用行业叫法带 ID，其余用来源主机 */
  label: string;
  /** 来源主机（第三方） */
  host?: string;
  /** 追踪 ID（GA 的 G- / UA-、GTM 容器 ID、Meta 像素 ID） */
  trackingId?: string;
  /** 原页面里放在哪 */
  position: CodePosition;
  /** 能不能保留：压缩包里的本地脚本文件太大、超出代码上限时不能 */
  keepable: boolean;
  /** 默认保留（第三方默认保留，页面脚本默认不保留） */
  keepDefault: boolean;
  /** 合起来的代码多大（字节） */
  bytes: number;
}

/** 还原风险：导入时没还原或只能近似的地方（审阅页的「警告与还原风险」、编辑器页面检查里的「导入时没还原的」） */
export type ImportRiskKind =
  | "iframe"
  | "canvas"
  | "form"
  | "video"
  | "carousel"
  | "animation"
  | "fixed"
  | "image_missing"
  | "styles_partial"
  | "truncated"
  | "page_scripts"
  | "code_budget"
  | "gradient";
export interface ImportRisk {
  kind: ImportRiskKind;
  /** 几处 */
  count: number;
  /** 补充（例：嵌入内容的主机、没取到的图片文件名），给人看 */
  detail?: string;
  /** 在哪个区块（导入页的区块 data-pt-id；编辑器里点一下定位） */
  ptId?: string;
  /** 区块名 */
  section?: string;
}

export interface ImportSourceInfo {
  kind: ImportSourceKind;
  /** 文件名或网址的主机 */
  name: string;
  url?: string;
  bytes?: number;
}

export interface ImportResultView {
  title: string;
  lang: string;
  sections: number;
  images: { stored: number; failed: number };
  fonts: { families: string[]; files: number };
  scripts: ImportScript[];
  /** 页面自己的脚本（作为一组：保留 / 丢弃） */
  pageScripts: { count: number; keepable: number };
  risks: ImportRisk[];
  /** ZIP：入口 HTML 与包里的文件数 */
  entry?: string;
  files?: number;
}

/**
 * 导入网页审阅时建议发到的客户域名（GET 导入时带上，计划 2026-11-22-ptengine-native Task 8）：源网址的主机就是工作空间的某个域名（exact），
 * 或与它同一个主域；path 是原网页的路径（规范化后；不合 Kumi 路径规则时 null，让人自己填）。status 是域名现在的状态（不是 active 时只提示、不能预设）。
 */
export interface ImportDomainSuggestion {
  domainId: string;
  host: string;
  unicode: string;
  status: import("../domains/api.ts").DomainStatus;
  exact: boolean;
  path: string | null;
}

export interface ImportView {
  id: string;
  status: ImportStatus;
  phase?: ImportPhase;
  progress?: { done: number; total: number };
  source: ImportSourceInfo;
  createdAt: number;
  updatedAt: number;
  error?: { code: ImportErrorCode; message: string };
  result?: ImportResultView;
  /** 已经转成页面（committed） */
  pageId?: string;
  /** 过期时间（到点删掉） */
  expiresAt: number;
  /** 源网址落在工作空间的客户域名上时：建议发到那里（只在网址导入、处理完时有） */
  domainSuggestion?: ImportDomainSuggestion;
}

/** 页面 settings 里记的导入来源（commit 时写；用户改不了，风险可「知道了」清掉） */
export interface LandingPageImportLink {
  importId: string;
  source: ImportSourceInfo;
  at: number;
  /** 原页精简结构（对象存储；import_page 读它） */
  structureSha: string | null;
  /** 还没兑付的开场指令（对象存储；只给导入的那个人，编辑器第一次打开时读走即清） */
  kickoffSha: string | null;
  kickoffFor: string | null;
  kickoffMode?: "send" | "fill";
  risks: ImportRisk[];
}

/** GET 落地页时带的「导入来源」 */
export interface LandingPageImportView {
  source: ImportSourceInfo;
  at: number;
  kickoffPending: boolean;
  risks: ImportRisk[];
}

/** 提交（转成可编辑页面）的请求 */
export interface ImportCommitBody {
  name: string;
  /** 每条第三方脚本保留 / 丢弃（不给按默认） */
  decisions?: Record<string, boolean>;
  /** 保留页面自己的脚本（默认 false） */
  keepPageScripts?: boolean;
  /** 版权确认（必须 true） */
  copyright: boolean;
}

// ── 脚本识别 ───────────────────────────────────────────────────────────

/** 原页面里的一段脚本（worker 抽出来的原样） */
export interface RawScript {
  /** 外链地址（绝对；压缩包里的本地文件是 zip: 开头的相对路径） */
  src?: string;
  /** 内联代码，或压缩包里本地脚本文件的内容（截到 64KB） */
  code?: string;
  position: CodePosition;
  /** type / async / defer / id 等原属性（重建 <script> 用） */
  attrs: Record<string, string>;
}

// i18n-ignore-start：结构 · 第三方脚本的地址与代码特征（与语言无关）
// i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
const GA_SRC = /(?:googletagmanager\.com\/gtag\/js|google-analytics\.com\/(?:analytics|ga)\.js)/i;
const GA_ID = /\b(G-[A-Z0-9]{4,}|UA-\d{4,}-\d+)\b/;
// i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
const GTM_SRC = /googletagmanager\.com\/(?:gtm\.js|ns\.html)/i;
const GTM_ID = /\b(GTM-[A-Z0-9]{4,})\b/;
// i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
const META_SRC = /connect\.facebook\.net\/[^"'\s]*fbevents\.js|facebook\.com\/tr[?/]/i;
const META_INIT = /fbq\(\s*['"]init['"]\s*,\s*['"](\d{5,})['"]/;
const META_ID = /[?&]id=(\d{5,})/;
// i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
const FORM_HOSTS = /(?:^|\.)(?:hsforms\.net|hsforms\.com|hubspot\.com|typeform\.com|jotform\.com|jotfor\.ms|formrun\.jp|form\.run|list-manage\.com|chimpstatic\.com|tally\.so|wufoo\.com|formstack\.com|cognitoforms\.com|paperform\.co|mktoweb\.com|marketo\.com|pardot\.com|formzu\.net|forms\.office\.com|forms\.gle|docs\.google\.com)$/i;
const URL_IN_CODE = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\//gi;
// i18n-ignore-end

const hostOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};
const sameSite = (a: string, b: string | null) => {
  if (!b) return false;
  const tail = (h: string) => h.split(".").slice(-2).join(".");
  return a === b || tail(a) === tail(b);
};
const utf8 = (s: string) => new TextEncoder().encode(s).length;
const escAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** 一段原脚本重建成 <script> 标签（外链 / 内联；压缩包里的本地文件按内联） */
export function scriptTag(s: RawScript): string {
  const attrs = Object.entries(s.attrs)
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    .filter(([k]) => /^(?:type|async|defer|id|crossorigin|charset|nomodule|data-[\w-]+)$/i.test(k) && k.toLowerCase() !== "src")
    .map(([k, v]) => (v === "" ? ` ${k}` : ` ${k}="${escAttr(v)}"`))
    .join("");
  if (s.src && !s.src.startsWith("zip:")) return `<script src="${escAttr(s.src)}"${attrs}></script>`;
  return `<script${attrs}>${(s.code ?? "").replace(/<\/script/gi, "<\\/script")}</script>`;
}

type Group = { kind: ImportScriptKind; label: string; host?: string; trackingId?: string; position: CodePosition; parts: RawScript[]; noscripts: string[]; keepable: boolean };

/**
 * 分类并分组（规则见文件头）。pageHost：网址导入时页面的主机（同站的外链算页面脚本）；上传的为 null（只有 https 外链算第三方）。
 * noscripts：原页面里的 <noscript> 片段（只认追踪像素：GTM 的 ns.html、Meta 的 facebook.com/tr，跟着各自的条目走）。
 */
export function classifyScripts(raw: RawScript[], noscripts: string[], pageHost: string | null): { scripts: ImportScript[]; groups: Map<string, { item: ImportScript; parts: RawScript[]; noscripts: string[] }> } {
  const groups = new Map<string, Group>();
  let n = 0;
  const add = (key: string, g: Omit<Group, "parts" | "noscripts" | "keepable">, s: RawScript, keepable: boolean) => {
    const cur = groups.get(key);
    if (cur) {
      cur.parts.push(s);
      cur.keepable &&= keepable;
      if (s.position === "head") cur.position = "head";
      return;
    }
    groups.set(key, { ...g, parts: [s], noscripts: [], keepable });
  };
  for (const s of raw) {
    const src = s.src ?? "";
    const code = s.code ?? "";
    const local = src.startsWith("zip:");
    const host = src && !local ? hostOf(src) : null;
    const hay = `${src}\n${code}`;
    // 压缩包里的本地脚本：内容带过来（≤ 16KB 才能放进页面代码），太大的不能保留
    const keepable = !local || (!!code && utf8(code) <= 16 * 1024);
    const gtm = GTM_ID.exec(hay)?.[1];
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    if (gtm && (GTM_SRC.test(hay) || /gtm\.js/.test(code))) {
      add(`gtm:${gtm}`, { kind: "gtm", label: `Google Tag Manager · ${gtm}`, trackingId: gtm, position: s.position, host: "googletagmanager.com" }, s, true);
      continue;
    }
    if (GA_SRC.test(hay) || /\bgtag\(\s*['"]config['"]/.test(code) || /\bga\(\s*['"]create['"]/.test(code)) {
      const id = GA_ID.exec(hay)?.[1];
      add(`ga:${id ?? n++}`, { kind: "ga", label: id ? `Google Analytics · ${id}` : "Google Analytics", ...(id ? { trackingId: id } : {}), position: s.position, host: "google-analytics.com" }, s, true);
      continue;
    }
    if (META_SRC.test(hay) || /\bfbq\(/.test(code)) {
      const id = META_INIT.exec(code)?.[1] ?? META_ID.exec(src)?.[1];
      add(`meta:${id ?? "_"}`, { kind: "meta", label: id ? `Meta Pixel · ${id}` : "Meta Pixel", ...(id ? { trackingId: id } : {}), position: s.position, host: "facebook.net" }, s, true);
      continue;
    }
    // 第三方：外链主机与页面不同；内联代码里动态加载别家脚本（createElement('script') + 外部地址）也算
    let third = host && !sameSite(host, pageHost) ? host : null;
    if (!third && !src && /createElement\(\s*['"]script['"]\s*\)|\.src\s*=/.test(code)) {
      for (const m of code.matchAll(URL_IN_CODE)) {
        const h = m[1]!.toLowerCase();
        if (!sameSite(h, pageHost)) {
          third = h;
          break;
        }
      }
    }
    if (third) {
      const form = FORM_HOSTS.test(third);
      add(`${form ? "form" : "other"}:${third}`, { kind: form ? "form" : "other", label: third, host: third, position: s.position }, s, true);
      continue;
    }
    add(`page:${n++}`, { kind: "page", label: local ? src.slice(4) : src ? (hostOf(src) ?? src).slice(0, 120) : "inline", position: s.position }, s, keepable);
  }
  // noscript 像素跟着各自的条目（没有对应条目的不要：单独的像素图不执行脚本也能被浏览器加载，进代码也意义不大）
  for (const ns of noscripts) {
    const gtm = GTM_SRC.test(ns) ? GTM_ID.exec(ns)?.[1] : undefined;
    // i18n-ignore：结构 · HTML / CSS 的标签名、属性、关键字与地址格式（与语言无关；没命中按普通内容处理）
    const meta = /facebook\.com\/tr/i.test(ns) ? (META_ID.exec(ns)?.[1] ?? "_") : undefined;
    const key = gtm ? `gtm:${gtm}` : meta ? `meta:${meta}` : null;
    const g = key ? (groups.get(key) ?? (meta ? [...groups.entries()].find(([k]) => k.startsWith("meta:"))?.[1] : undefined)) : undefined;
    if (g) g.noscripts.push(ns);
  }
  const out = new Map<string, { item: ImportScript; parts: RawScript[]; noscripts: string[] }>();
  let i = 0;
  for (const [, g] of groups) {
    const id = `s${++i}`;
    const bytes = g.parts.reduce((sum, p) => sum + utf8(scriptTag(p)), 0) + g.noscripts.reduce((sum, x) => sum + utf8(x), 0);
    const item: ImportScript = {
      id,
      kind: g.kind,
      label: g.label,
      ...(g.host ? { host: g.host } : {}),
      ...(g.trackingId ? { trackingId: g.trackingId } : {}),
      position: g.position,
      keepable: g.keepable && bytes <= 32 * 1024,
      keepDefault: g.kind !== "page",
      bytes,
    };
    out.set(id, { item, parts: g.parts, noscripts: g.noscripts });
  }
  return { scripts: [...out.values()].map((x) => x.item), groups: out };
}

/** 保留的一条脚本 → 页面代码标签：GTM 认出容器 ID 用 gtm 类型（服务端展开官方片段），其余 custom 原样（外链 + 内联 + noscript 按原顺序） */
export function snippetOf(g: { item: ImportScript; parts: RawScript[]; noscripts: string[] }, idOf: () => string): CodeSnippet {
  const name = g.item.label.slice(0, 80);
  if (g.item.kind === "gtm" && g.item.trackingId) return { id: idOf(), name, enabled: true, type: "gtm", containerId: g.item.trackingId };
  const code = [...g.parts.map(scriptTag), ...g.noscripts].join("\n");
  // head 里的追踪代码留在 head；body 里的放 body 结尾（重建后的页面结构不同，body 开头没有意义）
  return { id: idOf(), name, enabled: true, type: "custom", position: g.item.position === "head" ? "head" : "bodyEnd", code };
}
