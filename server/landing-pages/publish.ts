/**
 * 落地页发布（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」）：
 *
 * - 发哪一版：给了 version 就发那一版；没给就把草稿存成新版本再发（草稿和最新版本的源相同时直接用那一版，不重复存）。
 * - 阻止项（core 的 PUBLISH_BLOCKING_RULES + 找不到的图片 + 拼不出成品）不清不能发：409 lp_publish_blocked（details.blocking）。
 * - 托管：平台配齐且工作空间开了应用发布 → publishStaticSite 发到边缘（脚本名 lp-<slug>，index.html + img/* + fonts/*）；否则 Kumi 托管 GET /s/<slug>/。
 * - 字体：上传 / 字体库字体在发布时子集化（server/fonts/publish.ts），结果记在版本行，产物带 fonts/<子集>.woff2。
 *   上一次发到边缘、这次换了地址或改用 Kumi 托管时，旧的边缘站点写墓碑下线（失败只记日志，新地址已经生效）。
 * - 改地址：没发布过只改 slug；已发布的把线上那一版发到新地址、旧地址下线。
 * - 下线（unpublish）：边缘写墓碑（不看工作空间开关），Kumi 托管的立即 404。彻底删除资产前也走这一步（server/assets/hooks.ts）。
 * - 发布 / 下线后更新本体里的「落地页」对象（失败只记日志）。
 * - 代码标签（code.ts）：边缘产物在部署时注入；改了代码时 redeployLive 用已发布的那一版重新部署（不出新版本）。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages, LandingPageVersions, type LandingPageRow, type LandingPageVersionRow } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { log } from "../log";
import { type Locale } from "../../shared/i18n/index.ts";
import { edgeScriptName, kumiHostedUrl, SLUG_RE } from "../../shared/landing-pages/source.ts";
import type { LandingPageHost } from "../../shared/landing-pages/api.ts";
import { blockerText, COMPILER_VERSION, compileFor, compilePage } from "./compile.ts";
import { createVersion, issuesOf, loadPage, versionCompiled, versionRow, versionSource } from "./service.ts";
import { snapshotFor, versionSnapshot } from "./seo.ts";
import { snapshotKey } from "../../shared/landing-pages/seo.ts";

export type PublishResult = { version: number; url: string; host: LandingPageHost };

/** 上一次的部署下线：边缘写墓碑；Kumi 托管的不用做什么（按现在的 slug / 状态出页面） */
async function takeDown(prev: { host: string; slug: string }): Promise<void> {
  if (prev.host !== "edge") return;
  const { platformPublishConfig } = await import("../engine/cloudflare-platform.ts");
  const cfg = platformPublishConfig();
  // 平台关了应用发布：边缘副本下不了线。不能当作已下线继续（彻底删除 / 回收会留下没人管的线上页面），报错让调用方决定
  if (!cfg) fail(503, "平台已关闭应用发布，暂时没法下线发布在外的落地页，请联系平台管理员", undefined, { code: "lp_takedown_unavailable" });
  const { unpublishScript } = await import("../engine/cloudflare-publish.ts");
  await unpublishScript(cfg, edgeScriptName(prev.slug));
}

const blocked = (rules: string[], ui: Locale): never =>
  fail(409, "还有 {count} 项要先处理才能发布：{items}", { count: rules.length, items: rules.map((r) => blockerText(ui, r)).join("；") }, { code: "lp_publish_blocked", details: { blocking: rules.map((rule) => ({ rule, text: blockerText(ui, rule) })) } });

/** 把一版发到 slug 对应的地址（按现在的托管选择），返回地址与托管方式；不改库 */
async function deploy(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, slug: string, ui: Locale): Promise<{ url: string; host: LandingPageHost }> {
  const { publishSettingsFor, publishStaticSite, publishedUrl } = await import("../engine/cloudflare-publish.ts");
  const cfg = await publishSettingsFor(ctx);
  // 发布这一版存下的成品与 SEO 快照（重新编译只发生在存版本时：发布草稿会先存一个新版本）；对外地址先算好（og:image 绝对地址、canonical 要用）
  const pageUrl = cfg ? publishedUrl(cfg, edgeScriptName(slug)) : kumiHostedUrl(publicBaseUrl(), slug);
  const seo = { snapshot: await versionSnapshot(v), pageUrl, icon32Sha: v.icon32Sha ?? null, icon180Sha: v.icon180Sha ?? null };
  const source = await versionSource(v);
  // 字体：这一版没算过就子集化一次并记在版本行（server/fonts/publish.ts）；托管页出页、回滚、重新发布都用记下的
  const { fontsForVersion } = await import("../fonts/publish.ts");
  const { mediaShasOf } = await import("./compile.ts");
  const fonts = await fontsForVersion(ctx.workspaceId, v, source, await mediaShasOf(ctx.workspaceId, row.id));
  // 代码标签（文件夹继承 + 页面自己的，code.ts）：边缘产物里注入；Kumi 托管的在出页时注入（hosting.ts），这里不用
  const code = cfg ? (await (await import("./code.ts")).effectiveCodeFor(ctx.workspaceId, row)).parts : null;
  const page = await compilePage(source, row.id, { document: (await versionCompiled(v)) ?? "", issues: issuesOf(v), seo, fonts, code });
  if (page.blocking.length) blocked(page.blocking, ui);
  if (cfg) {
    const r = await publishStaticSite(cfg, edgeScriptName(slug), page.files, { spa: false });
    return { url: r.url ?? pageUrl, host: "edge" };
  }
  return { url: pageUrl, host: "kumi" };
}

/**
 * 代码标签改了（code.ts）：发布在边缘的页面用已发布的那一版重新部署（不出新版本、不改线上版本号、草稿不会被顺手推上线）。
 * 平台或工作空间关了应用发布时报错（不悄悄改成 Kumi 托管）。部署期间页面被重新发布 / 改了地址 / 下线：按最新的状态再部署一次（不把旧版本盖回去）。
 */
export async function redeployLive(ctx: Context, pageId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: ctx.workspaceId });
    if (!row?.publishedVersion || row.host !== "edge") return;
    const { publishSettingsFor, publishStaticSite, publishedUrl } = await import("../engine/cloudflare-publish.ts");
    const cfg = await publishSettingsFor(ctx);
    if (!cfg) fail(503, "工作空间的应用发布已关闭，发布在外的页面暂时没法更新代码", undefined, { code: "lp_redeploy_unavailable" });
    const v = await repo(LandingPageVersions).findOneBy({ pageId: row.id, version: row.publishedVersion });
    if (!v) fail(404, "找不到线上的那一版");
    const pageUrl = publishedUrl(cfg!, edgeScriptName(row.slug));
    const seo = { snapshot: await versionSnapshot(v!), pageUrl, icon32Sha: v!.icon32Sha ?? null, icon180Sha: v!.icon180Sha ?? null };
    const source = await versionSource(v!);
    const { fontsForVersion } = await import("../fonts/publish.ts");
    const { mediaShasOf } = await import("./compile.ts");
    const fonts = await fontsForVersion(ctx.workspaceId, v!, source, await mediaShasOf(ctx.workspaceId, row.id));
    const code = (await (await import("./code.ts")).effectiveCodeFor(ctx.workspaceId, row)).parts;
    const page = await compilePage(source, row.id, { document: (await versionCompiled(v!)) ?? "", issues: issuesOf(v!), seo, fonts, code });
    if (!page.html) fail(409, "线上的那一版没有成品，没法重新部署");
    await publishStaticSite(cfg!, edgeScriptName(row.slug), page.files, { spa: false });
    const after = await repo(LandingPages).findOne({ where: { id: row.id }, select: { id: true, publishedVersion: true, slug: true, host: true } });
    if (after && after.publishedVersion === row.publishedVersion && after.slug === row.slug && after.host === row.host) return;
    // 期间改了地址 / 下线 / 换了托管：刚传上去的旧地址站点不能留着（写墓碑），再按最新状态来一遍
    if (!after || after.slug !== row.slug || !after.publishedVersion || after.host !== "edge") await takeDown({ host: "edge", slug: row.slug }).catch((e) => log.warn("[landing-pages] 重新部署期间地址变了，旧地址没能下线", { err: e instanceof Error ? e.message : String(e) }));
  }
}

/** 记下新的线上版本：只在线上版本还是读到的那个时写（并发发布时后到的 409 stale_rev） */
async function markPublished(ctx: Context, row: LandingPageRow, patch: Partial<LandingPageRow>): Promise<void> {
  const qb = repo(LandingPages).createQueryBuilder().update().set({ ...patch, updatedAt: now() }).where(`id = :id AND "workspaceId" = :ws`, { id: row.id, ws: ctx.workspaceId });
  if (row.publishedVersion == null) qb.andWhere(`"publishedVersion" IS NULL`);
  else qb.andWhere(`"publishedVersion" = :pv`, { pv: row.publishedVersion });
  if (!(await qb.execute()).affected) {
    const { staleRev } = await import("../modules/adapter.ts");
    const cur = await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    log.warn("[landing-pages] 已经部署出去，但记录线上版本时被别的发布抢先了（线上以最后一次部署为准）", { pageId: row.id, patch: { publishedVersion: patch.publishedVersion, host: patch.host } });
    staleRev(cur?.draftRev ?? row.draftRev);
  }
}

async function afterChange(ctx: Context, pageId: string, ui: Locale): Promise<void> {
  try {
    const { onPagePublished } = await import("./ontology.ts");
    await onPagePublished(ctx, pageId, ui);
  } catch (e) {
    log.warn("[landing-pages] 更新本体里的落地页失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 发布：给了 version 发那一版，否则草稿（和最新版本的源相同时复用那一版） */
export async function publishPage(ctx: Context, id: string, o: { version?: number; note?: string }, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  let v: LandingPageVersionRow;
  if (o.version !== undefined) v = await versionRow(ctx, row, o.version);
  else {
    const latest = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId: row.id }, order: { version: "DESC" } });
    // 源没变、展开出来的成品也没变（引用的组件、表单没改过）、SEO 与分享也没变时复用最新版本，否则存一个新版本
    const c = await compileFor(ctx, row.draft);
    // 内容按 sha 存：比 sha 就是比内容
    const compiledSha = c.document ? createHash("sha256").update(c.document).digest("hex") : null;
    const latestSnap = latest ? await versionSnapshot(latest) : null;
    const sameSeo = !!latestSnap && snapshotKey(latestSnap) === snapshotKey(await snapshotFor(ctx, row));
    v = latest && latest.sourceSha === row.draftSha && latest.compiledSha === compiledSha && latest.compilerVersion === COMPILER_VERSION && sameSeo ? latest : await createVersion(ctx, row, row.draft, o.note ?? null, c);
  }
  const prev = { host: row.publishedVersion ? row.host : "", slug: row.slug };
  const d = await deploy(ctx, row, v, row.slug, ui);
  await markPublished(ctx, row, { publishedVersion: v.version, publishedUrl: d.url, host: d.host });
  await repo(LandingPageVersions).update({ pageId: row.id, version: v.version }, { published: 1 });
  if (prev.host === "edge" && d.host !== "edge") await takeDown(prev).catch((e) => log.warn("[landing-pages] 旧的边缘站点没能下线", { err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await (await import("./components.ts")).recomputeUsage(ctx.workspaceId, row.id).catch(() => undefined);
  await afterChange(ctx, row.id, ui);
  return { version: v.version, url: d.url, host: d.host };
}

/** 下线 */
export async function unpublishPage(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadPage(ctx, id, "edit");
  if (!row.publishedVersion) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  await takeDown({ host: row.host, slug: row.slug });
  await markPublished(ctx, row, { publishedVersion: null, publishedUrl: null });
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
}

/** 恢复上线（Agent 的 resume）：重新发布最近一次发布过的版本 */
export async function republishLast(ctx: Context, id: string, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  const last = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId: row.id, published: 1 }, select: { pageId: true, version: true }, order: { version: "DESC" } });
  if (!last) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  return publishPage(ctx, id, { version: last!.version }, ui);
}

/** 改地址：没发布过只改 slug；已发布的把线上那一版发到新地址、旧地址下线 */
export async function changeAddress(ctx: Context, id: string, slug: string, ui: Locale): Promise<void> {
  const next = String(slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(next)) fail(400, "地址只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾", undefined, { code: "invalid_slug" });
  const { row } = await loadPage(ctx, id, "edit");
  if (row.slug === next) return;
  if (await repo(LandingPages).exists({ where: { slug: next } })) fail(409, "这个地址已经被占用了，换一个试试", undefined, { code: "slug_taken" });
  if (!row.publishedVersion) {
    await setSlug(ctx, row, next, {});
    return;
  }
  const v = await versionRow(ctx, row, row.publishedVersion);
  const d = await deploy(ctx, row, v, next, ui);
  await setSlug(ctx, row, next, { publishedUrl: d.url, host: d.host });
  await takeDown({ host: row.host, slug: row.slug }).catch((e) => log.warn("[landing-pages] 旧地址没能下线", { err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
}

async function setSlug(ctx: Context, row: LandingPageRow, slug: string, patch: Partial<LandingPageRow>): Promise<void> {
  const { isUniqueViolation } = await import("../db/data-source.ts");
  try {
    await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { ...patch, slug, updatedAt: now() });
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "这个地址已经被占用了，换一个试试", undefined, { code: "slug_taken" });
    throw e;
  }
}

/** 进回收站 = 下线：边缘写墓碑（失败就不进回收站）、清掉线上版本；从回收站恢复后保持未发布 */
export async function takeDownForTrash(ctx: Context, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: ctx.workspaceId });
  if (!row?.publishedVersion) return;
  await takeDown({ host: row.host, slug: row.slug });
  await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { publishedVersion: null, publishedUrl: null, updatedAt: now() });
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  try {
    const { writePageObject } = await import("./ontology.ts");
    await writePageObject(ctx.workspaceId, row.id);
  } catch (e) {
    log.warn("[landing-pages] 更新本体里的落地页失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 彻底删除前：已发布到边缘的先下线（失败就不删，免得留下没人管的线上页面） */
export async function takeDownForPurge(workspaceId: string, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId });
  if (!row?.publishedVersion) return;
  await takeDown({ host: row.host, slug: row.slug });
}
