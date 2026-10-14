// 系统集成的通用 OAuth2 授权（授权码 + PKCE；docs/superpowers/specs/2026-10-07-integrations-design.md §2、§6）：
// - 发起：scope 必须与集成的 credentialScope 一致；scope=workspace 只有工作空间所有者能发起；集成的认证方式必须是 oauth2。
//   state 一次性、10 分钟（复用 MCP 的 oauth_states，data 加密存 { kind: "integration", scope, verifier, redirectUri, authorizeUrl, tokenUrl, baseOrigin, clientId }）；
//   回调还要核对发起时下发的 state Cookie（绑定发起授权的浏览器，同 MCP）。
// - 回调：以发起人身份重新读集成（还能看到、范围仍一致、workspace 时仍是所有者），授权地址 / 令牌地址 / Client ID /
//   基础地址的来源在授权期间被改了就拒绝（不能把授权码与 code_verifier 送去新地址，也不能把授权出来的 token 交给新主机）；按 tokenAuth 换 token（clientSecret 来自全空间信封，没有也行：公开客户端 + PKCE），
//   存到对应范围并清掉「需要重新授权」。令牌端点的正文与 client secret 不进错误、日志与审计。
import { createHash, randomBytes } from "node:crypto";
import type { Resource } from "../../shared/types";
import { authorize, fail, requireOwner, resource, type Context } from "../store";
import { rememberPendingAuth, type PendingAuth } from "../oauth";
import { accountFromTokenResponse, integrationCapabilities, safeReturnHash } from "../oauth-page";
import type { Locale } from "../../shared/i18n/index.ts";
import { clientSecretOf, saveOAuthTokens, type CredentialScope } from "./credentials";
import { tokenRequest, tokensFrom } from "./engine";
import { originOf, secureUrl, type IntegrationConfig } from "./schema";

/** 发起时存进 oauth_states.data 的内容（加密） */
type IntegrationAuthData = {
  kind: "integration";
  scope: CredentialScope;
  verifier: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** 发起时 baseUrl 的来源：token 会被带去这个主机 */
  baseOrigin: string;
  clientId: string;
  /** 授权完成后「回到 Kumi」回到哪里（发起页面的站内 hash）；回调页用 */
  returnTo?: string;
};

const b64url = (buf: Buffer) => buf.toString("base64url");
/** PKCE S256：BASE64URL(SHA256(verifier)) */
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

const scopeOf = (integration: Resource<IntegrationConfig>): CredentialScope => (integration.data?.credentialScope === "user" ? "user" : "workspace");

/** 发起与回调共用的检查：认证方式是 oauth2、范围与集成一致、workspace 要所有者 */
function assertCanAuthorize(ctx: Context, integration: Resource<IntegrationConfig>, scope: CredentialScope) {
  if (integration.data?.auth?.type !== "oauth2" || !integration.data.auth.oauth) fail(400, "这个集成不使用 OAuth2 授权");
  // 客户端凭据没有授权页：所有者登记 Client ID 与 Client Secret 后由引擎直接换 token
  if (integration.data.auth.oauth.grantType === "client_credentials") fail(400, "这个集成用客户端凭据（client_credentials）获取令牌，不需要授权：工作空间所有者填好 Client ID 与 Client Secret 即可");
  if (scope !== scopeOf(integration)) {
    if (scopeOf(integration) === "user") fail(400, "这个集成每个人连自己的账号，请用「连接我的账号」授权");
    fail(400, "这个集成使用整个工作空间共用的凭据，只能由所有者为整个工作空间授权");
  }
  if (scope === "workspace") requireOwner(ctx);
}

/**
 * 发起授权：返回授权地址（带 response_type=code、client_id、redirect_uri、scope、state、code_challenge、S256 与 authParams）与 state。
 * redirectUri 由路由按 publicBaseUrl(req) 给出，存进 state 数据，回调换 token 时原样使用。
 */
export async function startIntegrationAuth(
  ctx: Context,
  id: string,
  scope: CredentialScope,
  redirectUri: string,
  returnTo?: string,
): Promise<{ authorizeUrl: string; state: string }> {
  const integration = (await resource(ctx, id, "integration")) as Resource<IntegrationConfig>;
  assertCanAuthorize(ctx, integration, scope);
  const o = integration.data.auth.oauth!;
  if (!o?.clientId)
    fail(409, "还没有登记「{name}」的 OAuth 应用：需要工作空间所有者在集成详情里填好 Client ID", { name: integration.name }, { code: "integration_setup_required" });
  const url = secureUrl(o.authorizeUrl);
  if (!url || !secureUrl(o.tokenUrl)) fail(400, "OAuth 的授权地址与令牌地址必须是 https 地址");
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const data: IntegrationAuthData = {
    kind: "integration",
    scope,
    verifier,
    redirectUri,
    authorizeUrl: o.authorizeUrl,
    tokenUrl: o.tokenUrl,
    baseOrigin: originOf(integration.data.baseUrl),
    clientId: o.clientId,
    ...(safeReturnHash(returnTo) ? { returnTo: safeReturnHash(returnTo) } : {}),
  };
  await rememberPendingAuth(state, { workspaceId: ctx.workspaceId, resourceId: integration.id, userId: ctx.userId, data });
  // 先放平台要的额外参数，再放协议参数：authParams 不能覆盖 state / redirect_uri / PKCE
  for (const [k, v] of Object.entries(o.authParams ?? {})) url!.searchParams.set(k, v);
  url!.searchParams.set("response_type", "code");
  url!.searchParams.set("client_id", o.clientId);
  url!.searchParams.set("redirect_uri", redirectUri);
  if (o.scopes?.length) url!.searchParams.set("scope", o.scopes.join(" "));
  url!.searchParams.set("state", state);
  url!.searchParams.set("code_challenge", pkceChallenge(verifier));
  url!.searchParams.set("code_challenge_method", "S256");
  return { authorizeUrl: url!.toString(), state };
}

/** state 数据里的发起信息；不是系统集成发起的（或被改坏）就当作无效 */
function authDataOf(entry: PendingAuth): IntegrationAuthData | null {
  const d = entry.data as Partial<IntegrationAuthData> | undefined;
  if (d?.kind !== "integration" || (d.scope !== "workspace" && d.scope !== "user")) return null;
  for (const k of ["verifier", "redirectUri", "authorizeUrl", "tokenUrl", "baseOrigin", "clientId"] as const) if (typeof d[k] !== "string") return null;
  return d as IntegrationAuthData;
}

/**
 * 回调：用授权码换 token 并存到发起时的范围。entry 是已经兑现（删除）的 state；code 是授权服务器给的授权码。
 * 返回发起人的上下文与集成（路由写审计用）。
 */
export async function completeIntegrationAuth(
  entry: PendingAuth,
  code: string,
): Promise<{ ctx: Context; integration: Resource<IntegrationConfig>; scope: CredentialScope; account?: string }> {
  const d = authDataOf(entry);
  if (!d) fail(400, "授权状态无效或已过期，请重新发起授权");
  if (!code) fail(400, "授权服务器未返回 code");
  // 以发起人身份重新读：授权期间被移出工作空间、看不到集成、不再是所有者，都不能再写凭据
  const ctx = await authorize(entry.userId, entry.workspaceId);
  const integration = (await resource(ctx, entry.resourceId, "integration")) as Resource<IntegrationConfig>;
  assertCanAuthorize(ctx, integration, d!.scope);
  const o = integration.data.auth.oauth!;
  if (o.authorizeUrl !== d!.authorizeUrl || o.tokenUrl !== d!.tokenUrl) fail(409, "授权期间集成的授权地址或令牌地址被修改了，请重新发起授权");
  if (o.clientId !== d!.clientId || originOf(integration.data.baseUrl) !== d!.baseOrigin) fail(409, "授权期间集成的基础地址或 Client ID 被修改了，请重新发起授权");
  const clientSecret = await clientSecretOf(ctx, integration);
  const r = await tokenRequest(o, clientSecret, { grant_type: "authorization_code", code, redirect_uri: d!.redirectUri, code_verifier: d!.verifier });
  if (!r) fail(502, "连不上「{name}」的令牌地址，请稍后重新授权", { name: integration.name });
  const tokens = r!.status >= 200 && r!.status < 300 ? tokensFrom(r!.json) : null;
  // 只给状态码：令牌端点的正文可能回显 client secret 或授权码
  if (!tokens) fail(502, "「{name}」的令牌地址拒绝了授权（HTTP {status}），请检查 Client ID、Client Secret 与回调地址后重新授权", { name: integration.name, status: r!.status });
  await saveOAuthTokens(ctx, integration, d!.scope, tokens!);
  // 回调页「账号」那一行：令牌响应里带了账号（id_token、email 等）才有，只用于显示
  const account = accountFromTokenResponse(r!.json);
  return { ctx, integration, scope: d!.scope, ...(account ? { account } : {}) };
}

/** 回调页「可以做」那一行（按集成的动作读写概括；没有动作时 undefined） */
export const integrationCapabilitiesOf = (lang: Locale, integration: Resource<IntegrationConfig>) => integrationCapabilities(lang, integration.data ?? {});
