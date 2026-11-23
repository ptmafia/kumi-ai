/**
 * 表单公开端（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7「公开端」、§9）：填写者匿名访问，由 server/modules/public-router.ts 分派。
 *
 *   GET  /f/:code                            填写页：服务端渲染外壳 + 生成的 runtime（带 nonce 内联）+ 已发布版本的定义
 *   GET  /f/p/:token                         预览页：最新草稿，不发请求、提交不保存；只许 Kumi 自己嵌入
 *   GET  /f/embed.js                         内嵌 / 弹窗脚本
 *   OPTIONS|POST /api/public/forms/:code/responses   提交（在 CSRF 检查之前、自带 CORS；不读也不发 Cookie）
 *
 * 边界（语义照 survey-form backend/src/public.ts）：
 * - 只靠不可猜的 10 位公开码定位表单（先过 PUBLIC_CODE_RE：没发布过的表单库里存的是占位码）；只读已发布版本，只写这份表单的答卷。
 * - 来源：浏览器请求（带 Origin）要是 Kumi 自己的页面、或在表单的来源白名单里（白名单为空 = 任何网站都行，回 `*`）；
 *   CORS 回显只给放行的来源，永不 Allow-Credentials。没有 Origin 的是接口调用，要 x-submit-key（只存哈希）。
 * - 限流：按 IP + 表单（跨节点共享的数据库计数，server/cluster/ratelimit.ts）；正文 ≤ 256KB；答案按定义清洗、超长报错、不在跳转路径上的丢弃。
 * - 分步提交：同一个答卷 id 覆盖更新（只更新未完成的）；完成后再交同一个 id 回 already_submitted（客户端按成功处理）。
 * - 完整答卷进本体（server/forms/ontology.ts）：失败只记日志，答卷照样保存。
 */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { Assets, FormResponses, Forms, ModuleMedia, type FormRow } from "../db/entities.ts";
import { readStoredBytes } from "../engine/assets.ts";
import { IMAGE_EXT, IMAGE_FILE_RE, imageRefsIn, rewriteImagesForPublish } from "../../shared/images.ts";
import { ApiError, fail, now, transaction, type Context } from "../store";
import { clientIp } from "../auth.ts";
import { rateLimit, _resetRateLimitsForTests } from "../cluster/ratelimit.ts";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { pageThemeCss } from "../page-tokens.ts";
import { msg, translate } from "../../shared/i18n/index.ts";
import { allQuestions, detailKey, dirOf, fieldNames, hasOptions, isEmptyAnswer, isLocale, isShown, matchLocale, resolvedQuestion, tx, validateAnswer, type Answers, type FormDef, type Locale } from "../../shared/forms/form.ts";
import { answerFieldsOf, resolveAnswers } from "../../shared/forms/lint.ts";
import type { Channel, ClosedReason, SubmitBody } from "../../shared/forms/api.ts";
import { EMBED_JS, STANDALONE_JS } from "./runtime.generated.ts";
import { completesOf, draftOf, effectiveStatus, hashSubmitKey, isPublicCode, PREVIEW_TOKEN_RE, publishedDef, settingsOf, withDraft } from "./service.ts";

// ── 读表单 ─────────────────────────────────────────────────────────────

type Loaded = { row: FormRow; def: FormDef; version: number; closed: ClosedReason | null };

/** 资产还在（没进回收站） */
async function assetAlive(id: string): Promise<boolean> {
  const a = await repo(Assets).findOne({ where: { id }, select: { id: true, deletedAt: true } });
  return !!a && (a.deletedAt === null || a.deletedAt === undefined);
}

async function loadPublished(code: string): Promise<Loaded | null> {
  if (!isPublicCode(code)) return null;
  const row = await repo(Forms).findOneBy({ code });
  if (!row || !row.publishedVersion || !(await assetAlive(row.id))) return null;
  const pub = await publishedDef(row);
  if (!pub) return null;
  const s = settingsOf(row);
  const { status, closedReason } = effectiveStatus(row, s, s.collect.maxResponses ? await completesOf(row.workspaceId, row.id) : 0);
  const closed: ClosedReason | null = status === "paused" ? "paused" : status === "closed" ? closedReason : null;
  return { row, def: pub.def, version: pub.version, closed };
}

// ── 页面 ───────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 嵌进 <script type="application/json"> 的 JSON：`<`、行分隔符都转义，撑不破 script 标签 */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const PAGE_STYLE = 'html,body{margin:0;min-height:100%;background:#fff}body{font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans","Noto Sans SC",sans-serif}';

/**
 * 公开页的 CSP：脚本只认这次的 nonce；提交只回 Kumi 自己。
 * frameAncestors 为 null = 谁都能嵌：不写 frame-ancestors（写成 * 时 Chrome 拦下不透明源的父页面——Kumi 托管落地页带 CSP sandbox，
 * 里面的 Kumi 表单组件就嵌不进来；不写这条与 * 对正常网站的效果相同）
 */
function pageCsp(nonce: string, frameAncestors: string | null): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    // 'self'：资产库里的图片经 /f/<公开码>/img/… 同源发出（imagesForVisitors）
    "img-src 'self' https: data:",
    "connect-src 'self'",
    ...(frameAncestors ? [`frame-ancestors ${frameAncestors}`] : []),
  ].join("; ");
}

/** Kumi 自己的提示（找不到、预览横幅）用 Kumi 的页面色值（跟着系统明暗）；填写端的外观由表单主题决定，在 runtime 里 */
const NOTICE_STYLE = `${pageThemeCss()}body{background:var(--canvas);color:var(--ink-2)}.kumi-notice{max-width:480px;margin:15vh auto;padding:0 20px;text-align:center}.kumi-notice h1{font-size:20px;color:var(--ink)}.kumi-preview{position:sticky;top:0;z-index:10;background:var(--warn-bg);color:var(--warn-fg);border-bottom:1px solid var(--border-soft);padding:8px 16px;text-align:center;font:13px/1.5 system-ui,sans-serif}`;

function sendPage(res: ServerResponse, status: number, o: { title: string; lang: string; body: string; csp: string; framable: boolean; kumiStyle?: boolean }): void {
  const html = `<!doctype html>
<html lang="${escapeHtml(o.lang)}" dir="${isLocale(o.lang) ? dirOf(o.lang) : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${escapeHtml(o.title)}</title>
<style>${PAGE_STYLE}${o.kumiStyle ? NOTICE_STYLE : ""}</style>
</head>
<body>
${o.body}
</body>
</html>`;
  // 填写页要能被嵌进任何客户网站（embed.js）：去掉全站的 X-Frame-Options，由 CSP frame-ancestors 决定
  if (o.framable) res.removeHeader("X-Frame-Options");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": o.csp,
  });
  res.end(html);
}

function notice(req: IncomingMessage, res: ServerResponse, status: number, title: string, text: string): void {
  const ui = requestLocale(req);
  const t = translate(ui, title);
  sendPage(res, status, {
    title: t,
    lang: ui,
    body: `<main class="kumi-notice"><h1>${escapeHtml(t)}</h1><p>${escapeHtml(translate(ui, text))}</p></main>`,
    csp: pageCsp(randomBytes(16).toString("base64"), "'none'"),
    framable: false,
    kumiStyle: true,
  });
}

const formTitle = (def: FormDef) => tx(def.title, def.defaultLocale, def.defaultLocale) || "Form";

function runtimeBody(config: Record<string, unknown>, nonce: string, banner = ""): string {
  return `${banner}<div id="app"></div>\n<script id="kumi-form-config" type="application/json">${scriptJson(config)}</script>\n<script nonce="${nonce}">${STANDALONE_JS}</script>`;
}

/**
 * 发给匿名访客的定义：去掉答卷转发（地址与请求头可能是对方接口的凭据；转发由服务端做）和推送到 Shopify 的配置
 * （按哪道题认人、会打哪些标签、写哪些字段，都不该让访客看到；推送由服务端做）
 */
export function publicDef(def: FormDef): FormDef {
  const { forward: _forward, shopify: _shopify, ...collect } = def.settings;
  return { ...def, settings: collect as FormDef["settings"] };
}

/**
 * 资产库里的图片（/api/files/<图片>/<sha>.<ext>，要登录才能读）改写成匿名访客能读的同源地址 `<base><sha>.<ext>`：
 * 填写页 /f/<公开码>/img/、预览页 /f/p/<预览码>/img/（handleFormImage 按表单认图：只出这份定义里写着、且登记在这份表单名下的图）
 */
export function imagesForVisitors(def: FormDef, base: string): FormDef {
  const json = JSON.stringify(def);
  return json.includes("/api/files/") ? (JSON.parse(rewriteImagesForPublish(json, base)) as FormDef) : def;
}

/**
 * 页面外壳（<title>、<html lang dir>）用哪种语言：链接带 ?lang= 且表单启用了那种语言时跟它走（正文由 runtime 按同一个参数挑语言），
 * 否则用表单的默认语言。照 survey-form shellLocale：日本填写者打开 ?lang=ja-JP 时标签页标题和读屏语言也是日文。
 */
export function shellLocale(url: string | undefined, def: FormDef): Locale {
  let lang: string | null = null;
  try {
    lang = new URL(url ?? "/", "http://localhost").searchParams.get("lang");
  } catch {
    lang = null;
  }
  return (lang && matchLocale(lang, def.locales)) || def.defaultLocale;
}

export async function handleFillPage(req: IncomingMessage, res: ServerResponse, code: string): Promise<void> {
  const loaded = await loadPublished(code);
  if (!loaded) return notice(req, res, 404, msg("找不到这份表单"), msg("链接可能已失效，或者表单还没有发布。"));
  const { def, version, closed } = loaded;
  const nonce = randomBytes(16).toString("base64");
  const config = { code, apiBase: `/api/public/forms/${code}`, version, def: imagesForVisitors(publicDef(def), `/f/${code}/img/`), closed };
  const shell = shellLocale(req.url, def);
  sendPage(res, 200, { title: tx(def.title, shell, def.defaultLocale) || "Form", lang: shell, body: runtimeBody(config, nonce), csp: pageCsp(nonce, null), framable: true });
}

/** 预览页顶部的提示（按表单默认语言：填写端文案跟表单内容语言走，不跟 Kumi 界面语言） */
const PREVIEW_NOTICE: Record<string, string> = {
  "zh-CN": "预览模式：这里显示的是最新草稿，提交的内容不会保存。",
  "en-US": "Preview mode: this is the latest draft. Submissions are not saved.",
  "ja-JP": "プレビューモード：最新の下書きを表示しています。送信した内容は保存されません。",
  "ko-KR": "미리보기 모드: 최신 초안이 표시됩니다. 제출한 내용은 저장되지 않습니다.",
  "de-DE": "Vorschaumodus: Dies ist der aktuelle Entwurf. Antworten werden nicht gespeichert.",
  "fr-FR": "Mode aperçu : voici le dernier brouillon. Les réponses ne sont pas enregistrées.",
  ar: "وضع المعاينة: هذه أحدث مسودة. لن يتم حفظ الإجابات المرسلة.",
};

export async function handlePreviewPage(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
  const row = PREVIEW_TOKEN_RE.test(token) ? await repo(Forms).findOneBy({ previewToken: token }) : null;
  if (!row || !(await assetAlive(row.id))) return notice(req, res, 404, msg("预览链接已失效"), msg("链接可能已被重置，或者表单已被删除。"));
  const def = draftOf(await withDraft(row));
  const nonce = randomBytes(16).toString("base64");
  // 预览：不给提交地址（runtime 预览模式不发任何请求），只许 Kumi 自己嵌入
  const config = { code: "preview", apiBase: "", version: 0, def: imagesForVisitors(publicDef(def), `/f/p/${token}/img/`), closed: null, mode: "preview" };
  const banner = `<div role="status" class="kumi-preview">${escapeHtml(PREVIEW_NOTICE[def.defaultLocale] ?? PREVIEW_NOTICE["en-US"]!)}</div>\n`;
  sendPage(res, 200, { title: formTitle(def), lang: def.defaultLocale, body: runtimeBody(config, nonce, banner), csp: pageCsp(nonce, "'self'"), framable: false, kumiStyle: true });
}

/**
 * GET /f/:code/img/<sha>.<ext>（已发布版本）、/f/p/:token/img/<sha>.<ext>（预览：最新草稿）：表单里用到的资产库图片。
 * 只出这份定义里写着的、登记在这份表单名下（module_media）的图；扩展名要和存下的类型一致。图片资产后来进了回收站或被彻底删除不影响已发布的填写页。
 */
export async function handleFormImage(req: IncomingMessage, res: ServerResponse, by: { code: string } | { token: string }, file: string): Promise<void> {
  const m = IMAGE_FILE_RE.exec(file);
  let row: FormRow | null = null;
  let def: FormDef | null = null;
  if (m && "code" in by) {
    const loaded = await loadPublished(by.code);
    if (loaded) ({ row, def } = loaded);
  } else if (m && "token" in by && PREVIEW_TOKEN_RE.test(by.token)) {
    row = await repo(Forms).findOneBy({ previewToken: by.token });
    if (row && (await assetAlive(row.id))) def = draftOf(await withDraft(row));
  }
  const sha = m?.[1];
  const listed = !!def && imageRefsIn(JSON.stringify(def)).some((r) => r.sha === sha && r.ext === m![2]);
  const media = listed ? await repo(ModuleMedia).findOne({ where: { workspaceId: row!.workspaceId, ownerAssetId: row!.id, sha256: sha! } }) : null;
  const bytes = media && IMAGE_EXT[media.mime] === m![2] ? await readStoredBytes({ workspaceId: row!.workspaceId } as Context, media.sha256).catch(() => null) : null;
  if (!bytes) return handleNotFoundPage(req, res);
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": media!.mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

export function handleEmbedJs(_req: IncomingMessage, res: ServerResponse): void {
  res.removeHeader("X-Frame-Options");
  res.writeHead(200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
  });
  res.end(EMBED_JS);
}

export function handleNotFoundPage(req: IncomingMessage, res: ServerResponse): void {
  notice(req, res, 404, msg("找不到这份表单"), msg("链接可能已失效，或者表单还没有发布。"));
}

// ── 来源与 CORS ────────────────────────────────────────────────────────

/** `https://a.com`、`https://*.a.com`（* 只匹配一级） */
export function originAllowed(origin: string, allowed: string[]): boolean {
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  for (const raw of allowed) {
    const m = /^(https?):\/\/(\*\.)?([^/:]+)(:\d+)?$/i.exec(raw.trim().replace(/\/+$/, ""));
    if (!m) continue;
    const [, scheme, wild, host, port] = m;
    if (o.protocol !== `${scheme!.toLowerCase()}:`) continue;
    if ((port ?? "") !== (o.port ? `:${o.port}` : "")) continue;
    const h = o.hostname.toLowerCase(),
      base = host!.toLowerCase();
    if (wild ? h.endsWith(`.${base}`) && !h.slice(0, -base.length - 1).includes(".") : h === base) return true;
  }
  return false;
}

/** Kumi 自己的来源（对外地址，以及这次请求的 Host） */
function selfOrigins(req: IncomingMessage): string[] {
  const out = [new URL(publicBaseUrl(req)).origin];
  if (req.headers.host) out.push(`http://${req.headers.host}`, `https://${req.headers.host}`);
  return out;
}

type OriginCheck = { ok: boolean; browser: boolean; cors: Record<string, string> };

function checkOrigin(req: IncomingMessage, allowed: string[]): OriginCheck {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (!origin) return { ok: true, browser: false, cors: {} };
  const list = allowed.filter((x) => x.trim());
  const ok = selfOrigins(req).includes(origin) || !list.length || originAllowed(origin, list);
  if (!ok) return { ok, browser: true, cors: {} };
  return {
    ok,
    browser: true,
    cors: {
      "Access-Control-Allow-Origin": list.length ? origin : "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, x-submit-key",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    },
  };
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown, cors: Record<string, string>): void {
  // 413 时请求体没读：关掉连接，别让剩下的正文被当成下一个请求
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff", ...(status === 413 ? { Connection: "close" } : {}), ...cors });
  res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
}

function sendError(req: IncomingMessage, res: ServerResponse, e: unknown, cors: Record<string, string>): void {
  const ui = requestLocale(req);
  if (e instanceof ApiError && e.status < 500) {
    if (e.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
    return sendJson(req, res, e.status, { error: e.localized(ui), ...(e.code ? { code: e.code } : {}), ...(e.details ? { details: e.details } : {}) }, cors);
  }
  console.warn("[forms] 公开提交出错：" + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
  sendJson(req, res, 500, { error: translate(ui, "服务出错了，请稍后重试") }, cors);
}

// ── 限流 ───────────────────────────────────────────────────────────────

/**
 * 只有「新答卷」与「完成提交」计入提交数，同一份答卷的分步更新不计（10 步的表单、共享出口 IP 的办公室不会被误挡）；
 * 每个请求过一个宽松的「每 IP 每分钟请求数」。阈值照 survey-form。
 */
const LIMITS = { requestsPerIpMinute: 600, submitsPerIpMinute: 60, submitsPerFormMinute: 1200, partialsPerIpDay: 500 } as const;
// 计数在数据库里（server/cluster/ratelimit.ts）：多个节点合计受同一个上限约束
async function hit(key: string, windowMs: number, limit: number): Promise<boolean> {
  return (await rateLimit(`form:${key}`, limit, windowMs)).ok;
}

const rateLimited = (): never => {
  const e = new ApiError(429, msg("提交太频繁了，请一分钟后再试"), { code: "rate_limited", retryAfter: 60 });
  throw e;
};

/** 测试用：清空限流计数 */
export async function resetFormRateLimits(): Promise<void> {
  await _resetRateLimitsForTests("form:");
}

// ── 提交 ───────────────────────────────────────────────────────────────

const MAX_BODY = 256 * 1024;
const RESPONSE_ID_RE = /^r_[A-Za-z0-9]{8,40}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const CHANNELS: Channel[] = ["link", "embed", "popup", "api"];
const META_MAX_ITEMS = 20;
const META_MAX_LEN = 500;
/** 单个文本答案的上限（字符），超过按题报 too_long（不截断） */
const TEXT_MAX_LEN = 5000;
/** 选项「追加填写」的上限 */
const DETAIL_MAX_LEN = 2000;

const newResponseId = () => `r_${randomBytes(15).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 20).padEnd(20, "0")}`;

async function readBody(req: IncomingMessage): Promise<unknown> {
  // 声明了长度就先看长度，超了不读正文直接 413
  if (Number(req.headers["content-length"]) > MAX_BODY) fail(413, "请求内容过大", undefined, { code: "body_too_large" });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) fail(413, "请求内容过大", undefined, { code: "body_too_large" });
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
  } catch {
    fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
  }
}

/** 按定义收答案：内部 key 或对外字段名都认；追加填写只收选中了且开了追加填写的选项 */
function cleanAnswers(def: FormDef, raw: unknown): Answers {
  const out: Answers = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  const names = fieldNames(def);
  for (const { q } of allQuestions(def)) {
    const name = names.get(q.id)!;
    const v = src[q.key] ?? src[name];
    if (v !== undefined && v !== null) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[q.key] = v;
      else if (Array.isArray(v)) out[q.key] = v.filter((x): x is string => typeof x === "string").slice(0, 100);
      else if (typeof v === "object") {
        const m: Record<string, string> = {};
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "string") m[k] = x;
        out[q.key] = m;
      }
    }
    if (hasOptions(q)) {
      const picked = out[q.key];
      const values = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      const withDetail = q.options.filter((x) => x.allowOther);
      for (const o of withDetail) {
        if (!values.includes(o.value)) continue;
        let d = src[detailKey(q, o)] ?? src[`${name}_${o.value}`];
        if (d === undefined && withDetail.length === 1) d = src[`${q.key}_other`] ?? src[`${name}_other`];
        if (typeof d === "string" && d.trim()) out[detailKey(q, o)] = d;
      }
    }
  }
  return out;
}

function tooLong(q: Parameters<typeof answerFieldsOf>[0], answers: Answers): boolean {
  for (const f of answerFieldsOf(q)) {
    const v = answers[f];
    if (typeof v === "string" && v.length > (f === q.key ? TEXT_MAX_LEN : DETAIL_MAX_LEN)) return true;
    if (Array.isArray(v) && v.some((x) => x.length > TEXT_MAX_LEN)) return true;
    if (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).some((x) => typeof x === "string" && x.length > TEXT_MAX_LEN)) return true;
  }
  return false;
}

function cleanMeta(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= META_MAX_ITEMS) break;
    if (typeof v === "string" && /^[\w.-]{1,64}$/.test(k)) out[k] = v.slice(0, META_MAX_LEN);
  }
  return out;
}

/** UA 摘要：只留设备大类 */
function deviceOf(ua: string | undefined): "mobile" | "tablet" | "desktop" | "unknown" {
  if (!ua) return "unknown";
  // i18n-ignore：按 UA 里的设备标识认设备大类（结构：与语言无关的格式规则；没命中就记成 desktop）
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return "tablet";
  // i18n-ignore：同上（结构：UA 设备标识；没命中就记成 desktop）
  if (/Mobi|iPhone|iPod|Android|BlackBerry|Opera Mini|IEMobile/i.test(ua)) return "mobile";
  return "desktop";
}

const CLOSED: Record<ClosedReason, { status: number; message: string; code: string }> = {
  paused: { status: 409, message: msg("这份表单已暂停收集"), code: "form_paused" },
  deadline: { status: 409, message: msg("这份表单已过截止时间"), code: "form_closed" },
  limit: { status: 409, message: msg("这份表单的答卷已收满"), code: "form_full" },
};
const closedError = (r: ClosedReason): never => {
  throw new ApiError(CLOSED[r].status, CLOSED[r].message, { code: CLOSED[r].code });
};

type Stored = { id: string; complete: boolean; answers: Answers; locale: string; meta: Record<string, string> };

/** 校验并入库一份答卷；返回答卷 id。语义照 survey-form processSubmission：路径以服务端按跳转规则推算的为准 */
async function storeSubmission(req: Pick<IncomingMessage, "headers">, loaded: Loaded, body: Partial<SubmitBody>, browser: boolean, limit: (isNew: boolean, complete: boolean) => void | Promise<void>, dryRun = false): Promise<Stored> {
  const { row, def } = loaded;
  if (body.complete !== undefined && typeof body.complete !== "boolean") fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
  const complete = body.complete !== false;
  const id = typeof body.responseId === "string" && RESPONSE_ID_RE.test(body.responseId) ? body.responseId : newResponseId();
  // 先判重，再看收集状态：最后一个名额 / 截止前一刻交成功但响应丢了，重试要拿到 already_submitted（按成功处理），而不是「已收满」
  let existing = await repo(FormResponses).findOneBy({ id });
  if (existing && existing.formId !== row.id) fail(409, "答卷编号已被占用，请换一个", undefined, { code: "response_id_taken" });
  if (existing && existing.status === "complete") fail(409, "这份答卷已经提交过了", undefined, { code: "already_submitted" });
  if (loaded.closed) closedError(loaded.closed);

  const resolved = resolveAnswers(def, cleanAnswers(def, body.answers));
  const answers = resolved.answers;
  const onPath = new Set(resolved.path.stepIds);
  const fields: Record<string, string> = {};
  for (const step of def.steps) {
    if (!onPath.has(step.id)) continue;
    for (const it of step.items) {
      // 按显示条件不显示的题：填写者看不到，不校验（答案已在 resolveAnswers 里去掉）
      if (it.kind !== "question" || !isShown(def, it, answers)) continue;
      if (tooLong(it, answers)) {
        fields[it.key] = "too_long";
        continue;
      }
      const v = answers[it.key];
      // 选项继承的题：合法值是「他在来源题里选中的那几项」，不是题目定义里写死的那些（它压根没写）
      const rq = resolvedQuestion(def, it, answers);
      const err = complete ? validateAnswer(rq, v, answers) : isEmptyAnswer(v) ? null : validateAnswer({ ...rq, required: false }, v, answers);
      if (err) fields[it.key] = err;
    }
  }
  if (Object.keys(fields).length) fail(400, "有题目没有填写或格式不对", undefined, { code: "invalid_answers", details: { fields } });
  // 只有跳转规则成环（发布检查已禁止）才会走不到结束页
  if (complete && def.endings.length && !resolved.path.endingId) fail(400, "按跳转规则走不到结束页，无法提交", undefined, { code: "invalid_answers" });

  const source: Channel = CHANNELS.includes(body.source as Channel) ? (body.source as Channel) : browser ? "link" : "api";
  const step = complete ? def.steps.length : Math.max(0, Math.min(def.steps.length, Math.floor(Number(body.stepIndex) || 0)));
  const meta = cleanMeta(body.meta);
  // 从站内触达的弹窗里填的（表单页地址带 onsite=<那条的 id>）：那条在同一个工作空间、创意里嵌的就是这份表单才记，否则去掉（来源不可信不计数）
  if (meta.onsite && !(await (await import("../onsite/creative.ts")).onsiteEmbedsForm(row.workspaceId, meta.onsite, row.code).catch(() => false))) delete meta.onsite;
  const duration = typeof body.durationMs === "number" && Number.isFinite(body.durationMs) ? Math.max(0, Math.min(86_400_000, Math.round(body.durationMs))) : 0;
  const values = {
    version: loaded.version,
    answers: JSON.stringify(answers),
    locale: isLocale(body.locale) ? body.locale : def.defaultLocale,
    status: complete ? "complete" : "partial",
    endingId: complete ? (resolved.path.endingId ?? null) : null,
    durationMs: duration,
    source,
    clientId: typeof body.clientId === "string" && CLIENT_ID_RE.test(body.clientId) ? body.clientId : "",
    meta: JSON.stringify(meta),
    step,
    device: deviceOf(req.headers["user-agent"]),
  };

  await limit(!existing, complete);
  const max = def.settings.maxResponses;
  // 测试答卷（发布面「发送测试答卷」）：走完同样的校验与收满检查，不入库
  if (dryRun) {
    if (complete && max && (await repo(FormResponses).count({ where: { workspaceId: row.workspaceId, formId: row.id, status: "complete" } })) >= max) closedError("limit");
    return { id, complete, answers, locale: values.locale, meta };
  }
  // 最多两轮：同一个答卷 id 的并发首次提交撞上主键，第二轮按「已存在」走更新
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const done = await transaction(async () => {
        // 收满：完成提交前在同一事务里数一次（并发时可能多收一两份，不会大量超收）
        if (complete && max && (await repo(FormResponses).count({ where: { workspaceId: row.workspaceId, formId: row.id, status: "complete" } })) >= max) closedError("limit");
        const t = now();
        if (existing) {
          const r = await repo(FormResponses)
            .createQueryBuilder()
            .update()
            .set({ ...values, updatedAt: t })
            .where(`id = :id AND "formId" = :f AND status = :st`, { id, f: row.id, st: "partial" })
            .execute();
          return !!r.affected;
        }
        // 开始时间（createdAt）用「这次写入的时刻 − 用时」倒推（照 survey-form 1.21.2）：默认整份最后一次才提交，
        // 第一次插入就是提交那一刻，直接用写入时刻的话开始时间恒等于提交时间、和用时自相矛盾。用的是服务端时间，用时已夹在 0–24 小时
        const started = duration > 0 ? t - duration : t;
        await repo(FormResponses).insert({ id, formId: row.id, workspaceId: row.workspaceId, ...values, objectId: null, createdAt: started, updatedAt: t });
        return true;
      });
      if (done) return { id, complete, answers, locale: values.locale, meta };
      // 没改到：刚被另一个请求完成了
      fail(409, "这份答卷已经提交过了", undefined, { code: "already_submitted" });
    } catch (e) {
      if (existing || attempt > 0 || !isUniqueViolation(e)) throw e;
      existing = await repo(FormResponses).findOneBy({ id });
      if (!existing || existing.formId !== row.id) throw e;
      if (existing.status === "complete") fail(409, "这份答卷已经提交过了", undefined, { code: "already_submitted" });
    }
  }
  fail(409, "这份答卷已经提交过了", undefined, { code: "already_submitted" });
}

/** 完整答卷写进本体；失败只记日志（答卷已经存好了，登录用户打开表单 / 分析页时补写）。匿名提交不触发整表补写 */
async function toOntology(workspaceId: string, responseId: string): Promise<void> {
  try {
    const { writeResponseObjects } = await import("./ontology.ts");
    await writeResponseObjects(workspaceId, responseId);
  } catch (e) {
    console.warn("[forms] 答卷写进本体失败（答卷已保存，之后补写）：" + (e instanceof Error ? e.message : String(e)));
  }
}

/**
 * 答卷转发（设置里的「数据对接 → 答卷转发」）：完整答卷保存后由服务端在后台发出，答案是服务端校验过的；
 * 走出站防护（safeFetch：只许公网地址、不跟随跳转、10 秒超时），失败只记日志、不影响保存。地址与请求头不会发给填写者。
 */
export async function forwardResponse(loaded: Loaded, code: string, r: Stored): Promise<void> {
  const f = loaded.def.settings.forward;
  if (!f.enabled || !/^https:\/\//i.test(f.url)) return;
  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    for (const h of f.headers) if (h.name) headers[h.name] = h.value;
    const payload = { form_id: code, form_version: loaded.version, response_id: r.id, complete: true, locale: r.locale, submitted_at: new Date().toISOString(), answers: r.answers, context: r.meta };
    const { safeFetch } = await import("../network.ts");
    const res = await safeFetch(f.url, { method: f.method, headers, body: JSON.stringify(payload), timeoutMs: 10_000 });
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok) console.warn(`[forms] 答卷转发返回 ${res.status}（答卷已保存）`);
  } catch (e) {
    console.warn("[forms] 答卷转发失败（答卷已保存）：" + (e instanceof Error ? e.message : String(e)));
  }
}

/**
 * 发送测试答卷（POST /api/forms/:id/test-submit，编辑者；照 survey-form testSubmission）：按线上版本用一份示例答案（shared/forms/sampleAnswers.ts）
 * 走一遍公开提交的检查——收集状态（暂停 / 截止 / 收满）、答案校验、跳转路径——但不入库：不计入分析、不进本体、不转发、不推送 Shopify。
 * survey-form 把测试答卷记进「预览数据」、不计入分析；Kumi 没有预览数据这一路，所以干脆不存。
 */
export async function testSubmission(formId: string, workspaceId: string, ui: Parameters<typeof translate>[0]): Promise<{ status: number; ms: number; code: string | null; message: string | null }> {
  const started = Date.now();
  const row = await repo(Forms).findOneBy({ id: formId, workspaceId });
  const loaded = row?.code ? await loadPublished(row.code) : null;
  if (!loaded) return { status: 409, ms: 0, code: "form_not_published", message: translate(ui, msg("表单还没有发布")) };
  const { sampleAnswers } = await import("../../shared/forms/sampleAnswers.ts");
  try {
    await storeSubmission({ headers: {} }, loaded, { answers: sampleAnswers(loaded.def), complete: true, source: "api", locale: loaded.def.defaultLocale, durationMs: 1000 }, false, () => {}, true);
    return { status: 200, ms: Date.now() - started, code: null, message: null };
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) return { status: e.status, ms: Date.now() - started, code: e.code ?? null, message: e.localized(ui) };
    throw e;
  }
}

export async function handleSubmit(req: IncomingMessage, res: ServerResponse, code: string): Promise<void> {
  let cors: Record<string, string> = {};
  try {
    // 每 IP 每分钟请求数按「IP + 表单码」先挡，再查库（不然被刷时每个请求都要查表单、算收满）；预检单独计数。
    // 这时还不知道表单允许哪些来源：429 回显 Origin，浏览器读得到「太频繁」（回应里没有表单的任何信息）
    const ip = clientIp(req);
    if (!(await hit(`${req.method === "OPTIONS" ? "pre" : "req"}:${code}:${ip}`, 60_000, LIMITS.requestsPerIpMinute))) {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
      if (origin) cors = { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
      rateLimited();
    }
    const loaded = await loadPublished(code);
    const o = checkOrigin(req, loaded ? loaded.def.settings.allowedOrigins : []);
    cors = o.cors;
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return void res.end();
    }
    if (!loaded) fail(404, "找不到这份表单，链接可能已失效", undefined, { code: "form_not_found" });
    if (!o.ok) fail(403, "这个网站不在表单允许的来源里", undefined, { code: "origin_not_allowed" });
    // 接口调用（没有 Origin）一律要提交密钥；带了密钥的请求密钥必须对
    const key = req.headers["x-submit-key"];
    const keyGiven = typeof key === "string" && key.length > 0;
    if ((!o.browser || keyGiven) && !(keyGiven && loaded!.row.submitKeyHash && hashSubmitKey(key as string) === loaded!.row.submitKeyHash))
      fail(401, "提交密钥不对或缺失（请求头 x-submit-key）", undefined, { code: "bad_submit_key" });
    const formId = loaded!.row.id;
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
    const r = await storeSubmission(req, loaded!, body as Partial<SubmitBody>, o.browser, async (isNew, complete) => {
      if (!isNew && !complete) return;
      if (!(await hit(`sub:${formId}:${ip}`, 60_000, LIMITS.submitsPerIpMinute)) || !(await hit(`subform:${formId}`, 60_000, LIMITS.submitsPerFormMinute))) rateLimited();
      if (isNew && !complete && !(await hit(`partial:${formId}:${ip}`, 86_400_000, LIMITS.partialsPerIpDay))) rateLimited();
    });
    if (r.complete) {
      await toOntology(loaded!.row.workspaceId, r.id);
      void forwardResponse(loaded!, code, r);
      // 推送到 Shopify（表单打开了推送时）：同步写一行待推记录，推送在后台做；出错只记日志，不影响提交
      await (await import("./shopify.ts")).afterSubmit(loaded!.row, loaded!.def, r.id, r.answers);
    }
    sendJson(req, res, 200, { responseId: r.id }, cors);
  } catch (e) {
    sendError(req, res, e, cors);
  }
}
