// Ptengine 采集登记（domains.ptengineReg；设计 docs/superpowers/specs/2026-11-22-domains.md §3.5、§5；计划 Task 6；检查点 CP-1 / CP-2 / CP-3）。
//
// 覆盖状态（ptengineReg）：none（没绑档案）/ covered（档案的采集域名里有这个主机的上级域名，与 SDK 同一口径 coveredBy）/ needs_action（要登记主域 ptengineRegDomain）/
//   failed（登记失败，域名照常可用，可「重试登记」）。「是不是 Kumi 登记进去的」另记在 ptengineRegisteredAt（删除时能否「同时从档案移除」看它）：
//   Kumi 登记成功 → covered + ptengineRegisteredAt；之后 Ptengine 那边删掉了这个主域，重新检查时照常退回 needs_action（清掉 ptengineRegisteredAt）并重新计时提醒。
// - 添加域名、换档案时按库里档案的采集域名（ptengine_profiles.domains）算，不调 Ptengine；
// - 「重新检查」重新取档案的采集域名（开关关：profilesByPermission，现有唯一的读接口；开关开：profileTrackingDomains，SDK 白名单的真实来源）写回档案，
//   再把这个档案下的域名都比一次。结论只说「Ptengine 档案设置里看到了 / 没看到」（CP-2：profilesByPermission 与 SDK 白名单是否同步未知，不承诺一定在采集）；
// - 添加 / 换档案后 24 小时仍是 needs_action：domain_check 顺带提醒一次（条件更新 ptengineRemindedAt，多节点只发一次）；
// - 登记接口（CP-1）在开关 PTENGINE_TRACKING_DOMAINS_API 打开前不调用——任何代码路径（添加时勾选、手动登记、删除时移除）都先看开关，
//   proxy.ts callInternalGraphql 对写再核一次。打开后是「服务端内部写」：编辑者以上 + 档案 edit + 明确勾选 + 审计（Kumi 用户 + 档案 + 请求 + 结果）。
//
// 多节点：正确性状态在 domains 行上，写回都是条件更新（ptengineReg 与 profileAssetId 还是读到时的值）；「重新检查」与「登记」的限频是共享计数，
// 同一域名的登记再用共享租约互斥（尽力而为；Ptengine 那边的追加本身幂等：已覆盖返回 covered）。
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, PtengineProfiles, type DomainRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, requireEdit, requireRun, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { log } from "../log";
import { notify } from "../assets/notifications.ts";
import { giveBack, rateLimit, tryAcquire } from "../cluster/ratelimit.ts";
import { schedulerNow } from "../engine/scheduler.ts";
import { coveredBy, hostToUnicode } from "../../shared/domains/host.ts";
import { PTENGINE_REG_DELAY_MIN, PTENGINE_REG_REMIND_AFTER_MS, type DomainPtengine, type PtengineRecheck, type PtengineReg } from "../../shared/domains/api.ts";
import { registrableDomain } from "./host.ts";
import { ADD_TRACKING_DOMAIN_MUTATION, REMOVE_TRACKING_DOMAIN_MUTATION, TRACKING_DOMAINS_QUERY, errorCodeOf, isAuthFailure, PtengineError, ptengineProfiles, trackingDomainList } from "../integrations/ptengine/client.ts";
import { domainsOf, domainsReadClock, loadProfile, onCredentialRejected, profileToken, ptengineAppUrl, setProfileDomains, type LoadedProfile } from "../integrations/ptengine/profiles.ts";
import { callInternalGraphql, limitPtengine, trackingDomainsApiEnabled } from "../integrations/ptengine/proxy.ts";

export { PTENGINE_REG_DELAY_MIN, trackingDomainsApiEnabled };

/** 「重新检查」「登记」：同一域名 10 秒一次（跨节点共享） */
const RECHECK_WINDOW_MS = 10_000;
const REGISTER_LEASE_MS = 60_000;
const DOMAIN_KIND = "domain";

export type RegCalc = { reg: PtengineReg; regDomain: string | null };

/**
 * 按档案的采集域名算（profileDomains = null：没绑档案）：命中 → covered（regDomain 记命中的那条）；没命中 → needs_action（regDomain 是要登记的主域）。
 * crossAnyDomain：档案开了「不限域名」（profileTrackingDomains 才读得到）→ covered，regDomain 记主机的主域。
 */
export function computeReg(host: string, profileDomains: readonly string[] | null, o: { crossAnyDomain?: boolean } = {}): RegCalc {
  if (!profileDomains) return { reg: "none", regDomain: null };
  if (o.crossAnyDomain) return { reg: "covered", regDomain: registrableDomain(host) };
  const hit = profileDomains.find((d) => coveredBy(host, [d]));
  if (hit) return { reg: "covered", regDomain: hit.replace(/^https:\/\//, "") };
  return { reg: "needs_action", regDomain: registrableDomain(host) };
}

/** 库里档案的采集域名（档案行不在时当没绑档案） */
async function storedDomains(workspaceId: string, profileAssetId: string | null): Promise<string[] | null> {
  if (!profileAssetId) return null;
  const p = await repo(PtengineProfiles).findOne({ where: { id: profileAssetId, workspaceId }, select: { id: true, domains: true } });
  return p ? domainsOf(p) : null;
}

/** 算出来的结果 → 要写的列（状态变了才重置计时与提醒；t 用定时任务的时钟，与 24 小时提醒同一个钟） */
export function regFields(prev: Pick<DomainRow, "ptengineReg" | "ptengineRegDomain"> | null, calc: RegCalc, t: number): Partial<DomainRow> {
  if (prev && prev.ptengineReg === calc.reg && prev.ptengineRegDomain === calc.regDomain) return {};
  const changed = !prev || prev.ptengineReg !== calc.reg;
  // 换档案（prev = null）或不再被覆盖：「Kumi 登记的」不再成立
  const dropRegistered = !prev || calc.reg !== "covered";
  return { ptengineReg: calc.reg, ptengineRegDomain: calc.regDomain, ...(changed ? { ptengineRegAt: t, ptengineRemindedAt: null } : {}), ...(dropRegistered ? { ptengineRegisteredAt: null } : {}) };
}

/** 添加 / 换档案时：按库里的采集域名算（不调 Ptengine） */
export async function calcForProfile(workspaceId: string, host: string, profileAssetId: string | null): Promise<RegCalc> {
  return computeReg(host, await storedDomains(workspaceId, profileAssetId));
}

/** 资产摘要（与 service.ts writeSummary 同一个形状） */
async function writeSummary(row: Pick<DomainRow, "id" | "workspaceId" | "host" | "status" | "ptengineReg" | "profileAssetId">): Promise<void> {
  await repo(Assets).update({ id: row.id, workspaceId: row.workspaceId }, { summary: JSON.stringify({ unicode: hostToUnicode(row.host), status: row.status, ptengineReg: row.ptengineReg, profileAssetId: row.profileAssetId }) });
}

/**
 * 条件写登记状态：ptengineReg 与 profileAssetId 还是读到时的值才写（期间换了档案 / 别的节点已经写了新结论的不覆盖）。
 * readAt（按档案采集域名算出来的结论才带）：读取时间条件——算它用的那份采集域名必须还是档案上最新的那份（ptengine_profiles.domainsReadAt 没被更晚读到的覆盖），
 * 读得早的写不进。返回是否写上。
 */
async function writeReg(row: DomainRow, fields: Partial<DomainRow>, o: { readAt?: number } = {}): Promise<boolean> {
  if (!Object.keys(fields).length) return true;
  const qb = repo(Domains)
    .createQueryBuilder()
    .update()
    .set({ ...fields, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws`, { id: row.id, ws: row.workspaceId });
  if (row.ptengineReg === null || row.ptengineReg === undefined) qb.andWhere(`"ptengineReg" IS NULL`);
  else qb.andWhere(`"ptengineReg" = :reg`, { reg: row.ptengineReg });
  if (row.profileAssetId) qb.andWhere(`"profileAssetId" = :pid`, { pid: row.profileAssetId });
  else qb.andWhere(`"profileAssetId" IS NULL`);
  if (o.readAt !== undefined && row.profileAssetId)
    qb.andWhere(`EXISTS (SELECT 1 FROM "ptengine_profiles" p WHERE p.id = :pid AND p."workspaceId" = :ws AND p."domainsReadAt" = :readAt)`, { readAt: o.readAt });
  const r = await qb.execute();
  if (!r.affected) return false;
  Object.assign(row, fields);
  if (fields.ptengineReg !== undefined) await writeSummary(row);
  return true;
}

const roleCanEdit = (ctx: Context): boolean => ctx.role !== "viewer" && ctx.role !== "member";

// ---------------------------------------------------------------- 视图

/** 删除确认里能不能多一个「同时从档案移除」：开关开、Kumi 登记的、工作空间里没有同主域的别的域名（回收站里的也算：恢复后还要靠它采集） */
export async function removeOptionOf(row: Pick<DomainRow, "id" | "workspaceId" | "ptengineReg" | "ptengineRegDomain" | "profileAssetId" | "ptengineRegisteredAt">): Promise<boolean> {
  if (!trackingDomainsApiEnabled() || row.ptengineRegisteredAt == null || row.ptengineReg !== "covered" || !row.ptengineRegDomain || !row.profileAssetId) return false;
  const others = await repo(Domains).find({ where: { workspaceId: row.workspaceId }, select: { id: true, host: true } });
  return !others.some((o) => o.id !== row.id && coveredBy(o.host, [row.ptengineRegDomain!]));
}

/** 详情里的 Ptengine 登记辅助信息（DomainView.ptengine） */
export async function ptengineOfView(ctx: Context, row: DomainRow): Promise<DomainPtengine> {
  const apiEnabled = trackingDomainsApiEnabled();
  let settingsUrl: string | null = null;
  let profileStatus: DomainPtengine["profileStatus"] = null;
  let canEditProfile = false;
  if (row.profileAssetId) {
    const p = await loadProfile(ctx, row.profileAssetId, "view").catch(() => null);
    if (p) {
      settingsUrl = ptengineAppUrl(p.row.sid);
      profileStatus = p.row.status === "reconnect" ? "reconnect" : "connected";
      canEditProfile = p.asset.permission === "edit" || p.asset.permission === "manage";
    }
  }
  return {
    apiEnabled,
    delayMinutes: PTENGINE_REG_DELAY_MIN,
    settingsUrl,
    profileStatus,
    canRegister: apiEnabled && (row.ptengineReg === "needs_action" || row.ptengineReg === "failed") && roleCanEdit(ctx) && canEditProfile && profileStatus === "connected" && !ctx.apiKeyId,
    removeOption: await removeOptionOf(row),
    remindedAt: row.ptengineRemindedAt == null ? null : Number(row.ptengineRemindedAt),
  };
}

// ---------------------------------------------------------------- 重新检查

/** Ptengine 说凭证不认了（profilesByPermission 自己就是探测：401 / 403 / 明确的错误码） */
const credentialRejected = (e: unknown): boolean => e instanceof PtengineError && (e.status === 401 || e.status === 403 || isAuthFailure(e.code) || e.code === "PTX_FORBIDDEN");

/** 读档案此刻的采集域名：开关开读 profileTrackingDomains（SDK 白名单的来源），关读 profilesByPermission；拿不到时给原因 */
type ReadDomains = { domains: string[]; crossAnyDomain?: boolean };
/** 限流：callInternalGraphql 里已经扣过一次，这里只在直接调 profilesByPermission 之前扣（一次重新检查只扣一次） */
async function readProfileDomains(ctx: Context, p: LoadedProfile): Promise<ReadDomains | { result: "reconnect" | "not_visible" }> {
  if (p.row.status !== "connected" || !p.row.secret) return { result: "reconnect" };
  if (trackingDomainsApiEnabled()) {
    try {
      const r = await callInternalGraphql(ctx, p, { query: TRACKING_DOMAINS_QUERY, variables: { sid: p.row.sid } });
      const body = r.json as { data?: { profileTrackingDomains?: unknown }; errors?: unknown[] } | null;
      const v = body?.data?.profileTrackingDomains;
      if (r.status < 300 && v && !body?.errors?.length) return trackingDomainList(v);
      log.warn("[domains] 读档案采集域名失败，退回档案列表", { profileId: p.asset.id, status: r.status, code: errorCodeOf(body) });
    } catch (e) {
      if (e instanceof ApiError && e.code === "ptengine_reconnect") return { result: "reconnect" };
      throw e;
    }
  }
  let token: string;
  try {
    token = profileToken(p);
  } catch {
    return { result: "reconnect" };
  }
  await limitPtengine(ctx, p.asset.id);
  try {
    const list = await ptengineProfiles(token, p.row.accountId);
    const info = list.find((x) => x.sid === p.row.sid);
    return info ? { domains: info.domains, crossAnyDomain: false } : { result: "not_visible" };
  } catch (e) {
    if (credentialRejected(e)) {
      await onCredentialRejected(p.row.workspaceId, p.row);
      return { result: "reconnect" };
    }
    if (e instanceof PtengineError) fail(502, "连不上 Ptengine，稍后再试", undefined, { code: "ptengine_unreachable" });
    throw e;
  }
}

/**
 * 重新读档案此刻的采集域名并写回档案（唯一写口 setProfileDomains，顺带重算这个档案下的域名）：站内触达前提检查的「重新检查」用（server/onsite/prereq.ts，
 * 客户站网址的主机名不在采集范围时）。调用方负责限流与权限；连接失效 / 账号看不到档案时返回原因，不写。
 */
export async function refreshProfileDomains(ctx: Context, p: LoadedProfile): Promise<ReadDomains | { result: "reconnect" | "not_visible" }> {
  const readAt = await domainsReadClock();
  const read = await readProfileDomains(ctx, p);
  if (!("result" in read)) await setProfileDomains(ctx.workspaceId, p.asset.id, read, readAt);
  return read;
}

/**
 * 档案的采集域名写进库之后（只由唯一写口 profiles.ts setProfileDomains 在它的事务里调）：这个档案下的域名逐个重算（needs_action / covered 之间变化）。
 * Kumi 登记过的也一样按列表算：Ptengine 那边删掉了这个主域就退回 needs_action（清掉 ptengineRegisteredAt）并重新计时提醒；
 * failed 只在算出 covered 时才改（否则保留「重试登记」）。条件写，带读取时间条件（readAt）。
 */
export async function resettleProfile(workspaceId: string, profileAssetId: string, read: ReadDomains, readAt: number): Promise<void> {
  const rows = await repo(Domains).find({ where: { workspaceId, profileAssetId } });
  const t = schedulerNow();
  for (const r of rows) {
    const calc = computeReg(r.host, read.domains, read);
    if (r.ptengineReg === "failed" && calc.reg !== "covered") continue;
    await writeReg(r, regFields(r, calc, t), { readAt });
  }
}

/**
 * 「已在 Ptengine 添加，重新检查」：成员以上、看得到域名与档案；同一域名 10 秒一次（跨节点）。重新取档案的采集域名、写回档案、重算这个档案下的域名。
 * 返回详情 + 结论（结论只说档案设置里看到了 / 没看到，CP-2）。
 */
export async function recheckRegistration(ctx: Context, id: string, ui: Locale): Promise<{ row: DomainRow; recheck: PtengineRecheck }> {
  requireRun(ctx);
  const { loadDomain } = await import("./service.ts");
  const { row } = await loadDomain(ctx, id, "view");
  if (!row.profileAssetId) fail(409, "这个域名还没有绑定 Ptengine 档案", undefined, { code: "domain_no_profile" });
  const p = await loadProfile(ctx, row.profileAssetId!, "view");
  const rl = await rateLimit(`domain-ptreg-recheck:${id}`, 1, RECHECK_WINDOW_MS);
  if (!rl.ok) fail(429, "刚检查过，{n} 秒后可以再检查一次", { n: rl.retryAfter }, { code: "domain_ptreg_throttled", details: { retryAfter: rl.retryAfter } });
  const readAt = await domainsReadClock();
  const read = await readProfileDomains(ctx, p);
  const name = p.asset.name;
  if ("result" in read) {
    const message =
      read.result === "reconnect"
        ? translate(ui, msg("Ptengine 档案「{name}」的连接已失效，没法检查：请档案的管理者在档案详情里点「重新连接」"), { name })
        : translate(ui, msg("连接档案「{name}」的 Ptengine 账号已经看不到这个档案，没法检查：请档案的管理者重新连接"), { name });
    const fresh = (await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId } })) ?? row;
    return { row: fresh, recheck: { result: read.result, domain: row.ptengineRegDomain, seen: [], message } };
  }
  // 写回档案并重算这个档案下的域名（读得比库里那份早的写不进：并发的另一次检查已经按更新的列表算过了，提示就按库里那份最新的写）
  const wrote = await setProfileDomains(ctx.workspaceId, p.asset.id, read, readAt);
  const latest: ReadDomains = wrote ? read : { domains: (await storedDomains(ctx.workspaceId, p.asset.id)) ?? read.domains };
  const fresh = (await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId } })) ?? row;
  const calc = computeReg(fresh.host, latest.domains, latest);
  const domain = calc.regDomain ?? registrableDomain(fresh.host);
  const message =
    calc.reg === "covered"
      ? translate(ui, msg("Ptengine 档案设置里看到了 {domain}"), { domain })
      : translate(ui, msg("Ptengine 档案设置里还没看到 {domain}：刚添加的话通常 {n} 分钟内生效，稍后再检查一次"), { domain, n: PTENGINE_REG_DELAY_MIN });
  await audit(ctx, "domain.ptengine_recheck", id, { profileAssetId: p.asset.id, sid: p.row.sid, result: calc.reg === "covered" ? "covered" : "not_found" });
  return { row: fresh, recheck: { result: calc.reg === "covered" ? "covered" : "not_found", domain, seen: latest.domains.slice(0, 50), message } };
}

// ---------------------------------------------------------------- 登记（开关打开后）

/** 写入口的共同前提：开关、编辑者以上、档案 edit（不收 API Key） */
async function requireWrite(ctx: Context, profileAssetId: string): Promise<LoadedProfile> {
  if (!trackingDomainsApiEnabled()) fail(409, "Ptengine 还没有开放登记采集域名的接口：请在 Ptengine 档案设置里手动添加", undefined, { code: "ptengine_reg_unavailable" });
  if (ctx.apiKeyId) fail(403, "登记到 Ptengine 档案需要登录使用，不接受 API Key");
  requireEdit(ctx);
  const p = await loadProfile(ctx, profileAssetId, "edit");
  if (p.row.status !== "connected" || !p.row.secret)
    fail(409, "Ptengine 档案「{name}」的连接已失效：请档案的管理者先在档案详情里点「重新连接」，再登记", { name: p.asset.name }, { code: "ptengine_reconnect", details: { profileId: p.asset.id } });
  return p;
}

/**
 * 调 addProfileTrackingDomain（服务端内部写）并写回：covered + ptengineRegisteredAt（Kumi 登记的；Ptengine 说本来就覆盖时不记 ptengineRegisteredAt）/ failed。审计 Kumi 用户 + 档案 + 请求 + 结果。
 * 调用方已核过开关与权限、拿到了明确勾选。
 */
async function doRegister(ctx: Context, row: DomainRow, p: LoadedProfile): Promise<void> {
  const domain = row.ptengineRegDomain || registrableDomain(row.host);
  const lease = `domain-ptreg-run:${row.id}`;
  if (!(await tryAcquire(lease, 1, REGISTER_LEASE_MS))) fail(409, "正在登记这个域名，请稍后再试", undefined, { code: "domain_ptreg_busy" });
  let result: "registered" | "covered" | "failed" = "failed"; // registered 只用于审计：库里写 covered + ptengineRegisteredAt
  let code = "";
  let seen: ReadDomains | null = null;
  const readAt = await domainsReadClock();
  try {
    const r = await callInternalGraphql(ctx, p, { query: ADD_TRACKING_DOMAIN_MUTATION, variables: { sid: p.row.sid, domain } });
    const body = r.json as { data?: { addProfileTrackingDomain?: { covered?: unknown; domains?: unknown } }; errors?: unknown[] } | null;
    const v = body?.data?.addProfileTrackingDomain;
    if (r.status < 300 && v && !body?.errors?.length) {
      result = v.covered === true ? "covered" : "registered";
      seen = trackingDomainList(v);
    } else code = errorCodeOf(body) || `HTTP_${r.status}`;
  } catch (e) {
    if (e instanceof ApiError && (e.code === "ptengine_reg_unavailable" || e.status === 403 || e.status === 429)) throw e;
    code = e instanceof ApiError ? String(e.code ?? e.status) : e instanceof Error ? e.message.slice(0, 120) : "error";
  } finally {
    await giveBack(lease).catch(() => undefined);
  }
  const t = schedulerNow();
  // Ptengine 说已覆盖：regDomain 与 computeReg 一致，记命中的那条采集域名（按 coveredBy 在返回的列表里找）
  const regDomain = result === "covered" && seen ? (computeReg(row.host, seen.domains, seen).regDomain ?? domain) : domain;
  await writeReg(row, { ptengineReg: result === "failed" ? "failed" : "covered", ptengineRegDomain: regDomain, ptengineRegAt: t, ptengineRemindedAt: null, ...(result === "registered" ? { ptengineRegisteredAt: t } : {}) });
  if (seen?.domains.length) await setProfileDomains(ctx.workspaceId, p.asset.id, seen, readAt).catch(() => false);
  await audit(ctx, "domain.ptengine_register", row.id, { host: row.host, profileAssetId: p.asset.id, sid: p.row.sid, domain, request: "addProfileTrackingDomain", result, ...(code ? { code } : {}) });
  if (result === "failed") log.warn("[domains] Ptengine 登记失败", { domainId: row.id, code });
}

/** 添加 / 换档案之后（已在调用方核过档案 edit）：勾了登记、需要登记、开关开 → 登记；否则什么也不做（开关关着时绝不调用） */
export async function registerAfterBind(ctx: Context, id: string, ticked: boolean | undefined): Promise<void> {
  if (!ticked || !trackingDomainsApiEnabled()) return;
  const row = await repo(Domains).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!row?.profileAssetId || row.ptengineReg !== "needs_action") return;
  const p = await requireWrite(ctx, row.profileAssetId);
  await doRegister(ctx, row, p);
}

/** 手动登记 / 重试登记（POST /api/domains/:id/ptengine/register { confirm: true }） */
export async function registerTrackingDomain(ctx: Context, id: string, input: { confirm?: boolean }): Promise<void> {
  if (!trackingDomainsApiEnabled()) fail(409, "Ptengine 还没有开放登记采集域名的接口：请在 Ptengine 档案设置里手动添加", undefined, { code: "ptengine_reg_unavailable" });
  requireEdit(ctx);
  const { loadDomain } = await import("./service.ts");
  const { row } = await loadDomain(ctx, id, "edit");
  if (!row.profileAssetId) fail(409, "这个域名还没有绑定 Ptengine 档案", undefined, { code: "domain_no_profile" });
  const p = await requireWrite(ctx, row.profileAssetId!);
  if (input.confirm !== true) fail(400, "登记前要明确勾选「登记进 Ptengine 档案的采集范围」", undefined, { code: "ptengine_reg_confirm_required" });
  if (row.ptengineReg !== "needs_action" && row.ptengineReg !== "failed") fail(409, "这个域名现在不需要登记", undefined, { code: "ptengine_reg_not_needed" });
  const rl = await rateLimit(`domain-ptreg-register:${id}`, 1, RECHECK_WINDOW_MS);
  if (!rl.ok) fail(429, "刚登记过，{n} 秒后可以再试", { n: rl.retryAfter }, { code: "domain_ptreg_throttled", details: { retryAfter: rl.retryAfter } });
  await doRegister(ctx, row, p);
}

// ---------------------------------------------------------------- 删除时从档案移除（§3.5-5）

/** 删除前（事务外）：要求「同时从档案移除」时核开关、权限与条件；返回移除时要用的档案（不移除返回 null） */
export async function prepareRemove(ctx: Context, row: DomainRow, wanted: boolean | undefined): Promise<LoadedProfile | null> {
  if (!wanted) return null;
  if (!trackingDomainsApiEnabled()) fail(409, "Ptengine 还没有开放登记采集域名的接口：请在 Ptengine 档案设置里手动添加", undefined, { code: "ptengine_reg_unavailable" });
  if (!(await removeOptionOf(row)))
    fail(409, "只有 Kumi 登记进档案、并且工作空间里没有同一主域下别的域名时，才能同时从档案移除", undefined, { code: "ptengine_remove_not_allowed" });
  return requireWrite(ctx, row.profileAssetId!);
}

/** 删除后：调 removeProfileTrackingDomain（只删完全相同的那一条），审计；失败不影响删除，结果交给界面 */
export async function removeAfterDelete(ctx: Context, row: DomainRow, p: LoadedProfile): Promise<"removed" | "failed"> {
  const domain = row.ptengineRegDomain!;
  let result: "removed" | "failed" = "failed";
  let code = "";
  const readAt = await domainsReadClock();
  try {
    const r = await callInternalGraphql(ctx, p, { query: REMOVE_TRACKING_DOMAIN_MUTATION, variables: { sid: p.row.sid, domain } });
    const body = r.json as { data?: { removeProfileTrackingDomain?: { domains?: unknown } }; errors?: unknown[] } | null;
    const v = body?.data?.removeProfileTrackingDomain;
    if (r.status < 300 && v && !body?.errors?.length) {
      result = "removed";
      await setProfileDomains(ctx.workspaceId, p.asset.id, trackingDomainList(v), readAt).catch(() => false);
      // 主域已从档案移除：域名行回到 needs_action（重新计时提醒），removeOption 随之为 false；从回收站恢复后照实显示「需要登记」
      await writeReg(row, { ptengineReg: "needs_action", ptengineRegDomain: domain, ptengineRegAt: schedulerNow(), ptengineRemindedAt: null, ptengineRegisteredAt: null });
    } else code = errorCodeOf(body) || `HTTP_${r.status}`;
  } catch (e) {
    code = e instanceof ApiError ? String(e.code ?? e.status) : e instanceof Error ? e.message.slice(0, 120) : "error";
  }
  await audit(ctx, "domain.ptengine_remove", row.id, { host: row.host, profileAssetId: p.asset.id, sid: p.row.sid, domain, request: "removeProfileTrackingDomain", result, ...(code ? { code } : {}) });
  return result;
}

// ---------------------------------------------------------------- 24 小时提醒（domain_check 顺带）

/**
 * 到点（needs_action 起 24 小时）且还没提醒过 → 条件写 ptengineRemindedAt，抢到的那一路通知添加人与资产所有者，返回 null；
 * 还没到点返回到点的时间（检测任务的下一次不晚于它）；不需要提醒返回 null。
 */
export async function regReminderTick(workspaceId: string, id: string, t: number): Promise<number | null> {
  const row = await repo(Domains).findOne({ where: { id, workspaceId } });
  if (!row || row.ptengineReg !== "needs_action" || row.ptengineRemindedAt != null || row.ptengineRegAt == null) return null;
  const due = Number(row.ptengineRegAt) + PTENGINE_REG_REMIND_AFTER_MS;
  if (t < due) return due;
  const asset = await repo(Assets).findOne({ where: { id, workspaceId }, select: { id: true, ownerId: true, deletedAt: true } });
  if (!asset || asset.deletedAt) return null;
  const r = await repo(Domains).update({ id, workspaceId, ptengineReg: "needs_action", ptengineRegAt: row.ptengineRegAt, ptengineRemindedAt: IsNull() }, { ptengineRemindedAt: t });
  if (!r.affected) return null;
  for (const userId of [...new Set([row.createdBy, asset.ownerId].filter((u) => u && u !== "system"))])
    await notify({ workspaceId, userId, actorId: "system", kind: "domain_ptengine_reg", assetId: id, data: { name: hostToUnicode(row.host), assetKind: DOMAIN_KIND, domain: row.ptengineRegDomain ?? "" } });
  return null;
}
