/**
 * 落地页发布（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」）：
 *
 * - 发哪一版：给了 version 就发那一版；没给就把草稿存成新版本再发（草稿和最新版本的源相同时直接用那一版，不重复存）。
 * - 阻止项（core 的 PUBLISH_BLOCKING_RULES + 找不到的图片 + 拼不出成品）不清不能发：409 lp_publish_blocked（details.blocking）。
 * - 托管：平台配齐应用发布与边缘 KV、且工作空间开了应用发布 → publishStaticSite 发到边缘（脚本名按页面 id 稳定 lpp-<hex>，index.html + img/* + fonts/*；
 *   对外地址 lp-<slug>.apps…，经 KV alias:<slug> 找到脚本，server/landing-pages/edge.ts）；否则 Kumi 托管 GET /s/<slug>/。
 * - 字体：上传 / 字体库字体在发布时子集化（server/fonts/publish.ts），结果记在版本行，产物带 fonts/<子集>.woff2。
 *   上一次发到边缘、这次换了地址或改用 Kumi 托管时，旧的边缘站点写墓碑下线（失败只记日志，新地址已经生效）。
 * - 改地址：没发布过只改 slug；改 slug 只换 alias 映射（发在客户域名上的不重新部署；发在应用发布地址上的按新地址重新部署同一个脚本，canonical 跟上），
 *   旧的应用发布地址随之 404。
 * - 下线（unpublish）：边缘写墓碑（不看工作空间开关），Kumi 托管的立即 404。彻底删除资产前也走这一步（server/assets/hooks.ts）。
 * - 发布 / 下线后更新本体里的「落地页」对象（失败只记日志）；排 Ptengine 区块配置（后台任务 lp_block_config，blocks.ts：在绑了档案的客户域名上时按线上那一版写，开关关着只计算）。
 * - 代码标签（code.ts）：边缘产物在部署时注入；改了代码时 redeployLive 用已发布的那一版重新部署（不出新版本）。
 * - 客户自定义域名（设计 2026-11-22-domains.md §3.3、§3.6；计划 Task 5）：发布 / 改地址带 { domainId, path }。
 *   - 发到域名：只要求平台配齐自定义域名（不看工作空间的应用发布开关），页面照样是同一个 lpp-<hex> 脚本，对外地址 = fullUrl(host, path, domainEdge())（生产 https://<host><path>/，本地云跟本地边缘的协议与端口；canonical / og:url 用它）；
 *     域名绑了档案就在 <head> 最前面注入档案的 Ptengine 追踪代码（代码标签里已有同一个 sid 的不注入；档案要重新连接时照样注入）。
 *   - 权限：对页面 edit、对域名至少 view；域名必须已连接（active，未进回收站）；路径非法 / 保留首段 400 lp_path_invalid，被在线页面占用 409 lp_path_taken
 *     （下线的页面只是记着地址：别人要用时让出）；每个域名最多 500 个在线页面。
 *   - 写库：同一事务里改 landing_pages（domainId / path / publishedUrl …）并让涉及的域名 routesRev + 1（server/domains/routes.ts），提交后 syncDomainRoutes；
 *     路径表写入暂时不成（KV 限流 / 不通）会排 domain_sync 稍后写好，发布照样成功，结果里 routes = "queued"（界面说「稍后生效」）。
 *   - 旧地址：原来在 /s/ 的 301 到客户地址（hosting.ts）；原来在应用发布地址的 301 到客户地址（KV script:<脚本>，工作空间关了应用发布时 404）；
 *     原来在别的域名 / 路径的旧路由删掉；回到 Kumi 默认地址时删路由。
 *   - 下线保留地址（恢复上线回到原地址）；进回收站、彻底删除清掉地址。不传地址的发布照现在的绑定发；不在域名上的页面与原来逐字节一致。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { LandingPages, LandingPageVersions, type LandingPageRow, type LandingPageVersionRow } from "../db/entities.ts";
import { ApiError, fail, now, transaction, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { log } from "../log";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { appsAddressName, kumiHostedUrl, pageScriptName, SLUG_RE } from "../../shared/landing-pages/source.ts";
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

/** 平台配齐了自定义域名时的发布配置（页面照样是 lpp-<hex> 脚本）；没配齐 409 */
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
  if (d.redirectHost) await domainRedirects(d);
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
    if (n >= DOMAIN_MAX_PAGES) domainFull();
  }
  return holder && holder.id !== row.id ? holder.id : null;
}

const domainFull = (): never => fail(409, "这个域名下已经有 {n} 个在线页面，到上限了：先下线不用的页面", { n: DOMAIN_MAX_PAGES }, { code: "lp_domain_full", details: { limit: DOMAIN_MAX_PAGES } });

/** C2：设了「跳转到另一个域名」的域名整域 301，不能再发页面（就地错误码 lp_domain_redirects，details 带跳转目标） */
const domainRedirects = async (d: { id: string; host: string; redirectHost: string | null }): Promise<never> => {
  const { hostToUnicode } = await import("../../shared/domains/host.ts");
  return fail(409, "域名 {host} 设置了跳转到 {to}，不能再发布页面：先取消跳转，或者发布到 {to}", { host: hostToUnicode(d.host), to: hostToUnicode(d.redirectHost ?? "") }, { code: "lp_domain_redirects", details: { domainId: d.id, redirectHost: d.redirectHost } });
};

const pathTaken = (place: Pick<Placement, "host" | "path">): never =>
  fail(409, "{url} 已经有别的页面在用了，换一个路径", { url: fullUrl(place.host, place.path, domainEdge()) }, { code: "lp_path_taken", details: { path: place.path } });

/**
 * 写页面行并让涉及的域名 routesRev + 1（同一事务），提交后同步路径表。
 * cas：按线上版本条件写（发布、改地址用 markPublished）；release：让出路径的下线页面（只在它仍未发布时清掉它记着的地址）。
 * 返回新地址所在域名的同步结果（没有就 null）。
 */
/**
 * 发布时给这一版记的上线信息：地址每次都记（liveUrl）；上线时间 publishedAt 只在线上版本真的换了（之前不是这一版在线 / 下线后再上线 / 从没记过）时更新——
 * 原样再发布、换地址重新发布同一版不重置「这一版上线以来」与「采集中」；回滚到旧版本是一段新的在线，重新起算（区块数据冻结按「版本 + 这段起点」认）。
 */
async function liveFields(row: Pick<LandingPageRow, "id" | "publishedVersion">, version: number, url: string | null): Promise<{ published: number; liveUrl: string | null; publishedAt?: number }> {
  const cur = await repo(LandingPageVersions).findOne({ where: { pageId: row.id, version }, select: { pageId: true, version: true, publishedAt: true } });
  const restart = row.publishedVersion !== version || cur?.publishedAt == null;
  return { published: 1, liveUrl: url, ...(restart ? { publishedAt: now() } : {}) };
}

async function writeRow(ctx: Context, row: LandingPageRow, patch: Partial<LandingPageRow>, o: { cas?: boolean; release?: string | null; conflict?: "path" | "slug"; place?: Placement | null; /** 发布：同一事务里给这一版记发布时间（提交后同步路径表时 lastmod 读得到；写库失败一起回滚） */ publishVersion?: number; /** 测试中发布原版新版本：版本 B 跟着重放（abtests/live.ts） */ rebase?: LiveRebase | null; /** 推全写回（abtests/promote.ts） */ promote?: PromoteRelease | null } = {}): Promise<{ status: "synced" | "queued" | "skipped"; retryAt?: number } | null> {
  const before = row.publishedVersion ? (row.domainId ?? null) : null;
  const next = { ...row, ...patch };
  const after = next.publishedVersion ? (next.domainId ?? null) : null;
  const touched = [...new Set([before, after].filter((x): x is string => !!x))];
  const { bumpRoutesRev, syncDomainRoutes, queueDomainSync } = await import("../domains/routes.ts");
  const { isUniqueViolation, getDataSource } = await import("../db/data-source.ts");
  /** 事务里读到的域名所绑档案（部署时按 place.profileAssetId 注入的追踪代码可能已经过时） */
  let liveProfile: string | null | undefined;
  /** markPublished 记下的「地址变了 / 下线了」：提交之后再让站内触达对齐 */
  let moved = false;
  try {
    await transaction(async () => {
      // 先按 id 顺序锁住涉及的全部域名行（pg；发到的、下线 / 离开的）：与改 404 页 / 设跳转 / 删除域名串行（评审 M-4）
      if (getDataSource().options.type !== "better-sqlite3") {
        const { Domains } = await import("../db/entities.ts");
        for (const id of [...touched].sort()) await repo(Domains).createQueryBuilder("d").where("d.id = :id", { id }).setLock("pessimistic_write").getOne();
      }
      // 发到域名：事务里复查域名还在、没进回收站、状态仍能发布（pg 锁住域名行，与状态迁移的条件写串行）
      if (o.place) {
        const { Domains, Assets } = await import("../db/entities.ts");
        const qb = repo(Domains).createQueryBuilder("d").where("d.id = :id AND d.workspaceId = :ws", { id: o.place.domainId, ws: ctx.workspaceId });
        if (getDataSource().options.type !== "better-sqlite3") qb.setLock("pessimistic_write");
        const d = await qb.getOne();
        const asset = d ? await repo(Assets).findOne({ where: { id: d.id, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } }) : null;
        if (!d || !asset || asset.deletedAt) fail(404, "找不到资产，或资产不属于当前工作空间");
        if (!domainAllows(d!, o.place.sameAddress)) await domainNotReady(d!);
        if (d!.redirectHost) await domainRedirects(d!);
        // 每个域名的在线页面上限：锁住域名行之后再数一次（并发发布不会超；这页本来就在这个域名上在线的不算新增）
        if (!(row.publishedVersion && row.domainId === d!.id)) {
          const { IsNull, Not } = await import("typeorm");
          const n = await repo(LandingPages).count({ where: { domainId: d!.id, publishedVersion: Not(IsNull()), id: Not(row.id) } });
          if (n >= DOMAIN_MAX_PAGES) domainFull();
        }
        liveProfile = d!.profileAssetId;
      }
      if (o.release)
        await repo(LandingPages).createQueryBuilder().update().set({ domainId: null, path: null }).where(`id = :id AND "workspaceId" = :ws AND "publishedVersion" IS NULL`, { id: o.release, ws: ctx.workspaceId }).execute();
      if (o.cas) moved = await markPublished(ctx, row, patch, o.rebase ?? null, o.promote ?? null);
      else await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { ...patch, updatedAt: now() });
      if (o.publishVersion !== undefined) await repo(LandingPageVersions).update({ pageId: row.id, version: o.publishVersion }, await liveFields(row, o.publishVersion, next.publishedUrl ?? null));
      // C4：页面下线或离开原来的域名时，它若是那个域名的 404 页就清掉（路径表随 bump 重写）
      if (before && before !== after) await clearNotFoundPage(before, row.id);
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
  if (moved) await followAddress(ctx, row.id);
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

/** C4：这一页不再发布在 domainId 上时，域名的 404 页若是它就清掉（调用方在改 landing_pages 的事务里、bump 之前调） */
export async function clearNotFoundPage(domainId: string, pageId: string): Promise<void> {
  const { Domains } = await import("../db/entities.ts");
  await repo(Domains).update({ id: domainId, notFoundPageId: pageId }, { notFoundPageId: null, updatedAt: now() });
}

/** 落地页走边缘的应用发布配置：平台配齐应用发布与边缘 KV、且工作空间开了应用发布；否则 undefined（Kumi 托管） */
export async function landingEdgeFor(ctx: Context) {
  const { publishSettingsFor } = await import("../engine/cloudflare-publish.ts");
  const { platformEdgeKv } = await import("../engine/cloudflare-platform.ts");
  const cfg = await publishSettingsFor(ctx);
  return cfg && platformEdgeKv() ? cfg : undefined;
}

/**
 * 边缘产物（发到客户域名、重新部署共用）：按这一版存下的成品与 SEO 快照、现在的代码标签；<head> 最前面是域名所绑档案的追踪代码（profileAssetId，没绑为 null）。
 * 页面挂着进入发布的 A/B 测试时按并集编译（server/abtests/union.ts：原版成品带上版本 B 要用的样式、组件脚本、动效与图片）；没有时与原来逐字节一致。
 */
async function edgePage(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, pageUrl: string, code: CodeParts, profileAssetId: string | null, ui: Locale) {
  const workspaceId = ctx.workspaceId;
  const seo = { snapshot: await versionSnapshot(v), pageUrl, icon32Sha: v.icon32Sha ?? null, icon180Sha: v.icon180Sha ?? null };
  const source = await versionSource(v);
  const { fontsForVersion } = await import("../fonts/publish.ts");
  const { mediaShasOf } = await import("./compile.ts");
  const fonts = await fontsForVersion(workspaceId, v, source, await mediaShasOf(workspaceId, row.id));
  const document = (await versionCompiled(v)) ?? "";
  const union = await (await import("../abtests/union.ts")).unionPartsFor(ctx, row.id, source, document, v.version);
  // 版本 B 的问题（找不到的图片、编译失败）：进入发布之后才拦，并说明是版本 B 的问题（草稿阶段不并集，不影响原版发布）
  if (union?.issues.length) variantBlocked(union.issues.map((i) => i.rule), ui);
  // 追踪代码放在 <head> 最前面（同步加载）：挂着进入发布的 A/B 测试时一律放——Ptengine SDK 的防闪烁要它在页面渲染前就加载（ptengine-sdk hooks/antiFlicker.ts），
  // 代码标签里已经有同一个档案的追踪代码（code_tag）也照放：位置可能在后面，SDK 重复加载时后一个自己中断（bootstrap「ptengine repeat」），不会重复采集
  const C = await import("./code.ts");
  const t = await C.trackingFor(workspaceId, profileAssetId, code, { force: !!union });
  // 推全那一版（测试还在推全中）：一次性的去重样式（同一 data-pt-id 的第二个块隐藏，server/abtests/promote.ts）；推全结束后的任何部署都不再带
  const dedup = union ? null : await (await import("../abtests/promote.ts")).promoteDedupStyle(workspaceId, row.id, v.version, source);
  const headStart = [t.snippet, dedup].filter(Boolean).join("\n") || null;
  // 投放中的「页面事件」站内触达（server/onsite/trigger.ts）：</body> 前一小段脚本，事件发生时 ptengine.showPopup(<记录 id>)；没有时产物逐字节不变
  const bodyEnd = await (await import("../onsite/trigger.ts")).pageTriggerScript(workspaceId, row.id);
  const page = await compilePage(source, row.id, { document, issues: issuesOf(v), seo, fonts, code, headStart, bodyEnd, union });
  return { ...page, tracking: t.state };
}

/** 发到客户域名：页面的 lpp-<hex> 脚本（不看工作空间开关），对外地址是客户地址，按域名所绑档案注入追踪代码 */
async function deployToDomain(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, ui: Locale, place: Placement): Promise<{ url: string; host: LandingPageHost; tracking: TrackingState }> {
  const cfg = await domainPublishConfig();
  const { publishStaticSite } = await import("../engine/cloudflare-publish.ts");
  const C = await import("./code.ts");
  const code = (await C.effectiveCodeFor(ctx.workspaceId, row)).parts;
  const pageUrl = fullUrl(place.host, place.path, domainEdge());
  const page = await edgePage(ctx, row, v, pageUrl, code, place.profileAssetId, ui);
  if (page.blocking.length) blocked(page.blocking, ui);
  await publishStaticSite(cfg, pageScriptName(row.id), page.files, { spa: false });
  return { url: pageUrl, host: "edge", tracking: page.tracking };
}

/** 上一次的部署下线：边缘脚本写墓碑（KV 边缘缓存里的旧映射在 1 分钟内也只能拿到墓碑）；Kumi 托管的不用做什么（按现在的 slug / 状态出页面） */
async function takeDown(prev: { host: string; id: string }): Promise<void> {
  if (prev.host !== "edge") return;
  const { platformPublishConfig } = await import("../engine/cloudflare-platform.ts");
  const cfg = platformPublishConfig();
  // 平台关了应用发布：边缘副本下不了线。不能当作已下线继续（彻底删除 / 回收会留下没人管的线上页面），报错让调用方决定
  if (!cfg) fail(503, "平台已关闭应用发布，暂时没法下线发布在外的落地页，请联系平台管理员", undefined, { code: "lp_takedown_unavailable" });
  const { unpublishScript } = await import("../engine/cloudflare-publish.ts");
  await unpublishScript(cfg, pageScriptName(prev.id));
}

type LiveRebase = import("../abtests/live.ts").LiveRebase;
/** 推全写回：这次发布的是推全把版本 B 写成的那一版（server/abtests/promote.ts） */
type PromoteRelease = { testId: string; version: number };

const variantBlocked = (rules: string[], ui: Locale): never =>
  fail(409, "这页正在 A/B 测试，版本 B 有 {count} 项问题，页面没法按两个版本部署：{items}。请在版本 B 里处理", { count: rules.length, items: [...new Set(rules)].map((r) => blockerText(ui, r)).join("；") }, { code: "abtest_variant_blocked", details: { blocking: [...new Set(rules)].map((rule) => ({ rule, text: blockerText(ui, rule) })) } });

/**
 * 页面挂着进入发布的 A/B 测试（发布中 / 测试中 / 推全中）时，线上版本、地址都不能动：对照组就是线上这一版，Ptengine 的投放范围是这个地址，
 * 换版本或地址会让测试比的不再是同一个东西。结束或推全之后再发新版本 / 换地址 / 下线（409 abtest_page_live）。同一版、同一地址的重新部署照常。
 */
async function assertNoLiveTest(ctx: Context, pageId: string): Promise<void> {
  const t = await (await import("../abtests/union.ts")).liveTestOf(ctx.workspaceId, pageId);
  if (t) fail(409, "这页正在 A/B 测试：结束或推全之后再发布新版本、换地址或下线", undefined, { code: "abtest_page_live", details: { id: t.id, status: t.status } });
}

/**
 * 记线上版本时被进入发布的 A/B 测试拦下（abtest_page_live，见 markPublished）：这次已经部署 / 下线了的边缘内容要撤回——排一次可恢复的按页面重新部署
 * （lp_code_redeploy，键 = 页面 id；测试进入发布，自动按并集编译），不在请求里尽力而为；然后照样把错误抛给调用方。别的错误原样抛。
 */
async function restoreFrozen(ctx: Context, pageId: string, e: unknown, ui: Locale): Promise<never> {
  if (e instanceof ApiError && e.code === "abtest_page_live") {
    const { queuePageRedeploy } = await import("./code.ts");
    await queuePageRedeploy({ ...ctx, system: true }, pageId, ui).catch((err) => log.error("[landing-pages] 页面正在 A/B 测试，排撤回部署的任务失败", { pageId, err: err instanceof Error ? err.message : String(err) }));
  }
  throw e;
}

const blocked = (rules: string[], ui: Locale): never =>
  fail(409, "还有 {count} 项要先处理才能发布：{items}", { count: rules.length, items: rules.map((r) => blockerText(ui, r)).join("；") }, { code: "lp_publish_blocked", details: { blocking: rules.map((rule) => ({ rule, text: blockerText(ui, rule) })) } });

/** 把一版发到 slug 对应的地址（按现在的托管选择；给了 place 发到客户域名），返回地址与托管方式；不改库 */
async function deploy(ctx: Context, row: LandingPageRow, v: LandingPageVersionRow, slug: string, ui: Locale, place: Placement | null = null): Promise<{ url: string; host: LandingPageHost; tracking?: TrackingState }> {
  if (place) return deployToDomain(ctx, row, v, ui, place);
  const { publishStaticSite, publishedUrl } = await import("../engine/cloudflare-publish.ts");
  const cfg = await landingEdgeFor(ctx);
  // 发布这一版存下的成品与 SEO 快照（重新编译只发生在存版本时：发布草稿会先存一个新版本）；对外地址先算好（og:image 绝对地址、canonical 要用）
  const pageUrl = cfg ? publishedUrl(cfg, appsAddressName(slug)) : kumiHostedUrl(publicBaseUrl(), slug);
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
    await publishStaticSite(cfg, pageScriptName(row.id), page.files, { spa: false });
    return { url: pageUrl, host: "edge" };
  }
  return { url: pageUrl, host: "kumi" };
}

/**
 * 代码标签改了（code.ts）：发布在边缘的页面用已发布的那一版重新部署（不出新版本、不改线上版本号、草稿不会被顺手推上线）。
 * 平台或工作空间关了应用发布时报错（不悄悄改成 Kumi 托管）。部署期间页面被重新发布 / 改了地址 / 下线：按最新的状态再部署一次（不把旧版本盖回去）。
 */
export async function redeployLive(ctx: Context, pageId: string, ui: Locale = "zh"): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: ctx.workspaceId });
    if (!row?.publishedVersion || row.host !== "edge") return;
    const { publishStaticSite, publishedUrl } = await import("../engine/cloudflare-publish.ts");
    // 发到客户域名的：只要求平台配齐自定义域名；地址与追踪代码按域名（与它所绑的档案）现在的样子
    const { Domains } = await import("../db/entities.ts");
    const dom = row.domainId ? await repo(Domains).findOne({ where: { id: row.domainId, workspaceId: ctx.workspaceId }, select: { id: true, host: true, profileAssetId: true } }) : null;
    // 记着的域名不在了：不能退回应用发布地址部署（canonical / 追踪代码都会错）
    if (row.domainId && !dom) fail(409, "页面所在的客户域名已经不在了，没法重新部署：请把页面换到别的地址", undefined, { code: "lp_domain_missing" });
    const cfg = dom ? (await import("../engine/cloudflare-platform.ts")).platformDomainsConfig()?.publish : await landingEdgeFor(ctx);
    if (!cfg && dom) fail(503, "自定义域名暂时不可用，发布在客户域名上的页面暂时没法更新代码", undefined, { code: "lp_redeploy_unavailable" });
    if (!cfg) fail(503, "工作空间的应用发布已关闭，发布在外的页面暂时没法更新代码", undefined, { code: "lp_redeploy_unavailable" });
    const v = await repo(LandingPageVersions).findOneBy({ pageId: row.id, version: row.publishedVersion });
    if (!v) fail(404, "找不到线上的那一版");
    const pageUrl = dom ? fullUrl(dom.host, row.path ?? "/", domainEdge()) : publishedUrl(cfg!, appsAddressName(row.slug));
    const C = await import("./code.ts");
    const code = (await C.effectiveCodeFor(ctx.workspaceId, row)).parts;
    const page = await edgePage(ctx, row, v!, pageUrl, code, dom?.profileAssetId ?? null, ui);
    if (!page.html) fail(409, "线上的那一版没有成品，没法重新部署");
    await publishStaticSite(cfg!, pageScriptName(row.id), page.files, { spa: false });
    const after = await repo(LandingPages).findOne({ where: { id: row.id }, select: { id: true, publishedVersion: true, slug: true, host: true, domainId: true, path: true } });
    if (after && after.publishedVersion === row.publishedVersion && after.slug === row.slug && after.host === row.host && (after.domainId ?? null) === (row.domainId ?? null) && (after.path ?? null) === (row.path ?? null)) {
      // 域名换了档案（lp_code_redeploy）：区块配置跟着写进新档案（沿用上一次的发布人身份）
      if (dom) await (await import("./blocks.ts")).queueBlockConfig(ctx, row.id);
      return;
    }
    // 期间下线 / 换了托管：刚传上去的内容不能留着（写墓碑）；改了地址的按最新状态再来一遍（同一个脚本，地址与 canonical 跟上）
    if (!after || !after.publishedVersion || after.host !== "edge") {
      await takeDown({ host: "edge", id: row.id }).catch((e) => log.warn("[landing-pages] 重新部署期间页面下线了，刚传上去的内容没能撤下", { err: e instanceof Error ? e.message : String(e) }));
      return;
    }
  }
}

/**
 * 记下新的线上版本：只在线上版本还是读到的那个时写（并发发布时后到的 409 stale_rev）。
 * 换版本 / 地址 / 下线时还要核对页面没有进入发布的 A/B 测试：先锁住页面行（pg；sqlite 单写者）再查——与「测试转入发布」（server/abtests/service.ts transitionAbTest
 * 同样先锁页面行、核对线上版本还是对照组）串行，前面的 assertNoLiveTest 只是快速失败，这里才是定论。被拦下时这次已经部署出去的内容由调用方撤回（restoreFrozen）。
 * 返回地址是否变了（换域名 / 路径、下线）：变了的由调用方在事务提交之后调 followAddress。
 */
async function markPublished(ctx: Context, row: LandingPageRow, patch: Partial<LandingPageRow>, rebase: LiveRebase | null = null, promote: PromoteRelease | null = null): Promise<boolean> {
  const versionChanged = "publishedVersion" in patch && (patch.publishedVersion ?? null) !== (row.publishedVersion ?? null);
  const placeChanged = ("domainId" in patch && (patch.domainId ?? null) !== (row.domainId ?? null)) || ("path" in patch && (patch.path ?? null) !== (row.path ?? null));
  const { getDataSource } = await import("../db/data-source.ts");
  const affected = await transaction(async () => {
    if (getDataSource().options.type !== "better-sqlite3") await repo(LandingPages).createQueryBuilder("lp").setLock("pessimistic_write").where("lp.id = :id", { id: row.id }).getOne();
    // 测试中只换版本（地址不变、不是下线）且事先算好了版本 B 的重放：锁内条件写版本 B 与对照组（写不成 = 期间测试变了 → 冻结）；其余照旧冻结
    if (versionChanged && !placeChanged && patch.publishedVersion != null && rebase && rebase.toVersion === patch.publishedVersion) await (await import("../abtests/live.ts")).applyLiveRebase(ctx, rebase);
    // 推全写回（测试推全中、正在发布版本 B 写成的那一版）：锁内核对测试还在这一步、要记的就是推全那一版；别的照旧冻结
    else if (versionChanged && !placeChanged && patch.publishedVersion != null && promote && promote.version === patch.publishedVersion) await (await import("../abtests/promote.ts")).assertPromoteRelease(ctx, promote);
    else if (versionChanged || placeChanged) await assertNoLiveTest(ctx, row.id);
    const qb = repo(LandingPages).createQueryBuilder().update().set({ ...patch, updatedAt: now() }).where(`id = :id AND "workspaceId" = :ws`, { id: row.id, ws: ctx.workspaceId });
    if (row.publishedVersion == null) qb.andWhere(`"publishedVersion" IS NULL`);
    else qb.andWhere(`"publishedVersion" = :pv`, { pv: row.publishedVersion });
    return (await qb.execute()).affected;
  });
  if (!affected) {
    const { staleRev } = await import("../modules/adapter.ts");
    const cur = await repo(LandingPages).findOne({ where: { id: row.id, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true } });
    log.warn("[landing-pages] 已经部署出去，但记录线上版本时被别的发布抢先了（线上以最后一次部署为准）", { pageId: row.id, patch: { publishedVersion: patch.publishedVersion, host: patch.host } });
    staleRev(cur?.draftRev ?? row.draftRev);
  }
  // 地址变了（换域名 / 路径、下线、离开客户域名）：由调用方在事务提交之后调 followAddress（站内触达按现在的地址对齐）
  const unpublished = "publishedVersion" in patch && patch.publishedVersion == null && row.publishedVersion != null;
  return placeChanged || unpublished;
}

/**
 * 页面地址变了之后（事务已提交）：投在这一页上的站内触达按现在的地址对齐——跟着新地址更新 Ptengine 的页面规则，或（页面不在客户域名上了）停止 / 从规则里去掉这一页
 * （server/onsite/publish.ts pageAddressChanged；对话框与 module_publish 确认卡事先写明了这些后果；没对齐的排可恢复任务，不影响这次发布）。
 * 不能在写页面行的事务里调：对齐要读提交后的地址，出错也不能连累发布（pg 事务会被置为 aborted）。
 */
async function followAddress(ctx: Context, pageId: string): Promise<void> {
  const { userLocale } = await import("../forms/service.ts");
  const ui = await userLocale(ctx.userId).catch(() => "zh" as Locale);
  await (await import("../onsite/publish.ts")).followPageAddress(ctx, pageId, ui);
}

async function afterChange(ctx: Context, pageId: string, ui: Locale): Promise<void> {
  // Ptengine 区块配置（后台、可恢复，blocks.ts）：页面在绑了档案的客户域名上时按线上那一版算 / 写；不在了就清掉状态。不影响这次的结果与耗时
  await (await import("./blocks.ts")).queueBlockConfig(ctx, pageId);
  try {
    const { onPagePublished } = await import("./ontology.ts");
    await onPagePublished(ctx, pageId, ui);
  } catch (e) {
    log.warn("[landing-pages] 更新本体里的落地页失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 发布：给了 version 发那一版，否则草稿（和最新版本的源相同时复用那一版）。domainId / path 见 AddressTarget */
export async function publishPage(ctx: Context, id: string, o: { version?: number; note?: string; /** 推全写回：发布推全把版本 B 写成的那一版（server/abtests/promote.ts，只由推全编排传） */ promote?: PromoteRelease } & AddressTarget, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  // 地址先校验（不合格时不存新版本、不部署）
  const place = await placementFor(ctx, row, o);
  // 挂着进入发布的测试：地址不能换；版本可以换（测试中、改动没碰测试中的块时版本 B 跟着重放，见下），其余照旧冻结
  if ((place?.domainId ?? null) !== (row.domainId ?? null) || (place?.path ?? null) !== (row.path ?? null)) await assertNoLiveTest(ctx, row.id);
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
  // 测试中发布新版本：先算好版本 B 怎么跟着变（测试中的块动了 / 改动清单会变就在部署之前拒绝）
  const promote = o.promote && o.promote.version === v.version ? o.promote : null;
  const rebase = v.version !== row.publishedVersion && !promote ? await (await import("../abtests/live.ts")).prepareLiveRebase(ctx, row.id, v, ui) : null;
  const prev = { host: row.publishedVersion ? row.host : "", id: row.id };
  const d = await deploy(ctx, row, v, row.slug, ui, place);
  let routes: Awaited<ReturnType<typeof writeRow>> = null;
  // 不在域名上、也不离开域名：与原来完全一样
  try {
    if (!place && !row.domainId) {
      if (await markPublished(ctx, row, { publishedVersion: v.version, publishedUrl: d.url, host: d.host }, rebase, promote)) await followAddress(ctx, row.id);
      await repo(LandingPageVersions).update({ pageId: row.id, version: v.version }, await liveFields(row, v.version, d.url));
    }
    // 涉及客户域名：版本发布时间与页面记录同一事务写（路径表的 lastmod 要读到它；写库失败一起回滚）
    else routes = await writeRow(ctx, row, { publishedVersion: v.version, publishedUrl: d.url, host: d.host, domainId: place?.domainId ?? null, path: place?.path ?? null }, { cas: true, release, place, publishVersion: v.version, rebase, promote });
  } catch (e) {
    await restoreFrozen(ctx, row.id, e, ui);
  }
  if (rebase) await (await import("../abtests/live.ts")).afterLiveRebase(ctx, rebase, ui);
  if (prev.host === "edge" && d.host !== "edge") await takeDown(prev).catch((e) => log.warn("[landing-pages] 旧的边缘站点没能下线", { err: e instanceof Error ? e.message : String(e) }));
  await syncPageEdge(row);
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

/** 下线（在客户域名上的：删路由；页面记着的地址保留，恢复上线回到原地址）。应用发布地址（alias）与跳转（script）键随之删掉 */
export async function unpublishPage(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadPage(ctx, id, "edit");
  if (!row.publishedVersion) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  await assertNoLiveTest(ctx, row.id);
  await takeDown({ host: row.host, id: row.id });
  try {
    if (row.domainId) await writeRow(ctx, row, { publishedVersion: null, publishedUrl: null }, { cas: true });
    else if (await markPublished(ctx, row, { publishedVersion: null, publishedUrl: null })) await followAddress(ctx, row.id);
  } catch (e) {
    await restoreFrozen(ctx, row.id, e, ui);
  }
  await syncPageEdge(row);
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
}

/** 页面的边缘键同步（server/landing-pages/edge.ts）：失败不影响调用方（已排后台重试） */
async function syncPageEdge(row: { id: string; slug: string }, oldSlugs: string[] = []): Promise<void> {
  const E = await import("./edge.ts");
  await E.syncPageEdge(row, oldSlugs).catch((e) => log.warn("[landing-pages] 同步应用发布地址失败", { pageId: row.id, err: e instanceof Error ? e.message : String(e) }));
}

/** 恢复上线（Agent 的 resume）：重新发布最近一次发布过的版本（地址照页面记着的） */
export async function republishLast(ctx: Context, id: string, ui: Locale): Promise<PublishResult> {
  const { row } = await loadPage(ctx, id, "edit");
  const last = await repo(LandingPageVersions).findOne({ where: { workspaceId: ctx.workspaceId, pageId: row.id, published: 1 }, select: { pageId: true, version: true }, order: { version: "DESC" } });
  if (!last) fail(400, "落地页还没有发布", undefined, { code: "lp_not_published" });
  return publishPage(ctx, id, { version: last!.version }, ui);
}

/**
 * 改地址。slug：没发布过只改 slug；已发布的只换应用发布地址的映射（KV alias:<新> → 同一个脚本、删 alias:<旧>，旧地址随之 404）——
 * 发在客户域名上的不重新部署（对外地址是客户地址，与 slug 无关）；发在应用发布地址上的按新地址把线上那一版重新部署到同一个脚本（canonical 跟上）；
 * Kumi 托管的照新地址出页。domainId / path：换到客户域名的某个路径或回到 Kumi 默认地址（domainId: null）；没发布过只记下地址，
 * 已发布的把线上那一版发过去、旧路由删掉。返回发到新地址的结果（只记下地址 / 没变 / 只换了映射时 null）。
 */
export async function changeAddress(ctx: Context, id: string, input: { slug?: string } & AddressTarget, ui: Locale): Promise<PublishResult | null> {
  if (input.slug === undefined) return changeDomainAddress(ctx, id, input, ui);
  const next = String(input.slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(next)) fail(400, "地址只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾", undefined, { code: "invalid_slug" });
  const { row } = await loadPage(ctx, id, "edit");
  if (row.slug === next) return null;
  if (await repo(LandingPages).exists({ where: { slug: next } })) fail(409, "这个地址已经被占用了，换一个试试", undefined, { code: "slug_taken" });
  const E = await import("./edge.ts");
  await E.assertSlugCool(next);
  // 在应用发布地址上用过的旧 slug（页面发在边缘）：释放后冷却 60 秒，别的页面这段时间不能拿走（各地缓存的旧映射先过期）
  const freed = async () => {
    if (row.publishedVersion && row.host === "edge") await E.coolSlug(row.slug);
  };
  // 没发布过、或发在客户域名上：只改 slug（客户域名上的地址不变，应用发布地址的映射跟着换）
  if (!row.publishedVersion || row.domainId) {
    await setSlug(ctx, row, next, {});
    await freed();
    if (row.publishedVersion) {
      await syncPageEdge({ id: row.id, slug: next }, [row.slug]);
      await afterChange(ctx, row.id, ui);
    }
    return null;
  }
  const v = await versionRow(ctx, row, row.publishedVersion);
  const d = await deploy(ctx, row, v, next, ui, null);
  await setSlug(ctx, row, next, { publishedUrl: d.url, host: d.host });
  await freed();
  // 工作空间期间关了应用发布：这次改成了 Kumi 托管，边缘脚本写墓碑
  if (row.host === "edge" && d.host !== "edge") await takeDown({ host: "edge", id: row.id }).catch((e) => log.warn("[landing-pages] 旧地址没能下线", { err: e instanceof Error ? e.message : String(e) }));
  await syncPageEdge({ id: row.id, slug: next }, [row.slug]);
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  await afterChange(ctx, row.id, ui);
  return { version: v.version, url: d.url, host: d.host };
}

async function changeDomainAddress(ctx: Context, id: string, input: AddressTarget, ui: Locale): Promise<PublishResult | null> {
  if (input.domainId === undefined) fail(400, "要给新地址：slug，或 domainId（可为 null）与 path", undefined, { code: "invalid_address" });
  const { row } = await loadPage(ctx, id, "edit");
  const place = await placementFor(ctx, row, input);
  if ((place?.domainId ?? null) === (row.domainId ?? null) && (place?.path ?? null) === (row.path ?? null)) return null;
  await assertNoLiveTest(ctx, row.id);
  const release = place ? await checkPlacement(row, place) : null;
  const where = { domainId: place?.domainId ?? null, path: place?.path ?? null };
  if (!row.publishedVersion) {
    await writeRow(ctx, row, where, { release });
    return null;
  }
  const v = await versionRow(ctx, row, row.publishedVersion);
  const d = await deploy(ctx, row, v, row.slug, ui, place);
  const routes = await writeRow(ctx, row, { ...where, publishedUrl: d.url, host: d.host }, { cas: true, release, place }).catch((e) => restoreFrozen(ctx, row.id, e, ui));
  // 从客户域名 / 应用发布地址回到 Kumi 托管：边缘脚本写墓碑
  if (row.host === "edge" && d.host !== "edge") await takeDown({ host: "edge", id: row.id }).catch((e) => log.warn("[landing-pages] 旧的边缘站点没能下线", { err: e instanceof Error ? e.message : String(e) }));
  await syncPageEdge(row);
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
 * 在客户域名上的同时清掉地址并让域名 routesRev + 1；这个钩子跑在回收站的事务里，路径表与应用发布地址的键由 domain_sync 在提交后写（不在事务里写 KV）。
 */
export async function takeDownForTrash(ctx: Context, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: ctx.workspaceId });
  if (!row) return;
  if (!row.publishedVersion) {
    // 下线的页面记着的地址也清掉（让出路径）
    if (row.domainId) await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { domainId: null, path: null });
    return;
  }
  await takeDown({ host: row.host, id: row.id });
  if (row.domainId) {
    const { bumpRoutesRev, queueDomainSync } = await import("../domains/routes.ts");
    await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { publishedVersion: null, publishedUrl: null, domainId: null, path: null, updatedAt: now() });
    await clearNotFoundPage(row.domainId, row.id);
    await bumpRoutesRev(row.domainId);
    await queueDomainSync(row.domainId);
    // 钩子在回收站的事务里：提交后再叫醒定时任务（提交前叫醒看不到这条任务）
    const { kickScheduler } = await import("../engine/scheduler.ts");
    (await import("../db/data-source.ts")).afterCommit(kickScheduler);
  } else await repo(LandingPages).update({ id: row.id, workspaceId: ctx.workspaceId }, { publishedVersion: null, publishedUrl: null, updatedAt: now() });
  await (await import("./edge.ts")).queuePageEdge(row);
  const { forgetHosted } = await import("./hosting.ts");
  await forgetHosted(row.id);
  try {
    const { writePageObject } = await import("./ontology.ts");
    await writePageObject(ctx.workspaceId, row.id);
  } catch (e) {
    log.warn("[landing-pages] 更新本体里的落地页失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 彻底删除前（事务外）：已发布到边缘的先下线（失败就不删，免得留下没人管的线上页面）；在客户域名上的删路由；应用发布地址的键删掉 */
export async function takeDownForPurge(workspaceId: string, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOneBy({ id: pageId, workspaceId });
  if (!row?.publishedVersion) return;
  await takeDown({ host: row.host, id: row.id });
  if (row.domainId) await writeRow({ workspaceId, userId: "", role: "owner", system: true }, row, { publishedVersion: null, publishedUrl: null, domainId: null, path: null });
  else await repo(LandingPages).update({ id: row.id, workspaceId }, { publishedVersion: null, publishedUrl: null, updatedAt: now() });
  await syncPageEdge(row);
  if (row.host === "edge") await (await import("./edge.ts")).coolSlug(row.slug);
}

// ── 删除域名「全部下线」的边缘脚本下线（后台，多节点可恢复）──────────────────

/** 任务种类：键 = 页面 id，payload {}。页面已标成下线（库里），这里给它的边缘脚本写墓碑 */
export const SCRIPT_DOWN_JOB = "lp_script_down";

/** 事务里排：提交后由定时任务给这一页的边缘脚本写墓碑 */
export async function queueScriptDown(workspaceId: string, pageId: string): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, SCRIPT_DOWN_JOB, pageId, schedulerNow(), {} satisfies ScriptDownPayload);
  (await import("../db/data-source.ts")).afterCommit(kickScheduler);
}

/**
 * 一次（payload { down?, attempt? }）：
 *   - 还没写墓碑：页面又上线了（期间被重新发布）→ 结束；平台关了应用发布 → 写不了，结束（记日志）；否则写墓碑；
 *   - 写过墓碑：这期间页面又被发布到边缘 → 按现在的状态重新部署（盖掉刚写的墓碑）；失败按 15 秒起翻倍、上限 5 分钟退避重试（评审 M-5），不丢；
 *     没上线 → 结束。写墓碑本身出错抛出，按定时任务的退避重试。
 */
export async function runScriptDown(workspaceId: string, pageId: string, payload: string | null | undefined): Promise<{ nextRunAt: number | null; payload?: ScriptDownPayload }> {
  let p: ScriptDownPayload = {};
  try {
    p = JSON.parse(payload || "{}") as ScriptDownPayload;
  } catch {
    p = {};
  }
  const live = async () => {
    const r = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, publishedVersion: true, host: true } });
    return !!(r?.publishedVersion && r.host === "edge");
  };
  const { schedulerNow } = await import("../engine/scheduler.ts");
  if (!p.down) {
    if (await live()) return { nextRunAt: null };
    const { platformPublishConfig } = await import("../engine/cloudflare-platform.ts");
    if (!platformPublishConfig()) {
      log.warn("[landing-pages] 平台关了应用发布，边缘脚本没能下线", { pageId });
      return { nextRunAt: null };
    }
    await takeDown({ host: "edge", id: pageId });
    p = { down: true };
  }
  // 写墓碑期间（或之后）页面又被发布到边缘：把它重新部署回去
  if (!(await live())) return { nextRunAt: null };
  try {
    await redeployLive({ workspaceId, userId: "", role: "owner", system: true }, pageId);
    return { nextRunAt: null };
  } catch (e) {
    const attempt = (p.attempt ?? 0) + 1;
    log.warn("[landing-pages] 下线期间页面又上线了，重新部署失败，稍后重试", { pageId, attempt, err: e instanceof Error ? e.message : String(e) });
    return { nextRunAt: schedulerNow() + Math.min(15_000 * 2 ** (attempt - 1), 5 * 60_000), payload: { down: true, attempt } };
  }
}
type ScriptDownPayload = { down?: boolean; attempt?: number };

/** 登记任务种类（server/index.ts 启动时调用；worker 节点认领） */
export async function registerScriptDownJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(SCRIPT_DOWN_JOB, {
    timeoutMs: 60_000,
    async handler(ctx, job) {
      const r = await runScriptDown(ctx.workspaceId, job.key, job.payload);
      return r.payload ? { nextRunAt: r.nextRunAt, payload: r.payload } : { nextRunAt: r.nextRunAt };
    },
  });
}
