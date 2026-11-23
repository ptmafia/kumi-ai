// 系统集成的调用引擎（docs/superpowers/specs/2026-10-07-integrations-design.md §3）：Agent 工具、应用能力、试调用都经过这里。
// - 构造请求：路径里的 {参数} 用输入替换（encodeURIComponent，. / .. 拒绝），动作 query 列出的参数进查询串，
//   其余输入 GET / DELETE 进查询串、其他方法进 JSON 请求体；
//   拼出来的地址必须仍在 baseUrl 之下（同来源、同路径前缀），动作路径在调用前再查一遍（定义校验之外的第二道防线）。
// - 认证：api_key（请求头 / 查询参数）、bearer、basic、oauth2（过期前 60 秒刷新；有 refresh token 时 401 刷新一次再试，
//   没有就把 401 原样交回、不动 token；刷新失败标记需要重新授权）。
//   oauth2 的 token 默认放 Authorization: Bearer，定义可以换请求头与前缀（tokenHeader / tokenPrefix，例如 Shopify 的 X-Shopify-Access-Token）。
//   grantType=client_credentials：用全空间信封里的 clientSecret 向令牌地址换 token 并缓存（没有 refresh token），
//   没有 token 或过期前 60 秒重新换；401 时重新换一次再试一次；令牌地址拒绝（4xx）标记需要重新填写，5xx / 429 / 连不上只报 502。
//   credentialScope=user 只用调用者自己的凭据，没有就 409（code integration_not_connected），绝不回落全空间。
// - 额外密钥请求头（定义的 secretHeaders，值在凭据信封里）每次调用都带上；必填的没填 → 409。
// - aws_sigv4：上面这些头都设好之后最后签名（server/integrations/sigv4.ts）；路径与查询串先改写成严格编码，签的与发的一致。
// - 出站一律 safeFetch（私网保护、DNS 固定、不跟随重定向）；30 秒超时与外部 signal 合并；响应最多读 256 KB（超出 truncated）。
//   256 KB 是给「交给模型看的结果」用的（Agent / Kumi 工具、应用能力、试调用）；本体取数、取样、对账等引擎内部路径的结果
//   只进引擎计算、不进模型上下文，传 maxBytes: engineMaxResponseBytes()（默认 8 MB，INTEGRATION_ENGINE_MAX_BYTES 可调），超时与私网保护不变。
// - 非 2xx：ok:false + 状态 + 截断后的平台错误，经工作空间脱敏器处理（平台可能把收到的凭据回显在错误里）。
import type { Resource } from "../../shared/types";
import { ApiError, audit, fail, type Context } from "../store";
import { markIntegrationUsed } from "./usage.ts";
import { safeFetch, safeHeaders } from "../network";
import { invalidateWorkspaceSecrets, workspaceRedactor } from "../redact";
import { applyConstInputs, safeActionPath, secureUrl, type CredentialEnvelope, type IntegrationAction, type IntegrationConfig } from "./schema";
import { clientSecretOf, getCredential, markNeedsReauth, needsCredential, saveOAuthTokens, secretHeaderValues, withCredentialLock, type OAuthTokens } from "./credentials";
import { signV4, strictUrl } from "./sigv4";
import { hostedOfView, hostedSecret, hostedView } from "./hosted.ts";
import { parseXml } from "./xml.ts";
import { invalidateLiveCache, isBackgroundOrigin } from "../ontology/live-cache.ts";

/** notices：来源自己说明这次结果不完整（Kumi 自己答的读动作用：只看了一部分、有的没取到）；取数层把结果标成不完整并交给模型 */
export type IntegrationCallResult = { status: number; ok: boolean; data: unknown; truncated: boolean; notices?: { message: string; params?: Record<string, string | number> }[] };

/** 响应体最多读这么多字节（默认；结果会交给模型看） */
export const MAX_RESPONSE_BYTES = 256 * 1024;
/** 引擎内部取数（本体实时查询、取样、对账、漂移检查、起步模板）单次响应的默认上限：结果不进模型上下文，只进引擎计算 */
export const ENGINE_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** 引擎内部取数的单次响应上限：默认 8 MB，INTEGRATION_ENGINE_MAX_BYTES（字节）可调 */
export function engineMaxResponseBytes(): number {
  const v = Number(process.env.INTEGRATION_ENGINE_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : ENGINE_MAX_RESPONSE_BYTES;
}
/** 给人看的字节数：不到 1 MB 写 KB，否则写 MB（错误文案里说「单次返回超过 8 MB」） */
export function formatBytes(n: number): string {
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
}
/** 平台错误最多保留这么多字符（脱敏后返回） */
const MAX_ERROR_CHARS = 4000;
/** access token 剩余有效期少于这么久就先刷新 */
const REFRESH_SKEW_MS = 60_000;
/** 一次调用（含读响应）的时限：默认 30 秒，INTEGRATION_TIMEOUT_MS 可调（测试用短的）；本体实时取数按这次查询剩下的时限另给（callIntegration 的 o.timeoutMs） */
export function integrationTimeoutMs(): number {
  return timeoutMs();
}
function timeoutMs(): number {
  const v = Number(process.env.INTEGRATION_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 30_000;
}

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function notConnected(integration: Resource<IntegrationConfig>, reauth = false): never {
  if (reauth) fail(409, "「{name}」的授权已失效，请重新连接", { name: integration.name }, { code: "integration_not_connected" });
  fail(409, "需要先连接「{name}」", { name: integration.name }, { code: "integration_not_connected" });
}

const queryValue = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

/** 按动作与输入拼出地址、方法与请求体（不含认证） */
function buildRequest(cfg: IntegrationConfig, action: IntegrationAction, input: Record<string, unknown>) {
  if (!safeActionPath(action.path)) fail(400, "动作「{name}」的路径不安全，已拒绝调用", { name: action.name });
  const base = secureUrl(cfg.baseUrl);
  if (!base || base.search || base.hash) fail(400, "基础地址必须是 https 地址，不能带用户名、密码、查询参数或 #");
  // 参数 schema 里的 const 一律按定义发（Shopify 固定查询之类），见 applyConstInputs
  const rest: Record<string, unknown> = applyConstInputs(action.input, input);
  const path = action.path.replace(PLACEHOLDER, (_m, param: string) => {
    const v = rest[param];
    delete rest[param];
    if (v === undefined || v === null || v === "") fail(400, "缺少路径参数「{param}」", { param });
    const s = queryValue(v);
    if (s === "." || s === "..") fail(400, "路径参数「{param}」的值不合法", { param });
    return encodeURIComponent(s);
  });
  const prefix = base!.pathname.replace(/\/+$/, "");
  const url = new URL(base!.origin + prefix + path);
  // 拼完之后仍在 baseUrl 之下：同来源、同路径前缀（防止借集成访问别的地址）
  if (url.origin !== base!.origin || !url.pathname.startsWith(prefix + "/")) fail(400, "动作「{name}」的路径不安全，已拒绝调用", { name: action.name });
  const appendQuery = (k: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, queryValue(x));
    else url.searchParams.append(k, queryValue(v));
  };
  let body: string | undefined;
  if (action.method === "GET" || action.method === "DELETE") for (const [k, v] of Object.entries(rest)) appendQuery(k, v);
  else {
    // 动作的 query 列出的参数不论方法都进查询串，其余作为 JSON 请求体
    for (const k of action.query ?? []) {
      if (!Object.hasOwn(rest, k)) continue;
      appendQuery(k, rest[k]);
      delete rest[k];
    }
    body = JSON.stringify(rest);
  }
  return { url, body };
}

/** 设一个请求头（先去掉大小写不同的同名头） */
function setHeader(headers: Record<string, string>, name: string, value: string) {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name.toLowerCase()) delete headers[k];
  headers[name] = value;
}

type OAuthSettings = NonNullable<IntegrationConfig["auth"]["oauth"]>;

/** OAuth2 用客户端凭据换 token（client_credentials）的集成 */
export const isClientCredentials = (cfg: Pick<IntegrationConfig, "auth">) => cfg.auth?.type === "oauth2" && cfg.auth.oauth?.grantType === "client_credentials";

/**
 * OAuth access token 的请求头：[头名, 值]。不填 tokenHeader 是 Authorization；tokenPrefix 不填时 Authorization 用 Bearer、
 * 别的头不带前缀（Shopify：X-Shopify-Access-Token: <token>）；tokenPrefix 为空字符串表示不带前缀。
 */
export function oauthTokenHeader(o: Pick<OAuthSettings, "tokenHeader" | "tokenPrefix"> | undefined, token: string): [string, string] {
  const name = o?.tokenHeader || "Authorization";
  const prefix = o?.tokenPrefix ?? (name.toLowerCase() === "authorization" ? "Bearer" : "");
  return [name, prefix ? `${prefix} ${token}` : token];
}

/** 把凭据放进请求（认证方式要的字段没有 → 409） */
function applyAuth(integration: Resource<IntegrationConfig>, env: CredentialEnvelope | null, url: URL, headers: Record<string, string>): string | undefined {
  const auth = integration.data.auth;
  switch (auth.type) {
    case "none":
      return;
    case "api_key":
      if (!env?.apiKey) notConnected(integration);
      if (auth.in === "query") url.searchParams.set(auth.name!, env!.apiKey!);
      else setHeader(headers, auth.name!, env!.apiKey!);
      return;
    case "bearer":
      if (!env?.token) notConnected(integration);
      setHeader(headers, "Authorization", `Bearer ${env!.token}`);
      return;
    case "basic":
      if (!env?.username) notConnected(integration);
      setHeader(headers, "Authorization", `Basic ${Buffer.from(`${env!.username}:${env!.password ?? ""}`).toString("base64")}`);
      return;
    case "oauth2":
      if (!env?.oauth?.accessToken || env.needsReauth) notConnected(integration, !!env?.needsReauth);
      setHeader(headers, ...oauthTokenHeader(auth.oauth, env!.oauth!.accessToken));
      return env!.oauth!.accessToken;
    case "aws_sigv4":
      // 只检查凭据在不在；签名在所有请求头都设好之后做（signRequest）
      if (!env?.aws?.accessKeyId || !env.aws.secretAccessKey) notConnected(integration);
      return;
    default:
      fail(400, "不支持的认证方式");
  }
}

/**
 * AWS SigV4 签名：把路径与查询串改写成严格编码（发出去的就是签的），签上所有要发出的请求头、host 与请求体的 SHA-256，
 * 加上 X-Amz-Date / X-Amz-Security-Token / Authorization。返回要实际请求的地址。
 */
function signRequest(cfg: IntegrationConfig, env: CredentialEnvelope, method: string, url: URL, headers: Record<string, string>, body: string | undefined): URL {
  const strict = strictUrl(url);
  const target = new URL(url.origin + strict.path + strict.search);
  const signed = signV4({
    method,
    host: target.host,
    path: strict.path,
    query: strict.query,
    headers,
    body: body ?? "",
    credentials: { accessKeyId: env.aws!.accessKeyId, secretAccessKey: env.aws!.secretAccessKey, ...(env.aws!.sessionToken ? { sessionToken: env.aws!.sessionToken } : {}) },
    region: cfg.auth.aws!.region,
    service: cfg.auth.aws!.service,
    signBody: cfg.auth.aws!.service === "s3",
  });
  for (const [k, v] of Object.entries(signed.headers)) setHeader(headers, k, v);
  return target;
}

/** 读响应体，最多 max 字节：超出的部分丢掉并标出 truncated（不像 readLimited 那样报错） */
async function readCapped(response: Response, max: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > max) {
        chunks.push(value.subarray(0, max - size));
        size = max;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  // stream:true 让截在多字节字符中间的残片不变成替换字符（结果不会超过 max 字节）
  return { text: new TextDecoder().decode(Buffer.concat(chunks), { stream: truncated }), truncated };
}

const expiringSoon = (o: CredentialEnvelope["oauth"]) => !!o?.expiresAt && o.expiresAt - Date.now() < REFRESH_SKEW_MS;

/** 进行中的刷新：同一进程里同一个集成 + 同一份凭据（全空间 / 某个人）只刷一次，其余调用等它的结果（跨实例靠 refreshOAuthToken 的行锁） */
const refreshing = new Map<string, Promise<string>>();

/**
 * 拿一个新的 access token。used：调用方手上那个（已过期或被平台拒绝的）token——库里的已经换成别的、又没快过期，
 * 说明别处刚刷新过，直接用新的。返回新的 access token；刷新失败标记需要重新授权并 409。
 */
function refreshAccessToken(ctx: Context, integration: Resource<IntegrationConfig>, used: string): Promise<string> {
  const who = integration.data.credentialScope === "user" ? ctx.userId : "*";
  const key = `${ctx.workspaceId}:${integration.id}:${who}`;
  let p = refreshing.get(key);
  if (!p) {
    p = (isClientCredentials(integration.data) ? clientCredentialsToken(ctx, integration, used) : refreshOAuthToken(ctx, integration, used)).finally(() => refreshing.delete(key));
    refreshing.set(key, p);
  }
  return p;
}

/**
 * 向令牌端点发一次表单请求（授权码换 token、刷新 token）：按 tokenAuth 放 client 凭据（body：client_id + client_secret 表单；
 * basic：Authorization: Basic）；没有 clientSecret 时只带 client_id（公开客户端 + PKCE）。safeFetch、超时。
 * 返回状态与解析后的 JSON（解析不了是 null）；连不上 / 超时返回 null，不带细节（可能含请求内容）；私网拦截之类的明确错误照常抛出。
 * 正文绝不返回给用户、也不记录：里面可能回显 client secret / refresh token / 授权码。
 */
export async function tokenRequest(o: OAuthSettings, clientSecret: string | undefined, params: Record<string, string>): Promise<{ status: number; json: any } | null> {
  const form = new URLSearchParams(params);
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (o.tokenAuth === "basic" && clientSecret)
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`;
  else {
    form.set("client_id", o.clientId);
    if (clientSecret) form.set("client_secret", clientSecret);
  }
  let res: Response;
  let text = "";
  try {
    const ms = timeoutMs();
    res = await safeFetch(o.tokenUrl, { method: "POST", headers, body: form, timeoutMs: ms, signal: AbortSignal.timeout(ms) });
    text = (await readCapped(res, 64 * 1024)).text;
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e;
    return null;
  }
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** 令牌端点的成功响应 → 存储用的 token（没给新的 refresh token / scope 时沿用 previous 的） */
export function tokensFrom(j: any, previous: { refreshToken?: string; scope?: string } = {}): OAuthTokens | null {
  if (typeof j?.access_token !== "string" || !j.access_token) return null;
  const expiresIn = Number(j.expires_in);
  const refreshToken = typeof j.refresh_token === "string" && j.refresh_token ? j.refresh_token : previous.refreshToken;
  const scope = typeof j.scope === "string" ? j.scope : previous.scope;
  return {
    accessToken: j.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
    ...(scope ? { scope } : {}),
  };
}

/**
 * 刷新 access token，跨实例串行（withCredentialLock：pg 锁住凭据所在的行，sqlite 进程内排队）：
 * 锁内重新读信封——别处（别的实例）已经刷新过、新 token 又没快过期，直接用它；否则才去令牌端点刷新，并在同一个锁里写回。
 * 不做进程内合并（refreshAccessToken 在它外面合并同一进程的并发调用）；测试直接调用它来模拟两个实例。
 * 返回新的 access token；刷新被拒标记需要重新授权并 409，平台临时出错 502（不算授权失效）。
 */
export async function refreshOAuthToken(ctx: Context, stored: Resource<IntegrationConfig>, used: string): Promise<string> {
  // 托管（Kumi 的平台应用）：按生效配置刷新，client secret 用 Kumi 的（不在工作空间的信封里）
  const integration = hostedView(stored);
  const hosted = hostedSecret(hostedOfView(integration.data));
  const scope = integration.data.credentialScope === "user" ? "user" : "workspace";
  // 锁里不抛错（抛错会让事务回滚，「需要重新授权」的标记也跟着没了）：失败以函数带出，放锁之后再抛
  let wrote = false;
  const out = await withCredentialLock(ctx, integration, async (env): Promise<string | (() => never)> => {
    if (!env?.oauth?.accessToken || env.needsReauth) return () => notConnected(integration, !!env?.needsReauth);
    const current = env.oauth;
    if (current.accessToken !== used && !expiringSoon(current)) return current.accessToken;
    const refreshToken = current.refreshToken;
    if (!refreshToken) {
      await markNeedsReauth(ctx, integration, undefined);
      return () => notConnected(integration, true);
    }
    const clientSecret = hosted ?? (scope === "workspace" ? env.clientSecret || undefined : await clientSecretOf(ctx, integration));
    let r: Awaited<ReturnType<typeof tokenRequest>>;
    try {
      r = await tokenRequest(integration.data.auth.oauth!, clientSecret, { grant_type: "refresh_token", refresh_token: refreshToken });
    } catch (e) {
      return () => {
        throw e;
      };
    }
    // 连不上、超时、平台临时出错：不算授权失效
    if (!r || r.status >= 500 || r.status === 429) return () => fail(502, "刷新「{name}」的授权失败，请稍后重试", { name: integration.name });
    const tokens = r.status >= 200 && r.status < 300 ? tokensFrom(r.json, { refreshToken, scope: current.scope }) : null;
    if (!tokens) {
      await markNeedsReauth(ctx, integration, refreshToken);
      return () => notConnected(integration, true);
    }
    const saved = await saveOAuthTokens(ctx, integration, scope, tokens, { expectRefreshToken: refreshToken, invalidate: false });
    wrote = saved;
    // 刷新期间凭据被清除（换了主机、被断开）：这次拿到的 token 也不用
    if (!saved) return () => notConnected(integration);
    return tokens.accessToken;
  });
  // 锁（事务）已经结束：新 token 已提交，这时再让脱敏清单重载
  if (wrote) invalidateWorkspaceSecrets(ctx.workspaceId);
  return typeof out === "string" ? out : out();
}

/**
 * 客户端凭据（client_credentials）换 token，跨实例串行（与 refreshOAuthToken 同一把锁）：锁内重新读信封——库里已经有一个
 * 不是 used、又没快过期的 token（别处刚换过），直接用它；否则用 Client ID + 全空间信封里的 clientSecret 向令牌地址换一个新的、写回。
 * used 传空字符串表示「手上没有 token」。返回新的 access token。
 * 令牌地址拒绝（4xx，429 除外）：Client ID / Secret 不对或应用没装到账号上——标记需要重新填写并 409；连不上、5xx、429 只报 502。
 * client secret 与令牌端点的正文绝不进错误、日志与审计。
 */
export async function clientCredentialsToken(ctx: Context, integration: Resource<IntegrationConfig>, used: string): Promise<string> {
  let wrote = false;
  const out = await withCredentialLock(ctx, integration, async (env): Promise<string | (() => never)> => {
    if (env?.needsReauth) return () => notConnected(integration, true);
    const clientSecret = env?.clientSecret;
    const o = integration.data.auth.oauth;
    if (!clientSecret || !o?.clientId) return () => notConnected(integration);
    const current = env!.oauth;
    if (current?.accessToken && current.accessToken !== used && !expiringSoon(current)) return current.accessToken;
    let r: Awaited<ReturnType<typeof tokenRequest>>;
    try {
      r = await tokenRequest(o, clientSecret, { grant_type: "client_credentials", ...(o.scopes?.length ? { scope: o.scopes.join(" ") } : {}) });
    } catch (e) {
      return () => {
        throw e;
      };
    }
    if (!r || r.status >= 500 || r.status === 429) return () => fail(502, "获取「{name}」的访问令牌失败，请稍后重试", { name: integration.name });
    const got = r.status >= 200 && r.status < 300 ? tokensFrom(r.json) : null;
    if (!got) {
      await markNeedsReauth(ctx, integration, current?.refreshToken);
      const status = r.status;
      return () =>
        fail(409, "「{name}」的令牌地址拒绝了 Client ID 或 Client Secret（HTTP {status}），请工作空间所有者检查后重新填写", { name: integration.name, status }, { code: "integration_not_connected" });
    }
    // 客户端凭据没有 refresh token（平台给了也不用：过期了重新换就是）
    const { refreshToken: _unused, ...tokens } = got;
    const saved = await saveOAuthTokens(ctx, integration, "workspace", tokens, { expectClientSecret: clientSecret, invalidate: false });
    wrote = saved;
    // 换令牌期间凭据被清除或 Secret 被换掉：这次拿到的 token 也不用
    if (!saved) return () => notConnected(integration);
    return tokens.accessToken;
  });
  if (wrote) invalidateWorkspaceSecrets(ctx.workspaceId);
  return typeof out === "string" ? out : out();
}

/**
 * 调用集成的一个动作。input 是模型 / 应用 / 试调用给的参数（已经是对象）；o.signal 是外部的取消信号（运行被停止）；
 * o.maxBytes 是响应体最多读多少字节（默认 MAX_RESPONSE_BYTES；引擎内部取数传 engineMaxResponseBytes()）。
 * o.timeoutMs 是这次调用的时限（默认 INTEGRATION_TIMEOUT_MS / 30 秒）：本体实时取数按这次查询剩下的时限给，指标计算（60 秒）不被 30 秒卡住。
 * 返回平台的状态与响应（JSON 能解析就解析）；没连接 409，地址 / 参数不合法 400，超时 504，连不上 502。
 */
export async function callIntegration(
  ctx: Context,
  integration: Resource<IntegrationConfig>,
  actionName: string,
  input: Record<string, unknown>,
  o: { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number } = {},
): Promise<IntegrationCallResult> {
  // 连接页的「最近一次取数」（server/integrations/usage.ts）：成功返回才记，不等写库
  const used = (r: IntegrationCallResult) => {
    if (r.ok) markIntegrationUsed(ctx.workspaceId, integration.id);
    return r;
  };
  // 写动作（暂停活动、改预算……）前后都让这个工作空间的实时取数缓存失效（server/ontology/live-cache.ts）：之后的问数重新取
  if (integration.data.actions?.find((a) => a.name === actionName)?.effect !== "write") return used(await callOnce(ctx, integration, actionName, input, o));
  // 推测 / 预取（server/engine/prefetch.ts）只读：在它们的调用链里一律不发写动作（兜底，正常不会走到）
  if (isBackgroundOrigin()) fail(403, "后台预取只能读数据，不能执行「{action}」", { action: actionName }, { code: "prefetch_write_blocked" });
  invalidateLiveCache(ctx.workspaceId);
  try {
    return used(await callOnce(ctx, integration, actionName, input, o));
  } finally {
    invalidateLiveCache(ctx.workspaceId);
  }
}

async function callOnce(
  ctx: Context,
  stored: Resource<IntegrationConfig>,
  actionName: string,
  input: Record<string, unknown>,
  o: { signal?: AbortSignal; maxBytes?: number; timeoutMs?: number },
): Promise<IntegrationCallResult> {
  // 托管（Kumi 的平台应用，server/integrations/hosted.ts）：按生效配置调用（Kumi 的 Client ID；Google Ads 不要 developer-token）
  const integration = hostedView(stored);
  const cfg = integration.data;
  const action = cfg.actions?.find((a) => a.name === actionName);
  if (!action) fail(404, "集成「{name}」没有动作「{action}」", { name: integration.name, action: actionName });
  const { url, body } = buildRequest(cfg, action!, input && typeof input === "object" ? input : {});
  const fixed = safeHeaders(cfg.headers ?? {});
  const xml = action!.responseFormat === "xml";
  if (!Object.keys(fixed).some((k) => k.toLowerCase() === "accept")) fixed.Accept = xml ? "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8" : "application/json";
  if (body !== undefined) setHeader(fixed, "Content-Type", "application/json");

  let env = needsCredential(cfg) ? await getCredential(ctx, integration) : null;
  if (cfg.auth.type !== "none" && !env) notConnected(integration);
  // 额外密钥请求头：必填的没填就是没连接好（带上是哪个头，界面与模型都能说清楚）
  const extra = await secretHeaderValues(ctx, integration, env);
  for (const h of cfg.secretHeaders ?? [])
    if (h.required !== false && !extra[h.name]) fail(409, "「{name}」还没有填写请求头「{header}」", { name: integration.name, header: h.name }, { code: "integration_not_connected" });
  for (const [k, v] of Object.entries(extra)) setHeader(fixed, k, v);
  const cc = isClientCredentials(cfg);
  // 客户端凭据：没有 token、或快过期，先换一个（并发调用在 refreshAccessToken 里合并成一次）
  if (cc) {
    if (env?.needsReauth) notConnected(integration, true);
    if (!env?.clientSecret) notConnected(integration);
    if (!env!.oauth?.accessToken || expiringSoon(env!.oauth)) {
      const token = await refreshAccessToken(ctx, integration, env!.oauth?.accessToken ?? "");
      env = { ...env, oauth: { accessToken: token } };
    }
  }
  // 快过期就先刷新；没有 refresh token、又还没真正过期时照常用它（刷新不了，也不该提前把还能用的 token 作废）
  const canRefresh = !!env?.oauth?.refreshToken || (env?.oauth?.expiresAt ?? Infinity) <= Date.now();
  if (!cc && cfg.auth.type === "oauth2" && env?.oauth?.accessToken && !env.needsReauth && expiringSoon(env.oauth) && canRefresh) {
    const token = await refreshAccessToken(ctx, integration, env.oauth.accessToken);
    env = { ...env, oauth: { ...env.oauth, accessToken: token, expiresAt: undefined } };
  }

  const ms = o.timeoutMs && o.timeoutMs > 0 ? Math.ceil(o.timeoutMs) : timeoutMs();
  const deadline = AbortSignal.timeout(ms);
  const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
  const failed = (e: unknown): never => {
    if (e instanceof ApiError) throw e;
    if (o.signal?.aborted) throw o.signal.reason ?? e;
    if (deadline.aborted || (e as { name?: string })?.name === "TimeoutError")
      fail(504, "调用「{name}」超时（{seconds} 秒）", { name: integration.name, seconds: Math.max(1, Math.round(ms / 1000)) });
    fail(502, "无法连接「{name}」，请检查基础地址或稍后重试", { name: integration.name });
  };
  const send = async (credentials: CredentialEnvelope | null) => {
    const u = new URL(url);
    const headers = { ...fixed };
    const token = applyAuth(integration, credentials, u, headers);
    // 签名放在最后：签的是全部要发出的请求头（固定头、额外请求头、Content-Type、Accept）
    const target = cfg.auth.type === "aws_sigv4" ? signRequest(cfg, credentials!, action!.method, u, headers, body) : u;
    try {
      return { res: await safeFetch(target, { method: action!.method, headers, body, signal, timeoutMs: ms }), token };
    } catch (e) {
      return failed(e);
    }
  };

  let { res, token } = await send(env);
  // OAuth：token 没过期但被平台拒绝（被撤销、提前失效）→ 有 refresh token 就刷新一次再试；
  // 没有 refresh token 时不动已存的 token（401 也可能只是这个接口缺权限），把平台的 401 作为 ok:false 原样交回
  // 客户端凭据：没有 refresh token，重新换一个 token 再试一次（再 401 就原样交回）
  if (res.status === 401 && cfg.auth.type === "oauth2" && token && (cc || env?.oauth?.refreshToken)) {
    await res.body?.cancel().catch(() => {});
    const fresh = await refreshAccessToken(ctx, integration, token);
    ({ res } = await send({ ...env, oauth: { ...env!.oauth!, accessToken: fresh } }));
  }

  let read: { text: string; truncated: boolean };
  try {
    read = await readCapped(res, o.maxBytes && o.maxBytes > 0 ? o.maxBytes : MAX_RESPONSE_BYTES);
  } catch (e) {
    return failed(e);
  }
  const parse = (text: string): unknown => {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  // XML 接口（动作声明 responseFormat: "xml"）：完整读到的才转成 JSON；转不了（格式不对、带 DTD、太大）按文字交回
  if (res.ok && xml && !read.truncated) {
    try {
      return { status: res.status, ok: true, data: read.text ? parseXml(read.text) : null, truncated: false };
    } catch {
      return { status: res.status, ok: true, data: read.text, truncated: false };
    }
  }
  if (res.ok) return { status: res.status, ok: true, data: read.truncated ? read.text : parse(read.text), truncated: read.truncated };
  // 平台错误：截断后脱敏（平台可能把收到的凭据回显在错误里）
  const cut = read.text.length > MAX_ERROR_CHARS;
  const raw = cut ? read.text.slice(0, MAX_ERROR_CHARS) : read.text;
  const redact = await workspaceRedactor(ctx.workspaceId);
  return { status: res.status, ok: false, data: redact(cut || read.truncated ? raw : parse(raw)), truncated: cut || read.truncated };
}

/** 审计里的参数最多保留这么多字符（脱敏后的 JSON；超出时存截断后的文本并标 inputTruncated） */
const AUDIT_INPUT_CHARS = 4000;

/** 是谁发起的这次调用：应用（kumi.integrations.call）或 Agent 的集成动作工具 */
/** 写动作调用的来源：应用、Agent 工具、本体动作（ontologyAction = 本体动作全名，origin = 谁发起的：agent / automation:<id> / app:<ref> / review:<id>） */
export type IntegrationCallSource =
  | { via: "app"; app: string }
  | { via: "agent"; agentId: string; sessionId: string; runId?: string }
  | { via: "ontology"; ontologyAction: string; origin: string };

/**
 * 写动作调用的审计 integration.call（应用与 Agent 两条路共用；读动作不记，免得淹没审计表）：
 * 谁（审计行的 userId）、哪个集成（target）、哪个动作、结果（status / ok，失败时 status 为 null、带 code 与原因）、来源，以及参数。
 * 参数经工作空间脱敏器（与操作记录、确认卡同一套：已知凭据的各种编码形式 + 密钥模式），过长时截断成文本。不要在事务里调用。
 */
export async function auditIntegrationCall(
  ctx: Context,
  integration: Resource<IntegrationConfig>,
  actionName: string,
  input: Record<string, unknown>,
  outcome: { result: IntegrationCallResult } | { error: unknown },
  source: IntegrationCallSource,
): Promise<void> {
  const redact = await workspaceRedactor(ctx.workspaceId);
  const safe = redact(input ?? {});
  const text = JSON.stringify(safe) ?? "{}";
  const inputPart = text.length > AUDIT_INPUT_CHARS ? { input: text.slice(0, AUDIT_INPUT_CHARS), inputTruncated: true } : { input: safe };
  const result =
    "result" in outcome
      ? { status: outcome.result.status, ok: outcome.result.ok }
      : {
          status: null,
          ok: false,
          ...(outcome.error instanceof ApiError && outcome.error.code ? { code: outcome.error.code } : {}),
          error: redact(String((outcome.error as Error)?.message ?? outcome.error)).slice(0, 200),
        };
  await audit(ctx, "integration.call", integration.id, { action: actionName, ...result, ...inputPart, ...source });
}

/**
 * callIntegration + 写动作审计（应用能力与 Agent 工具共用）：动作是写操作（effect: write）时，成功、平台非 2xx、抛错都记一条 integration.call；
 * 读操作不记。是不是写操作按这次传进来的定义判断（调用方刚读过最新的）。
 */
export async function callIntegrationAudited(
  ctx: Context,
  integration: Resource<IntegrationConfig>,
  actionName: string,
  input: Record<string, unknown>,
  source: IntegrationCallSource,
  o: { signal?: AbortSignal } = {},
): Promise<IntegrationCallResult> {
  const write = integration.data.actions?.find((a) => a.name === actionName)?.effect === "write";
  if (!write) return callIntegration(ctx, integration, actionName, input, o);
  let out: IntegrationCallResult;
  try {
    out = await callIntegration(ctx, integration, actionName, input, o);
  } catch (e) {
    await auditIntegrationCall(ctx, integration, actionName, input, { error: e }, source);
    throw e;
  }
  await auditIntegrationCall(ctx, integration, actionName, input, { result: out }, source);
  return out;
}
