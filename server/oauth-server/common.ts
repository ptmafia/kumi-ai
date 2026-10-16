// Kumi 作为 MCP 服务端的授权服务：共用的常量与小工具（设计 docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md §4）。
// - 对外地址一律由 KUMI_PUBLIC_URL 生成（issuer、受保护资源、回调里的 iss 都依赖它）。生产（NODE_ENV=production）没配时 MCP 不开放；
//   本地开发没配时按请求的 Host 头（只适合本机）。
// - 令牌是不透明随机串（不是 JWT），库里只存 sha256：kat_（访问，1 小时）、krt_（刷新，30 天，每次刷新轮换）。
import { randomBytes, createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ExpiringMap } from "../rate-window.ts";

export const SCOPES = ["kumi:read", "kumi:run", "kumi:write"] as const;
export type Scope = (typeof SCOPES)[number];
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 86_400_000;
export const GRANT_TTL_MS = 180 * 86_400_000;
export const CODE_TTL_MS = 60_000;
export const REQUEST_TTL_MS = 10 * 60_000;
/** 访问令牌前缀（Bearer kat_…） */
export const ACCESS_PREFIX = "kat_";
export const REFRESH_PREFIX = "krt_";

/** 去掉尾斜杠 */
const trim = (s: string) => s.trim().replace(/\/+$/, "");

/**
 * 授权服务与 MCP 服务的对外地址（issuer）。KUMI_PUBLIC_URL 优先；生产没配返回 null（MCP 不开放，503）；
 * 本地开发没配时按 Host 头。
 */
export function mcpBase(req?: Pick<IncomingMessage, "headers">): string | null {
  const pub = trim(String(process.env.KUMI_PUBLIC_URL || ""));
  if (pub) return pub;
  if (process.env.NODE_ENV === "production") return null;
  const host = req?.headers.host;
  return host ? `http://${host}` : null;
}
/** MCP 端点（受保护资源）的地址 */
export const resourceOf = (base: string) => `${base}/mcp`;
/** 规范化后比较资源地址（去掉尾斜杠、忽略 # 片段） */
export function sameResource(a: string, b: string): boolean {
  const norm = (x: string) => {
    try {
      const u = new URL(x);
      u.hash = "";
      return trim(u.toString());
    } catch {
      return trim(x);
    }
  };
  return norm(a) === norm(b);
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (prefix: string, bytes = 32) => prefix + randomBytes(bytes).toString("base64url");
/** PKCE S256：base64url(sha256(verifier)) */
export const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** scope 字符串 → 认得的 scope 集合（kumi:read 总在里面）；不认得的丢掉 */
export function parseScopes(raw: string | null | undefined): Scope[] {
  const asked = new Set(String(raw ?? "").split(/\s+/).filter(Boolean));
  return SCOPES.filter((s) => s === "kumi:read" || asked.has(s));
}
/** 有没有认不得的 scope（offline_access 这类常见的忽略） */
export function unknownScopes(raw: string | null | undefined): string[] {
  const ok = new Set<string>([...SCOPES, "offline_access", "openid", "profile", "email"]);
  return String(raw ?? "").split(/\s+/).filter((s) => s && !ok.has(s));
}
export const scopeString = (s: readonly string[]) => SCOPES.filter((x) => s.includes(x)).join(" ");

/** JSON 响应（OAuth 端点一律不缓存） */
export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Pragma: "no-cache", ...headers });
  res.end(JSON.stringify(body));
}
/** RFC 6749 §5.2 的错误响应 */
export function oauthError(res: ServerResponse, status: number, error: string, description?: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { error, ...(description ? { error_description: description } : {}) }, headers);
}

/** 公开端点的 CORS（元数据、注册、令牌、撤销：浏览器里的客户端（如 MCP Inspector）也要能调；不带 Cookie） */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "600",
};

/** 读请求体（限大小）；超出 → null */
export async function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
/** 表单或 JSON 请求体 → 键值（OAuth 规定表单；也收 JSON，兼容少数客户端） */
export function formOf(req: IncomingMessage, body: Buffer): Record<string, string> {
  const type = String(req.headers["content-type"] || "").toLowerCase();
  const text = body.toString("utf8");
  if (type.includes("application/json")) {
    try {
      const v = JSON.parse(text || "{}") as Record<string, unknown>;
      return Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => typeof x === "string" || typeof x === "number").map(([k, x]) => [k, String(x)]));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** 按键的计数窗口（进程内，多实例各算各的） */
export class Window {
  private readonly m: ExpiringMap<{ count: number; resetAt: number }>;
  constructor(
    private readonly limit: () => number,
    private readonly windowMs: number,
  ) {
    this.m = new ExpiringMap((v) => v.resetAt);
  }
  /** 计一次；超过上限返回 false（不计入） */
  take(key: string, now = Date.now()): boolean {
    const w = this.m.get(key);
    if (!w || w.resetAt <= now) {
      this.m.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    if (w.count >= this.limit()) return false;
    w.count++;
    return true;
  }
  /** 退回一次（例如运行没起来） */
  give(key: string): void {
    const w = this.m.get(key);
    if (w && w.count > 0) w.count--;
  }
  clear(): void {
    this.m.clear();
  }
}

/** 环境变量里的正整数，没配 / 不合法用缺省 */
export function envInt(name: string, dflt: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
}

/** 回环地址（RFC 8252 §7.3）：127.0.0.1 / [::1] / localhost */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "127.0.0.1" || h === "::1" || h === "localhost";
}
