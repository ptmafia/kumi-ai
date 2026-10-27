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
import { hostedOfView, hostedRedirectUri, hostedSecret, hostedView, shopifyPlaceholder, type HostedPlatform } from "./hosted.ts";
import { isShopDomain, shopifyQueryValid } from "./shopify-hmac.ts";
import { shopifyShopOf } from "../../shared/connect-first.ts";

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
  /** 用 Kumi 的平台应用授权（托管）：回调时集成必须还是同一种托管 */
  hosted?: HostedPlatform;
  /** 托管 Shopify：发起安装的店铺（xxx.myshopify.com 里的 xxx）；回调的 shop 参数必须是它 */
  shop?: string;
};

/** Shopify 回调的 timestamp 最多偏这么久（秒）：回执太旧不收 */
const SHOPIFY_TIMESTAMP_SKEW_S = 24 * 60 * 60;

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
): Promise<{ authorizeUrl: string; state: string; hosted?: HostedPlatform }> {
  // 托管（Kumi 的平台应用，server/integrations/hosted.ts）：按生效配置发起；回调地址固定用 KUMI_PUBLIC_URL 拼（不按请求的 Host）
  const integration = hostedView((await resource(ctx, id, "integration")) as Resource<IntegrationConfig>);
  const hosted = hostedOfView(integration.data) ?? undefined;
  assertCanAuthorize(ctx, integration, scope);
  if (hosted) redirectUri = hostedRedirectUri()!;
  if (hosted === "shopify" && shopifyPlaceholder(integration.data)) fail(409, "先填店铺地址，再在 Shopify 安装", {}, { code: "integration_setup_required" });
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
    ...(hosted ? { hosted } : {}),
    ...(hosted === "shopify" ? { shop: shopifyShopOf(integration.data.baseUrl)! } : {}),
  };
  await rememberPendingAuth(state, { workspaceId: ctx.workspaceId, resourceId: integration.id, userId: ctx.userId, data });
  // Shopify（授权码，不支持 PKCE；靠 client secret + state + 回调的 HMAC 与店铺校验）：scope 逗号分隔，默认就是离线令牌
  if (hosted === "shopify") {
    url!.searchParams.set("client_id", o.clientId);
    url!.searchParams.set("scope", (o.scopes ?? []).join(","));
    url!.searchParams.set("redirect_uri", redirectUri);
    url!.searchParams.set("state", state);
    return { authorizeUrl: url!.toString(), state, hosted };
  }
  // 先放平台要的额外参数，再放协议参数：authParams 不能覆盖 state / redirect_uri / PKCE
  for (const [k, v] of Object.entries(o.authParams ?? {})) url!.searchParams.set(k, v);
  url!.searchParams.set("response_type", "code");
  url!.searchParams.set("client_id", o.clientId);
  url!.searchParams.set("redirect_uri", redirectUri);
  if (o.scopes?.length) url!.searchParams.set("scope", o.scopes.join(" "));
  url!.searchParams.set("state", state);
  url!.searchParams.set("code_challenge", pkceChallenge(verifier));
  url!.searchParams.set("code_challenge_method", "S256");
  return { authorizeUrl: url!.toString(), state, ...(hosted ? { hosted } : {}) };
}

/** state 数据里的发起信息；不是系统集成发起的（或被改坏）就当作无效 */
function authDataOf(entry: PendingAuth): IntegrationAuthData | null {
  const d = entry.data as Partial<IntegrationAuthData> | undefined;
  if (d?.kind !== "integration" || (d.scope !== "workspace" && d.scope !== "user")) return null;
  for (const k of ["verifier", "redirectUri", "authorizeUrl", "tokenUrl", "baseOrigin", "clientId"] as const) if (typeof d[k] !== "string") return null;
  if (d.hosted !== undefined && d.hosted !== "google_ads" && d.hosted !== "ga4" && d.hosted !== "shopify") return null;
  if (d.hosted === "shopify" && typeof d.shop !== "string") return null;
  return d as IntegrationAuthData;
}

/**
 * 回调：用授权码换 token 并存到发起时的范围。entry 是已经兑现（删除）的 state；code 是授权服务器给的授权码。
 * 返回发起人的上下文与集成（路由写审计用）。
 */
export async function completeIntegrationAuth(
  entry: PendingAuth,
  code: string,
  query?: URLSearchParams,
): Promise<{ ctx: Context; integration: Resource<IntegrationConfig>; scope: CredentialScope; account?: string; hosted?: HostedPlatform }> {
  const d = authDataOf(entry);
  if (!d) fail(400, "授权状态无效或已过期，请重新发起授权");
  if (!code) fail(400, "授权服务器未返回 code");
  // 以发起人身份重新读：授权期间被移出工作空间、看不到集成、不再是所有者，都不能再写凭据
  const ctx = await authorize(entry.userId, entry.workspaceId);
  const integration = hostedView((await resource(ctx, entry.resourceId, "integration")) as Resource<IntegrationConfig>);
  const hosted = hostedOfView(integration.data) ?? undefined;
  assertCanAuthorize(ctx, integration, d!.scope);
  // 发起时是不是托管、托管的是哪个平台，回调时必须一样（期间改用了自带凭据、部署换了配置都要重新发起）
  if ((d!.hosted ?? undefined) !== hosted) fail(409, "授权期间集成的授权方式变了，请重新发起授权");
  const o = integration.data.auth.oauth!;
  if (o.authorizeUrl !== d!.authorizeUrl || o.tokenUrl !== d!.tokenUrl) fail(409, "授权期间集成的授权地址或令牌地址被修改了，请重新发起授权");
  if (o.clientId !== d!.clientId || originOf(integration.data.baseUrl) !== d!.baseOrigin) fail(409, "授权期间集成的基础地址或 Client ID 被修改了，请重新发起授权");
  const clientSecret = hosted ? hostedSecret(hosted) : await clientSecretOf(ctx, integration);
  if (hosted === "shopify") verifyShopifyCallback(query ?? new URLSearchParams(), clientSecret ?? "", d!.shop ?? "");
  const r =
    hosted === "shopify"
      ? // Shopify 换令牌：client_id + client_secret + code，expiring=1 要会过期的离线令牌（1 小时，带 refresh token；2026-04-01 起新公开应用必须用）
        await tokenRequest(o, clientSecret, { code, expiring: "1" })
      : await tokenRequest(o, clientSecret, { grant_type: "authorization_code", code, redirect_uri: d!.redirectUri, code_verifier: d!.verifier });
  if (!r) fail(502, "连不上「{name}」的令牌地址，请稍后重新授权", { name: integration.name });
  const tokens = r!.status >= 200 && r!.status < 300 ? tokensFrom(r!.json) : null;
  // 只给状态码：令牌端点的正文可能回显 client secret 或授权码
  if (!tokens && hosted === "shopify") fail(502, "Shopify 没有给出访问令牌（HTTP {status}）：回到 Kumi 重新点「在 Shopify 安装」；还不行的话，先在 Shopify 后台卸载 Kumi 再装一次", { status: r!.status });
  if (!tokens && hosted) fail(502, "Google 拒绝了这次授权（HTTP {status}）：回到 Kumi 重新授权；还不行的话，请稍后再试", { status: r!.status });
  if (!tokens) fail(502, "「{name}」的令牌地址拒绝了授权（HTTP {status}），请检查 Client ID、Client Secret 与回调地址后重新授权", { name: integration.name, status: r!.status });
  // 托管：授予的权限要包含申请的全部（Google 同意页可以不勾；Shopify 商家可能改过权限）。少了不存，写明怎么补
  if (hosted) {
    const missing = missingScopes(o.scopes ?? [], tokens!.scope, hosted === "shopify");
    if (missing.length && hosted === "shopify") fail(400, "安装时没有同意全部只读权限（缺 {scopes}）：请重新安装，并在 Shopify 的安装页上同意全部权限", { scopes: missing.join(", ") });
    if (missing.length) fail(400, "授权时没有勾选 Kumi 需要的权限：请重新授权，并在 Google 的授权页上勾选全部权限");
  }
  await saveOAuthTokens(ctx, integration, d!.scope, tokens!, hosted === "shopify" ? { hostedShop: d!.shop } : {});
  // 回调页「账号」那一行：令牌响应里带了账号（id_token、email 等）才有，只用于显示；托管 Shopify 写店铺
  const account = hosted === "shopify" ? `${d!.shop}.myshopify.com` : accountFromTokenResponse(r!.json);
  return { ctx, integration, scope: d!.scope, ...(account ? { account } : {}), ...(hosted ? { hosted } : {}) };
}

/**
 * 申请了、令牌响应里没授予的权限。granted 没给（平台没回 scope）时当作照申请的授予。
 * Shopify：逗号分隔，write_x 覆盖 read_x；Google：空格分隔
 */
export function missingScopes(requested: string[], granted: string | undefined, shopify: boolean): string[] {
  if (granted === undefined) return [];
  const have = new Set(granted.split(shopify ? /[\s,]+/ : /\s+/).filter(Boolean));
  return requested.filter((s) => !have.has(s) && !(shopify && s.startsWith("read_") && have.has(`write_${s.slice(5)}`)));
}

/**
 * 托管 Shopify 的回调校验（在换令牌之前）：HMAC（Kumi 的 secret）、shop 参数是合法店铺域名且就是发起安装的那家、timestamp 不太旧。
 * 任何一项不过都不换令牌，错误写明修法（不带参数原文）
 */
function verifyShopifyCallback(q: URLSearchParams, secret: string, shop: string) {
  if (!shopifyQueryValid(q, secret)) fail(400, "这次安装的回执没通过 Shopify 签名校验：请回到 Kumi 重新点「在 Shopify 安装」");
  const got = String(q.get("shop") ?? "").toLowerCase();
  if (!isShopDomain(got)) fail(400, "这次安装的回执没通过 Shopify 签名校验：请回到 Kumi 重新点「在 Shopify 安装」");
  if (got !== `${shop}.myshopify.com`) fail(400, "安装到的店铺（{got}）和集成里填的店铺（{want}）不一样：确认店铺地址后重新安装", { got, want: `${shop}.myshopify.com` });
  const ts = Number(q.get("timestamp"));
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > SHOPIFY_TIMESTAMP_SKEW_S) fail(400, "这次安装的回执已经过期：请回到 Kumi 重新点「在 Shopify 安装」");
}

/** 回调页「可以做」那一行（按集成的动作读写概括；没有动作时 undefined） */
export const integrationCapabilitiesOf = (lang: Locale, integration: Resource<IntegrationConfig>) => integrationCapabilities(lang, integration.data ?? {});
