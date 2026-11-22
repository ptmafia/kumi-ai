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
 * - 客户自定义域名（设计 2026-11-22-domains.md §3.3、§3.6；计划 Task 5）：发布 / 改地址带 { domainId, path }。
 *   - 发到域名：只要求平台配齐自定义域名（不看工作空间的应用发布开关），页面照样是 lp-<slug> 脚本，对外地址 = fullUrl(host, path, domainEdge())（生产 https://<host><path>/，本地云跟本地边缘的协议与端口；canonical / og:url 用它）；
 *     域名绑了档案就在 <head> 最前面注入档案的 Ptengine 追踪代码（代码标签里已有同一个 sid 的不注入；档案要重新连接时照样注入）。
 *   - 权限：对页面 edit、对域名至少 view；域名必须已连接（active，未进回收站）；路径非法 / 保留首段 400 lp_path_invalid，被在线页面占用 409 lp_path_taken
 *     （下线的页面只是记着地址：别人要用时让出）；每个域名最多 500 个在线页面。
 *   - 写库：同一事务里改 landing_pages（domainId / path / publishedUrl …）并让涉及的域名 routesRev + 1（server/domains/routes.ts），提交后 syncDomainRoutes；
 *     路径表写入暂时不成（KV 限流 / 不通）会排 domain_sync 稍后写好，发布照样成功，结果里 routes = "queued"（界面说「稍后生效」）。
 *   - 旧地址：原来在 /s/ 的 301 到客户地址（hosting.ts）；原来在别的域名 / 路径的旧路由删掉；回到 Kumi 默认地址时删路由。
 *   - 下线保留地址（恢复上线回到原地址）；进回收站、彻底删除清掉地址。不传地址的发布照现在的绑定发；不在域名上的页面与原来逐字节一致。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages, LandingPageVersions, type LandingPageRow, type LandingPageVersionRow } from "../db/entities.ts";
import { fail, now, transaction, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { log } from "../log";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { edgeScriptName, kumiHostedUrl, SLUG_RE } from "../../shared/landing-pages/source.ts";
import type { LandingPageHost } from "../../shared/landing-pages/api.ts";
import { blockerText, COMPILER_VERSION, compileFor, compilePage } from "./compile.ts";
import { createVersion, issuesOf, loadPage, versionCompiled, versionRow, versionSource } from "./service.ts";
import { snapshotFor, versionSnapshot } from "./seo.ts";
import { snapshotKey } from "../../shared/landing-pages/seo.ts";
import { fullUrl, normalizePath, validatePath, type PathError } from "../../shared/domains/path.ts";
import { domainEdge } from "../engine/cloudflare-platform.ts";
import { DOMAIN_MAX_PAGES } from "../../shared/domains/api.ts";
import type { CodeParts } from "../../shared/landing-pages/code.ts";
import type { TrackingState } from "./code.ts";

/**
 * 发到客户域名时多几项：domain（域名与规范化后的路径）、routes（路径表：synced 已生效 / queued 稍后由后台写好 / skipped 没写）、
 * routesRetryAt（queued 时的重试时间）、tracking（追踪代码：injected 注入了 / code_tag 代码标签里已有 / none 域名没绑档案）。不发到域名时只有前三项（与原来一致）。
 */
export type PublishResult = {
  version: number;
  url: string;
  host: LandingPageHost;
  domain?: { id: string; host: string; path: string };
  routes?: "synced" | "queued" | "skipped";
  routesRetryAt?: number;
  tracking?: TrackingState;
  /** 页面已经在这个域名的这个路径上、域名暂时「需要处理」时照样放行发布，带上状态与原因码（访客暂时可能打不开） */
  domainStatus?: { status: "attention"; code: string | null };
};

/** 发布 / 改地址的目标：domainId 是字符串 = 发到这个客户域名的 path（不给 path：同一个域名沿用原路径，否则根路径）；null = 回到 Kumi 默认地址；不给 = 照现在的绑定 */
export type AddressTarget = { domainId?: string | null; path?: string };

/**
 * 页面在客户域名上的位置（发布前算好、校验过）。sameAddress：就是页面现在记着的域名与路径（已发布发新版本、改 slug、下线页恢复上线回原址）；
 * attention：域名「需要处理」时的原因码（只有 sameAddress 才放行，见 domainAllows）。
 */
type Placement = { domainId: string; host: string; path: string; profileAssetId: string | null; sameAddress: boolean; attention: { code: string | null } | null };

/**
 * 域名的状态能不能发布：已连接可以；「需要处理」只在原址重发时可以（被封禁 HOSTNAME_BLOCKED 除外）；
 * 等待 DNS / 证书签发中 / 已过期一律不行（回收站由 loadDomain / 事务内复查挡）。
 */
const domainAllows = (d: { status: string; lastCheckCode: string | null }, sameAddress: boolean): boolean =>
  d.status === "active" || (sameAddress && d.status === "attention" && d.lastCheckCode !== "HOSTNAME_BLOCKED");

const domainNotReady = async (d: { id: string; host: string; status: string; lastCheckCode: string | null }): Promise<never> => {
  const { hostToUnicode } = await import("../../shared/domains/host.ts");
  const extra = { code: "lp_domain_not_ready", details: { status: d.status, code: d.lastCheckCode, domainId: d.id } };
  // 「需要处理」（含被封禁）与「还没连上 / 已过期」分开说
  if (d.status === "attention") return fail(409, "域名 {host} 现在需要处理，处理好之后才能把页面发布到这里", { host: hostToUnicode(d.host) }, extra);
  return fail(409, "域名 {host} 还没有连上，连上之后才能把页面发布到这个域名", { host: hostToUnicode(d.host) }, extra);
};

const PATH_ERROR_TEXT: Record<PathError, string> = {
  invalid: msg("路径只能用字母、数字、连字符、下划线和 /"),
  reserved: msg("这个路径是保留的，换一个（不能以 __kumi 或 .well-known 开头）"),
  too_long: msg("路径太长了（最多 255 个字符）"),
};

/** 平台配齐了自定义域名时的发布配置（页面照样是 lp-<slug> 脚本）；没配齐 409 */
async function domainPublishConfig() {
  const { platformDomainsConfig } = await import("../engine/cloudflare-platform.ts");
  const cfg = platformDomainsConfig();
  if (!cfg) fail(409, "这个 Kumi 还没有开通自定义域名", undefined, { code: "domains_unavailable" });
  return cfg!.publish;
}

/**
 * 算出这次要发到哪：给了 domainId 用它，没给照现在的绑定；null / 没绑定 → 不在域名上。
 * 校验：平台配齐、对域名至少 view（看不到 404）、路径合法、域名状态（domainAllows：新地址要已连接，原址重发时「需要处理」也放行）。
 */
export async function placementFor(ctx: Context, row: LandingPageRow, target: AddressTarget): Promise<Placement | null> {
  const id = target.domainId === undefined ? (row.domainId ?? null) : target.domainId;
  if (!id) return null;
  await domainPublishConfig();
  const { loadDomain } = await import("../domains/service.ts");
  const { row: d } = await loadDomain(ctx, id, "view");
  const path = normalizePath(target.path ?? (id === row.domainId && row.path ? row.path : "/"));
  const bad = validatePath(path);
  if (bad) fail(400, PATH_ERROR_TEXT[bad], undefined, { code: "lp_path_invalid", details: { reason: bad } });
  // 原址：页面现在记着的域名与路径，且页面在线或发布过（从没发布过的草稿记着的地址不算原址）
  const sameAddress = id === row.domainId && path === row.path && (!!row.publishedVersion || (await repo(LandingPageVersions).exists({ where: { pageId: row.id, published: 1 } })));
  if (!domainAllows(d, sameAddress)) await domainNotReady(d);
  return { domainId: d.id, host: d.host, path, profileAssetId: d.profileAssetId, sameAddress, attention: d.status === "attention" ? { code: d.lastCheckCode } : null };
}

/** 确认卡（module_publish 预览）用：同发布前的校验（域名状态、域名权限、路径、占用），不满足时给出就地文案，不抛；target 同 publishPage（不给 = 照现在的绑定） */
export async function previewPlacement(ctx: Context, row: LandingPageRow, ui: Locale, target: AddressTarget = {}): Promise<{ place: Placement | null; blocking: string | null }> {
  const { ApiError } = await import("../store");
  try {
    const place = await placementFor(ctx, row, target);
    if (place) await checkPlacement(row, place);
    return { place, blocking: null };
  } catch (e) {
    if (e instanceof ApiError) return { place: null, blocking: e.localized(ui) };
    throw e;
  }
}

/**
 * 路径占用与上限（部署之前先查，免得发出去才发现）：被别的在线页面占着 409 lp_path_taken；被下线的页面记着 → 返回它（写库时让出）。
 * 写库时还有唯一索引 (domainId, path) 兜底（并发时后到的 409）。
 */
async function checkPlacement(row: LandingPageRow, place: Placement): Promise<string | null> {
  const holder = await repo(LandingPages).findOne({ where: { domainId: place.domainId, path: place.path }, select: { id: true, publishedVersion: true } });
  if (holder && holder.id !== row.id && holder.publishedVersion) pathTaken(place);
  const already = row.publishedVersion && row.domainId === place.domainId;
  if (!already) {
    const { IsNull, Not } = await import("typeorm");
    const n = await repo(LandingPages).count({ where: { domainId: place.domainId, publishedVersion: Not(IsNull()) } });
    if (n >= DOMAIN_MAX_PAGES) fail(409, "这个域名下已经有 {n} 个在线页面，到上限了：先下线不用的页面", { n: DOMAIN_MAX_PAGES }, { code: "lp_domain_full", details: { limit: DOMAIN_MAX_PAGES } });
  }
  return holder && holder.id !== row.id ? holder.id : null;
}

const pathTaken = (place: Pick<Placement, "host" | "path">): never =>
  fail(409, "{url} 已经有别的页面在用了，换一个路径", { url: fullUrl(place.host, place.path, domainEdge()) }, { code: "lp_path_taken", details: { path: place.path } });

/**
 * 写页面行并让涉及的域名 routesRev + 1（同一事务），提交后同步路径表。
 * cas：按线上版本条件写（发布、改地址用 markPublished）；release：让出路径的下线页面（只在它仍未发布时清掉它记着的地址）。
 * 返回新地址所在域名的同步结果（没有就 null）。
 */
async function writeRow(ctx: Context, row: LandingPageRow, patch: Partial<LandingPageRow>, o: { cas?: boolean; release?: string | null; conflict?: "path" | "slug"; place?: Placement | null; /** 发布：同一事务里给这一版记发布时间（提交后同步路径表时 lastmod 读得到；写库失败一起回滚） */ publishVersion?: number } = {}): Promise<{ status: "synced" | "queued" | "skipped"; retryAt?: number } | null> {
  const before = row.publishedVersion ? (row.domainId ?? null) : null;
  const next = { ...row, ...patch };
  const after = next.publishedVersion ? (next.domainId ?? null) : null;
  const touched = [...new Set([before, after].filter((x): x is string => !!x))];
  const { bumpRoutesRev, syncDomainRoutes, queueDomainSync } = await import("../domains/routes.ts");
  const { isUniqueViolation, getDataSource } = await import("../db/data-source.ts");
  /** 事务里读到的域名所绑档案（部署时按 place.profileAssetId 注入的追踪代码可能已经过时） */
  let liveProfile: string | null | undefined;
  try {
    await transaction(async () => {
      // 发到域名：事务里复查域名还在、没进回收站、状态仍能发布（pg 锁住域名行，与状态迁移的条件写串行）
      if (o.place) {
        const { Domains, Assets } = await import("../db/entities.ts");
        const qb = repo(Domains).createQueryBuilder("d").where("d.id = :id AND d.workspaceId = :ws", { id: o.place.domainId, ws: ctx.workspaceId });
        if (getDataSource().options.type !== "better-sqlite3") qb.setLock("pessimistic_write");
        const d = await qb.getOne();
        const asset = d ? await repo(Assets).findOne({ where: { id: d.id, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } }) : null;
        if (!d || !asset || asset.deletedAt) fail(404, "找不到资产，或资产不属于当前工作空间");
        if (!domainAllows(d!, o.place.sameAddress)) await domainNotReady(d!);
        liveProfile = d!.profileAssetId;
      }
      if (o.release)
        await repo(LandingPages).createQueryBuilder().update().set({ domainId: null, path: null }).where(`id = :id AND "workspaceId" = :ws AND "publishedVersion" IS NULL`, { id: o.release, ws: ctx.workspaceId }).execute();
      if (o.cas) await markPublished(ctx, row, patch);
      else await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { ...patch, updatedAt: now() });
      if (o.publishVersion !== undefined) await repo(LandingPageVersions).update({ pageId: row.id, version: o.publishVersion }, { published: 1, publishedAt: now() });
      for (const id of touched) await bumpRoutesRev(id);
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      if (o.conflict === "slug") fail(409, "这个地址已经被占用了，换一个试试", undefined, { code: "slug_taken" });
      const { Domains } = await import("../db/entities.ts");
      const d = next.domainId ? await repo(Domains).findOne({ where: { id: next.domainId }, select: { id: true, host: true } }) : null;
      pathTaken({ host: d?.host ?? "", path: next.path ?? "/" });
    }
    throw e;
  }
  let out: { status: "synced" | "queued" | "skipped"; retryAt?: number } | null = null;
  // 提交后逐个域名同步：一个出错（数据库也好）不影响另一个，改排 domain_sync 稍后整份写
  for (const id of touched) {
    let r: { status: "synced" | "queued" | "skipped"; retryAt?: number };
    try {
      const x = await syncDomainRoutes(id);
      r = x.status === "queued" ? { status: "queued", retryAt: x.retryAt } : { status: x.status };
    } catch (e) {
      log.warn("[landing-pages] 路径表同步出错，改排后台重试", { domainId: id, err: e instanceof Error ? e.message : String(e) });
      await queueDomainSync(id).catch((err) => log.warn("[landing-pages] 排路径表同步失败", { domainId: id, err: err instanceof Error ? err.message : String(err) }));
      r = { status: "queued", retryAt: (await import("../engine/scheduler.ts")).schedulerNow() };
    }
    if (id === after) out = r;
  }
  // 部署之后、写库之前域名换了档案：按现在的档案再部署一次（追踪代码跟上）
  if (o.place && after && liveProfile !== undefined && (liveProfile ?? null) !== (o.place.profileAssetId ?? null))
    await redeployLive({ ...ctx, system: true }, row.id).catch((e) => log.warn("[landing-pages] 域名换了档案，重新部署失败", { pageId: row.id, err: e instanceof Error ? e.message : String(e) }));
  return out;
}

/** 边缘产物（发到客户域名、重新部署共用）：按这一版存下的成品与 SEO 快照、现在的代码标签；headStart 是 <head> 最前面的追踪代码 */
async function edgePage(workspaceId: string, row: LandingPageRow, v: LandingPageVersionRow, pageUrl: string, code: CodeParts, headStart: string | null) {
  const seo = { snapshot: await versionSnapshot(v), pageUrl, icon32Sha: v.icon32Sha ?? null, icon180Sha: v.icon180Sha ?? null };
  const source = await versionSource(v);
  const { fontsForVersion } = await import("../fonts/publish.ts");
  const { mediaShasOf } = await import("./compile.ts");
  const fonts = await fontsForVersion(workspaceId, v, source, await mediaShasOf(workspaceId, row.id));
  return compilePage(source, row.id, { document: (await versionCompiled(v)) ?? "", issues: issuesOf(v), seo, fonts, code, headStart });
}

/** 发到客户域名：lp-<slug> 脚本（不看工作空间开关），对外地址是客户地址，按域名所绑档案注入追踪代码 */
async function deployToDomain(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, slug: string, ui: Locale, place: Placement): Promise<{ url: string; host: LandingPageHost; tracking: TrackingState }> {
  const cfg = await domainPublishConfig();
  const { publishStaticSite } = await import("../engine/cloudflare-publish.ts");
  const C = await import("./code.ts");
  const code = (await C.effectiveCodeFor(ctx.workspaceId, row)).parts;
  const t = await C.trackingFor(ctx.workspaceId, place.profileAssetId, code);
  const pageUrl = fullUrl(place.host, place.path, domainEdge());
  const page = await edgePage(ctx.workspaceId, row, v, pageUrl, code, t.snippet);
  if (page.blocking.length) blocked(page.blocking, ui);
  await publishStaticSite(cfg, edgeScriptName(slug), page.files, { spa: false });
  return { url: pageUrl, host: "edge", tracking: t.state };
}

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

/** 把一版发到 slug 对应的地址（按现在的托管选择；给了 place 发到客户域名），返回地址与托管方式；不改库 */
async function deploy(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, slug: string, ui: Locale, place: Placement | null = null): Promise<{ url: string; host: LandingPageHost; tracking?: TrackingState }> {
  if (place) return deployToDomain(ctx, row, v, slug, ui, place);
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
    // 发到客户域名的：只要求平台配齐自定义域名；地址与追踪代码按域名（与它所绑的档案）现在的样子
    const { Domains } = await import("../db/entities.ts");
    const dom = row.domainId ? await repo(Domains).findOne({ where: { id: row.domainId, workspaceId: ctx.workspaceId }, select: { id: true, host: true, profileAssetId: true } }) : null;
    // 记着的域名不在了：不能退回应用发布地址部署（canonical / 追踪代码都会错）
    if (row.domainId && !dom) fail(409, "页面所在的客户域名已经不在了，没法重新部署：请把页面换到别的地址", undefined, { code: "lp_domain_missing" });
    const cfg = dom ? (await import("../engine/cloudflare-platform.ts")).platformDomainsConfig()?.publish : await publishSettingsFor(ctx);
    if (!cfg && dom) fail(503, "自定义域名暂时不可用，发布在客户域名上的页面暂时没法更新代码", undefined, { code: "lp_redeploy_unavailable" });
    if (!cfg) fail(503, "工作空间的应用发布已关闭，发布在外的页面暂时没法更新代码", undefined, { code: "lp_redeploy_unavailable" });
    const v = await repo(LandingPageVersions).findOneBy({ pageId: row.id, version: row.publishedVersion });
    if (!v) fail(404, "找不到线上的那一版");
    const pageUrl = dom ? fullUrl(dom.host, row.path ?? "/", domainEdge()) : publishedUrl(cfg!, edgeScriptName(row.slug));
    const C = await import("./code.ts");
    const code = (await C.effectiveCodeFor(ctx.workspaceId, row)).parts;
    const headStart = dom ? (await C.trackingFor(ctx.workspaceId, dom.profileAssetId, code)).snippet : null;
    const page = await edgePage(ctx.workspaceId, row, v!, pageUrl, code, headStart);
    if (!page.html) fail(409, "线上的那一版没有成品，没法重新部署");
    await publishStaticSite(cfg!, edgeScriptName(row.slug), page.files, { spa: false });
    const after = await repo(LandingPages).findOne({ where: { id: row.id }, select: { id: true, publishedVersion: true, slug: true, host: true, domainId: true, path: true } });
    if (after && after.publishedVersion === row.publishedVersion && after.slug === row.slug && after.host === row.host && (after.domainId ?? null) === (row.domainId ?? null) && (after.path ?? null) === (row.path ?? null)) return;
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

/** 发布：给了 version 发那一版，否则草稿（和最新版本的源相同时复用那一版）。domainId / path 见 AddressTarget */
export async function publishPage(ctx: Context, id: string, o: { version?: number; note?: string } & AddressTarget, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  // 地址先校验（不合格时不存新版本、不部署）
  const place = await placementFor(ctx, row, o);
  const release = place ? await checkPlacement(row, place) : null;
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
  const d = await deploy(ctx, row, v, row.slug, ui, place);
  let routes: Awaited<ReturnType<typeof writeRow>> = null;
  // 不在域名上、也不离开域名：与原来完全一样
  if (!place && !row.domainId) {
    await markPublished(ctx, row, { publishedVersion: v.version, publishedUrl: d.url, host: d.host });
    await repo(LandingPageVersions).update({ pageId: row.id, version: v.version }, { published: 1, publishedAt: now() });
  }
  // 涉及客户域名：版本发布时间与页面记录同一事务写（路径表的 lastmod 要读到它；写库失败一起回滚）
  else routes = await writeRow(ctx, row, { publishedVersion: v.version, publishedUrl: d.url, host: d.host, domainId: place?.domainId ?? null, path: place?.path ?? null }, { cas: true, release, place, publishVersion: v.version });
  if (prev.host === "edge" && d.host !== "edge") await takeDown(prev).catch((e) => log.warn("[landing-pages] 旧的边缘站点没能下线", { err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await (await import("./components.ts")).recomputeUsage(ctx.workspaceId, row.id).catch(() => undefined);
  await afterChange(ctx, row.id, ui);
  return { version: v.version, url: d.url, host: d.host, ...placedResult(place, routes, d.tracking) };
}

const placedResult = (place: Placement | null, routes: Awaited<ReturnType<typeof writeRow>>, tracking: TrackingState | undefined): Partial<PublishResult> =>
  place
    ? {
        domain: { id: place.domainId, host: place.host, path: place.path },
        routes: routes?.status ?? "skipped",
        ...(routes?.retryAt ? { routesRetryAt: routes.retryAt } : {}),
        tracking: tracking ?? "none",
        ...(place.attention ? { domainStatus: { status: "attention" as const, code: place.attention.code } } : {}),
      }
    : {};

/** 下线（在客户域名上的：删路由；页面记着的地址保留，恢复上线回到原地址） */
export async function unpublishPage(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadPage(ctx, id, "edit");
  if (!row.publishedVersion) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  await takeDown({ host: row.host, slug: row.slug });
  if (row.domainId) await writeRow(ctx, row, { publishedVersion: null, publishedUrl: null }, { cas: true });
  else await markPublished(ctx, row, { publishedVersion: null, publishedUrl: null });
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
}

/** 恢复上线（Agent 的 resume）：重新发布最近一次发布过的版本（地址照页面记着的） */
export async function republishLast(ctx: Context, id: string, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  const last = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId: row.id, published: 1 }, select: { pageId: true, version: true }, order: { version: "DESC" } });
  if (!last) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  return publishPage(ctx, id, { version: last!.version }, ui);
}

/**
 * 改地址。slug：没发布过只改 slug；已发布的把线上那一版发到新地址、旧地址下线（在客户域名上的，路由跟着换脚本）。
 * domainId / path：换到客户域名的某个路径或回到 Kumi 默认地址（domainId: null）；没发布过只记下地址，已发布的把线上那一版发过去、旧路由删掉。
 * 返回发到新地址的结果（只记下地址 / 没变时 null）。
 */
export async function changeAddress(ctx: Context, id: string, input: { slug?: string } & AddressTarget, ui: Locale): Promise<PublishResult | null> {
  if (input.slug === undefined) return changeDomainAddress(ctx, id, input, ui);
  const next = String(input.slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(next)) fail(400, "地址只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾", undefined, { code: "invalid_slug" });
  const { row } = await loadPage(ctx, id, "edit");
  if (row.slug === next) return null;
  if (await repo(LandingPages).exists({ where: { slug: next } })) fail(409, "这个地址已经被占用了，换一个试试", undefined, { code: "slug_taken" });
  if (!row.publishedVersion) {
    await setSlug(ctx, row, next, {});
    return null;
  }
  // 在客户域名上：脚本换名，路由跟着换（同一事务 routesRev + 1）
  const place = row.domainId ? await placementFor(ctx, row, {}) : null;
  const v = await versionRow(ctx, row, row.publishedVersion);
  const d = await deploy(ctx, row, v, next, ui, place);
  let routes: Awaited<ReturnType<typeof writeRow>> = null;
  if (place) routes = await writeRow(ctx, row, { slug: next, publishedUrl: d.url, host: d.host }, { cas: true, conflict: "slug", place });
  else await setSlug(ctx, row, next, { publishedUrl: d.url, host: d.host });
  // 在客户域名上：旧脚本一律交给 lp_retire_script——等路径表切到新脚本、再过一个 KV 边缘缓存 TTL 才写墓碑（路径表这次没写成时路由还指着旧脚本）
  if (place) await scheduleRetire(ctx.workspaceId, row.slug, place.domainId);
  else await takeDown({ host: row.host, slug: row.slug }).catch((e) => log.warn("[landing-pages] 旧地址没能下线", { err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
  return { version: v.version, url: d.url, host: d.host, ...placedResult(place, routes, d.tracking) };
}

async function changeDomainAddress(ctx: Context, id: string, input: AddressTarget, ui: Locale): Promise<PublishResult | null> {
  if (input.domainId === undefined) fail(400, "要给新地址：slug，或 domainId（可为 null）与 path", undefined, { code: "invalid_address" });
  const { row } = await loadPage(ctx, id, "edit");
  const place = await placementFor(ctx, row, input);
  if ((place?.domainId ?? null) === (row.domainId ?? null) && (place?.path ?? null) === (row.path ?? null)) return null;
  const release = place ? await checkPlacement(row, place) : null;
  const where = { domainId: place?.domainId ?? null, path: place?.path ?? null };
  if (!row.publishedVersion) {
    await writeRow(ctx, row, where, { release });
    return null;
  }
  const v = await versionRow(ctx, row, row.publishedVersion);
  const d = await deploy(ctx, row, v, row.slug, ui, place);
  const routes = await writeRow(ctx, row, { ...where, publishedUrl: d.url, host: d.host }, { cas: true, release, place });
  // 从客户域名 / 应用发布地址回到 Kumi 托管：边缘脚本写墓碑
  if (row.host === "edge" && d.host !== "edge") await takeDown({ host: "edge", slug: row.slug }).catch((e) => log.warn("[landing-pages] 旧的边缘站点没能下线", { err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
  return { version: v.version, url: d.url, host: d.host, ...placedResult(place, routes, d.tracking) };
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

/**
 * 进回收站 = 下线：边缘写墓碑（失败就不进回收站）、清掉线上版本；从回收站恢复后保持未发布。
 * 在客户域名上的同时清掉地址并让域名 routesRev + 1；这个钩子跑在回收站的事务里，路径表由 domain_sync 在提交后写（不在事务里写 KV）。
 */
export async function takeDownForTrash(ctx: Context, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: ctx.workspaceId });
  if (!row) return;
  if (!row.publishedVersion) {
    // 下线的页面记着的地址也清掉（让出路径）
    if (row.domainId) await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { domainId: null, path: null });
    return;
  }
  await takeDown({ host: row.host, slug: row.slug });
  if (row.domainId) {
    const { bumpRoutesRev, queueDomainSync } = await import("../domains/routes.ts");
    await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { publishedVersion: null, publishedUrl: null, domainId: null, path: null, updatedAt: now() });
    await bumpRoutesRev(row.domainId);
    await queueDomainSync(row.domainId);
    // 钩子在回收站的事务里：提交后再叫醒定时任务（提交前叫醒看不到这条任务）
    const { kickScheduler } = await import("../engine/scheduler.ts");
    (await import("../db/data-source.ts")).afterCommit(kickScheduler);
  } else await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { publishedVersion: null, publishedUrl: null, updatedAt: now() });
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  try {
    const { writePageObject } = await import("./ontology.ts");
    await writePageObject(ctx.workspaceId, row.id);
  } catch (e) {
    log.warn("[landing-pages] 更新本体里的落地页失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 彻底删除前（事务外）：已发布到边缘的先下线（失败就不删，免得留下没人管的线上页面）；在客户域名上的删路由 */
export async function takeDownForPurge(workspaceId: string, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId });
  if (!row?.publishedVersion) return;
  await takeDown({ host: row.host, slug: row.slug });
  if (row.domainId) await writeRow({ workspaceId, userId: "", role: "owner", system: true }, row, { publishedVersion: null, publishedUrl: null, domainId: null, path: null });
}

// ── 改 slug 后旧脚本的延后下线（在客户域名上的页面）──────────────────

/** 任务种类：键 = 旧脚本名 lp-<旧 slug>，payload { domainId, slug, attempt?, switchedAt? } */
export const RETIRE_JOB = "lp_retire_script";
/** 路由还没切走时的轮询：15 秒起指数退避，上限 5 分钟 */
const RETIRE_RETRY_MS = 15_000;
const RETIRE_RETRY_MAX_MS = 5 * 60_000;
/** 分发 Worker 读路径表的边缘缓存（cacheTtl 60 秒）：读源确认切走后再等这么久才写墓碑 */
const KV_EDGE_TTL_MS = 60_000;

type RetirePayload = { domainId?: string; slug?: string; attempt?: number; switchedAt?: number };

async function scheduleRetire(workspaceId: string, slug: string, domainId: string): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, RETIRE_JOB, edgeScriptName(slug), schedulerNow() + 5_000, { domainId, slug } satisfies RetirePayload);
  kickScheduler();
}

/**
 * 一次（多节点：scheduled_jobs 认领，崩溃后别的节点接着做）：
 *   - 旧 slug 已被别的「已发布、发在边缘」的页面用上 → 不动（那是它的脚本），结束；被草稿 / Kumi 托管的页面占着照常下线；
 *   - 平台没配应用发布或自定义域名 → 下不了线也查不了路径表，结束；
 *   - 路径表（读源）里还有路由指着旧脚本、值坏了、读不到 → 退避后再看（读到限流按它的 retryAfterMs）；
 *   - 切走了 → 记下时间，再等一个边缘缓存 TTL 才写墓碑；写完再查一次 slug，期间被已发布页面用上就给那页重新部署（把墓碑盖回去）。
 */
export async function runRetireJob(payload: string): Promise<{ nextRunAt: number | null; payload?: RetirePayload }> {
  let p: RetirePayload = {};
  try {
    p = JSON.parse(payload || "{}");
  } catch {
    return { nextRunAt: null };
  }
  if (!p.slug || !SLUG_RE.test(p.slug)) return { nextRunAt: null };
  const slug = p.slug;
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const now0 = schedulerNow();
  const liveOwner = () => repo(LandingPages).findOne({ where: { slug }, select: { id: true, workspaceId: true, publishedVersion: true, host: true } }).then((r) => (r?.publishedVersion && r.host === "edge" ? r : null));
  if (await liveOwner()) return { nextRunAt: null };
  const { platformPublishConfig, platformDomainsConfig } = await import("../engine/cloudflare-platform.ts");
  if (!platformPublishConfig()) return { nextRunAt: null };
  const backoff = (ms?: number) => {
    const attempt = (p.attempt ?? 0) + 1;
    const wait = ms ?? Math.min(RETIRE_RETRY_MS * 2 ** (attempt - 1), RETIRE_RETRY_MAX_MS);
    return { nextRunAt: now0 + wait, payload: { domainId: p.domainId, slug, attempt } };
  };
  const { Domains } = await import("../db/entities.ts");
  const d = p.domainId ? await repo(Domains).findOne({ where: { id: p.domainId }, select: { id: true, host: true } }) : null;
  if (d) {
    const cfg = platformDomainsConfig();
    if (!cfg) return { nextRunAt: null };
    try {
      const { readRoutes } = await import("../domains/kv.ts");
      const v = await readRoutes<{ routes?: Record<string, { script?: string }> }>(d.host, cfg);
      // 坏值（KV_BAD_VALUE）：对账会按库重写，先别下线
      if (typeof v === "symbol") return backoff();
      if (v && Object.values(v.routes ?? {}).some((r) => r?.script === edgeScriptName(slug))) return backoff();
    } catch (e) {
      const { CfDomainError } = await import("../domains/cloudflare.ts");
      log.warn("[landing-pages] 读路径表失败，稍后再下线旧脚本", { slug, err: e instanceof Error ? e.message : String(e) });
      return backoff(e instanceof CfDomainError && e.retryAfterMs ? Math.max(e.retryAfterMs, 1_000) : undefined);
    }
  }
  // 已切走：先等边缘缓存过期
  if (!p.switchedAt) return { nextRunAt: now0 + KV_EDGE_TTL_MS, payload: { domainId: p.domainId, slug, switchedAt: now0 } };
  if (now0 < p.switchedAt + KV_EDGE_TTL_MS) return { nextRunAt: p.switchedAt + KV_EDGE_TTL_MS, payload: p };
  await takeDown({ host: "edge", slug });
  // 写墓碑期间这个 slug 被已发布页面用上了：给它重新部署（盖掉刚写的墓碑）
  const owner = await liveOwner();
  if (owner) await redeployLive({ workspaceId: owner.workspaceId, userId: "", role: "owner", system: true }, owner.id).catch((e) => log.warn("[landing-pages] 旧脚本名被新页面用上，重新部署失败", { pageId: owner.id, err: e instanceof Error ? e.message : String(e) }));
  return { nextRunAt: null };
}

/** 登记任务种类（server/index.ts 启动时调用；worker 节点认领） */
export async function registerRetireJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(RETIRE_JOB, {
    timeoutMs: 60_000,
    async handler(_ctx, job) {
      const r = await runRetireJob(job.payload);
      return r.payload ? { nextRunAt: r.nextRunAt, payload: r.payload } : { nextRunAt: r.nextRunAt };
    },
  });
}
