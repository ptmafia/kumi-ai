/**
 * 系统集成的通用 OAuth2（PKCE）授权与跨实例刷新串行化（docs/superpowers/specs/2026-10-07-integrations-design.md §2、§6）：
 * 假 OAuth 服务（http.createServer，ALLOW_PRIVATE_INTEGRATIONS 放行 127.0.0.1）——
 * 授权地址的参数（response_type、client_id、redirect_uri、scope、state、S256 challenge、authParams）、PKCE verifier 与 challenge 对得上、
 * state 只能兑现一次、没有 state Cookie 拒绝、编辑者不能发起全空间授权、范围必须与集成一致、每个人授权只写自己的、
 * tokenAuth body / basic / 公开客户端、令牌端点出错不泄露 secret 与正文、授权期间改了令牌地址拒绝、审计只有 scope、
 * 以及刷新的跨实例串行：两个「实例」并发刷新同一份凭据，令牌端点只被调一次、两边都拿到新 token。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "2000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("integrations-oauth");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, resource } = await import("../server/store");
const { refreshOAuthToken, callIntegration } = await import("../server/integrations/engine.ts");
const { getCredential, setCredential, connectionOf } = await import("../server/integrations/credentials.ts");

// ---- 假 OAuth 服务 + 受保护的接口 -------------------------------------------
type TokenCall = { form: URLSearchParams; auth: string };
const fake = {
  calls: [] as TokenCall[],
  /** 授权码 → 发起时的 challenge（测试从授权地址里读出来登记） */
  codes: new Map<string, string>(),
  /** 已经用过的 refresh token（轮换：每个只能用一次） */
  usedRefresh: new Set<string>(),
  valid: new Set<string>(),
  failWith: 0,
  delayMs: 0,
  /** 令牌响应里附带的 id_token（回调页「账号」那一行） */
  idToken: "",
  n: 0,
};
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });
const issue = (res: any) => {
  const n = ++fake.n;
  const access = `oauth-access-${n}-zz`;
  fake.valid.add(access);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ access_token: access, refresh_token: `oauth-refresh-${n}-zz`, expires_in: 3600, token_type: "Bearer", scope: "read write", ...(fake.idToken ? { id_token: fake.idToken } : {}) }));
};
const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  if (u.pathname === "/token" || u.pathname === "/token2") {
    const form = new URLSearchParams(body);
    fake.calls.push({ form, auth: String(req.headers.authorization ?? "") });
    if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs));
    if (fake.failWith) {
      res.writeHead(fake.failWith, { "content-type": "application/json" });
      // 平台把收到的 client secret 与授权码回显在错误正文里：不能出现在落地页
      return res.end(JSON.stringify({ error: "invalid_client", echo: `${form.get("client_secret")} ${form.get("code")} ${req.headers.authorization ?? ""}`, body_marker: "TOKEN-ENDPOINT-BODY" }));
    }
    if (form.get("grant_type") === "authorization_code") {
      const challenge = fake.codes.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      if (!challenge || createHash("sha256").update(verifier).digest("base64url") !== challenge) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      fake.codes.delete(form.get("code")!);
      return issue(res);
    }
    if (form.get("grant_type") === "refresh_token") {
      const rt = form.get("refresh_token") ?? "";
      if (!rt || fake.usedRefresh.has(rt)) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      fake.usedRefresh.add(rt);
      return issue(res);
    }
    res.writeHead(400);
    return res.end();
  }
  if (u.pathname === "/v1/me") {
    const tok = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    res.writeHead(fake.valid.has(tok) ? 200 : 401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: fake.valid.has(tok) }));
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;

// ---- 应用接口 --------------------------------------------------------------
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, platform]) {
    s.closeAllConnections();
    s.close();
  }
  await teardownTestDb();
});

const ws = "ws_intoauth";
await seedWorkspace({ workspaceId: ws, userId: "u_io_owner", name: "IO" });
const owner = { workspaceId: ws, userId: "u_io_owner", role: "owner" as const };
const alice = await addMember(ws, "u_io_alice", "editor");
const bob = await addMember(ws, "u_io_bob", "editor");
await addMember(ws, "u_io_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_io_owner");
const ALICE = await cookieOf("u_io_alice");
const VIEWER = await cookieOf("u_io_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text, setCookie: r.headers.get("set-cookie") ?? "" };
};

const oauthDef = (o: any = {}, extra: any = {}) => ({
  slug: "oauth-x",
  description: "假 OAuth 平台",
  baseUrl: PLATFORM + "/v1",
  auth: {
    type: "oauth2",
    oauth: { authorizeUrl: PLATFORM + "/authorize?prompt=consent", tokenUrl: PLATFORM + "/token", scopes: ["read", "write"], clientId: "cid-1", authParams: { access_type: "offline" }, tokenAuth: "body", ...o },
  },
  credentialScope: "workspace",
  headers: {},
  actions: [{ name: "me", title: "我", description: "", method: "GET", path: "/me", input: { type: "object", properties: {} }, effect: "read" }],
  status: "ready",
  ...extra,
});
let slugN = 0;
const make = async (o: any = {}, extra: any = {}, envelope?: object) => {
  const r = await call(OWNER, "/resources", "POST", { kind: "integration", name: "OAuth " + ++slugN, data: oauthDef(o, { slug: `oauth-${slugN}`, ...extra }), ...(envelope ? { secret: JSON.stringify(envelope) } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};
const load = (ctx: { workspaceId: string; userId: string; role: "owner" | "editor" | "member" | "viewer" }, id: string) => resource(ctx, id, "integration");
const wsEnvelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};

/** 发起授权，登记授权码 → challenge（模拟用户在平台上同意），返回回调要用的东西 */
const start = async (cookie: string, id: string, scope: "workspace" | "user") => {
  const r = await call(cookie, `/integrations/${id}/oauth/start`, "POST", { scope });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const url = new URL(r.body.authorizeUrl);
  const state = url.searchParams.get("state")!;
  const code = "code-" + state.slice(0, 8);
  fake.codes.set(code, url.searchParams.get("code_challenge")!);
  return { url, state, code, cookie: r.setCookie.split(";")[0], setCookie: r.setCookie };
};
const callback = async (q: string, cookie?: string) => {
  const r = await fetch(base + "/api/integrations/oauth/callback?" + q, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { status: r.status, text: await r.text(), type: r.headers.get("content-type") ?? "", csp: r.headers.get("content-security-policy") ?? "" };
};

test("发起：授权地址带齐协议参数、PKCE S256 与 authParams；state 与 verifier 存在 oauth_states（加密）；Cookie 只发给集成回调", async () => {
  const id = await make({}, {}, { clientSecret: "cs-start-secret" });
  const s = await start(OWNER, id, "workspace");
  assert.equal(s.url.origin + s.url.pathname, PLATFORM + "/authorize");
  const q = s.url.searchParams;
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("client_id"), "cid-1");
  assert.equal(q.get("redirect_uri"), base + "/api/integrations/oauth/callback");
  assert.equal(q.get("scope"), "read write");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("access_type"), "offline");
  assert.equal(q.get("prompt"), "consent", "授权地址原有的查询参数保留");
  assert.ok((q.get("state") ?? "").length >= 20);
  assert.ok(!s.url.toString().includes("cs-start-secret"), "授权地址里没有 client secret");
  // verifier 存在 data 里（加密），challenge = BASE64URL(SHA256(verifier))
  const row = await findRow("oauth_states", { state: s.state });
  assert.ok(row);
  assert.equal(row.resourceId, id);
  assert.equal(row.userId, "u_io_owner");
  assert.ok(row.expiresAt > Date.now() + 9 * 60_000 && row.expiresAt <= Date.now() + 10 * 60_000);
  assert.ok(!String(row.data).includes("integration"), "data 加密存储");
  const data = JSON.parse(decrypt(row.data));
  assert.equal(data.kind, "integration");
  assert.equal(data.scope, "workspace");
  assert.equal(createHash("sha256").update(data.verifier).digest("base64url"), q.get("code_challenge"));
  assert.match(s.setCookie, new RegExp(`^kumi_oauth_${s.state}=1;`));
  assert.match(s.setCookie, /Path=\/api\/integrations\/oauth;/);
  assert.match(s.setCookie, /HttpOnly/);
  assert.match(s.setCookie, /SameSite=Lax/);
});

test("发起的权限与规则：编辑者 / 查看者不能发起全空间授权；范围要与集成一致；认证方式不是 oauth2 拒绝；看不到的集成 404", async () => {
  const id = await make();
  assert.equal((await call(ALICE, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" })).status, 403);
  assert.equal((await call(VIEWER, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" })).status, 403);
  assert.equal((await call(OWNER, `/integrations/${id}/oauth/start`, "POST", { scope: "user" })).status, 400, "全空间集成不能做个人授权");
  const perUser = await make({}, { credentialScope: "user" });
  assert.equal((await call(OWNER, `/integrations/${perUser}/oauth/start`, "POST", { scope: "workspace" })).status, 400, "每个人的集成不能做全空间授权");
  assert.equal((await call(OWNER, `/integrations/${perUser}/oauth/start`, "POST", { scope: "nope" })).status, 400);
  const bearer = await call(OWNER, "/resources", "POST", { kind: "integration", name: "Bearer", data: { ...oauthDef({}, { slug: "bearer-x" }), auth: { type: "bearer" } } });
  assert.equal(bearer.status, 201);
  assert.equal((await call(OWNER, `/integrations/${bearer.body.id}/oauth/start`, "POST", { scope: "workspace" })).status, 400);
  assert.equal((await call(OWNER, `/integrations/nope/oauth/start`, "POST", { scope: "workspace" })).status, 404);
});

test("回调：没有 state Cookie 拒绝（不换 token、state 仍可用）；带 Cookie 成功存到全空间（clientSecret 保留、needsReauth 清掉）；state 只能兑现一次", async () => {
  const id = await make({}, {}, { clientSecret: "cs-ws-secret", needsReauth: true });
  // 先手工标记需要重新授权（模拟刷新失败之后），授权成功后应清掉
  assert.equal((await connectionOf(owner, await load(owner, id))).needsReauth, true);
  const s = await start(OWNER, id, "workspace");
  const before = fake.calls.length;
  const stranger = await callback(`code=${s.code}&state=${s.state}`);
  assert.equal(stranger.status, 403);
  assert.match(stranger.type, /text\/html/);
  assert.equal(fake.calls.length, before, "别的浏览器回调不能换 token");
  const wrong = await callback(`code=${s.code}&state=${s.state}`, "kumi_oauth_other-state=1");
  assert.equal(wrong.status, 403);

  const ok = await callback(`code=${s.code}&state=${s.state}`, s.cookie);
  assert.equal(ok.status, 200, ok.text);
  // 成功页经同源频道通知本站页面刷新（发起授权的页面回 ack 后倒计时关掉）；别的浏览器打开的是「链接已失效」页（server/oauth-page.ts）
  assert.match(ok.text, /new BroadcastChannel\("kumi-integration-oauth"\)/);
  assert.match(ok.text, /data-state="ok"/);
  assert.match(stranger.text, /data-state="expired"/);
  assert.ok(!stranger.text.includes("<script>"), "脚本只能是带 nonce 的那一段");
  assert.equal(fake.calls.length, before + 1);
  const tc = fake.calls.at(-1)!;
  assert.equal(tc.form.get("grant_type"), "authorization_code");
  assert.equal(tc.form.get("code"), s.code);
  assert.equal(tc.form.get("redirect_uri"), base + "/api/integrations/oauth/callback");
  assert.equal(tc.form.get("client_id"), "cid-1");
  assert.equal(tc.form.get("client_secret"), "cs-ws-secret");
  assert.ok(tc.form.get("code_verifier"));
  const env = await wsEnvelope(id);
  assert.equal(env.clientSecret, "cs-ws-secret");
  assert.match(env.oauth.accessToken, /^oauth-access-/);
  assert.match(env.oauth.refreshToken, /^oauth-refresh-/);
  assert.equal(env.oauth.scope, "read write");
  assert.ok(env.oauth.expiresAt > Date.now() + 3000_000);
  assert.equal(env.needsReauth, undefined);
  const conn = await connectionOf(owner, await load(owner, id));
  assert.equal(conn.connected, true);
  assert.equal(conn.needsReauth, undefined);
  // 存了 token 就能调用
  assert.equal((await callIntegration(owner, await load(owner, id), "me", {})).ok, true);

  // 重放：state 已经用掉
  const n = fake.calls.length;
  const replay = await callback(`code=${s.code}&state=${s.state}`, s.cookie);
  assert.equal(replay.status, 400);
  assert.equal(fake.calls.length, n);
  assert.equal(await findRow("oauth_states", { state: s.state }), null);
});

test("每个人授权只写自己的：Alice 授权后只有她有 token，Bob 仍需连接，全空间信封不变；查看者也能连自己的账号", async () => {
  const id = await make({}, { credentialScope: "user" }, { clientSecret: "cs-user-secret" });
  const s = await start(ALICE, id, "user");
  assert.equal((await callback(`code=${s.code}&state=${s.state}`, s.cookie)).status, 200);
  const integ = await load(owner, id);
  assert.match((await getCredential(alice, integ))!.oauth!.accessToken, /^oauth-access-/);
  assert.equal(await getCredential(bob, integ), null);
  assert.equal(await getCredential(owner, integ), null);
  assert.deepEqual(await wsEnvelope(id), { clientSecret: "cs-user-secret" });
  assert.equal(fake.calls.at(-1)!.form.get("client_secret"), "cs-user-secret");
  const v = await start(VIEWER, id, "user");
  assert.equal((await callback(`code=${v.code}&state=${v.state}`, v.cookie)).status, 200);
  assert.equal((await findRows("integration_credentials", { integrationId: id })).length, 2);
});

test("tokenAuth=basic：client 凭据放在 Authorization: Basic；没有 clientSecret（公开客户端 + PKCE）只带 client_id", async () => {
  const id = await make({ tokenAuth: "basic" }, {}, { clientSecret: "cs-basic-secret" });
  const s = await start(OWNER, id, "workspace");
  assert.equal((await callback(`code=${s.code}&state=${s.state}`, s.cookie)).status, 200);
  const tc = fake.calls.at(-1)!;
  assert.equal(tc.auth, "Basic " + Buffer.from("cid-1:cs-basic-secret").toString("base64"));
  assert.equal(tc.form.get("client_secret"), null);
  assert.equal(tc.form.get("client_id"), null);

  const pub = await make();
  const p = await start(OWNER, pub, "workspace");
  assert.equal((await callback(`code=${p.code}&state=${p.state}`, p.cookie)).status, 200);
  const pc = fake.calls.at(-1)!;
  assert.equal(pc.form.get("client_id"), "cid-1");
  assert.equal(pc.form.get("client_secret"), null);
  assert.equal(pc.auth, "");
  assert.ok((await wsEnvelope(pub)).oauth.accessToken);
});

test("令牌端点出错：落地页提示状态，不带 client secret、授权码与端点正文；不存凭据。平台拒绝授权（error=）同样提示", async () => {
  const id = await make({}, {}, { clientSecret: "cs-leak-secret-123" });
  const s = await start(OWNER, id, "workspace");
  fake.failWith = 401;
  let page: Awaited<ReturnType<typeof callback>>;
  try {
    page = await callback(`code=${s.code}&state=${s.state}`, s.cookie);
  } finally {
    fake.failWith = 0;
  }
  assert.equal(page.status, 502);
  assert.match(page.type, /text\/html/);
  assert.match(page.text, /401/);
  for (const leak of ["cs-leak-secret-123", s.code, "TOKEN-ENDPOINT-BODY", "invalid_client", Buffer.from("cid-1:cs-leak-secret-123").toString("base64")]) assert.ok(!page.text.includes(leak), leak);
  assert.equal((await wsEnvelope(id)).oauth, undefined);

  const d = await start(OWNER, id, "workspace");
  const n = fake.calls.length;
  const denied = await callback(`error=access_denied&error_description=<script>x</script>&state=${d.state}`, d.cookie);
  assert.equal(denied.status, 400);
  assert.ok(!denied.text.includes("<script>"));
  assert.equal(fake.calls.length, n);
  assert.equal(await findRow("oauth_states", { state: d.state }), null, "被拒也用掉 state");
});

test("授权期间令牌地址被改：回调拒绝，不把授权码与 verifier 送去新地址；落地页转义集成名", async () => {
  const id = await make({}, {}, { clientSecret: "cs-moved" });
  const s = await start(OWNER, id, "workspace");
  const cur = await load(owner, id);
  const moved = { ...cur.data, auth: { ...cur.data.auth, oauth: { ...cur.data.auth.oauth, tokenUrl: PLATFORM + "/token2" } } };
  assert.equal((await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: "<b>X</b>", data: moved })).status, 200);
  const n = fake.calls.length;
  const page = await callback(`code=${s.code}&state=${s.state}`, s.cookie);
  assert.equal(page.status, 409);
  assert.equal(fake.calls.length, n, "没有请求任何令牌地址");
  // 授权地址被改同理
  const s2 = await start(OWNER, id, "workspace");
  const cur2 = await load(owner, id);
  const moved2 = { ...cur2.data, auth: { ...cur2.data.auth, oauth: { ...cur2.data.auth.oauth, authorizeUrl: PLATFORM + "/authorize2" } } };
  assert.equal((await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: "<b>X</b>", data: moved2 })).status, 200);
  assert.equal((await callback(`code=${s2.code}&state=${s2.state}`, s2.cookie)).status, 409);
  assert.equal(fake.calls.length, n);
  // 范围变了（全空间 → 每个人）：同样拒绝
  const s3 = await start(OWNER, id, "workspace");
  const cur3 = await load(owner, id);
  assert.equal((await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: "<b>X</b>", data: { ...cur3.data, credentialScope: "user" } })).status, 200);
  const p3 = await callback(`code=${s3.code}&state=${s3.state}`, s3.cookie);
  assert.equal(p3.status, 400);
  assert.equal(fake.calls.length, n);
  // 落地页里的集成名转义（名字是用户输入）
  assert.equal((await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: "<b>X</b>", data: { ...cur3.data, credentialScope: "workspace" } })).status, 200);
  const s4 = await start(OWNER, id, "workspace");
  fake.failWith = 400;
  let p4: Awaited<ReturnType<typeof callback>>;
  try {
    p4 = await callback(`code=${s4.code}&state=${s4.state}`, s4.cookie);
  } finally {
    fake.failWith = 0;
  }
  assert.equal(p4.status, 502);
  assert.ok(p4.text.includes("&#60;b&#62;X&#60;/b&#62;"), p4.text);
  assert.ok(!p4.text.includes("<b>X</b>"));
});

test("发起人授权期间降级为编辑者：全空间授权的回调拒绝", async () => {
  const id = await make();
  await addMember(ws, "u_io_owner2", "owner");
  const OWNER2 = await cookieOf("u_io_owner2");
  const s = await start(OWNER2, id, "workspace");
  await updateRows("memberships", { workspaceId: ws, userId: "u_io_owner2" }, { role: "editor" });
  const n = fake.calls.length;
  assert.equal((await callback(`code=${s.code}&state=${s.state}`, s.cookie)).status, 403);
  assert.equal(fake.calls.length, n);
});

test("MCP 的回调不兑现系统集成的 state（反之亦然），state 留给自己的回调", async () => {
  const id = await make();
  const s = await start(OWNER, id, "workspace");
  const mcp = await fetch(`${base}/api/mcp/oauth/callback?code=${s.code}&state=${s.state}`, { redirect: "manual", headers: { cookie: s.cookie } });
  assert.equal(mcp.status, 400);
  assert.ok(await findRow("oauth_states", { state: s.state }), "没被 MCP 回调吃掉");
  assert.equal((await callback(`code=${s.code}&state=${s.state}`, s.cookie)).status, 200);
  // MCP 发起的 state（data 为空）：集成回调不认
  const { rememberPendingAuth } = await import("../server/oauth.ts");
  await rememberPendingAuth("mcp-state-for-test-1234567890", { workspaceId: ws, resourceId: "mcp_x", userId: "u_io_owner" });
  assert.equal((await callback(`code=x&state=mcp-state-for-test-1234567890`, "kumi_oauth_mcp-state-for-test-1234567890=1")).status, 400);
  assert.ok(await findRow("oauth_states", { state: "mcp-state-for-test-1234567890" }));
});

test("审计：integration.authorize.start / complete 只有 scope，没有 token、secret、code", async () => {
  const rows = (await findRows("audit", { workspaceId: ws })).filter((r: any) => r.action.startsWith("integration.authorize."));
  assert.ok(rows.some((r: any) => r.action === "integration.authorize.start"));
  assert.ok(rows.some((r: any) => r.action === "integration.authorize.complete"));
  for (const r of rows) assert.deepEqual(Object.keys(JSON.parse(r.detail)), ["scope"]);
  const dump = JSON.stringify(rows);
  for (const leak of ["oauth-access-", "oauth-refresh-", "cs-", "code-"]) assert.ok(!dump.includes(leak), leak);
});

// ---- 跨实例的刷新串行化 ------------------------------------------------------
// refreshOAuthToken 不做进程内合并：两个并发调用就是两个实例各自发现 token 快过期。
// 令牌端点每个 refresh token 只认一次（轮换）——不串行的话后到的一方会被拒、还会误标需要重新授权。
for (const scope of ["workspace", "user"] as const) {
  test(`跨实例刷新串行（${scope}）：两个并发刷新，令牌端点只被调一次，两边都拿到同一个新 token、不标记需要重新授权`, async () => {
    const id = await make({}, { credentialScope: scope }, { clientSecret: "cs-race" });
    const integ = await load(owner, id);
    const ctx = scope === "user" ? alice : owner;
    const rt = `race-refresh-${scope}`;
    const oauth = { accessToken: `race-old-${scope}`, refreshToken: rt, expiresAt: Date.now() + 10_000 };
    await setCredential(ctx, id, scope, scope === "workspace" ? { clientSecret: "cs-race", oauth } : { oauth });
    const before = fake.calls.length;
    fake.delayMs = 150; // 令牌端点慢一点：第二个实例一定在第一个持锁期间到达
    let a: string, b: string;
    try {
      [a, b] = await Promise.all([refreshOAuthToken(ctx, integ, oauth.accessToken), refreshOAuthToken(ctx, integ, oauth.accessToken)]);
    } finally {
      fake.delayMs = 0;
    }
    assert.equal(fake.calls.length - before, 1, "令牌端点只被调一次");
    assert.equal(fake.calls.at(-1)!.form.get("refresh_token"), rt);
    assert.match(a!, /^oauth-access-/);
    assert.equal(a!, b!);
    const env = await getCredential(ctx, integ);
    assert.equal(env!.oauth!.accessToken, a!);
    assert.equal(env!.needsReauth, undefined);
    if (scope === "workspace") assert.equal(env!.clientSecret, "cs-race");
    // 新 token 能用
    assert.equal((await callIntegration(ctx, integ, "me", {})).ok, true);
  });
}

test("刷新被拒仍标记需要重新授权（锁内写回不因抛错回滚）", async () => {
  const id = await make({}, {}, { clientSecret: "cs-reject" });
  const integ = await load(owner, id);
  await setCredential(owner, id, "workspace", { clientSecret: "cs-reject", oauth: { accessToken: "rej-old", refreshToken: "rej-refresh", expiresAt: Date.now() - 1 } });
  fake.usedRefresh.add("rej-refresh");
  await assert.rejects(refreshOAuthToken(owner, integ, "rej-old"), (e: any) => e.status === 409 && e.code === "integration_not_connected");
  const conn = await connectionOf(owner, integ);
  assert.equal(conn.needsReauth, true);
  assert.equal((await wsEnvelope(id)).clientSecret, "cs-reject");
});

test("授权期间编辑者把基础地址改到别的主机、或改了 Client ID：回调拒绝（409），不换 token、不存 token", async () => {
  // Alice（编辑者）建的集成：她能改定义，全空间授权由所有者发起
  const made = await call(ALICE, "/resources", "POST", { kind: "integration", name: "Moved", data: oauthDef({}, { slug: "oauth-moved" }) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id as string;
  const s = await start(OWNER, id, "workspace");
  const cur = await load(owner, id);
  // 同一台假平台，换成 localhost 也是另一个来源：授权完成后 token 会被发往新主机
  const otherHost = PLATFORM.replace("127.0.0.1", "localhost") + "/v1";
  const put = await call(ALICE, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: { ...cur.data, baseUrl: otherHost } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const n = fake.calls.length;
  const page = await callback(`code=${s.code}&state=${s.state}`, s.cookie);
  assert.equal(page.status, 409, page.text);
  assert.equal(fake.calls.length, n, "没有请求令牌地址");
  assert.equal((await wsEnvelope(id))?.oauth, undefined, "没有 token 存下");
  // 同主机换路径不算换主机：照常完成
  const s2 = await start(OWNER, id, "workspace");
  const cur2 = await load(owner, id);
  assert.equal((await call(ALICE, `/resources/${id}`, "PUT", { kind: "integration", name: cur2.name, data: { ...cur2.data, baseUrl: otherHost + "/v2" } })).status, 200);
  assert.equal((await callback(`code=${s2.code}&state=${s2.state}`, s2.cookie)).status, 200);
  // Client ID 被改：拒绝；换 Client ID 时旧应用签发的 token 一并清空（K-02），授权回调也不会写回
  const s3 = await start(OWNER, id, "workspace");
  const cur3 = await load(owner, id);
  const changed = { ...cur3.data, auth: { ...cur3.data.auth, oauth: { ...cur3.data.auth.oauth, clientId: "cid-other" } } };
  assert.ok((await wsEnvelope(id))?.oauth?.accessToken, "改之前有 token");
  assert.equal((await call(ALICE, `/resources/${id}`, "PUT", { kind: "integration", name: cur3.name, data: changed })).status, 200);
  assert.equal((await wsEnvelope(id))?.oauth, undefined, "换 Client ID 后旧 token 清空");
  const m = fake.calls.length;
  assert.equal((await callback(`code=${s3.code}&state=${s3.state}`, s3.cookie)).status, 409);
  assert.equal(fake.calls.length, m);
  assert.equal((await wsEnvelope(id))?.oauth, undefined, "回调被拒，不写回 token");
});

// pg：刷新锁住凭据所在的行时，另一边在「保存集成说明」（updateAsset：先锁 assets 行再改明细行）。
// 两边加锁顺序必须一致，否则刷新持明细行等 assets 行、保存持 assets 行等明细行，死锁、其中一方失败。
for (const scope of ["workspace", "user"] as const) {
  test(`刷新与保存集成说明并发（${scope}）：不死锁，两边都成功，新 token 存下、说明也改了`, async () => {
    const id = await make({}, { credentialScope: scope }, { clientSecret: "cs-lock-order" });
    const integ = await load(owner, id);
    const ctx = scope === "user" ? alice : owner;
    const rt = `lock-order-refresh-${scope}`;
    const oauth = { accessToken: `lock-order-old-${scope}`, refreshToken: rt, expiresAt: Date.now() + 10_000 };
    await setCredential(ctx, id, scope, scope === "workspace" ? { clientSecret: "cs-lock-order", oauth } : { oauth });
    fake.delayMs = 300; // 刷新持锁等令牌端点期间，保存说明到达
    let token: string;
    let put: Awaited<ReturnType<typeof call>>;
    try {
      const calls0 = fake.calls.length;
      const refreshing = refreshOAuthToken(ctx, integ, oauth.accessToken);
      // 令牌端点收到请求 = 刷新已经持锁在等它（条件等待；固定睡 80ms 在负载高时不保证已经持锁）
      for (const t0 = Date.now(); fake.calls.length === calls0; ) {
        if (Date.now() - t0 > 10_000) throw new Error("等待刷新请求到达令牌端点超时");
        await new Promise((r) => setTimeout(r, 5));
      }
      const cur = await load(owner, id);
      [token, put] = await Promise.all([refreshing, call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: { ...cur.data, description: `改过的说明 ${scope}` } })]);
    } finally {
      fake.delayMs = 0;
    }
    assert.equal(put!.status, 200, JSON.stringify(put!.body));
    assert.match(token!, /^oauth-access-/);
    const after = await load(owner, id);
    assert.equal(after.data.description, `改过的说明 ${scope}`);
    const env = await getCredential(ctx, after);
    assert.equal(env!.oauth!.accessToken, token!);
    assert.equal(env!.needsReauth, undefined);
    if (scope === "workspace") {
      assert.equal(env!.clientSecret, "cs-lock-order");
      assert.equal((await findRow("assets", { id })).hasSecret ? true : false, true);
    }
  });
}

test("回调地址由服务端给：OAuth 集成的连接接口带 redirectUri，与发起授权时实际用的 redirect_uri 一致；其他认证方式不带", async () => {
  const id = await make();
  const conn = await call(ALICE, `/integrations/${id}/connection`);
  assert.equal(conn.status, 200);
  assert.equal(conn.body.redirectUri, base + "/api/integrations/oauth/callback");
  const s = await start(OWNER, id, "workspace");
  assert.equal(s.url.searchParams.get("redirect_uri"), conn.body.redirectUri);
  const bearer = await call(OWNER, "/resources", "POST", { kind: "integration", name: "Bearer R", data: { ...oauthDef({}, { slug: "bearer-r" }), auth: { type: "bearer" } } });
  assert.equal((await call(ALICE, `/integrations/${bearer.body.id}/connection`)).body.redirectUri, undefined);
});

// ---- 回调页（server/oauth-page.ts）：真实连接名、拿得到的事实、回跳地址、重新连接 ----------------------------
const restart = async (cookie: string | null, fields: Record<string, string>, origin = base) =>
  fetch(base + "/api/oauth/restart", {
    method: "POST",
    redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });

test("回调页：成功页用真实集成名、账号来自 id_token、可以做按动作概括、谁能用按范围；回到发起时的会话；带 CSP", async () => {
  const id = await make({}, { credentialScope: "user" });
  const r = await call(ALICE, `/integrations/${id}/oauth/start`, "POST", { scope: "user", returnTo: "#/c/sess_1" });
  assert.equal(r.status, 200, r.text);
  const url = new URL(r.body.authorizeUrl);
  const state = url.searchParams.get("state")!;
  fake.codes.set("code-page-1", url.searchParams.get("code_challenge")!);
  fake.idToken = `h.${Buffer.from(JSON.stringify({ email: "alice@example.com" })).toString("base64url")}.s`;
  let page: Awaited<ReturnType<typeof callback>>;
  try {
    page = await callback(`code=code-page-1&state=${state}`, r.setCookie.split(";")[0]);
  } finally {
    fake.idToken = "";
  }
  assert.equal(page.status, 200, page.text);
  const name = (await load(owner, id)).name;
  assert.match(page.text, new RegExp(`已连接 ${name}`));
  assert.match(page.text, /<dd class="acct">alice@example.com<\/dd>/);
  assert.match(page.text, /<dt>可以做<\/dt><dd>读取：我<\/dd>/);
  assert.match(page.text, /只有你自己的对话会用这个连接/);
  assert.match(page.text, /href="\/#\/c\/sess_1"/);
  assert.match(page.csp, /default-src 'none'/);
  assert.match(page.csp, /script-src 'nonce-/);
});

test("回调页：拒绝 → denied 页带「重新连接」；其他平台错误显示脱敏的错误码与说明；没有账号时不出「账号」行", async () => {
  const id = await make();
  const d = await start(OWNER, id, "workspace");
  const denied = await callback(`error=access_denied&state=${d.state}`, d.cookie);
  assert.equal(denied.status, 400);
  assert.match(denied.text, /data-state="denied"/);
  assert.match(denied.text, /action="\/api\/oauth\/restart"/);
  assert.match(denied.text, new RegExp(`name="id" value="${id}"`));
  // 没有回跳地址：回到这个集成的详情
  assert.match(denied.text, new RegExp(`href="/#/connections/integrations\\?id=${id}"`));

  const e = await start(OWNER, id, "workspace");
  const err = await callback(`error=weird_thing&error_description=${encodeURIComponent("<b>x</b> Bearer sk-abcdefghijklmnop")}&state=${e.state}`, e.cookie);
  assert.equal(err.status, 400);
  assert.match(err.text, /data-state="error"/);
  assert.match(err.text, /weird_thing/);
  assert.ok(!err.text.includes("<b>x</b>") && !err.text.includes("sk-abcdefghijklmnop"));

  const ok = await start(OWNER, id, "workspace");
  const page = await callback(`code=${ok.code}&state=${ok.state}`, ok.cookie);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /<dt>账号/);
  assert.match(page.text, /工作空间里所有成员共用这个连接/);
  // 再打开一次同一个回调（刷新页面）：state 已用过
  const again = await callback(`code=${ok.code}&state=${ok.state}`, ok.cookie);
  assert.equal(again.status, 400);
  assert.match(again.text, /或者已经用过一次了/);
});

test("重新连接：同源表单 POST 用同一个发起入口，303 到授权地址并下发新的 state Cookie；回跳地址带过去；未登录 / 不是成员 / 跨站都不行", async () => {
  const id = await make();
  const r = await restart(OWNER, { kind: "integration", id, ws, returnTo: "#/c/sess_9" });
  assert.equal(r.status, 303);
  const loc = new URL(r.headers.get("location")!);
  assert.equal(loc.origin + loc.pathname, PLATFORM + "/authorize");
  const state = loc.searchParams.get("state")!;
  assert.match(r.headers.get("set-cookie") ?? "", new RegExp(`^kumi_oauth_${state}=1;.*Path=/api/integrations/oauth;`));
  assert.equal(JSON.parse(decrypt((await findRow("oauth_states", { state }))!.data)).returnTo, "#/c/sess_9");

  const anon = await restart(null, { kind: "integration", id, ws });
  assert.equal(anon.status, 401);
  assert.match(await anon.text(), /登录已过期/);
  const stranger = await restart(OWNER, { kind: "integration", id, ws: "ws_not_mine" });
  assert.equal(stranger.status, 403);
  assert.match(stranger.headers.get("content-type") ?? "", /text\/html/);
  // 编辑者不能为全空间授权：错误页，不跳转
  const editor = await restart(ALICE, { kind: "integration", id, ws });
  assert.equal(editor.status, 403);
  assert.equal(editor.headers.get("location"), null);
  // 跨站表单：CSRF 检查拒绝
  assert.equal((await restart(OWNER, { kind: "integration", id, ws }, "https://evil.example")).status, 403);
  // 回跳地址不是站内 hash：丢掉
  const bad = await restart(OWNER, { kind: "integration", id, ws, returnTo: "https://evil.example" });
  const badState = new URL(bad.headers.get("location")!).searchParams.get("state")!;
  assert.equal(JSON.parse(decrypt((await findRow("oauth_states", { state: badState }))!.data)).returnTo, undefined);
});
