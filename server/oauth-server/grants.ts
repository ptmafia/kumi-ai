// 授权（grant）与令牌（设计 §4.4、§4.5、§4.7）：
// - grant = 用户 × 工作空间 × 客户端（唯一）。再次授权更新同一个 grant（scope 取新勾选的、180 天重新计），旧令牌全部作废。
// - 令牌 → 上下文（contextForMcpToken）：每次请求查库（撤销即时生效）；受众必须是本服务的 /mcp；成员被移出 → 无效；
//   有效角色 = min(成员当前角色, scope 上限)（只读 → 查看者、运行 → 成员、写 → 成员当前角色），成员被降为查看者时运行 / 写令牌降为只读；
//   工作空间关掉「允许外部 AI 客户端连接」→ 无效（grant 不删，重新打开后恢复）。
// - apiKeyId 复用为 grant id（非登录凭据：现有「需要登录」的判断与 ACL 的凭据上限自动生效）；agentScope 只含 Kumi 主助手。
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, OAuthGrants, OAuthTokens, Users, Workspaces, type OAuthGrantRow } from "../db/entities.ts";
import { audit, fail, id as newId, requireOwner, ROLE_RANK, type Context } from "../store.ts";
import { ACCESS_PREFIX, ACCESS_TTL_MS, GRANT_TTL_MS, REFRESH_PREFIX, REFRESH_TTL_MS, SCOPES, randomToken, sameResource, scopeString, sha256, type Scope } from "./common.ts";

export type McpSettings = { enabled: boolean; inlineConfirm: boolean };

/** 工作空间的两个开关（settings.mcp，缺省都开） */
export function mcpSettingsOf(settings: string | null | undefined): McpSettings {
  let s: { mcp?: { enabled?: unknown; inlineConfirm?: unknown } } = {};
  try {
    s = JSON.parse(settings || "{}");
  } catch {
    s = {};
  }
  return { enabled: s.mcp?.enabled !== false, inlineConfirm: s.mcp?.inlineConfirm !== false };
}
export async function workspaceMcpSettings(workspaceId: string): Promise<McpSettings> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  return mcpSettingsOf(w?.settings);
}
/** 所有者改开关（审计 mcp.settings.update） */
export async function setWorkspaceMcpSettings(ctx: Context, patch: Partial<McpSettings>): Promise<McpSettings> {
  requireOwner(ctx);
  if (ctx.apiKeyId) fail(403, "这个操作需要登录使用，不接受 API Key");
  const w = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
  let s: Record<string, unknown> = {};
  try {
    s = JSON.parse(w?.settings || "{}");
  } catch {
    s = {};
  }
  const cur = mcpSettingsOf(w?.settings);
  const next: McpSettings = { enabled: patch.enabled ?? cur.enabled, inlineConfirm: patch.inlineConfirm ?? cur.inlineConfirm };
  await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...s, mcp: next }) });
  await audit(ctx, "mcp.settings.update", ctx.workspaceId, { before: cur, after: next });
  return next;
}

/** 某个角色最多能拿到哪些 scope（查看者只读） */
export function scopesForRole(role: Context["role"], granted: readonly string[]): Scope[] {
  const ok = SCOPES.filter((s) => granted.includes(s));
  return role === "viewer" ? ok.filter((s) => s === "kumi:read") : ok;
}

/** 有效角色：min(成员当前角色, scope 上限) */
export function roleFor(memberRole: Context["role"], scopes: readonly string[]): Context["role"] {
  const cap: Context["role"] = scopes.includes("kumi:write") ? "owner" : scopes.includes("kumi:run") ? "member" : "viewer";
  return (ROLE_RANK[memberRole] ?? 0) < (ROLE_RANK[cap] ?? 0) ? memberRole : cap;
}

const splitScopes = (s: string) => s.split(/\s+/).filter(Boolean);

/** 建 / 更新 grant；旧令牌作废。返回 grant 与是不是新建的 */
export async function upsertGrant(o: { userId: string; workspaceId: string; clientId: string; clientName: string; scopes: Scope[] }): Promise<{ grant: OAuthGrantRow; created: boolean }> {
  const at = Date.now();
  const old = await repo(OAuthGrants).findOne({ where: { userId: o.userId, workspaceId: o.workspaceId, clientId: o.clientId } });
  const scopes = scopeString(o.scopes);
  if (old) {
    await repo(OAuthGrants).update({ id: old.id }, { scopes, clientName: o.clientName, updatedAt: at, expiresAt: at + GRANT_TTL_MS, revokedAt: null, revokedBy: null });
    await repo(OAuthTokens).update({ grantId: old.id, revokedAt: IsNull() }, { revokedAt: at });
    return { grant: (await repo(OAuthGrants).findOne({ where: { id: old.id } }))!, created: false };
  }
  const row: OAuthGrantRow = { id: newId("grant"), workspaceId: o.workspaceId, userId: o.userId, clientId: o.clientId, clientName: o.clientName, scopes, createdAt: at, updatedAt: at, expiresAt: at + GRANT_TTL_MS, lastUsedAt: null, revokedAt: null, revokedBy: null };
  await repo(OAuthGrants).insert(row);
  return { grant: row, created: true };
}

export type TokenPair = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };

/** 发一对令牌（只存哈希）。刷新令牌不超过 grant 的寿命 */
export async function issueTokens(grant: OAuthGrantRow, resource: string): Promise<TokenPair> {
  const at = Date.now();
  const access = randomToken(ACCESS_PREFIX);
  const refresh = randomToken(REFRESH_PREFIX);
  await repo(OAuthTokens).insert([
    { hash: sha256(access), grantId: grant.id, kind: "access", clientId: grant.clientId, resource, createdAt: at, expiresAt: at + ACCESS_TTL_MS, usedAt: null, lastUsedAt: null, revokedAt: null },
    { hash: sha256(refresh), grantId: grant.id, kind: "refresh", clientId: grant.clientId, resource, createdAt: at, expiresAt: Math.min(at + REFRESH_TTL_MS, Number(grant.expiresAt)), usedAt: null, lastUsedAt: null, revokedAt: null },
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: Math.floor(ACCESS_TTL_MS / 1000), refresh_token: refresh, scope: grant.scopes };
}

/** 撤销 grant 与它的全部令牌（审计 oauth.grant.revoke，by：user / owner / client / system）；已撤销的返回 false */
export async function revokeGrantRow(grant: OAuthGrantRow, by: "user" | "owner" | "client" | "system", actor?: Context, reason?: string): Promise<boolean> {
  const at = Date.now();
  const r = await repo(OAuthGrants).update({ id: grant.id, revokedAt: IsNull() }, { revokedAt: at, revokedBy: by });
  await repo(OAuthTokens).update({ grantId: grant.id, revokedAt: IsNull() }, { revokedAt: at });
  if (!r.affected) return false;
  const ctx: Context = actor ?? { workspaceId: grant.workspaceId, userId: grant.userId, role: "member" };
  await audit(ctx, "oauth.grant.revoke", grant.id, { by, clientId: grant.clientId, clientName: grant.clientName, userId: grant.userId, ...(reason ? { reason } : {}) });
  return true;
}

export type McpTokenCheck = { ok: true; ctx: Context; grant: OAuthGrantRow; memberRole: Context["role"] } | { ok: false; reason: "unknown" | "expired" | "revoked" | "audience" | "grant" | "member" | "disabled" };

/**
 * 访问令牌 → 上下文。resource 是这次请求所在的受保护资源（本服务的 /mcp），令牌的受众必须是它。
 */
export async function contextForMcpToken(token: string, resource: string): Promise<McpTokenCheck> {
  if (!token.startsWith(ACCESS_PREFIX)) return { ok: false, reason: "unknown" };
  const row = await repo(OAuthTokens).findOne({ where: { hash: sha256(token) } });
  if (!row || row.kind !== "access") return { ok: false, reason: "unknown" };
  const at = Date.now();
  if (row.revokedAt) return { ok: false, reason: "revoked" };
  if (Number(row.expiresAt) <= at) return { ok: false, reason: "expired" };
  if (!sameResource(row.resource, resource)) return { ok: false, reason: "audience" };
  const grant = await repo(OAuthGrants).findOne({ where: { id: row.grantId } });
  if (!grant || grant.revokedAt || Number(grant.expiresAt) <= at) return { ok: false, reason: "grant" };
  if (!(await workspaceMcpSettings(grant.workspaceId)).enabled) return { ok: false, reason: "disabled" };
  const member = await repo(Memberships).findOne({ where: { workspaceId: grant.workspaceId, userId: grant.userId } });
  if (!member) return { ok: false, reason: "member" };
  const memberRole = member.role as Context["role"];
  const scopes = scopesForRole(memberRole, splitScopes(grant.scopes));
  // 最近使用按分钟写：每个请求都写会放大写入（与 API Key 一样）
  if (!row.lastUsedAt || at - Number(row.lastUsedAt) > 60_000) await repo(OAuthTokens).update({ hash: row.hash }, { lastUsedAt: at });
  if (!grant.lastUsedAt || at - Number(grant.lastUsedAt) > 60_000) await repo(OAuthGrants).update({ id: grant.id }, { lastUsedAt: at });
  const { kumiAgentId } = await import("../engine/kumi.ts");
  const kumi = await kumiAgentId({ workspaceId: grant.workspaceId }).catch(() => "");
  return {
    ok: true,
    grant,
    memberRole,
    ctx: {
      workspaceId: grant.workspaceId,
      userId: grant.userId,
      role: roleFor(memberRole, scopes),
      apiKeyId: grant.id,
      // 只开放 Kumi 主助手（设计 D4）；找不到 Kumi 时给一个不存在的 id，绝不能是空数组（空 = 全部 Agent）
      agentScope: [kumi || "\u0000none"],
      mcp: { grantId: grant.id, clientId: grant.clientId, clientName: grant.clientName, scopes },
    },
  };
}

// ---------------------------------------------------------------- 设置 → 已连接的应用

export type GrantView = {
  id: string;
  clientName: string;
  clientId: string;
  workspaceId: string;
  workspaceName: string;
  userId: string;
  userName: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
};

async function views(rows: OAuthGrantRow[]): Promise<GrantView[]> {
  const ws = rows.length ? await repo(Workspaces).find({ where: { id: In([...new Set(rows.map((r) => r.workspaceId))]) }, select: { id: true, name: true } }) : [];
  const us = rows.length ? await repo(Users).find({ where: { id: In([...new Set(rows.map((r) => r.userId))]) }, select: { id: true, name: true, email: true } }) : [];
  const wsName = new Map(ws.map((w) => [w.id, w.name]));
  const uName = new Map(us.map((u) => [u.id, u.name || u.email]));
  return rows.map((r) => ({
    id: r.id,
    clientName: r.clientName,
    clientId: r.clientId,
    workspaceId: r.workspaceId,
    workspaceName: wsName.get(r.workspaceId) ?? "",
    userId: r.userId,
    userName: uName.get(r.userId) ?? "",
    scopes: splitScopes(r.scopes),
    createdAt: Number(r.createdAt),
    lastUsedAt: r.lastUsedAt == null ? null : Number(r.lastUsedAt),
    expiresAt: Number(r.expiresAt),
  }));
}

/** 我自己的连接（全部工作空间里还有效的）；所有者另外拿到本工作空间全员的连接 */
export async function connectedApps(ctx: Context): Promise<{ mine: GrantView[]; team: GrantView[] | null; settings: McpSettings }> {
  if (ctx.apiKeyId) fail(403, "这个操作需要登录使用，不接受 API Key");
  const at = Date.now();
  const active = (r: OAuthGrantRow) => !r.revokedAt && Number(r.expiresAt) > at;
  const mineRows = (await repo(OAuthGrants).find({ where: { userId: ctx.userId, revokedAt: IsNull() }, order: { createdAt: "DESC" } })).filter(active);
  // 只列自己仍是成员的工作空间
  const memberOf = new Set((await repo(Memberships).find({ where: { userId: ctx.userId }, select: { workspaceId: true } })).map((m) => m.workspaceId));
  const mine = await views(mineRows.filter((r) => memberOf.has(r.workspaceId)));
  const team = ctx.role === "owner" ? await views((await repo(OAuthGrants).find({ where: { workspaceId: ctx.workspaceId, revokedAt: IsNull(), userId: Not(ctx.userId) }, order: { createdAt: "DESC" } })).filter(active)) : null;
  return { mine, team, settings: await workspaceMcpSettings(ctx.workspaceId) };
}

/** 断开：自己的连接，或所有者断开本工作空间成员的连接 */
export async function disconnectGrant(ctx: Context, grantId: string): Promise<{ ok: true }> {
  if (ctx.apiKeyId) fail(403, "这个操作需要登录使用，不接受 API Key");
  const g = await repo(OAuthGrants).findOne({ where: { id: grantId } });
  if (!g || g.revokedAt) fail(404, "这个连接不存在或已经断开");
  const own = g!.userId === ctx.userId;
  if (!own && !(ctx.role === "owner" && g!.workspaceId === ctx.workspaceId)) fail(404, "这个连接不存在或已经断开");
  // 审计记在 grant 所在的工作空间
  const actor: Context = { ...ctx, workspaceId: g!.workspaceId };
  await revokeGrantRow(g!, own ? "user" : "owner", actor);
  return { ok: true };
}
