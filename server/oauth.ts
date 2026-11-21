import { randomBytes } from "node:crypto";
import {
  authorizeMcp,
  stepUpScope,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthTokens,
} from "@earendil-works/pi-mcp/oauth";
import { LessThanOrEqual } from "typeorm";
import { repo, tx, getDataSource } from "./db/data-source.ts";
import { Assets, OAuthStates } from "./db/entities.ts";
import { mcpDetailRepo, mcpLocator } from "./assets/secrets.ts";
import { invalidateWorkspaceSecrets } from "./redact.ts";
import { safeFetch } from "./network";
import { DEFAULT_PORT } from "./config";
import { accountFromTokenResponse, safeReturnHash } from "./oauth-page";
import {
  now,
  encrypt,
  decrypt,
  resource,
  fail,
  type Context,
} from "./store";

type StoredAuth = {
  tokens?: OAuthTokens;
  clientInformation?: OAuthClientInformationMixed;
  codeVerifier?: string;
  /** 最近一次要求授权时请求的 scope（运行中遇到 insufficient_scope 时是「已授权 + 新要的」）：用户点「重新授权」时沿用 */
  scope?: string;
  /** 客户端信息与令牌是哪个授权服务器给的（issuer）：只发给它（GHSA-6qxp-vccf-f47h，见 KumiOAuthProvider） */
  issuer?: string;
};

/**
 * Pending authorizations, keyed by the OAuth `state` parameter.
 * Persisted rather than held in memory: the operator spends a while on the
 * provider's consent screen, and a server restart in that window must not
 * invalidate the callback.
 */
export type PendingAuth = {
  workspaceId: string;
  resourceId: string;
  userId: string;
  /** 发起时要带到回调的私有数据（系统集成：{ kind: "integration", scope, verifier, … }；MCP：{ scope }，回调按它记下授权的 scope）；加密存在 oauth_states.data */
  data?: Record<string, unknown>;
};
/** 授权流程的种类：MCP（data 为空）或系统集成（data.kind === "integration"）。回调只兑现自己那一种的 state */
export type PendingKind = "mcp" | "integration";
const kindOf = (data: Record<string, unknown> | undefined): PendingKind => (data?.kind === "integration" ? "integration" : "mcp");
function parseData(raw: string | null | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(decrypt(raw));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
// 回调页的文案照实写这个时长（server/oauth-page.ts 的 OAUTH_STATE_TTL_MINUTES，测试核对两者一致）
export const STATE_TTL = 10 * 60 * 1000;

async function sweep() {
  await repo(OAuthStates).delete({ expiresAt: LessThanOrEqual(now()) });
}
export async function rememberPendingAuth(
  state: string,
  entry: PendingAuth,
  ttl = STATE_TTL,
) {
  await sweep();
  await repo(OAuthStates).upsert(
    { state, workspaceId: entry.workspaceId, resourceId: entry.resourceId,
      userId: entry.userId, expiresAt: now() + ttl,
      data: entry.data ? encrypt(JSON.stringify(entry.data)) : null },
    ["state"],
  );
}
/** kind：调用方是哪种流程的回调——别的流程发起的 state 不兑现也不删除（MCP 的回调不能把系统集成的授权吃掉，反之亦然） */
export async function takePendingAuth(state: string, kind: PendingKind = "mcp"): Promise<PendingAuth | null> {
  // 读取与删除放在同一事务里，并以 DELETE 的受影响行数为准：state 只能兑现一次
  return tx(async () => {
    await sweep();
    const row = await repo(OAuthStates).findOneBy({ state });
    if (!row) return null;
    const data = parseData(row.data);
    if (kindOf(data) !== kind) return null;
    const del = await repo(OAuthStates).delete({ state });
    if (del.affected !== 1) return null;
    return {
      workspaceId: row.workspaceId,
      resourceId: row.resourceId,
      userId: row.userId,
      ...(data ? { data } : {}),
    };
  });
}
export async function pendingAuthCount() {
  await sweep();
  return repo(OAuthStates).count();
}

async function readAuth(rid: string): Promise<StoredAuth> {
  const loc = await mcpLocator(rid);
  const row = loc ? await mcpDetailRepo().findOne({ where: { id: loc }, select: { id: true, secret: true } }) : null;
  return parseAuth(row?.secret ?? null);
}
function parseAuth(secret: string | null): StoredAuth {
  if (!secret) return {};
  try {
    const raw = decrypt(secret);
    // A bearer-auth resource stores the raw token, not a JSON envelope.
    return raw.startsWith("{") ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
/**
 * 只写 secret，**不动 updatedAt**。
 *
 * updatedAt 在本项目里表示"这份资源的配置被人改过"，工具层拿它做运行中的
 * 权限复核：注册工具时快照一次，每次调用前比对，不一致就中断本次运行
 * （server/engine/tools.ts 的第三层检查、server/runtime.ts 同处）。
 *
 * 而这个函数是 OAuth 凭证的写入口，saveTokens / saveClientInformation /
 * saveCodeVerifier 都走它——其中 saveTokens 会在 access token 到期时被传输层（pi-mcp 的 adaptOAuthProvider）
 * 自动调用。以前这里连 updatedAt 一起更新，等于每次静默续期都被复核判定成
 * "用户改了配置"：长会话跑到 token 到期就必然 403「MCP 权限或配置已变更，
 * 请重新发起任务」，新开会话重新快照才恢复，然后到期再犯。
 *
 * 凭证轮换不是配置变更。store.ts 的 updateResource 早就是这么区分的：改
 * data 才更新 updatedAt，单独写 secret 时不碰它。这里与之对齐。
 */
async function writeAuth(rid: string, value: StoredAuth) {
  const loc = await mcpLocator(rid);
  if (!loc) return;
  await mcpDetailRepo().update({ id: loc }, { secret: encrypt(JSON.stringify(value)) });
  await repo(Assets).update({ id: rid }, { hasSecret: true });
}
/**
 * 读-改-写放进同一事务：原先同步执行天然原子，异步化后不能让两次写入交错丢字段。
 *
 * 光有事务只在 sqlite 上够用（tx() 持进程锁串行）。pg 的默认隔离级别
 * （READ COMMITTED）不串行：并发的两次 patch 都先读到旧 JSON，
 * 后提交的一方把先提交一方合并进去的字段整份覆盖掉（丢失更新，两种方言测试实测
 * 稳定复现）。所以先对资源行 SELECT … FOR UPDATE，同一资源的并发 patch 在这里
 * 排队，之后的 readAuth 读到的是前一个事务已提交的结果。与 store.ts 的 updateResource 同一做法；
 * sqlite 已串行、TypeORM 的 sqlite 驱动也不支持悲观锁，跳过。
 */
async function patchAuth(rid: string, patch: Partial<StoredAuth>, issuer?: string) {
  await tx(async () => {
    let current: StoredAuth;
    if (getDataSource().options.type !== "better-sqlite3") {
      // 加锁读出的就是最新提交的值，直接用它
      const loc = await mcpLocator(rid);
      const locked = loc ? await mcpDetailRepo().createQueryBuilder("m").setLock("pessimistic_write").where("m.id = :loc", { loc }).getOne() : null;
      current = parseAuth(locked?.secret ?? null);
    } else current = await readAuth(rid);
    // 换了授权服务器：原来那个给的客户端信息、令牌、PKCE verifier 一并丢掉，只留 scope（不能留着等下次被带去新的授权服务器）
    // 修复前存下、没记 issuer 的凭据（首次使用即信任，见 KumiOAuthProvider.usable）：沿用并补记 issuer，不丢客户端信息
    if (issuer !== undefined && current.issuer === undefined) current = { ...current, issuer };
    else if (issuer !== undefined && current.issuer !== issuer) current = { ...(current.scope ? { scope: current.scope } : {}), issuer };
    await writeAuth(rid, { ...current, ...patch });
  });
  // 限制 F：token 刷新 / 授权完成后 access/refresh token 变了，展示层脱敏缓存重载。
  // 这里拿不到 workspaceId（只有资源 id），失效全部已缓存的工作区——重载很便宜。
  invalidateWorkspaceSecrets();
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const missingScope = (requested: string | undefined, granted: string | undefined) => {
  const have = new Set((granted ?? "").split(/\s+/).filter(Boolean));
  return (requested ?? "").split(/\s+/).some((s) => s && !have.has(s));
};

/**
 * pi-mcp 的 OAuthClientProvider：凭证加密存在 MCP 资源的 secret 里。
 * interactive = 连接页发起的授权（state 落库、PKCE verifier 落库，回调兑现）；
 * 运行中由传输层触发的授权（token 过期刷新失败、要更多 scope）不是 interactive：
 * 只记下要的 scope 供用户之后「重新授权」沿用，不写 state / verifier——否则会顶掉用户正在进行的授权。
 */
export class KumiOAuthProvider implements OAuthClientProvider {
  private captured: URL | null = null;
  private stateValue = "";
  /** 授权完成后「回到 Kumi」回到哪里（发起页面的站内 hash，safeReturnHash 校验过）；跟 state 一起存，回调页用 */
  returnTo?: string;

  constructor(
    private ctx: Context,
    private resourceId: string,
    private baseUrl: string,
    private interactive = true,
  ) {}

  get redirectUrl() {
    return `${this.baseUrl}/api/mcp/oauth/callback`;
  }

  get clientMetadata(): OAuthClientMetadata {
    const host = new URL(this.redirectUrl).hostname;
    return {
      client_name: "Kumi",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      // OpenID Connect 的客户端类型（MCP SEP-837）：本机开发的 http 回调是 native，线上 https 回调是 web
      application_type: LOOPBACK.has(host) ? "native" : "web",
    };
  }

  state() {
    this.stateValue ||= randomBytes(24).toString("base64url");
    return this.stateValue;
  }

  /**
   * 这次授权流程里 MCP 服务器指向的授权服务器（pi-mcp 每次发现后、读凭据之前调 saveDiscoveryState）。
   * GHSA-6qxp-vccf-f47h：授权服务器是 MCP 服务器说了算的，被攻破或恶意的 MCP 服务器改指自己的授权服务器，
   * 就能拿到之前在正经授权服务器那里得到的刷新令牌（pi-mcp 的授权流程改写自 MCP SDK 1.29.0，有同样的问题，
   * 升级 @modelcontextprotocol/sdk 修不到这里）。所以凭据存的时候记下 issuer，流程里只交给同一个 issuer；
   * 换了就当没有凭据（重新注册、请用户重新授权），存新凭据时把旧的一并丢掉。
   * 授权流程之外（传输层取 access token 发给 MCP 服务器本身）不涉及授权服务器，照常返回。
   */
  private issuer?: string;
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.issuer = state.authorizationServerMetadata?.issuer || state.authorizationServerUrl;
  }
  /**
   * 存着的凭据能不能交给这次的授权服务器：不在授权流程里（issuer 未知）时照常；在流程里时 issuer 要一致。
   * 修复前存下、没记 issuer 的凭据按「首次使用即信任」照常交出（否则所有已连接的 MCP 在访问令牌过期后都刷新不了，
   * 2026-10-16 回归），刷新成功时 saveTokens 记下 issuer，此后严格比对。
   */
  private usable(stored: StoredAuth) {
    return this.issuer === undefined || stored.issuer === undefined || stored.issuer === this.issuer;
  }

  async clientInformation() {
    const stored = await readAuth(this.resourceId);
    return this.usable(stored) ? stored.clientInformation : undefined;
  }
  async saveClientInformation(info: OAuthClientInformationMixed) {
    await patchAuth(this.resourceId, { clientInformation: info }, this.issuer);
  }
  async tokens() {
    const stored = await readAuth(this.resourceId);
    return this.usable(stored) ? stored.tokens : undefined;
  }
  async saveTokens(tokens: OAuthTokens) {
    await patchAuth(this.resourceId, { tokens }, this.issuer);
  }
  async saveCodeVerifier(codeVerifier: string) {
    if (this.interactive) await patchAuth(this.resourceId, { codeVerifier });
  }
  async codeVerifier() {
    const stored = (await readAuth(this.resourceId)).codeVerifier;
    if (!stored) fail(409, "授权流程已失效，请重新发起授权");
    return stored!;
  }
  async redirectToAuthorization(authorizationUrl: URL) {
    // 服务端流程：不跳转，记下地址交给前端打开
    this.captured = authorizationUrl;
    const scope = authorizationUrl.searchParams.get("scope") || undefined;
    await patchAuth(this.resourceId, { scope });
    if (this.interactive) {
      const data = { ...(scope ? { scope } : {}), ...(this.returnTo ? { returnTo: this.returnTo } : {}) };
      await rememberPendingAuth(this.state(), {
        workspaceId: this.ctx.workspaceId,
        resourceId: this.resourceId,
        userId: this.ctx.userId,
        ...(Object.keys(data).length ? { data } : {}),
      });
    }
  }
  async invalidateCredentials(kind: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (kind === "discovery") return;
    const clear: Partial<StoredAuth> =
      kind === "all"
        ? { clientInformation: undefined, tokens: undefined, codeVerifier: undefined, issuer: undefined }
        : kind === "client"
          ? { clientInformation: undefined }
          : kind === "tokens"
            ? { tokens: undefined }
            : { codeVerifier: undefined };
    await patchAuth(this.resourceId, clear);
  }
  get authorizationUrl() {
    return this.captured;
  }
}

/**
 * 连接页的「授权 / 重新授权」：有刷新令牌就先刷新；运行中遇到 insufficient_scope 留下了没批到的 scope 时，
 * 跳过刷新（刷新保持旧 scope），按「已授权 + 新要的」重新授权（step-up）。
 */
export async function startMcpAuthorization(ctx: Context, resourceId: string, baseUrl: string, signal?: AbortSignal, o: { returnTo?: string } = {}) {
  const r = await resource(ctx, resourceId, "mcp");
  const provider = await oauthProviderFor(ctx, resourceId, baseUrl);
  provider.returnTo = safeReturnHash(o.returnTo);
  const stored = await readAuth(resourceId);
  const stepUp = stored.tokens && missingScope(stored.scope, stored.tokens.scope) ? stepUpScope(stored.tokens.scope, stored.scope) : undefined;
  const outcome = await authorizeMcp(provider, {
    serverUrl: r.data.url,
    fetch: safeFetch,
    signal,
    ...(stepUp ? { scope: stepUp, skipRefresh: true } : {}),
  });
  if (outcome === "AUTHORIZED") return { authorizationUrl: null };
  if (!provider.authorizationUrl) fail(502, "授权服务器未返回跳转地址");
  return { authorizationUrl: provider.authorizationUrl! };
}

/** 授权回调：核对 iss（RFC 9207）后用 code 换 token；scope 用发起时请求的，响应没写 scope 时按它记下授权范围 */
export async function completeMcpAuthorization(
  ctx: Context,
  entry: PendingAuth,
  params: { code: string; iss?: string },
  baseUrl: string,
  signal?: AbortSignal,
) {
  const r = await resource(ctx, entry.resourceId, "mcp");
  const provider = await oauthProviderFor(ctx, entry.resourceId, baseUrl);
  const scope = typeof entry.data?.scope === "string" ? entry.data.scope : undefined;
  await authorizeMcp(provider, {
    serverUrl: r.data.url,
    authorizationCode: params.code,
    ...(params.iss !== undefined ? { iss: params.iss } : {}),
    ...(scope ? { scope } : {}),
    fetch: safeFetch,
    signal,
  });
}

/**
 * OAuth 回调等对外地址的基准：生产用配置的 KUMI_PUBLIC_URL（https，与在授权服务器上登记的一致）；
 * 没配时（本地开发）退回请求的 Host（从本地 https 入口 KUMI_DEV_HTTPS_PORT 进来的是 https），再退回本机监听地址。
 */
export function publicBaseUrl(req?: { headers: { host?: string }; socket?: unknown }): string {
  const pub = String(process.env.KUMI_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (pub) return pub;
  if (req?.headers.host) return `${(req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"}://${req.headers.host}`;
  return `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || DEFAULT_PORT}`;
}

/** 绑定发起授权的浏览器（安全审查 C3）：发起时下发、回调时核对的 Cookie。SameSite=Lax——从授权服务器跳回是跨站顶层跳转，Strict 的会话 Cookie 不会带上。
 * 每次授权一个 Cookie（名字里带 state）：同时给两个 MCP 连接授权不会互相覆盖（终审 M21）。
 * path：Cookie 只发给对应的回调（MCP：/api/mcp/oauth；系统集成：/api/integrations/oauth）。 */
const stateCookieName = (state: string) => `kumi_oauth_${state.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)}`;
export function oauthStateCookie(state: string, path = "/api/mcp/oauth"): string {
  return `${stateCookieName(state)}=1; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=900${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`;
}
export function hasOauthStateCookie(cookieHeader: string | undefined, state: string): boolean {
  if (!state) return false;
  const name = stateCookieName(state);
  return String(cookieHeader || "")
    .split(";")
    .some((part) => part.trim() === `${name}=1`);
}

/** 授权回来的账号（令牌响应里有 id_token 时取 email 等，只用于回调页显示）；拿不到 undefined */
export async function mcpAuthorizedAccount(resourceId: string): Promise<string | undefined> {
  const tokens = (await readAuth(resourceId)).tokens;
  return tokens ? accountFromTokenResponse({ id_token: tokens.id_token }) : undefined;
}

/** 这个 OAuth MCP 连接拿到过令牌没有（授权卡、Kumi 的「接入 MCP」判断要不要请用户去授权；过期由传输层刷新） */
export async function mcpHasOAuthTokens(resourceId: string): Promise<boolean> {
  return !!(await readAuth(resourceId)).tokens;
}

export async function oauthProviderFor(
  ctx: Context,
  resourceId: string,
  baseUrl: string,
  interactive = true,
) {
  const r = await resource(ctx, resourceId, "mcp");
  if (r.data.auth !== "oauth") fail(400, "这个 MCP 连接没有启用 OAuth");
  return new KumiOAuthProvider(ctx, resourceId, baseUrl, interactive);
}
