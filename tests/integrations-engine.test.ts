/**
 * 系统集成的调用引擎与凭据接口（docs/superpowers/specs/2026-10-07-integrations-design.md §3、§6）：
 * 本地假平台（http.createServer，ALLOW_PRIVATE_INTEGRATIONS 放行 127.0.0.1）——
 * 路径参数替换与编码、查询串 / 请求体、各认证方式、OAuth 过期前自动刷新（并发只刷一次）、401 刷新后重试、
 * 刷新失败需要重新授权、跨主机路径拒绝、超时、256 KB 截断、错误脱敏、每个人凭据隔离（B 没连接 → 409，不用 A 的、也不用全空间的），
 * 以及路由：连接状态、设置 / 清除凭据（全空间要所有者）、试调用（写操作要确认）、审计里没有凭据。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
// 超时用短的（默认 30 秒）：引擎每次调用时读这个变量
process.env.INTEGRATION_TIMEOUT_MS = "400";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRows, findRow } from "./helpers/db.ts";

await setupTestDb("integrations-engine");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, encrypt, resource, ApiError } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { getCredential, setCredential, connectionOf } = await import("../server/integrations/credentials.ts");

// ---- 假平台 ----------------------------------------------------------------
type Seen = { method: string; path: string; query: Record<string, string[]>; headers: IncomingMessage["headers"]; body: string };
const seen: Seen[] = [];
const oauth = { valid: new Set<string>(), refreshes: 0, refreshBodies: [] as string[], refreshAuth: [] as string[], fail: false, delayMs: 0, n: 0 };
const readBody = (req: IncomingMessage) => new Promise<string>((r) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
});
const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  const query: Record<string, string[]> = {};
  for (const [k, v] of u.searchParams) (query[k] ??= []).push(v);
  if (u.pathname === "/token") {
    oauth.refreshes++;
    oauth.refreshBodies.push(body);
    oauth.refreshAuth.push(String(req.headers.authorization ?? ""));
    if (oauth.delayMs) await new Promise((r) => setTimeout(r, oauth.delayMs));
    const form = new URLSearchParams(body);
    if (oauth.fail || form.get("grant_type") !== "refresh_token" || !String(form.get("refresh_token") ?? "").startsWith("refresh-")) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "invalid_grant" }));
    }
    const token = `access-new-${++oauth.n}-xyz`;
    oauth.valid.add(token);
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600, refresh_token: `refresh-rotated-${oauth.n}` }));
  }
  seen.push({ method: req.method!, path: u.pathname, query, headers: req.headers, body });
  if (u.pathname === "/v1/slow") return; // 不回应：等超时
  if (u.pathname === "/v1/big") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ blob: "x".repeat(300_000) }));
  }
  if (u.pathname === "/v1/text") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("plain text, not json");
  }
  if (u.pathname === "/v1/fail") {
    res.writeHead(500, { "content-type": "application/json" });
    // 平台把收到的凭据回显在错误里：返回给调用方前要脱敏
    return res.end(JSON.stringify({ error: "boom", echo: String(req.headers.authorization ?? ""), detail: "y".repeat(10_000) }));
  }
  if (u.pathname.startsWith("/v1/protected")) {
    const tok = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!oauth.valid.has(tok)) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "invalid_token" }));
    }
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, method: req.method, path: u.pathname }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;
const last = () => seen[seen.length - 1];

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

const ws = "ws_inteng";
await seedWorkspace({ workspaceId: ws, userId: "u_ie_owner", name: "IE" });
const owner = { workspaceId: ws, userId: "u_ie_owner", role: "owner" as const };
const alice = await addMember(ws, "u_ie_alice", "editor");
const bob = await addMember(ws, "u_ie_bob", "editor");
await addMember(ws, "u_ie_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ie_owner");
const ALICE = await cookieOf("u_ie_alice");
const BOB = await cookieOf("u_ie_bob");
const VIEWER = await cookieOf("u_ie_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text };
};

const actions = [
  { name: "get_item", title: "读取", description: "", method: "GET", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" }, q: { type: "string" }, n: { type: "number" }, tags: { type: "array" } }, required: ["id"] }, effect: "read" },
  { name: "delete_item", title: "删除", description: "", method: "DELETE", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" }, force: { type: "boolean" } } }, effect: "write" },
  { name: "create_item", title: "新建", description: "", method: "POST", path: "/lists/{list}/items", input: { type: "object", properties: { list: { type: "string" }, title: { type: "string" }, meta: { type: "object" } } }, effect: "write" },
  { name: "big", title: "大", description: "", method: "GET", path: "/big", input: { type: "object", properties: {} }, effect: "read" },
  { name: "slow", title: "慢", description: "", method: "GET", path: "/slow", input: { type: "object", properties: {} }, effect: "read" },
  { name: "text", title: "文本", description: "", method: "GET", path: "/text", input: { type: "object", properties: {} }, effect: "read" },
  { name: "fail", title: "出错", description: "", method: "GET", path: "/fail", input: { type: "object", properties: {} }, effect: "read" },
  { name: "protected", title: "受保护", description: "", method: "GET", path: "/protected", input: { type: "object", properties: {} }, effect: "read" },
];
const def = (extra: any = {}) => ({
  slug: "fake",
  description: "假平台",
  baseUrl: PLATFORM + "/v1",
  auth: { type: "bearer" },
  credentialScope: "workspace",
  headers: { Accept: "application/json", "X-Client": "kumi" },
  actions,
  status: "ready",
  ...extra,
});
const oauthAuth = (tokenAuth: "body" | "basic" = "body") => ({ type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/authorize", tokenUrl: PLATFORM + "/token", scopes: ["read"], clientId: "client-id-1", tokenAuth } });
let slugN = 0;
/** 所有者建一个集成（经接口校验），可带全空间信封 */
const make = async (extra: any = {}, envelope?: object) => {
  const r = await call(OWNER, "/resources", "POST", { kind: "integration", name: "Fake " + ++slugN, data: def({ slug: `fake-${slugN}`, ...extra }), ...(envelope ? { secret: JSON.stringify(envelope) } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};
const load = (ctx: { workspaceId: string; userId: string; role: "owner" | "editor" | "member" | "viewer" }, id: string) => resource(ctx, id, "integration");
const rejects409 = async (p: Promise<unknown>) => {
  await assert.rejects(p, (e: any) => e instanceof ApiError && e.status === 409 && (e as any).code === "integration_not_connected");
};

test("路径参数替换与编码、从剩余输入里去掉；GET / DELETE 的其余输入进查询串；固定请求头", async () => {
  const id = await make({}, { token: "ws-bearer-token-123" });
  const r = await callIntegration(owner, await load(owner, id), "get_item", { id: "a b/c", q: "x y&z", n: 2, tags: ["t1", "t2"], obj: { k: 1 }, none: null });
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.equal(r.truncated, false);
  assert.deepEqual(r.data, { ok: true, method: "GET", path: "/v1/items/a%20b%2Fc" });
  const s = last();
  assert.equal(s.method, "GET");
  // 原始请求路径里是编码后的样子（/ 编成 %2F：不会多出一级路径）
  assert.deepEqual(s.query, { q: ["x y&z"], n: ["2"], tags: ["t1", "t2"], obj: ['{"k":1}'] });
  assert.equal((s.query as Record<string, unknown>).id, undefined, "路径参数不进查询串");
  assert.equal(s.headers["x-client"], "kumi");
  assert.equal(s.headers.accept, "application/json");
  assert.equal(s.headers.authorization, "Bearer ws-bearer-token-123");
  assert.equal(s.body, "");

  await callIntegration(owner, await load(owner, id), "delete_item", { id: "42", force: true });
  assert.equal(last().method, "DELETE");
  assert.equal(last().path, "/v1/items/42");
  assert.deepEqual(last().query, { force: ["true"] });
});

test("路径参数编码后的原样：%2F 与空格编码；缺参数、. / .. 一律 400；动作不存在 404", async () => {
  const id = await make({}, { token: "ws-bearer-token-123" });
  const integ = await load(owner, id);
  // 假平台记下的是没解码的 pathname
  await callIntegration(owner, integ, "get_item", { id: "a b/c" });
  assert.equal(last().path, "/v1/items/a%20b%2Fc");
  for (const bad of ["..", ".", "", undefined]) {
    await assert.rejects(callIntegration(owner, integ, "get_item", bad === undefined ? {} : { id: bad }), (e: any) => e instanceof ApiError && e.status === 400, String(bad));
  }
  await assert.rejects(callIntegration(owner, integ, "nope", {}), (e: any) => e instanceof ApiError && e.status === 404);
});

test("POST：路径参数之外的输入是 JSON 请求体", async () => {
  const id = await make({}, { token: "ws-bearer-token-123" });
  const r = await callIntegration(owner, await load(owner, id), "create_item", { list: "inbox", title: "买牛奶", meta: { p: 1 } });
  assert.equal(r.ok, true);
  const s = last();
  assert.equal(s.method, "POST");
  assert.equal(s.path, "/v1/lists/inbox/items");
  assert.match(String(s.headers["content-type"]), /application\/json/);
  assert.deepEqual(JSON.parse(s.body), { title: "买牛奶", meta: { p: 1 } });
  assert.deepEqual(s.query, {});
});

test("动作的 query：列出的参数对任何方法都进查询串（数组逐个），其余照旧；没给的不出现；api_key 查询参数照常带上", async () => {
  const qActions = [
    {
      name: "append_row",
      title: "追加行",
      description: "",
      method: "POST",
      path: "/sheets/{sheet}/values/{range}:append",
      input: { type: "object", properties: { sheet: { type: "string" }, range: { type: "string" }, valueInputOption: { type: "string" }, fields: { type: "array" }, values: { type: "array" } } },
      query: ["valueInputOption", "fields"],
      effect: "write",
    },
    { name: "put_it", title: "改", description: "", method: "PUT", path: "/things", input: { type: "object", properties: { v: { type: "string" }, name: { type: "string" } } }, query: ["v"], effect: "write" },
    { name: "get_it", title: "读", description: "", method: "GET", path: "/things", input: { type: "object", properties: { v: { type: "string" }, w: { type: "string" } } }, query: ["v"], effect: "read" },
  ];
  const id = await make({ actions: qActions, auth: { type: "api_key", in: "query", name: "key" } }, { apiKey: "ws-api-key-9876" });
  const integ = await load(owner, id);
  const r = await callIntegration(owner, integ, "append_row", { sheet: "s1", range: "Sheet1!A1", valueInputOption: "USER_ENTERED", fields: ["a", "b"], values: [["x", 1]] });
  assert.equal(r.ok, true);
  let s = last();
  assert.equal(s.method, "POST");
  assert.equal(s.path, "/v1/sheets/s1/values/Sheet1!A1:append");
  assert.deepEqual(s.query, { valueInputOption: ["USER_ENTERED"], fields: ["a", "b"], key: ["ws-api-key-9876"] });
  assert.deepEqual(JSON.parse(s.body), { values: [["x", 1]] });

  await callIntegration(owner, integ, "put_it", { name: "n" });
  s = last();
  assert.equal(s.method, "PUT");
  assert.deepEqual(s.query, { key: ["ws-api-key-9876"] }, "没给的 query 参数不出现");
  assert.deepEqual(JSON.parse(s.body), { name: "n" });

  await callIntegration(owner, integ, "get_it", { v: "1", w: "2" });
  assert.deepEqual(last().query, { v: ["1"], w: ["2"], key: ["ws-api-key-9876"] });
  assert.equal(last().body, "");
});

test("认证注入：api_key（请求头 / 查询参数）、bearer、basic、none", async () => {
  const header = await make({ auth: { type: "api_key", in: "header", name: "X-Api-Key" } }, { apiKey: "hdr-api-key-123" });
  await callIntegration(owner, await load(owner, header), "get_item", { id: "1" });
  assert.equal(last().headers["x-api-key"], "hdr-api-key-123");
  assert.equal(last().headers.authorization, undefined);

  const query = await make({ auth: { type: "api_key", in: "query", name: "api_key" } }, { apiKey: "qry-api-key-123" });
  // 输入里同名的参数不能盖掉凭据
  await callIntegration(owner, await load(owner, query), "get_item", { id: "1", api_key: "spoofed" } as any);
  assert.deepEqual(last().query.api_key, ["qry-api-key-123"]);

  const basic = await make({ auth: { type: "basic" } }, { username: "user-name", password: "pass-word-1" });
  await callIntegration(owner, await load(owner, basic), "get_item", { id: "1" });
  assert.equal(last().headers.authorization, "Basic " + Buffer.from("user-name:pass-word-1").toString("base64"));

  const none = await make({ auth: { type: "none" } });
  const r = await callIntegration(owner, await load(owner, none), "get_item", { id: "1" });
  assert.equal(r.ok, true);
  assert.equal(last().headers.authorization, undefined);
  assert.deepEqual(await connectionOf(owner, await load(owner, none)), { connected: true, scope: "workspace" });

  // 认证方式要的字段没有：当作没连接
  const empty = await make({ auth: { type: "bearer" } }, { username: "x-user-name" });
  await rejects409(callIntegration(owner, await load(owner, empty), "get_item", { id: "1" }));
});

test("非 JSON 响应原样返回文本；超过 256 KB 截断并标出 truncated", async () => {
  const id = await make({ auth: { type: "none" } });
  const integ = await load(owner, id);
  const t = await callIntegration(owner, integ, "text", {});
  assert.equal(t.data, "plain text, not json");
  const big = await callIntegration(owner, integ, "big", {});
  assert.equal(big.ok, true);
  assert.equal(big.truncated, true);
  assert.equal(typeof big.data, "string");
  assert.ok(Buffer.byteLength(big.data as string) <= 256 * 1024, "最多 256 KB");
  assert.ok((big.data as string).length > 200_000);
});

test("引擎内部取数（maxBytes）：本体取数可以读更大的单次响应（默认 8 MB，环境变量可调）；不给 maxBytes 仍是 256 KB", async () => {
  const { ENGINE_MAX_RESPONSE_BYTES, engineMaxResponseBytes, MAX_RESPONSE_BYTES } = await import("../server/integrations/engine.ts");
  assert.equal(MAX_RESPONSE_BYTES, 256 * 1024, "给模型看的工具结果仍是 256 KB");
  assert.equal(ENGINE_MAX_RESPONSE_BYTES, 8 * 1024 * 1024);
  assert.equal(engineMaxResponseBytes(), ENGINE_MAX_RESPONSE_BYTES);
  const integ = await load(owner, await make({ auth: { type: "none" } }));
  const full = await callIntegration(owner, integ, "big", {}, { maxBytes: engineMaxResponseBytes() });
  assert.equal(full.truncated, false);
  assert.equal((full.data as { blob: string }).blob.length, 300_000, "整个响应解析成 JSON");
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "100000";
  try {
    assert.equal(engineMaxResponseBytes(), 100_000);
    const cut = await callIntegration(owner, integ, "big", {}, { maxBytes: engineMaxResponseBytes() });
    assert.equal(cut.truncated, true);
    process.env.INTEGRATION_ENGINE_MAX_BYTES = "nope";
    assert.equal(engineMaxResponseBytes(), ENGINE_MAX_RESPONSE_BYTES, "不合法的值按默认");
  } finally {
    delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
  }
});

test("非 2xx：ok:false、带状态，平台错误截断并经工作空间脱敏器处理（回显的凭据被遮住）", async () => {
  const id = await make({}, { token: "ws-echoed-token-abc123" });
  const r = await callIntegration(owner, await load(owner, id), "fail", {});
  assert.equal(r.ok, false);
  assert.equal(r.status, 500);
  const text = JSON.stringify(r.data);
  assert.ok(!text.includes("ws-echoed-token-abc123"), text.slice(0, 200));
  assert.match(text, /\[已隐藏\]/);
  assert.match(text, /boom/);
  assert.ok(text.length < 6000, "错误截断");
});

test("超时（30 秒，测试里用 INTEGRATION_TIMEOUT_MS 缩短）→ 504；外部 signal 取消同样中止", async () => {
  const id = await make({ auth: { type: "none" } });
  const integ = await load(owner, id);
  const t0 = Date.now();
  await assert.rejects(callIntegration(owner, integ, "slow", {}), (e: any) => e instanceof ApiError && e.status === 504);
  assert.ok(Date.now() - t0 < 5000);
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error("用户停止")), 50);
  const t1 = Date.now();
  await assert.rejects(callIntegration(owner, integ, "slow", {}, { signal: ac.signal }));
  assert.ok(Date.now() - t1 < 350, "外部取消不等到超时");
});

test("跨主机：动作路径带 //、..、协议时调用前拒绝（定义被绕过校验时的第二道防线）", async () => {
  const id = await make({ auth: { type: "none" } });
  const integ = await load(owner, id);
  for (const path of ["//evil.example/x", "/a/../../x", "https://evil.example/x", "/a/%2e%2e/x", "x"]) {
    const forged = { ...integ, data: { ...integ.data, actions: [{ ...integ.data.actions[0], name: "forged", path }] } };
    const before = seen.length;
    await assert.rejects(callIntegration(owner, forged, "forged", { id: "1" }), (e: any) => e instanceof ApiError && e.status === 400, path);
    assert.equal(seen.length, before, `${path} 没有发出请求`);
  }
});

test("OAuth：过期前 60 秒内先刷新（clientSecret 来自全空间信封，tokenAuth=body），新 token 存回；并发只刷一次", async () => {
  oauth.refreshes = 0;
  const id = await make({ auth: oauthAuth("body"), credentialScope: "user" }, { clientSecret: "client-secret-xyz" });
  const integ = await load(owner, id);
  await setCredential(alice, id, "user", { oauth: { accessToken: "access-old-1", refreshToken: "refresh-a-1", expiresAt: Date.now() + 30_000 } });
  const [a, b, c] = await Promise.all([
    callIntegration(alice, integ, "protected", {}),
    callIntegration(alice, integ, "protected", {}),
    callIntegration(alice, integ, "protected", {}),
  ]);
  assert.equal(oauth.refreshes, 1, "并发调用只刷新一次");
  for (const r of [a, b, c]) assert.equal(r.ok, true, JSON.stringify(r));
  const form = new URLSearchParams(oauth.refreshBodies.at(-1));
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.equal(form.get("refresh_token"), "refresh-a-1");
  assert.equal(form.get("client_id"), "client-id-1");
  assert.equal(form.get("client_secret"), "client-secret-xyz");
  const env = await getCredential(alice, integ);
  assert.match(env!.oauth!.accessToken, /^access-new-/);
  assert.match(env!.oauth!.refreshToken!, /^refresh-rotated-/);
  assert.ok(env!.oauth!.expiresAt! > Date.now() + 3000_000);
  // 刷新只改每个人的凭据，不碰集成本身（工具执行前比对 updatedAt）
  assert.equal((await load(owner, id)).updatedAt, integ.updatedAt);
});

test("OAuth tokenAuth=basic：client 凭据放在 Authorization: Basic，不进表单", async () => {
  const id = await make({ auth: oauthAuth("basic") }, { clientSecret: "client-secret-basic", oauth: { accessToken: "access-old-2", refreshToken: "refresh-ws-2", expiresAt: Date.now() - 1000 } });
  const r = await callIntegration(bob, await load(bob, id), "protected", {});
  assert.equal(r.ok, true);
  assert.equal(oauth.refreshAuth.at(-1), "Basic " + Buffer.from("client-id-1:client-secret-basic").toString("base64"));
  const form = new URLSearchParams(oauth.refreshBodies.at(-1));
  assert.equal(form.get("client_secret"), null);
  // 全空间的 token 刷新后存回资产密钥列，clientSecret 保留
  const env = JSON.parse(decrypt((await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId }))!.secret));
  assert.equal(env.clientSecret, "client-secret-basic");
  assert.match(env.oauth.accessToken, /^access-new-/);
});

test("OAuth：没过期但平台返回 401 → 刷新一次再试", async () => {
  const id = await make({ auth: oauthAuth() }, { clientSecret: "client-secret-xyz", oauth: { accessToken: "access-revoked-3", refreshToken: "refresh-ws-3", expiresAt: Date.now() + 3600_000 } });
  const before = oauth.refreshes;
  const r = await callIntegration(owner, await load(owner, id), "protected", {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(oauth.refreshes, before + 1);
});

test("OAuth：刷新失败 → 标记需要重新授权、409（code integration_not_connected）；连接状态显示 needsReauth", async () => {
  const id = await make({ auth: oauthAuth(), credentialScope: "user" }, { clientSecret: "client-secret-xyz" });
  const integ = await load(owner, id);
  await setCredential(alice, id, "user", { oauth: { accessToken: "access-old-4", refreshToken: "refresh-a-4", expiresAt: Date.now() - 1 } });
  oauth.fail = true;
  try {
    await rejects409(callIntegration(alice, integ, "protected", {}));
  } finally {
    oauth.fail = false;
  }
  const conn = await connectionOf(alice, integ);
  assert.equal(conn.connected, false);
  assert.equal(conn.needsReauth, true);
  assert.equal(conn.scope, "user");
  // 再调直接 409，不再去刷新
  const n = oauth.refreshes;
  await rejects409(callIntegration(alice, integ, "protected", {}));
  assert.equal(oauth.refreshes, n);
  // 过期又没有 refresh token：同样需要重新授权
  await setCredential(alice, id, "user", { oauth: { accessToken: "access-old-5", expiresAt: Date.now() - 1 } });
  await rejects409(callIntegration(alice, integ, "protected", {}));
});

test("每个人凭据隔离：A 连了、B 没连 → B 得到 409「需要先连接」，不用 A 的、也不用全空间信封里的 token", async () => {
  // 全空间信封里故意放一个 token：每个人模式绝不回落
  const id = await make({ credentialScope: "user" }, { token: "ws-fallback-token-999" });
  const put = await call(ALICE, `/integrations/${id}/credentials`, "PUT", { scope: "user", credentials: { token: "alice-own-token-777" } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body, { connected: true, scope: "user" });
  assert.ok(!put.text.includes("alice-own-token-777"));

  const ra = await callIntegration(alice, await load(alice, id), "get_item", { id: "1" });
  assert.equal(ra.ok, true);
  assert.equal(last().headers.authorization, "Bearer alice-own-token-777");

  const before = seen.length;
  await rejects409(callIntegration(bob, await load(bob, id), "get_item", { id: "1" }));
  assert.equal(seen.length, before, "B 的调用没有发出请求");
  assert.equal(await getCredential(bob, await load(bob, id)), null);
  const viaApi = await call(BOB, `/integrations/${id}/test`, "POST", { action: "get_item", input: { id: "1" } });
  assert.equal(viaApi.status, 409);
  assert.equal(viaApi.body.code, "integration_not_connected");
  assert.match(viaApi.body.error, /Fake/);
  assert.deepEqual((await call(BOB, `/integrations/${id}/connection`)).body, { connected: false, scope: "user" });
  assert.deepEqual((await call(ALICE, `/integrations/${id}/connection`)).body, { connected: true, scope: "user" });
  // 查看者也能连自己的账号（只给自己用）
  assert.equal((await call(VIEWER, `/integrations/${id}/credentials`, "PUT", { scope: "user", credentials: { token: "viewer-token-555" } })).status, 200);
  assert.equal(await countRows("integration_credentials", { integrationId: id }), 2);
  // 清除只清自己的
  const del = await call(ALICE, `/integrations/${id}/credentials?scope=user`, "DELETE");
  assert.equal(del.status, 200);
  assert.deepEqual(del.body, { connected: false, scope: "user" });
  assert.equal(await countRows("integration_credentials", { integrationId: id }), 1);
  assert.equal(await countRows("integration_credentials", { integrationId: id, userId: "u_ie_viewer" }), 1);
  // 全空间凭据的集成不能设个人凭据
  const wsInt = await make();
  assert.equal((await call(ALICE, `/integrations/${wsInt}/credentials`, "PUT", { scope: "user", credentials: { token: "x-token-123456" } })).status, 400);
});

test("凭据接口：全空间凭据只有所有者能设 / 清；格式不对 400 且不回显；返回值与审计里没有凭据", async () => {
  const id = await make();
  assert.equal((await call(ALICE, `/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "alice-ws-token-123" } })).status, 403);
  const bad = await call(OWNER, `/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "leak-me-please-123", extra: "leak-extra-456" } });
  assert.equal(bad.status, 400);
  assert.ok(!bad.text.includes("leak-me-please-123") && !bad.text.includes("leak-extra-456"));
  assert.equal((await call(OWNER, `/integrations/${id}/credentials`, "PUT", { scope: "nope", credentials: {} })).status, 400);

  const ok = await call(OWNER, `/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "owner-ws-token-123" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body, { connected: true, scope: "workspace" });
  assert.ok(!ok.text.includes("owner-ws-token-123"));
  assert.equal((await call(VIEWER, `/integrations/${id}/connection`)).body.connected, true);
  const got = await call(VIEWER, `/resources/${id}`);
  assert.equal(got.body.hasSecret, true);
  assert.ok(!got.text.includes("owner-ws-token-123"));
  // 设凭据不改集成的修改时间（Agent 工具执行前比对）
  assert.equal(got.body.updatedAt, (await load(owner, id)).updatedAt);

  assert.equal((await call(ALICE, `/integrations/${id}/credentials?scope=workspace`, "DELETE")).status, 403);
  const cleared = await call(OWNER, `/integrations/${id}/credentials?scope=workspace`, "DELETE");
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body, { connected: false, scope: "workspace" });
  assert.equal((await call(VIEWER, `/resources/${id}`)).body.hasSecret, false);

  const rows = await findRows("audit", { workspaceId: ws });
  const set = rows.filter((r: any) => r.action === "integration.credentials.set");
  const clear = rows.filter((r: any) => r.action === "integration.credentials.clear");
  assert.ok(set.length >= 1 && clear.length >= 1);
  const dump = JSON.stringify(rows);
  for (const s of ["owner-ws-token-123", "alice-own-token-777", "viewer-token-555", "client-secret"]) assert.ok(!dump.includes(s), s);
  assert.deepEqual(JSON.parse(set.find((r: any) => r.target === id).detail), { scope: "workspace" });
});

test("OAuth 的全空间信封：所有者重设 clientSecret 时保留已有的 token", async () => {
  const id = await make({ auth: oauthAuth() }, { clientSecret: "client-secret-old", oauth: { accessToken: "access-keep-6", refreshToken: "refresh-ws-6", expiresAt: Date.now() + 3600_000 } });
  const r = await call(OWNER, `/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: { clientSecret: "client-secret-new" } });
  assert.equal(r.status, 200);
  const env = await getCredential(owner, await load(owner, id));
  assert.equal(env!.clientSecret, "client-secret-new");
  assert.equal(env!.oauth!.accessToken, "access-keep-6");
});

test("试调用接口：读集成要能看到；写操作没有 confirm:true → 400；审计只有动作与状态", async () => {
  const id = await make({}, { token: "ws-test-token-123" });
  const r = await call(VIEWER, `/integrations/${id}/test`, "POST", { action: "get_item", input: { id: "7" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.status, 200);
  assert.deepEqual(r.body.data, { ok: true, method: "GET", path: "/v1/items/7" });
  const before = seen.length;
  const w = await call(ALICE, `/integrations/${id}/test`, "POST", { action: "create_item", input: { list: "a", title: "secret title" } });
  assert.equal(w.status, 400);
  assert.equal(seen.length, before, "没有确认时不发请求");
  const w2 = await call(ALICE, `/integrations/${id}/test`, "POST", { action: "create_item", input: { list: "a", title: "secret title" }, confirm: true });
  assert.equal(w2.status, 200, JSON.stringify(w2.body));
  // 查看者不能借试调用做写操作
  assert.equal((await call(VIEWER, `/integrations/${id}/test`, "POST", { action: "create_item", input: { list: "a" }, confirm: true })).status, 403);
  assert.equal((await call(VIEWER, `/integrations/${id}/test`, "POST", { action: "nope", input: {} })).status, 404);
  // 看不到的集成：404
  const priv = await call(ALICE, "/assets/folders", "POST", { name: "私有" });
  const mine = await call(ALICE, "/resources", "POST", { kind: "integration", name: "Mine", data: def({ slug: "alice-private", auth: { type: "none" } }) });
  assert.equal((await call(ALICE, `/assets/${mine.body.id}`, "PATCH", { parentId: priv.body.id })).status, 200);
  assert.equal((await call(BOB, `/integrations/${mine.body.id}/test`, "POST", { action: "get_item", input: { id: "1" } })).status, 404);
  assert.equal((await call(BOB, `/integrations/${mine.body.id}/connection`)).status, 404);

  const audits = (await findRows("audit", { workspaceId: ws })).filter((a: any) => a.action === "integration.call");
  assert.ok(audits.length >= 2);
  for (const a of audits) {
    const d = JSON.parse(a.detail);
    assert.deepEqual(Object.keys(d).sort(), ["action", "status"]);
  }
  assert.ok(!JSON.stringify(audits).includes("secret title"));
});

test("改了 OAuth 令牌地址的主机：已存的凭据同样清掉（refresh token 与 clientSecret 不能被带去新主机）", async () => {
  const id = await make({ auth: oauthAuth(), credentialScope: "user" }, { clientSecret: "client-secret-move" });
  await setCredential(alice, id, "user", { oauth: { accessToken: "access-move-7", refreshToken: "refresh-a-7" } });
  const cur = await load(owner, id);
  const moved = { ...cur.data, auth: { ...cur.data.auth, oauth: { ...cur.data.auth.oauth, tokenUrl: "http://localhost:" + new URL(PLATFORM).port + "/token" } } };
  const r = await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: moved });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.hasSecret, false);
  assert.equal(await countRows("integration_credentials", { integrationId: id }), 0);
  void encrypt;
});

test("批量连接状态 GET /integrations/connections：只含调用者看得到的集成；每个人凭据只看自己的；全空间看信封；无需认证一律已连接；需要重新授权带出来", async () => {
  const wsConnected = await make({}, { token: "batch-ws-token-111" });
  const wsEmpty = await make();
  const perUser = await make({ credentialScope: "user" });
  const none = await make({ auth: { type: "none" } });
  const reauth = await make({ credentialScope: "user", auth: oauthAuth() });
  assert.equal((await call(ALICE, `/integrations/${perUser}/credentials`, "PUT", { scope: "user", credentials: { token: "batch-alice-222" } })).status, 200);
  // 有 token 但标了需要重新授权：直接写库（只能由服务端写入）
  await insertRow("integration_credentials", { integrationId: reauth, userId: "u_ie_alice", workspaceId: ws, secret: encrypt(JSON.stringify({ oauth: { accessToken: "batch-old-333", expiresAt: 123 }, needsReauth: true })), updatedAt: Date.now() });
  // Alice 自己的私有集成：Bob 看不到，也不该出现在他的结果里
  const priv = await call(ALICE, "/resources", "POST", { kind: "integration", name: "Private", data: def({ slug: "batch-private" }) });
  assert.equal(priv.status, 201, JSON.stringify(priv.body));
  assert.equal((await call(ALICE, `/assets/${priv.body.id}/sharing`, "PUT", { visibility: "private" })).status, 200);

  const a = await call(ALICE, "/integrations/connections");
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.deepEqual(a.body[wsConnected], { connected: true, scope: "workspace" });
  assert.deepEqual(a.body[wsEmpty], { connected: false, scope: "workspace" });
  assert.deepEqual(a.body[perUser], { connected: true, scope: "user" });
  assert.deepEqual(a.body[none], { connected: true, scope: "workspace" });
  assert.deepEqual(a.body[reauth], { connected: false, scope: "user", expiresAt: 123, needsReauth: true });
  assert.ok(priv.body.id in a.body);
  assert.ok(!a.text.includes("batch-"), "响应里没有凭据");
  // 与单个接口一致（单个接口对 OAuth 集成另带回调地址 redirectUri）
  for (const id of [wsConnected, wsEmpty, perUser, none, reauth]) {
    const { redirectUri: _uri, ...one } = (await call(ALICE, `/integrations/${id}/connection`)).body;
    assert.deepEqual(one, a.body[id]);
  }

  const b = await call(BOB, "/integrations/connections");
  assert.equal(b.status, 200);
  assert.deepEqual(b.body[perUser], { connected: false, scope: "user" }, "不用 Alice 的");
  assert.deepEqual(b.body[reauth], { connected: false, scope: "user" });
  assert.deepEqual(b.body[wsConnected], { connected: true, scope: "workspace" });
  assert.ok(!(priv.body.id in b.body), "看不到的集成不在结果里");
  // 查看者同样能查自己的
  assert.equal((await call(VIEWER, "/integrations/connections")).status, 200);
});

test("API Key：设置 / 清除凭据、发起 OAuth 只接受登录使用（403）；限定 Agent 的 Key 不能试调用；连接状态照常可读", async () => {
  const id = await make({}, { token: "ws-key-token-123" });
  const keyOf = async (agentIds: string[]) => {
    const token = "kumi_test_" + Math.random().toString(36).slice(2);
    await insertRow("api_keys", { id: "key_" + Math.random().toString(36).slice(2), workspaceId: ws, userId: "u_ie_owner", name: "k", hash: sha(token), role: "owner", agentIds: JSON.stringify(agentIds), createdAt: Date.now(), lastUsedAt: null, expiresAt: null, revokedAt: null });
    return token;
  };
  const viaKey = async (token: string, path: string, method = "GET", body?: unknown) => {
    const r = await fetch(base + "/api" + path, { method, headers: { authorization: `Bearer ${token}`, "x-workspace-id": ws, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const plain = await keyOf([]);
  const scoped = await keyOf(["agt_some_agent"]);
  for (const key of [plain, scoped]) {
    assert.equal((await viaKey(key, `/integrations/${id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "key-set-token-999" } })).status, 403);
    assert.equal((await viaKey(key, `/integrations/${id}/credentials?scope=workspace`, "DELETE")).status, 403);
    assert.equal((await viaKey(key, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" })).status, 403);
    assert.equal((await viaKey(key, `/integrations/${id}/connection`)).status, 200);
    assert.equal((await viaKey(key, `/integrations/connections`)).status, 200);
  }
  assert.equal((await getCredential(owner, await load(owner, id)))!.token, "ws-key-token-123", "凭据没被改");
  const before = seen.length;
  assert.equal((await viaKey(scoped, `/integrations/${id}/test`, "POST", { action: "get_item", input: { id: "1" } })).status, 403);
  assert.equal(seen.length, before, "限定 Agent 的 Key 没有发出请求");
  const ok = await viaKey(plain, `/integrations/${id}/test`, "POST", { action: "get_item", input: { id: "1" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test("OAuth：没有 refresh token 时平台返回 401 → 作为 ok:false 返回平台的 401，不刷新、不清 token、不标记需要重新授权", async () => {
  const id = await make({ auth: oauthAuth() }, { clientSecret: "client-secret-xyz", oauth: { accessToken: "access-norefresh-8", expiresAt: Date.now() + 3600_000 } });
  const integ = await load(owner, id);
  const before = oauth.refreshes;
  const r = await callIntegration(owner, integ, "protected", {});
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.deepEqual(r.data, { error: "invalid_token" });
  assert.equal(oauth.refreshes, before, "没有去刷新");
  const env = await getCredential(owner, integ);
  assert.equal(env!.oauth!.accessToken, "access-norefresh-8", "token 保留");
  assert.equal(env!.needsReauth, undefined);
  assert.equal((await connectionOf(owner, integ)).connected, true);
  // 快过期但还没过期、又没有 refresh token：照常用它，不提前作废
  oauth.valid.add("access-soon-8");
  await setCredential(owner, id, "workspace", { clientSecret: "client-secret-xyz", oauth: { accessToken: "access-soon-8", expiresAt: Date.now() + 20_000 } });
  assert.equal((await callIntegration(owner, await load(owner, id), "protected", {})).ok, true);
  assert.equal(oauth.refreshes, before);
  assert.equal((await getCredential(owner, integ))!.oauth!.accessToken, "access-soon-8");
  // 有 refresh token 时仍是「刷新一次再试」
  await setCredential(owner, id, "workspace", { clientSecret: "client-secret-xyz", oauth: { accessToken: "access-revoked-8", refreshToken: "refresh-ws-8", expiresAt: Date.now() + 3600_000 } });
  const again = await callIntegration(owner, await load(owner, id), "protected", {});
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(oauth.refreshes, before + 1);
});

test("参数里写了 const 的在调用时强制覆盖：传了别的值、没传都按 const 发（固定查询不能借读动作换成 mutation）", async () => {
  const FIXED = "query Orders($first: Int!, $after: String) { orders(first: $first, after: $after) { nodes { id } } }";
  const fixed = {
    name: "list_orders", title: "订单", description: "", method: "POST", path: "/graphql.json", effect: "read",
    input: { type: "object", properties: { query: { type: "string", const: FIXED }, variables: { type: "object", properties: { first: { type: "integer" }, after: { type: "string" }, mode: { type: "string", const: "safe" } } } } },
  };
  const id = await make({ actions: [...actions, fixed] }, { token: "ws-bearer-token-123" });
  const integ = await load(owner, id);
  const input = { query: "mutation { orderCancel(orderId: \"1\") { job { id } } }", variables: { first: 5, mode: "danger" } };
  await callIntegration(owner, integ, "list_orders", input);
  assert.deepEqual(JSON.parse(last().body), { query: FIXED, variables: { first: 5, mode: "safe" } });
  assert.equal(input.query.startsWith("mutation"), true, "不改调用方的输入");
  await callIntegration(owner, integ, "list_orders", { variables: { first: 1 } });
  assert.deepEqual(JSON.parse(last().body), { query: FIXED, variables: { first: 1, mode: "safe" } });
  // 试调用路由同样覆盖
  const r = await call(OWNER, `/integrations/${id}/test`, "POST", { action: "list_orders", input: { query: "mutation { x }" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(JSON.parse(last().body).query, FIXED);
});
