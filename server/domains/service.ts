// 客户自定义域名的服务层（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§3.4、§3.8、§3.9；计划 Task 3）。
//
// 状态机（§3.4）：dns_pending →（TXT 通过、认领、建自定义主机名）→ issuing →（主机名与证书生效）→ active；
//   曾经可用后 Cloudflare 报 moved / 证书过期 / 签发失败 / 被封禁 → attention；签发阶段就失败（含 CAA）也进 attention，可「重新签发」；
//   没连上（dns_pending / issuing）超过 7 天 → expired，释放自定义主机名与认领行，资产保留，可「重新开始」。
//   active 之后只认 moved / ssl_expired / ssl_failed / blocked：续期期间 phase 短暂回 issuing（或带 CAA 提示）不降级。
//   DNS 只用来验证所有权（TXT）与给出人话诊断，「是否可用」以 Cloudflare 的状态为准；DNS 查询失败不当成记录被撤。
//
// 多节点：
//   - 检测走 scheduled_jobs（种类 domain_check，键 = 域名 id，server/domains/jobs.ts）；同一域名与「立即检测」之间再用共享计数做租约互斥——
//     租约只是尽力而为（到期、进程卡住都可能两路同时跑），正确性靠下面的条件写：每次写都带 WHERE status = 读到时的状态，按名重建主机名前要确认认领还是自己的；
//   - 状态迁移一律条件更新（WHERE status = 原状态），只有写成功的那一路发通知，所以每次迁移只通知一次；
//   - 认领在事务里先锁住 domains 行再插 domain_claims（与彻底删除互斥：删除先删 domains 行再删认领，不会留下孤儿认领）；
//   - 「立即检测」的 10 秒限频是共享计数（rate_windows）；
//   - Cloudflare 调用幂等（先查后建、按 id 删、404 当成功）；暂时不通（isTransient）只推迟，不改状态。
// 「已在别的平台使用」：Cloudflare 允许多家同时持有同名主机名，所以表现为主机名一直 pending 且 DNS 的 CNAME 指向别处——
//   检测结果记 CNAME_WRONG_TARGET 并带实际值，由界面解释（Task 7）。
import { randomUUID } from "node:crypto";
import { In, IsNull, Not } from "typeorm";
import { afterCommit, getDataSource, repo } from "../db/data-source.ts";
import type { PathError } from "../../shared/domains/path.ts";
import { Assets, DomainClaims, Domains, LandingPages, type DomainRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, requireEdit, requireRun, transaction, type Context } from "../store";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { log } from "../log";
import { createAsset, getAsset, listAssets, type LoadedAsset } from "../assets/repo.ts";
import { permissionsOf, atLeast } from "../assets/acl";
import { lockTree } from "../assets/paths";
import { notify, type NotificationKind } from "../assets/notifications.ts";
import { platformDomainsConfig, type PlatformDomains } from "../engine/cloudflare-platform.ts";
import { ensureJob, getJob, kickScheduler, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { giveBack, rateLimit, tryAcquire } from "../cluster/ratelimit.ts";
import { hostToUnicode, isHostError, type HostError } from "../../shared/domains/host.ts";
import { fullUrl, HTTPS_EDGE } from "../../shared/domains/path.ts";
import {
  DOMAINS_PER_WORKSPACE,
  DOMAIN_VERIFY_WINDOW_MS,
  type DomainCfValidation,
  type DomainCheckCode,
  type DomainCheckDetail,
  type DomainList,
  type DomainNextAction,
  type DomainPageRef,
  type DomainStatus,
  type DomainView,
  type PtengineReg,
} from "../../shared/domains/api.ts";
import { isApex, normalizeHostStrict } from "./host.ts";
import { dnsRecords, verifyValue } from "./token.ts";
import { dnsResolver, lookup, type DnsLookup } from "./dns.ts";
import { CfDomainError, deleteHostname, ensureHostname, isTransient, readHostname, revalidate, type HostnameView, type SslMethod } from "./cloudflare.ts";
import { queueHostSync, syncDomainRoutes, syncHostRoutes } from "./routes.ts";

export const DOMAIN_KIND = "domain" as const;
export const CHECK_JOB = "domain_check";
/** 「立即检测」：同一域名 10 秒只认一次（跨节点共享） */
const CHECK_NOW_WINDOW_MS = 10_000;
/** 一次检测的租约（跨节点）：同一域名同时只有一路在跑；进程崩溃时到期自动放开 */
const CHECK_LEASE_MS = 90_000;
const MIN = 60_000;
/** 主机名被删后按名重建：转回签发中后多久再检测一次（新证书通常几十秒到几分钟） */
const RECREATED_RECHECK_MS = 10_000;
const HOUR = 60 * MIN;
/**
 * 公共 DNS 上 CNAME 已经指向 Kumi、域名服务却一直说「没有 CNAME 到本区」：认领（建主机名）或重新计时（重建 / 重新签发 / 恢复）之后过了这么久仍是这样，判成被别的平台占用
 * （HOSTNAME_TAKEN_EXTERNAL：主机名正在另一个 SaaS 区生效，例如 Ptengine 落地页；同一主机名同时只能在一个区生效）。宽限期给刚改 CNAME 后域名服务重新检查留的时间。
 */
export const TAKEN_EXTERNAL_AFTER_MS = 15 * MIN;

export const isDomainId = (id: unknown): id is string => typeof id === "string" && /^domain_[a-z0-9]{8,64}$/.test(id);

/**
 * 检测任务的 payload 只用来叫醒正在跑的那一轮（jobs.ts 用 expectPayload：payload 变了，跑完马上再跑一次）：
 * trashedAt 进回收站时写（去释放主机名）、restartedAt 重新计时（恢复 / 重新开始 / 重新签发）时写。7 天计时起点在 domains.verifySince。
 */
type JobPayload = { trashedAt?: number; restartedAt?: number };

// ---------------------------------------------------------------- 小工具

const clock = (): number => schedulerNow();
const clip32 = (s: string | null | undefined): string | null => (s ? String(s).slice(0, 32) : null);
const isSqlite = () => getDataSource().options.type === "better-sqlite3";

/** 平台没配齐自定义域名时：接口 409 domains_unavailable（界面整体不显示，正常走不到） */
function requireConfig(): PlatformDomains {
  const cfg = platformDomainsConfig();
  if (!cfg) fail(409, "这个 Kumi 还没有开通自定义域名", undefined, { code: "domains_unavailable" });
  return cfg!;
}

/** 主机名校验失败的原因 → 说明（msg 登记三语，HTTP 层按请求语言渲染） */
const HOST_ERROR_TEXT: Record<HostError, string> = {
  empty: msg("请输入域名"),
  too_long: msg("域名太长了（最多 253 个字符，每一段最多 63 个）"),
  invalid: msg("这不是一个可以接入的域名：请输入像 lp.brand.com 这样的完整域名"),
  ip: msg("不能用 IP 地址，请输入域名"),
  localhost: msg("不能用 localhost，请输入公网上的域名"),
  wildcard: msg("不支持通配符域名，请输入具体的域名，例如 lp.brand.com"),
  port: msg("域名里不能带端口"),
  reserved: msg("这是 Kumi 自己的域名，不能接入"),
};

export type LoadedDomain = { asset: LoadedAsset; row: DomainRow };

/** 按 Kumi 权限读一个域名（看不到 404；权限不够 403） */
export async function loadDomain(ctx: Context, id: string, need: "view" | "edit" | "manage" = "view", o: { includeDeleted?: boolean } = {}): Promise<LoadedDomain> {
  if (!isDomainId(id)) fail(404, "找不到资产，或资产不属于当前工作空间");
  const asset = await getAsset(ctx, id, { need, kinds: [DOMAIN_KIND], withData: false, ...(o.includeDeleted ? { includeDeleted: true } : {}) });
  const row = await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: row! };
}

/** 资产列表上的冗余摘要（状态、档案变了就重写） */
async function writeSummary(row: Pick<DomainRow, "id" | "workspaceId" | "host" | "status" | "ptengineReg" | "profileAssetId">): Promise<void> {
  await repo(Assets).update({ id: row.id, workspaceId: row.workspaceId }, { summary: JSON.stringify({ unicode: hostToUnicode(row.host), status: row.status, ptengineReg: row.ptengineReg, profileAssetId: row.profileAssetId }) });
}

/** 条件更新一行（expect 给了就要求状态还是它）；返回是否写上 */
async function patchRow(row: DomainRow, fields: Partial<DomainRow>, expect?: DomainStatus): Promise<boolean> {
  const where: Record<string, unknown> = { id: row.id, workspaceId: row.workspaceId };
  if (expect) where.status = expect;
  const r = await repo(Domains).update(where, { ...fields, updatedAt: now() });
  if (!r.affected) return false;
  Object.assign(row, fields);
  if (fields.status !== undefined || fields.profileAssetId !== undefined || fields.ptengineReg !== undefined) await writeSummary(row);
  return true;
}

/** 检测节奏（§3.4）：没连上时，计时起点后 30 分钟内每分钟、24 小时内每 5 分钟、之后每 30 分钟；已连接每天巡检；需要处理每 30 分钟 */
export function nextDelay(status: DomainStatus, since: number, t: number): number | null {
  if (status === "expired") return null;
  if (status === "active") return 24 * HOUR;
  if (status === "attention") return 30 * MIN;
  const age = t - since;
  if (age < 30 * MIN) return MIN;
  if (age < 24 * HOUR) return 5 * MIN;
  return 30 * MIN;
}

const payloadOf = (raw: string | null | undefined): JobPayload => {
  try {
    const p = JSON.parse(raw || "{}") as JobPayload;
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
};

/** 排（或提前）检测任务。restartWindow：7 天计时从现在重新开始（写 domains.verifySince；调用方在同一事务里写域名行时一起提交） */
async function scheduleCheck(workspaceId: string, id: string, at: number, o: { restartWindow?: boolean } = {}): Promise<void> {
  if (!o.restartWindow) return void (await ensureJob(workspaceId, CHECK_JOB, id, at));
  const t = clock();
  await repo(Domains).update({ id, workspaceId }, { verifySince: t });
  await ensureJob(workspaceId, CHECK_JOB, id, at, { restartedAt: t } satisfies JobPayload);
}

/** DNS 查到的 → 逐条结果 */
export function diagnose(workspaceId: string, host: string, cnameTarget: string, look: DnsLookup): DomainCheckDetail {
  const want = verifyValue(workspaceId, host);
  // 主机名自己那条或主域上那条有本行的值 = 通过；「值不一致」只看主机名自己那条（主域上的可能属于根域名或兄弟子域名，
  // 别的工作空间接入了根域名、同空间兄弟子域名的值放在主域上都很常见），主域上不是本行的值当「还没有」
  const ownership = look.txt.includes(want) || look.apexTxt.includes(want) ? "found" : look.txt.some((v) => v.startsWith("kumi-verify=")) ? "mismatch" : "missing";
  const cname = look.cname === cnameTarget ? "ok" : look.cname ? "wrong_target" : look.a.length || look.aaaa.length ? "a_record" : "missing";
  return { ownership, cname, cnameValue: look.cname, a: [...look.a, ...look.aaaa].slice(0, 4), ...(look.failed ? { dnsFailed: true } : {}) };
}

/** 预验证时还差哪条：主机名的 TXT 没通过（客户自己的 Cloudflare 区不支持预验证另给原因码）/ 证书的 TXT 没通过 / 都过了 */
const prevalidationCode = (hv: HostnameView): DomainCheckCode | null =>
  hv.prevalidationUnsupported ? "PREVALIDATION_UNSUPPORTED" : hv.status !== "active" && hv.status !== "active_redeploying" ? "CF_OWNERSHIP_PENDING" : hv.sslStatus !== "active" ? "SSL_TXT_PENDING" : null;

const cnameCode = (d: DomainCheckDetail): DomainCheckCode | null => (d.cname === "ok" ? null : d.cname === "wrong_target" ? "CNAME_WRONG_TARGET" : "CNAME_NOT_FOUND");

// ---------------------------------------------------------------- 通知

async function notifyTransition(row: DomainRow, kind: NotificationKind, reason: DomainCheckCode | null): Promise<void> {
  const asset = await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, ownerId: true, deletedAt: true } });
  if (!asset || asset.deletedAt) return;
  // 已连接发给添加人；需要处理、已过期发给添加人与资产所有者
  const to = kind === "domain_active" ? [row.createdBy] : [row.createdBy, asset.ownerId];
  for (const userId of [...new Set(to.filter((u) => u && u !== "system"))])
    await notify({ workspaceId: row.workspaceId, userId, actorId: "system", kind, assetId: row.id, data: { name: hostToUnicode(row.host), assetKind: DOMAIN_KIND, ...(reason ? { reason } : {}) } });
}

// ---------------------------------------------------------------- 认领与释放

/**
 * 认领主机名（TXT 通过后）：事务里先锁 domains 行（pg：FOR UPDATE；sqlite 整个事务串行），行不在 / 资产在回收站 / 已过期 → gone；
 * 已有认领：是自己的 ok，别人的 taken；没有就插入（ON CONFLICT DO NOTHING 后重读，并发时谁先插入谁得到）。
 */
async function claimHost(row: DomainRow): Promise<"ok" | "taken" | "gone"> {
  return transaction(async () => {
    const qb = repo(Domains).createQueryBuilder("d").where("d.id = :id AND d.workspaceId = :ws", { id: row.id, ws: row.workspaceId });
    if (!isSqlite()) qb.setLock("pessimistic_write");
    const live = await qb.getOne();
    if (!live || live.status === "expired") return "gone";
    const asset = await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, deletedAt: true } });
    if (!asset || asset.deletedAt) return "gone";
    const existing = await repo(DomainClaims).findOneBy({ host: row.host });
    if (existing) return existing.domainId === row.id ? "ok" : "taken";
    await repo(DomainClaims).createQueryBuilder().insert().values({ host: row.host, domainId: row.id, workspaceId: row.workspaceId, createdAt: now() }).orIgnore().execute();
    const mine = await repo(DomainClaims).findOneBy({ host: row.host });
    return mine?.domainId === row.id ? "ok" : "taken";
  });
}

/**
 * 释放（7 天过期、进回收站）：先删自定义主机名（暂时不通就抛出，由调用方推迟；不先删认领，免得别人认领后被这里删掉主机名），
 * 再在事务里清认领、清 Cloudflare 字段、写目标状态（条件：状态还是 from），同一事务排这个主机的路径表同步；提交后立即同步一次
 * （锁里看到没人认领就删键，没写成由排下的任务接着做）。只有持有认领（建过自定义主机名）时才动 Cloudflare。
 */
async function release(row: DomainRow, to: DomainStatus, from: DomainStatus): Promise<boolean> {
  await dropHostname(row);
  let redirected: string[] = [];
  const ok = await transaction(async () => {
    const ok = await patchRow(row, { status: to, cfHostnameId: null, cfStatus: null, sslStatus: null, cfValidation: null }, from);
    if (ok) {
      await repo(DomainClaims).delete({ host: row.host, domainId: row.id });
      await queueHostSync(row.host);
      // 过期释放：别的域名跳到它的跳转一起取消（C2 只跳到已连接的域名）
      if (to === "expired") redirected = await dropRedirectsTo(row.workspaceId, row.host);
      afterCommit(kickScheduler);
    }
    return ok;
  });
  if (ok) for (const h of [row.host, ...redirected]) await syncHostRoutes(h);
  return ok;
}

/**
 * 自定义主机名的生命周期跟着主机名认领走（评审 C-1）：只有持有 domain_claims 的那一行能建 / 删 / 重建本区的这个主机名，
 * 没认领的行不记 cfHostnameId（认领之后才建，被别的工作空间认领时清掉自己的引用）。
 * 删主机名的唯一入口（释放 / 过期 / 彻底删除 / 删工作空间 / 重新签发与改验证方式的删后重建）：本行持有认领才删（主机名只属于认领方）；
 * 不持有就不碰域名服务（调用方只清自己的引用）。删不掉（暂时不通）照常抛出，由调用方推迟。
 */
export async function dropHostname(row: Pick<DomainRow, "id" | "host" | "cfHostnameId">, cfg?: PlatformDomains): Promise<void> {
  if (!row.cfHostnameId || !(await holdsClaim(row))) return;
  await deleteHostname(row.cfHostnameId, row.host, cfg);
}

/**
 * 重新验证这一行登记的主机名（调用方已确认持有认领）：PATCH 触发重新验证；被拒（主机名不在了 / 不接受）就经 dropHostname 删掉、按名重建。
 */
async function reissueHostname(row: Pick<DomainRow, "id" | "host" | "cfHostnameId">, method: SslMethod, cfg: PlatformDomains): Promise<HostnameView> {
  const v = await revalidate(row.host, row.cfHostnameId!, cfg, method);
  if (v) return v;
  await dropHostname(row, cfg);
  return (await ensureHostname(row.host, cfg, method)).hostname;
}

/** 这一行此刻持有这个主机名的认领 */
async function holdsClaim(row: Pick<DomainRow, "id" | "host">): Promise<boolean> {
  return (await repo(DomainClaims).findOneBy({ host: row.host }))?.domainId === row.id;
}

const parseValidation = (s: string | null): DomainCfValidation | null => {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as DomainCfValidation;
    return v && (v.method === "http" || v.method === "txt") ? { method: v.method, ownership: v.ownership ?? null, ssl: Array.isArray(v.ssl) ? v.ssl : [], ...(v.prevalidationUnsupported ? { prevalidationUnsupported: true as const } : {}) } : null;
  } catch {
    return null;
  }
};

/** 读回的主机名 → 要存的验证方式与记录（预验证的证书 TXT 刚建好时可能为空：读到了就补上，没读到保留上次的） */
function validationOf(hv: HostnameView, prev: DomainCfValidation | null, fellBack = false): string {
  const method: SslMethod = hv.sslMethod === "txt" ? "txt" : "http";
  const v: DomainCfValidation = {
    method,
    ownership: method === "txt" ? (hv.ownership ?? prev?.ownership ?? null) : null,
    ssl: method === "txt" ? (hv.sslRecords.length ? hv.sslRecords : (prev?.ssl ?? [])) : [],
    ...(fellBack && method === "http" ? { prevalidationUnsupported: true as const } : {}),
  };
  return JSON.stringify(v);
}

/**
 * C3：这次该用哪种验证方式。已经建过主机名的沿用；还没建的看 DNS：这个主机名现在已经解析到别处（CNAME 指向别处、或有 A / AAAA 记录 = 正在用的网站）
 * → 预验证（txt：先加 TXT，证书签好再切 CNAME，不停机）；没有记录、或 CNAME 已经指向 Kumi → http（切 CNAME 后自动验证）。DNS 查询失败时按 http。
 */
function methodFor(row: DomainRow, detail: DomainCheckDetail): SslMethod {
  const v = parseValidation(row.cfValidation);
  if (v) return v.method;
  if (detail.dnsFailed) return "http";
  return detail.cname === "wrong_target" || detail.cname === "a_record" ? "txt" : "http";
}

/**
 * CNAME 是否已经指向 Kumi：CNAME = 目标；或根域名做了 ALIAS / 拉平（只有 A / AAAA），且解析到的地址与 CNAME 目标的地址有交集。
 * 预验证的证书签好之后据此从 cert_ready 进 active（之前访客还在原来的网站上）。
 */
async function pointsToKumi(detail: DomainCheckDetail, cnameTarget: string): Promise<boolean> {
  if (detail.cname === "ok") return true;
  if (detail.cname !== "a_record" || !detail.a.length) return false;
  const t = await lookup(cnameTarget);
  const ours = new Set([...t.a, ...t.aaaa]);
  return detail.a.some((ip) => ours.has(ip));
}

// ---------------------------------------------------------------- 检测（后台任务与「立即检测」共用）

export type CheckOutcome = { ran: boolean; nextRunAt: number | null };

/** 检测一次（带跨节点租约）。没拿到租约（别的节点正在检测）返回 ran:false，15 秒后再来 */
export async function runCheck(workspaceId: string, id: string): Promise<CheckOutcome> {
  const lease = `domain-check-run:${id}`;
  if (!(await tryAcquire(lease, 1, CHECK_LEASE_MS))) return { ran: false, nextRunAt: clock() + 15_000 };
  try {
    return { ran: true, nextRunAt: await withRegReminder(workspaceId, id, await checkOnce(workspaceId, id)) };
  } finally {
    await giveBack(lease).catch(() => undefined);
  }
}

/**
 * 检测顺带看 Ptengine 登记的 24 小时提醒（server/domains/ptengine-reg.ts regReminderTick）：到点就提醒一次；还没到点时下一次检测不晚于到点时间。
 * 域名不用再检测（null）时不管。提醒出错只记日志，不影响检测。
 */
async function withRegReminder(workspaceId: string, id: string, next: number | null): Promise<number | null> {
  if (next === null) return null;
  try {
    const { regReminderTick } = await import("./ptengine-reg.ts");
    const due = await regReminderTick(workspaceId, id, clock());
    return due === null ? next : Math.min(next, due);
  } catch (e) {
    log.warn("[domains] Ptengine 登记提醒失败", { domainId: id, err: e instanceof Error ? e.message : String(e) });
    return next;
  }
}

/** 一次检测；返回下一次的时间（null = 不用再检测：删了、过期了、在回收站已释放） */
async function checkOnce(workspaceId: string, id: string): Promise<number | null> {
  const row = await repo(Domains).findOne({ where: { id, workspaceId } });
  if (!row) return null;
  const asset = await repo(Assets).findOne({ where: { id, workspaceId }, select: { id: true, deletedAt: true } });
  if (!asset) return null;
  const cfg = platformDomainsConfig();
  const t = clock();
  // 平台临时关了自定义域名：不改状态，半小时后再看
  if (!cfg) return t + 30 * MIN;
  try {
    if (asset.deletedAt) {
      // 进回收站：释放主机名（恢复时重新检测）
      if (row.status !== "expired") await release(row, "dns_pending", row.status as DomainStatus);
      return null;
    }
    if (row.status === "expired") return null;
    const since = Number(row.verifySince);
    const look = await lookup(row.host);
    const detail = diagnose(workspaceId, row.host, cfg.cnameTarget, look);
    const base: Partial<DomainRow> = { lastCheckAt: t, lastCheckDetail: JSON.stringify(detail) };
    const pending = row.status === "dns_pending" || row.status === "issuing" || row.status === "cert_ready";
    if (pending && t - since >= DOMAIN_VERIFY_WINDOW_MS) {
      const from = row.status as DomainStatus;
      // 曾经连上过、或上面有已发布页面的不过期（过期会释放主机名，线上页面就没了）：转「需要处理」，留着主机名与认领
      const live = await repo(LandingPages).count({ where: { workspaceId, domainId: id, publishedVersion: Not(IsNull()) } });
      if (row.activeAt != null || live) {
        const code: DomainCheckCode =
          from === "dns_pending" ? (detail.ownership === "mismatch" ? "OWNERSHIP_MISMATCH" : "OWNERSHIP_NOT_FOUND") : (cnameCode(detail) ?? (row.lastCheckCode as DomainCheckCode | null) ?? "SSL_FAILED");
        if (await patchRow(row, { ...base, status: "attention", lastCheckCode: code }, from)) await notifyTransition(row, "domain_attention", code);
        return t + nextDelay("attention", since, t)!;
      }
      if (await release(row, "expired", from)) await notifyTransition(row, "domain_expired", row.lastCheckCode as DomainCheckCode | null);
      return null;
    }
    let hv: HostnameView | undefined;
    const from0 = row.status as DomainStatus;
    const method = methodFor(row, detail);
    const prevValidation = parseValidation(row.cfValidation);
    // 还没有自定义主机名（等待 DNS；或恢复 / 过期转「需要处理」后没有主机名）：先用 Kumi 的 TXT 证明所有权、认领，再建（评审 I-1：
    // 不验证所有权就不建主机名、不消耗 SaaS 配额）。预验证（C3，主机名正在别处使用）在认领之后建，那时才有 _cf-custom-hostname / _acme-challenge 两条 TXT。
    if (from0 === "dns_pending" || !row.cfHostnameId) {
      if (detail.ownership !== "found") {
        // 主机名已被别的工作空间证明所有权（认领）：直接说被占用——不说「TXT 值不一致」（那条 TXT 多半就是对方的，照着改只会动对方的记录）
        const holder = from0 === "dns_pending" ? await repo(DomainClaims).findOneBy({ host: row.host }) : null;
        if (holder && holder.domainId !== row.id) {
          await patchRow(row, { ...base, lastCheckCode: "HOSTNAME_TAKEN_KUMI" }, from0);
          return t + nextDelay(from0, since, t)!;
        }
        // DNS 查询本身失败：不改检测结果码，只记这次的细节
        await patchRow(row, { ...base, ...(detail.dnsFailed || from0 !== "dns_pending" ? {} : { lastCheckCode: detail.ownership === "mismatch" ? "OWNERSHIP_MISMATCH" : "OWNERSHIP_NOT_FOUND" }) }, from0);
        return t + nextDelay(from0, since, t)!;
      }
      const claim = await claimHost(row);
      if (claim === "gone") return null;
      if (claim === "taken") {
        // 被别的工作空间认领：清掉自己对主机名的引用（不碰域名服务，主机名是对方的）
        await patchRow(row, { ...base, lastCheckCode: "HOSTNAME_TAKEN_KUMI", cfHostnameId: null, cfStatus: null, sslStatus: null, cfValidation: null }, from0);
        return t + nextDelay(from0, since, t)!;
      }
      {
        try {
          hv = (await ensureHostname(row.host, cfg, method)).hostname;
        } catch (e) {
          if (e instanceof CfDomainError && e.code === "HOSTNAME_REJECTED") {
            await patchRow(row, { ...base, ownershipAt: row.ownershipAt ?? t, lastCheckCode: "HOSTNAME_REJECTED" }, from0);
            return t + nextDelay(from0, since, t)!;
          }
          throw e;
        }
      }
      const next: DomainStatus = from0 === "dns_pending" ? "issuing" : from0;
      const moved = await patchRow(
        row,
        { ...base, ownershipAt: row.ownershipAt ?? t, status: next, cfHostnameId: hv.id, cfStatus: clip32(hv.status), sslStatus: clip32(hv.sslStatus), cfValidation: validationOf(hv, prevValidation), lastCheckCode: method === "txt" ? prevalidationCode(hv) : cnameCode(detail) },
        from0,
      );
      if (!moved) return t + 15_000;
    }
    // issuing / cert_ready / active / attention：看 Cloudflare
    if (!hv) {
      hv = await readHostname(row.cfHostnameId!, cfg);
      if (!hv) {
        // 主机名不在了：只有认领还是自己的才按名重建（期间被释放 / 被别人认领的不复活）
        const claim = await repo(DomainClaims).findOneBy({ host: row.host });
        if (claim?.domainId !== row.id) return t + nextDelay(from0, since, t)!;
        hv = (await ensureHostname(row.host, cfg, method)).hostname;
        // 按名重建的是新主机名（证书要重新签）：不再显示原来的状态——已连接 / 需要处理的转回「证书签发中」，马上再检测一次
        if (hv.phase !== "active" && from0 !== "issuing") {
          const moved = await patchRow(row, { ...base, status: "issuing", verifySince: t, cfHostnameId: hv.id, cfStatus: clip32(hv.status), sslStatus: clip32(hv.sslStatus), cfValidation: validationOf(hv, null), lastCheckCode: method === "txt" ? prevalidationCode(hv) : cnameCode(detail) }, from0);
          return moved ? t + RECREATED_RECHECK_MS : t + 15_000;
        }
      }
    }
    // 预验证不支持（主机名在客户自己的 Cloudflare 区里，官方文档）：改成 http 验证——客户直接切 CNAME，切过来后自动签证书
    let fellBack = prevValidation?.prevalidationUnsupported === true;
    // 换验证方式会改主机名：只有持有认领的那一行才做（评审 C-1）
    if (hv.sslMethod === "txt" && hv.prevalidationUnsupported && from0 !== "active" && (await holdsClaim(row))) {
      hv = await reissueHostname({ ...row, cfHostnameId: hv.id }, "http", cfg);
      fellBack = true;
    }
    // 提前签发证书的途中客户已经把 CNAME 切到了 Kumi（原来的网站已经不在了）：证书改用 http 验证，切过来后自动签好，
    // 不再等证书 TXT（否则访客打不开，直到补上那条 TXT）。同样只有持有认领的那一行才改主机名
    if (hv.sslMethod === "txt" && from0 === "issuing" && hv.phase === "issuing" && !fellBack && (await pointsToKumi(detail, cfg.cnameTarget)) && (await holdsClaim(row))) {
      hv = await reissueHostname({ ...row, cfHostnameId: hv.id }, "http", cfg);
    }
    const cf: Partial<DomainRow> = { ...base, cfHostnameId: hv.id, cfStatus: clip32(hv.status), sslStatus: clip32(hv.sslStatus), cfValidation: validationOf(hv, prevValidation, fellBack) };
    const from = row.status as DomainStatus;
    const phase: string = hv.phase;
    const bad: Record<string, DomainCheckCode> = { moved: cnameCode(detail) ?? "CNAME_WRONG_TARGET", ssl_expired: "SSL_EXPIRED", ssl_failed: "SSL_FAILED", blocked: "HOSTNAME_BLOCKED", caa_blocked: "CAA_BLOCKED" };
    if (phase === "active") {
      // 预验证：主机名与证书都已生效，但访客还在原来的网站上——CNAME 切过来之前停在「证书已就绪，等你切换 CNAME」（7 天计时重来）
      if ((from === "issuing" || from === "cert_ready") && hv.sslMethod === "txt" && !(await pointsToKumi(detail, cfg.cnameTarget))) {
        if (from === "issuing") {
          if (await patchRow(row, { ...cf, status: "cert_ready", verifySince: t, lastCheckCode: "CNAME_SWITCH_PENDING" }, from)) await notifyTransition(row, "domain_cert_ready", null);
        } else await patchRow(row, { ...cf, lastCheckCode: "CNAME_SWITCH_PENDING" }, from);
        return t + nextDelay("cert_ready", Number(row.verifySince), t)!;
      }
      if (from !== "active") {
        const first = row.activeAt == null;
        if (await patchRow(row, { ...cf, status: "active", activeAt: row.activeAt ?? t, lastCheckCode: null }, from)) {
          await ensureRoutesEntry(row);
          if (first) await notifyTransition(row, "domain_active", null);
        }
      } else await patchRow(row, { ...cf, lastCheckCode: null }, from);
      return t + nextDelay("active", since, t)!;
    }
    // 已连接之后只认这几种变化（续期期间短暂回 issuing、带 CAA 提示不降级）；预验证时客户还没切 CNAME，moved 不算
    const counts = from === "active" ? ["moved", "ssl_expired", "ssl_failed", "blocked"].includes(phase) : phase in bad && !((from === "issuing" || from === "cert_ready") && phase === "moved");
    if (counts && from !== "attention") {
      const code = bad[phase]!;
      if (await patchRow(row, { ...cf, status: "attention", lastCheckCode: code }, from)) await notifyTransition(row, "domain_attention", code);
      return t + nextDelay("attention", since, t)!;
    }
    // 没有状态变化：更新检测结果（签发中给 CNAME 诊断，预验证给哪条 TXT 还没通过；需要处理时按当前 phase 更新原因）
    const prev = row.lastCheckCode as DomainCheckCode | null;
    // CNAME 已经指向 Kumi、域名服务过了宽限期仍说没看到 CNAME：被别的平台占用（见 TAKEN_EXTERNAL_AFTER_MS）
    const takenExternal = hv.sslMethod !== "txt" && hv.cnameNotSeen && detail.cname === "ok" && t - Math.max(Number(row.ownershipAt ?? t), Number(row.verifySince)) >= TAKEN_EXTERNAL_AFTER_MS;
    const issuingCode = hv.sslMethod === "txt" ? prevalidationCode(hv) : detail.dnsFailed ? prev : takenExternal ? "HOSTNAME_TAKEN_EXTERNAL" : fellBack && cnameCode(detail) ? "PREVALIDATION_UNSUPPORTED" : cnameCode(detail);
    const code = from === "attention" ? (bad[phase] ?? prev) : from === "issuing" ? issuingCode : from === "cert_ready" ? "CNAME_SWITCH_PENDING" : prev;
    await patchRow(row, { ...cf, lastCheckCode: code }, from);
    // 预验证的证书 TXT 刚建好时可能还没有值：十秒后再看一次补上（官方文档：validation_records 可能短暂为空）
    if (from === "issuing" && hv.sslMethod === "txt" && !hv.sslRecords.length) return t + 10_000;
    return t + nextDelay(from, since, t)!;
  } catch (e) {
    if (isTransient(e)) {
      // 「需要处理」时保留原因（否则界面的下一步会从重新签发变成改 DNS）
      await patchRow(row, { lastCheckAt: t, ...(row.status === "attention" ? {} : { lastCheckCode: "CF_UNAVAILABLE" as const }) }, row.status as DomainStatus).catch(() => undefined);
      return t + Math.max(e.retryAfterMs ?? MIN, 10_000);
    }
    throw e;
  }
}

/**
 * 连上（进 active）时按库整份写一次路径表（syncDomainRoutes：KV 不通 / 别的节点在写会自己排 domain_sync）。
 * 别的错误（例如数据库一时出错）也不丢：排这个主机的 domain_sync 稍后整份写（Worker 读不到键之前出中性 404）。
 */
async function ensureRoutesEntry(row: DomainRow): Promise<void> {
  try {
    await syncDomainRoutes(row.id);
  } catch (e) {
    log.warn("[domains] 连上时写路径表失败，排后台重试", { domainId: row.id, err: e instanceof Error ? e.message : String(e) });
    await queueHostSync(row.host).catch((err) => log.warn("[domains] 排路径表同步失败", { domainId: row.id, err: err instanceof Error ? err.message : String(err) }));
    kickScheduler();
  }
}

// ---------------------------------------------------------------- 视图

/** 用着这个域名的已发布页面：看得到的列出来，看不到的只计数 */
async function pagesOf(ctx: Context, id: string): Promise<{ pages: DomainPageRef[]; hidden: number; all: { id: string }[]; offline: DomainPageRef[] }> {
  const rows = await repo(LandingPages).find({ where: { workspaceId: ctx.workspaceId, domainId: id }, select: { id: true, path: true, publishedUrl: true, publishedVersion: true } });
  const live = rows.filter((r) => r.publishedVersion);
  // 下线了但还记着这个域名地址的页面（恢复上线回到原址；别人要用这个路径时会让出）：详情里列出来，看不到的不列
  const parked = rows.filter((r) => !r.publishedVersion);
  if (!rows.length) return { pages: [], hidden: 0, all: [], offline: [] };
  const assets = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(rows.map((r) => r.id)), deletedAt: IsNull() } });
  const perms = ctx.system ? null : await permissionsOf(ctx, assets);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const pages: DomainPageRef[] = [];
  let hidden = 0;
  for (const r of live) {
    const a = byId.get(r.id);
    if (!a) continue;
    if (perms && !atLeast(perms.get(a.id) ?? "none", "view")) {
      hidden++;
      continue;
    }
    pages.push({ id: r.id, name: a.name, path: r.path ?? "/", url: r.publishedUrl });
  }
  const offline: DomainPageRef[] = [];
  for (const r of parked) {
    const a = byId.get(r.id);
    if (a && (!perms || atLeast(perms.get(a.id) ?? "none", "view"))) offline.push({ id: r.id, name: a.name, path: r.path ?? "/", url: null });
  }
  return { pages, hidden, all: live.filter((r) => byId.has(r.id)).map((r) => ({ id: r.id })), offline };
}

const parseDetail = (s: string | null): DomainCheckDetail | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as DomainCheckDetail;
  } catch {
    return null;
  }
};

export function nextActionOf(row: Pick<DomainRow, "status" | "lastCheckCode"> & { redirectHost?: string | null }): DomainNextAction {
  switch (row.status) {
    case "dns_pending":
      return row.lastCheckCode === "HOSTNAME_TAKEN_KUMI" || row.lastCheckCode === "HOSTNAME_REJECTED" ? "resolve_conflict" : "set_dns";
    case "issuing":
      // 预验证：TXT 还没通过 → 去加 TXT；客户自己的 Cloudflare 区不支持预验证 → 直接切 CNAME（也是改 DNS）
      if (row.lastCheckCode === "HOSTNAME_TAKEN_EXTERNAL") return "resolve_conflict";
      return ["CNAME_NOT_FOUND", "CNAME_WRONG_TARGET", "CF_OWNERSHIP_PENDING", "SSL_TXT_PENDING", "PREVALIDATION_UNSUPPORTED"].includes(row.lastCheckCode ?? "") ? "set_dns" : "wait";
    case "cert_ready":
      return "switch_cname";
    case "active":
      return row.redirectHost ? "redirecting" : "publish";
    case "attention":
      if (row.lastCheckCode === "HOSTNAME_BLOCKED") return "contact_support";
      // 曾连上过的域名 7 天没重新验证转来的：所有权记录没找到 → 设 DNS；被别的工作空间认领 / 不被接受 → 处理冲突
      if (row.lastCheckCode === "OWNERSHIP_NOT_FOUND" || row.lastCheckCode === "OWNERSHIP_MISMATCH") return "set_dns";
      if (row.lastCheckCode === "HOSTNAME_TAKEN_KUMI" || row.lastCheckCode === "HOSTNAME_REJECTED") return "resolve_conflict";
      return row.lastCheckCode === "SSL_FAILED" || row.lastCheckCode === "SSL_EXPIRED" || row.lastCheckCode === "CAA_BLOCKED" ? "reissue" : "fix_dns";
    default:
      return "restart";
  }
}

/**
 * 预验证还没给出的记录（评审 I-1：分阶段出现）：Kumi 的 TXT 通过、认领之后才建自定义主机名，那时才有 cf_ownership；
 * ssl 的值再晚几秒（域名服务申请证书后）。界面据此显示「验证所有权后给出」/「生成中」。
 */
function pendingRecordsOf(method: "http" | "txt", v: DomainCfValidation | null): ("cf_ownership" | "ssl")[] {
  if (method !== "txt") return [];
  const out: ("cf_ownership" | "ssl")[] = [];
  if (!v?.ownership) out.push("cf_ownership");
  if (!v?.ssl.length) out.push("ssl");
  return out;
}

/** C3：验证方式——已建主机名的按它；还没建的按上次看到的 DNS 预估（添加前也看过一次），都没有按新子域名 */
function validationMethodOf(row: DomainRow): "http" | "txt" {
  const v = parseValidation(row.cfValidation);
  if (v) return v.method;
  const d = parseDetail(row.lastCheckDetail);
  return d ? methodFor(row, d) : "http";
}

/** 还没连上时到什么时候过期（7 天计时起点 domains.verifySince） */
function pendingExpiry(row: Pick<DomainRow, "status" | "verifySince">): number | null {
  if (row.status !== "dns_pending" && row.status !== "issuing" && row.status !== "cert_ready") return null;
  return Number(row.verifySince) + DOMAIN_VERIFY_WINDOW_MS;
}

export async function domainView(ctx: Context, id: string): Promise<DomainView> {
  const { asset, row } = await loadDomain(ctx, id, "view");
  const cfg = platformDomainsConfig();
  let profile: DomainView["profile"] = null;
  if (row.profileAssetId) {
    const p = await getAsset(ctx, row.profileAssetId, { withData: false }).catch(() => null);
    const visible = !!p;
    profile = { id: row.profileAssetId, name: visible ? p!.name : null };
  }
  const { pages, hidden, offline } = await pagesOf(ctx, id);
  const job = await getJob(ctx.workspaceId, CHECK_JOB, id);
  // C3：已建主机名的按它的验证方式；还没建的按上次检测看到的 DNS 预估
  const validation = parseValidation(row.cfValidation);
  const validationMethod = validationMethodOf(row);
  // C2：跳到这个域名的别的域名（看得到的）；C4：自己的 404 页（看得到才给名字）
  const fromRows = await repo(Domains).find({ where: { workspaceId: ctx.workspaceId, redirectHost: row.host }, select: { id: true, host: true } });
  const fromVisible = fromRows.length ? await listAssets(ctx, { kinds: [DOMAIN_KIND] }) : [];
  const redirectedFrom = fromRows.filter((r) => fromVisible.some((a) => a.id === r.id)).map((r) => r.host).sort();
  let notFoundPage: DomainView["notFoundPage"] = null;
  if (row.notFoundPageId) {
    const pg = pages.find((p) => p.id === row.notFoundPageId);
    notFoundPage = pg ? { id: pg.id, name: pg.name, path: pg.path } : null;
  }
  const status = row.status as DomainStatus;
  return {
    id,
    host: row.host,
    unicode: hostToUnicode(row.host),
    isApex: isApex(row.host),
    status,
    profile,
    records: cfg ? dnsRecords(ctx.workspaceId, row.host, cfg.cnameTarget, validation ?? { method: validationMethod, ownership: null, ssl: [] }) : [],
    check: { at: row.lastCheckAt == null ? null : Number(row.lastCheckAt), code: (row.lastCheckCode as DomainCheckCode | null) ?? null, detail: parseDetail(row.lastCheckDetail) },
    cert: { cfStatus: row.cfStatus, sslStatus: row.sslStatus },
    ownershipAt: row.ownershipAt == null ? null : Number(row.ownershipAt),
    activeAt: row.activeAt == null ? null : Number(row.activeAt),
    ptengineReg: row.ptengineReg as PtengineReg,
    ptengineRegDomain: row.ptengineRegDomain,
    ptengineRegisteredAt: row.ptengineRegisteredAt == null ? null : Number(row.ptengineRegisteredAt),
    pages,
    hiddenPages: hidden,
    offlinePages: offline,
    nextAction: nextActionOf(row),
    nextCheckAt: job && status !== "expired" ? Number(job.nextRunAt) : null,
    expiresAt: pendingExpiry(row),
    permission: asset.permission as DomainView["permission"],
    createdAt: Number(row.createdAt),
    redeploy: await (await import("../landing-pages/code.ts")).redeployState(ctx.workspaceId, id, ctx),
    ptengine: await (await import("./ptengine-reg.ts")).ptengineOfView(ctx, row),
    validation: validationMethod,
    pendingRecords: pendingRecordsOf(validationMethod, validation),
    redirectHost: row.redirectHost,
    redirectedFrom,
    notFoundPage,
  };
}

export async function listDomains(ctx: Context): Promise<DomainList> {
  const cfg = platformDomainsConfig();
  const used = await countDomains(ctx.workspaceId);
  // canAdd：调用人能不能添加域名（编辑者以上；界面据此出不出「添加域名…」）
  const canAdd = ctx.role === "owner" || ctx.role === "editor";
  if (!cfg) return { enabled: false, items: [], used, limit: DOMAINS_PER_WORKSPACE, rules: { reserved: [], allowLocalhost: false }, edge: HTTPS_EDGE, ptengineApi: false, canAdd: false };
  // 添加对话框的即时校验与服务端同一套格式规则（Kumi 自己的主机名不是机密；公共后缀表仍只在服务端）；
  // ptengineApi = Ptengine 登记接口的开关（打开后对话框给「登记进档案采集范围」的勾选）
  const rules = { reserved: cfg.reservedHosts, allowLocalhost: cfg.allowLocalhost };
  const ptengineApi = (await import("./ptengine-reg.ts")).trackingDomainsApiEnabled();
  const assets = await listAssets(ctx, { kinds: [DOMAIN_KIND] });
  if (!assets.length) return { enabled: true, items: [], used, limit: DOMAINS_PER_WORKSPACE, rules, edge: cfg.edge, ptengineApi, canAdd };
  const ids = assets.map((a) => a.id);
  const rows = new Map((await repo(Domains).find({ where: { workspaceId: ctx.workspaceId, id: In(ids) } })).map((r) => [r.id, r]));
  const counts = new Map<string, number>();
  for (const p of await repo(LandingPages).find({ where: { workspaceId: ctx.workspaceId, domainId: In(ids) }, select: { id: true, domainId: true, publishedVersion: true } }))
    if (p.publishedVersion && p.domainId) counts.set(p.domainId, (counts.get(p.domainId) ?? 0) + 1);
  const items = assets
    .filter((a) => rows.has(a.id))
    .map((a) => {
      const r = rows.get(a.id)!;
      return {
        id: a.id,
        host: r.host,
        unicode: hostToUnicode(r.host),
        status: r.status as DomainStatus,
        profileAssetId: r.profileAssetId,
        ptengineReg: r.ptengineReg as PtengineReg,
        lastCheckCode: (r.lastCheckCode as DomainCheckCode | null) ?? null,
        activeAt: r.activeAt == null ? null : Number(r.activeAt),
        pages: counts.get(a.id) ?? 0,
        permission: a.permission as "view" | "edit" | "manage",
        createdAt: Number(r.createdAt),
        checkAt: r.lastCheckAt == null ? null : Number(r.lastCheckAt),
        checkDetail: parseDetail(r.lastCheckDetail),
        nextAction: nextActionOf(r),
        expiresAt: pendingExpiry(r),
        redirectHost: r.redirectHost,
        validation: validationMethodOf(r),
      };
    })
    .sort((a, b) => a.host.localeCompare(b.host));
  return { enabled: true, items, used, limit: DOMAINS_PER_WORKSPACE, rules, edge: cfg.edge, ptengineApi, canAdd };
}

/**
 * 发布页 / 导入审阅填路径时的实时检查（只读）：规范化后的路径与结论——available / taken（被这个域名上别的在线页面占着）/ invalid / reserved / too_long。
 * 只要对域名有 view；不透露占用页面是哪一页（看得到的页面界面自己从详情里认）。pageId：发布页正在改的那一页（它自己占着不算）。
 * 与发布时的占用规则一致（server/landing-pages/publish.ts checkPlacement：只有在线页面算占用，下线页面记着的路径会让出）。
 */
export async function checkDomainPath(ctx: Context, id: string, raw: string, pageId: string | null): Promise<{ path: string; status: "available" | "taken" | PathError }> {
  await loadDomain(ctx, id, "view");
  const { normalizePath, validatePath } = await import("../../shared/domains/path.ts");
  const path = normalizePath(raw);
  const bad = validatePath(path);
  if (bad) return { path, status: bad };
  const holder = await repo(LandingPages).findOne({ where: { workspaceId: ctx.workspaceId, domainId: id, path }, select: { id: true, publishedVersion: true } });
  return { path, status: holder && holder.id !== pageId && holder.publishedVersion ? "taken" : "available" };
}

/** 工作空间里的域名个数（不含回收站里的；上限按它算） */
async function countDomains(workspaceId: string): Promise<number> {
  return repo(Assets).count({ where: { workspaceId, kind: DOMAIN_KIND, deletedAt: IsNull() } });
}

function assertUnderLimit(used: number): void {
  if (used >= DOMAINS_PER_WORKSPACE)
    fail(409, "每个工作空间最多接入 {n} 个域名：先删掉不用的域名再添加", { n: DOMAINS_PER_WORKSPACE }, { code: "domain_limit", details: { limit: DOMAINS_PER_WORKSPACE } });
}

// ---------------------------------------------------------------- 操作

/**
 * 添加域名前的检查（addDomain 与 Agent 的 domain_add 确认卡共用同一套）：编辑者以上；选了档案要对档案有 edit；格式、Kumi 自己的域名、
 * 别的工作空间已认领、本空间重复（含回收站）、上限 20。返回规范化的主机名、两条 DNS 记录与按档案采集域名算出的 Ptengine 登记情况。
 * 重复与上限在 addDomain 的事务里还会锁住工作空间再查一次（这里只是提前说清，不防并发）。
 */
export async function checkAddDomain(ctx: Context, input: { host: string; profileAssetId?: string | null }) {
  requireEdit(ctx);
  const cfg = requireConfig();
  const n = normalizeHostStrict(String(input.host ?? ""), { reserved: cfg.reservedHosts, allowLocalhost: cfg.allowLocalhost });
  if (isHostError(n)) throw new ApiError(400, HOST_ERROR_TEXT[n.error], { code: "domain_host_invalid", details: { reason: n.error } });
  const host = n.ascii;
  const profileAssetId = input.profileAssetId || null;
  let profileName: string | null = null;
  if (profileAssetId) {
    const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
    profileName = (await loadProfile(ctx, profileAssetId, "edit")).asset.name;
  }
  const claim = await repo(DomainClaims).findOneBy({ host });
  if (claim && claim.workspaceId !== ctx.workspaceId) fail(409, "{host} 已经被另一个 Kumi 工作空间接入了", { host: n.unicode }, { code: "domain_taken_kumi" });
  await assertNotAdded(ctx.workspaceId, host, n.unicode);
  assertUnderLimit(await countDomains(ctx.workspaceId));
  const calc = await (await import("./ptengine-reg.ts")).calcForProfile(ctx.workspaceId, host, profileAssetId);
  // C3：添加前先看一眼 DNS——主机名已经解析到别处（正在用的网站）就是预验证，CNAME 标「证书签好再切」；确认卡与添加后第一屏就按它说，
  // 不会先叫人切 CNAME、等第一次检测后再改口（查询失败按新子域名处理，第一次检测会更正）
  const look = await lookup(host, dnsResolver({ quick: true })).catch(() => null);
  const detail = look ? diagnose(ctx.workspaceId, host, cfg.cnameTarget, look) : null;
  const method: SslMethod = detail && !detail.dnsFailed && (detail.cname === "wrong_target" || detail.cname === "a_record") ? "txt" : "http";
  return { host, unicode: n.unicode, isApex: isApex(host), profileAssetId, profileName, records: dnsRecords(ctx.workspaceId, host, cfg.cnameTarget, { method, ownership: null, ssl: [] }), validation: method, detail: detail && !detail.dnsFailed ? detail : null, calc };
}

/** 本空间已经添加过（在回收站里的提示去恢复） */
async function assertNotAdded(workspaceId: string, host: string, unicode: string): Promise<void> {
  const dup = await repo(Domains).findOne({ where: { workspaceId, host }, select: { id: true } });
  if (!dup) return;
  const a = await repo(Assets).findOne({ where: { id: dup.id, workspaceId }, select: { id: true, deletedAt: true } });
  if (a?.deletedAt) fail(409, "{host} 在回收站里：从回收站恢复就能继续用", { host: unicode }, { code: "domain_in_trash", details: { id: dup.id } });
  fail(409, "这个工作空间已经添加过 {host}", { host: unicode }, { code: "domain_exists", details: { id: dup.id } });
}

/**
 * 添加域名：编辑者以上；选了档案还要对档案有 edit。检查格式、Kumi 自己的域名、别的工作空间已认领、本空间重复、上限 20。
 * 按档案的采集域名算 Ptengine 登记（ptengine-reg.ts）；registerPtengine = 对话框里明确勾选了「登记进档案的采集范围」，开关打开时才真的登记。
 */
export async function addDomain(ctx: Context, input: { host: string; profileAssetId?: string | null; registerPtengine?: boolean }): Promise<DomainView> {
  const { host, unicode, profileAssetId, detail } = await checkAddDomain(ctx, input);
  const reg = await import("./ptengine-reg.ts");
  const id = `domain_${randomUUID().replaceAll("-", "")}`;
  const t = now();
  await transaction(async () => {
    // 同一工作空间的添加串行（pg 锁工作空间行）：上限与重复的检查不被并发绕过
    await lockTree(ctx.workspaceId);
    await assertNotAdded(ctx.workspaceId, host, unicode);
    assertUnderLimit(await countDomains(ctx.workspaceId));
    // 登记状态在事务里按档案现在的采集域名重算（与 setProfileDomains 串行，见 regCalcLocked）
    const calc = await regCalcLocked(ctx.workspaceId, host, profileAssetId);
    await createAsset(ctx, DOMAIN_KIND, host, { unicode, status: "dns_pending", ptengineReg: calc.reg, profileAssetId }, { id });
    await repo(Domains).insert({
      id,
      workspaceId: ctx.workspaceId,
      host,
      profileAssetId,
      status: "dns_pending",
      ownershipAt: null,
      cfHostnameId: null,
      cfStatus: null,
      sslStatus: null,
      lastCheckAt: null,
      lastCheckCode: null,
      // 添加前看到的 DNS（checkAddDomain）：还没检测过（lastCheckAt 为空），只用来预估验证方式
      lastCheckDetail: detail ? JSON.stringify(detail) : null,
      activeAt: null,
      // Ptengine 采集登记：按档案的采集域名算（ptengine-reg.ts）
      ptengineReg: calc.reg,
      ptengineRegDomain: calc.regDomain,
      ptengineRegAt: clock(),
      ptengineRemindedAt: null,
      routesRev: 0,
      verifySince: clock(),
      // 添加时选了档案 = 人为选择（之后导入档案的自动归属不会再动它）；没选 = 从没定过
      profileAssignedVia: profileAssetId ? "manual" : null,
      profileAssignedAt: profileAssetId ? t : null,
      profileAssignedBy: profileAssetId ? ctx.userId || "system" : null,
      autoProfileId: null,
      autoAssignedAt: null,
      ptengineRegisteredAt: null,
      redirectHost: null,
      notFoundPageId: null,
      cfValidation: null,
      createdBy: ctx.userId || "system",
      createdAt: t,
      updatedAt: t,
    });
    await scheduleCheck(ctx.workspaceId, id, clock());
  });
  kickScheduler();
  await audit(ctx, "domain.added", id, { host, profileAssetId });
  // 勾了登记（开关开时才调 Ptengine）：失败不影响添加，结果写在 ptengineReg（failed 可重试）
  await reg.registerAfterBind(ctx, id, input.registerPtengine).catch((e) => log.warn("[domains] 添加后登记 Ptengine 没成", { domainId: id, err: e instanceof Error ? e.message : String(e) }));
  return domainView(ctx, id);
}

/** 立即检测：能看到就能点（成员以上）；同一域名 10 秒只认一次（跨节点）；在请求里同步跑一次 */
export async function checkNow(ctx: Context, id: string): Promise<DomainView> {
  requireRun(ctx);
  requireConfig();
  await loadDomain(ctx, id, "view");
  // 先拿租约再扣名额：后台正在检测这个域名时直接说正在检测，不占「立即检测」的名额
  const lease = `domain-check-run:${id}`;
  if (!(await tryAcquire(lease, 1, CHECK_LEASE_MS))) fail(409, "正在检测这个域名，请稍后再试", undefined, { code: "domain_busy" });
  let next: number | null;
  try {
    const rl = await rateLimit(`domain-check:${id}`, 1, CHECK_NOW_WINDOW_MS);
    if (!rl.ok) fail(429, "刚检测过，{n} 秒后可以再检测一次", { n: rl.retryAfter }, { code: "domain_check_throttled", details: { retryAfter: rl.retryAfter } });
    try {
      next = await withRegReminder(ctx.workspaceId, id, await checkOnce(ctx.workspaceId, id));
    } catch (e) {
      log.warn("[domains] 立即检测失败", { domainId: id, err: e instanceof Error ? e.message : String(e) });
      fail(502, "证书与域名服务调用失败，请稍后再试", undefined, { code: "domain_service_error" });
    }
  } finally {
    await giveBack(lease).catch(() => undefined);
  }
  const r = { nextRunAt: next! };
  if (r!.nextRunAt === null) await removeJob(ctx.workspaceId, CHECK_JOB, id);
  else await scheduleCheck(ctx.workspaceId, id, r!.nextRunAt);
  return domainView(ctx, id);
}

/** 暂时不通 → 503（带 retryAfter 秒），其余照抛 */
function serviceBusy(e: unknown): never {
  if (isTransient(e)) {
    const retryAfter = Math.max(1, Math.ceil((e.retryAfterMs ?? 30_000) / 1000));
    fail(503, "证书与域名服务暂时不可用，请稍后再试", undefined, { code: "domain_service_busy", details: { retryAfter } });
  }
  if (e instanceof CfDomainError) fail(502, "证书与域名服务调用失败，请稍后再试", undefined, { code: "domain_service_error" });
  throw e;
}

/** 重新签发（签发失败 / 证书过期 / CAA 修好后）：PATCH 触发重新验证，不行就删了重建；回到「证书签发中」 */
export async function reissueDomain(ctx: Context, id: string): Promise<DomainView> {
  requireEdit(ctx);
  const cfg = requireConfig();
  const { row } = await loadDomain(ctx, id, "edit");
  // 只在证书类问题（签发失败 / 过期 / CAA）时放行；CNAME 类先改 DNS，被封禁的联系支持
  const action = nextActionOf(row);
  if (action === "contact_support") fail(409, "这个域名被证书与域名服务停用了，重新签发也没用：请联系 Kumi 支持", undefined, { code: "domain_blocked" });
  if (action === "fix_dns" || (row.status === "attention" && action !== "reissue")) fail(409, "先按接入指引修改 DNS：CNAME 指向 Kumi 之后会自动恢复，不需要重新签发", undefined, { code: "domain_fix_dns_first" });
  if (action !== "reissue") fail(409, "现在不需要重新签发", undefined, { code: "domain_reissue_not_needed" });
  const lease = `domain-check-run:${id}`;
  if (!(await tryAcquire(lease, 1, CHECK_LEASE_MS))) fail(409, "正在检测这个域名，请稍后再试", undefined, { code: "domain_busy" });
  try {
    // 只有持有认领的那一行能重建主机名（评审 C-1）；验证方式沿用建主机名时的（评审 I-2）
    if (!(await holdsClaim(row))) fail(409, "域名的状态刚刚变了，请刷新后再试", undefined, { code: "domain_state_changed" });
    const prev = parseValidation(row.cfValidation);
    const method: SslMethod = prev?.method ?? "http";
    let hv: HostnameView;
    try {
      hv = row.cfHostnameId ? await reissueHostname(row, method, cfg) : (await ensureHostname(row.host, cfg, method)).hostname;
    } catch (e) {
      serviceBusy(e);
    }
    await patchRow(row, { cfHostnameId: hv!.id, cfStatus: clip32(hv!.status), sslStatus: clip32(hv!.sslStatus), cfValidation: validationOf(hv!, prev, prev?.prevalidationUnsupported === true), status: "issuing", lastCheckCode: null, lastCheckAt: clock() }, row.status as DomainStatus);
  } finally {
    await giveBack(lease).catch(() => undefined);
  }
  // 重新计时：签发阶段的 7 天从现在算
  await scheduleCheck(ctx.workspaceId, id, clock() + MIN, { restartWindow: true });
  await audit(ctx, "domain.reissued", id, { host: row.host });
  return domainView(ctx, id);
}

/** 重新开始（已过期）：回到等待 DNS，7 天计时重来，马上检测一次 */
export async function restartDomain(ctx: Context, id: string): Promise<DomainView> {
  requireEdit(ctx);
  requireConfig();
  const { row } = await loadDomain(ctx, id, "edit");
  if (row.status !== "expired") fail(409, "只有已过期的域名需要重新开始", undefined, { code: "domain_not_expired" });
  await transaction(async () => {
    if (!(await patchRow(row, { status: "dns_pending", lastCheckCode: null, lastCheckDetail: null, lastCheckAt: null }, "expired"))) fail(409, "域名的状态刚刚变了，请刷新后再试", undefined, { code: "domain_state_changed" });
    await scheduleCheck(ctx.workspaceId, id, clock(), { restartWindow: true });
  });
  kickScheduler();
  await audit(ctx, "domain.restarted", id, { host: row.host });
  return domainView(ctx, id);
}

export type ProfileChangeResult = DomainView;

/**
 * 改所属档案：编辑者以上、对域名 edit、对新档案 edit。域名下有已发布页面时（追踪代码会跟着换）先 409 domain_profile_confirm 返回影响清单，
 * 带 confirm 再改，并重新部署这些页面。
 */
export async function setDomainProfile(ctx: Context, id: string, input: { profileAssetId: string | null; confirm?: boolean; registerPtengine?: boolean }, ui: Locale): Promise<ProfileChangeResult> {
  requireEdit(ctx);
  const { row } = await loadDomain(ctx, id, "edit");
  const next = input.profileAssetId || null;
  if (next === row.profileAssetId) return domainView(ctx, id);
  // 换掉 / 解绑原来的档案也要对它有编辑权限（原档案已删除的不要求），新档案同样要编辑权限（§3.8）
  await assertBoundProfileEditable(ctx, row);
  if (next) {
    const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
    await loadProfile(ctx, next, "edit");
  }
  const { pages, hidden, all } = await pagesOf(ctx, id);
  if (all.length && !input.confirm)
    fail(409, "这个域名上有 {n} 个已发布的页面，换档案后它们的 Ptengine 追踪代码会跟着换、重新部署", { n: all.length }, { code: "domain_profile_confirm", details: { pages, hidden } });
  const { applyToDomain } = await import("../landing-pages/code.ts");
  const reg = await import("./ptengine-reg.ts");
  await profileTxHook?.();
  // 改档案、按新档案的采集域名重算 Ptengine 登记（换了档案总是重新计时提醒）、排重新部署在同一个事务里（后台任务 lp_code_redeploy，任务键 = 域名 id；进度在详情的 redeploy 里）
  await transaction(async () => {
    const calc = await regCalcLocked(ctx.workspaceId, row.host, next);
    await patchRow(row, { profileAssetId: next, ...assignedBy(ctx, "manual"), ...reg.regFields(null, calc, clock()) });
    if (all.length) await applyToDomain(ctx, id, ui);
    await (await import("../landing-pages/ontology.ts")).scheduleRewrite(ctx.workspaceId, { domainId: id });
  });
  kickScheduler();
  await audit(ctx, "domain.profile_changed", id, { host: row.host, profileAssetId: next });
  await reg.registerAfterBind(ctx, id, input.registerPtengine).catch((e) => log.warn("[domains] 换档案后登记 Ptengine 没成", { domainId: id, err: e instanceof Error ? e.message : String(e) }));
  return domainView(ctx, id);
}

/**
 * 域名级的边缘设置（C2 整域跳转 / C4 自己的 404 页）：编辑者以上、对域名 edit。给了的字段才改（null = 取消）。
 *   redirectHost：同一工作空间里另一个已连接（active）域名的主机名（不在回收站）；不能是自己、不能成环（顺着对方的跳转走回来；事务里锁住两行后再查）；
 *     这个域名上还有在线页面时 409 domain_has_pages（先下线或换地址）；设了跳转就不再有 404 页。
 *   notFoundPageId：发布在本域名上的在线页面（要能看到）；设了跳转的域名不能设。
 * 同一事务改行并 routesRev + 1，提交后同步路径表（KV 里 redirect / notFound，Worker 行为见 sandbox/cloudflare-dispatch/worker.js）。
 */
export async function setDomainRouting(ctx: Context, id: string, input: { redirectHost?: string | null; notFoundPageId?: string | null }): Promise<DomainView> {
  requireEdit(ctx);
  requireConfig();
  const { row } = await loadDomain(ctx, id, "edit");
  const patch: Partial<DomainRow> = {};
  if (input.redirectHost !== undefined) {
    const target = input.redirectHost === null ? null : String(input.redirectHost).trim().toLowerCase().replace(/\.+$/, "");
    // 先查一次给出就地错误；事务里锁住两行后再查（并发互相设跳转也成不了环，评审 M-1）
    if (target) await assertRedirectTarget(ctx, row, target);
    patch.redirectHost = target || null;
    if (target) patch.notFoundPageId = null;
  }
  if (input.notFoundPageId !== undefined) {
    const pageId = input.notFoundPageId || null;
    if (pageId) {
      if (patch.redirectHost !== undefined ? patch.redirectHost : row.redirectHost)
        fail(409, "这个域名设置了跳转，没有自己的页面，不能设 404 页：先取消跳转", undefined, { code: "domain_redirects" });
      const { loadPage } = await import("../landing-pages/service.ts");
      await loadPage(ctx, pageId, "view");
      const live = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId, domainId: id, publishedVersion: Not(IsNull()) }, select: { id: true } });
      if (!live) fail(409, "404 页要选发布在这个域名上的页面", undefined, { code: "domain_not_found_page_invalid" });
    }
    patch.notFoundPageId = pageId;
  }
  if (!Object.keys(patch).length) return domainView(ctx, id);
  const { bumpRoutesRev } = await import("./routes.ts");
  await transaction(async () => {
    await lockDomainRow(ctx.workspaceId, id);
    if (patch.redirectHost) {
      // 锁住目标行（按 id 顺序锁两行，避免互相设跳转时死锁）再查目标与成环
      const t = await repo(Domains).findOne({ where: { workspaceId: ctx.workspaceId, host: patch.redirectHost }, select: { id: true } });
      for (const lid of [id, t?.id].filter((x): x is string => !!x).sort()) await lockDomainRow(ctx.workspaceId, lid);
      await assertRedirectTarget(ctx, row, patch.redirectHost);
    }
    // 锁内再确认：要设跳转时这个域名上没有在线页面（与发布串行）
    if (patch.redirectHost) {
      const live = await repo(LandingPages).count({ where: { workspaceId: ctx.workspaceId, domainId: id, publishedVersion: Not(IsNull()) } });
      if (live) {
        const { pages, hidden } = await pagesOf(ctx, id);
        throw new ApiError(409, msg("这个域名上还有 {n} 个已发布的页面：设跳转前先把它们下线或换到别的地址"), { params: { n: live }, code: "domain_has_pages", details: { pages, hidden } });
      }
    }
    if (patch.notFoundPageId) {
      const live = await repo(LandingPages).exists({ where: { id: patch.notFoundPageId, workspaceId: ctx.workspaceId, domainId: id, publishedVersion: Not(IsNull()) } });
      if (!live) fail(409, "404 页要选发布在这个域名上的页面", undefined, { code: "domain_not_found_page_invalid" });
    }
    await patchRow(row, patch);
    await bumpRoutesRev(id);
  });
  await syncDomainRoutes(id).catch((e) => log.warn("[domains] 改跳转 / 404 页后同步路径表失败（已排后台重试）", { domainId: id, err: e instanceof Error ? e.message : String(e) }));
  await audit(ctx, "domain.routing_changed", id, { host: row.host, ...patch });
  return domainView(ctx, id);
}

/**
 * 跳转目标：同一工作空间的另一个已连接域名（不在回收站），不是自己；不连跳（评审 I2）——目标自己在跳转（访客要跳两次，也可能绕回来）、
 * 或已经有别的域名跳到这个域名（设了之后它们就连跳）都拒绝。不连跳也就不会成环。
 */
async function assertRedirectTarget(ctx: Context, row: DomainRow, target: string): Promise<void> {
  const details = { redirectHost: target };
  if (target === row.host) fail(409, "不能跳转到这个域名自己", undefined, { code: "domain_redirect_self", details });
  const rows = await repo(Domains).find({ where: { workspaceId: ctx.workspaceId }, select: { id: true, host: true, status: true, redirectHost: true } });
  const alive = new Set((await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: DOMAIN_KIND, deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
  const live = rows.filter((r) => alive.has(r.id));
  const t = live.find((r) => r.host === target);
  // 只跳到已连接的域名（评审 M-3）：跳过去就要能打开
  if (!t || t.status !== "active") fail(409, "只能跳转到这个工作空间里另一个已连接的域名", undefined, { code: "domain_redirect_target", details });
  if (t.redirectHost)
    fail(409, "{to} 自己跳转到了 {next}：直接选 {next}，访客不用连跳两次", { to: hostToUnicode(target), next: hostToUnicode(t.redirectHost) }, { code: "domain_redirect_chain", details: { ...details, next: t.redirectHost } });
  const from = live.filter((r) => r.id !== row.id && r.redirectHost === row.host).map((r) => r.host).sort();
  if (from.length)
    fail(409, "{from} 正跳转到这个域名：先把它们改成直接跳到别处或取消，这个域名才能再跳转", { from: from.map(hostToUnicode).join(", ") }, { code: "domain_redirected_here", details: { ...details, from } });
}

/** 域名进回收站 / 彻底删除时：别的域名跳到它的跳转取消（同一事务 bump，返回要同步的主机） */
async function dropRedirectsTo(workspaceId: string, host: string): Promise<string[]> {
  const from = await repo(Domains).find({ where: { workspaceId, redirectHost: host }, select: { id: true, host: true } });
  if (!from.length) return [];
  const { bumpRoutesRev, queueHostSync } = await import("./routes.ts");
  await repo(Domains).update({ workspaceId, redirectHost: host }, { redirectHost: null, updatedAt: now() });
  for (const d of from) {
    await bumpRoutesRev(d.id);
    await queueHostSync(d.host);
  }
  afterCommit(kickScheduler);
  return from.map((d) => d.host);
}

/**
 * 换档案后这个域名上页面的后台重新部署：失败 / 部分失败时「重试」（从头再来），截断时「继续」（同代码标签的 lp_code_redeploy）。
 * 权限同改档案：编辑者以上 + 域名 edit + 所绑档案 edit（档案已删除不要求）。
 */
export async function redeployDomain(ctx: Context, id: string, mode: "retry" | "continue", ui: Locale): Promise<DomainView> {
  requireEdit(ctx);
  const { row } = await loadDomain(ctx, id, "edit");
  await assertBoundProfileEditable(ctx, row);
  const { retryDomainRedeploy } = await import("../landing-pages/code.ts");
  await retryDomainRedeploy(ctx, id, mode, ui);
  return domainView(ctx, id);
}

/**
 * 在当前事务里按档案的采集域名算 Ptengine 登记（添加 / 换档案共用）：pg 先锁住档案行再读 domains（带 domainsReadAt），与唯一写口
 * setProfileDomains（事务第一句就是对同一行的条件更新）串行——它先提交就读到新列表；我们先提交，它随后的 resettleProfile 会把这个已归属的域名一起重算。
 * sqlite 整个写事务本来串行。不在事务外算，免得并发时写进按旧列表算出来的结论。
 */
async function regCalcLocked(workspaceId: string, host: string, profileAssetId: string | null) {
  const reg = await import("./ptengine-reg.ts");
  if (profileAssetId && !isSqlite()) {
    const { PtengineProfiles } = await import("../db/entities.ts");
    await repo(PtengineProfiles).createQueryBuilder("p").where("p.id = :id AND p.workspaceId = :ws", { id: profileAssetId, ws: workspaceId }).setLock("pessimistic_write").getOne();
  }
  return reg.calcForProfile(workspaceId, host, profileAssetId);
}

/** 测试用：换档案的事务开始之前插一段（模拟这时别处刷新了档案的采集域名） */
let profileTxHook: (() => Promise<void>) | undefined;
export function _setProfileTxHookForTests(fn: typeof profileTxHook): void {
  profileTxHook = fn;
}

/** 档案归属来源（domains.profileAssignedVia / At / By）：manual = 人为选择（含解绑、撤回自动归属），auto_init = 导入档案后的初始化自动归属 */
export type ProfileAssignedVia = "manual" | "auto_init";
const assignedBy = (ctx: Context, via: ProfileAssignedVia) => ({ profileAssignedVia: via, profileAssignedAt: now(), profileAssignedBy: ctx.userId || "system" });

/**
 * 条件改所属档案（导入 Ptengine 档案后的自动归属与「撤回 / 撤销」，server/integrations/ptengine/init.ts）：
 * 只在域名此刻的档案还是 from（null = 未归属）时改成 to——两个节点、两个档案同时抢同一个未归属域名只有一路写上；
 * neverAssigned：还要求这个域名从没定过档案（profileAssignedVia 与 autoProfileId 都为空）——自动归属用它，人为解绑过、撤回过的不会被归回来。
 * via = auto_init 时写 autoProfileId / autoAssignedAt（初始化清单按它判断自动归属 / 已改回 / 已改到别处）。
 * 编辑者以上、对域名 edit；写上后记下归属来源，按新档案重算 Ptengine 登记，并在同一个事务里给域名上的
 * 已发布页面排重新部署（applyToDomain → lp_code_redeploy，追踪代码跟着换）。返回是否写上。
 */
export async function setDomainProfileIf(ctx: Context, id: string, from: string | null, to: string | null, ui: Locale, o: { via: ProfileAssignedVia; audit: string; neverAssigned?: boolean }): Promise<boolean> {
  requireEdit(ctx);
  const { row } = await loadDomain(ctx, id, "edit");
  if ((row.profileAssetId ?? null) !== from || from === to) return false;
  if (o.neverAssigned && (row.profileAssignedVia || row.autoProfileId)) return false;
  const reg = await import("./ptengine-reg.ts");
  const { applyToDomain } = await import("../landing-pages/code.ts");
  let written = false;
  await profileTxHook?.();
  await transaction(async () => {
    const calc = await regCalcLocked(ctx.workspaceId, row.host, to);
    // 初始化自动归属（含撤销撤回）记下自动归到的档案（只由初始化写，人为操作不清，评审 I-5）
    const fields = { profileAssetId: to, ...assignedBy(ctx, o.via), ...(o.via === "auto_init" && to ? { autoProfileId: to, autoAssignedAt: now() } : {}), ...reg.regFields(null, calc, clock()) };
    const where: Record<string, unknown> = { id, workspaceId: ctx.workspaceId, profileAssetId: from === null ? IsNull() : from };
    if (o.neverAssigned) Object.assign(where, { profileAssignedVia: IsNull(), autoProfileId: IsNull() });
    const r = await repo(Domains).update(where, { ...fields, updatedAt: now() });
    if (!r.affected) return;
    written = true;
    Object.assign(row, fields);
    await writeSummary(row);
    const { all } = await pagesOf(ctx, id);
    if (all.length) await applyToDomain(ctx, id, ui);
    await (await import("../landing-pages/ontology.ts")).scheduleRewrite(ctx.workspaceId, { domainId: id });
  });
  if (!written) return false;
  kickScheduler();
  await audit(ctx, "domain.profile_changed", id, { host: row.host, profileAssetId: to, via: o.audit });
  return true;
}

/** 域名绑着的档案还在时，要求对它有编辑权限（删除、换档案都要，§3.8）；档案已删除或进了回收站就不要求 */
async function assertBoundProfileEditable(ctx: Context, row: Pick<DomainRow, "profileAssetId">): Promise<void> {
  if (!row.profileAssetId) return;
  const alive = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true } });
  if (!alive) return;
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  await loadProfile(ctx, row.profileAssetId, "edit");
}

/**
 * 删除（移到回收站，30 天内可恢复；彻底删除走资产回收站）：编辑者以上、对域名 manage。下面有已发布页面时 409 domain_has_pages 列出页面
 * （看不到的只给个数）；takeDownAll = 先把这些页面全部下线再删（每页要能编辑）。
 * removeFromProfile = 删除确认里勾了「同时从档案移除」（§3.5-5，只在 ptengine-reg.ts removeOptionOf 成立时可选，默认不勾）：删除后调 Ptengine 移除，
 * 结果在 ptengineRemove（失败不影响删除）。
 */
export async function deleteDomain(ctx: Context, id: string, o: { takeDownAll?: boolean; removeFromProfile?: boolean }, ui: Locale): Promise<{ ptengineRemove?: "removed" | "failed" }> {
  requireEdit(ctx);
  const { row } = await loadDomain(ctx, id, "manage");
  await assertBoundProfileEditable(ctx, row);
  const reg = await import("./ptengine-reg.ts");
  const removeVia = await reg.prepareRemove(ctx, row, o.removeFromProfile);
  const { pages, hidden, all } = await pagesOf(ctx, id);
  if (all.length) {
    if (!o.takeDownAll) throw hasPagesError(pages, hidden);
    if (hidden) fail(403, "这个域名上还有 {n} 个你看不到的已发布页面，不能替你下线：请页面的所有者先下线", { n: hidden }, { code: "domain_pages_forbidden" });
    await takeDownAll(ctx, row, pages, ui);
  }
  const { trashAsset } = await import("../assets/repo.ts");
  await trashAsset(ctx, id);
  kickScheduler();
  await audit(ctx, "domain.deleted", id, { host: row.host, tookDown: all.length });
  if (!removeVia) return {};
  return { ptengineRemove: await reg.removeAfterDelete(ctx, row, removeVia) };
}

/**
 * 「全部下线后删除」：每页要能编辑；一个事务里锁住域名行、把这些页面标成下线并清掉地址（C4 的 404 页一起清）、routesRev + 1、
 * 排每页边缘脚本的墓碑任务（lp_script_down）与应用发布地址的键同步；提交后同步路径表。旧脚本的下线在后台做，多节点可恢复。
 */
async function takeDownAll(ctx: Context, row: DomainRow, pages: DomainPageRef[], ui: Locale): Promise<void> {
  const { loadPage } = await import("../landing-pages/service.ts");
  for (const p of pages) await loadPage(ctx, p.id, "edit");
  const P = await import("../landing-pages/publish.ts");
  const E = await import("../landing-pages/edge.ts");
  const { bumpRoutesRev } = await import("./routes.ts");
  const ids = pages.map((p) => p.id);
  const taken: { id: string; slug: string }[] = [];
  await transaction(async () => {
    await lockDomainRow(ctx.workspaceId, row.id);
    const live = await repo(LandingPages).find({ where: { workspaceId: ctx.workspaceId, domainId: row.id, id: In(ids), publishedVersion: Not(IsNull()) }, select: { id: true, slug: true } });
    if (!live.length) return;
    await repo(LandingPages).update({ workspaceId: ctx.workspaceId, id: In(live.map((p) => p.id)) }, { publishedVersion: null, publishedUrl: null, domainId: null, path: null, updatedAt: now() });
    await repo(Domains).update({ id: row.id, workspaceId: ctx.workspaceId }, { notFoundPageId: null, updatedAt: now() });
    await bumpRoutesRev(row.id);
    for (const p of live) {
      await P.queueScriptDown(ctx.workspaceId, p.id);
      await E.queuePageEdge(p);
    }
    taken.push(...live);
  });
  if (!taken.length) return;
  await syncDomainRoutes(row.id).catch((e) => log.warn("[domains] 全部下线后同步路径表失败（已排后台重试）", { domainId: row.id, err: e instanceof Error ? e.message : String(e) }));
  const { forgetHosted } = await import("../landing-pages/hosting.ts");
  const { onPagePublished } = await import("../landing-pages/ontology.ts");
  for (const p of taken) {
    await E.syncPageEdge(p).catch(() => undefined);
    await forgetHosted(p.id);
    await onPagePublished(ctx, p.id, ui).catch((e) => log.warn("[domains] 更新本体里的落地页失败", { pageId: p.id, err: e instanceof Error ? e.message : String(e) }));
  }
}

function hasPagesError(pages: DomainPageRef[], hidden: number): ApiError {
  return new ApiError(409, msg("这个域名上还有 {n} 个已发布的页面：先把它们下线或换到别的地址，或者选择「全部下线后删除」"), {
    params: { n: pages.length + hidden },
    code: "domain_has_pages",
    details: { pages, hidden },
  });
}

// ---------------------------------------------------------------- 资产钩子（server/assets/hooks.ts 调用）

/**
 * pg：在当前事务里锁住域名行（SELECT … FOR UPDATE）。落地页发布写库（server/landing-pages/publish.ts writeRow）在事务里锁同一行，
 * 所以「发布到这个域名」与「域名进回收站 / 彻底删除」串行：不会出现页面在线而域名进了回收站。sqlite 整个写事务本来串行，跳过。
 */
async function lockDomainRow(workspaceId: string, id: string): Promise<void> {
  if (isSqlite()) return;
  await repo(Domains).createQueryBuilder("d").where("d.id = :id AND d.workspaceId = :ws", { id, ws: workspaceId }).setLock("pessimistic_write").getOne();
}

/** 彻底删除的写库事务里（server/assets/hooks.ts onPurge）：锁住域名行后再确认没有已发布页面（与发布串行） */
export async function assertNoLivePagesLocked(workspaceId: string, id: string): Promise<void> {
  await lockDomainRow(workspaceId, id);
  const live = await repo(LandingPages).count({ where: { workspaceId, domainId: id, publishedVersion: Not(IsNull()) } });
  if (live) throw hasPagesError([], live);
}

/** 进回收站前（事务内）：先锁域名行（与发布串行），有已发布页面就拦；否则排一次检测，由它释放主机名（Cloudflare 调用不放在事务里） */
export async function beforeTrashDomain(ctx: Context, id: string, batch: string[] = [id]): Promise<void> {
  // 经资产回收站 / 删目录删除也要对所绑档案有编辑权限（同 deleteDomain，§3.8）；系统维护跳过
  if (!ctx.system) {
    const row = await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, profileAssetId: true } });
    if (row) await assertBoundProfileEditable(ctx, row);
  }
  await lockDomainRow(ctx.workspaceId, id);
  // 同一批一起进回收站的页面不算（落地页自己的回收站钩子会把它们下线、清掉地址）
  const together = new Set(batch);
  const { pages, all } = await pagesOf(ctx, id);
  const blocking = all.filter((p) => !together.has(p.id));
  const shown = pages.filter((p) => !together.has(p.id));
  if (blocking.length) throw hasPagesError(shown, blocking.length - shown.length);
  // 下线的页面记着的这个域名上的地址一起清掉（恢复上线时回到 Kumi 默认地址，不指向进了回收站的域名）
  await forgetPageAddresses(ctx.workspaceId, id);
  // 别的域名跳到它的跳转一起取消（C2：不跳到进了回收站的域名）
  const self = await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, host: true } });
  if (self) await dropRedirectsTo(ctx.workspaceId, self.host);
  // 改 payload（带 trashedAt）：这一刻正在跑的那一轮检测写回时发现 payload 变了，会马上再跑一次去释放（jobs.ts 用 expectPayload）
  const job = await getJob(ctx.workspaceId, CHECK_JOB, id);
  const p = payloadOf(job?.payload);
  await ensureJob(ctx.workspaceId, CHECK_JOB, id, clock(), { ...p, trashedAt: clock() } satisfies JobPayload);
}

/** 从回收站恢复前（事务内）：上限、重新检测（主机名可能已被别人认领），7 天计时重来 */
export async function beforeRestoreDomain(ctx: Context, id: string, batch: string[] = [id]): Promise<void> {
  // 上限：没在回收站的 + 这一批一起恢复的域名（恢复目录时一次恢复好几个）
  const restoring = await repo(Assets).count({ where: { workspaceId: ctx.workspaceId, kind: DOMAIN_KIND, id: In(batch), deletedAt: Not(IsNull()) } });
  if ((await countDomains(ctx.workspaceId)) + restoring > DOMAINS_PER_WORKSPACE)
    fail(409, "每个工作空间最多接入 {n} 个域名：先删掉不用的域名再添加", { n: DOMAINS_PER_WORKSPACE }, { code: "domain_limit", details: { limit: DOMAINS_PER_WORKSPACE } });
  const row = await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!row) return;
  // 只改状态与结果码：释放可能还没跑（cfHostnameId 还在），留着它，之后的检测沿用、彻底删除也能删掉它
  if (row.status !== "expired") await patchRow(row, { status: "dns_pending", lastCheckCode: null });
  await scheduleCheck(ctx.workspaceId, id, clock(), { restartWindow: true });
}

/**
 * 彻底删除前（事务外）：还持有自定义主机名就先删掉它（失败就不删，免得留下没人管的主机名），再删检测任务。
 * 明细与认领由 hooks.ts 在事务里删（先删 domains 行再删认领：与认领的行锁互斥），同一事务排这个主机的路径表同步，提交后再同步一次删键。
 */
export async function beforePurgeDomain(workspaceId: string, id: string): Promise<void> {
  // 直接彻底删除（没先进回收站）也要先下线页面（这里在事务外先查一次，免得白白释放主机名；写库事务里由 assertNoLivePagesLocked 锁行再确认）
  const live = await repo(LandingPages).count({ where: { workspaceId, domainId: id, publishedVersion: Not(IsNull()) } });
  if (live) throw hasPagesError([], live);
  await forgetPageAddresses(workspaceId, id);
  const row = await repo(Domains).findOne({ where: { id, workspaceId } });
  if (row) for (const h of await transaction(() => dropRedirectsTo(workspaceId, row.host))) await syncHostRoutes(h);
  if (row?.cfHostnameId) {
    const cfg = platformDomainsConfig();
    if (cfg) {
      try {
        await dropHostname(row, cfg);
      } catch (e) {
        log.warn("[domains] 彻底删除时释放主机名失败", { domainId: id, err: e instanceof Error ? e.message : String(e) });
        fail(409, "域名 {host} 暂时没能释放，请稍后再删除", { host: hostToUnicode(row.host) }, { code: "domain_release_failed" });
      }
    } else log.warn("[domains] 平台没配自定义域名，跳过释放主机名", { domainId: id });
  }
  await removeJob(workspaceId, CHECK_JOB, id);
}

/** 下线的落地页记着的这个域名上的地址（domainId / path）清掉：域名进回收站或彻底删除时 */
async function forgetPageAddresses(workspaceId: string, domainId: string): Promise<void> {
  await repo(LandingPages).update({ workspaceId, domainId, publishedVersion: IsNull() }, { domainId: null, path: null });
}

/** 档案进回收站前：它下面还有域名就拦，列出这些域名；batch = 同一批一起进回收站的资产（其中的域名不算） */
export async function assertProfileHasNoDomains(ctx: Context, profileId: string, name: string, batch: string[] = []): Promise<void> {
  const together = new Set(batch);
  const rows = (await repo(Domains).find({ where: { workspaceId: ctx.workspaceId, profileAssetId: profileId }, select: { id: true, host: true } })).filter((r) => !together.has(r.id));
  if (!rows.length) return;
  const alive = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(rows.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true } });
  const ids = new Set(alive.map((a) => a.id));
  const domains = rows.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, name: hostToUnicode(r.host) }));
  if (!domains.length) return;
  throw new ApiError(409, msg("Ptengine 档案「{name}」下还有域名 {list}：先把这些域名换到别的档案或删除，再移到回收站"), {
    params: { name, list: domains.map((d) => d.name).join("、") },
    code: "profile_has_domains",
    details: { domains },
  });
}

/**
 * 删除工作空间前：释放这个空间持有的自定义主机名（照应用下线的做法：失败就不删工作空间）。返回持有过的主机：
 * 调用方删完库（认领随之删掉）后逐个 syncHostRoutes，锁里看到没人认领就删路径表的键。
 */
export async function releaseWorkspaceDomains(workspaceId: string): Promise<string[]> {
  const rows = await repo(Domains).find({ where: { workspaceId }, select: { id: true, host: true, cfHostnameId: true } });
  const held = rows.filter((r) => r.cfHostnameId);
  if (!held.length) return [];
  const cfg = platformDomainsConfig();
  if (!cfg) {
    log.warn("删除工作空间：平台没配自定义域名，跳过释放主机名", { workspaceId, count: held.length });
    return [];
  }
  for (const r of held) {
    try {
      await dropHostname(r, cfg);
    } catch (e) {
      log.warn("删除工作空间：释放域名失败", { workspaceId, domainId: r.id, err: e instanceof Error ? e.message : String(e) });
      fail(409, "域名 {host} 暂时没能释放，请稍后再删除工作空间", { host: hostToUnicode(r.host) }, { code: "workspace_domain_release_failed" });
    }
  }
  return held.map((r) => r.host);
}
