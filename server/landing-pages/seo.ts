/**
 * 落地页的 SEO 与分享（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2；字段与计分在 shared/landing-pages/seo.ts）。
 *
 * - 设置写入：settings 是一格 JSON，按「读到的那一份」条件更新（WHERE settings = 读到的），并发的写不会互相盖掉。
 *   SEO 与分享、一键优化的修补是「草稿的一部分」：改它们修订号 +1（与草稿同一个乐观锁），手改记一条 user 修订、AI 改记一条 ai 修订，
 *   撤回复用 module_revisions（快照是改之前的这两项设置，带前缀 SETTINGS_SNAPSHOT 与整份草稿区分）。AI 体检结果、转化目标、预览帧不动修订号。
 * - 发布注入（injectSeo，compile.ts finalizeHtml 调）：<title>、description / keywords / robots、og:* 与 twitter:*（og:image 是绝对地址）、
 *   网站图标（32 / 180 两档 PNG；生成不了时用原图）、canonical、JSON-LD（关闭收录时不注入）、viewport、html lang、缺替代文字的图片按 data-pt-id 补。转义：
 *   文本与属性按 HTML 转义，JSON-LD 里的 < 写成 \u003c（截不断 </script>）。
 * - 网站图标默认取设计规范的 Logo（designSpecLogoUrl：页面记着的规范，没有就是工作空间最近改过的一套；没有 Logo 不给默认）。
 * - AI：按页面内容写标题 / 描述 / 关键词（一笔可撤回的设置改动）；AI 体检 SEO 与 GEO（completeOnce，按草稿哈希判过时、只重跑过时的）；
 *   一键优化（替代文字、JSON-LD、viewport、lang 的修补 + 可选插入常见问题区块，各是一笔可撤回的改动）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetDesignSpecs, AssetFiles, Assets, LandingPages, ModuleRevisions, type LandingPageRow } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { IMAGE_EXT, imageRefsIn, imageUrl } from "../../shared/images.ts";
import {
  AI_CHECK_KINDS, emptySeo, isStale, normalizeAiCheck, normalizeFixes, normalizeSeo, patchSeo, SEO_WRITE_MIN_TEXT,
  type AiCheckGeo, type AiCheckKind, type AiCheckResults, type AiCheckSeo, type LandingPageSeo, type SeoFixes, type SeoSnapshot,
} from "../../shared/landing-pages/seo.ts";
import type { LandingPageAiCheck, LandingPageRevisionRef, LandingPageSettings } from "../../shared/landing-pages/api.ts";
import { staleRev } from "../modules/adapter.ts";
import { isUndoRevision, recordRevision, revisionSnapshot, revisionsAfter, UNDO_LABEL_PREFIX } from "../modules/revisions.ts";
import { core } from "./core.ts";

// ── 设置的读写 ─────────────────────────────────────────────────────────

/** 快照前缀：module_revisions 里这条快照是「改之前的 SEO 与分享设置」，不是整份草稿 */
export const SETTINGS_SNAPSHOT = "<!--kumi:lp-settings-->";
export type SeoPart = { seo: LandingPageSeo; seoFixes: SeoFixes | null };

export const settingsSnapshot = (s: SeoPart): string => SETTINGS_SNAPSHOT + JSON.stringify({ seo: s.seo, seoFixes: s.seoFixes });
export function parseSettingsSnapshot(snap: string): SeoPart | null {
  if (!snap.startsWith(SETTINGS_SNAPSHOT)) return null;
  try {
    const x = JSON.parse(snap.slice(SETTINGS_SNAPSHOT.length)) as Record<string, unknown>;
    return { seo: normalizeSeo(x.seo), seoFixes: normalizeFixes(x.seoFixes) };
  } catch {
    return null;
  }
}

export function normalizeSettings(raw: unknown): LandingPageSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const frames = Array.isArray(r.previewFrames) ? r.previewFrames.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 240 && n <= 3840).slice(0, 6) : [];
  return {
    goal: typeof r.goal === "string" ? r.goal.trim().slice(0, 200) : "",
    previewFrames: frames,
    seo: r.seo ? normalizeSeo(r.seo) : emptySeo(),
    seoFixes: normalizeFixes(r.seoFixes),
    aiCheck: normalizeAiCheck(r.aiCheck),
  };
}

export function settingsOf(row: Pick<LandingPageRow, "settings">): LandingPageSettings {
  try {
    return normalizeSettings(JSON.parse(row.settings || "{}"));
  } catch {
    return normalizeSettings({});
  }
}

/**
 * 条件更新 settings：按读到的那一格整串比对（并发的另一笔写先到了就重读再合并，最多 5 次）。
 * bumpFrom：同时要求修订号还是它并 +1（SEO 与分享的改动）；修订号变了 → staleRev。返回写入后的设置与修订号。
 */
export async function casSettings(ctx: Context, id: string, mutate: (cur: LandingPageSettings) => LandingPageSettings, o: { bumpFrom?: number } = {}): Promise<{ settings: LandingPageSettings; rev: number; before: LandingPageSettings }> {
  for (let attempt = 0; ; attempt++) {
    const row = await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, settings: true, draftRev: true } });
    if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
    if (o.bumpFrom !== undefined && row!.draftRev !== o.bumpFrom) staleRev(row!.draftRev);
    const before = settingsOf(row!);
    const next = normalizeSettings(mutate(before));
    const qb = repo(LandingPages)
      .createQueryBuilder()
      .update()
      .set({ settings: JSON.stringify(next), updatedAt: now(), ...(o.bumpFrom !== undefined ? { draftRev: () => `"draftRev" + 1` } : {}) })
      .where(`id = :id AND "workspaceId" = :ws AND settings = :old`, { id, ws: ctx.workspaceId, old: row!.settings });
    if (o.bumpFrom !== undefined) qb.andWhere(`"draftRev" = :rev`, { rev: o.bumpFrom });
    if ((await qb.execute()).affected) return { settings: next, rev: o.bumpFrom !== undefined ? o.bumpFrom + 1 : row!.draftRev, before };
    if (attempt >= 4) fail(409, "设置同时被别处改了，请重试", undefined, { code: "settings_conflict" });
  }
}

/** SEO 字段改了什么（给人看的摘要，按界面语言） */
export function seoChangeSummary(ui: Locale, a: LandingPageSeo, b: LandingPageSeo): string[] {
  const out: string[] = [];
  if (a.title !== b.title) out.push(translate(ui, msg("页面标题：{v}"), { v: b.title || translate(ui, msg("（清空）")) }));
  if (a.description !== b.description) out.push(translate(ui, msg("描述：{v}"), { v: b.description || translate(ui, msg("（清空）")) }));
  if (a.keywords.join("\n") !== b.keywords.join("\n")) out.push(translate(ui, msg("关键词：{v}"), { v: b.keywords.join(", ") || translate(ui, msg("（清空）")) }));
  if (a.faviconUrl !== b.faviconUrl) out.push(translate(ui, msg("网站图标已更换")));
  if (JSON.stringify(a.og) !== JSON.stringify(b.og)) out.push(translate(ui, msg("分享卡片已修改")));
  if (a.noIndex !== b.noIndex) out.push(translate(ui, b.noIndex ? msg("关闭了搜索引擎收录") : msg("允许搜索引擎收录")));
  if (a.canonical !== b.canonical) out.push(translate(ui, msg("规范地址：{v}"), { v: b.canonical || translate(ui, msg("（页面自己的地址）")) }));
  return out;
}

/**
 * SEO 与分享的一笔改动（编辑器以外的入口共用：发布页手改、AI 写、一键优化、Agent 的 module_edit settings）：
 * 修订号 +1、记一条修订（快照 = 改之前的这两项设置）。source user / ai；sessionId 给 Agent 的撤回认领。
 */
export async function writeSeoChange(
  ctx: Context,
  id: string,
  baseRev: number,
  patch: { seo?: unknown; seoFixes?: SeoFixes | null },
  r: { label: string; source: "user" | "ai"; sessionId?: string | null; record?: boolean },
): Promise<{ rev: number; settings: LandingPageSettings; before: LandingPageSettings }> {
  const w = await casSettings(ctx, id, (cur) => ({ ...cur, ...(patch.seo !== undefined ? { seo: patchSeo(cur.seo, patch.seo) } : {}), ...(patch.seoFixes !== undefined ? { seoFixes: patch.seoFixes } : {}) }), { bumpFrom: baseRev });
  if (r.record !== false) await recordRevision(ctx, { assetId: id, rev: w.rev, label: r.label, source: r.source, snapshot: settingsSnapshot(w.before), ...(r.sessionId ? { sessionId: r.sessionId } : {}) });
  // 设置里的图片（网站图标、分享图）登记成这份页面的引用（读权限、发布带图）
  const { syncPageImages } = await import("./compile.ts");
  const { withDraft } = await import("./service.ts");
  const row = await repo(LandingPages).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (row) await syncPageImages(ctx, id, (await withDraft(row)).draft).catch((e) => log.warn("[landing-pages] 重算图片引用失败", { err: e instanceof Error ? e.message : String(e) }));
  return w;
}

/** 设置里引用的图片地址（网站图标、分享图；页面引用登记时并进源一起算） */
export const settingsImageText = (s: Pick<LandingPageSettings, "seo">, extra: (string | null)[] = []): string => [s.seo.faviconUrl, s.seo.og.imageUrl, ...extra].filter(Boolean).join("\n");

// ── 设计规范的 Logo（网站图标的默认） ─────────────────────────────────

/**
 * 网站图标的默认：页面记着的设计规范（settings.designSpecId，设计规范任务接上后写），没有就用工作空间里调用人看得到、最近改过的一套；
 * 规范里有 Logo 图片（logoImageAssetId）且图片资产还在时给它的地址，否则 null（不显示默认）。
 */
export async function designSpecLogoUrl(ctx: Context, settingsRaw?: string): Promise<string | null> {
  let specId: string | null = null;
  try {
    const s = JSON.parse(settingsRaw || "{}") as { designSpecId?: unknown };
    if (typeof s.designSpecId === "string" && s.designSpecId) specId = s.designSpecId;
  } catch {
    /* 没有 */
  }
  const { findVisible } = await import("../assets/query.ts");
  const { asUser } = await import("./service.ts");
  const specs = await findVisible(asUser(ctx), { kinds: ["design_spec"] } as never).catch(() => []);
  const spec = specId ? specs.find((a) => a.id === specId) : specs[0];
  if (!spec) return null;
  const d = await repo(AssetDesignSpecs).findOne({ where: { id: spec.locatorId ?? spec.id }, select: { id: true, data: true } });
  let logo: string | null = null;
  try {
    const x = JSON.parse(d?.data || "{}") as { logoImageAssetId?: unknown };
    if (typeof x.logoImageAssetId === "string" && x.logoImageAssetId) logo = x.logoImageAssetId;
  } catch {
    /* 坏数据当没有 */
  }
  if (!logo) return null;
  return imageAssetUrl(ctx.workspaceId, logo);
}

/** 图片资产现在的地址（/api/files/<id>/<sha>.<ext>）；不是图片或已删除时 null */
export async function imageAssetUrl(workspaceId: string, assetId: string): Promise<string | null> {
  const a = await repo(Assets).findOne({ where: { id: assetId, workspaceId, kind: "file" }, select: { id: true, locatorId: true, deletedAt: true } });
  if (!a?.locatorId || a.deletedAt) return null;
  const f = await repo(AssetFiles).findOne({ where: { id: a.locatorId }, select: { id: true, sha: true, mimeType: true } });
  const ext = f ? IMAGE_EXT[f.mimeType] : undefined;
  return f && ext ? imageUrl(a.id, f.sha, ext) : null;
}

// ── 发布注入 ───────────────────────────────────────────────────────────

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** JSON-LD 脚本：< 一律写成 \u003c，</script> 截不断它 */
export const jsonLdScript = (o: Record<string, unknown>) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;

/** 发布产物里图片的相对路径（与 rewriteImagesForPublish 同一口径） */
const publishedImage = (url: string): string | null => {
  const r = imageRefsIn(url)[0];
  return r ? `img/${r.sha}.${r.ext}` : null;
};
const absolute = (rel: string, pageUrl: string | null): string | null => {
  if (!pageUrl) return null;
  try {
    return new URL(rel, pageUrl).href;
  } catch {
    return null;
  }
};

export type IconFiles = { s32: string; s180: string } | null;
/** 发布产物里网站图标两档的文件名 */
export const ICON_FILES = { s32: "favicon-32.png", s180: "apple-touch-icon.png" } as const;

// i18n-ignore：结构 · head 里要被替换的已有标签（title、description / keywords / robots、og / twitter、canonical、icon），与语言无关；没命中就是没有
const REPLACED_HEAD = [
  /<title\b[^>]*>[\s\S]*?<\/title>/gi,
  /<meta\b[^>]*\bname=["']?(?:description|keywords|robots|twitter:[\w:]+)["']?[^>]*>/gi,
  /<meta\b[^>]*\bproperty=["']?og:[\w:]+["']?[^>]*>/gi,
  /<link\b[^>]*\brel=["']?(?:canonical|icon|shortcut icon|apple-touch-icon)["']?[^>]*>/gi,
];

/** 缺替代文字的图片按 data-pt-id 补（用户写过的 alt 永远优先；元素删了或换了的跳过） */
export function applyAltFixes(html: string, fixes: SeoFixes["altFixes"]): string {
  if (!fixes.length) return html;
  const byId = new Map(fixes.filter((f) => f.alt).map((f) => [f.ptId, f.alt]));
  // i18n-ignore：结构 · <img> 标签与它的 data-pt-id、alt 属性（与语言无关）
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const id = /\sdata-pt-id="([\w-]+)"/.exec(tag)?.[1];
    const alt = id ? byId.get(id) : undefined;
    if (!alt) return tag;
    const cur = /\salt="([^"]*)"/i.exec(tag);
    if (cur && cur[1]!.trim()) return tag;
    const withoutAlt = cur ? tag.replace(cur[0], "") : tag;
    return withoutAlt.replace(/^<img\b/i, `<img alt="${escAttr(alt)}"`);
  });
}

/**
 * 按版本里的 SEO 快照改发布产物的 head（只在发布产物里，不进源）。pageUrl 是这个页面对外的地址（og:image 绝对化、canonical、og:url 用）；
 * icons 是生成好的两档图标（null 时用原图）。没有快照（老版本）时原样返回。
 */
export function injectSeo(html: string, snap: SeoSnapshot | null, o: { pageUrl: string | null; icons: IconFiles }): string {
  if (!snap) return html;
  const { seo, seoFixes } = snap;
  const at = html.search(/<\/head>/i);
  let head = at >= 0 ? html.slice(0, at) : "";
  let rest = at >= 0 ? html.slice(at) : html;
  for (const re of REPLACED_HEAD) head = head.replace(re, "");
  const tags: string[] = [];
  if (seo.title) tags.push(`<title>${escText(seo.title)}</title>`);
  if (seo.description) tags.push(`<meta name="description" content="${escAttr(seo.description)}">`);
  if (seo.keywords.length) tags.push(`<meta name="keywords" content="${escAttr(seo.keywords.join(", "))}">`);
  if (seo.noIndex) tags.push(`<meta name="robots" content="noindex, nofollow">`);
  const canonical = seo.canonical || o.pageUrl;
  if (canonical) tags.push(`<link rel="canonical" href="${escAttr(canonical)}">`);
  // 网站图标：生成了两档就用两档，否则原图
  if (o.icons) tags.push(`<link rel="icon" type="image/png" sizes="32x32" href="${ICON_FILES.s32}">`, `<link rel="apple-touch-icon" sizes="180x180" href="${ICON_FILES.s180}">`);
  else if (snap.favicon) {
    const rel = publishedImage(snap.favicon);
    if (rel) tags.push(`<link rel="icon" href="${escAttr(rel)}">`);
  }
  // 分享卡片（og:image 必须是绝对地址）
  const ogTitle = seo.og.title || seo.title;
  const ogDesc = seo.og.description || seo.description;
  const ogImageRel = seo.og.imageUrl ? publishedImage(seo.og.imageUrl) : null;
  const ogImage = ogImageRel ? absolute(ogImageRel, o.pageUrl) : null;
  tags.push(`<meta property="og:type" content="website">`);
  if (o.pageUrl) tags.push(`<meta property="og:url" content="${escAttr(o.pageUrl)}">`);
  if (ogTitle) tags.push(`<meta property="og:title" content="${escAttr(ogTitle)}">`);
  if (ogDesc) tags.push(`<meta property="og:description" content="${escAttr(ogDesc)}">`);
  if (ogImage) tags.push(`<meta property="og:image" content="${escAttr(ogImage)}">`);
  tags.push(`<meta name="twitter:card" content="${ogImage ? "summary_large_image" : "summary"}">`);
  if (ogTitle) tags.push(`<meta name="twitter:title" content="${escAttr(ogTitle)}">`);
  if (ogDesc) tags.push(`<meta name="twitter:description" content="${escAttr(ogDesc)}">`);
  if (ogImage) tags.push(`<meta name="twitter:image" content="${escAttr(ogImage)}">`);
  if (seoFixes) {
    // i18n-ignore：结构 · 已有的 viewport meta（与语言无关）
    if (seoFixes.addViewport && !/<meta\b[^>]*\bname=["']?viewport["']?/i.test(head)) tags.push(`<meta name="viewport" content="width=device-width, initial-scale=1">`);
    // 结构化数据只给搜索引擎与 AI 搜索用：关闭收录时不注入（数据留着，打开收录后下次发布就回来）
    if (!seo.noIndex) for (const o2 of seoFixes.jsonLd) tags.push(jsonLdScript(o2));
    // i18n-ignore：结构 · <html> 标签有没有 lang（与语言无关）
    if (seoFixes.htmlLang && !/<html\b[^>]*\slang=/i.test(head)) head = head.replace(/<html\b/i, `<html lang="${escAttr(seoFixes.htmlLang)}"`);
    rest = applyAltFixes(rest, seoFixes.altFixes);
  }
  const block = tags.join("");
  if (at >= 0) return head + block + rest;
  return block + rest;
}

// ── 网站图标两档 ─────────────────────────────────────────────────────

/**
 * 从图标原图生成 32 / 180 两档 PNG（居中裁成正方形再缩放；图片管线在 worker 线程里，worker 角色上做，见 server/images/convert.ts iconsForStore）。
 * 结果按原图 sha 存进对象存储，返回两档的 sha；原图读不到、类型不支持（gif / avif）或生成失败时 null（注入时退回原图）。
 */
export async function faviconIcons(ctx: Context, faviconUrl: string | null): Promise<{ s32: string; s180: string } | null> {
  const ref = faviconUrl ? imageRefsIn(faviconUrl)[0] : null;
  if (!ref) return null;
  const mime = Object.entries(IMAGE_EXT).find(([, e]) => e === ref.ext)?.[0];
  if (!mime || !["image/png", "image/jpeg", "image/webp"].includes(mime)) return null;
  try {
    const { iconsForStore } = await import("../images/convert.ts");
    return await iconsForStore(ctx.workspaceId, ref.sha, mime);
  } catch (e) {
    log.warn("[landing-pages] 网站图标没能生成两档，用原图", { err: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

// ── AI ────────────────────────────────────────────────────────────────

const LANG_NAME: Record<Locale, string> = { zh: "Simplified Chinese", en: "English", ja: "Japanese" };

/** 页面正文（去掉标签与样式脚本的可见文字） */
export function visibleText(source: string): string {
  const doc = core.parse(source);
  for (const el of Array.from(doc.querySelectorAll("script,style,noscript,template"))) el.remove();
  return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** 草稿里第一个标题的文字（页面标题没填时的建议） */
export function firstHeading(source: string): string {
  const doc = core.parse(source);
  const h = doc.querySelector("h1") ?? doc.querySelector("h2");
  return (h?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** 交给模型的页面：成品去掉样式块（体积大、和内容无关），截到 30000 字 */
function pageForModel(source: string): string {
  const html = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/\s+/g, " ");
  return html.length > 30_000 ? html.slice(0, 30_000) + "\n... (truncated)" : html;
}

/** 模型回的 JSON：先找代码块，再取第一个 { 到最后一个 } */
export function parseModelJson(raw: string): Record<string, unknown> | null {
  let s = raw;
  // i18n-ignore：结构 · Markdown 代码块（与语言无关）
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(raw);
  if (fence) s = fence[1]!;
  else {
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) s = raw.slice(a, b + 1);
  }
  try {
    const x = JSON.parse(s.trim());
    return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function askModel(ctx: Context, pageId: string, system: string, user: string, maxTokens = 2500): Promise<Record<string, unknown>> {
  const { completeOnce } = await import("../engine/complete.ts");
  let text: string;
  try {
    text = await completeOnce(ctx, { system, user }, { source: "lp_seo", sourceRef: pageId, maxTokens, timeoutMs: 90_000, temperature: 0 });
  } catch (e) {
    if ((e as { skip?: boolean })?.skip) fail(400, "还没有可用的模型：先在设置里接一个模型，再用 AI 写或体检", undefined, { code: "no_model" });
    throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { status: 502 });
  }
  const json = parseModelJson(text);
  if (!json) fail(502, "AI 回的内容没法读，请重试", undefined, { code: "ai_bad_output" });
  return json!;
}

// i18n-ignore：提示词（给模型看，不是界面文案）
const TDK_PROMPT = `You are an expert SEO specialist for landing pages. Generate an optimal Title, Description, and Keywords (TDK) based on the HTML content (and the campaign brief when given).

Rules:
- title: 30-60 characters (max 80), include the primary keyword naturally, compelling for click-through
- description: 70-160 characters (max 160), include a clear value proposition and a call to action
- keywords: 5-10 highly relevant keywords as a JSON array
- Write in the page's content language (the lang of the page content, not the interface language)
- Ground everything in the page content. Never invent prices, claims or statistics.
- Output ONLY valid JSON: { "title": "string", "description": "string", "keywords": ["string"] }. No markdown fences. No explanation.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const seoPrompt = (lang: string) => `You are a technical SEO auditor for landing pages. Produce a concise audit focusing on the highest-impact issues only.

Focus on these areas (skip if no issues found):
1. Heading hierarchy: exactly one H1? logical nesting? Is the main headline real text (not inside an image)?
2. Image alt text: images missing meaningful alt
3. Title and meta description: present, specific, the right length
4. Schema.org / structured data opportunities
5. Mobile-friendliness (viewport meta)

Rules:
- score: integer 0-100 (healthy pages 80+)
- issues: MAXIMUM 5 items, only high/medium severity. Each: { "severity": "high"|"medium", "category": "string", "message": "string", "suggestion": "string" }
- Each message / suggestion is one short sentence
- Output all text in ${lang}
- Output ONLY valid JSON: { "score": number, "issues": [...] }.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const geoPrompt = (lang: string) => `You are a GEO (Generative Engine Optimization) engineer. GENERATE ready-to-inject artifacts that make this landing page visible and quotable for AI search engines. You are a producer, not a critic. Artifacts are injected into <head> at publish time and never change what visitors see.

You receive a STATIC AUDIT REPORT (ground truth about what the page already has) and an HTML EXCERPT.

GENERATE (grounded STRICTLY in content on the page; never invent prices, claims, statistics or availability):
1. pageSummary: 2-3 sentence answer-ready summary (who it is for, what it is, why it matters), in the page's content language.
2. faq: 3-6 Q&A pairs a real prospective customer would ask before converting; answers self-contained and factual from the page. If report.faq.found is true, mirror the existing FAQ first.
3. jsonLd: array of COMPLETE JSON-LD objects: a FAQPage built from faq (skip if report.schemaTypes has FAQPage) and ONE primary entity (Product / Service / Event / Organization...) with pageSummary as its description. NEVER repeat a @type listed in report.schemaTypes.
4. score: integer 0-100, the page's AI-visibility baseline BEFORE your artifacts (healthy pages with real text and headings score 70+).
5. recommendations: 0-2 items ONLY for improvements that require editing visible content (e.g. key selling points trapped inside images). Each { "priority": "high"|"medium", "title": "string", "description": "string" }.

OUTPUT: pageSummary / faq / jsonLd in the page's content language; recommendations in ${lang} (title <= 50 chars, description 1-2 sentences).
Output ONLY valid JSON: { "score": number, "pageSummary": "string", "faq": [{ "question": "string", "answer": "string" }], "jsonLd": [{}], "recommendations": [] }.`;

// i18n-ignore：提示词（给模型看，不是界面文案）
const FIX_PROMPT = `You are a technical SEO engineer. Generate concrete, machine-applicable fixes for this landing page. Fixes are applied at publish time and touch ONLY metadata, attributes and JSON-LD; they MUST NOT change anything a visitor sees.

Produce:
1. altFixes: for every <img> that has a data-pt-id attribute AND is missing alt (or has an empty / meaningless alt like "image" or "img_01"): { "ptId": "<its data-pt-id>", "alt": "<concise descriptive alt in the page's content language, <= 12 words>" }. Max 30; decorative images get "".
2. jsonLd: ONE complete JSON-LD object for the page's primary entity, every field grounded in the page. null when there is no clear primary entity or the page already has an equivalent ld+json.
3. htmlLang: BCP-47 code (e.g. "ja", "zh-CN") if the <html> tag has no lang attribute, else null.

Ground everything in the HTML. Never invent product data. Output ONLY valid JSON: { "altFixes": [], "jsonLd": {} | null, "htmlLang": "string" | null }.`;

/** GEO 的静态报告（先盘点再生成，免得建议页面已经有的东西） */
export function geoReport(source: string, fixes: SeoFixes | null) {
  const doc = core.parse(source);
  const text = visibleText(source);
  const imgs = Array.from(doc.querySelectorAll("img"));
  const withAlt = imgs.filter((i) => (i.getAttribute("alt") ?? "").trim()).length;
  const headings = Array.from(doc.querySelectorAll("h1,h2,h3")).map((h) => `${h.tagName.toLowerCase()}: ${(h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)}`).slice(0, 20);
  const types = new Set<string>();
  for (const s of [...Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).map((e) => e.textContent ?? ""), ...(fixes?.jsonLd ?? []).map((x) => JSON.stringify(x))]) {
    try {
      const x = JSON.parse(s) as { "@type"?: unknown };
      if (typeof x["@type"] === "string") types.add(x["@type"]);
    } catch {
      /* 坏的不算 */
    }
  }
  // 常见问题：details / summary，或 2 组以上「标题以问号结尾」
  const questions = Array.from(doc.querySelectorAll("h2,h3,h4,summary,dt")).filter((e) => /[?？]\s*$/.test((e.textContent ?? "").trim())).length;
  return { textCharCount: text.length, headings, images: { total: imgs.length, altCoveragePct: imgs.length ? Math.round((withAlt / imgs.length) * 100) : 100 }, faq: { found: doc.querySelectorAll("details").length > 0 || questions >= 2, questions }, schemaTypes: [...types] };
}

/** 「AI 按页面内容写」：一次写标题、描述、关键词，一笔可撤回的设置改动。正文不足 100 字时 400 lp_seo_thin */
export async function aiWriteSeo(ctx: Context, id: string, ui: Locale): Promise<{ revision: LandingPageRevisionRef; settings: LandingPageSettings }> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  if (visibleText(row.draft).length < SEO_WRITE_MIN_TEXT) fail(400, "页面里的文字还不够（不到 {n} 字），先把内容做出来再让 AI 写", { n: SEO_WRITE_MIN_TEXT }, { code: "lp_seo_thin" });
  const r = await askModel(ctx, row.id, TDK_PROMPT, `## HTML\n${pageForModel(row.draft)}`, 1200);
  const next = normalizeSeo({ ...settingsOf(row).seo, title: r.title, description: r.description, keywords: r.keywords });
  if (!next.title) fail(502, "AI 没写出标题，请重试", undefined, { code: "ai_bad_output" });
  const label = translate(ui, msg("AI 写了标题、描述和关键词"));
  const w = await writeSeoChange(ctx, row.id, row.draftRev, { seo: { title: next.title, description: next.description, keywords: next.keywords } }, { label, source: "ai" });
  return { revision: { rev: w.rev, label }, settings: w.settings };
}

/** AI 体检的现状（结果、哪项过时） */
export function aiCheckState(row: Pick<LandingPageRow, "settings" | "draftSha">): LandingPageAiCheck {
  const s = settingsOf(row);
  return { draftHash: row.draftSha, results: s.aiCheck, stale: { seo: isStale(s.aiCheck.seo, row.draftSha), geo: isStale(s.aiCheck.geo, row.draftSha) }, noIndex: s.seo.noIndex };
}

/** 跑 AI 体检：给了 kinds 就跑这几项，否则只跑没跑过或过时的；关闭收录时 400 */
export async function runAiCheck(ctx: Context, id: string, kinds: AiCheckKind[] | undefined, ui: Locale): Promise<LandingPageAiCheck> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const s = settingsOf(row);
  if (s.seo.noIndex) fail(400, "关闭了搜索引擎收录，不做 SEO 体检", undefined, { code: "lp_noindex" });
  const hash = row.draftSha;
  const todo = (kinds?.length ? kinds : AI_CHECK_KINDS.filter((k) => !s.aiCheck[k] || isStale(s.aiCheck[k], hash))).filter((k, i, a) => AI_CHECK_KINDS.includes(k) && a.indexOf(k) === i);
  const lang = LANG_NAME[ui];
  const head = `## SETTINGS\n${JSON.stringify({ title: s.seo.title, description: s.seo.description, keywords: s.seo.keywords })}\n\n`;
  const results = await Promise.all(
    todo.map(async (k): Promise<[AiCheckKind, AiCheckSeo | AiCheckGeo]> => {
      if (k === "seo") {
        const r = await askModel(ctx, row.id, seoPrompt(lang), head + `## HTML\n${pageForModel(row.draft)}`);
        return ["seo", normalizeAiCheck({ seo: { ...r, contentHash: hash, generatedAt: now() } }).seo!];
      }
      const report = geoReport(row.draft, s.seoFixes);
      const r = await askModel(ctx, row.id, geoPrompt(lang), `## STATIC AUDIT REPORT\n${JSON.stringify(report)}\n\n` + head + `## HTML EXCERPT\n${pageForModel(row.draft).slice(0, 20_000)}`, 3500);
      return ["geo", normalizeAiCheck({ geo: { ...r, contentHash: hash, generatedAt: now() } }).geo!];
    }),
  );
  const w = await casSettings(ctx, row.id, (cur) => {
    const next: AiCheckResults = { ...cur.aiCheck };
    for (const [k, v] of results) (next as Record<string, unknown>)[k] = v;
    return { ...cur, aiCheck: next };
  });
  return { draftHash: hash, results: w.settings.aiCheck, stale: { seo: isStale(w.settings.aiCheck.seo, hash), geo: isStale(w.settings.aiCheck.geo, hash) }, noIndex: w.settings.seo.noIndex };
}

const T_FAQ: Record<Locale, string> = { zh: "常见问题", en: "FAQ", ja: "よくある質問" };

/** 常见问题区块（v4 源的一段：区块 › 容器 › 标题 + 每问一组） */
export function faqSectionHtml(heading: string, faq: { question: string; answer: string }[]): string {
  const items = faq
    .map(
      (f) =>
        `<div data-pt-type="container" class="flex flex-col gap-2 border-b border-gray-200 pb-4"><h3 data-pt-type="text" class="text-lg font-semibold">${escText(f.question)}</h3><p data-pt-type="text" class="text-base leading-relaxed">${escText(f.answer)}</p></div>`,
    )
    .join("");
  return `<section><div data-pt-type="container" class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12"><h2 data-pt-type="text" class="text-2xl font-bold">${escText(heading)}</h2>${items}</div></section>`;
}

/**
 * 一键优化：生成发布时注入的修补（替代文字、主实体 JSON-LD、html lang；viewport 按成品有没有判断），并进 GEO 体检产出的 JSON-LD（同类型不重复），
 * 写成一笔可撤回的设置改动；faq = true 且 GEO 有常见问题时，再在页面末尾插入常见问题区块（一笔可撤回的页面改动，走 AI 编辑层的同一条路）。
 */
export async function optimizeSeo(ctx: Context, id: string, o: { faq?: boolean }, ui: Locale): Promise<{ revisions: LandingPageRevisionRef[]; settings: LandingPageSettings; rev: number }> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const s = settingsOf(row);
  const geo = s.aiCheck.geo && !isStale(s.aiCheck.geo, row.draftSha) ? s.aiCheck.geo : null;
  const r = await askModel(ctx, row.id, FIX_PROMPT, `## HTML\n${pageForModel(row.draft)}`, 3000);
  const doc = core.parse(row.draft);
  const primary = normalizeFixes({ altFixes: r.altFixes, jsonLd: r.jsonLd, htmlLang: doc.documentElement.getAttribute("lang") ? null : r.htmlLang })!;
  const seen = new Set<string>();
  const jsonLd = [...(geo?.jsonLd ?? []), ...primary.jsonLd].filter((x) => {
    const t = typeof x["@type"] === "string" ? x["@type"] : JSON.stringify(x);
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
  const fixes: SeoFixes = { ...primary, jsonLd: normalizeFixes({ jsonLd })!.jsonLd, addViewport: !doc.querySelector('meta[name="viewport"]'), generatedAt: now() };
  const label = translate(ui, msg("一键优化：发布时补上替代文字、结构化数据等"));
  const w = await writeSeoChange(ctx, row.id, row.draftRev, { seoFixes: fixes }, { label, source: "ai" });
  const revisions: LandingPageRevisionRef[] = [{ rev: w.rev, label }];
  let rev = w.rev;
  if (o.faq && geo?.faq.length) {
    const { landingPageAdapter } = await import("./adapter.ts");
    const lang = (doc.documentElement.getAttribute("lang") ?? "").toLowerCase();
    const heading = T_FAQ[lang.startsWith("ja") ? "ja" : lang.startsWith("en") ? "en" : lang.startsWith("zh") ? "zh" : ui];
    const before = await landingPageAdapter.snapshot(ctx, row.id);
    const faqLabel = translate(ui, msg("插入常见问题区块"));
    const e = await landingPageAdapter.applyChange(ctx, row.id, rev, { ops: [{ op: "insert", parentId: "root", index: doc.body.children.length, html: faqSectionHtml(heading, geo.faq) }] }, faqLabel);
    await recordRevision(ctx, { assetId: row.id, rev: e.rev, label: faqLabel, source: "ai", snapshot: before.snapshot });
    revisions.push({ rev: e.rev, label: faqLabel });
    rev = e.rev;
  }
  return { revisions, settings: w.settings, rev };
}

/**
 * 撤回 AI 改动（发布页提示里的「撤回」：AI 写的设置、一键优化、插入的常见问题）。规则同 module_undo：这几笔之后没有别的改动（现在的修订号就是其中最后一笔）才能撤；
 * 一次给几笔（一键优化 = 修补 + 常见问题两笔）时从后往前逐笔换回，每撤一笔记一条修订（标签「撤回：…」）；撤回过的不再撤。返回新的修订号。
 */
export async function undoRevisions(ctx: Context, id: string, revs: number[]): Promise<{ rev: number }> {
  const { loadPage } = await import("./service.ts");
  const { row } = await loadPage(ctx, id, "edit");
  const want = [...new Set(revs)].sort((a, b) => b - a);
  if (!want.length) fail(404, "找不到这笔可以撤回的改动", undefined, { code: "revision_not_found" });
  const rows = await repo(ModuleRevisions).find({ where: { workspaceId: ctx.workspaceId, assetId: row.id, rev: In(want) } });
  if (rows.length !== want.length || rows.some((r) => r.source !== "ai" || isUndoRevision(r))) fail(404, "找不到这笔可以撤回的改动", undefined, { code: "revision_not_found" });
  // 最早那一笔之后的修订必须正好是这几笔（中间没有别人的改动），且现在的修订号是最后一笔
  const later = await revisionsAfter(ctx.workspaceId, row.id, want[want.length - 1]!);
  if (later.some((r) => !want.includes(r.rev)) || row.draftRev !== want[0]) fail(409, "撤回不了：这一笔之后又有改动。请直接修改", undefined, { code: "undo_blocked", details: { currentRev: row.draftRev } });
  const { landingPageAdapter } = await import("./adapter.ts");
  let rev = row.draftRev;
  for (const n of want) {
    const r = rows.find((x) => x.rev === n)!;
    const snap = await revisionSnapshot(r);
    const curRow = await repo(LandingPages).findOneBy({ id: row.id, workspaceId: ctx.workspaceId });
    const cur = parseSettingsSnapshot(snap) ? { snapshot: settingsSnapshot(settingsOf(curRow!)) } : await landingPageAdapter.snapshot(ctx, row.id);
    const out = await landingPageAdapter.restore(ctx, row.id, snap, rev);
    await recordRevision(ctx, { assetId: row.id, rev: out.rev, label: UNDO_LABEL_PREFIX + r.label, source: "ai", snapshot: cur.snapshot });
    rev = out.rev;
  }
  return { rev };
}

/** 版本行里的 SEO 快照（老版本没有时 null） */
export function versionSnapshotOf(raw: string | null | undefined): SeoSnapshot | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as Record<string, unknown>;
    return { seo: normalizeSeo(x.seo), seoFixes: normalizeFixes(x.seoFixes), favicon: typeof x.favicon === "string" && x.favicon ? x.favicon : null };
  } catch {
    return null;
  }
}

/** 这些页面各自引用的设计规范 Logo 不一定一样：按页面取（列表用不到，留给发布 / 版本） */
export async function snapshotFor(ctx: Context, row: Pick<LandingPageRow, "settings">): Promise<SeoSnapshot> {
  const s = settingsOf(row);
  const favicon = s.seo.faviconUrl || (await designSpecLogoUrl(ctx, row.settings).catch(() => null));
  return { seo: s.seo, seoFixes: s.seoFixes, favicon: favicon || null };
}
