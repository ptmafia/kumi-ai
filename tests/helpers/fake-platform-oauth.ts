/**
 * 托管授权测试用的假平台授权（ho，docs/superpowers/specs/2026-10-27-ho-design.md）：绝不打真实平台。
 * - 假 Google 授权服务（本地 http）：令牌端点 /token 认 Kumi 的 Client ID + Secret、核对 redirect_uri 与 PKCE，发 access / refresh token
 *   （发出的 access token 登记进假广告平台的 accept，Google Ads / GA4 接口就认它）；refresh token 可以被「撤销」（invalid_grant）。
 *   「用户在 Google 同意页点允许」= approveGoogle(授权地址)：读出 client_id / redirect_uri / state / PKCE challenge，发一个授权码，返回回调地址。
 * - Shopify「安装页点安装」= approveShopify(授权地址, secret)：在假广告平台的托管 Shopify 应用里登记授权码，按 Shopify 的算法给回调参数签 HMAC。
 * - rewriteOfficial：把官方地址（oauth2.googleapis.com、googleads.googleapis.com、analyticsdata.googleapis.com、<店>.myshopify.com）
 *   改发到这两个假服务（server/network.ts 的 _setUrlRewriteForTests）。
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { FakePlatforms } from "./fake-ad-platforms.ts";

export const HOSTED_ENV = {
  KUMI_GOOGLE_CLIENT_ID: "kumi-google-client.apps.googleusercontent.com",
  KUMI_GOOGLE_CLIENT_SECRET: "GOCSPX-kumi-hosted-secret-zz",
  KUMI_SHOPIFY_CLIENT_ID: "kumi-shopify-client",
  KUMI_SHOPIFY_CLIENT_SECRET: "shpss_kumi-hosted-secret-zz",
};

type GoogleCode = { challenge: string; redirectUri: string; clientId: string; scope: string };
export type FakeGoogleOAuth = {
  url: string;
  /** 令牌端点收到的每次请求（表单） */
  calls: URLSearchParams[];
  /** 被「撤销」的 refresh token（用户在 Google 账号里移除了 Kumi） */
  revoked: Set<string>;
  /** 换令牌时回的 scope（不给 = 请求的那个；模拟用户在同意页没勾） */
  grantedScope?: string;
  /** 令牌端点一律回这个状态（模拟 Google 出错） */
  failWith?: number;
  approveGoogle(authorizeUrl: string): string;
  close(): Promise<void>;
};

const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });

export async function startFakeGoogleOAuth(platforms: FakePlatforms): Promise<FakeGoogleOAuth> {
  const codes = new Map<string, GoogleCode>();
  const refreshScope = new Map<string, string>();
  let n = 0;
  const accept = (t: string) => {
    for (const p of ["google_ads", "ga4"] as const) (platforms.accept[p] ??= new Set()).add(t);
  };
  const state: Omit<FakeGoogleOAuth, "url" | "close" | "approveGoogle"> = { calls: [], revoked: new Set() };
  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const body = await readBody(req);
    const send = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.pathname !== "/token" || req.method !== "POST") return send(404, { error: "not_found" });
    const form = new URLSearchParams(body);
    state.calls.push(form);
    if ((state as FakeGoogleOAuth).failWith) return send((state as FakeGoogleOAuth).failWith!, { error: "server_error", echo: form.get("client_secret") });
    if (form.get("client_id") !== HOSTED_ENV.KUMI_GOOGLE_CLIENT_ID || form.get("client_secret") !== HOSTED_ENV.KUMI_GOOGLE_CLIENT_SECRET)
      return send(401, { error: "invalid_client", error_description: `client ${form.get("client_secret")}` });
    const issue = (scope: string, refresh?: string) => {
      const k = ++n;
      const access = `ya29.hosted-${k}-zz`;
      accept(access);
      const rt = refresh ?? `1//hosted-refresh-${k}-zz`;
      refreshScope.set(rt, scope);
      return send(200, { access_token: access, expires_in: 3599, scope, token_type: "Bearer", ...(refresh ? {} : { refresh_token: rt }) });
    };
    if (form.get("grant_type") === "authorization_code") {
      const c = codes.get(form.get("code") ?? "");
      if (!c) return send(400, { error: "invalid_grant" });
      codes.delete(form.get("code")!);
      if (c.redirectUri !== form.get("redirect_uri")) return send(400, { error: "redirect_uri_mismatch" });
      if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return send(400, { error: "invalid_grant", error_description: "pkce" });
      return issue((state as FakeGoogleOAuth).grantedScope ?? c.scope);
    }
    if (form.get("grant_type") === "refresh_token") {
      const rt = form.get("refresh_token") ?? "";
      if (!refreshScope.has(rt) || state.revoked.has(rt)) return send(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
      return issue(refreshScope.get(rt)!, rt);
    }
    return send(400, { error: "unsupported_grant_type" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const fake = state as FakeGoogleOAuth;
  fake.url = url;
  fake.approveGoogle = (authorizeUrl: string) => {
    const a = new URL(authorizeUrl);
    if (a.origin + a.pathname !== "https://accounts.google.com/o/oauth2/v2/auth") throw new Error(`不是 Google 的授权地址：${authorizeUrl}`);
    if (a.searchParams.get("code_challenge_method") !== "S256") throw new Error("缺 PKCE");
    const code = `4/hosted-code-${randomBytes(6).toString("hex")}`;
    codes.set(code, { challenge: a.searchParams.get("code_challenge")!, redirectUri: a.searchParams.get("redirect_uri")!, clientId: a.searchParams.get("client_id")!, scope: a.searchParams.get("scope")! });
    const cb = new URL(a.searchParams.get("redirect_uri")!);
    cb.searchParams.set("code", code);
    cb.searchParams.set("state", a.searchParams.get("state")!);
    cb.searchParams.set("scope", a.searchParams.get("scope")!);
    return cb.toString();
  };
  fake.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return fake;
}

/** Shopify 回调 / App URL 参数的 HMAC：去掉 hmac（与 signature），其余按键排序 k=v 用 & 连起来，HMAC-SHA256 十六进制 */
export function shopifyQueryHmac(params: Record<string, string>, secret: string): string {
  const msg = Object.keys(params)
    .filter((k) => k !== "hmac" && k !== "signature")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHmac("sha256", secret).update(msg).digest("hex");
}

/** 「商家在 Shopify 安装页点了安装」：登记授权码，返回签好的回调地址（tamper 可以改参数再签 / 不签） */
export function approveShopify(platforms: FakePlatforms, authorizeUrl: string, o: { secret?: string; shop?: string; timestamp?: number; tamper?: (p: Record<string, string>) => void } = {}): string {
  const a = new URL(authorizeUrl);
  const shop = o.shop ?? a.hostname;
  const code = `shopify-code-${randomBytes(6).toString("hex")}`;
  platforms.shopify.hosted!.codes.add(code);
  const p: Record<string, string> = { code, host: Buffer.from(`admin.shopify.com/store/${shop.split(".")[0]}`).toString("base64url"), shop, state: a.searchParams.get("state")!, timestamp: String(o.timestamp ?? Math.floor(Date.now() / 1000)) };
  p.hmac = shopifyQueryHmac(p, o.secret ?? HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET);
  o.tamper?.(p);
  const cb = new URL(a.searchParams.get("redirect_uri")!);
  for (const [k, v] of Object.entries(p)) cb.searchParams.set(k, v);
  return cb.toString();
}

/** Shopify webhook 的签名：base64(HMAC-SHA256(secret, 原始请求体)) */
export const shopifyBodyHmac = (body: string, secret = HOSTED_ENV.KUMI_SHOPIFY_CLIENT_SECRET) => createHmac("sha256", secret).update(body, "utf8").digest("base64");

/** 官方地址 → 假服务（_setUrlRewriteForTests 用）：Google 令牌端点、Google Ads、GA4、任何一家 <店>.myshopify.com */
export function rewriteOfficial(google: FakeGoogleOAuth, platforms: FakePlatforms) {
  return (raw: string): string => {
    const u = new URL(raw);
    const rest = u.pathname + u.search;
    if (u.origin === "https://oauth2.googleapis.com") return google.url + rest;
    if (u.origin === "https://googleads.googleapis.com") return platforms.url + "/google" + rest;
    if (u.origin === "https://analyticsdata.googleapis.com") return platforms.url + "/ga4" + rest;
    if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(u.hostname) && u.protocol === "https:") return platforms.url + "/shopify" + rest;
    return raw;
  };
}
