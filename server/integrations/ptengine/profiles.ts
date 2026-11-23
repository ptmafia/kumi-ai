// Ptengine 档案资产（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §15、§15.1、§15.2）：
// 档案 = 资产类型 ptengine_profile，明细在 ptengine_profiles（id = 资产 id）。权限全部在 Kumi：谁能看 / 能改由资产可见范围与工作空间角色决定，
// 导入时登录得到的令牌存为「档案连接凭证」（主密钥加密），之后所有经代理的调用都用它。
//
// 这里放：读档案（按 Kumi 权限）、取凭证、标「需要重新连接」并通知管理者、续期（定时任务 ptengine_renew，过半即续，
// 多节点由认领租约 + tokenVer 条件更新保证只有一个节点去换、只有一份写进去）、被谁用着（进回收站前检查）、详情。
import { In, IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { AssetOntologies, Assets, Memberships, Notifications, PtengineProfiles, type PtengineProfileRow } from "../../db/entities.ts";
import { ApiError, audit, decrypt, encrypt, fail, now, transaction, type Context } from "../../store";
import { getAsset, type LoadedAsset } from "../../assets/repo.ts";
import { notify } from "../../assets/notifications.ts";
import { log } from "../../log";
import { msg } from "../../../shared/i18n/index.ts";
import type { PtengineProfileDependent, PtengineProfileDetail } from "../../../shared/ptengine.ts";
import { isAuthFailure, jwtTimes, PtengineError, ptengineBackendUrl, ptengineRenew, trackingSnippet } from "./client.ts";

export const PROFILE_KIND = "ptengine_profile" as const;
export const RENEW_JOB = "ptengine_renew";
/** 续期认领的租约：一个节点拿到后这么久内别的节点不再去换 */
const RENEW_LEASE_MS = 90_000;
/** 续期失败（Ptengine 暂时不通）后多久再试 */
const RENEW_RETRY_MS = 10 * 60_000;
/** 凭证有效期的多少比例时续（剩余不到一半就续，与 Ptengine 前端 tokenRenewal 同一个口径） */
const RENEW_AT = 0.5;

export const isProfileId = (id: unknown): id is string => typeof id === "string" && /^ptengine_profile_[a-z0-9]{8,64}$/.test(id);

export type ProfileStatus = "connected" | "reconnect";
/** 需要重新连接的原因（界面按它说人话） */
export type ReconnectReason = "expired" | "rejected" | "renew_failed" | "access_lost";

export type LoadedProfile = { asset: LoadedAsset; row: PtengineProfileRow };

const parseDomains = (s: string): string[] => {
  try {
    const v = JSON.parse(s || "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
export const domainsOf = (row: Pick<PtengineProfileRow, "domains">): string[] => parseDomains(row.domains);

/** 按 Kumi 权限读一个档案（看不到 = 404；need 不够 = 403） */
export async function loadProfile(ctx: Context, id: string, need: "view" | "edit" | "manage" = "view", o: { includeDeleted?: boolean } = {}): Promise<LoadedProfile> {
  if (!isProfileId(id)) fail(404, "找不到资产，或资产不属于当前工作空间");
  const asset = await getAsset(ctx, id, { need, kinds: [PROFILE_KIND], withData: false, ...(o.includeDeleted ? { includeDeleted: true } : {}) });
  const row = await repo(PtengineProfiles).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: row! };
}

/** 调用者看得到的档案（不含回收站里的），按导入时间 */
export async function visibleProfiles(ctx: Context): Promise<LoadedProfile[]> {
  const { listAssets } = await import("../../assets/repo.ts");
  const assets = await listAssets(ctx, { kinds: [PROFILE_KIND] });
  if (!assets.length) return [];
  const rows = await repo(PtengineProfiles).find({ where: { workspaceId: ctx.workspaceId, id: In(assets.map((a) => a.id)) } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return assets
    .filter((a) => byId.has(a.id))
    .map((a) => ({ asset: { ...a, data: undefined } as LoadedAsset, row: byId.get(a.id)! }))
    .sort((a, b) => Number(a.row.importedAt) - Number(b.row.importedAt));
}

/** 档案连接凭证（明文令牌，只在服务端内存里用）；需要重新连接或解不开时抛 409 ptengine_reconnect */
export function profileToken(p: LoadedProfile | PtengineProfileRow, name?: string): string {
  const row = "row" in p ? p.row : p;
  const label = name ?? ("asset" in p ? p.asset.name : row.sid);
  const reconnect = () => fail(409, "Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine", { name: label }, { code: "ptengine_reconnect", details: { profileId: row.id } });
  if (row.status !== "connected" || !row.secret) reconnect();
  try {
    const t = decrypt(row.secret);
    if (!t) reconnect();
    return t;
  } catch {
    return reconnect();
  }
}

/**
 * 采集域名读取时间（setProfileDomains 的 readAt）的唯一来源：开始读 Ptengine 之前调。pg 取数据库时间（clock_timestamp() 的毫秒）——
 * 多个节点的本地时钟可能差几百毫秒，比先后要用同一个钟；sqlite 只有一个进程，用本地时钟。
 */
export async function domainsReadClock(): Promise<number> {
  const { getDataSource } = await import("../../db/data-source.ts");
  const ds = getDataSource();
  if (ds.options.type !== "postgres") return Date.now();
  const rows = (await ds.query(`SELECT FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS t`)) as { t: string | number }[];
  return Number(rows[0].t);
}

/** 从 Ptengine 读到的一份采集域名：crossAnyDomain = 档案开了「不限域名」（只有 profileTrackingDomains 读得到） */
export type ProfileDomainsRead = { domains: string[]; crossAnyDomain?: boolean };

/**
 * 档案采集域名的唯一写口：域名的「重新检查」/ 登记 / 删除时移除（server/domains/ptengine-reg.ts）、导入与重新连接（auth.ts）读到 Ptengine 的列表后都经它。
 * readAt = 开始读 Ptengine 之前的时刻：只有比库里那份（domainsReadAt）读得晚的才写——两次并发读，后返回的旧列表写不进。
 * 写上后在同一个事务里重写资产摘要、按这份列表重算档案下各域名的 Ptengine 登记状态（ptengine-reg.ts resettleProfile）。事务第一句就是这条条件更新：
 * pg 下档案行锁持有到提交、sqlite 整个事务串行，同一档案的写口调用不会交错，重算总是按最新那份。返回是否写上。
 */
export async function setProfileDomains(workspaceId: string, profileId: string, read: ProfileDomainsRead, readAt: number): Promise<boolean> {
  const list = read.domains.map((d) => String(d).trim()).filter(Boolean).slice(0, 200);
  const { resettleProfile } = await import("../../domains/ptengine-reg.ts");
  return transaction(async () => {
    const r = await repo(PtengineProfiles)
      .createQueryBuilder()
      .update()
      .set({ domains: JSON.stringify(list), domainsReadAt: readAt, updatedAt: now() })
      .where(`id = :id AND "workspaceId" = :ws AND ("domainsReadAt" IS NULL OR "domainsReadAt" < :readAt)`, { id: profileId, ws: workspaceId, readAt })
      .execute();
    if (!r.affected) return false;
    const cur = await repo(PtengineProfiles).findOne({ where: { id: profileId, workspaceId } });
    if (cur) await repo(Assets).update({ id: profileId, workspaceId }, { summary: profileSummary(cur) });
    await resettleProfile(workspaceId, profileId, { domains: list, crossAnyDomain: !!read.crossAnyDomain }, readAt);
    return true;
  });
}

/** 资产列表上的冗余（状态变了要重写）；domains 前 20 个给选择器显示与「按域名推荐」档案（添加域名对话框），不必逐个取详情 */
export const profileSummary = (row: Pick<PtengineProfileRow, "sid" | "area" | "status" | "domains">) => {
  const domains = domainsOf(row as PtengineProfileRow);
  return JSON.stringify({ sid: row.sid, area: row.area, status: row.status === "reconnect" ? "reconnect" : "connected", domains: domains.slice(0, 20) });
};

/** 管理者：档案所有者 + 工作空间所有者 */
async function managersOf(workspaceId: string, ownerId: string): Promise<string[]> {
  const owners = await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true } });
  return [...new Set([ownerId, ...owners.map((o) => o.userId)].filter(Boolean))];
}

/**
 * 标「需要重新连接」（条件更新：已经标过的、或期间已经换了新凭证（tokenVer 变了）的不再标），并通知管理者（各人还有没读的同一提醒时不重复发）。
 * 返回这次是不是由它标上的。
 */
export async function markReconnect(workspaceId: string, id: string, reason: ReconnectReason, o: { tokenVer?: number } = {}): Promise<boolean> {
  const where: Record<string, unknown> = { id, workspaceId, status: "connected" };
  if (o.tokenVer !== undefined) where.tokenVer = o.tokenVer;
  const r = await repo(PtengineProfiles).update(where, { status: "reconnect", statusReason: reason, renewingUntil: null, updatedAt: now() });
  if (!r.affected) return false;
  const row = await repo(PtengineProfiles).findOne({ where: { id, workspaceId } });
  const asset = await repo(Assets).findOne({ where: { id, workspaceId }, select: { id: true, name: true, ownerId: true, deletedAt: true } });
  if (row) await repo(Assets).update({ id, workspaceId }, { summary: profileSummary(row) });
  log.warn("[ptengine] 档案连接失效，标为需要重新连接", { workspaceId, profileId: id, reason });
  if (!asset || asset.deletedAt) return true;
  const ctx: Context = { workspaceId, userId: "system", role: "owner", system: true };
  await audit(ctx, "ptengine.profile.disconnected", id, { name: asset.name, sid: row?.sid, reason });
  for (const userId of await managersOf(workspaceId, asset.ownerId)) {
    const pending = await repo(Notifications).count({ where: { workspaceId, userId, kind: "ptengine_reconnect", assetId: id, readAt: IsNull() } });
    if (pending) continue;
    await notify({ workspaceId, userId, actorId: "system", kind: "ptengine_reconnect", assetId: id, data: { name: asset.name, reason, assetKind: PROFILE_KIND } });
  }
  return true;
}

/**
 * 取数时顺带看到的新版分析开通情况（CP-5）：data-query 回 PROFILE_NOT_AUTHORIZED = 没开通、正常回答 = 已开通。和库里不一样才写（与 init.ts probeV5 写同两列）。
 */
export async function noteV5Status(workspaceId: string, row: Pick<PtengineProfileRow, "id" | "v5Status">, status: "enabled" | "not_enabled"): Promise<void> {
  if (row.v5Status === status) return;
  await repo(PtengineProfiles).update({ id: row.id, workspaceId }, { v5Status: status, v5CheckedAt: now() });
}

/** 代理 / 取数时 Ptengine 说凭证不认了：按当时用的那一版标（期间别的节点刚续上的不受影响） */
export async function onCredentialRejected(workspaceId: string, row: Pick<PtengineProfileRow, "id" | "tokenVer">): Promise<void> {
  await markReconnect(workspaceId, row.id, "rejected", { tokenVer: row.tokenVer }).catch((e) => log.warn("[ptengine] 标记重新连接失败", { err: e instanceof Error ? e.message : String(e) }));
}

/** 下一次续期的时刻：签发 + 有效期 × 0.5（已经过了就马上） */
export const renewAtOf = (row: Pick<PtengineProfileRow, "tokenIssuedAt" | "tokenExpiresAt">): number =>
  Number(row.tokenIssuedAt) + Math.floor((Number(row.tokenExpiresAt) - Number(row.tokenIssuedAt)) * RENEW_AT);

/** 排（或提前）这个档案的续期任务 */
export async function scheduleRenew(workspaceId: string, row: Pick<PtengineProfileRow, "id" | "tokenIssuedAt" | "tokenExpiresAt">): Promise<void> {
  const { ensureJob } = await import("../../engine/scheduler.ts");
  await ensureJob(workspaceId, RENEW_JOB, row.id, renewAtOf(row), { profileId: row.id });
}

let clock: () => number = () => Date.now();
/** 测试时钟（不传恢复） */
export function _setProfileClockForTests(f: (() => number) | undefined): void {
  clock = f ?? (() => Date.now());
}

export type RenewOutcome = { result: "renewed" | "not_due" | "busy" | "reconnect" | "gone"; nextRunAt: number | null };

/**
 * 续期一个档案的凭证（定时任务与测试调用）：
 *   1. 没到一半 → not_due；已过期 → 标需要重新连接；
 *   2. 认领租约（UPDATE … SET renewingUntil WHERE 没人在续）：抢不到 = 别的节点在续 → busy，不去 Ptengine；
 *   3. 调 /renewAuthToken；Ptengine 说凭证不认了 → 标需要重新连接；暂时不通 → 放开租约、10 分钟后再试；
 *   4. 写回按 tokenVer 条件更新（期间被重新连接换掉的不覆盖）。
 */
export async function renewProfile(workspaceId: string, id: string, o: { force?: boolean; signal?: AbortSignal } = {}): Promise<RenewOutcome> {
  const t = clock();
  const row = await repo(PtengineProfiles).findOne({ where: { id, workspaceId } });
  if (!row) return { result: "gone", nextRunAt: null };
  if (row.status !== "connected" || !row.secret) return { result: "reconnect", nextRunAt: null };
  if (Number(row.tokenExpiresAt) <= t) {
    await markReconnect(workspaceId, id, "expired", { tokenVer: row.tokenVer });
    return { result: "reconnect", nextRunAt: null };
  }
  const due = renewAtOf(row);
  if (!o.force && t < due) return { result: "not_due", nextRunAt: due };
  // 认领：同一时刻只一个节点去换（另一个节点拿着同一枚旧令牌也能换出一枚新的，但那样会白白换两次、写一份丢一份）
  const quote = (c: string) => `"${c}"`;
  const claimed = await repo(PtengineProfiles)
    .createQueryBuilder()
    .update()
    .set({ renewingUntil: t + RENEW_LEASE_MS })
    .where(`${quote("id")} = :id AND ${quote("workspaceId")} = :ws AND ${quote("tokenVer")} = :v AND ${quote("status")} = 'connected' AND (${quote("renewingUntil")} IS NULL OR ${quote("renewingUntil")} < :t)`, { id, ws: workspaceId, v: row.tokenVer, t })
    .execute();
  if (!claimed.affected) return { result: "busy", nextRunAt: t + RENEW_LEASE_MS };
  let token: string;
  try {
    token = await ptengineRenew(decrypt(row.secret), o.signal);
  } catch (e) {
    if (e instanceof PtengineError && isAuthFailure(e.code)) {
      await markReconnect(workspaceId, id, "renew_failed", { tokenVer: row.tokenVer });
      return { result: "reconnect", nextRunAt: null };
    }
    await repo(PtengineProfiles).update({ id, workspaceId, tokenVer: row.tokenVer }, { renewingUntil: null });
    log.warn("[ptengine] 续期暂时失败，稍后再试", { workspaceId, profileId: id, err: e instanceof PtengineError ? e.code : e instanceof Error ? e.message : String(e) });
    return { result: "busy", nextRunAt: Math.min(t + RENEW_RETRY_MS, Number(row.tokenExpiresAt)) };
  }
  const times = jwtTimes(token) ?? { iat: t, exp: t + 7 * 86_400_000 };
  const written = await repo(PtengineProfiles).update(
    { id, workspaceId, tokenVer: row.tokenVer },
    { secret: encrypt(token), tokenVer: row.tokenVer + 1, tokenIssuedAt: times.iat, tokenExpiresAt: times.exp, renewingUntil: null, updatedAt: t },
  );
  if (!written.affected) return { result: "busy", nextRunAt: null };
  return { result: "renewed", nextRunAt: renewAtOf({ tokenIssuedAt: times.iat, tokenExpiresAt: times.exp }) };
}

/** 登记定时任务种类 ptengine_renew（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerRenewJob(): Promise<void> {
  const { registerJobKind } = await import("../../engine/scheduler.ts");
  registerJobKind(RENEW_JOB, {
    timeoutMs: 60_000,
    async handler(ctx, job, run) {
      const r = await renewProfile(ctx.workspaceId, job.key, { signal: run.signal });
      if (r.nextRunAt !== null) return { nextRunAt: r.nextRunAt };
      // 这次不用再排（失效 / 删了 / 写回时被别的连接抢先）：按库里此刻的状态定——期间有人重新连接了，任务照样留着按新凭证排
      // （重新连接时的 ensureJob 碰上正在跑的这一行不会新建，这里不能把它删掉）
      const row = await repo(PtengineProfiles).findOne({ where: { id: job.key, workspaceId: ctx.workspaceId } });
      if (row && row.status === "connected" && row.secret) return { nextRunAt: Math.max(renewAtOf(row), clock() + 60_000) };
      return { nextRunAt: null };
    },
  });
}

// ---------------------------------------------------------------- 被谁用着（进回收站前）

export type ProfileDependent = PtengineProfileDependent;

/** 用着这个档案的：本体设置里 Ptengine 站点（ptengine_profile_id）是这个 sid 的公共本体 / 场景（不含回收站里的） */
export async function profileDependents(workspaceId: string, sid: string): Promise<ProfileDependent[]> {
  const rows = await repo(AssetOntologies).find({ where: { workspaceId } as never, select: { id: true, settings: true } as never });
  const hit = (rows as unknown as { id: string; settings: string | null }[]).filter((r) => {
    try {
      return (JSON.parse(r.settings || "{}") as { values?: Record<string, unknown> }).values?.ptengine_profile_id === sid;
    } catch {
      return false;
    }
  });
  if (!hit.length) return [];
  const assets = await repo(Assets).find({ where: { workspaceId, locatorId: In(hit.map((h) => h.id)), kind: "ontology", deletedAt: IsNull() }, select: { id: true, name: true } });
  return assets.map((a) => ({ id: a.id, name: a.name, kind: "ontology" as const }));
}

/** 进回收站前（server/assets/hooks.ts onTrash）：还被本体用着 → 409 profile_in_use，列出依赖 */
export async function assertProfileUnused(ctx: Context, assetId: string, name: string): Promise<void> {
  const row = await repo(PtengineProfiles).findOne({ where: { id: assetId, workspaceId: ctx.workspaceId }, select: { id: true, sid: true } });
  if (!row) return;
  const deps = await profileDependents(ctx.workspaceId, row.sid);
  if (!deps.length) return;
  throw new ApiError(409, msg("Ptengine 档案「{name}」还被 {list} 用作数据来源：先在本体设置里把 Ptengine 站点换掉，再移到回收站"), {
    params: { name, list: deps.map((d) => `「${d.name}」`).join("、") },
    code: "profile_in_use",
    details: { dependents: deps },
  });
}

/** 彻底删除：明细（含凭证）与续期任务一起删 */
export async function purgeProfileRows(workspaceId: string, assetId: string): Promise<void> {
  await repo(PtengineProfiles).delete({ id: assetId, workspaceId });
  const { removeJob } = await import("../../engine/scheduler.ts");
  await removeJob(workspaceId, RENEW_JOB, assetId);
  await (await import("./init.ts")).removeInit(workspaceId, assetId);
}

// ---------------------------------------------------------------- 详情

export type ProfileDetail = PtengineProfileDetail;

/** 档案详情（界面）：不含凭证；连接账号只给邮箱 */
export async function profileDetail(ctx: Context, id: string): Promise<ProfileDetail> {
  const p = await loadProfile(ctx, id, "view");
  const { Users } = await import("../../db/entities.ts");
  const names = new Map((await repo(Users).find({ where: { id: In([p.row.importedBy, p.row.connectedBy, "-"]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return {
    id,
    name: p.asset.name,
    sid: p.row.sid,
    area: p.row.area === "EN" ? "EN" : "JP",
    status: p.row.status === "reconnect" ? "reconnect" : "connected",
    statusReason: p.row.statusReason,
    account: { email: p.row.accountEmail },
    timeZone: p.row.timeZone,
    domains: domainsOf(p.row),
    trackingSnippet: trackingSnippet(p.row.sid, p.row.area),
    importedAt: Number(p.row.importedAt),
    importedBy: names.get(p.row.importedBy) ?? "",
    connectedAt: Number(p.row.connectedAt),
    connectedBy: names.get(p.row.connectedBy) ?? "",
    expiresAt: Number(p.row.tokenExpiresAt),
    permission: p.asset.permission,
    canReconnect: p.asset.permission === "manage" && !ctx.apiKeyId,
    dependents: await profileDependents(ctx.workspaceId, p.row.sid),
    ptengineUrl: ptengineAppUrl(p.row.sid),
  };
}

/** 在 Ptengine 里打开这个档案（测试环境 / 正式环境按后端地址推） */
export function ptengineAppUrl(sid: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env.PTENGINE_APP_URL ?? "").trim().replace(/\/+$/, "");
  if (override) return `${override}/${sid}`;
  let host = "";
  try {
    host = new URL(ptengineBackendUrl(env)).hostname;
  } catch {
    host = "";
  }
  if (/^devxbackend\./i.test(host)) return `https://devx.ptengine.cn/${sid}`;
  // i18n-ignore：结构 · 按后端主机名推 Ptengine 界面地址（不是自然语言）；没命中用 .com
  if (/\.ptengine\.jp$/i.test(host)) return `https://x.ptengine.jp/${sid}`;
  return `https://x.ptengine.com/${sid}`;
}

// ── 档案的分群列表（只读；计划 2026-11-22-ptengine-native Task 28，站内触达的人群）──────────────

/**
 * 4.0 体验记录按人群投放引用的分群（usergroup 表）：getUserGroupListByProfileId 不带参数，按请求头的 sid 取这个档案状态有效（status '1'）的分群
 * （backend src/components/usergroup/usergroup.graphql:45-57、:68，usergroup.resolver.ts:54-59，usergroup.service.ts:506-508；
 * 老前端的人群选择 apps/base/src/models/experience/useUserGroups.ts:48-69 用同一份）。source === "default" 是 Ptengine 自带的「全部访客」，不算人群。
 * 只经服务端内部读（proxy.ts callInternalGraphql，只认这份固定文档），浏览器与 Agent 调不到。
 */
export const USER_GROUP_LIST_QUERY = "query getUserGroupListByProfileId { getUserGroupListByProfileId { id name source content description status } }";

export type ProfileSegment = { id: string; name: string; rule: string | null };

/** 读档案的分群（不含「全部访客」）；凭证被拒原样抛 ptengine_reconnect，Ptengine 回错抛 502 ptengine_segments_failed */
export async function readProfileSegments(ctx: Context, p: LoadedProfile): Promise<ProfileSegment[]> {
  const { callInternalGraphql } = await import("./proxy.ts");
  const { errorCodeOf } = await import("./client.ts");
  const r = await callInternalGraphql(ctx, p, { query: USER_GROUP_LIST_QUERY, variables: {} });
  const body = r.json as { data?: { getUserGroupListByProfileId?: unknown } | null } | null;
  const code = errorCodeOf(body);
  const list = body?.data?.getUserGroupListByProfileId;
  if (r.status >= 400 || code || !Array.isArray(list)) throw new ApiError(502, msg("没能读到 Ptengine 档案的分群列表（{code}），稍后重试"), { params: { code: code || `HTTP_${r.status}` }, code: "ptengine_segments_failed" });
  const out: ProfileSegment[] = [];
  for (const g of list as Record<string, unknown>[]) {
    if (!g || typeof g !== "object") continue;
    const id = typeof g.id === "string" || typeof g.id === "number" ? String(g.id) : "";
    const name = typeof g.name === "string" ? g.name.trim() : "";
    if (!id || !name || g.source === "default" || (g.status !== undefined && g.status !== null && String(g.status) !== "1")) continue;
    // 说明：description 是人写的说明；没有时不拿 content（条件的内部 JSON，业务人员看不懂）
    const rule = typeof g.description === "string" && g.description.trim() ? g.description.trim().slice(0, 500) : null;
    out.push({ id: id.slice(0, 128), name: name.slice(0, 200), rule });
  }
  return out;
}
