// 客户自定义域名的路径表同步与对账（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6、§3.9；第 1 期整改 A2 / A11 / A15 / C2 / C4 / A20）。
//
// 库是唯一数据源，KV 只是由库推导出来的缓存，一个主机一个键 host:<host>：
//   - 发布、下线、改路径、删除页面时，调用方在同一事务里改 landing_pages 并 bumpRoutesRev(domainId)（routesRev + 1），提交后调 syncDomainRoutes；
//   - 一次同步按主机进行：在跨节点锁（publish_locks，键 domain-routes:<host>）里按现在的认领推导整份路径表（RoutesValue）写进 KV，
//     metadata { v: routesRev, h: 值的哈希 }；没人认领就删键。释放 / 彻底删除 / 删工作空间先提交删认领，再同步这个主机（键随之删掉）。
//   - 本进程里同一主机的同步合并排队：最多一个在跑、一个在等，后来的共享在等的那个——它拿到锁之后才推导，包含之前的全部改库。
//   - 跨节点锁 1 秒内拿不到（别的节点在写）就不等：排 domain_sync（平台级、键按主机、payload 每次换序号）并返回 queued，
//     任务跑的时候又有人要求同步会在跑完 1 秒后再跑一次——最后一次改库之后一定还会写一次。KV 不通 / 限流同样排 domain_sync，限流按 retryAfterMs 推迟、不算失败。
//   - 只有持有主机名认领（domain_claims）的域名才写这个键：没通过所有权验证的、被别的工作空间认领的，都不能动它。
//   - domain_reconcile（平台级，每天一次，平台管理「域名健康」可以立即跑）：按前缀枚举 KV 键（listKeys，读 metadata，不逐个读值），
//     与库推导的哈希对不上、没人认领还留着、库里已没有的主机，进同一把主机锁重推导并现读 metadata，确实不一致才写 / 删并计入「修过」；
//     库里登记了、自定义主机名却不在的，排一次 domain_check；区里有、库里没有对应域名的「孤儿主机名」与分发 Worker 的 EDGE_KV 绑定检查
//     一起记进报告（存在任务行的 payload 里），不自动删、不发通知。
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { In, IsNull, MoreThan, Not } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { Assets, DomainClaims, Domains, LandingPages, LandingPageVersions, type DomainRow } from "../db/entities.ts";
import { platformDomainsConfig, platformEdgeKv } from "../engine/cloudflare-platform.ts";
import { ensureJob, getJob, schedulerNow } from "../engine/scheduler.ts";
import { log } from "../log";
import { DOMAIN_MAX_PAGES } from "../../shared/domains/api.ts";
import { pageScriptName } from "../../shared/landing-pages/source.ts";
import { CfDomainError, checkDispatchBinding, isTransient, listHostnames, type DispatchBinding } from "./cloudflare.ts";
import { ALIAS_PREFIX, deleteKey, deleteRoutes, HOST_PREFIX, listKeys, putKey, putRoutes, readKeyMeta, routesKey, SCRIPT_PREFIX, type EdgeKvCf } from "./kv.ts";
import { CHECK_JOB } from "./service.ts";

export const SYNC_JOB = "domain_sync";
export const RECONCILE_JOB = "domain_reconcile";
/** 平台级任务挂在这个「工作空间」名下（同 billing_tick） */
export const RECONCILE_WORKSPACE = "_platform";
export const RECONCILE_KEY = "daily";
const MIN = 60_000;
const DAY = 86_400_000;
/** 非暂时错误（凭据、参数）时 domain_sync 多久后再试 */
const SYNC_RETRY_MS = MIN;
/** 按主机串行写 KV 的跨节点锁：持锁节点崩溃后多久失效（一次写最长约 25 秒：两次 10 秒超时 + 限流内等）；拿不到最多等 1 秒，再拿不到就交给 domain_sync */
const SYNC_LOCK_TTL_MS = 60_000;
const SYNC_LOCK_WAIT_MS = 1_000;
/** 别的节点正在写这个主机时，domain_sync 多久后再试 */
const BUSY_RETRY_MS = 2_000;
/** 刚建不到这么久的自定义主机名不算孤儿（domain_check 建好后、写回库之前的窗口） */
const ORPHAN_GRACE_MS = 60 * MIN;
const RECONCILE_BATCH = 200;
/** 报告里每类主机最多存多少个（另存总数） */
const REPORT_LIST_MAX = 100;

/**
 * KV 里一个主机的路径表（分发 Worker 读，sandbox/cloudflare-dispatch/worker.js）：
 *   routes    路径 → { script: 落地页脚本, noindex: 这一版关闭了搜索引擎收录（sitemap 跳过）, lastmod: 这一版的发布时间 ISO }
 *   notFound  这个域名自己的 404 页（发布在本域名上的某一页的脚本）；没设不写
 *   redirect  整个域名 301 到这个主机（www ↔ 根域）；设了时 routes 为空、不写 notFound
 */
export type RouteEntry = { script: string; noindex?: true; lastmod?: string };
export type RoutesValue = { routes: Record<string, RouteEntry>; notFound?: string; redirect?: string };
/**
 * 域名级的边缘设置（C2 跳转 / C4 自己的 404 页）：domains 行上的字段（批次 2 加列）。derive 默认从行上读同名字段，也可以显式传入。
 *   redirectHost    跳到的主机（小写主机名）
 *   notFoundPageId  用作 404 的落地页 id：必须发布在本域名上，否则不写
 */
export type DomainRouting = { redirectHost?: string | null; notFoundPageId?: string | null };

export type SyncResult =
  | { status: "synced"; v: number; count: number }
  /** 不用写：域名没了 / 在回收站 / 没持有主机名认领 / 还没连上过 / 平台没配自定义域名 */
  | { status: "skipped"; reason: "gone" | "trashed" | "not_claimed" | "not_connected" | "unconfigured" }
  /** 这次没写成，已排 domain_sync 在 retryAt 重试 */
  | { status: "queued"; retryAt: number; code: string };

const quote = (c: string) => getDataSource().driver.escape(c);

/**
 * routesRev + 1（调用方在改 landing_pages 的同一事务里调；之后 syncDomainRoutes 才会把这次改动写进 KV）。
 * 调用方必须保证：改了某个域名下页面的 domainId / path / publishedVersion，就让这个域名 bump 一次。
 */
export async function bumpRoutesRev(domainId: string): Promise<void> {
  await repo(Domains)
    .createQueryBuilder()
    .update()
    .set({ routesRev: () => `${quote("routesRev")} + 1` })
    .where("id = :id", { id: domainId })
    .execute();
}

/** 路径表的哈希（写进 metadata.h，对账按它比，不读值） */
export const routesHash = (v: RoutesValue): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// i18n-ignore：结构 · 跳转目标只收小写主机名
const HOST_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/;
const isoSeconds = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** 这个域名当前该有的路径表（按库推导）；不该有（域名没了、在回收站、没持有认领）返回 skipped 的原因 */
export async function derive(row: DomainRow, edge: DomainRouting = row as DomainRow & DomainRouting): Promise<RoutesValue | Exclude<SyncResult, { status: "synced" | "queued" }>["reason"]> {
  const asset = await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, deletedAt: true } });
  if (!asset) return "gone";
  if (asset.deletedAt) return "trashed";
  const claim = await repo(DomainClaims).findOneBy({ host: row.host });
  if (claim?.domainId !== row.id) return "not_claimed";
  // 还没连上过（等 DNS / 签发中 / 提前签发的证书已就绪但没切 CNAME）：访客还没到 Kumi，不写路径表——连上时（进 active）整份写一次。
  // 对账也按这一条，不会把还没连上的域名当成「缺键」去补写
  if (row.activeAt == null) return "not_connected";
  const redirect = edge.redirectHost?.trim().toLowerCase();
  if (redirect) {
    if (HOST_RE.test(redirect) && redirect !== row.host) return { routes: {}, redirect };
    log.warn("[domains] 域名的跳转目标不合法，没有写进路径表", { domainId: row.id, redirect });
  }
  const pages = await repo(LandingPages).find({
    where: { workspaceId: row.workspaceId, domainId: row.id, publishedVersion: Not(IsNull()), path: Not(IsNull()) },
    select: { id: true, slug: true, path: true, publishedVersion: true },
    order: { path: "ASC" },
  });
  // 页面在回收站的不算（进回收站时会下线；这里再兜一层）
  const live = pages.length ? new Set((await repo(Assets).find({ where: { id: In(pages.map((p) => p.id)), workspaceId: row.workspaceId, deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id)) : new Set<string>();
  // 按路径在 JS 里排序（码点序）：值的序列化与哈希不依赖数据库的排序规则
  const shown = pages
    .filter((p) => live.has(p.id) && p.path)
    .sort((a, b) => (a.path! < b.path! ? -1 : a.path! > b.path! ? 1 : 0))
    .slice(0, DOMAIN_MAX_PAGES);
  if (pages.filter((p) => live.has(p.id)).length > DOMAIN_MAX_PAGES) log.warn("[domains] 域名下已发布页面超过上限，多出的没有写进路径表", { domainId: row.id, max: DOMAIN_MAX_PAGES });
  // 线上那一版的 noindex 与发布时间（版本行上的列，一条查询按 (页面, 版本) 取，分块）
  const meta = new Map<string, { noIndex: number; publishedAt: number | null }>();
  for (let i = 0; i < shown.length; i += 100) {
    const chunk = shown.slice(i, i + 100);
    for (const v of await repo(LandingPageVersions).find({ where: chunk.map((p) => ({ pageId: p.id, version: p.publishedVersion! })), select: { pageId: true, version: true, noIndex: true, publishedAt: true } }))
      meta.set(v.pageId, { noIndex: Number(v.noIndex ?? 0), publishedAt: v.publishedAt == null ? null : Number(v.publishedAt) });
  }
  const routes: Record<string, RouteEntry> = {};
  let notFound: string | undefined;
  for (const p of shown) {
    const m = meta.get(p.id);
    const script = pageScriptName(p.id);
    routes[p.path!] = { script, ...(m?.noIndex ? { noindex: true as const } : {}), ...(m?.publishedAt != null ? { lastmod: isoSeconds(m.publishedAt) } : {}) };
    if (edge.notFoundPageId === p.id) notFound = script;
  }
  if (edge.notFoundPageId && !notFound) log.warn("[domains] 用作 404 的页面没有发布在这个域名上，没有写进路径表", { domainId: row.id, pageId: edge.notFoundPageId });
  return notFound ? { routes, notFound } : { routes };
}

/** 测试用：拿到锁、推导完、写 KV 之前插一段（模拟别的节点这时改库） */
let syncHook: ((stage: "beforePut", domainId: string, v: number) => Promise<void>) | undefined;
export function _setSyncHookForTests(fn: typeof syncHook): void {
  syncHook = fn;
}

/** 跨节点锁被别的节点拿着（或在同一主机的同步里又要求同步）：这次不写，排 domain_sync 稍后再写 */
class SyncBusy extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncBusy";
  }
}

/**
 * 一个主机一次写的结果：holder = 持有认领的域名（没人认领为 null）。
 *   written / deleted  写了这个主机的路径表 / 删了键（没人认领）
 *   unchanged          compare 模式下现读到的 metadata 已经是这份（对账不算修过）
 *   gone / trashed     持有认领的域名没了 / 在回收站：不动 KV
 */
type HostRun = { holder: string | null; outcome: "written" | "deleted" | "unchanged" | "gone" | "trashed"; v?: number; count?: number; notConnected?: true };

/**
 * 同一个 KV 键的同步合并排队（本进程）：最多「一个在跑 + 一个在等」，后来的共享那个在等的结果——在等的那次拿到锁之后才推导，
 * 一定包含它们之前的全部改库。compare（对账用）只有全部等待者都要求时才生效。键：host:<主机>（路径表）、alias:<slug> / script:<脚本>（落地页，server/landing-pages/edge.ts）。
 */
const inflight = new Map<string, { running: Promise<HostRun>; next?: { p: Promise<HostRun>; compare: boolean } }>();
/** 当前调用栈正在为哪些键同步（AsyncLocalStorage）：在同步里又要求同一个键的同步，排队等自己会死锁，改排 domain_sync */
const inRun = new AsyncLocalStorage<ReadonlySet<string>>();

function scheduleKey(key: string, cfg: EdgeKvCf, compare: boolean): Promise<HostRun> {
  if (inRun.getStore()?.has(key)) return Promise.reject(new SyncBusy(`同步 ${key} 时又要求同步它自己`));
  const slot = inflight.get(key);
  if (slot?.next) {
    slot.next.compare &&= compare;
    return slot.next.p;
  }
  const entry = { compare };
  const p: Promise<HostRun> = (slot ? slot.running.catch(() => undefined) : Promise.resolve()).then(() => {
    const s = inflight.get(key);
    if (s?.next?.p === p) {
      s.running = p;
      s.next = undefined;
    }
    return inRun.run(new Set([...(inRun.getStore() ?? []), key]), () => (key.startsWith(HOST_PREFIX) ? hostOnce(key.slice(HOST_PREFIX.length), cfg, entry.compare) : edgeKeyOnce(key, cfg, entry.compare)));
  });
  if (slot) slot.next = Object.assign(entry, { p });
  else inflight.set(key, { running: p });
  void p
    .finally(() => {
      const s = inflight.get(key);
      if (s && s.running === p && !s.next) inflight.delete(key);
    })
    .catch(() => undefined);
  return p;
}

const scheduleHost = (host: string, cfg: EdgeKvCf, compare: boolean) => scheduleKey(routesKey(host), cfg, compare);

const lockOpts = (what: string) => ({
  ttlMs: SYNC_LOCK_TTL_MS,
  waitMs: SYNC_LOCK_WAIT_MS,
  busy: (): never => {
    throw new SyncBusy(`${what} 正在由别的节点写`);
  },
});

/** 键的哈希（写进 metadata.h，对账按它比，不读值） */
const valueHash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/**
 * 在跨节点锁（edge-kv:<键>）里写一次落地页的边缘键：按库推导（server/landing-pages/edge.ts deriveEdgeKey），该有就写、不该有就删。
 * 锁被别的节点拿着、1 秒内拿不到 → SyncBusy。
 */
async function edgeKeyOnce(key: string, cfg: EdgeKvCf, compare: boolean): Promise<HostRun> {
  const { withPublishLock } = await import("../engine/cloudflare-publish.ts");
  const { deriveEdgeKey } = await import("../landing-pages/edge.ts");
  return withPublishLock(
    `edge-kv:${key}`,
    undefined,
    async (): Promise<HostRun> => {
      const value = await deriveEdgeKey(key);
      if (value === null) {
        if (compare && (await readKeyMeta(key, cfg)) === undefined) return { holder: null, outcome: "unchanged" };
        await deleteKey(key, cfg);
        return { holder: null, outcome: "deleted" };
      }
      const h = valueHash(value);
      if (compare && (await readKeyMeta(key, cfg))?.h === h) return { holder: null, outcome: "unchanged" };
      await putKey(key, value, { h }, cfg);
      return { holder: null, outcome: "written" };
    },
    lockOpts(key),
  );
}

/** 在跨节点锁里写一次这个主机：按现在的认领推导（没人认领就删键）。锁被别的节点拿着、1 秒内拿不到 → SyncBusy */
async function hostOnce(host: string, cfg: EdgeKvCf, compare: boolean): Promise<HostRun> {
  const { withPublishLock } = await import("../engine/cloudflare-publish.ts");
  return withPublishLock(
    `domain-routes:${host}`,
    undefined,
    async (): Promise<HostRun> => {
      const claim = await repo(DomainClaims).findOneBy({ host });
      if (!claim) {
        if (compare && (await readKeyMeta(routesKey(host), cfg)) === undefined) return { holder: null, outcome: "unchanged" };
        await deleteRoutes(host, cfg);
        return { holder: null, outcome: "deleted" };
      }
      const row = await repo(Domains).findOne({ where: { id: claim.domainId } });
      const value = row ? await derive(row) : "gone";
      // 持有认领的那一行还没连上过：不该有路径表（有就是残留，删掉）
      if (row && value === "not_connected") {
        if (compare && (await readKeyMeta(routesKey(host), cfg)) === undefined) return { holder: row.id, outcome: "unchanged", notConnected: true };
        await deleteRoutes(host, cfg);
        return { holder: row.id, outcome: "deleted", notConnected: true };
      }
      if (!row || typeof value === "string") return { holder: claim.domainId, outcome: value === "trashed" ? "trashed" : "gone" };
      const h = routesHash(value);
      const count = Object.keys(value.routes).length;
      if (compare && (await readKeyMeta(routesKey(host), cfg))?.h === h) return { holder: row.id, outcome: "unchanged", v: row.routesRev, count };
      await syncHook?.("beforePut", row.id, row.routesRev);
      await putRoutes(host, value, { v: row.routesRev, h }, cfg);
      return { holder: row.id, outcome: "written", v: row.routesRev, count };
    },
    lockOpts(`路径表 ${host}`),
  );
}

/** domain_sync 的键：KV 键可能长过任务键（120），用哈希；KV 键放在 payload 里 */
export const keyJobKey = (key: string) => `k:${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
/** 主机路径表的 domain_sync 任务键 */
export const syncJobKey = (host: string) => keyJobKey(routesKey(host));

/** 排一次这个 KV 键的整份同步（平台级任务，键按 KV 键）：payload 每次都换序号，任务正在跑时又要求同步，跑完 1 秒后再跑一次 */
export async function queueKeySync(key: string, at: number = schedulerNow()): Promise<void> {
  await ensureJob(RECONCILE_WORKSPACE, SYNC_JOB, keyJobKey(key), at, { key, seq: randomUUID() });
}

/** 排一次这个主机的路径表同步 */
export const queueHostSync = (host: string, at: number = schedulerNow()) => queueKeySync(routesKey(host), at);
/** 排一次这个域名所在主机的同步（调用方在事务里改了 landing_pages、又不能在事务里写 KV 时用：例如落地页进回收站的钩子） */
export async function queueDomainSync(domainId: string): Promise<void> {
  const row = await repo(Domains).findOne({ where: { id: domainId }, select: { id: true, host: true } });
  if (row) await queueHostSync(row.host);
}

const retryAtOf = (e: unknown, t: number): number => (e instanceof SyncBusy ? t + BUSY_RETRY_MS : isTransient(e) ? t + Math.max(e.retryAfterMs ?? MIN, 1_000) : t + SYNC_RETRY_MS);
const queuedCode = (e: unknown) => (e instanceof SyncBusy ? "SYNC_BUSY" : (e as CfDomainError).code);

/** 同步这个主机（释放 / 彻底删除 / 删工作空间提交了删认领之后调：没人认领就删键）。出错不抛，排 domain_sync */
export async function syncHostRoutes(host: string): Promise<"done" | "queued" | "unconfigured"> {
  const cfg = platformDomainsConfig();
  if (!cfg) return "unconfigured";
  try {
    await scheduleHost(host, cfg, false);
    return "done";
  } catch (e) {
    if (!(e instanceof CfDomainError) && !(e instanceof SyncBusy)) throw e;
    await queueHostSync(host, retryAtOf(e, schedulerNow()));
    log.warn("[domains] 路径表没写成，稍后重试", { host, code: queuedCode(e) });
    return "queued";
  }
}

/**
 * 把这个域名的路径表按库整份写进 KV（同一主机的同步合并排队、跨节点串行）。KV 出错或别的节点正在写时不抛：
 * 排 domain_sync 并返回 queued（调用方据此提示「稍后生效」）；数据库错误照常抛出。
 */
export async function syncDomainRoutes(domainId: string): Promise<SyncResult> {
  const cfg = platformDomainsConfig();
  if (!cfg) return { status: "skipped", reason: "unconfigured" };
  const row = await repo(Domains).findOne({ where: { id: domainId }, select: { id: true, host: true, workspaceId: true } });
  if (!row) return { status: "skipped", reason: "gone" };
  let r: HostRun;
  try {
    r = await scheduleHost(row.host, cfg, false);
  } catch (e) {
    if (!(e instanceof CfDomainError) && !(e instanceof SyncBusy)) throw e;
    const retryAt = retryAtOf(e, schedulerNow());
    await queueHostSync(row.host, retryAt);
    log.warn("[domains] 路径表没写成，稍后重试", { domainId, code: queuedCode(e), retryAt });
    return { status: "queued", retryAt, code: queuedCode(e) };
  }
  if (r.holder === row.id) {
    if (r.outcome === "gone" || r.outcome === "trashed") return { status: "skipped", reason: r.outcome };
    if (r.notConnected) return { status: "skipped", reason: "not_connected" };
    return { status: "synced", v: r.v!, count: r.count! };
  }
  // 不是这个主机的持有者：自己在回收站就说 trashed，否则 not_claimed（持有者的路径表已经按它的库写好）
  const asset = await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, deletedAt: true } });
  return { status: "skipped", reason: !asset ? "gone" : asset.deletedAt ? "trashed" : "not_claimed" };
}

/** 一个 KV 键该用哪份配置：主机路径表要配了客户域名；落地页的 alias: / script: 只要边缘 KV */
const cfgFor = (key: string): EdgeKvCf | undefined => (key.startsWith(HOST_PREFIX) ? platformDomainsConfig() : platformEdgeKv());

/**
 * 同步一个落地页边缘键（alias:<slug> / script:<脚本>，server/landing-pages/edge.ts）：按库推导写或删。KV 出错或别的节点正在写时不抛：
 * 排 domain_sync 并返回 queued；没配边缘 KV 返回 unconfigured；数据库错误照常抛出。
 */
export async function syncKey(key: string): Promise<{ status: "synced" | "unconfigured" } | { status: "queued"; retryAt: number }> {
  const cfg = cfgFor(key);
  if (!cfg) return { status: "unconfigured" };
  try {
    await scheduleKey(key, cfg, false);
    return { status: "synced" };
  } catch (e) {
    if (!(e instanceof CfDomainError) && !(e instanceof SyncBusy)) throw e;
    const retryAt = retryAtOf(e, schedulerNow());
    await queueKeySync(key, retryAt);
    log.warn("[edge] 边缘键没写成，稍后重试", { key, code: queuedCode(e), retryAt });
    return { status: "queued", retryAt };
  }
}

/** domain_sync 任务一次（键按 KV 键，payload.key）：写成或不用写 → 结束；暂时不通 / 别的节点在写 → 推迟（不算失败）；其它错误抛出，按定时任务的退避 */
export async function runSyncJob(payload: string | null | undefined): Promise<number | null> {
  let key = "";
  try {
    key = String((JSON.parse(payload || "{}") as { key?: unknown }).key ?? "");
  } catch {
    key = "";
  }
  if (!key) return null;
  const cfg = cfgFor(key);
  if (!cfg) return null;
  try {
    await scheduleKey(key, cfg, false);
    return null;
  } catch (e) {
    if (e instanceof SyncBusy || isTransient(e)) return retryAtOf(e, schedulerNow());
    throw e;
  }
}

// ---------------------------------------------------------------- 对账

/** 分发 Worker 绑定检查的结论；unknown = 这次没能检查（暂时不通 / 凭据） */
export type BindingStatus = DispatchBinding | "unknown";

export type ReconcileReport = {
  /** 对账开始、结束的时间 */
  startedAt: number;
  finishedAt: number;
  /** 查过的域名行 */
  checked: number;
  /** KV 重写或删除的主机（锁里现读后确实不一致的；最多 REPORT_LIST_MAX 个，总数在 counts） */
  repaired: string[];
  /** 区里有、库里没有对应域名的自定义主机名（不自动删） */
  orphans: string[];
  /** 库里登记了、区里却不在的自定义主机名（已排 domain_check） */
  missing: string[];
  counts: { repaired: number; orphans: number; missing: number; repairedKeys: number };
  /** 落地页的边缘键（alias:<slug> / script:<脚本>）重写或删除的（锁里现读后确实不一致的；最多 REPORT_LIST_MAX 个） */
  repairedKeys: string[];
  /** 分发 Worker 的 EDGE_KV 绑定 */
  binding: BindingStatus;
  /** 这次对账没处理成的（KV / 区 / 绑定检查暂时不通、别的节点正在写），下次再对 */
  errors: number;
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 落地页边缘键对账：按前缀枚举 alias: / script: 键（带 metadata.h），与库推导的（server/landing-pages/edge.ts expectedEdgeKeys）比哈希；
 * 对不上、库里该有却没有、KV 里有库里却不该有的，进同一把键锁重推导并现读 metadata，确实不一致才写 / 删并记进 repaired。返回这次的错误数。
 */
async function reconcileEdgeKeys(kv: EdgeKvCf, repaired: string[]): Promise<number> {
  let listed: Map<string, Record<string, unknown> | null>;
  try {
    listed = new Map([...(await listKeys(ALIAS_PREFIX, kv)), ...(await listKeys(SCRIPT_PREFIX, kv))].map((k) => [k.name, k.metadata]));
  } catch (e) {
    log.warn("[edge] 对账：列落地页边缘键失败", { err: errText(e) });
    return 1;
  }
  const { expectedEdgeKeys } = await import("../landing-pages/edge.ts");
  const suspects = new Set<string>();
  const wanted = new Set<string>();
  for await (const [key, value] of expectedEdgeKeys()) {
    wanted.add(key);
    if (listed.get(key)?.h !== valueHash(value)) suspects.add(key);
  }
  for (const key of listed.keys()) if (!wanted.has(key)) suspects.add(key);
  let errors = 0;
  for (const key of [...suspects].sort())
    try {
      const r = await scheduleKey(key, kv, true);
      if (r.outcome === "written" || r.outcome === "deleted") repaired.push(key);
    } catch (e) {
      if (!(e instanceof CfDomainError) && !(e instanceof SyncBusy)) throw e;
      errors++;
      await queueKeySync(key, retryAtOf(e, schedulerNow()));
    }
  return errors;
}

/** 对账一次（domain_reconcile 的处理函数；测试直接调） */
export async function reconcileDomains(): Promise<ReconcileReport | null> {
  const kv = platformEdgeKv();
  if (!kv) return null;
  const t = schedulerNow();
  const repairedKeys: string[] = [];
  let errors = 0;
  const cfg = platformDomainsConfig();
  if (!cfg) {
    // 没配客户域名：对落地页的边缘键，并检查分发 Worker 绑着边缘 KV（应用发布地址也靠它，评审 M-8）
    let binding: BindingStatus = "unknown";
    try {
      binding = await checkDispatchBinding(kv);
    } catch (e) {
      errors++;
      log.warn("[edge] 对账：读分发 Worker 的绑定失败", { err: errText(e) });
    }
    errors += await reconcileEdgeKeys(kv, repairedKeys);
    repairedKeys.sort();
    return { startedAt: t, finishedAt: schedulerNow(), checked: 0, repaired: [], orphans: [], missing: [], counts: { repaired: 0, orphans: 0, missing: 0, repairedKeys: repairedKeys.length }, repairedKeys: repairedKeys.slice(0, REPORT_LIST_MAX), binding, errors };
  }
  const repaired: string[] = [];
  const orphans: string[] = [];
  const missing: string[] = [];
  let checked = 0;
  let binding: BindingStatus = "unknown";
  try {
    binding = await checkDispatchBinding(cfg);
  } catch (e) {
    errors++;
    log.warn("[domains] 对账：读分发 Worker 的绑定失败", { err: errText(e) });
  }
  // 区里的自定义主机名（先列，免得对账期间新建的被误判成孤儿；新建的另有宽限期）
  let zone: Awaited<ReturnType<typeof listHostnames>> | undefined;
  try {
    zone = await listHostnames(cfg);
  } catch (e) {
    errors++;
    log.warn("[domains] 对账：列自定义主机名失败，这次只对 KV", { err: errText(e) });
  }
  // KV 里全部 host: 键与写入时的 metadata（列不出来这次就不对 KV）
  let keys: Map<string, Record<string, unknown> | null> | undefined;
  try {
    keys = new Map((await listKeys(HOST_PREFIX, cfg)).map((k) => [k.name.slice(HOST_PREFIX.length), k.metadata]));
  } catch (e) {
    errors++;
    log.warn("[domains] 对账：列路径表的键失败，这次只对自定义主机名", { err: errText(e) });
  }
  const zoneIds = new Set(zone?.map((h) => h.id));
  const known = new Map<string, string>(); // 自定义主机名 id → 主机
  const seen = new Set<string>(); // 库里出现过的主机
  const suspects = new Set<string>(); // 列出来的 metadata 和库对不上的主机：进锁现读后再修
  let cursor = "";
  for (;;) {
    const rows = await repo(Domains).find({ where: cursor ? { id: MoreThan(cursor) } : {}, order: { id: "ASC" }, take: RECONCILE_BATCH });
    if (!rows.length) break;
    cursor = rows[rows.length - 1]!.id;
    const claims = new Map((await repo(DomainClaims).find({ where: { host: In([...new Set(rows.map((r) => r.host))]) } })).map((c) => [c.host, c.domainId]));
    for (const row of rows) {
      checked++;
      seen.add(row.host);
      // 只认持有认领那一行登记的主机名（主机名只属于认领方；别的行留着的旧引用不算「库里有」）
      if (row.cfHostnameId && claims.get(row.host) === row.id) known.set(row.cfHostnameId, row.host);
      if (keys) {
        const holder = claims.get(row.host);
        if (holder === row.id) {
          const want = await derive(row);
          if (typeof want !== "string" ? keys.get(row.host)?.h !== routesHash(want) : want === "not_connected" && keys.has(row.host)) suspects.add(row.host);
        } else if (holder === undefined && keys.has(row.host)) suspects.add(row.host);
      }
      // 库里登记了自定义主机名、区里却不在：排一次检测，由状态机按名重建
      if (zone && row.cfHostnameId && claims.get(row.host) === row.id && !zoneIds.has(row.cfHostnameId)) {
        missing.push(row.host);
        await ensureJob(row.workspaceId, CHECK_JOB, row.id, t);
      }
    }
  }
  // 库里已经没有任何域名行的主机还留着键
  for (const host of keys?.keys() ?? []) if (!seen.has(host)) suspects.add(host);
  // 进同一把主机锁、按现在的认领重推导并现读 metadata：确实不一致才写 / 删，才算修过
  for (const host of [...suspects].sort())
    try {
      const r = await scheduleHost(host, cfg, true);
      if (r.outcome === "written" || r.outcome === "deleted") repaired.push(host);
    } catch (e) {
      if (!(e instanceof CfDomainError) && !(e instanceof SyncBusy)) throw e;
      errors++;
      await queueHostSync(host, retryAtOf(e, schedulerNow()));
    }
  // 落地页的边缘键（alias: / script:）
  errors += await reconcileEdgeKeys(kv, repairedKeys);
  if (zone) for (const h of zone) if (known.get(h.id) !== h.hostname && (h.createdAt == null || t - h.createdAt >= ORPHAN_GRACE_MS)) orphans.push(h.hostname);
  for (const list of [repaired, orphans, missing]) list.sort();
  const report: ReconcileReport = {
    startedAt: t,
    finishedAt: schedulerNow(),
    checked,
    repaired: repaired.slice(0, REPORT_LIST_MAX),
    orphans: orphans.slice(0, REPORT_LIST_MAX),
    missing: missing.slice(0, REPORT_LIST_MAX),
    counts: { repaired: repaired.length, orphans: orphans.length, missing: missing.length, repairedKeys: repairedKeys.length },
    repairedKeys: repairedKeys.sort().slice(0, REPORT_LIST_MAX),
    binding,
    errors,
  };
  if (repaired.length || repairedKeys.length || missing.length || orphans.length || errors || binding !== "ok") log.warn("[domains] 对账结果", { ...report, orphans: report.orphans.slice(0, 50) });
  return report;
}

/** 确保平台级的对账任务在（server/index.ts 启动时调；已有就不动，不会因为重启把它提前） */
export async function ensureReconcileJob(): Promise<void> {
  if (!platformEdgeKv()) return;
  if (await getJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY)) return;
  await ensureJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY, schedulerNow() + 10 * MIN);
}

/** 平台管理「立即对账」：把任务提前到现在（任务正在跑就不动，跑完照常排下一次） */
export async function reconcileNow(): Promise<void> {
  await ensureJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY, schedulerNow());
}

/** domain_reconcile 一次：对账，报告写回任务行的 payload（平台管理「域名健康」读它），明天再跑 */
export async function runReconcileJob(): Promise<{ nextRunAt: number; payload: { report: ReconcileReport | null } }> {
  const report = await reconcileDomains();
  return { nextRunAt: schedulerNow() + DAY, payload: { report } };
}

/** 平台管理「域名健康」：最近一次对账报告、任务状态 */
export type DomainHealth = {
  configured: boolean;
  report: ReconcileReport | null;
  /** 对账正在跑，或已提前到现在、等着被认领 */
  running: boolean;
  nextRunAt: number | null;
  /** 上一次对账任务本身出错（不是报告里的问题） */
  lastError: string | null;
};

export async function domainHealth(): Promise<DomainHealth> {
  const configured = !!platformDomainsConfig();
  const job = await getJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY);
  let report: ReconcileReport | null = null;
  try {
    report = (JSON.parse(job?.payload || "{}") as { report?: ReconcileReport | null }).report ?? null;
  } catch {
    report = null;
  }
  const next = job ? Number(job.nextRunAt) : null;
  return { configured, report, running: !!job && (job.status === "running" || (next !== null && next <= schedulerNow())), nextRunAt: next, lastError: job?.lastError ?? null };
}
