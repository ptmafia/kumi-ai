// 令牌端点与撤销（设计 §4.2、§4.5、§4.7）：
//   POST /oauth/token   authorization_code（核 PKCE、redirect_uri、client、resource；授权码一次性，重放 → 撤销整个 grant，审计 oauth.code.reuse）
//                       refresh_token（每次轮换；旧刷新令牌再被用 → 视为泄露，撤销整个 grant，审计 oauth.refresh.reuse）
//   POST /oauth/revoke  RFC 7009：访问令牌只撤它；刷新令牌连带整个 grant。不论令牌认不认得都回 200。
// 按 IP 每分钟 60 次（超出 429）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, OAuthCodes, OAuthGrants, OAuthTokens } from "../db/entities.ts";
import { audit, type Context } from "../store.ts";
import { clientIp } from "../auth.ts";
import { CORS_HEADERS, Window, formOf, oauthError, readBody, resourceOf, s256, sameResource, sendJson, sha256 } from "./common.ts";
import { clientById, isCimdClientId, cimdRowId, touchClient } from "./clients.ts";
import { issueTokens, revokeGrantRow, workspaceMcpSettings } from "./grants.ts";

/** 令牌端点每个 IP 每分钟最多几次（帮助站 OAuth 参考取这个值） */
export const TOKEN_RATE_PER_MINUTE = 60;
const tokenWindow = new Window("token", () => TOKEN_RATE_PER_MINUTE, 60_000);
export const _resetTokenLimitForTests = () => tokenWindow.clear();

/** 客户端传的 client_id → 库里的 id（CIMD 地址换成哈希 id） */
const internalClientId = (cid: string) => (isCimdClientId(cid) ? cimdRowId(cid) : cid);

const sysCtx = (workspaceId: string, userId: string): Context => ({ workspaceId, userId, role: "member" });

export async function handleToken(req: IncomingMessage, res: ServerResponse, base: string): Promise<void> {
  const h = CORS_HEADERS;
  if (!(await tokenWindow.take(clientIp(req)))) return oauthError(res, 429, "too_many_requests", "Too many token requests, try again later", { ...h, "Retry-After": "60" });
  const body = await readBody(req, 16 * 1024);
  if (!body) return oauthError(res, 413, "invalid_request", "Request body too large", h);
  const f = formOf(req, body);
  const grantType = f.grant_type;
  const clientId = internalClientId(String(f.client_id ?? ""));
  if (!clientId) return oauthError(res, 401, "invalid_client", "client_id is required", h);
  const client = await clientById(clientId);
  if (!client) return oauthError(res, 401, "invalid_client", "Unknown client_id", h);
  if (f.resource && !sameResource(f.resource, resourceOf(base))) return oauthError(res, 400, "invalid_target", `resource must be ${resourceOf(base)}`, h);
  const at = Date.now();

  if (grantType === "authorization_code") {
    const code = String(f.code ?? "");
    const row = code ? await repo(OAuthCodes).findOne({ where: { hash: sha256(code) } }) : null;
    if (!row) return oauthError(res, 400, "invalid_grant", "Invalid authorization code", h);
    if (row.usedAt) {
      // 重放：这张授权码已经换过令牌了，可能被截获——撤销整个 grant
      const g = await repo(OAuthGrants).findOne({ where: { id: row.grantId } });
      if (g) {
        await revokeGrantRow(g, "system", sysCtx(g.workspaceId, g.userId), "code_reuse");
        await audit(sysCtx(g.workspaceId, g.userId), "oauth.code.reuse", g.id, { clientId: g.clientId, clientName: g.clientName });
      }
      return oauthError(res, 400, "invalid_grant", "Authorization code was already used", h);
    }
    if (Number(row.expiresAt) <= at) return oauthError(res, 400, "invalid_grant", "Authorization code expired", h);
    if (row.clientId !== client.id) return oauthError(res, 400, "invalid_grant", "Authorization code was issued to another client", h);
    if (String(f.redirect_uri ?? "") !== row.redirectUri) return oauthError(res, 400, "invalid_grant", "redirect_uri does not match the authorization request", h);
    const verifier = String(f.code_verifier ?? "");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || s256(verifier) !== row.codeChallenge) return oauthError(res, 400, "invalid_grant", "PKCE verification failed", h);
    if (f.resource && !sameResource(f.resource, row.resource)) return oauthError(res, 400, "invalid_target", "resource does not match the authorization request", h);
    // 占用授权码（条件更新：并发的第二次按重放处理）
    const claimed = await repo(OAuthCodes).update({ hash: row.hash, usedAt: IsNull() }, { usedAt: at });
    if (!claimed.affected) return oauthError(res, 400, "invalid_grant", "Authorization code was already used", h);
    const grant = await repo(OAuthGrants).findOne({ where: { id: row.grantId } });
    if (!grant || grant.revokedAt || Number(grant.expiresAt) <= at) return oauthError(res, 400, "invalid_grant", "The authorization was revoked", h);
    if (!(await repo(Memberships).findOne({ where: { workspaceId: grant.workspaceId, userId: grant.userId } }))) return oauthError(res, 400, "invalid_grant", "The user is no longer a member of the workspace", h);
    await touchClient(client.id);
    return sendJson(res, 200, await issueTokens(grant, row.resource), h);
  }

  if (grantType === "refresh_token") {
    const raw = String(f.refresh_token ?? "");
    const row = raw ? await repo(OAuthTokens).findOne({ where: { hash: sha256(raw) } }) : null;
    if (!row || row.kind !== "refresh") return oauthError(res, 400, "invalid_grant", "Invalid refresh token", h);
    const grant = await repo(OAuthGrants).findOne({ where: { id: row.grantId } });
    if (row.usedAt && grant && !grant.revokedAt) {
      // 旧刷新令牌再被用：视为泄露，撤销整个 grant
      await revokeGrantRow(grant, "system", sysCtx(grant.workspaceId, grant.userId), "refresh_reuse");
      await audit(sysCtx(grant.workspaceId, grant.userId), "oauth.refresh.reuse", grant.id, { clientId: grant.clientId, clientName: grant.clientName });
      return oauthError(res, 400, "invalid_grant", "Refresh token was already used", h);
    }
    if (row.revokedAt || row.usedAt) return oauthError(res, 400, "invalid_grant", "Refresh token was revoked", h);
    if (Number(row.expiresAt) <= at) return oauthError(res, 400, "invalid_grant", "Refresh token expired", h);
    if (row.clientId !== client.id) return oauthError(res, 400, "invalid_grant", "Refresh token was issued to another client", h);
    if (!grant || grant.revokedAt || Number(grant.expiresAt) <= at) return oauthError(res, 400, "invalid_grant", "The authorization was revoked or expired", h);
    if (!(await repo(Memberships).findOne({ where: { workspaceId: grant.workspaceId, userId: grant.userId } }))) return oauthError(res, 400, "invalid_grant", "The user is no longer a member of the workspace", h);
    if (!(await workspaceMcpSettings(grant.workspaceId)).enabled) return oauthError(res, 400, "invalid_grant", "External AI clients are turned off for this workspace", h);
    const claimed = await repo(OAuthTokens).update({ hash: row.hash, usedAt: IsNull(), revokedAt: IsNull() }, { usedAt: at });
    if (!claimed.affected) return oauthError(res, 400, "invalid_grant", "Refresh token was already used", h);
    await touchClient(client.id);
    return sendJson(res, 200, await issueTokens(grant, row.resource), h);
  }

  return oauthError(res, 400, "unsupported_grant_type", "Only authorization_code and refresh_token are supported", h);
}

/** POST /oauth/revoke（RFC 7009） */
export async function handleRevoke(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const h = CORS_HEADERS;
  if (!(await tokenWindow.take(clientIp(req)))) return oauthError(res, 429, "too_many_requests", "Too many requests, try again later", { ...h, "Retry-After": "60" });
  const body = await readBody(req, 16 * 1024);
  if (!body) return oauthError(res, 413, "invalid_request", "Request body too large", h);
  const f = formOf(req, body);
  const token = String(f.token ?? "");
  if (!token) return oauthError(res, 400, "invalid_request", "token is required", h);
  const row = await repo(OAuthTokens).findOne({ where: { hash: sha256(token) } });
  const cid = internalClientId(String(f.client_id ?? ""));
  // 认不得的令牌、或不是这个客户端的令牌：照规范回 200，什么都不做
  if (row && (!cid || row.clientId === cid)) {
    if (row.kind === "refresh") {
      const g = await repo(OAuthGrants).findOne({ where: { id: row.grantId } });
      if (g) await revokeGrantRow(g, "client", sysCtx(g.workspaceId, g.userId));
    } else await repo(OAuthTokens).update({ hash: row.hash, revokedAt: IsNull() }, { revokedAt: Date.now() });
  }
  res.writeHead(200, { "Cache-Control": "no-store", ...h });
  res.end();
}
