// 授权服务的路由（挂在 server/index.ts，/api/ 分支之前；不经 handleApi 的 Cookie 鉴权与 CSRF）：
//   GET  /.well-known/oauth-protected-resource[/mcp]   受保护资源元数据（RFC 9728）
//   GET  /.well-known/oauth-authorization-server         授权服务元数据（RFC 8414）
//   GET  /.well-known/openid-configuration               同上（兼容入口）
//   GET  /oauth/authorize                                 授权请求 → 同意页
//   POST /oauth/token  /oauth/register  /oauth/revoke
//   GET  /.well-known/openai-apps-challenge               ChatGPT 目录的域名验证：KUMI_OPENAI_APPS_CHALLENGE 原样以纯文本返回，没配 404
// 生产没配 KUMI_PUBLIC_URL 时一律 503（MCP 不开放）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { requestLocale } from "../locale.ts";
import { translate, msg } from "../../shared/i18n/index.ts";
import { clientIp } from "../auth.ts";
import { log } from "../log.ts";
import { CORS_HEADERS, mcpBase, oauthError, readBody, sendJson } from "./common.ts";
import { authorizationServerMetadata, protectedResourceMetadata } from "./metadata.ts";
import { handleAuthorize } from "./authorize.ts";
import { handleRevoke, handleToken } from "./token.ts";
import { ClientError, registerClient } from "./clients.ts";

const PATHS = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-authorization-server/mcp",
  "/.well-known/openid-configuration",
  "/.well-known/openid-configuration/mcp",
  "/mcp/.well-known/openid-configuration",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/register",
  "/oauth/revoke",
  "/.well-known/openai-apps-challenge",
]);

/** 这个路径归授权服务管 */
export const isOAuthServerPath = (path: string) => PATHS.has(path);

/** MCP 不开放（生产没配 KUMI_PUBLIC_URL）时的说明 */
export function sendUnavailable(req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 503, { error: "temporarily_unavailable", error_description: translate(requestLocale(req), msg("Kumi 的外部 AI 客户端连接还没开放：部署时需要配置 KUMI_PUBLIC_URL（https 地址）")) }, CORS_HEADERS);
}

export async function handleOAuthServer(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = (req.url || "/").split("?")[0];
  if (!isOAuthServerPath(path)) return false;
  const method = req.method || "GET";
  if (method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return true;
  }
  if (path === "/.well-known/openai-apps-challenge") {
    const token = String(process.env.KUMI_OPENAI_APPS_CHALLENGE ?? "").trim();
    res.writeHead(token ? 200 : 404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(token || "Not found");
    return true;
  }
  const base = mcpBase(req);
  if (!base) {
    sendUnavailable(req, res);
    return true;
  }
  try {
    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      if (method !== "GET") return void oauthError(res, 405, "invalid_request", "Method not allowed", CORS_HEADERS), true;
      sendJson(res, 200, protectedResourceMetadata(base), { ...CORS_HEADERS, "Cache-Control": "public, max-age=300" });
      return true;
    }
    if (path.startsWith("/.well-known/") || path === "/mcp/.well-known/openid-configuration") {
      if (method !== "GET") return void oauthError(res, 405, "invalid_request", "Method not allowed", CORS_HEADERS), true;
      sendJson(res, 200, authorizationServerMetadata(base), { ...CORS_HEADERS, "Cache-Control": "public, max-age=300" });
      return true;
    }
    if (path === "/oauth/authorize") {
      if (method !== "GET") return void oauthError(res, 405, "invalid_request", "Method not allowed"), true;
      await handleAuthorize(req, res, base);
      return true;
    }
    if (method !== "POST") {
      oauthError(res, 405, "invalid_request", "Method not allowed", CORS_HEADERS);
      return true;
    }
    if (path === "/oauth/token") await handleToken(req, res, base);
    else if (path === "/oauth/revoke") await handleRevoke(req, res);
    else if (path === "/oauth/register") {
      const body = await readBody(req, 32 * 1024);
      if (!body) return void oauthError(res, 413, "invalid_client_metadata", "Request body too large", CORS_HEADERS), true;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(body.toString("utf8") || "{}") as Record<string, unknown>;
      } catch {
        return void oauthError(res, 400, "invalid_client_metadata", "Body must be JSON", CORS_HEADERS), true;
      }
      try {
        sendJson(res, 201, await registerClient(parsed ?? {}, clientIp(req)), CORS_HEADERS);
      } catch (e) {
        if (!(e instanceof ClientError)) throw e;
        oauthError(res, e.status, e.code, e.message, { ...CORS_HEADERS, ...(e.status === 429 ? { "Retry-After": "3600" } : {}) });
      }
    }
    return true;
  } catch (e) {
    log.error("授权服务出错", { path, err: e });
    if (!res.headersSent) oauthError(res, 500, "server_error", "Internal error", CORS_HEADERS);
    else res.end();
    return true;
  }
}
