// /mcp 入口（设计 §3.2、§3.3）：Origin 校验 → Bearer 令牌（只认请求头）→ 限流计数 → 请求体上限 1 MB → scope 不够的 tools/call 回 403 insufficient_scope
// → 按协议版本分流：2026-07-28（无状态，每个请求新建实例，SDK createMcpHandler）/ 握手式旧版（initialize + Mcp-Session-Id，会话存本进程内存、
// 30 分钟无活动过期，会话号绑定 grant——换了 grant 的令牌拿这个会话号一律 404，客户端按规范重新握手）。
// 生产没配 KUMI_PUBLIC_URL 时 503（MCP 不开放）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport, type Server } from "@modelcontextprotocol/server";
import { repo } from "../db/data-source.ts";
import { Users } from "../db/entities.ts";
import { normalizeLocale, type Locale } from "../../shared/i18n/index.ts";
import { log } from "../log.ts";
import { ExpiringMap } from "../rate-window.ts";
import { CORS_HEADERS, isLoopbackHost, mcpBase, readBody, resourceOf, SCOPES } from "../oauth-server/common.ts";
import { bearerChallenge } from "../oauth-server/metadata.ts";
import { contextForMcpToken, workspaceMcpSettings } from "../oauth-server/grants.ts";
import { sendUnavailable } from "../oauth-server/http.ts";
import { KNOWN_CLIENT_HOSTS } from "../oauth-server/clients.ts";
import { takeRequest } from "./rate.ts";
import { buildServer, toolScope, type McpRequestInfo } from "./server.ts";

export const MAX_BODY_BYTES = 1024 * 1024;
const SESSION_IDLE_MS = 30 * 60_000;

export const isMcpPath = (url: string | undefined) => {
  const p = String(url ?? "").split("?")[0];
  return p === "/mcp" || p === "/mcp/";
};

/** 允许的 Origin：Kumi 自己、回环（本机的客户端与调试工具）、已知客户端的域名、运维追加的（KUMI_MCP_ALLOWED_ORIGINS，逗号分隔） */
export function originAllowed(origin: string, base: string): boolean {
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  try {
    if (o.origin === new URL(base).origin) return true;
  } catch {
    /* base 不合法时只看下面几条 */
  }
  if (isLoopbackHost(o.hostname)) return true;
  if (o.protocol === "https:" && KNOWN_CLIENT_HOSTS.some((h) => o.hostname === h || o.hostname.endsWith("." + h))) return true;
  const extra = String(process.env.KUMI_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((x) => x.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return extra.includes(o.origin);
}

function cors(origin: string | undefined): Record<string, string> {
  return origin ? { ...CORS_HEADERS, "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
}

const modern = createMcpHandler(({ era }) => buildServer(era === "modern" ? "modern" : "legacy"), { legacy: "reject", maxRequestBodySize: MAX_BODY_BYTES, onerror: (e) => log.debug("MCP 请求被拒或出错", { err: e }) });

type LegacySession = { transport: WebStandardStreamableHTTPServerTransport; server: Server; grantId: string; lastAt: number };
const sessions = new ExpiringMap<LegacySession>((s) => s.lastAt + SESSION_IDLE_MS, { max: 20_000 });
export const _legacySessionsForTests = () => sessions;

async function legacy(request: Request, parsedBody: unknown, authInfo: Parameters<WebStandardStreamableHTTPServerTransport["handleRequest"]>[1] extends infer O ? (O extends { authInfo?: infer A } ? A : never) : never, grantId: string): Promise<Response> {
  const sid = request.headers.get("mcp-session-id");
  if (sid) {
    const s = sessions.get(sid);
    // 会话号绑定 grant：换了授权的令牌拿别人的会话号当作不存在（规范：持有句柄不等于已认证）
    if (!s || s.grantId !== grantId) return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null }), { status: 404, headers: { "Content-Type": "application/json" } });
    s.lastAt = Date.now();
    sessions.set(sid, s);
    return s.transport.handleRequest(request, { parsedBody, authInfo });
  }
  // 没有会话号的 GET / DELETE：2026-07-28 不再有 GET 推送流（405）；旧版没有会话也就没有可以打开的流
  if (request.method !== "POST") return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }), { status: 405, headers: { "Content-Type": "application/json", Allow: "POST" } });
  const server = buildServer("legacy");
  const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id: string): void => sessions.set(id, { transport, server, grantId, lastAt: Date.now() }),
    onsessionclosed: (id) => sessions.delete(id),
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  await server.connect(transport);
  return transport.handleRequest(request, { parsedBody, authInfo });
}

/** 用户的界面语言（返回文字按它，设计 D13） */
async function userLocale(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

/** 请求体里要调的工具（单条或批量） */
function calledTools(body: unknown): string[] {
  const list = Array.isArray(body) ? body : [body];
  return list.filter((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call").map((m) => String((m as { params?: { name?: unknown } }).params?.name ?? ""));
}

function sendJsonRaw(res: ServerResponse, status: number, body: unknown, headers: Record<string, string>): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const base = mcpBase(req);
  if (!base) return sendUnavailable(req, res);
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (origin && !originAllowed(origin, base)) return sendJsonRaw(res, 403, { error: "forbidden", error_description: "Origin not allowed" }, {});
  const h = cors(origin);
  const method = req.method || "GET";
  if (method === "OPTIONS") {
    res.writeHead(204, h);
    return void res.end();
  }
  // 令牌只认 Authorization 头（规范 MUST NOT 放 URL）
  const auth = String(req.headers.authorization ?? "");
  const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? "";
  if (!token) return sendJsonRaw(res, 401, { error: "invalid_token", error_description: "Authorization required" }, { ...h, "WWW-Authenticate": bearerChallenge(base) });
  const check = await contextForMcpToken(token, resourceOf(base));
  if (!check.ok) return sendJsonRaw(res, 401, { error: "invalid_token", error_description: `The access token is ${check.reason === "expired" ? "expired" : "invalid"}` }, { ...h, "WWW-Authenticate": bearerChallenge(base, { error: "invalid_token", description: check.reason === "expired" ? "The access token expired" : "The access token is invalid" }) });
  const ctx = check.ctx;
  // 请求体（POST）：上限 1 MB；解析失败交给 SDK 回 JSON-RPC 解析错误
  let bytes: Buffer | null = null;
  let parsed: unknown = undefined;
  if (method === "POST") {
    bytes = await readBody(req, MAX_BODY_BYTES);
    if (!bytes) return sendJsonRaw(res, 413, { jsonrpc: "2.0", error: { code: -32600, message: "Request body too large (max 1 MB)" }, id: null }, h);
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      parsed = undefined;
    }
    // scope 不够：403 insufficient_scope，一次给全（已授权 ∪ 需要的），客户端走 step-up 重新授权
    for (const name of calledTools(parsed)) {
      const need = toolScope(name);
      if (need && !ctx.mcp!.scopes.includes(need)) {
        const scope = SCOPES.filter((s) => s === need || ctx.mcp!.scopes.includes(s)).join(" ");
        return sendJsonRaw(res, 403, { error: "insufficient_scope", error_description: `This tool needs the ${need} permission` }, { ...h, "WWW-Authenticate": bearerChallenge(base, { error: "insufficient_scope", scope }) });
      }
    }
  }
  const limited = method === "POST" ? await takeRequest(ctx.mcp!.grantId, ctx.userId) : null;
  const info: McpRequestInfo = { ctx, base, lang: await userLocale(ctx.userId), settings: await workspaceMcpSettings(ctx.workspaceId), ...(limited ? { limited: { limit: limited.limit } } : {}) };
  const authInfo = { token, clientId: ctx.mcp!.clientId, scopes: ctx.mcp!.scopes, resource: new URL(resourceOf(base)), extra: { kumi: info } };

  // node 请求 → Web Request（中止跟着连接走：客户端断开 = 取消这次请求；ask_kumi 的运行本身不停）
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
  const url = new URL(req.url || "/mcp", base);
  const request = new Request(url, { method, headers, ...(bytes ? { body: new Uint8Array(bytes) } : {}), signal: ac.signal });
  let response: Response;
  try {
    const isLegacy = await isLegacyRequest(request, parsed, { maxRequestBodySize: MAX_BODY_BYTES });
    response = isLegacy ? await legacy(request, parsed, authInfo as never, ctx.mcp!.grantId) : await modern.fetch(request, { authInfo: authInfo as never, ...(parsed !== undefined ? { parsedBody: parsed } : {}) });
  } catch (e) {
    log.error("MCP 请求出错", { err: e });
    if (!res.headersSent) sendJsonRaw(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }, h);
    return;
  }
  const out: Record<string, string> = { ...h };
  response.headers.forEach((v, k) => (out[k] = v));
  res.writeHead(response.status, out);
  if (!response.body) return void res.end();
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (res.destroyed) break;
      res.write(chunk);
    }
  } catch {
    /* 客户端断开 */
  }
  res.end();
}
