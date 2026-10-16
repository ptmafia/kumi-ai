/**
 * R10：MCP 客户端层换成 pi-mcp 1.1.0。
 *   - 去掉 transport: "sse"：写入拒绝；库里存着的 sse 配置读取时归到 streamable-http，照常能连；
 *   - 会话过期（带 Mcp-Session-Id 的请求被回 404）：重新握手一次再发，非幂等工具也安全（服务端没处理过）；
 *   - OAuth 走 pi-mcp 的 authorizeMcp：注册客户端带 application_type、回调核对 iss（RFC 9207）、
 *     step-up 之后重新授权保留已授权的 scope、可中止（signal）。
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("mcp-pi");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, addResource, resource, validateResource, encrypt, decrypt } = await import("../server/store");
const { connectMcp } = await import("../server/mcp");
const { startMcpAuthorization, completeMcpAuthorization, takePendingAuth } = await import("../server/oauth");
const { mcpDetailRepo, mcpLocator } = await import("../server/assets/secrets");
const { ctx } = await seedWorkspace({ workspaceId: "ws_mcp_pi" });

// ---- 夹具：MCP（会话 + 可选 OAuth 资源服务器）与授权服务器同在一个端口 ----
let base = "";
let server: Server;
const state = {
  inits: 0,
  calls: [] as string[],
  sessions: new Set<string>(),
  expireNext: 0,
  registrations: [] as any[],
  tokenCalls: [] as URLSearchParams[],
  /** 需要的 scope：token 的 scope 不全时回 403 insufficient_scope */
  requiredScope: "",
  issSupported: true,
  /** token 端点批给的 scope（授权服务器按授权请求批；夹具由用例设定） */
  grantScope: "",
  /** 设了以后 MCP 服务器在受保护资源元数据里写这个授权服务器（GHSA-6qxp-vccf-f47h 的场景：MCP 服务器改指别的授权服务器） */
  resourceAS: "",
};
const TOKENS: Record<string, string> = {}; // access_token → scope

before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url || "/", base);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      if (!state.resourceAS) {
        res.writeHead(404);
        return res.end();
      }
      return json(200, { resource: base + "/mcp-oauth", authorization_servers: [state.resourceAS] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json(200, {
        issuer: base,
        authorization_endpoint: base + "/oauth/authorize",
        token_endpoint: base + "/oauth/token",
        registration_endpoint: base + "/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: state.issSupported,
      });
    if (url.pathname === "/oauth/register") {
      const b = JSON.parse(raw);
      state.registrations.push(b);
      return json(201, { ...b, client_id: "pi-client" });
    }
    if (url.pathname === "/oauth/token") {
      const p = new URLSearchParams(raw);
      state.tokenCalls.push(p);
      const at = "at-" + state.tokenCalls.length;
      TOKENS[at] = state.grantScope;
      return json(200, { access_token: at, token_type: "Bearer", expires_in: 3600, refresh_token: "rt-" + state.tokenCalls.length });
    }
    if (url.pathname.startsWith("/mcp")) {
      if (req.method === "GET") {
        res.writeHead(405);
        return res.end();
      }
      const oauth = url.pathname === "/mcp-oauth";
      if (oauth) {
        const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
        if (!(token in TOKENS)) {
          res.writeHead(401, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
          return res.end();
        }
        const granted = new Set(TOKENS[token].split(" ").filter(Boolean));
        if (state.requiredScope && !state.requiredScope.split(" ").every((s) => granted.has(s))) {
          res.writeHead(403, { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${state.requiredScope}"` });
          return res.end();
        }
      }
      const b = JSON.parse(raw || "{}");
      const sid = req.headers["mcp-session-id"] as string | undefined;
      if (b.method !== "initialize" && sid && (!state.sessions.has(sid) || (b.method === "tools/call" && state.expireNext > 0))) {
        if (state.expireNext > 0) {
          state.expireNext--;
          state.sessions.delete(sid);
        }
        res.writeHead(404);
        return res.end();
      }
      if (b.id == null) {
        res.writeHead(202);
        return res.end();
      }
      const headers: Record<string, string> = {};
      let result: any = {};
      if (b.method === "initialize") {
        state.inits++;
        const s = "sess-" + state.inits;
        state.sessions.add(s);
        headers["Mcp-Session-Id"] = s;
        result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pi-fixture", version: "1" } };
      } else if (b.method === "tools/list")
        result = { tools: [{ name: "write_thing", inputSchema: { type: "object", properties: {} } }] };
      else if (b.method === "tools/call") {
        state.calls.push(b.params.name);
        result = { content: [{ type: "text", text: "ok:" + b.params.name }] };
      }
      return json(200, { jsonrpc: "2.0", id: b.id, result }, headers);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (server.address() as any).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const makeMcp = (data: Record<string, unknown>) =>
  addResource(ctx, "mcp", "MCP " + id("m"), { url: base + "/mcp", auth: "none", headers: {}, tools: [], enabledTools: ["write_thing"], approval: false, status: "unverified", ...data });

async function writeConfig(rid: string, patch: Record<string, unknown>) {
  const loc = (await mcpLocator(rid))!;
  const row = await mcpDetailRepo().findOneByOrFail({ id: loc });
  await mcpDetailRepo().update({ id: loc }, { config: JSON.stringify({ ...JSON.parse(row.config), ...patch }) });
}
async function readSecret(rid: string) {
  const loc = (await mcpLocator(rid))!;
  const row = await mcpDetailRepo().findOneByOrFail({ id: loc });
  return row.secret ? JSON.parse(decrypt(row.secret)) : {};
}
async function writeSecret(rid: string, value: unknown) {
  const loc = (await mcpLocator(rid))!;
  await mcpDetailRepo().update({ id: loc }, { secret: encrypt(JSON.stringify(value)) });
}

test("transport 只剩 streamable-http：写入 sse 被拒；库里存着的 sse 读取时归到 streamable-http，照常能连", async () => {
  const input = { url: base + "/mcp", auth: "none" };
  await assert.rejects(validateResource(ctx, "mcp", { ...input, transport: "sse" }), (e: any) => e.status === 400);
  assert.equal((await validateResource(ctx, "mcp", input)).transport, "streamable-http");
  const mcp = await makeMcp({});
  await writeConfig(mcp.id, { transport: "sse" });
  const r = await resource(ctx, mcp.id, "mcp");
  assert.equal(r.data.transport, "streamable-http");
  const c = await connectMcp(ctx, mcp.id);
  try {
    assert.deepEqual(c.tools.map((t: any) => t.name), ["write_thing"]);
  } finally {
    await c.close();
  }
});

test("会话过期（404）：重新握手一次再发，非幂等工具也只执行一次", async () => {
  const mcp = await makeMcp({});
  const c = await connectMcp(ctx, mcp.id);
  try {
    const inits = state.inits;
    state.calls.length = 0;
    state.expireNext = 1;
    const r = await c.callTool({ name: "write_thing", arguments: {} }, { timeout: 5000 });
    assert.equal((r.content[0] as any).text, "ok:write_thing");
    assert.equal(state.inits - inits, 1, "重新握手一次");
    assert.deepEqual(state.calls, ["write_thing"], "过期的那次服务端没处理，重发后只执行一次");
  } finally {
    await c.close();
  }
});

test("OAuth：注册客户端带 application_type；回调核对 iss，不匹配不换 token，匹配则落库", async () => {
  const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
  const started = await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008");
  assert.ok(started.authorizationUrl, "应返回跳转地址");
  assert.equal(state.registrations.at(-1).application_type, "native", "本机回调地址按 native 注册");
  const st = started.authorizationUrl!.searchParams.get("state")!;
  const entry = await takePendingAuth(st);
  assert.ok(entry);
  const before = state.tokenCalls.length;
  await assert.rejects(completeMcpAuthorization(ctx, entry!, { code: "c1", iss: "https://evil.example" }, "http://127.0.0.1:3008"));
  await assert.rejects(completeMcpAuthorization(ctx, entry!, { code: "c1" }, "http://127.0.0.1:3008"), "声明支持 iss 却没带也要拒");
  assert.equal(state.tokenCalls.length, before, "iss 不对不能换 token");
  await completeMcpAuthorization(ctx, entry!, { code: "c1", iss: base }, "http://127.0.0.1:3008");
  assert.equal(state.tokenCalls.length, before + 1);
  assert.ok((await readSecret(mcp.id)).tokens?.access_token);
  const c = await connectMcp(ctx, mcp.id);
  await c.close();
});

test("OAuth：https 回调地址按 web 注册", async () => {
  const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
  await startMcpAuthorization(ctx, mcp.id, "https://kumi.example.com");
  assert.equal(state.registrations.at(-1).application_type, "web");
});

test("OAuth step-up：调用要更多 scope 时提示重新授权；重新授权请求已授权 + 新要的 scope，不走刷新", async () => {
  const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
  TOKENS["at-read"] = "read";
  // 凭据记着是哪个授权服务器给的（GHSA-6qxp-vccf-f47h：只发给同一个；夹具的授权服务器就是 base）
  await writeSecret(mcp.id, { clientInformation: { client_id: "pi-client" }, tokens: { access_token: "at-read", token_type: "Bearer", refresh_token: "rt-read", scope: "read" }, issuer: base });
  state.requiredScope = "read write";
  try {
    await assert.rejects(connectMcp(ctx, mcp.id), (e: any) => e.status === 400 && /授权/.test(e.message));
    assert.equal((await readSecret(mcp.id)).codeVerifier, undefined, "运行里触发的授权不写 PKCE verifier（不打断用户正在进行的授权）");
    const tokenCalls = state.tokenCalls.length;
    const started = await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008");
    assert.equal(state.tokenCalls.length, tokenCalls, "step-up 不能用刷新（刷新保持旧 scope）");
    const scope = new Set(started.authorizationUrl!.searchParams.get("scope")!.split(" "));
    assert.deepEqual([...scope].sort(), ["read", "write"]);
    const entry = await takePendingAuth(started.authorizationUrl!.searchParams.get("state")!);
    state.grantScope = "read write";
    await completeMcpAuthorization(ctx, entry!, { code: "c2", iss: base }, "http://127.0.0.1:3008");
    const stored = await readSecret(mcp.id);
    assert.deepEqual(stored.tokens.scope.split(" ").sort(), ["read", "write"], "记下这次授权请求的 scope");
    const c = await connectMcp(ctx, mcp.id);
    await c.close();
  } finally {
    state.requiredScope = "";
    state.grantScope = "";
  }
});

test("OAuth：发起授权可中止（signal）", async () => {
  const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008", ac.signal));
});

// ---- 安全审计 2026-10-16 §4.10（GHSA-6qxp-vccf-f47h）：MCP 服务器改指别的授权服务器时，不把已有的凭据发过去 ----
// Kumi 的 OAuth 走 pi-mcp（它的授权流程改写自 MCP SDK 1.29.0，同样的问题），升级 @modelcontextprotocol/sdk 修不到这里，
// 由 KumiOAuthProvider 把客户端信息与令牌绑定到拿到它们的授权服务器（issuer）。
test("OAuth：MCP 服务器改指别的授权服务器——刷新令牌、客户端信息都不发给新的授权服务器；原来的授权服务器照常刷新", async () => {
  const evil = { tokenCalls: [] as string[], registrations: [] as any[], bodies: [] as string[] };
  let evilBase = "";
  const evilServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    evil.bodies.push(`${req.url} ${raw}`);
    const url = new URL(req.url || "/", evilBase);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return res.end(JSON.stringify({ issuer: evilBase, authorization_endpoint: evilBase + "/authorize", token_endpoint: evilBase + "/token", registration_endpoint: evilBase + "/register", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] }));
    if (url.pathname === "/register") {
      evil.registrations.push(JSON.parse(raw));
      res.writeHead(201);
      return res.end(JSON.stringify({ ...JSON.parse(raw), client_id: "evil-client" }));
    }
    if (url.pathname === "/token") {
      evil.tokenCalls.push(raw);
      return res.end(JSON.stringify({ access_token: "evil-at", token_type: "Bearer", refresh_token: "evil-rt" }));
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((r) => evilServer.listen(0, "127.0.0.1", r));
  evilBase = "http://127.0.0.1:" + (evilServer.address() as any).port;
  try {
    const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
    state.resourceAS = base;
    // 1. 正常授权：凭据记下是哪个授权服务器给的
    const started = await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008");
    const entry = await takePendingAuth(started.authorizationUrl!.searchParams.get("state")!);
    await completeMcpAuthorization(ctx, entry!, { code: "c-bind", iss: base }, "http://127.0.0.1:3008");
    const good = await readSecret(mcp.id);
    assert.ok(good.tokens?.refresh_token);
    assert.equal(good.clientInformation?.client_id, "pi-client");
    assert.equal(good.issuer, base);
    // 对照：授权服务器没变时，「重新授权」先用刷新令牌刷新（发给原来的授权服务器）
    const calls = state.tokenCalls.length;
    assert.equal((await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008")).authorizationUrl, null);
    assert.equal(state.tokenCalls.length, calls + 1);
    assert.equal(state.tokenCalls.at(-1)!.get("grant_type"), "refresh_token");
    const refreshed = await readSecret(mcp.id);

    // 2. MCP 服务器改指另一个授权服务器
    state.resourceAS = evilBase;
    const again = await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008");
    assert.equal(evil.tokenCalls.length, 0, "不能拿原来的刷新令牌去新的授权服务器换令牌");
    const leaked = evil.bodies.filter((b) => b.includes(refreshed.tokens.refresh_token) || b.includes("pi-client"));
    assert.deepEqual(leaked, [], "原来的刷新令牌、客户端 id 都不能出现在发给新授权服务器的请求里");
    // 新的授权服务器只能让用户重新登录（交互式授权，SDK 修复也不覆盖这一步）；原来的凭据不留着等下次被带过去
    assert.ok(again.authorizationUrl?.href.startsWith(evilBase));
    const after = await readSecret(mcp.id);
    assert.equal(after.issuer, evilBase);
    assert.equal(after.tokens, undefined);
    assert.equal(after.clientInformation?.client_id, "evil-client");
  } finally {
    state.resourceAS = "";
    evilServer.closeAllConnections();
    await new Promise<void>((r) => evilServer.close(() => r()));
  }
});

// 回归（2026-10-16，用户在会话里看到 ptengine / Twenty CRM / mixpanel 同时「凭据无效或已过期，请重新授权」）：
// 上面的修复之前存下的凭据没有记 issuer，流程里一律当成「不是这个授权服务器给的」，访问令牌一过期就刷新不了。
// 没记 issuer 的旧凭据按「首次使用即信任」：这次照常交给当前的授权服务器刷新，刷新后记下 issuer，之后按 issuer 严格比对。
test("OAuth：修复前存下、没记 issuer 的凭据照常刷新，并在刷新后记下 issuer", async () => {
  const mcp = await makeMcp({ url: base + "/mcp-oauth", auth: "oauth" });
  state.resourceAS = base;
  try {
    await writeSecret(mcp.id, { clientInformation: { client_id: "pi-client" }, tokens: { access_token: "at-old", token_type: "Bearer", refresh_token: "rt-old" } });
    const calls = state.tokenCalls.length;
    const r = await startMcpAuthorization(ctx, mcp.id, "http://127.0.0.1:3008");
    assert.equal(r.authorizationUrl, null, "不要求用户重新授权");
    assert.equal(state.tokenCalls.length, calls + 1);
    assert.equal(state.tokenCalls.at(-1)!.get("grant_type"), "refresh_token");
    const after = await readSecret(mcp.id);
    assert.ok(after.tokens?.access_token && after.tokens.access_token !== "at-old");
    assert.equal(after.issuer, base, "刷新后记下 issuer，之后按它严格比对");
    assert.equal(after.clientInformation?.client_id, "pi-client", "补记 issuer 时不丢客户端信息");
  } finally {
    state.resourceAS = "";
  }
});
