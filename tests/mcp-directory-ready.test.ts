/**
 * 外部 AI 目录就绪（设计 docs/superpowers/specs/2026-10-25-m-design.md §1）：
 * G1 ChatGPT 的客户端身份文档（private_key_jwt，同时支持 none）能授权；G2 401 挑战要全部 scope；G6 授权服务元数据带 offline_access；
 * G3–G5 每个工具四个注解显式且如实、写工具有 outputSchema、securitySchemes 与 scope 一致；G7 确认卡只对 ChatGPT 带 ui.domain；
 * G8 ChatGPT 域名验证端点。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("mcp-directory-ready");
await import("../server/assets/hooks");
const { startMcpTestServer, loginCookie, consent, authorizeAndToken, pkce, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const { addMember } = await import("./helpers/apps.ts");
const { _setCimdFetcherForTests } = await import("../server/oauth-server/clients.ts");

const ws = "ws_dir";
await seedWorkspace({ workspaceId: ws, userId: "u_dir_owner", name: "Directory WS" });
await addMember(ws, "u_dir_view", "viewer");
const OWNER = await loginCookie("u_dir_owner");
const VIEWER = await loginCookie("u_dir_view");

/** 2026-10-25 实取的 https://chatgpt.com/oauth/client.json（回调换成测试能接住的地址之外原样） */
const CHATGPT_URL = "https://chatgpt.com/oauth/client.json";
const CHATGPT_DOC = {
  client_id: CHATGPT_URL,
  client_uri: "https://chatgpt.com/",
  redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  client_name: "ChatGPT",
  logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
  token_endpoint_auth_signing_alg: "RS256",
  jwks_uri: "https://chatgpt.com/oauth/jwks.json",
};
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

const authorizeUrl = (clientId: string, challenge: string, scope = "kumi:read kumi:run kumi:write") =>
  `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", resource: base + "/mcp", state: "s1", scope });
const tokenReq = (body: Record<string, string>) => fetch(base + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

test("G1 ChatGPT 的身份文档（private_key_jwt + 支持 none）能授权、换令牌；多带 client_assertion 不影响；PKCE 错照样拒", async () => {
  _setCimdFetcherForTests(async () => ({ status: 200, body: JSON.stringify(CHATGPT_DOC), cacheControl: "max-age=600" }));
  try {
    for (const verifierOk of [true, false]) {
      const { verifier, challenge } = pkce();
      const c = await consent(authorizeUrl(CHATGPT_URL, challenge), OWNER, { workspaceId: ws });
      assert.equal(c.status, 200, JSON.stringify(c.body));
      const code = new URL(c.redirect).searchParams.get("code")!;
      assert.ok(code, "拿到授权码");
      assert.equal(new URL(c.redirect).searchParams.get("iss"), base, "回跳带 iss（RFC 9207）");
      const r = await tokenReq({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: CHATGPT_URL,
        code_verifier: verifierOk ? verifier : pkce().verifier,
        resource: base + "/mcp",
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: "eyJhbGciOiJSUzI1NiJ9.junk.sig",
      });
      const j = await r.json();
      if (verifierOk) {
        assert.equal(r.status, 200, JSON.stringify(j));
        assert.match(j.access_token, /^kat_/);
        assert.match(j.refresh_token, /^krt_/);
      } else {
        assert.equal(r.status, 400);
        assert.equal(j.error, "invalid_grant");
      }
    }
  } finally {
    _setCimdFetcherForTests(null);
  }
});

test("G1 只支持 private_key_jwt 的身份文档仍然拒绝（授权页报错、不跳转）", async () => {
  const url = "https://example.com/oauth/jwt-only.json";
  _setCimdFetcherForTests(async () => ({ status: 200, body: JSON.stringify({ ...CHATGPT_DOC, client_id: url, token_endpoint_auth_methods_supported: undefined }), cacheControl: "max-age=600" }));
  try {
    const r = await fetch(authorizeUrl(url, pkce().challenge), { redirect: "manual" });
    assert.equal(r.status, 400);
    assert.equal(r.headers.get("location"), null);
  } finally {
    _setCimdFetcherForTests(null);
  }
});

test("G2 / G6 401 挑战要全部 scope；授权服务元数据带 offline_access，受保护资源元数据不带；查看者按挑战走完只拿到只读", async () => {
  const r = await rawModern(base, "", "server/discover");
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", /scope="kumi:read kumi:run kumi:write"/);
  const as = await (await fetch(base + "/.well-known/oauth-authorization-server")).json();
  assert.deepEqual(as.scopes_supported, ["kumi:read", "kumi:run", "kumi:write", "offline_access"]);
  const prm = await (await fetch(base + "/.well-known/oauth-protected-resource/mcp")).json();
  assert.deepEqual(prm.scopes_supported, ["kumi:read", "kumi:run", "kumi:write"]);
  const t = await authorizeAndToken(base, VIEWER, { workspaceId: ws, scopes: ["kumi:read", "kumi:run", "kumi:write", "offline_access"] });
  assert.equal(t.scope, "kumi:read");
});

/** 设计 §3：[readOnly, destructive, openWorld, idempotent] */
const EXPECTED: Record<string, [boolean, boolean, boolean, boolean]> = {
  kumi_guide: [true, false, false, true],
  kumi_describe_ontology: [true, false, false, true],
  kumi_resolve_entity: [true, false, false, true],
  kumi_query_objects: [true, false, false, true],
  kumi_compute_metric: [true, false, false, true],
  kumi_find_context: [true, false, false, true],
  kumi_list_automations: [true, false, false, true],
  kumi_action_status: [true, false, false, true],
  search: [true, false, false, true],
  fetch: [true, false, false, true],
  kumi_list_actions: [true, false, false, true],
  kumi_confirm_view: [true, false, false, true],
  // ask_kumi：运行里经你确认后可能改平台；kumi_run_status：带着表单回答重发时会把你的决定交给 Kumi 执行——都按「确认后会发生什么」标
  ask_kumi: [false, true, true, false],
  kumi_run_status: [false, true, true, true],
  kumi_cancel_run: [false, true, false, true],
  kumi_create_automation: [false, true, true, false],
  kumi_update_automation: [false, true, true, false],
  kumi_create_rule: [false, false, false, false],
  kumi_update_rule: [false, true, false, false],
  kumi_record_context: [false, false, false, false],
  kumi_run_action: [false, true, true, false],
  kumi_confirm_decide: [false, true, true, false],
};

test("G3–G5 每个工具：title、四个注解显式且如实；有结构化结果的都有 outputSchema；securitySchemes 与 scope 一致（定义与 tools/list 两处）", async () => {
  const { ALL_TOOLS } = await import("../server/mcp-server/server.ts");
  assert.deepEqual(ALL_TOOLS.map((t) => t.name).sort(), Object.keys(EXPECTED).sort(), "表覆盖全部工具");
  for (const t of ALL_TOOLS) {
    const a = t.annotations;
    assert.ok(t.title, `${t.name} 有 title`);
    assert.deepEqual([a.readOnlyHint, a.destructiveHint, a.openWorldHint, a.idempotentHint], EXPECTED[t.name], `${t.name} 的注解`);
    assert.ok(t.outputSchema, `${t.name} 有 outputSchema`);
  }
  const { WRITE_OUTPUT_SCHEMA } = await import("../server/mcp-server/tools/write.ts");
  const props = (WRITE_OUTPUT_SCHEMA as { properties: Record<string, { enum?: string[] }> }).properties;
  for (const k of ["status", "actionId", "confirmUrl", "risk", "data"]) assert.ok(props[k], `写工具输出结构有 ${k}`);
  assert.deepEqual([...props.status.enum!].sort(), ["approved", "awaiting_confirmation", "executed", "expired", "failed", "rejected"]);

  const tok = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  const list = await rawModern(base, tok.access_token, "tools/list");
  const tools = list.json.result.tools as { name: string; annotations: Record<string, boolean>; securitySchemes?: unknown; _meta?: Record<string, unknown> }[];
  assert.ok(tools.length >= 20);
  for (const t of tools) {
    const def = ALL_TOOLS.find((x) => x.name === t.name)!;
    for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint", "idempotentHint"]) assert.equal(typeof t.annotations[k], "boolean", `${t.name}.${k} 是布尔值`);
    const schemes = [{ type: "oauth2", scopes: [def.scope] }];
    assert.deepEqual(t.securitySchemes, schemes, `${t.name} securitySchemes`);
    assert.deepEqual(t._meta?.securitySchemes, schemes, `${t.name} _meta.securitySchemes`);
  }
});

test("G7 确认卡资源：ChatGPT 带 ui.domain（Kumi 的 origin），其他客户端不带", async () => {
  const UI_CAPS = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
  const tok = await authorizeAndToken(base, OWNER, { workspaceId: ws });
  const read = async (clientName: string) => (await rawModern(base, tok.access_token, "resources/read", { uri: "ui://kumi/confirm.html" }, { clientName, clientCaps: UI_CAPS })).json.result.contents[0]._meta.ui;
  const gpt = await read("ChatGPT");
  assert.equal(gpt.domain, new URL(base).origin);
  assert.deepEqual(gpt.csp, { connectDomains: [], resourceDomains: [] });
  const claudeRes = (await rawModern(base, tok.access_token, "resources/read", { uri: "ui://kumi/confirm.html" }, { clientName: "claude-ai", clientCaps: UI_CAPS })).json.result.contents[0]._meta;
  assert.equal(claudeRes["openai/widgetDomain"], new URL(base).origin, "ChatGPT 专用的旧键总是给（扫描时客户端名不一定是 chatgpt；Claude 不认它）");
  const claude = await read("claude-ai");
  assert.equal(claude.domain, undefined);
  assert.deepEqual(claude.csp, { connectDomains: [], resourceDomains: [] });
});

test("G8 ChatGPT 域名验证：配了 KUMI_OPENAI_APPS_CHALLENGE 就纯文本返回，没配 404", async () => {
  process.env.KUMI_OPENAI_APPS_CHALLENGE = "tok_walk_123";
  try {
    const r = await fetch(base + "/.well-known/openai-apps-challenge");
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal(await r.text(), "tok_walk_123");
  } finally {
    delete process.env.KUMI_OPENAI_APPS_CHALLENGE;
  }
  assert.equal((await fetch(base + "/.well-known/openai-apps-challenge")).status, 404);
});

test("G9 同意页的数据带隐私政策与服务条款地址：只认 https 的 KUMI_PRIVACY_URL / KUMI_TERMS_URL，没配不给", async () => {
  const { pkce: p2 } = await import("./helpers/mcp.ts");
  const { registerClient } = await import("./helpers/mcp.ts");
  const cid = (await registerClient(base, { redirect_uris: ["http://127.0.0.1:9999/callback"] })).json.client_id;
  const view = async () => {
    const u = `${base}/oauth/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: "http://127.0.0.1:9999/callback", code_challenge: p2().challenge, code_challenge_method: "S256", state: "s" });
    const r = await fetch(u, { redirect: "manual" });
    const req = new URL(r.headers.get("location")!, base).searchParams.get("req");
    const browser = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")![1];
    return (await fetch(`${base}/api/oauth/requests/${req}`, { headers: { cookie: `${OWNER}; ${browser}` } })).json();
  };
  process.env.KUMI_PRIVACY_URL = "https://kumi.example.com/privacy";
  process.env.KUMI_TERMS_URL = "javascript:alert(1)";
  try {
    const v = await view();
    assert.deepEqual(v.legal, { privacy: "https://kumi.example.com/privacy" });
    assert.match(v.account.email, /@/, "同意页数据带当前登录的账号（设计复核 I1）");
  } finally {
    delete process.env.KUMI_PRIVACY_URL;
    delete process.env.KUMI_TERMS_URL;
  }
  assert.equal((await view()).legal, undefined);
});
