// 落地页的边缘地址（第 1 期整改 A1 + C5，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）。
//
// 脚本名按页面 id 稳定：lpp-<资产 id 的 32 位 hex>（shared/landing-pages/source.ts pageScriptName）——发到应用发布地址、发到客户域名、
// 改 slug、换域名都是同一个脚本，不再按 slug 换脚本、不再轮询写墓碑。对外地址由边缘 KV 里的两类键决定（库是唯一数据源，键按库推导）：
//   alias:<slug>   → { script }   应用发布地址 lp-<slug>.apps.<域名>（子域名形式）/ <分发 Worker>/lp-<slug>/（路径形式）分发到这个脚本。
//                                  只在页面在线、发在边缘（host = edge）时有；页面在客户域名上时还要求工作空间开着应用发布
//                                  （关掉应用发布 = 这些页面的应用发布地址不再跳转、直接 404；客户域名照常）。改 slug = 删旧 alias、写新 alias，不重新部署。
//   script:<脚本> → { to }       页面在客户域名上时，客户地址的规范根（fullUrl(host, path, domainEdge())）：分发 Worker 在应用发布地址上命中它就
//                                  301 到 to + 子路径 + 查询串（应用发布地址不再出一份重复内容）。离开域名 / 下线 / 删除时删掉。
// 写入：调用方改完 landing_pages 提交后调 syncPageEdge（按键串行、合并排队，跨节点锁 edge-kv:<键>；写不成排 domain_sync），
// 事务里（回收站钩子）用 queuePageEdge 排任务。每天的 domain_reconcile 按前缀枚举这两类键对账（server/domains/routes.ts）。
import { In, IsNull, MoreThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, LandingPages, Workspaces } from "../db/entities.ts";
import { fullUrl } from "../../shared/domains/path.ts";
import { appsAddressName, pageIdOfScript, pageScriptName, SLUG_RE } from "../../shared/landing-pages/source.ts";
import { ALIAS_PREFIX, SCRIPT_PREFIX } from "../domains/kv.ts";

export type AliasValue = { script: string };
export type ScriptValue = { to: string };

export const aliasKey = (slug: string) => `${ALIAS_PREFIX}${slug}`;
export const scriptKey = (pageId: string) => `${SCRIPT_PREFIX}${pageScriptName(pageId)}`;
export { appsAddressName, pageScriptName };

// ---------------------------------------------------------------- slug 复用冷却（评审 M-6）

/** 分发 Worker 读 alias 的边缘缓存（cacheTtl 60 秒）：释放的 slug 这么久之内别的页面不能用（否则旧映射还会把访客带到原来那一页） */
export const SLUG_COOLDOWN_MS = 60_000;
const coolKey = (slug: string) => `lp-slug-cool:${slug}`;

/** 一个在应用发布地址上用过的 slug 被释放（改 slug、彻底删除）：开始 60 秒冷却（跨节点共享计数） */
export async function coolSlug(slug: string): Promise<void> {
  const { tryAcquire } = await import("../cluster/ratelimit.ts");
  await tryAcquire(coolKey(slug), 1, SLUG_COOLDOWN_MS).catch(() => false);
}

/** 要用这个 slug 前：还在冷却就 409 slug_cooling（details.retryAfter 秒） */
export async function assertSlugCool(slug: string): Promise<void> {
  const { tryAcquire, giveBack } = await import("../cluster/ratelimit.ts");
  if (await tryAcquire(coolKey(slug), 1, SLUG_COOLDOWN_MS)) return void (await giveBack(coolKey(slug)));
  const { fail } = await import("../store");
  fail(409, "这个地址刚被别的页面释放，1 分钟后才能使用（各地缓存的旧地址要先过期）", undefined, { code: "slug_cooling", details: { retryAfter: Math.ceil(SLUG_COOLDOWN_MS / 1000) } });
}

/** 工作空间开着应用发布（settings.publish.enabled） */
export async function publishSwitchOn(workspaceId: string): Promise<boolean> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  try {
    return JSON.parse(w?.settings || "{}").publish?.enabled === true;
  } catch {
    return false;
  }
}

type PageBits = { id: string; workspaceId: string; slug: string; publishedVersion: number | null; host: string; domainId?: string | null; path?: string | null };

/** 页面现在该有的 alias 值（没有返回 null） */
async function aliasFor(page: PageBits | null): Promise<AliasValue | null> {
  if (!page?.publishedVersion || page.host !== "edge") return null;
  const asset = await repo(Assets).findOne({ where: { id: page.id, workspaceId: page.workspaceId }, select: { id: true, deletedAt: true } });
  if (!asset || asset.deletedAt) return null;
  if (page.domainId && !(await publishSwitchOn(page.workspaceId))) return null;
  return { script: pageScriptName(page.id) };
}

/** 页面现在该有的 script 值（在线、在客户域名上；没有返回 null） */
async function scriptFor(page: PageBits | null): Promise<ScriptValue | null> {
  if (!page?.publishedVersion || page.host !== "edge" || !page.domainId) return null;
  const asset = await repo(Assets).findOne({ where: { id: page.id, workspaceId: page.workspaceId }, select: { id: true, deletedAt: true } });
  if (!asset || asset.deletedAt) return null;
  const d = await repo(Domains).findOne({ where: { id: page.domainId, workspaceId: page.workspaceId }, select: { id: true, host: true } });
  if (!d) return null;
  const { domainEdge } = await import("../engine/cloudflare-platform.ts");
  return { to: fullUrl(d.host, page.path ?? "/", domainEdge()) };
}

const PAGE_SELECT = { id: true, workspaceId: true, slug: true, publishedVersion: true, host: true, domainId: true, path: true } as const;

/** 按库推导一个落地页边缘键该有的值（server/domains/routes.ts 在锁里调）；null = 不该有（删掉） */
export async function deriveEdgeKey(key: string): Promise<AliasValue | ScriptValue | null> {
  if (key.startsWith(ALIAS_PREFIX)) {
    const slug = key.slice(ALIAS_PREFIX.length);
    if (!SLUG_RE.test(slug)) return null;
    return aliasFor(await repo(LandingPages).findOne({ where: { slug }, select: PAGE_SELECT }));
  }
  if (key.startsWith(SCRIPT_PREFIX)) {
    const id = pageIdOfScript(key.slice(SCRIPT_PREFIX.length));
    return id ? scriptFor(await repo(LandingPages).findOne({ where: { id }, select: PAGE_SELECT })) : null;
  }
  return null;
}

/** 这一页涉及的边缘键：现在的 alias、改 slug 前的 alias（oldSlugs）、script */
function keysOf(page: { id: string; slug: string }, oldSlugs: string[]): string[] {
  return [...new Set([aliasKey(page.slug), ...oldSlugs.filter((s) => s && s !== page.slug).map(aliasKey), scriptKey(page.id)])];
}

/**
 * 提交后同步这一页的边缘键（alias / 旧 alias / script）。返回 queued = 有键这次没写成、已排 domain_sync（界面可说「稍后生效」）。
 * 没配边缘 KV 时什么都不做。出错不抛（排任务）。
 */
export async function syncPageEdge(page: { id: string; slug: string }, oldSlugs: string[] = []): Promise<"synced" | "queued" | "unconfigured"> {
  const { syncKey, queueKeySync } = await import("../domains/routes.ts");
  const { log } = await import("../log");
  let out: "synced" | "queued" | "unconfigured" = "synced";
  for (const key of keysOf(page, oldSlugs)) {
    try {
      const r = await syncKey(key);
      if (r.status === "unconfigured") return "unconfigured";
      if (r.status === "queued") out = "queued";
    } catch (e) {
      log.warn("[landing-pages] 边缘键同步出错，改排后台重试", { key, err: e instanceof Error ? e.message : String(e) });
      await queueKeySync(key).catch(() => undefined);
      out = "queued";
    }
  }
  return out;
}

/** 事务里（不能写 KV）：排这一页的边缘键同步，提交后叫醒定时任务 */
export async function queuePageEdge(page: { id: string; slug: string }, oldSlugs: string[] = []): Promise<void> {
  const { platformEdgeKv } = await import("../engine/cloudflare-platform.ts");
  if (!platformEdgeKv()) return;
  const { queueKeySync } = await import("../domains/routes.ts");
  for (const key of keysOf(page, oldSlugs)) await queueKeySync(key);
  const { kickScheduler } = await import("../engine/scheduler.ts");
  (await import("../db/data-source.ts")).afterCommit(kickScheduler);
}

// ---------------------------------------------------------------- 应用发布开关

export const ALIAS_SWEEP_JOB = "lp_alias_sweep";
const SWEEP_BATCH = 100;

/**
 * 工作空间开 / 关应用发布后：这个空间发在客户域名上的在线页面，alias 跟着有 / 没有（后台任务 lp_alias_sweep，键 = 工作空间 id，
 * payload 带游标；崩溃后别的节点接着跑；中途又切了开关就从头再来一遍）。
 */
export async function sweepAliases(workspaceId: string): Promise<void> {
  const { platformEdgeKv } = await import("../engine/cloudflare-platform.ts");
  if (!platformEdgeKv()) return;
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  const { randomUUID } = await import("node:crypto");
  await ensureJob(workspaceId, ALIAS_SWEEP_JOB, workspaceId, schedulerNow(), { cursor: "", seq: randomUUID() });
  kickScheduler();
}

export async function runAliasSweep(workspaceId: string, payload: string): Promise<{ nextRunAt: number | null; payload?: unknown; expectPayload?: string }> {
  let p: { cursor?: string; seq?: string } = {};
  try {
    p = JSON.parse(payload || "{}");
  } catch {
    p = {};
  }
  const rows = await repo(LandingPages).find({
    where: { workspaceId, domainId: Not(IsNull()), publishedVersion: Not(IsNull()), ...(p.cursor ? { id: MoreThan(p.cursor) } : {}) },
    select: { id: true, slug: true },
    order: { id: "ASC" },
    take: SWEEP_BATCH,
  });
  if (!rows.length) return { nextRunAt: null };
  const { syncKey } = await import("../domains/routes.ts");
  for (const r of rows) await syncKey(aliasKey(r.slug));
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const next = { ...p, cursor: rows[rows.length - 1]!.id };
  return { nextRunAt: rows.length < SWEEP_BATCH ? null : schedulerNow(), payload: next, expectPayload: payload };
}

export async function registerAliasSweepJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ALIAS_SWEEP_JOB, {
    timeoutMs: 120_000,
    async handler(ctx, job) {
      return runAliasSweep(ctx.workspaceId, job.payload);
    },
  });
}

// ---------------------------------------------------------------- 对账（server/domains/routes.ts reconcileDomains 调）

const RECONCILE_BATCH = 200;

/** 库里该有的全部 alias: / script: 键与值（按页面 id 分批读） */
export async function* expectedEdgeKeys(): AsyncGenerator<[string, AliasValue | ScriptValue]> {
  let cursor = "";
  const switches = new Map<string, boolean>();
  for (;;) {
    const rows = await repo(LandingPages).find({
      where: { publishedVersion: Not(IsNull()), host: "edge", ...(cursor ? { id: MoreThan(cursor) } : {}) },
      select: PAGE_SELECT,
      order: { id: "ASC" },
      take: RECONCILE_BATCH,
    });
    if (!rows.length) return;
    cursor = rows[rows.length - 1]!.id;
    const live = new Set((await repo(Assets).find({ where: { id: In(rows.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
    const hosts = new Map((await repo(Domains).find({ where: { id: In([...new Set(rows.map((r) => r.domainId).filter((x): x is string => !!x))].concat("-")) }, select: { id: true, host: true } })).map((d) => [d.id, d.host]));
    const { domainEdge } = await import("../engine/cloudflare-platform.ts");
    for (const r of rows) {
      if (!live.has(r.id)) continue;
      if (r.domainId) {
        const host = hosts.get(r.domainId);
        if (host) yield [scriptKey(r.id), { to: fullUrl(host, r.path ?? "/", domainEdge()) }];
        if (!switches.has(r.workspaceId)) switches.set(r.workspaceId, await publishSwitchOn(r.workspaceId));
        if (!switches.get(r.workspaceId)) continue;
      }
      yield [aliasKey(r.slug), { script: pageScriptName(r.id) }];
    }
  }
}
