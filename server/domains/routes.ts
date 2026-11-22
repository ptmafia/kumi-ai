// 客户自定义域名的路径表同步与对账（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6、§3.9；计划 Task 4）。
//
// 库是唯一数据源，KV 只是由库推导出来的缓存：
//   - 发布、下线、改路径、删除页面时，调用方在同一事务里改 landing_pages 并 bumpRoutesRev(domainId)（routesRev + 1），提交后调 syncDomainRoutes；
//   - syncDomainRoutes 每次从库里读出这个域名当前全部已发布页面，生成整份 { v: routesRev, ws, routes: { "/": "lp-…" }, notFound: null } 写进 KV。
//     写之前再读一次 routesRev：变了（别的节点又改了）就重读重写；写完再读一次：还是变了就再写一轮（顺序颠倒的旧值由后一轮覆盖）。
//     因为每次都是整份推导，两个节点同时发布同一域名下的两页，最后写进去的那份一定包含两条路由。
//   - 只有持有主机名认领（domain_claims）的域名才写 KV：没通过所有权验证的、被别的工作空间认领的，都不能动 host:<host> 这个键。
//   - 失败（KV 不通 / 限流 / 其它错误）排 domain_sync 任务（键 = 域名 id）重试：限流按 retryAfterMs 推迟，不算失败；
//     真实 KV 同一个键每秒最多写 1 次，并发发布撞上 429 就交给任务稍后整份重写。
//   - domain_reconcile（平台级，每天一次）：比对库、KV、自定义主机名三方——KV 与库推导的不一致就重写，没人认领的主机名还留着 KV 就删；
//     库里登记了、自定义主机名却不在的，排一次 domain_check 让状态机重建；区里有、库里没有对应域名的「孤儿主机名」只记日志并通知平台管理员（不自动删）。
import { createHash, randomUUID } from "node:crypto";
import { In, IsNull, MoreThan, Not } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { Assets, DomainClaims, Domains, LandingPages, Memberships, type DomainRow } from "../db/entities.ts";
import { notify } from "../assets/notifications.ts";
import { platformDomainsConfig } from "../engine/cloudflare-platform.ts";
import { ensureJob, getJob, schedulerNow } from "../engine/scheduler.ts";
import { log } from "../log";
import { DOMAIN_MAX_PAGES } from "../../shared/domains/api.ts";
import { edgeScriptName } from "../../shared/landing-pages/source.ts";
import { CfDomainError, isTransient, listHostnames, type DomainsCf } from "./cloudflare.ts";
import { deleteRoutes, putRoutes, readRoutes } from "./kv.ts";
import { CHECK_JOB, wsHash } from "./service.ts";

export const SYNC_JOB = "domain_sync";
export const RECONCILE_JOB = "domain_reconcile";
/** 平台级任务挂在这个「工作空间」名下（同 billing_tick） */
export const RECONCILE_WORKSPACE = "_platform";
const RECONCILE_KEY = "daily";
const MIN = 60_000;
const DAY = 86_400_000;
/** 同步里「写之前 / 写完发现版本又变了」最多重来几轮；还在变就交给 domain_sync 稍后再写 */
const SYNC_ROUNDS = 4;
/** 非暂时错误（凭据、参数）时 domain_sync 多久后再试 */
const SYNC_RETRY_MS = MIN;
/** 刚建不到这么久的自定义主机名不算孤儿（domain_check 建好后、写回库之前的窗口） */
const ORPHAN_GRACE_MS = 60 * MIN;
const RECONCILE_BATCH = 200;

/** KV 里一个主机的路径表（分发 Worker 读，sandbox/cloudflare-dispatch/worker.js） */
export type RoutesValue = { v: number; ws: string; routes: Record<string, string>; notFound: null };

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

const revOf = async (id: string): Promise<number | null> => (await repo(Domains).findOne({ where: { id }, select: { id: true, routesRev: true } }))?.routesRev ?? null;

/** 这个域名当前该有的路径表（按库推导）；不该有（域名没了、在回收站、没持有认领）返回 skipped 的原因 */
async function derive(row: DomainRow): Promise<RoutesValue | Exclude<SyncResult, { status: "synced" | "queued" }>["reason"]> {
  const asset = await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, deletedAt: true } });
  if (!asset) return "gone";
  if (asset.deletedAt) return "trashed";
  const claim = await repo(DomainClaims).findOneBy({ host: row.host });
  if (claim?.domainId !== row.id) return "not_claimed";
  const pages = await repo(LandingPages).find({
    where: { workspaceId: row.workspaceId, domainId: row.id, publishedVersion: Not(IsNull()), path: Not(IsNull()) },
    select: { id: true, slug: true, path: true },
    order: { path: "ASC" },
  });
  // 页面在回收站的不算（进回收站时会下线；这里再兜一层）
  const live = pages.length ? new Set((await repo(Assets).find({ where: { id: In(pages.map((p) => p.id)), workspaceId: row.workspaceId, deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id)) : new Set<string>();
  const routes: Record<string, string> = {};
  let n = 0;
  for (const p of pages) {
    if (!live.has(p.id) || !p.path) continue;
    if (++n > DOMAIN_MAX_PAGES) {
      log.warn("[domains] 域名下已发布页面超过上限，多出的没有写进路径表", { domainId: row.id, max: DOMAIN_MAX_PAGES });
      break;
    }
    routes[p.path] = edgeScriptName(p.slug);
  }
  return { v: row.routesRev, ws: wsHash(row.workspaceId), routes, notFound: null };
}

/** 测试用：在推导完（derived）、写 KV 之前（beforePut）插一段，模拟别的节点在这两个时刻改库 */
let syncHook: ((stage: "derived" | "beforePut", domainId: string, v: number) => Promise<void>) | undefined;
export function _setSyncHookForTests(fn: typeof syncHook): void {
  syncHook = fn;
}

/** 一轮同步（不排任务；KV 出错原样抛出）。handoff：写完发现认领换了人，转给新持有者再同步一次（只转一层） */
async function syncOnce(domainId: string, cfg: DomainsCf, handoff = true): Promise<SyncResult> {
  for (let round = 0; round < SYNC_ROUNDS; round++) {
    const row = await repo(Domains).findOne({ where: { id: domainId } });
    if (!row) return { status: "skipped", reason: "gone" };
    const value = await derive(row);
    if (typeof value === "string") return { status: "skipped", reason: value };
    await syncHook?.("derived", domainId, value.v);
    // 写之前：读到的版本已经过时（推导期间别的节点又改了）就重读重写
    if ((await revOf(domainId)) !== value.v) continue;
    await syncHook?.("beforePut", domainId, value.v);
    await putRoutes(row.host, value, cfg);
    // 写完：版本还是这一版才算数；变了说明有更新的改动，可能被这次的旧值盖住，再写一轮
    if ((await revOf(domainId)) !== value.v) continue;
    // 再看认领：推导之后主机名被释放或换了持有者，这次写进去的就不该留着——有新持有者按它的库重写，没人持有就删
    const holder = await repo(DomainClaims).findOneBy({ host: row.host });
    if (holder?.domainId !== row.id) {
      if (holder && handoff) await syncOnce(holder.domainId, cfg, false);
      else if (!holder) await deleteRoutes(row.host, cfg);
      return { status: "skipped", reason: "not_claimed" };
    }
    return { status: "synced", v: value.v, count: Object.keys(value.routes).length };
  }
  throw new CfDomainError("CF_UNAVAILABLE", "路径表版本一直在变，稍后再写");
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

const sameValue = (a: unknown, b: RoutesValue): boolean => {
  if (!a || typeof a !== "object") return false;
  const x = a as Partial<RoutesValue>;
  if (x.v !== b.v || x.ws !== b.ws || (x.notFound ?? null) !== b.notFound || !x.routes || typeof x.routes !== "object") return false;
  const ka = Object.keys(x.routes);
  return ka.length === Object.keys(b.routes).length && ka.every((k) => x.routes![k] === b.routes[k]);
};

export type ReconcileReport = {
  checked: number;
  /** KV 重写或删除的主机 */
  repaired: string[];
  /** 区里有、库里没有对应域名的自定义主机名（不自动删） */
  orphans: string[];
  /** 库里登记了、区里却不在的自定义主机名（已排 domain_check） */
  missing: string[];
  /** 这次对账没处理成的（KV / 区暂时不通），下次再对 */
  errors: number;
};

/** 对账一次（domain_reconcile 的处理函数；测试直接调） */
export async function reconcileDomains(): Promise<ReconcileReport> {
  const report: ReconcileReport = { checked: 0, repaired: [], orphans: [], missing: [], errors: 0 };
  const cfg = platformDomainsConfig();
  if (!cfg) return report;
  const t = schedulerNow();
  // 区里的自定义主机名（先列，免得对账期间新建的被误判成孤儿；新建的另有宽限期）
  let zone: Awaited<ReturnType<typeof listHostnames>> | undefined;
  try {
    zone = await listHostnames(cfg);
  } catch (e) {
    report.errors++;
    log.warn("[domains] 对账：列自定义主机名失败，这次只对 KV", { err: e instanceof Error ? e.message : String(e) });
  }
  const zoneIds = new Set(zone?.map((h) => h.id));
  const known = new Map<string, string>(); // 自定义主机名 id → 主机
  let cursor = "";
  for (;;) {
    const rows = await repo(Domains).find({ where: cursor ? { id: MoreThan(cursor) } : {}, order: { id: "ASC" }, take: RECONCILE_BATCH });
    if (!rows.length) break;
    cursor = rows[rows.length - 1]!.id;
    const claims = new Map((await repo(DomainClaims).find({ where: { host: In([...new Set(rows.map((r) => r.host))]) } })).map((c) => [c.host, c.domainId]));
    for (const row of rows) {
      report.checked++;
      if (row.cfHostnameId) known.set(row.cfHostnameId, row.host);
      try {
        const want = await derive(row);
        if (typeof want !== "string") {
          // 值不对、没有、不是 JSON（KV_BAD_VALUE）都按库重写
          if (!sameValue(await readRoutes(row.host, cfg), want)) {
            const r = await syncDomainRoutes(row.id);
            if (r.status === "synced") report.repaired.push(row.host);
            else if (r.status === "queued") report.errors++;
          }
        } else if ((await readRoutes(row.host, cfg)) !== null && !(await repo(DomainClaims).findOneBy({ host: row.host }))) {
          // 没人认领这个主机名，KV 却还在（释放时删 KV 失败等；值不是 JSON 也一样）：删掉。认领现查，不用批次开头的预取值。
          // 被别的域名认领的由那个域名自己对
          await deleteRoutes(row.host, cfg);
          report.repaired.push(row.host);
        }
      } catch (e) {
        if (!(e instanceof CfDomainError)) throw e;
        report.errors++;
      }
      // 库里登记了自定义主机名、区里却不在：排一次检测，由状态机按名重建
      if (zone && row.cfHostnameId && claims.get(row.host) === row.id && !zoneIds.has(row.cfHostnameId)) {
        report.missing.push(row.host);
        // 同 service.ts scheduleCheck：任务行不在时带上计时起点
        const fresh = !(await getJob(row.workspaceId, CHECK_JOB, row.id));
        await ensureJob(row.workspaceId, CHECK_JOB, row.id, t, fresh ? { since: t } : undefined);
      }
    }
  }
  if (zone)
    for (const h of zone) if (known.get(h.id) !== h.hostname && (h.createdAt == null || t - h.createdAt >= ORPHAN_GRACE_MS)) report.orphans.push(h.hostname);
  report.orphans.sort();
  if (report.repaired.length || report.missing.length || report.orphans.length || report.errors) log.warn("[domains] 对账结果", { ...report, orphans: report.orphans.slice(0, 50) });
  return report;
}

/** 孤儿主机名这一组的指纹：同一组只通知一次，变了再通知 */
export const orphanKey = (orphans: string[]): string => (orphans.length ? createHash("sha256").update(orphans.join("\n")).digest("hex").slice(0, 16) : "");

/** 通知平台管理员：发到每位平台管理员加入的一个工作空间（看得到铃铛的地方）；没有平台管理员只记日志。逐个失败只记日志，不让对账任务失败重发 */
export async function notifyOrphans(orphans: string[]): Promise<void> {
  let admins: string[] = [];
  try {
    const { platformAdminUserIds } = await import("../billing/risk.ts");
    admins = await platformAdminUserIds();
  } catch (e) {
    return void log.warn("[domains] 孤儿主机名：读平台管理员失败", { err: e instanceof Error ? e.message : String(e) });
  }
  if (!admins.length) return void log.warn("[domains] 发现孤儿主机名，但没有平台管理员可通知（PLATFORM_ADMIN_USER_IDS 未设置）", { count: orphans.length });
  for (const userId of admins) {
    try {
      const m = await repo(Memberships).findOne({ where: { userId }, select: { workspaceId: true, userId: true }, order: { workspaceId: "ASC" } });
      if (m) await notify({ workspaceId: m.workspaceId, userId, actorId: "system", kind: "domain_orphans", assetId: null, data: { count: orphans.length, name: orphans.slice(0, 3).join(", ") } });
    } catch (e) {
      log.warn("[domains] 孤儿主机名：通知平台管理员失败", { userId, err: e instanceof Error ? e.message : String(e) });
    }
  }
}

/** 确保平台级的对账任务在（server/index.ts 启动时调；已有就不动，不会因为重启把它提前） */
export async function ensureReconcileJob(): Promise<void> {
  if (!platformDomainsConfig()) return;
  if (await getJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY)) return;
  await ensureJob(RECONCILE_WORKSPACE, RECONCILE_JOB, RECONCILE_KEY, schedulerNow() + 10 * MIN);
}

/** domain_reconcile 一次：对账、按需通知，返回下次时间与要写回的 payload（reported = 已通知过的孤儿指纹） */
export async function runReconcileJob(payload: string | null | undefined): Promise<{ nextRunAt: number; payload: { reported: string } }> {
  let reported = "";
  try {
    reported = String((JSON.parse(payload || "{}") as { reported?: unknown }).reported ?? "");
  } catch {
    reported = "";
  }
  const r = await reconcileDomains();
  const key = orphanKey(r.orphans);
  if (key && key !== reported) await notifyOrphans(r.orphans);
  return { nextRunAt: schedulerNow() + DAY, payload: { reported: key } };
}
