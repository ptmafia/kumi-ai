// 客户自定义域名的路径表同步与对账（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6、§3.9；第 1 期整改 A2 / A11 / A15 / C2 / C4）。
//
// 库是唯一数据源，KV 只是由库推导出来的缓存：
//   - 发布、下线、改路径、删除页面时，调用方在同一事务里改 landing_pages 并 bumpRoutesRev(domainId)（routesRev + 1），提交后调 syncDomainRoutes；
//   - syncDomainRoutes 从库里读出这个域名当前全部已发布页面，推导整份路径表（RoutesValue）写进 KV 键 host:<host>，metadata { v: routesRev, h: 值的哈希 }。
//   - 同一个域名的同步按域名串行（进程内排队 + publish_locks 跨节点锁，withPublishLock）：每次都在拿到锁之后才推导，
//     最后一次改库（bump）之后的那次同步一定最后写，KV 里最后一份就是最新的——不靠「版本变了再写一轮」的有限次重试。
//   - 只有持有主机名认领（domain_claims）的域名才写 KV：没通过所有权验证的、被别的工作空间认领的，都不能动 host:<host> 这个键。
//   - 失败（KV 不通 / 限流 / 等锁超时 / 其它错误）排 domain_sync 任务（键 = 域名 id）重试：限流按 retryAfterMs 推迟，不算失败。
//   - domain_reconcile（平台级，每天一次，平台管理「域名健康」可以立即跑）：按前缀枚举 KV 键（listKeys，读 metadata，不逐个读值），
//     与库推导的哈希不一致就重写，没人认领的键删掉；库里登记了、自定义主机名却不在的，排一次 domain_check；
//     区里有、库里没有对应域名的「孤儿主机名」与分发 Worker 的 DOMAINS 绑定检查一起记进报告（存在任务行的 payload 里），不自动删、不发通知。
import { createHash, randomUUID } from "node:crypto";
import { In, IsNull, MoreThan, Not } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { Assets, DomainClaims, Domains, LandingPages, LandingPageVersions, type DomainRow } from "../db/entities.ts";
import { platformDomainsConfig } from "../engine/cloudflare-platform.ts";
import { ensureJob, getJob, schedulerNow } from "../engine/scheduler.ts";
import { log } from "../log";
import { DOMAIN_MAX_PAGES } from "../../shared/domains/api.ts";
import { edgeScriptName } from "../../shared/landing-pages/source.ts";
import { CfDomainError, checkDispatchBinding, isTransient, listHostnames, type DispatchBinding, type DomainsCf } from "./cloudflare.ts";
import { deleteRoutes, HOST_PREFIX, listKeys, putRoutes } from "./kv.ts";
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
/** 按域名串行写 KV 的锁：持锁节点崩溃后多久失效（一次同步最长约 25 秒：两次 10 秒超时 + 限流内等），别人最多等多久 */
const SYNC_LOCK_TTL_MS = 60_000;
const SYNC_LOCK_WAIT_MS = 30_000;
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
  /** 不用写：域名没了 / 在回收站 / 没持有主机名认领 / 平台没配自定义域名 */
  | { status: "skipped"; reason: "gone" | "trashed" | "not_claimed" | "unconfigured" }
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
  const shown = pages.filter((p) => live.has(p.id) && p.path).slice(0, DOMAIN_MAX_PAGES);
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
    const script = edgeScriptName(p.slug);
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

/** 同一个域名的写串行：进程内排队 + 跨节点锁（publish_locks）。等锁超时按「暂时不通」抛出，由调用方排 domain_sync */
async function withRoutesLock<T>(domainId: string, fn: () => Promise<T>): Promise<T> {
  const { withPublishLock } = await import("../engine/cloudflare-publish.ts");
  return withPublishLock(`domain-routes:${domainId}`, undefined, fn, {
    ttlMs: SYNC_LOCK_TTL_MS,
    waitMs: SYNC_LOCK_WAIT_MS,
    busy: () => {
      throw new CfDomainError("CF_UNAVAILABLE", "路径表正在由别的节点写，稍后再写");
    },
  });
}

/** 一次同步（不排任务；KV 出错原样抛出）。handoff：写完发现认领换了人，放锁后转给新持有者再同步一次（只转一层） */
async function syncOnce(domainId: string, cfg: DomainsCf, handoff = true): Promise<SyncResult> {
  let next: string | undefined;
  const result = await withRoutesLock(domainId, async (): Promise<SyncResult> => {
    const row = await repo(Domains).findOne({ where: { id: domainId } });
    if (!row) return { status: "skipped", reason: "gone" };
    const value = await derive(row);
    if (typeof value === "string") return { status: "skipped", reason: value };
    await syncHook?.("beforePut", domainId, row.routesRev);
    await putRoutes(row.host, value, { v: row.routesRev, h: routesHash(value) }, cfg);
    // 再看认领：推导之后主机名被释放或换了持有者，这次写进去的就不该留着——有新持有者按它的库重写，没人持有就删
    const holder = await repo(DomainClaims).findOneBy({ host: row.host });
    if (holder?.domainId !== row.id) {
      if (holder) next = holder.domainId;
      else await deleteRoutes(row.host, cfg);
      return { status: "skipped", reason: "not_claimed" };
    }
    return { status: "synced", v: row.routesRev, count: Object.keys(value.routes).length };
  });
  if (next && handoff) await syncOnce(next, cfg, false);
  return result;
}

/** 排一次整份同步（调用方在事务里改了 landing_pages、又不能在事务里写 KV 时用：例如落地页进回收站的钩子），任务提交后由定时任务写 */
export async function queueDomainSync(workspaceId: string, domainId: string): Promise<void> {
  await queueSync(workspaceId, domainId, schedulerNow());
}

async function queueSync(workspaceId: string, domainId: string, at: number): Promise<void> {
  // payload 每次都变：任务正在跑时又要求同步，跑完不删、稍后再跑一次（scheduler 的 rerunDelayMs 规则）
  await ensureJob(workspaceId, SYNC_JOB, domainId, at, { seq: randomUUID() });
}

const retryAtOf = (e: unknown, t: number): number => (isTransient(e) ? t + Math.max(e.retryAfterMs ?? MIN, 1_000) : t + SYNC_RETRY_MS);

/**
 * 把这个域名的路径表按库整份写进 KV。KV 出错不抛：排 domain_sync 重试并返回 queued（调用方据此提示「稍后生效」）；数据库错误照常抛出。
 */
export async function syncDomainRoutes(domainId: string): Promise<SyncResult> {
  const cfg = platformDomainsConfig();
  if (!cfg) return { status: "skipped", reason: "unconfigured" };
  try {
    return await syncOnce(domainId, cfg);
  } catch (e) {
    if (!(e instanceof CfDomainError)) throw e;
    const t = schedulerNow();
    const retryAt = retryAtOf(e, t);
    const ws = (await repo(Domains).findOne({ where: { id: domainId }, select: { id: true, workspaceId: true } }))?.workspaceId;
    if (ws) await queueSync(ws, domainId, retryAt);
    log.warn("[domains] 路径表没写成，稍后重试", { domainId, code: e.code, retryAt });
    return { status: "queued", retryAt, code: e.code };
  }
}

/** domain_sync 任务一次：写成或不用写 → 结束；暂时不通按 retryAfterMs 推迟（不算失败）；其它错误抛出，按定时任务的失败重试与退避 */
export async function runSyncJob(domainId: string): Promise<number | null> {
  const cfg = platformDomainsConfig();
  if (!cfg) return null;
  try {
    await syncOnce(domainId, cfg);
    return null;
  } catch (e) {
    if (isTransient(e)) return retryAtOf(e, schedulerNow());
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
  /** KV 重写或删除的主机（最多 REPORT_LIST_MAX 个，总数在 counts） */
  repaired: string[];
  /** 区里有、库里没有对应域名的自定义主机名（不自动删） */
  orphans: string[];
  /** 库里登记了、区里却不在的自定义主机名（已排 domain_check） */
  missing: string[];
  counts: { repaired: number; orphans: number; missing: number };
  /** 分发 Worker 的 DOMAINS 绑定 */
  binding: BindingStatus;
  /** 这次对账没处理成的（KV / 区 / 绑定检查暂时不通），下次再对 */
  errors: number;
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 对账一次（domain_reconcile 的处理函数；测试直接调） */
export async function reconcileDomains(): Promise<ReconcileReport | null> {
  const cfg = platformDomainsConfig();
  if (!cfg) return null;
  const t = schedulerNow();
  const repaired: string[] = [];
  const orphans: string[] = [];
  const missing: string[] = [];
  let checked = 0;
  let errors = 0;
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
  /** 没人认领这个主机名，KV 却还在（释放时删 KV 失败、域名行已删等）：删掉。认领现查，被别的域名认领的由那个域名自己对 */
  const dropIfUnclaimed = async (host: string) => {
    if (await repo(DomainClaims).findOneBy({ host })) return;
    await deleteRoutes(host, cfg);
    repaired.push(host);
  };
  let cursor = "";
  for (;;) {
    const rows = await repo(Domains).find({ where: cursor ? { id: MoreThan(cursor) } : {}, order: { id: "ASC" }, take: RECONCILE_BATCH });
    if (!rows.length) break;
    cursor = rows[rows.length - 1]!.id;
    const claims = new Map((await repo(DomainClaims).find({ where: { host: In([...new Set(rows.map((r) => r.host))]) } })).map((c) => [c.host, c.domainId]));
    for (const row of rows) {
      checked++;
      seen.add(row.host);
      if (row.cfHostnameId) known.set(row.cfHostnameId, row.host);
      if (keys)
        try {
          const want = await derive(row);
          if (typeof want !== "string") {
            // 哈希不一致、没有这个键、写时没带 metadata：都按库重写
            if (keys.get(row.host)?.h !== routesHash(want)) {
              const r = await syncDomainRoutes(row.id);
              if (r.status === "synced") repaired.push(row.host);
              else if (r.status === "queued") errors++;
            }
          } else if (keys.has(row.host)) await dropIfUnclaimed(row.host);
        } catch (e) {
          if (!(e instanceof CfDomainError)) throw e;
          errors++;
        }
      // 库里登记了自定义主机名、区里却不在：排一次检测，由状态机按名重建
      if (zone && row.cfHostnameId && claims.get(row.host) === row.id && !zoneIds.has(row.cfHostnameId)) {
        missing.push(row.host);
        // 同 service.ts scheduleCheck：任务行不在时带上计时起点
        const fresh = !(await getJob(row.workspaceId, CHECK_JOB, row.id));
        await ensureJob(row.workspaceId, CHECK_JOB, row.id, t, fresh ? { since: t } : undefined);
      }
    }
  }
  // 库里已经没有任何域名行的主机还留着键
  for (const host of keys?.keys() ?? [])
    if (!seen.has(host))
      try {
        await dropIfUnclaimed(host);
      } catch (e) {
        if (!(e instanceof CfDomainError)) throw e;
        errors++;
      }
  if (zone) for (const h of zone) if (known.get(h.id) !== h.hostname && (h.createdAt == null || t - h.createdAt >= ORPHAN_GRACE_MS)) orphans.push(h.hostname);
  for (const list of [repaired, orphans, missing]) list.sort();
  const report: ReconcileReport = {
    startedAt: t,
    finishedAt: schedulerNow(),
    checked,
    repaired: repaired.slice(0, REPORT_LIST_MAX),
    orphans: orphans.slice(0, REPORT_LIST_MAX),
    missing: missing.slice(0, REPORT_LIST_MAX),
    counts: { repaired: repaired.length, orphans: orphans.length, missing: missing.length },
    binding,
    errors,
  };
  if (repaired.length || missing.length || orphans.length || errors || binding !== "ok") log.warn("[domains] 对账结果", { ...report, orphans: report.orphans.slice(0, 50) });
  return report;
}

/** 确保平台级的对账任务在（server/index.ts 启动时调；已有就不动，不会因为重启把它提前） */
export async function ensureReconcileJob(): Promise<void> {
  if (!platformDomainsConfig()) return;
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
