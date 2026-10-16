/**
 * 官方 SDK 客户端（v2）自己走完整 OAuth（设计 §4.2；计划 T2.8 / T8.5 的「协议一致性：包括 OAuth」）：
 * 401 → 读受保护资源元数据 → 授权服务元数据 → 动态注册（application_type native、公开客户端）→ PKCE S256 + resource → 浏览器同意（这里用 HTTP 模拟 Cookie 登录的浏览器）
 * → 回调带 iss（SDK 校验）→ 换令牌 → 连接；两种协议版本都跑；令牌过期后 SDK 用刷新令牌续上（轮换）；授权被撤销后 401。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, updateRows, findRows } from "./helpers/db.ts";

await setupTestDb("mcp-sdk-oauth");
await import("../server/assets/hooks");
const { startMcpTestServer, loginCookie, consent } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const ws = "ws_sdk_oauth";
await seedWorkspace({ workspaceId: ws, userId: "u_sdk", name: "SDK OAuth" });
const COOKIE = await loginCookie("u_sdk");
const { Client, StreamableHTTPClientTransport, UnauthorizedError } = await import("@modelcontextprotocol/client");

/** 内存里的 OAuthClientProvider：redirectToAuthorization 时用登录 Cookie 走同意页，记下回调地址 */
function provider() {
  const store: { client?: any; tokens?: any; verifier?: string; redirectedTo?: URL; callback?: URL } = {};
  const p = {
    store,
    get redirectUrl() {
      return "http://127.0.0.1:8765/callback";
    },
    get clientMetadata() {
      return { client_name: "SDK Conformance", redirect_uris: ["http://127.0.0.1:8765/callback"], application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    clientInformation: () => store.client,
    saveClientInformation: (c: unknown) => void (store.client = c),
    tokens: () => store.tokens,
    saveTokens: (t: unknown) => void (store.tokens = t),
    saveCodeVerifier: (v: string) => void (store.verifier = v),
    codeVerifier: () => store.verifier!,
    redirectToAuthorization: async (url: URL) => {
      store.redirectedTo = url;
      const c = await consent(url.toString(), COOKIE, { workspaceId: ws, scopes: ["kumi:read"] });
      store.callback = new URL(c.redirect);
    },
  };
  return p;
}

async function connect(mode: "auto" | "legacy") {
  const prov = provider();
  const mk = () => {
    const c = new Client({ name: "sdk-conformance", version: "1.0.0" }, { capabilities: {}, ...(mode === "auto" ? { versionNegotiation: { mode: "auto" } } : {}) } as never);
    const t = new StreamableHTTPClientTransport(new URL(base + "/mcp"), { authProvider: prov } as never);
    return { c, t };
  };
  let { c, t } = mk();
  try {
    await c.connect(t as never);
  } catch (e) {
    assert.ok(e instanceof UnauthorizedError, String(e));
    assert.ok(prov.store.callback, "走了同意页");
    assert.equal(prov.store.callback!.searchParams.get("iss"), base);
    await (t as any).finishAuth(prov.store.callback!.searchParams.get("code"), prov.store.callback!.searchParams.get("iss"));
    ({ c, t } = mk());
    await c.connect(t as never);
  }
  return { c, prov };
}

test("官方 SDK 自己走 OAuth（发现、动态注册、PKCE、resource、iss）后连接，两种协议版本", async () => {
  for (const mode of ["auto", "legacy"] as const) {
    const { c, prov } = await connect(mode);
    assert.equal(prov.store.redirectedTo!.searchParams.get("code_challenge_method"), "S256");
    assert.equal(prov.store.redirectedTo!.searchParams.get("resource"), base + "/mcp");
    assert.match(prov.store.client.client_id, /^kc_/);
    assert.match(prov.store.tokens.access_token, /^kat_/);
    const tools = await c.listTools();
    assert.ok(tools.tools.some((x: { name: string }) => x.name === "kumi_guide"));
    assert.ok(!tools.tools.some((x: { name: string }) => x.name === "ask_kumi"), "只授权了只读");
    const g: any = await c.callTool({ name: "kumi_guide", arguments: {} });
    assert.match(g.structuredContent.markdown, /kumi-basics/);
    await c.close();
  }
});

test("访问令牌过期：SDK 用刷新令牌续上（服务端轮换）；授权被撤销后连不上", async () => {
  const { c, prov } = await connect("auto");
  await c.close();
  const oldRefresh = prov.store.tokens.refresh_token;
  // 让访问令牌过期
  await updateRows("oauth_tokens", { kind: "access" }, { expiresAt: Date.now() - 1 });
  const c2 = new Client({ name: "sdk-conformance", version: "1.0.0" }, { capabilities: {}, versionNegotiation: { mode: "auto" } } as never);
  await c2.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp"), { authProvider: prov } as never) as never);
  assert.notEqual(prov.store.tokens.refresh_token, oldRefresh, "刷新令牌轮换了");
  assert.ok((await c2.listTools()).tools.length > 0);
  await c2.close();
  // 撤销整个 grant
  const g = (await findRows("oauth_grants", { userId: "u_sdk", clientId: prov.store.client.client_id }))[0];
  const del = await fetch(`${base}/api/oauth/grants/${g.id}`, { method: "DELETE", headers: { cookie: COOKIE, origin: base, "x-workspace-id": ws } });
  assert.equal(del.status, 200);
  const r = await fetch(base + "/mcp", { method: "POST", headers: { authorization: `Bearer ${prov.store.tokens.access_token}`, "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 401);
});
