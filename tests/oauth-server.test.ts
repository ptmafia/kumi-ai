/**
 * Kumi 作为 MCP 服务端的授权服务（设计 §4；计划 T1.2–T1.6、T1.8、T1.9）：
 * 元数据（RFC 9728 / 8414 / OIDC 兼容）；DCR（缺 application_type 400、只收公开客户端、回调规则、按 IP 限流）；CIMD（client_id 与地址一致、
 * 内网拒绝、文档过大拒绝）；授权（缺 PKCE / plain / resource 不对 / redirect_uri 不匹配；不可信回调不跳转；同意请求一次性、绑定浏览器；
 * 查看者勾不了运行 / 写；取消回 access_denied + iss）；令牌（授权码 60 秒一次性、重放撤销 grant；verifier 错拒绝；刷新轮换、旧刷新令牌重放撤销 grant；
 * 撤销；只存哈希；再次授权更新同一 grant、旧令牌作废）；令牌 → 上下文（角色取 min、移出 401、降级只读、关掉外部连接 401、apiKeyId / agentScope）；
 * 已连接的应用（只看自己的、所有者看全员、断开即时生效、审计带 by）；审计动作名与字段不含令牌原文。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("oauth-server");
await import("../server/assets/hooks");
const { startMcpTestServer, loginCookie, registerClient, consent, authorizeAndToken, pkce } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const { addMember } = await import("./helpers/apps.ts");
const { contextForMcpToken } = await import("../server/oauth-server/grants.ts");
const { _resetRegisterLimitForTests, _setCimdFetcherForTests } = await import("../server/oauth-server/clients.ts");
const { _resetTokenLimitForTests } = await import("../server/oauth-server/token.ts");
const { sha } = await import("../server/store.ts");

const ws = "ws_oauth";
await seedWorkspace({ workspaceId: ws, userId: "u_oa_owner", name: "OAuth WS" });
await addMember(ws, "u_oa_mem", "member");
await addMember(ws, "u_oa_view", "viewer");
const OWNER = await loginCookie("u_oa_owner");
const MEMBER = await loginCookie("u_oa_mem");
const VIEWER = await loginCookie("u_oa_view");

const tokenReq = (body: Record<string, string>) => fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const { rawModern } = await import("./helpers/mcp.ts");
/** 2026-07-28 的 server/discover：令牌有效 200，无效 401 */
const mcpPost = async (token: string) => {
  const r = await rawModern(base, token, "server/discover");
  return { status: r.status, headers: r.headers };
};

test("元数据：两个受保护资源元数据地址、RFC 8414 与 openid-configuration 内容一致；issuer = KUMI_PUBLIC_URL；只收 S256；CIMD、iss、scopes", async () => {
  for (const p of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.resource, base + "/mcp");
    assert.deepEqual(j.authorization_servers, [base]);
    assert.deepEqual(j.bearer_methods_supported, ["header"]);
    assert.deepEqual(j.scopes_supported, ["kumi:read", "kumi:run", "kumi:write"]);
  }
  const as = await (await fetch(base + "/.well-known/oauth-authorization-server")).json();
  const oidc = await (await fetch(base + "/.well-known/openid-configuration")).json();
  assert.deepEqual(oidc, as);
  assert.equal(as.issuer, base);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(as.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none"]);
  assert.equal(as.registration_endpoint, base + "/oauth/register");
  assert.equal(as.revocation_endpoint, base + "/oauth/revoke");
  // 生产没配 KUMI_PUBLIC_URL：MCP 不开放（503 + 人话）
  const saved = { url: process.env.KUMI_PUBLIC_URL, env: process.env.NODE_ENV };
  delete process.env.KUMI_PUBLIC_URL;
  process.env.NODE_ENV = "production";
  try {
    const r = await fetch(base + "/.well-known/oauth-authorization-server");
    assert.equal(r.status, 503);
    assert.match((await r.json()).error_description, /KUMI_PUBLIC_URL/);
    assert.equal((await fetch(base + "/mcp", { method: "POST" })).status, 503);
  } finally {
    process.env.KUMI_PUBLIC_URL = saved.url;
    if (saved.env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.env;
  }
});

test("/mcp 没令牌：401 + WWW-Authenticate（resource_metadata、scope）；令牌不对：invalid_token", async () => {
  const r = await fetch(base + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 401);
  const w = r.headers.get("www-authenticate") ?? "";
  assert.match(w, /^Bearer /);
  assert.ok(w.includes(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`));
  assert.ok(w.includes('scope="kumi:read kumi:run kumi:write"'), "要全部 scope（同意页按角色收紧，写操作每次另要确认）");
  const bad = await mcpPost("kat_nope");
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
  // 令牌放 URL 不认
  assert.equal((await fetch(base + "/mcp?access_token=kat_x", { method: "POST" })).status, 401);
});

test("DCR：缺 application_type 400；只收 none；web 只收 https（回环 http 例外）；native 收回环任意端口与自定义 scheme；拒 javascript / data / file；按 IP 限流", async () => {
  await _resetRegisterLimitForTests();
  const ok = await registerClient(base);
  assert.equal(ok.status, 201);
  assert.match(ok.json.client_id, /^kc_/);
  assert.equal(ok.json.token_endpoint_auth_method, "none");
  assert.ok(!("client_secret" in ok.json));
  assert.equal((await registerClient(base, { application_type: undefined })).json.error, "invalid_client_metadata");
  assert.equal((await registerClient(base, { application_type: undefined })).status, 400);
  assert.equal((await registerClient(base, { token_endpoint_auth_method: "client_secret_basic" })).status, 400);
  assert.equal((await registerClient(base, { application_type: "web", redirect_uris: ["http://example.com/cb"] })).json.error, "invalid_redirect_uri");
  assert.equal((await registerClient(base, { application_type: "web", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] })).status, 201);
  assert.equal((await registerClient(base, { application_type: "web", redirect_uris: ["cursor://anysphere/cb"] })).status, 400, "自定义 scheme 只给 native");
  assert.equal((await registerClient(base, { application_type: "native", redirect_uris: ["cursor://anysphere.cursor-retrieval/oauth/callback"] })).status, 201);
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "https://x.example.com/cb#frag"]) assert.equal((await registerClient(base, { redirect_uris: [bad] })).status, 400, bad);
  await _resetRegisterLimitForTests();
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await registerClient(base)).status;
  assert.equal(last, 429);
  await _resetRegisterLimitForTests();
});

test("CIMD：client_id 与地址不一致拒绝；内网地址拒绝；文档过大拒绝；合格的按名称 + 域名显示（已知域名为已验证）", async () => {
  const url = "https://chatgpt.com/oauth/codex/client.json";
  const docs = new Map<string, { status: number; body: string }>();
  _setCimdFetcherForTests(async (u) => {
    const d = docs.get(u);
    if (!d) throw new Error("not found");
    return { status: d.status, body: d.body, cacheControl: "max-age=600" };
  });
  try {
    const auth = (cid: string, redirect = "http://127.0.0.1:1455/auth/callback") => {
      const { challenge } = pkce();
      return `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", resource: base + "/mcp", state: "s" });
    };
    docs.set(url, { status: 200, body: JSON.stringify({ client_id: "https://evil.example/client.json", client_name: "Codex", redirect_uris: ["http://127.0.0.1/auth/callback"] }) });
    let r = await fetch(auth(url), { redirect: "manual" });
    assert.equal(r.status, 400, "client_id 不一致：本页报错、不跳转");
    assert.equal(r.headers.get("location"), null);
    docs.set(url, { status: 200, body: "x".repeat(70 * 1024) });
    assert.equal((await fetch(auth(url), { redirect: "manual" })).status, 400, "文档过大");
    docs.set(url, { status: 200, body: JSON.stringify({ client_id: url, client_name: "Codex CLI", redirect_uris: ["http://127.0.0.1/auth/callback"] }) });
    r = await fetch(auth(url), { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.match(r.headers.get("location") ?? "", /^\/oauth\/consent\?req=/);
    const c = await consent(auth(url), OWNER, { workspaceId: ws, approve: false });
    assert.match(c.redirect, /error=access_denied/);
  } finally {
    _setCimdFetcherForTests(null);
  }
  // 真正的抓取：内网地址被 safeFetch 拒绝（不跟随、不访问）
  const { challenge } = pkce();
  const r = await fetch(`${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: "https://127.0.0.1/client.json", redirect_uri: "http://127.0.0.1/cb", code_challenge: challenge, code_challenge_method: "S256" }), { redirect: "manual" });
  assert.equal(r.status, 400);
});

test("授权请求：不可信 redirect 不跳转；缺 PKCE / plain / resource 不对 → 带 error + state + iss 跳回；同意请求绑定浏览器、一次性", async () => {
  await _resetRegisterLimitForTests();
  const cid = (await registerClient(base)).json.client_id;
  const { challenge } = pkce();
  const q = (over: Record<string, string | null>) => {
    const p: Record<string, string> = { response_type: "code", client_id: cid, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: base + "/mcp" };
    for (const [k, v] of Object.entries(over)) if (v === null) delete p[k];
    else p[k] = v;
    return `${base}/oauth/authorize?${new URLSearchParams(p)}`;
  };
  const bad = await fetch(q({ redirect_uri: "https://attacker.example/cb" }), { redirect: "manual" });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("location"), null);
  assert.equal(bad.headers.get("x-frame-options"), "DENY");
  // 回环地址按 RFC 8252 忽略端口
  assert.equal((await fetch(q({ redirect_uri: "http://127.0.0.1:5555/callback" }), { redirect: "manual" })).status, 302);
  for (const [over, err] of [
    [{ code_challenge: null }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge_method: null }, "invalid_request"],
    [{ resource: "https://other.example/mcp" }, "invalid_target"],
    [{ response_type: "token" }, "unsupported_response_type"],
  ] as const) {
    const r = await fetch(q(over as never), { redirect: "manual" });
    assert.equal(r.status, 302, JSON.stringify(over));
    const loc = new URL(r.headers.get("location")!);
    assert.equal(loc.searchParams.get("error"), err);
    assert.equal(loc.searchParams.get("state"), "xyz");
    assert.equal(loc.searchParams.get("iss"), base);
  }
  // 同意请求：换了浏览器（没有 kumi_oauth Cookie）410；用过一次后再提交 410
  const r = await fetch(q({}), { redirect: "manual" });
  const req = new URL(r.headers.get("location")!, base).searchParams.get("req")!;
  const browser = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")![1];
  assert.match(browser, /^kumi_oauth=/);
  const h = (cookie: string) => ({ cookie, origin: base, "content-type": "application/json" });
  assert.equal((await fetch(`${base}/api/oauth/requests/${req}`, { headers: h(OWNER) })).status, 410);
  const view = await (await fetch(`${base}/api/oauth/requests/${req}`, { headers: h(`${OWNER}; ${browser}`) })).json();
  assert.equal(view.client.name, "Test Client");
  assert.equal(view.client.redirectHost, "localhost");
  assert.equal(view.client.verified, false);
  assert.ok(view.workspaces.some((w: { id: string }) => w.id === ws));
  // 没登录：401（同意页先去登录）
  assert.equal((await fetch(`${base}/api/oauth/requests/${req}`, { headers: { cookie: browser } })).status, 401);
  // 跨站提交被拒（CSRF）
  assert.equal((await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers: { ...h(`${OWNER}; ${browser}`), origin: "https://evil.example" }, body: JSON.stringify({ approve: true, workspaceId: ws }) })).status, 403);
  const d1 = await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers: h(`${OWNER}; ${browser}`), body: JSON.stringify({ approve: false }) });
  const loc = new URL((await d1.json()).redirect);
  assert.equal(loc.searchParams.get("error"), "access_denied");
  assert.equal(loc.searchParams.get("iss"), base);
  assert.equal(loc.searchParams.get("state"), "xyz");
  assert.equal((await fetch(`${base}/api/oauth/requests/${req}/decision`, { method: "POST", headers: h(`${OWNER}; ${browser}`), body: JSON.stringify({ approve: true, workspaceId: ws }) })).status, 410);
});

test("令牌：授权码一次性（重放撤销 grant、审计 oauth.code.reuse）；verifier 错拒绝；刷新轮换、旧刷新令牌重放撤销 grant；只存哈希", async () => {
  await _resetTokenLimitForTests();
  await _resetRegisterLimitForTests();
  // verifier 错
  {
    const cid = (await registerClient(base)).json.client_id;
    const { challenge } = pkce();
    const u = `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: challenge, code_challenge_method: "S256", resource: base + "/mcp" });
    const c = await consent(u, OWNER, { workspaceId: ws });
    const code = new URL(c.redirect).searchParams.get("code")!;
    assert.equal(new URL(c.redirect).searchParams.get("iss"), base);
    const r = await tokenReq({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9999/callback", client_id: cid, code_verifier: pkce().verifier });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "invalid_grant");
  }
  // 正常换、重放
  const cid = (await registerClient(base)).json.client_id;
  const { verifier, challenge } = pkce();
  const u = `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: challenge, code_challenge_method: "S256", resource: base + "/mcp", scope: "kumi:read kumi:write" });
  const c = await consent(u, OWNER, { workspaceId: ws, scopes: ["kumi:read", "kumi:write"] });
  const code = new URL(c.redirect).searchParams.get("code")!;
  const body = { grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9999/callback", client_id: cid, code_verifier: verifier, resource: base + "/mcp" };
  const t1 = await tokenReq(body);
  assert.equal(t1.status, 200);
  assert.equal(t1.headers.get("cache-control"), "no-store");
  const tok = await t1.json();
  assert.match(tok.access_token, /^kat_/);
  assert.match(tok.refresh_token, /^krt_/);
  assert.equal(tok.token_type, "Bearer");
  assert.equal(tok.expires_in, 3600);
  assert.equal(tok.scope, "kumi:read kumi:write");
  // 库里只有哈希
  const rows = await findRows("oauth_tokens", {});
  assert.ok(rows.some((r: { hash: string }) => r.hash === sha(tok.access_token)));
  assert.ok(!JSON.stringify(rows).includes(tok.access_token));
  assert.equal((await mcpPost(tok.access_token)).status, 200);
  // 刷新：轮换；旧的再用 → 撤销整个 grant
  const r1 = await (await tokenReq({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: cid })).json();
  assert.match(r1.access_token, /^kat_/);
  assert.notEqual(r1.refresh_token, tok.refresh_token);
  const reuse = await tokenReq({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: cid });
  assert.equal(reuse.status, 400);
  assert.equal((await mcpPost(r1.access_token)).status, 401, "重放后整个 grant 撤销");
  const audits = await findRows("audit", { workspaceId: ws });
  assert.ok(audits.some((a: { action: string }) => a.action === "oauth.refresh.reuse"));
  assert.ok(audits.some((a: { action: string; detail: string }) => a.action === "oauth.grant.revoke" && JSON.parse(a.detail).by === "system"));
  assert.ok(!audits.some((a: { detail: string }) => a.detail.includes("kat_") || a.detail.includes("krt_")), "审计不含令牌原文");
  // 授权码重放：撤销 grant
  const again = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  void again;
  await _resetRegisterLimitForTests();
  const cid2 = (await registerClient(base)).json.client_id;
  const p2 = pkce();
  const c2 = await consent(`${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid2, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: p2.challenge, code_challenge_method: "S256" }), OWNER, { workspaceId: ws });
  const code2 = new URL(c2.redirect).searchParams.get("code")!;
  const b2 = { grant_type: "authorization_code", code: code2, redirect_uri: "http://127.0.0.1:9999/callback", client_id: cid2, code_verifier: p2.verifier };
  const ok2 = await (await tokenReq(b2)).json();
  assert.equal((await tokenReq(b2)).status, 400);
  assert.equal((await mcpPost(ok2.access_token)).status, 401);
  assert.ok((await findRows("audit", { workspaceId: ws, action: "oauth.code.reuse" })).length >= 1);
});

test("授权码 60 秒过期；redirect_uri 必须与授权请求一致；撤销（RFC 7009）：访问令牌只撤它，刷新令牌连带 grant；认不得的也 200", async () => {
  await _resetTokenLimitForTests();
  await _resetRegisterLimitForTests();
  const cid = (await registerClient(base)).json.client_id;
  const p = pkce();
  const c = await consent(`${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: p.challenge, code_challenge_method: "S256" }), OWNER, { workspaceId: ws });
  const code = new URL(c.redirect).searchParams.get("code")!;
  assert.equal((await tokenReq({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9998/other", client_id: cid, code_verifier: p.verifier })).status, 400);
  await updateRows("oauth_codes", { hash: sha(code) }, { expiresAt: Date.now() - 1 });
  assert.equal((await tokenReq({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9999/callback", client_id: cid, code_verifier: p.verifier })).status, 400);
  const t = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  const revoke = (token: string) => fetch(base + "/oauth/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, client_id: t.clientId }) });
  assert.equal((await revoke("kat_unknown")).status, 200);
  assert.equal((await revoke(t.access_token)).status, 200);
  assert.equal((await mcpPost(t.access_token)).status, 401);
  const r = await (await tokenReq({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.clientId })).json();
  assert.equal((await mcpPost(r.access_token)).status, 200);
  assert.equal((await revoke(r.refresh_token)).status, 200);
  assert.equal((await mcpPost(r.access_token)).status, 401, "撤销刷新令牌 → 整个 grant");
  const audits = await findRows("audit", { workspaceId: ws, action: "oauth.grant.revoke" });
  assert.ok(audits.some((a: { detail: string }) => JSON.parse(a.detail).by === "client"));
});

test("同一用户 + 客户端 + 工作空间再次授权：更新同一个 grant、旧令牌作废；grant 180 天", async () => {
  await _resetRegisterLimitForTests();
  const cid = (await registerClient(base)).json.client_id;
  const a = await authorizeAndToken(base, OWNER, { workspaceId: ws, clientId: cid, scopes: ["kumi:read"] });
  const b = await authorizeAndToken(base, OWNER, { workspaceId: ws, clientId: cid });
  assert.equal((await mcpPost(a.access_token)).status, 401);
  assert.equal((await mcpPost(b.access_token)).status, 200);
  const grants = await findRows("oauth_grants", { clientId: cid });
  assert.equal(grants.length, 1);
  assert.equal(grants[0].scopes, "kumi:read kumi:run kumi:write");
  assert.ok(Math.abs(Number(grants[0].expiresAt) - Date.now() - 180 * 86_400_000) < 60_000);
  const audits = await findRows("audit", { workspaceId: ws, target: grants[0].id });
  assert.ok(audits.some((x: { action: string }) => x.action === "oauth.grant.create"));
  assert.ok(audits.some((x: { action: string }) => x.action === "oauth.grant.update"));
});

test("令牌 → 上下文：角色取 min(成员角色, scope 上限)；查看者勾不了运行 / 写；降级只读；移出 401；关掉外部连接 401；apiKeyId = grant、agentScope = Kumi", async () => {
  const res = base + "/mcp";
  const owner = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  const c = await contextForMcpToken(owner.access_token, res);
  assert.ok(c.ok);
  if (!c.ok) return;
  assert.equal(c.ctx.role, "owner");
  assert.equal(c.ctx.apiKeyId, c.grant.id);
  assert.equal(c.ctx.agentScope?.length, 1);
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  assert.equal(c.ctx.agentScope![0], await kumiAgentId({ workspaceId: ws }));
  assert.deepEqual(c.ctx.mcp!.scopes, ["kumi:read", "kumi:run", "kumi:write"]);
  const ro = await authorizeAndToken(base, MEMBER, { workspaceId: ws, scopes: ["kumi:read"] });
  const rc = await contextForMcpToken(ro.access_token, res);
  assert.ok(rc.ok && rc.ctx.role === "viewer");
  const run = await authorizeAndToken(base, MEMBER, { workspaceId: ws, scopes: ["kumi:read", "kumi:run"] });
  const runc = await contextForMcpToken(run.access_token, res);
  assert.ok(runc.ok && runc.ctx.role === "member");
  // 查看者：同意时勾了也只拿到只读
  const v = await authorizeAndToken(base, VIEWER, { workspaceId: ws });
  const vc = await contextForMcpToken(v.access_token, res);
  assert.ok(vc.ok);
  if (vc.ok) {
    assert.deepEqual(vc.ctx.mcp!.scopes, ["kumi:read"]);
    assert.equal((await findRow("oauth_grants", { id: vc.grant.id })).scopes, "kumi:read");
  }
  // 受众不对
  assert.equal((await contextForMcpToken(owner.access_token, "https://other.example/mcp")).ok, false);
  // 成员降为查看者：运行 / 写令牌降为只读
  await updateRows("memberships", { workspaceId: ws, userId: "u_oa_mem" }, { role: "viewer" });
  const down = await contextForMcpToken(run.access_token, res);
  assert.ok(down.ok && down.ctx.role === "viewer" && down.ctx.mcp!.scopes.join() === "kumi:read");
  // 移出：401
  const { deleteRows } = await import("./helpers/db.ts");
  await deleteRows("memberships", { workspaceId: ws, userId: "u_oa_mem" });
  assert.equal((await mcpPost(run.access_token)).status, 401);
  await addMember(ws, "u_oa_mem2", "member");
  // 所有者关掉「允许外部 AI 客户端连接」：全部 401，打开后恢复
  const patch = (body: unknown) => fetch(`${base}/api/oauth/settings`, { method: "PATCH", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify(body) });
  assert.equal((await patch({ enabled: false })).status, 200);
  assert.equal((await mcpPost(owner.access_token)).status, 401);
  assert.equal((await patch({ enabled: true })).status, 200);
  assert.equal((await mcpPost(owner.access_token)).status, 200);
  assert.ok((await findRows("audit", { workspaceId: ws, action: "mcp.settings.update" })).length >= 2);
});

test("已连接的应用：只看自己的；所有者看全员；断开即时生效、审计 oauth.grant.revoke（by user / owner）；成员不能断开别人的", async () => {
  await addMember(ws, "u_oa_mem3", "member");
  const M3 = await loginCookie("u_oa_mem3");
  const mine = await authorizeAndToken(base, M3, { workspaceId: ws, scopes: ["kumi:read"] });
  const h = (cookie: string) => ({ cookie, origin: base, "content-type": "application/json", "x-workspace-id": ws });
  const list = await (await fetch(`${base}/api/oauth/grants`, { headers: h(M3) })).json();
  assert.equal(list.mine.length, 1);
  assert.equal(list.team, null);
  assert.equal(list.mine[0].clientName, "Test Client");
  assert.equal(list.mine[0].workspaceName, "OAuth WS");
  const ownerView = await (await fetch(`${base}/api/oauth/grants`, { headers: h(OWNER) })).json();
  assert.ok(ownerView.team.some((g: { userId: string }) => g.userId === "u_oa_mem3"));
  assert.equal(ownerView.settings.enabled, true);
  // 别的成员不能断开
  await addMember(ws, "u_oa_mem4", "member");
  const M4 = await loginCookie("u_oa_mem4");
  assert.equal((await fetch(`${base}/api/oauth/grants/${list.mine[0].id}`, { method: "DELETE", headers: h(M4) })).status, 404);
  // 所有者断开成员的连接
  assert.equal((await fetch(`${base}/api/oauth/grants/${list.mine[0].id}`, { method: "DELETE", headers: h(OWNER) })).status, 200);
  assert.equal((await mcpPost(mine.access_token)).status, 401);
  const a = (await findRows("audit", { workspaceId: ws, action: "oauth.grant.revoke", target: list.mine[0].id }))[0];
  assert.equal(JSON.parse(a.detail).by, "owner");
  // 自己断开
  const again = await authorizeAndToken(base, M3, { workspaceId: ws, scopes: ["kumi:read"] });
  const l2 = await (await fetch(`${base}/api/oauth/grants`, { headers: h(M3) })).json();
  assert.equal((await fetch(`${base}/api/oauth/grants/${l2.mine[0].id}`, { method: "DELETE", headers: h(M3) })).status, 200);
  assert.equal((await mcpPost(again.access_token)).status, 401);
  const b = (await findRows("audit", { workspaceId: ws, action: "oauth.grant.revoke", target: l2.mine[0].id }))[0];
  assert.equal(JSON.parse(b.detail).by, "user");
  // MCP 令牌调 REST 一律 403（第一道）
  const t = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  const rest = await fetch(`${base}/api/oauth/grants`, { headers: { authorization: `Bearer ${t.access_token}` } });
  assert.equal(rest.status, 403);
});
