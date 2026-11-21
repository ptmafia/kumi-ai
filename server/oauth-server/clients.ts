// 客户端身份（设计 §4.3）：CIMD（client_id 是 https 地址，抓文档）、DCR（POST /oauth/register，RFC 7591）、已知客户端、回调地址规则。
// - CIMD：经 safeFetch 抓（禁内网、限时、不跟随重定向），限 64 KB；client_id 必须与地址完全一致、要有 client_name 与 redirect_uris；
//   只收公开客户端（token_endpoint_auth_method 缺省或 none，或 token_endpoint_auth_methods_supported 里有 none）；按缓存头缓存，5 分钟到 24 小时。
// - DCR：按 IP 每小时 20 次；必须带 application_type；只发公开客户端（不发 client_secret）。
// - 回调地址：https 任何类型都收；http 只收回环地址（127.0.0.1 / [::1] / localhost，比较时忽略端口，RFC 8252 §7.3）；
//   自定义 scheme（cursor://、vscode://…）只给 native，拒 javascript / data / file 等。授权请求里的 redirect_uri 必须与登记的一条匹配。
// - 「已验证」：CIMD 文档托管在已知客户端的域名上，或 DCR 客户端的回调全在已知客户端的域名上（授权码只会去那里）；回环不算已验证。
import { repo } from "../db/data-source.ts";
import { OAuthClients, type OAuthClientRow } from "../db/entities.ts";
import { log } from "../log.ts";
import { readLimited, safeFetch } from "../network.ts";
import { isLoopbackHost, randomToken, sha256, Window } from "./common.ts";

export type ClientInfo = {
  /** 库里的 id（DCR：kc_…；CIMD：cimd_<sha>） */
  id: string;
  /** 客户端自己用的 client_id（DCR 同 id；CIMD 是文档地址） */
  clientId: string;
  kind: "dcr" | "cimd";
  /** 自报名称（DCR）/ 文档里的名称（CIMD） */
  name: string;
  redirectUris: string[];
  applicationType: "web" | "native";
  /** 已知客户端 */
  verified: boolean;
  /** CIMD：文档所在域名（同意页写「由 <域名> 提供」） */
  provider: string | null;
};

/** 已知客户端的域名（回调或 CIMD 文档在这些域名上 → 已验证） */
export const KNOWN_CLIENT_HOSTS = ["claude.ai", "claude.com", "anthropic.com", "chatgpt.com", "openai.com", "cursor.com", "www.cursor.com", "vscode.dev", "insiders.vscode.dev"];
const knownHost = (h: string) => KNOWN_CLIENT_HOSTS.some((k) => h === k || h.endsWith("." + k));

export class ClientError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "ws:", "wss:", "ftp:", "filesystem:", "chrome:", "view-source:"]);

/** 一条回调地址合不合规；不合规返回原因 */
export function redirectProblem(uri: string, type: "web" | "native"): string | null {
  if (typeof uri !== "string" || !uri || uri.length > 2000) return "redirect_uri is empty or too long";
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return `redirect_uri is not a valid URL: ${uri.slice(0, 100)}`;
  }
  if (u.hash) return "redirect_uri must not contain a fragment";
  if (u.username || u.password) return "redirect_uri must not contain credentials";
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:") return isLoopbackHost(u.hostname) ? null : "http redirect_uri is only allowed for loopback addresses (127.0.0.1, [::1], localhost)";
  if (BLOCKED_SCHEMES.has(u.protocol)) return `redirect_uri scheme ${u.protocol} is not allowed`;
  if (!/^[a-z][a-z0-9+.-]*:$/i.test(u.protocol)) return "redirect_uri has an invalid scheme";
  if (type !== "native") return "custom-scheme redirect_uri requires application_type \"native\"";
  return null;
}

/** 授权请求里的 redirect_uri 与登记的一条匹配（精确；回环 http 地址忽略端口） */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (g.protocol !== "http:" || !isLoopbackHost(g.hostname)) return false;
  return registered.some((r) => {
    try {
      const x = new URL(r);
      return x.protocol === "http:" && x.hostname === g.hostname && x.pathname === g.pathname && x.search === g.search;
    } catch {
      return false;
    }
  });
}

/** 推断应用类型：回调全是回环或自定义 scheme → native，否则 web */
function inferType(uris: string[]): "web" | "native" {
  return uris.every((x) => {
    try {
      const u = new URL(x);
      return u.protocol !== "https:" || isLoopbackHost(u.hostname);
    } catch {
      return false;
    }
  })
    ? "native"
    : "web";
}

/** 客户端名：去控制字符，限 100 字 */
const cleanName = (v: unknown) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 100);

function infoOf(row: OAuthClientRow): ClientInfo {
  const uris = JSON.parse(row.redirectUris || "[]") as string[];
  const kind = row.kind === "cimd" ? "cimd" : "dcr";
  let provider: string | null = null;
  if (kind === "cimd" && row.clientUrl) {
    try {
      provider = new URL(row.clientUrl).hostname;
    } catch {
      provider = null;
    }
  }
  const hosts = uris.map((x) => {
    try {
      return new URL(x).hostname;
    } catch {
      return "";
    }
  });
  const verified = kind === "cimd" ? !!provider && knownHost(provider) : hosts.length > 0 && hosts.every((h) => !!h && !isLoopbackHost(h) && knownHost(h));
  return { id: row.id, clientId: kind === "cimd" ? row.clientUrl! : row.id, kind, name: row.name, redirectUris: uris, applicationType: row.applicationType === "native" ? "native" : "web", verified, provider };
}

// ---------------------------------------------------------------- DCR（RFC 7591）

/** 动态注册每个 IP 每小时最多几次（帮助站 OAuth 参考取这个值） */
export const REGISTER_RATE_PER_HOUR = 20;
const registerWindow = new Window("register", () => REGISTER_RATE_PER_HOUR, 3_600_000);
export const _resetRegisterLimitForTests = () => registerWindow.clear();

export type RegistrationResponse = Record<string, unknown>;

/** POST /oauth/register：成功返回登记结果（201） */
export async function registerClient(body: Record<string, unknown>, ip: string): Promise<RegistrationResponse> {
  if (!(await registerWindow.take(ip))) throw new ClientError("too_many_requests", "Too many client registrations from this address, try again later", 429);
  const type = body.application_type;
  if (type !== "web" && type !== "native") throw new ClientError("invalid_client_metadata", 'application_type is required and must be "web" or "native"');
  const auth = body.token_endpoint_auth_method ?? "none";
  if (auth !== "none") throw new ClientError("invalid_client_metadata", 'Only public clients are supported: token_endpoint_auth_method must be "none" (use PKCE)');
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((x) => typeof x === "string")) throw new ClientError("invalid_redirect_uri", "redirect_uris must be a non-empty array (at most 10)");
  for (const u of uris as string[]) {
    const p = redirectProblem(u, type);
    if (p) throw new ClientError("invalid_redirect_uri", p);
  }
  const grants = body.grant_types ?? ["authorization_code"];
  if (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token")) throw new ClientError("invalid_client_metadata", "grant_types may only contain authorization_code and refresh_token");
  const responses = body.response_types ?? ["code"];
  if (!Array.isArray(responses) || !responses.every((r) => r === "code")) throw new ClientError("invalid_client_metadata", 'response_types must be ["code"]');
  const id = randomToken("kc_", 18).replace(/[^A-Za-z0-9_]/g, "x");
  const name = cleanName(body.client_name);
  const metadata: Record<string, unknown> = {};
  for (const k of ["client_uri", "logo_uri", "software_id", "software_version", "scope"]) if (typeof body[k] === "string") metadata[k] = String(body[k]).slice(0, 500);
  const at = Date.now();
  await repo(OAuthClients).insert({ id, kind: "dcr", clientUrl: null, name, redirectUris: JSON.stringify(uris), applicationType: type, metadata: JSON.stringify({ ...metadata, grant_types: grants }), registrationIp: ip.slice(0, 64), createdAt: at, fetchedAt: null, expiresAt: null, lastUsedAt: null });
  log.info("MCP 客户端注册（DCR）", { clientId: id, name, applicationType: type, ip });
  return {
    client_id: id,
    client_id_issued_at: Math.floor(at / 1000),
    redirect_uris: uris,
    application_type: type,
    token_endpoint_auth_method: "none",
    grant_types: grants,
    response_types: ["code"],
    ...(name ? { client_name: name } : {}),
    ...metadata,
  };
}

// ---------------------------------------------------------------- CIMD

const CIMD_MAX_BYTES = 64 * 1024;
const CIMD_MIN_TTL_MS = 5 * 60_000;
const CIMD_MAX_TTL_MS = 24 * 3_600_000;
const CIMD_DEFAULT_TTL_MS = 3_600_000;
type Fetcher = (url: string) => Promise<{ status: number; body: string; cacheControl: string | null }>;
const defaultFetcher: Fetcher = async (url) => {
  const res = await safeFetch(url, { timeoutMs: 5_000, headers: { accept: "application/json" } });
  const body = await readLimited(res, CIMD_MAX_BYTES).catch(() => {
    throw new ClientError("invalid_client", "Client metadata document is too large");
  });
  return { status: res.status, body, cacheControl: res.headers.get("cache-control") };
};
let fetcher: Fetcher = defaultFetcher;
/** 测试用：换掉抓文档的函数（内网地址在测试里也抓不到） */
export function _setCimdFetcherForTests(f: Fetcher | null): void {
  fetcher = f ?? defaultFetcher;
}

/** client_id 是不是 CIMD 地址（https、带路径） */
export function isCimdClientId(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    return u.protocol === "https:" && u.pathname.length > 1 && !u.hash && !u.username && !u.password && clientId.length <= 2000;
  } catch {
    return false;
  }
}
export const cimdRowId = (url: string) => "cimd_" + sha256(url).slice(0, 40);

function ttlOf(cacheControl: string | null): number {
  if (cacheControl && /no-store|no-cache/i.test(cacheControl)) return CIMD_MIN_TTL_MS;
  const m = /max-age=(\d+)/i.exec(cacheControl ?? "");
  const ms = m ? Number(m[1]) * 1000 : CIMD_DEFAULT_TTL_MS;
  return Math.min(CIMD_MAX_TTL_MS, Math.max(CIMD_MIN_TTL_MS, ms));
}

async function fetchCimd(url: string): Promise<ClientInfo> {
  let got: Awaited<ReturnType<Fetcher>>;
  try {
    got = await fetcher(url);
  } catch (e) {
    if (e instanceof ClientError) throw e;
    throw new ClientError("invalid_client", `Could not fetch the client metadata document: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
  }
  if (got.status !== 200) throw new ClientError("invalid_client", `Client metadata document returned HTTP ${got.status}`);
  if (Buffer.byteLength(got.body) > CIMD_MAX_BYTES) throw new ClientError("invalid_client", "Client metadata document is too large");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(got.body) as Record<string, unknown>;
  } catch {
    throw new ClientError("invalid_client", "Client metadata document is not valid JSON");
  }
  if (!doc || typeof doc !== "object" || doc.client_id !== url) throw new ClientError("invalid_client", "client_id in the metadata document does not match its URL");
  const name = cleanName(doc.client_name);
  if (!name) throw new ClientError("invalid_client", "Client metadata document must include client_name");
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 20 || !uris.every((x) => typeof x === "string")) throw new ClientError("invalid_client", "Client metadata document must include redirect_uris");
  // 只收公开客户端（PKCE）。文档默认用别的认证方式、但声明也支持 none 的（ChatGPT：private_key_jwt + none）按公开客户端收
  const auth = doc.token_endpoint_auth_method ?? "none";
  const alsoNone = Array.isArray(doc.token_endpoint_auth_methods_supported) && doc.token_endpoint_auth_methods_supported.includes("none");
  if (auth !== "none" && !alsoNone) throw new ClientError("invalid_client", 'Only public clients are supported (token_endpoint_auth_method "none")');
  const type = doc.application_type === "web" || doc.application_type === "native" ? doc.application_type : inferType(uris as string[]);
  for (const u of uris as string[]) {
    const p = redirectProblem(u, type);
    if (p) throw new ClientError("invalid_client", p);
  }
  const at = Date.now();
  const id = cimdRowId(url);
  const row: OAuthClientRow = {
    id,
    kind: "cimd",
    clientUrl: url,
    name,
    redirectUris: JSON.stringify(uris),
    applicationType: type,
    metadata: JSON.stringify({ ...(typeof doc.client_uri === "string" ? { client_uri: doc.client_uri.slice(0, 500) } : {}), ...(typeof doc.logo_uri === "string" ? { logo_uri: doc.logo_uri.slice(0, 500) } : {}) }),
    registrationIp: null,
    createdAt: at,
    fetchedAt: at,
    expiresAt: at + ttlOf(got.cacheControl),
    lastUsedAt: null,
  };
  const old = await repo(OAuthClients).findOne({ where: { id } });
  if (old) await repo(OAuthClients).update({ id }, { name: row.name, redirectUris: row.redirectUris, applicationType: row.applicationType, metadata: row.metadata, fetchedAt: row.fetchedAt, expiresAt: row.expiresAt });
  else await repo(OAuthClients).insert(row).catch(async () => repo(OAuthClients).update({ id }, { name: row.name, redirectUris: row.redirectUris, applicationType: row.applicationType, metadata: row.metadata, fetchedAt: row.fetchedAt, expiresAt: row.expiresAt }));
  return infoOf({ ...row, createdAt: old?.createdAt ?? row.createdAt });
}

/**
 * client_id → 客户端（CIMD 地址按缓存或现抓；其余查 DCR 登记）。认不出 → ClientError invalid_client。
 */
export async function resolveClient(clientId: string): Promise<ClientInfo> {
  const cid = String(clientId ?? "").trim();
  if (!cid) throw new ClientError("invalid_client", "client_id is required");
  if (cid.startsWith("https://") || cid.startsWith("http://")) {
    if (!isCimdClientId(cid)) throw new ClientError("invalid_client", "client_id URLs must be https with a path (Client ID Metadata Document)");
    const row = await repo(OAuthClients).findOne({ where: { id: cimdRowId(cid) } });
    if (row && row.expiresAt && Number(row.expiresAt) > Date.now() && row.clientUrl === cid) return infoOf(row);
    return fetchCimd(cid);
  }
  if (!/^kc_[A-Za-z0-9_]{6,64}$/.test(cid)) throw new ClientError("invalid_client", "Unknown client_id");
  const row = await repo(OAuthClients).findOne({ where: { id: cid, kind: "dcr" } });
  if (!row) throw new ClientError("invalid_client", "Unknown client_id");
  return infoOf(row);
}

/** 按库里的 id 取客户端（令牌、授权已经核对过的） */
export async function clientById(id: string): Promise<ClientInfo | null> {
  const row = await repo(OAuthClients).findOne({ where: { id } });
  return row ? infoOf(row) : null;
}

/** 最近使用时间（按分钟） */
export async function touchClient(id: string): Promise<void> {
  const row = await repo(OAuthClients).findOne({ where: { id }, select: { id: true, lastUsedAt: true } });
  if (row && (!row.lastUsedAt || Date.now() - Number(row.lastUsedAt) > 60_000)) await repo(OAuthClients).update({ id }, { lastUsedAt: Date.now() });
}

/** 回调地址的域名（同意页醒目显示；回环写 localhost） */
export function redirectHost(uri: string): string {
  try {
    const u = new URL(uri);
    if (u.protocol === "http:" || u.protocol === "https:") return isLoopbackHost(u.hostname) ? "localhost" : u.hostname;
    return u.protocol.replace(/:$/, "") + "://";
  } catch {
    return "";
  }
}
