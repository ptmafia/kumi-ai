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
import { GOAL_ID_RE } from "../../shared/landing-pages/block-metrics.ts";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetFiles, Assets, LandingPages, ModuleRevisions, type LandingPageRow } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { IMAGE_EXT, imageRefsIn, imageUrl } from "../../shared/images.ts";
import { emptySeo, normalizeAiRefs, normalizeAiTasks, normalizeAuditCache, normalizeFixes, normalizeSeo, patchSeo, type LandingPageSeo, type SeoFixes, type SeoSnapshot } from "../../shared/landing-pages/seo.ts";
import type { LandingPageSettings } from "../../shared/landing-pages/api.ts";
import { readPageCode } from "../../shared/landing-pages/code.ts";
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
    analysisGoal: typeof r.analysisGoal === "string" && GOAL_ID_RE.test(r.analysisGoal) ? r.analysisGoal : null,
    previewFrames: frames,
    seo: r.seo ? normalizeSeo(r.seo) : emptySeo(),
    seoFixes: normalizeFixes(r.seoFixes),
    aiCheck: normalizeAiRefs(r.aiCheck),
    aiTasks: normalizeAiTasks(r.aiTasks),
    auditCache: normalizeAuditCache(r.auditCache),
    designSpecId: typeof r.designSpecId === "string" && /^design_spec_[a-z0-9]{1,64}$/.test(r.designSpecId) ? r.designSpecId : null,
    designSpecVersion: typeof r.designSpecVersion === "number" && Number.isInteger(r.designSpecVersion) && r.designSpecVersion >= 0 ? r.designSpecVersion : null,
    plan: normalizePlanLink(r.plan),
    code: readPageCode(r.code),
    import: normalizeImportLink(r.import),
  };
}

/** 导入来源（提交导入时写；用户改不了，风险可「知道了」清掉） */
function normalizeImportLink(raw: unknown): LandingPageSettings["import"] {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.importId !== "string" || !p.source || typeof p.source !== "object") return null;
  const sha = (v: unknown) => (typeof v === "string" && /^[a-f0-9]{16,128}$/.test(v) ? v : null);
  const src = p.source as Record<string, unknown>;
  const kind = src.kind === "zip" || src.kind === "url" ? src.kind : "html";
  const risks = Array.isArray(p.risks) ? p.risks : [];
  return {
    importId: p.importId.slice(0, 80),
    source: { kind, name: String(src.name ?? "").slice(0, 200), ...(typeof src.url === "string" ? { url: src.url.slice(0, 2000) } : {}), ...(typeof src.bytes === "number" ? { bytes: src.bytes } : {}) },
    at: typeof p.at === "number" ? p.at : 0,
    structureSha: sha(p.structureSha),
    kickoffSha: sha(p.kickoffSha),
    kickoffFor: sha(p.kickoffSha) && typeof p.kickoffFor === "string" ? p.kickoffFor.slice(0, 80) : null,
    ...(sha(p.kickoffSha) && p.kickoffMode === "send" ? { kickoffMode: "send" as const } : {}),
    risks: risks
      .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && typeof (r as Record<string, unknown>).kind === "string")
      .slice(0, 50)
      .map((r) => ({
        kind: String(r.kind).slice(0, 30) as never,
        count: typeof r.count === "number" && r.count > 0 ? Math.floor(r.count) : 1,
        ...(typeof r.detail === "string" ? { detail: r.detail.slice(0, 300) } : {}),
        ...(typeof r.ptId === "string" ? { ptId: r.ptId.slice(0, 40) } : {}),
        ...(typeof r.section === "string" ? { section: r.section.slice(0, 80) } : {}),
      })),
  };
}

/** 来源企划（做成页面时写；用户改不了） */
function normalizePlanLink(raw: unknown): LandingPageSettings["plan"] {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.planAssetId !== "string" || !p.planAssetId || typeof p.digest !== "string") return null;
  const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  const sha = (v: unknown) => (typeof v === "string" && /^[a-f0-9]{16,128}$/.test(v) ? v : null);
  return {
    planAssetId: p.planAssetId.slice(0, 80),
    planRev: int(p.planRev),
    act: p.act === "messaging" || p.act === "outline" || p.act === "wireframe" ? p.act : "wireframe",
    at: int(p.at),
    digest: p.digest.slice(0, 128),
    kickoffSha: sha(p.kickoffSha),
    kickoffFor: sha(p.kickoffSha) && typeof p.kickoffFor === "string" ? p.kickoffFor.slice(0, 80) : null,
    ...(sha(p.kickoffSha) && p.kickoffMode === "send" ? { kickoffMode: "send" as const } : {}),
    ...(sha(p.sourceSha) ? { sourceSha: sha(p.sourceSha) } : {}),
    ...(sha(p.copySha) ? { copySha: sha(p.copySha) } : {}),
    ...(typeof p.prevDigest === "string" && sha(p.prevSourceSha) ? { prevDigest: p.prevDigest.slice(0, 128), prevSourceSha: sha(p.prevSourceSha), prevCopySha: sha(p.prevCopySha) } : {}),
    ...(int(p.updateRev) ? { updateRev: int(p.updateRev) } : {}),
    ...(typeof p.pendingDigest === "string" && p.pendingDigest ? { pendingDigest: p.pendingDigest.slice(0, 128), pendingCopySha: sha(p.pendingCopySha) } : {}),
    ...(planSections(p.sections).length ? { sections: planSections(p.sections) } : {}),
  };
}

/** 企划段落 ↔ 顶层区块：块 id 合法（与编辑器 id 同一格式）、段落名非空，最多 50 块 */
function planSections(raw: unknown): { block: string; name: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is { block: string; name: string } => !!x && typeof x === "object" && typeof (x as { block?: unknown }).block === "string" && /^[a-z][a-z0-9_-]{1,31}$/.test((x as { block: string }).block) && typeof (x as { name?: unknown }).name === "string" && !!(x as { name: string }).name.trim())
    .slice(0, 50)
    .map((x) => ({ block: x.block, name: x.name.trim().slice(0, 120) }));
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
export async function casSettings(
  ctx: Context,
  id: string,
  mutate: (cur: LandingPageSettings) => LandingPageSettings,
  /** touch = false：不改 updatedAt（AI 任务状态、体检结果、体检缓存这类不是用户改动的记录，不让页面显得「刚改过」） */
  o: { bumpFrom?: number; touch?: boolean } = {},
): Promise<{ settings: LandingPageSettings; rev: number; before: LandingPageSettings }> {
  for (let attempt = 0; ; attempt++) {
    const row = await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, settings: true, draftRev: true } });
    if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
    if (o.bumpFrom !== undefined && row!.draftRev !== o.bumpFrom) staleRev(row!.draftRev);
    const before = settingsOf(row!);
    const next = normalizeSettings(mutate(before));
    const qb = repo(LandingPages)
      .createQueryBuilder()
      .update()
      .set({ settings: JSON.stringify(next), ...(o.touch === false ? {} : { updatedAt: now() }), ...(o.bumpFrom !== undefined ? { draftRev: () => `"draftRev" + 1` } : {}) })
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
  r: { label: string; source: "user" | "ai"; sessionId?: string | null; record?: boolean; /** 同一次条件写里顺带改别的（AI 任务把这笔修订号记进 aiTasks；rev 是写成后的修订号） */ also?: (s: LandingPageSettings, rev: number) => LandingPageSettings },
): Promise<{ rev: number; settings: LandingPageSettings; before: LandingPageSettings }> {
  const w = await casSettings(
    ctx,
    id,
    (cur) => {
      const next = { ...cur, ...(patch.seo !== undefined ? { seo: patchSeo(cur.seo, patch.seo) } : {}), ...(patch.seoFixes !== undefined ? { seoFixes: patch.seoFixes } : {}) };
      return r.also ? r.also(next, baseRev + 1) : next;
    },
    { bumpFrom: baseRev },
  );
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
 * 网站图标的默认：页面记着的设计规范（settings.designSpecId，新建时选的 / 套用时记下的），没有就用工作空间里调用人看得到、最近改过的一套能用的；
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
  const { latestSpecId, loadSpec, fieldsOf } = await import("../design-spec/service.ts");
  const id = specId ?? (await latestSpecId(ctx).catch(() => null));
  if (!id) return null;
  const spec = await loadSpec(ctx, id).catch(() => null);
  const logo = spec ? fieldsOf(spec).logoImageAssetId : undefined;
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

export const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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

/** 两档图标的 sha（文件名固定，地址带 ?v=<sha 前 8 位>，换图后浏览器不拿旧缓存） */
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
    const withoutAlt = cur ? tag.replace(cur[0], () => "") : tag;
    // 函数形式替换：替代文字里的 $&、$' 之类不会被当成替换模式
    return withoutAlt.replace(/^<img\b/i, () => `<img alt="${escAttr(alt)}"`);
  });
}

/**
 * 按版本里的 SEO 快照改发布产物的 head（只在发布产物里，不进源）。pageUrl 是这个页面对外的地址（og:image 绝对化、canonical、og:url 用）；
 * icons 是生成好的两档图标（null 时用原图）。没有快照（老版本）时原样返回。
 */
export function injectSeo(html: string, snap: SeoSnapshot | null, o: { pageUrl: string | null; icons: IconFiles }): string {
  if (!snap) return html;
  // 迁移补的快照：线上 head 保持原样，只在成品没有标题时补上
  if (snap.legacy) {
    // i18n-ignore：结构 · 成品里有没有 <title>（与语言无关；没命中就补标题）
    if (!snap.seo.title || /<title\b/i.test(html)) return html;
    const at = html.search(/<\/head>/i);
    const tag = `<title>${escText(snap.seo.title)}</title>`;
    return at >= 0 ? html.slice(0, at) + tag + html.slice(at) : tag + html;
  }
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
  if (o.icons) tags.push(`<link rel="icon" type="image/png" sizes="32x32" href="${ICON_FILES.s32}?v=${o.icons.s32.slice(0, 8)}">`, `<link rel="apple-touch-icon" sizes="180x180" href="${ICON_FILES.s180}?v=${o.icons.s180.slice(0, 8)}">`);
  else if (snap.favicon) {
    // 原图的文件名本身带 sha，不用再加版本参数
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
    if (seoFixes.htmlLang && !/<html\b[^>]*\slang=/i.test(head)) head = head.replace(/<html\b/i, () => `<html lang="${escAttr(seoFixes.htmlLang!)}"`);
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
  let undone = 0;
  for (const n of want) {
    const r = rows.find((x) => x.rev === n)!;
    try {
      const snap = await revisionSnapshot(r);
      const curRow = await repo(LandingPages).findOneBy({ id: row.id, workspaceId: ctx.workspaceId });
      const C = await import("./code.ts");
      const cur = C.parseCodeSnapshot(snap) ? { snapshot: C.codeSnapshot(settingsOf(curRow!).code) } : parseSettingsSnapshot(snap) ? { snapshot: settingsSnapshot(settingsOf(curRow!)) } : await landingPageAdapter.snapshot(ctx, row.id);
      const out = await landingPageAdapter.restore(ctx, row.id, snap, rev);
      // 撤回那一笔记同一个来源（区块数据建议：卡片据此显示「已撤回 · 可以再采用」）
      await recordRevision(ctx, { assetId: row.id, rev: out.rev, label: UNDO_LABEL_PREFIX + r.label, source: "ai", snapshot: cur.snapshot, origin: r.origin ?? null });
      rev = out.rev;
      undone++;
    } catch (e) {
      // 逐笔换回（每笔各自是一次条件写）：中途被并发的改动抢先时，已撤的不回滚，如实告诉调用方撤了几笔
      if (!undone) throw e;
      await markUndone(ctx, row.id, want.slice(0, undone));
      fail(409, "只撤回了 {done} 笔，剩下 {left} 笔没撤成（页面在别处改过了）。请看一下现在的内容再改", { done: undone, left: want.length - undone }, { code: "undo_partial", details: { undone, currentRev: rev } });
    }
  }
  await markUndone(ctx, row.id, want);
  return { rev };
}

/** 后台任务里记着的改动被撤回了：标上 undone（发布页不再给「撤回」） */
async function markUndone(ctx: Context, id: string, revs: number[]): Promise<void> {
  await casSettings(ctx, id, (cur) => {
    const tasks = { ...cur.aiTasks };
    for (const [op, t] of Object.entries(tasks)) if (t?.revisions?.some((r) => revs.includes(r.rev))) tasks[op as keyof typeof tasks] = { ...t, undone: true };
    return { ...cur, aiTasks: tasks };
  }, { touch: false }).catch(() => undefined);
}

/** 版本行里的 SEO 快照（对象存储里，settingsSha；老版本没有时 null） */
export async function versionSnapshot(v: { workspaceId: string; settingsSha?: string | null }): Promise<SeoSnapshot | null> {
  if (!v.settingsSha) return null;
  const { getBlobText } = await import("../blobs/store.ts");
  return parseVersionSnapshot(await getBlobText(v.workspaceId, v.settingsSha));
}

/** 快照正文 → 快照 */
export function parseVersionSnapshot(raw: string | null | undefined): SeoSnapshot | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as Record<string, unknown>;
    return { seo: normalizeSeo(x.seo), seoFixes: normalizeFixes(x.seoFixes), favicon: typeof x.favicon === "string" && x.favicon ? x.favicon : null, ...(x.legacy === true ? { legacy: true } : {}) };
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
