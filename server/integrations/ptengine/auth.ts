// 在 Kumi 里登录 Ptengine 并导入档案（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14「登录」、§15-1、§15-4、§15.2）。
//
// 流程：登录弹窗（邮箱 + 密码）→ 需要时填二次验证码 → 列出这个账号能看到的档案 → 勾选导入 / 或给一个档案重新连接。
// - 密码只在这一次请求里用：服务端 md5 后发给 Ptengine（与 Ptengine 前端一致），不落库、不进日志；
// - 两步之间的状态放在「登录票据」里：主密钥加密的一小段 JSON（令牌、账号、是否已过二次验证、给谁、到期），交给浏览器拿着，
//   不在服务端内存里存（多节点：下一步落到哪个节点都能解开）；绑定发起的用户与工作空间，15 分钟过期；
// - Ptengine 后端在第一步就签出了令牌，二次验证只在它的前端挡：票据没过二次验证时，导入 / 重新连接 / 列档案一律拒绝；
// - onlyPti（Ptengine 旧版账号）直接说明用不了，不发票据；
// - 导入：每个档案建一个资产（ptengine_profile），凭证加密存进 ptengine_profiles；同一工作空间同一 sid 只导入一次（唯一索引兜底并发）；
//   之后初始化：排续期任务；公共本体还没选 Ptengine 站点时选上这个档案（本体的 Ptengine 数据源就此接通，经代理取数）。
// - 重新连接：导入时的同一个 Ptengine 账号登录一次即恢复，换上新凭证（tokenVer 条件更新）；换账号 409。
import { createHash } from "node:crypto";
import { IsNull } from "typeorm";
import { repo, isUniqueViolation } from "../../db/data-source.ts";
import { Assets, Notifications, PtengineProfiles, type PtengineProfileRow } from "../../db/entities.ts";
import { ApiError, audit, decrypt, encrypt, fail, now, transaction, type Context } from "../../store";
import { createAsset, getAsset } from "../../assets/repo.ts";
import { rateLimit } from "../../cluster/ratelimit.ts";
import { log } from "../../log";
import { msg, type Locale } from "../../../shared/i18n/index.ts";
import type * as Shared from "../../../shared/ptengine.ts";
import { jwtTimes, md5, PtengineError, ptengineLogin, ptengineProfiles, ptengineVerifyCode, type PtengineProfileInfo } from "./client.ts";
import { domainsOf, loadProfile, PROFILE_KIND, profileSummary, domainsReadClock, scheduleRenew, setProfileDomains } from "./profiles.ts";

const TICKET_TTL_MS = 15 * 60_000;
/** 每人、每个邮箱 10 分钟内最多登录几次（失败也计；PTENGINE_LOGIN_PER_10MIN 可调） */
const LOGIN_PER_10MIN = () => {
  const v = Number(process.env.PTENGINE_LOGIN_PER_10MIN);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 10;
};
const TICKET_VERSION = 1;
/** 一次最多导入几个档案 */
export const IMPORT_MAX = 50;

type Ticket = { v: number; user: string; ws: string; token: string; accountId: string; uid: string; email: string; area: "JP" | "EN"; verified: boolean; exp: number };

function sealTicket(t: Ticket): string {
  return encrypt(JSON.stringify(t));
}

/** 解开票据：不是这个人 / 这个工作空间的、过期的、坏的一律当过期（不说具体原因） */
function openTicket(ctx: Context, raw: unknown, o: { verified: boolean }): Ticket {
  let t: Ticket | null = null;
  try {
    t = JSON.parse(decrypt(String(raw ?? ""))) as Ticket;
  } catch {
    t = null;
  }
  if (!t || t.v !== TICKET_VERSION || t.user !== ctx.userId || t.ws !== ctx.workspaceId || !(t.exp > Date.now()) || typeof t.token !== "string")
    fail(401, "Ptengine 的登录已过期，请重新登录", undefined, { code: "ptengine_login_expired" });
  if (o.verified && !t!.verified) fail(401, "还没有完成 Ptengine 的二次验证", undefined, { code: "ptengine_verify_required" });
  return t!;
}

/** 只有登录的成员（不是查看者、不是 API Key）能在 Kumi 里登录 Ptengine、导入档案 */
function requireImporter(ctx: Context): void {
  if (ctx.apiKeyId) fail(403, "导入 Ptengine 档案需要登录使用，不接受 API Key");
  if (ctx.role === "viewer") fail(403, "查看者不能导入 Ptengine 档案");
}

/** Ptengine 的错误码 → 给人看的说法（不透出 Ptengine 的原文，账号是否存在也不区分） */
function loginError(e: unknown): never {
  if (e instanceof ApiError) throw e;
  if (e instanceof PtengineError) {
    switch (e.code) {
      case "ACCOUNT_PASSWORD_NOT_MATCHED":
      case "ACCOUNT_NOT_FOUND":
        fail(400, "邮箱或密码不对，请重新输入", undefined, { code: "ptengine_login_failed" });
      case "EMAIL_PASSWORD_MISSING":
        fail(400, "请填写 Ptengine 的邮箱和密码", undefined, { code: "ptengine_login_failed" });
      case "ACCOUNT_NOT_EFFECTIVE":
      case "ACCOUNT_IS_INVALID":
      case "ACCOUNT_HAS_BEEN_DELETED":
        fail(400, "这个 Ptengine 账号已停用或还没激活，请先在 Ptengine 里处理", undefined, { code: "ptengine_account_inactive" });
      case "PTX_ACCESS_IP_NOT_IN_WHITELIST":
        fail(403, "这个 Ptengine 账号限制了登录 IP，Kumi 的服务器不在允许范围内：请在 Ptengine 的 IP 白名单里放行，或换一个账号", undefined, { code: "ptengine_ip_blocked" });
      case "GOOGLE_TOKEN_ERROR":
        fail(400, "这个账号用 Google 登录 Ptengine：请先在 Ptengine 里设好密码，再用邮箱和密码登录", undefined, { code: "ptengine_login_failed" });
      default:
        break;
    }
    if (e.status >= 500 || e.status === 0) fail(502, "Ptengine 暂时出错了，稍后再试", undefined, { code: "ptengine_unavailable" });
    log.warn("[ptengine] 登录出了没认出的错", { status: e.status, code: e.code });
    fail(400, "Ptengine 没有接受这次登录（{code}），请稍后再试或到 Ptengine 里确认账号状态", { code: e.code }, { code: "ptengine_login_failed" });
  }
  throw e;
}

export type ImportableProfile = Shared.ImportableProfile;
export type LoginStep = Shared.PtengineLoginStep;

/** 列档案 + 标出这个工作空间已经导入过的 */
async function pickStep(ctx: Context, t: Ticket): Promise<LoginStep> {
  let list: PtengineProfileInfo[];
  try {
    list = await ptengineProfiles(t.token, t.accountId);
  } catch (e) {
    loginError(e);
  }
  const rows = await repo(PtengineProfiles).find({ where: { workspaceId: ctx.workspaceId }, select: { id: true, sid: true } });
  const bySid = new Map(rows.map((r) => [r.sid, r.id]));
  const profiles: ImportableProfile[] = [];
  for (const p of list!) {
    const id = bySid.get(p.sid);
    let imported: ImportableProfile["imported"];
    if (id) {
      const a = await repo(Assets).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } });
      let canOpen = false;
      try {
        await getAsset(ctx, id, { withData: false, includeDeleted: true });
        canOpen = true;
      } catch {
        canOpen = false;
      }
      imported = { assetId: id, trashed: !!a?.deletedAt, canOpen };
    }
    profiles.push({ sid: p.sid, name: p.name, area: p.area, domains: p.domains.slice(0, 20), ...(imported ? { imported } : {}) });
  }
  return { step: "pick", ticket: sealTicket(t), email: t.email, area: t.area, profiles };
}

/** 第一步：邮箱 + 密码 */
export async function startLogin(ctx: Context, input: { email: string; password: string }): Promise<LoginStep> {
  requireImporter(ctx);
  const email = input.email.trim();
  // 失败也计：防止借 Kumi 撞 Ptengine 的密码（按人、按邮箱各一份，跨节点共享）
  const emailKey = createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 32);
  for (const key of [`ptengine-login:u:${ctx.userId}`, `ptengine-login:e:${emailKey}`]) {
    const r = await rateLimit(key, LOGIN_PER_10MIN(), 10 * 60_000);
    if (!r.ok) throw new ApiError(429, msg("登录 Ptengine 的次数太多了，{n} 秒后再试"), { params: { n: r.retryAfter }, retryAfter: r.retryAfter, code: "ptengine_login_rate" });
  }
  let a;
  try {
    a = await ptengineLogin(email, md5(input.password));
  } catch (e) {
    loginError(e);
  }
  if (a!.onlyPti) fail(400, "这是 Ptengine 旧版（Ptengine Insight）账号，还不能在 Kumi 里使用：请用新版 Ptengine 的账号登录", undefined, { code: "ptengine_only_pti" });
  if (!a!.accountId) fail(400, "这个 Ptengine 账号还没有开通新版 Ptengine，请先在 Ptengine 里开通", undefined, { code: "ptengine_only_pti" });
  const t: Ticket = { v: TICKET_VERSION, user: ctx.userId, ws: ctx.workspaceId, token: a!.token, accountId: a!.accountId, uid: a!.uid, email: a!.email, area: a!.area, verified: !a!.needSecondVerification, exp: Date.now() + TICKET_TTL_MS };
  if (a!.needSecondVerification) return { step: "verify", ticket: sealTicket(t), email: t.email };
  return pickStep(ctx, t);
}

/** 第二步（开了二次验证的账号）：验证码 */
export async function verifyLogin(ctx: Context, input: { ticket: string; code: string }): Promise<LoginStep> {
  requireImporter(ctx);
  const t = openTicket(ctx, input.ticket, { verified: false });
  if (t.verified) return pickStep(ctx, t);
  const r = await rateLimit(`ptengine-2fa:${createHash("sha256").update(input.ticket).digest("hex").slice(0, 32)}`, 5, TICKET_TTL_MS);
  if (!r.ok) fail(429, "验证码错了太多次，请重新登录 Ptengine", undefined, { code: "ptengine_login_expired" });
  let ok = false;
  try {
    ok = await ptengineVerifyCode(t.token, input.code.trim());
  } catch (e) {
    loginError(e);
  }
  if (!ok) fail(400, "验证码不对或已过期，请看验证器里最新的 6 位数字", undefined, { code: "ptengine_code_invalid" });
  return pickStep(ctx, { ...t, verified: true, exp: Date.now() + TICKET_TTL_MS });
}

/** 回到选择档案（票据还有效时刷新一次列表） */
export async function listImportable(ctx: Context, ticket: string): Promise<LoginStep> {
  requireImporter(ctx);
  return pickStep(ctx, openTicket(ctx, ticket, { verified: true }));
}

export type ImportResult = Shared.PtengineImportResult;

/** 第三步：导入勾选的档案（sid 必须在这个账号能看到的列表里——以服务端重新取的为准，不信浏览器给的名字） */
export async function importProfiles(ctx: Context, input: { ticket: string; sids: string[]; parentId?: string | null; locale?: Locale }): Promise<ImportResult> {
  requireImporter(ctx);
  const t = openTicket(ctx, input.ticket, { verified: true });
  const want = [...new Set(input.sids.map((s) => s.trim()).filter(Boolean))];
  if (!want.length) fail(400, "请选择要导入的档案");
  if (want.length > IMPORT_MAX) fail(400, "一次最多导入 {n} 个档案", { n: IMPORT_MAX });
  let list: PtengineProfileInfo[];
  // 采集域名的读取时间（setProfileDomains 只收读得更晚的一份）
  const readAt = await domainsReadClock();
  try {
    list = await ptengineProfiles(t.token, t.accountId);
  } catch (e) {
    loginError(e);
  }
  const visible = new Map(list!.map((p) => [p.sid, p]));
  const times = jwtTimes(t.token) ?? { iat: Date.now(), exp: Date.now() + 7 * 86_400_000 };
  const out: ImportResult = { imported: [], skipped: [], ontology: { status: "none" } };
  for (const sid of want) {
    const info = visible.get(sid);
    if (!info) {
      out.skipped.push({ sid, reason: "not_visible" });
      continue;
    }
    const existing = await repo(PtengineProfiles).findOne({ where: { workspaceId: ctx.workspaceId, sid }, select: { id: true } });
    if (existing) {
      // 已经导入过：不重复建，但刚读到的采集域名经唯一写口写回（顺带重算这个档案下域名的 Ptengine 登记状态）
      await setProfileDomains(ctx.workspaceId, existing.id, { domains: info.domains }, readAt);
      const a = await repo(Assets).findOne({ where: { id: existing.id, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } });
      out.skipped.push({ sid, reason: a?.deletedAt ? "trashed" : "exists", assetId: existing.id });
      continue;
    }
    const at = now();
    const row: Omit<PtengineProfileRow, "id"> = {
      workspaceId: ctx.workspaceId,
      sid,
      area: t.area,
      accountId: t.accountId,
      accountUid: t.uid,
      accountEmail: t.email,
      timeZone: info.timeZone,
      // 采集域名在建好之后经唯一写口写（setProfileDomains）
      domains: "[]",
      domainsReadAt: null,
      status: "connected",
      statusReason: null,
      secret: encrypt(t.token),
      tokenVer: 1,
      tokenIssuedAt: times.iat,
      tokenExpiresAt: times.exp,
      renewingUntil: null,
      importedBy: ctx.userId,
      importedAt: at,
      connectedBy: ctx.userId,
      connectedAt: at,
      updatedAt: at,
    };
    let created: { id: string } | null = null;
    try {
      created = await transaction(async () => {
        const a = await createAsset(ctx, PROFILE_KIND, info.name, { sid, area: t.area, status: "connected", domains: [] }, input.parentId ? { parentId: input.parentId } : {});
        await repo(PtengineProfiles).insert({ id: a.id, ...row });
        return { id: a.id };
      });
    } catch (e) {
      // 同时有人导入了同一个档案（唯一索引）：按已经导入算
      if (!isUniqueViolation(e)) throw e;
      const again = await repo(PtengineProfiles).findOne({ where: { workspaceId: ctx.workspaceId, sid }, select: { id: true } });
      out.skipped.push({ sid, reason: "exists", ...(again ? { assetId: again.id } : {}) });
      continue;
    }
    await setProfileDomains(ctx.workspaceId, created.id, { domains: info.domains }, readAt);
    await scheduleRenew(ctx.workspaceId, { id: created.id, tokenIssuedAt: times.iat, tokenExpiresAt: times.exp });
    await audit(ctx, "ptengine.profile.import", created.id, { name: info.name, sid, account: t.email });
    out.imported.push({ assetId: created.id, sid, name: info.name });
  }
  if (out.imported.length) out.ontology = await connectOntologySource(ctx, out.imported[0].sid, visible.get(out.imported[0].sid)!);
  // 公共本体里还没有 Ptengine 的类型（先建了落地页 / 表单的空间）：补套数据包，导入完成的提示按结果说
  if (out.ontology.status === "set" || out.ontology.status === "kept") {
    const { ensurePlatformPack } = await import("../../ontology/default-core.ts");
    const pack = await ensurePlatformPack(ctx, "ptengine", input.locale ?? "zh");
    if (pack.status !== "skipped") out.pack = pack;
  }
  // 一键初始化（Task 10）：自动归属已有域名、新版分析探测排给后台（可恢复），完成页按清单显示
  if (out.imported.length) {
    const { startInit } = await import("./init.ts");
    await startInit(ctx, out.imported.map((p) => p.assetId), { ontologyFailed: out.ontology.status === "failed" || out.pack?.status === "failed", ui: input.locale ?? "zh" });
  }
  return out;
}

/**
 * 初始化本体的 Ptengine 数据源：公共本体的设置里还没有 Ptengine 站点（或选的站点不是 Kumi 里导入过的档案）时，选上这个档案。
 * 已经选了一个导入过的档案就不动（多个档案时由人在本体设置里换）。没有公共本体时什么都不做（建默认本体时数据包按导入的档案选站点）。
 */
export async function connectOntologySource(ctx: Context, sid: string, info: Pick<PtengineProfileInfo, "primaryDomain" | "domains">): Promise<ImportResult["ontology"]> {
  try {
    const { getOntology, patchOntology } = await import("../../ontology/defs.ts");
    let core;
    try {
      core = await getOntology(ctx, "core");
    } catch {
      return { status: "none" };
    }
    const settings = (core.data as { settings?: { values?: Record<string, string>; timezone?: string | null; currency?: string | null } }).settings ?? {};
    const values = { ...(settings.values ?? {}) };
    const current = values.ptengine_profile_id?.trim();
    if (current) {
      const known = await repo(PtengineProfiles).findOne({ where: { workspaceId: ctx.workspaceId, sid: current }, select: { id: true } });
      if (known) return { status: "kept", sid: current };
    }
    values.ptengine_profile_id = sid;
    values.ptengine_site_domain = info.primaryDomain || info.domains[0] || "";
    await patchOntology(ctx, "core", { settings: { ...settings, values } as never });
    return { status: "set", sid };
  } catch (e) {
    log.warn("[ptengine] 导入后没能把档案写进本体设置", { err: e instanceof ApiError ? e.code ?? e.message : e instanceof Error ? e.message : String(e) });
    return { status: "failed" };
  }
}

/** 重新连接：档案的管理者用导入时的同一个 Ptengine 账号重新登录一次（这个账号还要能看到这个档案） */
export async function reconnectProfile(ctx: Context, id: string, input: { ticket: string }): Promise<{ ok: true }> {
  requireImporter(ctx);
  const t = openTicket(ctx, input.ticket, { verified: true });
  const p = await loadProfile(ctx, id, "manage");
  // 只能用同一个 Ptengine 账号重新连接（安全评审 I4）：换账号等于换了数据的授权人，要删掉档案重新导入
  if (t.accountId !== p.row.accountId)
    fail(409, "这个档案是用 Ptengine 账号 {email} 连接的：请用 {email} 登录来重新连接", { email: p.row.accountEmail }, { code: "ptengine_account_mismatch" });
  let list: PtengineProfileInfo[];
  const readAt = await domainsReadClock();
  try {
    list = await ptengineProfiles(t.token, t.accountId);
  } catch (e) {
    loginError(e);
  }
  const info = list!.find((x) => x.sid === p.row.sid);
  if (!info) fail(409, "这个 Ptengine 账号（{email}）已经看不到档案「{name}」（{sid}）：请先在 Ptengine 里恢复这个账号对档案的访问权限，再重新连接", { email: t.email, name: p.asset.name, sid: p.row.sid }, { code: "ptengine_profile_not_visible" });
  const times = jwtTimes(t.token) ?? { iat: Date.now(), exp: Date.now() + 7 * 86_400_000 };
  const at = now();
  const next = {
    secret: encrypt(t.token),
    tokenVer: p.row.tokenVer + 1,
    tokenIssuedAt: times.iat,
    tokenExpiresAt: times.exp,
    renewingUntil: null,
    status: "connected",
    statusReason: null,
    area: t.area,
    accountId: t.accountId,
    accountUid: t.uid,
    accountEmail: t.email,
    timeZone: info!.timeZone,
    connectedBy: ctx.userId,
    connectedAt: at,
    updatedAt: at,
  };
  // 条件更新：同时的续期 / 另一次重新连接已经换过就以库里的为准再来一次（重读版本号）
  for (let i = 0; i < 3; i++) {
    const cur = await repo(PtengineProfiles).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, tokenVer: true } });
    if (!cur) fail(404, "找不到资产，或资产不属于当前工作空间");
    const r = await repo(PtengineProfiles).update({ id, workspaceId: ctx.workspaceId, tokenVer: cur!.tokenVer }, { ...next, tokenVer: cur!.tokenVer + 1 });
    if (r.affected) break;
    if (i === 2) fail(409, "档案刚被别人更新过，请再试一次", undefined, { code: "stale" });
  }
  // 采集域名经唯一写口写回（顺带重算这个档案下域名的 Ptengine 登记状态）；状态变了，摘要按库里此刻的行重写
  await setProfileDomains(ctx.workspaceId, id, { domains: info!.domains }, readAt);
  const fresh = await repo(PtengineProfiles).findOne({ where: { id, workspaceId: ctx.workspaceId } });
  if (fresh) await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, { summary: profileSummary(fresh) });
  await scheduleRenew(ctx.workspaceId, { id, tokenIssuedAt: times.iat, tokenExpiresAt: times.exp });
  // 「需要重新连接」的提醒处理过了：大家的都标已读
  await repo(Notifications).update({ workspaceId: ctx.workspaceId, kind: "ptengine_reconnect", assetId: id, readAt: IsNull() }, { readAt: at });
  await audit(ctx, "ptengine.profile.reconnect", id, { name: p.asset.name, sid: p.row.sid, account: t.email });
  return { ok: true };
}

export { domainsOf };
