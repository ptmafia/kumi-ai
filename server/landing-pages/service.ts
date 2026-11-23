/**
 * 落地页服务（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §5、§8、§14-2）：草稿与修订号、设置、版本（存为版本 / 发布时）、页面检查。
 * 发布与托管在 publish.ts / hosting.ts，图片在 media.ts，AI 编辑事务在 ops.ts。
 *
 * 约定：
 * - 一份落地页 = assets 一行（kind landing_page，明细 null，默认私有）+ landing_pages 一行（id 相同）。读写先 getAsset（没权限 404、只能看时要编辑 403），写再 requireEdit。
 * - 草稿是 v4 源（规范序列化后的 HTML，存在对象存储里，表里是 draftSha；版本的源与成品同样），draftRev 是乐观锁。一切草稿写入（编辑器保存、AI 改动、撤回、回到某一版）都是一条带 draftRev 条件的
 *   UPDATE，0 行 = 别处先改了 → staleRev(当前修订号)。编辑器保存成功后记一条 source "user" 的修订（快照是改之前的草稿）。
 * - 保存时服务端 normalize（补 id）+ 结构校验：缺格式标记、id 重复 / 不合规、脚本、结构错误 → 400 invalid_source；
 *   其余校验条目（内联样式、占位图、色板……）是页面检查的事，草稿里可以暂时有，发布时才拦。
 * - 版本只在「存为版本」和发布时生成；成品在服务端编译（compile.ts）。留最近 50 个，发布过的不淘汰。
 * - 地址标识 slug 建页时随机生成（全局唯一），之后可改（publish.ts changeAddress）。
 */
import { randomBytes } from "node:crypto";
import { In, LessThan } from "typeorm";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { Forms, LandingPages, LandingPageStats, LandingPageVersions, Users, type LandingPageRow, type LandingPageVersionRow } from "../db/entities.ts";
import { fail, now, requireEdit, transaction, type Context } from "../store";
import { createAsset, getAsset, type LoadedAsset } from "../assets/repo.ts";
import { findVisible } from "../assets/query.ts";
import { atLeast, type Level } from "../assets/acl.ts";
import { staleRev } from "../modules/adapter.ts";
import { recordRevision } from "../modules/revisions.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { appsAddressName, blankV4Html, kumiHostedUrl } from "../../shared/landing-pages/source.ts";
import type { LandingPageCheck, LandingPageHost, LandingPageIssue, LandingPageRecord, LandingPageSettings, LandingPageSummary, LandingPageVersionInfo } from "../../shared/landing-pages/api.ts";
import type { LandingPageSeo, SeoPatch } from "../../shared/landing-pages/seo.ts";
import { core } from "./core.ts";
import { execUrlInTree, fatalIssues } from "./ops.ts";
import { blockingRules, checkOf, COMPILER_VERSION, compileFor, mediaShasOf, pageIssues, syncPageImages, trackName, type CompiledSource } from "./compile.ts";
import { designSpecLogoUrl, faviconIcons, normalizeSettings, settingsOf, snapshotFor, versionSnapshot, writeSeoChange } from "./seo.ts";
import { firstHeading } from "./seo-ai.ts";
import { snapshotKey, type SeoSnapshot } from "../../shared/landing-pages/seo.ts";
import { rebaseFontUrls } from "../../shared/fonts/files.ts";

export const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

export const DRAFT_MAX_BYTES = 2 * 1024 * 1024;
export const VERSIONS_KEPT = 50;

// ── 读 ─────────────────────────────────────────────────────────────────

/** 带草稿正文的落地页行：草稿在对象存储里（draftSha），读的时候取回（按 sha 有进程内缓存） */
export type PageRow = LandingPageRow & { draft: string };
export type LoadedPage = { asset: LoadedAsset; row: PageRow };

export async function withDraft(row: LandingPageRow): Promise<PageRow> {
  return { ...row, draft: await getBlobText(row.workspaceId, row.draftSha) };
}

/** 版本的源 / 成品（对象存储里；按 sha 缓存，托管页读成品不每次打存储） */
export const versionSource = (v: Pick<LandingPageVersionRow, "workspaceId" | "sourceSha">): Promise<string> => getBlobText(v.workspaceId, v.sourceSha);
export const versionCompiled = async (v: Pick<LandingPageVersionRow, "workspaceId" | "compiledSha">): Promise<string | null> => (v.compiledSha ? getBlobText(v.workspaceId, v.compiledSha) : null);

/** 按资产权限取一份落地页：没权限 404、只有查看权限却要 edit 时 403；写操作还要编辑者以上 */
export async function loadPage(ctx: Context, id: string, need: Level = "view"): Promise<LoadedPage> {
  const asset = await getAsset(asUser(ctx), String(id ?? ""), { need, kinds: ["landing_page"], withData: false });
  if (need !== "view") requireEdit(ctx);
  const row = await repo(LandingPages).findOneBy({ id: asset.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: await withDraft(row!) };
}

export { normalizeSettings, settingsOf };

export const hostOf = (row: Pick<LandingPageRow, "host" | "publishedVersion">): LandingPageHost | null => (row.publishedVersion && (row.host === "edge" || row.host === "kumi") ? row.host : null);

/** 现在发布会用哪种托管、发到哪：平台配齐应用发布与边缘 KV、且工作空间开了应用发布 → 边缘（应用发布地址 lp-<slug>），否则 Kumi 托管 */
export async function plannedHost(ctx: Context, slug: string, base: string): Promise<{ host: LandingPageHost; url: string }> {
  const { publishedUrl } = await import("../engine/cloudflare-publish.ts");
  const cfg = await (await import("./publish.ts")).landingEdgeFor(ctx);
  return cfg ? { host: "edge", url: publishedUrl(cfg, appsAddressName(slug)) } : { host: "kumi", url: kumiHostedUrl(base, slug) };
}

/** 页面记着的客户域名地址（域名明细还在时）；没有 null */
export async function domainPlacementOf(row: Pick<LandingPageRow, "workspaceId" | "domainId" | "path">): Promise<{ id: string; host: string; path: string; profileAssetId: string | null } | null> {
  if (!row.domainId) return null;
  const { Domains } = await import("../db/entities.ts");
  const d = await repo(Domains).findOne({ where: { id: row.domainId, workspaceId: row.workspaceId }, select: { id: true, host: true, profileAssetId: true } });
  return d ? { id: d.id, host: d.host, path: row.path ?? "/", profileAssetId: d.profileAssetId } : null;
}

/** 现在发布会发到哪：页面记着客户域名地址时就是它（边缘），否则同 plannedHost */
export async function plannedFor(ctx: Context, row: Pick<LandingPageRow, "workspaceId" | "slug" | "domainId" | "path">, base: string): Promise<{ host: LandingPageHost; url: string }> {
  const d = await domainPlacementOf(row);
  if (d) return { host: "edge", url: (await import("../../shared/domains/path.ts")).fullUrl(d.host, d.path, (await import("../engine/cloudflare-platform.ts")).domainEdge()) };
  return plannedHost(ctx, row.slug, base);
}

async function livePublished(row: LandingPageRow): Promise<{ source: string; snapshot: SeoSnapshot | null } | null> {
  if (!row.publishedVersion) return null;
  const v = await repo(LandingPageVersions).findOne({ where: { pageId: row.id, version: row.publishedVersion }, select: { pageId: true, version: true, workspaceId: true, sourceSha: true, settingsSha: true } });
  return v ? { source: await versionSource(v), snapshot: await versionSnapshot(v) } : null;
}

export async function pageRecord(ctx: Context, p: LoadedPage, base: string): Promise<LandingPageRecord> {
  const { asset, row } = p;
  const live = await livePublished(row);
  const defaultFaviconUrl = await designSpecLogoUrl(ctx, row.settings).catch(() => null);
  const settings = settingsOf(row);
  const seoChanged = live !== null && snapshotKey({ seo: settings.seo, seoFixes: settings.seoFixes, favicon: settings.seo.faviconUrl || defaultFaviconUrl }) !== (live.snapshot ? snapshotKey(live.snapshot) : null);
  const out: LandingPageRecord = {
    id: row.id,
    name: asset.name,
    // 字体资产地址按当前访问地址下发（库里不改；shared/fonts/files.ts rebaseFontUrls）
    draft: rebaseFontUrls(row.draft, base),
    draftRev: row.draftRev,
    slug: row.slug,
    status: row.publishedVersion ? "published" : "draft",
    publishedVersion: row.publishedVersion,
    url: row.publishedVersion ? row.publishedUrl : null,
    host: hostOf(row),
    planned: await plannedFor(ctx, row, base),
    kumi: await plannedHost(ctx, row.slug, base),
    domain: await domainPlacementOf(row).then((d) => (d ? { id: d.id, host: d.host, path: d.path } : null)),
    settings,
    hasUnpublishedChanges: live !== null && (live.source !== row.draft || seoChanged),
    draftHash: row.draftSha,
    defaultFaviconUrl,
    permission: asset.permission,
    updatedAt: row.updatedAt,
    designSpec: await (await import("../design-spec/landing.ts")).pageSpecState(ctx, settings).catch(() => null),
    plan: await (await import("../plans/handoff.ts")).pagePlanView(ctx, settings.plan, row.draftSha).catch(() => null),
    import: (await import("./import.ts")).pageImportView(ctx, settings.import),
  };
  if (out.url) {
    const { adMatchFor } = await import("./ontology.ts");
    const m = await adMatchFor(ctx.workspaceId, out.url).catch(() => null);
    if (m) out.adMatch = m;
    // 投在这一页上的站内触达：下线 / 换地址对话框写明会怎样（server/onsite/publish.ts pageAddressChanged）
    const onsite = await (await import("../onsite/publish.ts")).onsiteOnPageFor(ctx, row.id).catch(() => []);
    if (onsite.length) out.onsite = onsite;
  }
  return out;
}

export async function getPage(ctx: Context, id: string, base: string): Promise<LandingPageRecord> {
  return pageRecord(ctx, await loadPage(ctx, id), base);
}

/** 本地日期 YYYY-MM-DD 往前推 n 天 */
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

export async function listPages(ctx: Context): Promise<LandingPageSummary[]> {
  const assets = await findVisible(asUser(ctx), { kinds: ["landing_page"] });
  if (!assets.length) return [];
  const ids = assets.map((a) => a.id);
  const rows = new Map((await repo(LandingPages).findBy({ workspaceId: ctx.workspaceId, id: In(ids) })).map((r) => [r.id, r]));
  const { todayOf } = await import("./beacon.ts");
  const today = await todayOf(ctx.workspaceId);
  const stats = await repo(LandingPageStats)
    .createQueryBuilder("s")
    .select("s.pageId", "pageId")
    .addSelect("s.kind", "kind")
    .addSelect("SUM(s.count)", "n")
    .where(`s."workspaceId" = :ws AND s."pageId" IN (:...ids) AND s.day >= :from`, { ws: ctx.workspaceId, ids, from: daysBefore(today, 6) })
    .groupBy("s.pageId")
    .addGroupBy("s.kind")
    .getRawMany<{ pageId: string; kind: string; n: string | number }>();
  const last7 = new Map<string, LandingPageSummary["last7d"]>();
  for (const s of stats) {
    const cur = last7.get(s.pageId) ?? { views: 0, clicks: 0, submits: 0 };
    if (s.kind === "view") cur.views += Number(s.n);
    else if (s.kind === "click") cur.clicks += Number(s.n);
    else if (s.kind === "submit") cur.submits += Number(s.n);
    last7.set(s.pageId, cur);
  }
  const ownerIds = [...new Set(assets.map((a) => a.ownerId))];
  const owners = new Map((await repo(Users).find({ where: { id: In(ownerIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const out: LandingPageSummary[] = [];
  for (const a of assets) {
    const row = rows.get(a.id);
    if (!row) continue;
    out.push({
      id: a.id,
      name: a.name,
      status: row.publishedVersion ? "published" : "draft",
      slug: row.slug,
      url: row.publishedVersion ? row.publishedUrl : null,
      host: hostOf(row),
      publishedVersion: row.publishedVersion,
      last7d: last7.get(a.id) ?? { views: 0, clicks: 0, submits: 0 },
      ownerName: owners.get(a.ownerId) ?? "",
      updatedAt: row.updatedAt,
    });
  }
  return out.sort((x, y) => y.updatedAt - x.updatedAt);
}

// ── 源 ─────────────────────────────────────────────────────────────────

/**
 * 保存前的源：解析、normalize（补 id）、规范序列化；缺格式标记、可执行内容、结构性错误（ops.ts FATAL_RULES）→ 400 invalid_source（details.issues）
 */
export function checkedSource(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) fail(400, "页面源不是一份 v4 落地页", undefined, { code: "invalid_source" });
  if (Buffer.byteLength(raw as string) > DRAFT_MAX_BYTES) fail(400, "页面太大了（超过 2MB），请精简内容或把图片换成上传的图片", undefined, { code: "invalid_source" });
  const doc = core.parse(raw as string);
  if (core.validate(doc).issues.some((i) => i.rule === "FORMAT_MISSING")) fail(400, "页面源不是一份 v4 落地页", undefined, { code: "invalid_source", details: { issues: [{ rule: "FORMAT_MISSING" }] } });
  core.normalize(doc);
  const exec = core.guards.rejectExecutableContent(doc) ?? (execUrlInTree(doc) ? { code: "SCRIPT_FORBIDDEN", ptId: undefined, params: { attr: "href" } } : null);
  const issues = [...(exec ? [{ rule: exec.code, ...(exec.ptId ? { ptId: exec.ptId } : {}), ...(exec.params ? { params: exec.params } : {}) }] : []), ...fatalIssues(doc).map((i) => ({ rule: i.rule, ...(i.ptId ? { ptId: i.ptId } : {}), ...(i.params ? { params: i.params } : {}) }))];
  if (issues.length) fail(400, "页面源有结构问题（{rules}），没有保存", { rules: [...new Set(issues.map((i) => i.rule))].join(", ") }, { code: "invalid_source", details: { issues: issues.slice(0, 20) } });
  return core.serialize(doc);
}

// ── 建 ─────────────────────────────────────────────────────────────────

const SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
function randomSlug(): string {
  let s = "";
  for (const b of randomBytes(10)) s += SLUG_ALPHABET[b % SLUG_ALPHABET.length];
  return s;
}

/**
 * 新建一份落地页。designSpecId：选了的设计规范；不给用工作空间最近的一套，"none" 不用（照 Figma 还原）——
 * 用了的话规范的颜色合进主题块、字体写进页面（字体段 + Google 链接，server/fonts/declare.ts）、settings 记下规范与版本（server/design-spec/landing.ts）。
 * 返回里带上用的规范（给 AI 看的摘要；字体没找到的列在 fontsMissed）。
 */
export async function createPage(ctx: Context, input: { name: string; source?: unknown; lang?: string; designSpecId?: string | null }, ui: Locale): Promise<{ id: string; rev: number; designSpec?: Record<string, unknown> }> {
  requireEdit(ctx);
  const name = String(input.name ?? "").trim().slice(0, 200) || translate(ui, msg("未命名落地页"));
  let source = checkedSource(input.source === undefined || input.source === null || input.source === "" ? blankV4Html(input.lang) : input.source);
  const DS = await import("../design-spec/landing.ts");
  const { spec, unavailable } = await DS.specForNewPage(ctx, input.designSpecId);
  // 规范的颜色与字体都在服务端写进页面（字体：调用人的字体库 + Google 目录，没找到的在结果里说明）
  const merged = spec ? await DS.sourceWithSpec(source, spec.fields, { fontsFor: ctx }) : null;
  if (merged) source = merged.source;
  // 带着源新建（AI 搭建的首屏、企划交接、复制）：源里引用了却没加载的字体按字体库 → Google 字体补上（与编辑器打开时同一条规则，server/fonts/declare.ts）
  if (input.source !== undefined && input.source !== null && input.source !== "") source = await resolveFontsInSource(ctx, source);
  for (let attempt = 0; ; attempt++) {
    try {
      // 先存内容、再写库：库里只有 sha（对象存储里多出的无主内容由保留期回收）
      const ref = await putBlob(ctx.workspaceId, source);
      const r = await transaction(async () => {
        const a = await createAsset(asUser(ctx), "landing_page", name, null);
        // 页面标题默认用页面名称（没填标题会阻止发布：给默认值，不挡人；AI 按内容写或手改都行）
        const settings = normalizeSettings({ seo: { title: name }, ...(spec ? DS.settingsForSpec(spec) : {}) });
        await repo(LandingPages).insert({ id: a.id, workspaceId: ctx.workspaceId, draftSha: ref.sha, draftSize: ref.size, draftRev: 1, slug: randomSlug(), publishedVersion: null, publishedUrl: null, host: "", settings: JSON.stringify(settings), updatedAt: now() });
        // i18n-ignore：给模型看的说明（module_create 的结果）
        return { id: a.id, rev: 1, ...(spec ? { designSpec: { ...DS.aiSpec(spec), ...(merged?.fonts?.missed.length ? { fontsMissed: merged.fonts.missed } : {}) } } : unavailable ? { designSpec: { unavailable: true, note: "新建时选的设计规范读不到了（可能进了回收站或没有权限），这页没有套用；配色按用户说的或本体里的品牌背景定，可以请用户在编辑器里「套用设计规范」。" } } : {}) };
      });
      // 带着源新建（复制、从企划做成页面）：源里的图片资产登记成这份页面的引用
      if (source.includes("/api/files/")) await syncPageImages(ctx, r.id, source);
      return r;
    } catch (e) {
      // 随机地址撞上了已有的（概率极低）：换一个再建
      if (attempt < 3 && isUniqueViolation(e)) continue;
      throw e;
    }
  }
}

/** 源里缺的字体按级联补上；出错原样（不挡建页） */
async function resolveFontsInSource(ctx: Context, source: string): Promise<string> {
  try {
    const doc = core.parse(source);
    const r = await (await import("../fonts/declare.ts")).resolveMissingOn(ctx, doc);
    return r.changed ? core.serialize(doc) : source;
  } catch {
    return source;
  }
}

// ── 草稿 ───────────────────────────────────────────────────────────────

/** 条件写草稿：修订号还是 baseRev 才写（一条 UPDATE），修订号 +1；0 行 → staleRev(现在的修订号)。返回新修订号 */
export async function writeDraft(ctx: Context, id: string, baseRev: number, source: string): Promise<number> {
  // 页面挂着进入发布的 A/B 测试：测试中的块两版都锁定（这一笔动了它们 → 409 abtest_block_locked；没有测试时只多一次按页面的查询）
  const { liveTestOfPage, assertLockedUntouched } = await import("../abtests/live.ts");
  if (await liveTestOfPage(ctx.workspaceId, id)) {
    const cur = await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, draftSha: true } });
    if (cur?.draftSha) await assertLockedUntouched(ctx, id, await getBlobText(ctx.workspaceId, cur.draftSha), source, await (await import("../forms/service.ts")).userLocale(ctx.userId).catch(() => "zh" as const));
  }
  // 先把内容存进对象存储，再条件更新 sha（修订号语义不变；没写成的内容由保留期回收）
  const ref = await putBlob(ctx.workspaceId, source);
  const r = await repo(LandingPages)
    .createQueryBuilder()
    .update()
    .set({ draftSha: ref.sha, draftSize: ref.size, draftRev: () => `"draftRev" + 1`, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "draftRev" = :rev`, { id, ws: ctx.workspaceId, rev: baseRev })
    .execute();
  if (!r.affected) {
    const cur = await repo(LandingPages).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    if (!cur) fail(404, "找不到资产，或资产不属于当前工作空间");
    staleRev(cur.draftRev);
  }
  // 引用了哪些组件 / 表单（组件详情的「被哪些落地页使用」）；失败只记日志，草稿已经存好
  await (await import("./components.ts")).recomputeUsage(ctx.workspaceId, id).catch((e) => console.warn("[landing-pages] 重算组件引用失败：" + (e instanceof Error ? e.message : String(e))));
  // 引用了哪些图片资产（module_media；图片的读权限、发布带上的图、资产库「被谁用着」）；失败只记日志，页面检查会报找不到的图
  await syncPageImages(ctx, id, source).catch((e) => console.warn("[landing-pages] 重算图片引用失败：" + (e instanceof Error ? e.message : String(e))));
  return baseRev + 1;
}

/**
 * 编辑器保存（PUT /draft）：外链图片先存进媒体库并改写地址，再 normalize + 结构校验，条件写入，记一条 source "user" 的修订。
 * 存下的源和交来的不同（补了 id、改了图片地址）时把存下的源带回去，编辑器整份换上。
 */
export async function saveDraft(ctx: Context, id: string, baseRev: number, raw: unknown, ui: Locale): Promise<{ rev: number; source?: string }> {
  const { row } = await loadPage(ctx, id, "edit");
  // 期间只有 SEO 与分享设置的改动（发布页、AI 写、别的标签页）：草稿内容没变，接着在新修订号上存，不算冲突
  if (row.draftRev !== baseRev) {
    if (!(await settingsOnlySince(ctx, row.id, baseRev, row.draftRev))) staleRev(row.draftRev);
    baseRev = row.draftRev;
  }
  let source = checkedSource(raw);
  const { localizeSource } = await import("./media.ts");
  source = (await localizeSource(ctx, row.id, source, row.draft)).source;
  const rev = await writeDraft(ctx, row.id, baseRev, source);
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, msg("编辑器里的修改")), source: "user", snapshot: row.draft });
  return { rev, ...(source !== raw ? { source } : {}) };
}

/**
 * 改设置（PUT /settings）。转化目标、预览帧直接改（条件更新整格，不动修订号）；SEO 与分享是草稿的一部分：修订号 +1、记一条 user 修订
 * （编辑器以外的入口没有 baseRev：用现在的修订号，被别处抢先时重读再试一次）。
 */
/** 修订号 from 之后到 to 的每一笔都是 SEO 与分享设置或代码标签的改动（修订快照是设置 / 代码快照）；有缺的（被淘汰了）或改过草稿的返回 false */
async function settingsOnlySince(ctx: Context, id: string, from: number, to: number): Promise<boolean> {
  if (to <= from || to - from > 20) return false;
  const { revisionsAfter, revisionSnapshot } = await import("../modules/revisions.ts");
  const { SETTINGS_SNAPSHOT } = await import("./seo.ts");
  const revs = (await revisionsAfter(ctx.workspaceId, id, from)).filter((r) => r.rev <= to);
  if (revs.length !== to - from) return false;
  const { CODE_SNAPSHOT } = await import("./code.ts");
  for (const r of revs) {
    const snap = await revisionSnapshot(r).catch(() => "");
    if (!snap.startsWith(SETTINGS_SNAPSHOT) && !snap.startsWith(CODE_SNAPSHOT)) return false;
  }
  return true;
}

export async function updateSettings(ctx: Context, id: string, patch: Partial<Omit<LandingPageSettings, "seo">> & { seo?: SeoPatch }, ui: Locale = "zh"): Promise<void> {
  const { row } = await loadPage(ctx, id, "edit");
  const { seo, ...rest } = patch;
  const plain = Object.fromEntries(Object.entries(rest).filter(([k]) => k === "goal" || k === "previewFrames" || k === "analysisGoal"));
  if (Object.keys(plain).length) {
    const { casSettings } = await import("./seo.ts");
    await casSettings(ctx, row.id, (cur) => ({ ...cur, ...plain }));
  }
  if (seo) {
    const label = translate(ui, msg("修改了 SEO 与分享设置"));
    for (let attempt = 0; ; attempt++) {
      const cur = await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
      try {
        await writeSeoChange(ctx, row.id, cur!.draftRev, { seo }, { label, source: "user" });
        break;
      } catch (e) {
        if (attempt < 2 && (e as { code?: string })?.code === "stale_rev") continue;
        throw e;
      }
    }
  }
}

// ── 页面检查 ───────────────────────────────────────────────────────────

/** 草稿的页面检查：core 的校验条目 + Kumi 的图片检查；阻止项按规则去重（说明按界面语言） */
export async function checkPage(ctx: Context, id: string, ui: Locale): Promise<LandingPageCheck> {
  const { asset, row } = await loadPage(ctx, id);
  const c = await compileFor(ctx, row.draft);
  const seo = seoIssues(settingsOf(row).seo);
  // 导入时没还原的地方（非阻止，页面检查里列出；区块删掉了的不再列）
  const imported = (await import("./import.ts")).importIssues(settingsOf(row).import, row.draft);
  const out = checkOf(row.draftRev, [...c.issues, ...pageIssues(row.draft, await mediaShasOf(ctx.workspaceId, row.id)), ...seo, ...imported], ui);
  if (seo.length) out.suggestedTitle = firstHeading(row.draft) || asset.name.slice(0, 80);
  return out;
}

/** SEO 与分享的阻止项：页面标题没填（其余缺项只是提醒，在「SEO 与分享」里看） */
export const seoIssues = (seo: Pick<LandingPageSeo, "title">): LandingPageIssue[] => (seo.title.trim() ? [] : [{ rule: "SEO_TITLE_MISSING", blocking: true, severity: "error" }]);

// ── 版本 ───────────────────────────────────────────────────────────────

export const issuesOf = (v: Pick<LandingPageVersionRow, "issues">): LandingPageIssue[] => {
  try {
    const x = JSON.parse(v.issues || "[]");
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
};

/** 把一份源存成新版本（服务端编译成品）；返回版本行。并发时版本号撞上就再取一次 */
export async function createVersion(ctx: Context, row: Pick<LandingPageRow, "id" | "settings">, source: string, note: string | null, pre?: CompiledSource): Promise<LandingPageVersionRow> {
  const c = pre ?? (await compileFor(ctx, source));
  await syncPageImages(ctx, row.id, source);
  // SEO 与分享随版本走：快照进版本行；网站图标生成 32 / 180 两档（和最近一版同一张原图时沿用那一版的）
  const snap = await snapshotFor(ctx, row);
  const icons = await versionIcons(ctx, row.id, snap.favicon);
  const issues = [...c.issues, ...pageIssues(source, await mediaShasOf(ctx.workspaceId, row.id)), ...seoIssues(snap.seo)];
  const src = await putBlob(ctx.workspaceId, source);
  const snapRef = await putBlob(ctx.workspaceId, JSON.stringify(snap));
  const out = c.document ? await putBlob(ctx.workspaceId, c.document) : null;
  // 区块清单（区块名、选择器、对应企划段落）进对象存储（blocks.ts）
  const { blockListOf, storeBlockList } = await import("./blocks.ts");
  const blocksSha = await storeBlockList(ctx.workspaceId, blockListOf(c.blocks, settingsOf(row).plan?.sections ?? []));
  for (let attempt = 0; ; attempt++) {
    const last = await repo(LandingPageVersions).findOne({ where: { pageId: row.id }, select: { pageId: true, version: true }, order: { version: "DESC" } });
    const v: LandingPageVersionRow = {
      pageId: row.id,
      version: (last?.version ?? 0) + 1,
      workspaceId: ctx.workspaceId,
      sourceSha: src.sha,
      sourceSize: src.size,
      compiledSha: out?.sha ?? null,
      compiledSize: out?.size ?? null,
      compilerVersion: COMPILER_VERSION,
      issues: JSON.stringify(issues),
      trackKeys: JSON.stringify(await trackKeysOf(ctx.workspaceId, source)),
      settingsSha: snapRef.sha,
      settingsSize: snapRef.size,
      icon32Sha: icons?.s32 ?? null,
      icon180Sha: icons?.s180 ?? null,
      noIndex: snap.seo.noIndex ? 1 : 0,
      blocksSha,
      note: note?.trim().slice(0, 500) || null,
      createdBy: ctx.userId,
      createdAt: now(),
      published: 0,
    };
    try {
      await repo(LandingPageVersions).insert(v);
    } catch (e) {
      if (attempt < 3 && isUniqueViolation(e)) continue;
      throw e;
    }
    await pruneVersions(ctx.workspaceId, row.id);
    return v;
  }
}

/** 这一版的网站图标两档：最近一版用的是同一张原图时沿用，否则生成 */
async function versionIcons(ctx: Context, pageId: string, favicon: string | null): Promise<{ s32: string; s180: string } | null> {
  if (!favicon) return null;
  const last = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId }, select: { pageId: true, version: true, workspaceId: true, settingsSha: true, icon32Sha: true, icon180Sha: true }, order: { version: "DESC" } });
  if (last?.icon32Sha && last.icon180Sha && (await versionSnapshot(last))?.favicon === favicon) return { s32: last.icon32Sha, s180: last.icon180Sha };
  return faviconIcons(ctx, favicon);
}

/** 信标收的 key（这一版的白名单）：埋点名（data-pt-track）与页面里 Kumi 表单的公开码；各最多 200 个 */
export async function trackKeysOf(workspaceId: string, source: string): Promise<{ click: string[]; submit: string[] }> {
  const doc = core.parse(source);
  const click = [...new Set(Array.from(doc.querySelectorAll("[data-pt-track]")).map((e) => trackName(e.getAttribute("data-pt-track")).slice(0, 128)).filter(Boolean))].slice(0, 200);
  const { referencesIn } = await import("./components.ts");
  const forms = referencesIn(source).forms.slice(0, 200);
  const rows = forms.length ? await repo(Forms).find({ where: { workspaceId, id: In(forms) }, select: { id: true, code: true, publishedVersion: true } }) : [];
  return { click, submit: rows.filter((r) => r.publishedVersion && /^[a-z0-9]{10}$/.test(r.code)).map((r) => r.code) };
}

/** 只留最近 VERSIONS_KEPT 个版本；发布过的不淘汰 */
async function pruneVersions(workspaceId: string, pageId: string): Promise<void> {
  const keep = await repo(LandingPageVersions).find({ where: { workspaceId, pageId }, select: { pageId: true, version: true }, order: { version: "DESC" }, skip: VERSIONS_KEPT - 1, take: 1 });
  if (keep.length) await repo(LandingPageVersions).delete({ workspaceId, pageId, published: 0, version: LessThan(keep[0]!.version) });
}

/** 存为版本（POST /versions） */
export async function saveVersion(ctx: Context, id: string, note: string | null): Promise<LandingPageVersionInfo> {
  const { row } = await loadPage(ctx, id, "edit");
  const v = await createVersion(ctx, row, row.draft, note);
  return (await versionInfos(ctx, row, [v]))[0]!;
}

async function versionInfos(ctx: Context, row: LandingPageRow, versions: LandingPageVersionRow[]): Promise<LandingPageVersionInfo[]> {
  const ids = [...new Set(versions.map((v) => v.createdBy).filter(Boolean))];
  const names = new Map(ids.length ? (await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return versions.map((v) => ({
    version: v.version,
    note: v.note,
    createdBy: names.get(v.createdBy) ?? "",
    createdAt: v.createdAt,
    published: !!v.published,
    live: row.publishedVersion === v.version,
    compilerVersion: v.compilerVersion,
    blocking: blockingRules(issuesOf(v)),
  }));
}

export async function listVersions(ctx: Context, id: string): Promise<LandingPageVersionInfo[]> {
  const { row } = await loadPage(ctx, id);
  const versions = await repo(LandingPageVersions).find({ where: { workspaceId: ctx.workspaceId, pageId: row.id }, order: { version: "DESC" } });
  return versionInfos(ctx, row, versions);
}

export async function versionRow(ctx: Context, row: LandingPageRow, version: number): Promise<LandingPageVersionRow> {
  const v = Number.isInteger(version) && version > 0 ? await repo(LandingPageVersions).findOneBy({ workspaceId: ctx.workspaceId, pageId: row.id, version }) : null;
  if (!v) fail(404, "找不到第 {version} 版", { version: String(version).slice(0, 20) });
  return v!;
}

/** 某一版的源（编辑器数据层按区块比对「画布上改过哪几块」用；与成品同一读权限） */
export async function versionSourceOf(ctx: Context, id: string, version: number): Promise<{ source: string }> {
  const { row } = await loadPage(ctx, id);
  return { source: await versionSource(await versionRow(ctx, row, version)) };
}

/**
 * 某一版的成品（预览用）：版本里存下的成品原样给，读的时候从不重编（重编会把组件的新内容、读的人的可见性带进已发布的版本）；
 * 只有「存为版本」与发布（按操作人）会编出新成品。没有成品时 409
 */
export async function versionHtml(ctx: Context, id: string, version: number): Promise<{ html: string }> {
  const { row } = await loadPage(ctx, id);
  const v = await versionRow(ctx, row, version);
  const html = await versionCompiled(v);
  if (!html) fail(409, "这一版没能生成成品，请在编辑器里检查页面结构", undefined, { code: "lp_not_compiled" });
  return { html: html! };
}

/** 回到某一版：把它的源换回草稿（条件写、记一条 user 修订） */
export async function restoreVersion(ctx: Context, id: string, version: number, ui: Locale): Promise<{ rev: number }> {
  const { row } = await loadPage(ctx, id, "edit");
  const v = await versionRow(ctx, row, version);
  const rev = await writeDraft(ctx, row.id, row.draftRev, await versionSource(v));
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, msg("回到第 {version} 版"), { version }), source: "user", snapshot: row.draft });
  return { rev };
}
