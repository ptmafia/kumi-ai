// 授权与同意（设计 §4.2、§4.6）：
//   GET  /oauth/authorize                      校验 → 存同意请求（10 分钟、一次性、绑定浏览器）→ 302 到同意页 /oauth/consent?req=…
//   GET  /api/oauth/requests/:id               同意页的数据（登录 Cookie；必须是发起授权的那个浏览器）
//   POST /api/oauth/requests/:id/decision      同意页提交（登录 Cookie + 同源检查 + 浏览器绑定）：建 / 更新 grant，生成授权码，返回回跳地址
// - client_id 或 redirect_uri 不合法：本页报错，不跳转（防开放重定向）；其余错误按 RFC 6749 跳回客户端（error + state + iss，RFC 9207）。
// - 只收 PKCE S256；resource（RFC 8707）给了就必须是本服务的 /mcp，没给按 /mcp。
// - 同意页 Cookie：生产（COOKIE_SECURE）用 __Host- 前缀；值随机，库里只存 sha256；授权码在点「允许」后才生成。
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { In, IsNull, LessThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OAuthCodes, OAuthGrants, OAuthRequests, Memberships, Users, Workspaces, type OAuthRequestRow } from "../db/entities.ts";
import { audit, authorize, fail, type Context } from "../store.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { requestLocale } from "../locale.ts";
import { pageThemeAttr, pageThemeCss, pageThemeFromCookie } from "../page-tokens.ts";
import { CODE_TTL_MS, REQUEST_TTL_MS, SCOPES, parseScopes, randomToken, resourceOf, sameResource, scopeString, sha256, type Scope } from "./common.ts";
import { ClientError, clientById, redirectHost, redirectMatches, resolveClient, type ClientInfo } from "./clients.ts";
import { scopesForRole, upsertGrant, workspaceMcpSettings } from "./grants.ts";

export const browserCookieName = () => (process.env.COOKIE_SECURE === "true" ? "__Host-kumi_oauth" : "kumi_oauth");
function browserCookie(req: Pick<IncomingMessage, "headers">): string | null {
  const name = browserCookieName() + "=";
  const v = String(req.headers.cookie ?? "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(name))
    ?.slice(name.length);
  return v && /^[A-Za-z0-9_-]{20,100}$/.test(v) ? v : null;
}
const setBrowserCookie = (value: string) => `${browserCookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(REQUEST_TTL_MS / 1000)}${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 授权请求不合法、又不能安全地跳回客户端时的整页错误（自包含，防嵌入） */
export function sendAuthorizeError(res: ServerResponse, lang: Locale, detail: string, status = 400): void {
  // 跟着 Kumi 的外观（server/page-tokens.ts）：cookie 选了浅 / 深就照它，否则按系统
  const theme = pageThemeFromCookie(res.req?.headers.cookie);
  const title = translate(lang, msg("这个授权请求无效"));
  const body = translate(lang, msg("发起连接的应用给的参数不对，Kumi 没有继续。请回到那个应用重新连接；仍然不行时把下面的说明发给它的开发者。"));
  const html = `<!doctype html><html lang="${lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US"}"${pageThemeAttr(theme)}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Kumi</title><style>${pageThemeCss()}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--canvas);color:var(--ink);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:440px;margin:24px;padding:28px;border:1px solid var(--border-soft);border-radius:12px;background:var(--surface)}h1{margin:0 0 8px;font-size:18px}p{margin:0 0 12px;color:var(--ink-2)}code{display:block;padding:8px 10px;border-radius:8px;background:var(--surface-2);color:var(--ink-2);font-size:13px;word-break:break-word}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(body)}</p><code>${esc(detail.slice(0, 300))}</code></main></body></html>`;
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  res.end(html);
}

/** 跳回客户端（带 iss） */
export function clientRedirect(redirectUri: string, params: Record<string, string | null | undefined>, base: string): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") u.searchParams.set(k, v);
  u.searchParams.set("iss", base);
  return u.toString();
}

/** GET /oauth/authorize */
export async function handleAuthorize(req: IncomingMessage, res: ServerResponse, base: string): Promise<void> {
  const lang = requestLocale(req);
  const url = new URL(req.url || "/", base);
  const q = url.searchParams;
  let client: ClientInfo;
  try {
    client = await resolveClient(q.get("client_id") ?? "");
  } catch (e) {
    return sendAuthorizeError(res, lang, e instanceof ClientError ? `${e.code}: ${e.message}` : "invalid_client");
  }
  let redirectUri = q.get("redirect_uri") ?? "";
  if (!redirectUri && client.redirectUris.length === 1) redirectUri = client.redirectUris[0];
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) return sendAuthorizeError(res, lang, "invalid_request: redirect_uri does not match a registered redirect URI");
  const state = q.get("state");
  const back = (error: string, description: string) => {
    res.writeHead(302, { Location: clientRedirect(redirectUri, { error, error_description: description, state }, base), "Cache-Control": "no-store" });
    res.end();
  };
  if (q.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported");
  const challenge = q.get("code_challenge") ?? "";
  if (!challenge) return back("invalid_request", "PKCE is required: code_challenge is missing");
  if (q.get("code_challenge_method") !== "S256") return back("invalid_request", "Only code_challenge_method=S256 is supported");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(challenge)) return back("invalid_request", "code_challenge is malformed");
  const resource = q.get("resource") || resourceOf(base);
  if (!sameResource(resource, resourceOf(base))) return back("invalid_target", `resource must be ${resourceOf(base)}`);
  if ((state ?? "").length > 2000) return back("invalid_request", "state is too long");
  const scope = scopeString(parseScopes(q.get("scope")));
  // 过期的同意请求、授权码顺手清掉（有索引，很轻）
  const at = Date.now();
  await repo(OAuthRequests).delete({ expiresAt: LessThan(at - REQUEST_TTL_MS) }).catch(() => undefined);
  await repo(OAuthCodes).delete({ expiresAt: LessThan(at - 3_600_000) }).catch(() => undefined);
  const browser = browserCookie(req) ?? randomBytes(24).toString("base64url");
  const id = randomToken("req_", 18).replace(/[^A-Za-z0-9_]/g, "x");
  await repo(OAuthRequests).insert({ id, clientId: client.id, redirectUri, state: state ?? null, codeChallenge: challenge, scope, resource, browserHash: sha256(browser), createdAt: at, expiresAt: at + REQUEST_TTL_MS, usedAt: null, userId: null });
  res.writeHead(302, { Location: `/oauth/consent?req=${encodeURIComponent(id)}`, "Cache-Control": "no-store", "Set-Cookie": setBrowserCookie(browser) });
  res.end();
}

// ---------------------------------------------------------------- 同意页的接口（handleApi 里，登录 Cookie）

/** 取同意请求：要是这个浏览器发起的、没用过、没过期；否则 410 expired（同意页显示「已过期，请回到应用重新连接」） */
async function pendingRequest(req: IncomingMessage, id: string): Promise<OAuthRequestRow> {
  const row = await repo(OAuthRequests).findOne({ where: { id } });
  const cookie = browserCookie(req);
  if (!row || !cookie || sha256(cookie) !== row.browserHash) fail(410, "这个授权请求已失效：请回到发起连接的应用重新连接", undefined, { code: "oauth_request_expired" });
  if (row!.usedAt || Number(row!.expiresAt) <= Date.now()) fail(410, "这个授权请求已失效：请回到发起连接的应用重新连接", undefined, { code: "oauth_request_expired" });
  return row!;
}

export type ConsentView = {
  id: string;
  client: { name: string; kind: "dcr" | "cimd"; verified: boolean; provider: string | null; redirectHost: string };
  requested: Scope[];
  workspaces: { id: string; name: string; role: Context["role"]; enabled: boolean }[];
  defaultWorkspace: string | null;
  expiresAt: number;
  /** 隐私政策与服务条款（部署配了 https 地址才给，同意页页脚的入口） */
  legal?: { privacy?: string; terms?: string };
  /** 当前登录的账号（同意页写「以 X 登录 · 换个账号」，防止授权错账号） */
  account: { email: string; name: string };
};

/** 隐私政策 / 服务条款的地址：只认 https（KUMI_PRIVACY_URL / KUMI_TERMS_URL），都没配返回 undefined */
export function legalLinks(env: NodeJS.ProcessEnv = process.env): ConsentView["legal"] {
  const ok = (v: string | undefined) => {
    try {
      return v && new URL(v).protocol === "https:" ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const privacy = ok(env.KUMI_PRIVACY_URL);
  const terms = ok(env.KUMI_TERMS_URL);
  return privacy || terms ? { ...(privacy ? { privacy } : {}), ...(terms ? { terms } : {}) } : undefined;
}

/** GET /api/oauth/requests/:id */
export async function consentView(req: IncomingMessage, userId: string, id: string, current: string | null): Promise<ConsentView> {
  const row = await pendingRequest(req, id);
  const client = await clientById(row.clientId);
  if (!client) fail(410, "这个授权请求已失效：请回到发起连接的应用重新连接", undefined, { code: "oauth_request_expired" });
  const ms = await repo(Memberships).find({ where: { userId } });
  const ws = ms.length ? await repo(Workspaces).find({ where: { id: In(ms.map((m) => m.workspaceId)) }, select: { id: true, name: true, settings: true } }) : [];
  const byId = new Map(ws.map((w) => [w.id, w]));
  const { mcpSettingsOf } = await import("./grants.ts");
  const workspaces = ms
    .map((m) => ({ id: m.workspaceId, name: byId.get(m.workspaceId)?.name ?? "", role: m.role as Context["role"], enabled: mcpSettingsOf(byId.get(m.workspaceId)?.settings).enabled }))
    .filter((w) => byId.has(w.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  // 默认：上次给这个客户端授权的工作空间 → 当前工作空间 → 第一个
  const last = await repo(OAuthGrants).findOne({ where: { userId, clientId: row.clientId }, order: { updatedAt: "DESC" } });
  const pick = [last?.workspaceId, current].find((x) => x && workspaces.some((w) => w.id === x)) ?? workspaces[0]?.id ?? null;
  return {
    id: row.id,
    client: { name: client!.name, kind: client!.kind, verified: client!.verified, provider: client!.provider, redirectHost: redirectHost(row.redirectUri) },
    requested: parseScopes(row.scope),
    workspaces,
    defaultWorkspace: pick,
    expiresAt: Number(row.expiresAt),
    ...(legalLinks() ? { legal: legalLinks() } : {}),
    account: await repo(Users)
      .findOne({ where: { id: userId }, select: { id: true, email: true, name: true } })
      .then((u) => ({ email: u?.email ?? "", name: u?.name ?? "" })),
  };
}

/** POST /api/oauth/requests/:id/decision：返回回跳地址（前端整页跳过去） */
export async function consentDecision(req: IncomingMessage, userId: string, id: string, body: { approve: boolean; workspaceId?: string; scopes?: string[] }, base: string): Promise<{ redirect: string }> {
  const row = await pendingRequest(req, id);
  const client = await clientById(row.clientId);
  if (!client) fail(410, "这个授权请求已失效：请回到发起连接的应用重新连接", undefined, { code: "oauth_request_expired" });
  // 先校验能不能允许（工作空间、开关），再占用请求：校验失败时请求还在，用户可以换一个工作空间
  let ctx: Context | null = null;
  if (body.approve) {
    ctx = await authorize(userId, String(body.workspaceId ?? ""));
    if (!(await workspaceMcpSettings(ctx.workspaceId)).enabled) fail(403, "这个工作空间的所有者关闭了外部 AI 客户端连接", undefined, { code: "mcp_disabled" });
  }
  const used = await repo(OAuthRequests).update({ id, usedAt: IsNull() }, { usedAt: Date.now(), userId });
  if (!used.affected) fail(410, "这个授权请求已失效：请回到发起连接的应用重新连接", undefined, { code: "oauth_request_expired" });
  if (!body.approve || !ctx) return { redirect: clientRedirect(row.redirectUri, { error: "access_denied", error_description: "The user denied the request", state: row.state }, base) };
  const chosen = SCOPES.filter((s) => s === "kumi:read" || (body.scopes ?? []).includes(s));
  const scopes = scopesForRole(ctx.role, chosen);
  const { grant, created } = await upsertGrant({ userId, workspaceId: ctx.workspaceId, clientId: client!.id, clientName: client!.name || redirectHost(row.redirectUri), scopes });
  await audit(ctx, created ? "oauth.grant.create" : "oauth.grant.update", grant.id, {
    clientId: client!.id,
    clientName: client!.name,
    clientKind: client!.kind,
    verified: client!.verified,
    ...(client!.provider ? { provider: client!.provider } : {}),
    redirectHost: redirectHost(row.redirectUri),
    scopes,
  });
  const code = randomToken("kac_", 32);
  const at = Date.now();
  await repo(OAuthCodes).insert({ hash: sha256(code), grantId: grant.id, clientId: client!.id, userId, workspaceId: ctx.workspaceId, redirectUri: row.redirectUri, codeChallenge: row.codeChallenge, scope: scopeString(scopes), resource: row.resource, createdAt: at, expiresAt: at + CODE_TTL_MS, usedAt: null });
  return { redirect: clientRedirect(row.redirectUri, { code, state: row.state }, base) };
}
