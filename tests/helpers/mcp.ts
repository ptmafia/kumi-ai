/**
 * Kumi 作为 MCP 服务端的测试夹具：起一个和生产同样分流的 HTTP 服务（授权服务 → /mcp → /api），用浏览器的方式（Cookie + 同意页接口）
 * 走完 OAuth，拿到令牌；用官方 SDK（v2 client）连 /mcp。调用前先 setupTestDb（这里只在函数里惰性导入服务端模块）。
 */
import { createServer, type Server } from "node:http";
import { createHash, randomBytes } from "node:crypto";

export type McpTestServer = { base: string; close: () => Promise<void> };

/** 起服务：与 server/index.ts 同样的顺序（授权服务、/mcp、同意页 / 确认页的防嵌入头、/api）；KUMI_PUBLIC_URL 指向它 */
export async function startMcpTestServer(): Promise<McpTestServer> {
  const { handleOAuthServer } = await import("../../server/oauth-server/http.ts");
  const { handleMcp, isMcpPath } = await import("../../server/mcp-server/http.ts");
  const { handleApi } = await import("../../server/api.ts");
  const app: Server = createServer((req, res) => {
    void (async () => {
      if (await handleOAuthServer(req, res)) return;
      if (isMcpPath(req.url)) return handleMcp(req, res);
      if (req.url?.startsWith("/api/")) return handleApi(req, res);
      res.writeHead(404).end();
    })().catch((e) => {
      console.error(e);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (app.address() as { port: number }).port;
  process.env.KUMI_PUBLIC_URL = base;
  return {
    base,
    close: async () => {
      app.closeAllConnections();
      await new Promise((r) => app.close(r));
    },
  };
}

/** 一个登录 Cookie（直接写 auth_sessions） */
export async function loginCookie(userId: string): Promise<string> {
  const { insertRow } = await import("./db.ts");
  const { sha } = await import("../../server/store.ts");
  const raw = "tok_" + userId + "_" + randomBytes(6).toString("hex");
  await insertRow("auth_sessions", { token: sha(raw), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${raw}`;
}

export const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

/** DCR 注册一个客户端 */
export async function registerClient(base: string, body: Record<string, unknown> = {}): Promise<{ status: number; json: any }> {
  const r = await fetch(base + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Client", redirect_uris: ["http://127.0.0.1:9999/callback"], application_type: "native", token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...body }) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

/** 浏览器那一侧：打开授权地址 → 同意页（Cookie）→ 允许 / 拒绝 → 回跳地址 */
export async function consent(authorizeUrl: string, cookie: string, o: { approve?: boolean; workspaceId: string; scopes?: string[] }): Promise<{ redirect: string; status: number; body: any }> {
  const r = await fetch(authorizeUrl, { redirect: "manual" });
  const loc = r.headers.get("location") ?? "";
  const setCookie = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";
  if (r.status !== 302 || !loc.startsWith("/oauth/consent?req=")) return { redirect: loc, status: r.status, body: await r.text() };
  const base = new URL(authorizeUrl).origin;
  const req = new URL(loc, base).searchParams.get("req")!;
  const headers = { cookie: `${cookie}; ${setCookie}`, origin: base, "content-type": "application/json" };
  const view = await fetch(`${base}/api/oauth/requests/${req}`, { headers });
  if (view.status !== 200) return { redirect: "", status: view.status, body: await view.json().catch(() => null) };
  const d = await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers, body: JSON.stringify({ approve: o.approve !== false, workspaceId: o.workspaceId, scopes: o.scopes ?? ["kumi:read", "kumi:run", "kumi:write"] }) });
  const body = await d.json().catch(() => null);
  return { redirect: body?.redirect ?? "", status: d.status, body };
}

/** 整套授权码流程（DCR + PKCE + 同意 + 换令牌） */
export async function authorizeAndToken(base: string, cookie: string, o: { workspaceId: string; scopes?: string[]; clientId?: string; redirectUri?: string }): Promise<{ access_token: string; refresh_token: string; scope: string; clientId: string }> {
  const redirectUri = o.redirectUri ?? "http://127.0.0.1:9999/callback";
  const clientId = o.clientId ?? (await registerClient(base, { redirect_uris: [redirectUri] })).json.client_id;
  const { verifier, challenge } = pkce();
  const u = new URL(base + "/oauth/authorize");
  u.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state: "st1", scope: (o.scopes ?? ["kumi:read", "kumi:run", "kumi:write"]).join(" "), resource: base + "/mcp" }).toString();
  const c = await consent(u.toString(), cookie, { workspaceId: o.workspaceId, ...(o.scopes ? { scopes: o.scopes } : {}) });
  const code = new URL(c.redirect).searchParams.get("code");
  if (!code) throw new Error("没有拿到授权码：" + JSON.stringify(c));
  const t = await fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: base + "/mcp" }) });
  const json = await t.json();
  if (t.status !== 200) throw new Error("换令牌失败：" + JSON.stringify(json));
  return { ...json, clientId };
}

/** 官方 SDK（v2）客户端，带令牌；mode：auto = 先 server/discover（2026-07-28），legacy = 2025 握手 */
export async function sdkClient(base: string, token: string, o: { mode?: "auto" | "legacy"; name?: string; capabilities?: Record<string, unknown>; onElicit?: (p: any) => any } = {}) {
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const client = new Client({ name: o.name ?? "kumi-test-client", version: "1.0.0" }, { capabilities: (o.capabilities ?? {}) as never, ...(o.mode === "legacy" ? {} : { versionNegotiation: { mode: "auto" } }) } as never);
  if (o.onElicit) client.setRequestHandler("elicitation/create", async (r: any) => o.onElicit!(r.params));
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${token}` } } } as never);
  await client.connect(transport as never);
  return client;
}

/** 直接发一条 2026-07-28 的 JSON-RPC 请求（协议细节测试用） */
export async function rawModern(base: string, token: string, method: string, params: Record<string, unknown> = {}, o: { headers?: Record<string, string>; clientCaps?: Record<string, unknown>; clientName?: string; id?: number } = {}) {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: o.clientName ?? "raw", version: "1" }, "io.modelcontextprotocol/clientCapabilities": o.clientCaps ?? {} };
  const body = { jsonrpc: "2.0", id: o.id ?? 1, method, params: { ...params, _meta: { ...((params._meta as object) ?? {}), ...meta } } };
  const r = await fetch(base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(method === "tools/call" ? { "mcp-name": String(params.name) } : method === "resources/read" ? { "mcp-name": String(params.uri) } : method === "prompts/get" ? { "mcp-name": String(params.name) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(o.headers ?? {}) },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // SSE：取最后一个 data 里的响应
    const datas = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
    json = datas.reverse().find((d) => "result" in d || "error" in d) ?? null;
    (json ?? {}).__events = datas.reverse();
  }
  return { status: r.status, headers: r.headers, json, text };
}
