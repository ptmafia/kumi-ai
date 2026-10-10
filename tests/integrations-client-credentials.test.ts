/**
 * 系统集成的 OAuth2 客户端凭据（client_credentials）与自定义令牌请求头（M2-1b）：
 * 本地假「Shopify」（http.createServer，ALLOW_PRIVATE_INTEGRATIONS 放行 127.0.0.1）——
 * 令牌端点 /admin/oauth/access_token（表单 grant_type=client_credentials、client_id、client_secret，返回 access_token、scope、expires_in=86399，
 * 没有 refresh token），Admin API 只认 X-Shopify-Access-Token。覆盖：
 * 定义规则（客户端凭据不要授权地址、只能全空间凭据；令牌请求头 / 前缀的校验）、自定义令牌请求头（授权码模式也能用）、
 * 登记 Client ID / Secret 时立即换令牌、缓存、过期前续期、401 后重换一次再试、并发只换一次、令牌端点拒绝 → 需要重新填写、
 * 重新填写 Secret 清掉失效标记、不能发起授权码授权、发布检查，以及日志 / 响应 / 审计里都没有 client secret 与令牌。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "2000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows } from "./helpers/db.ts";

// ---- 日志：测试期间所有 console 输出都收下来，最后检查里面没有密钥 -------------------------
const logged: string[] = [];
for (const k of ["log", "info", "warn", "error", "debug"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" "));
    orig(...args);
  };
}

await setupTestDb("integrations-cc");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, resource } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { getCredential, setCredential, connectionOf } = await import("../server/integrations/credentials.ts");
const { integrationSchema, assertIntegrationRules } = await import("../server/integrations/schema.ts");
const { publishProblems } = await import("../server/integrations/publish.ts");
const { parse } = await import("../server/store");

// ---- 假 Shopify --------------------------------------------------------------
const SECRET_PREFIX = "shpss_cc-secret-";
const fake = {
  tokenCalls: [] as { form: URLSearchParams; auth: string }[],
  apiCalls: [] as IncomingMessage["headers"][],
  valid: new Set<string>(),
  /** 令牌端点这样回：0 正常；其他是状态码（正文回显收到的 secret） */
  tokenFail: 0,
  /** 接口对下面这么多次请求一律 401（模拟令牌被提前作废） */
  reject401: 0,
  delayMs: 0,
  expiresIn: 86399,
  n: 0,
};
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });
const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  const json = (status: number, v: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  if (u.pathname === "/admin/oauth/access_token" && req.method === "POST") {
    const form = new URLSearchParams(body);
    fake.tokenCalls.push({ form, auth: String(req.headers.authorization ?? "") });
    if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs));
    // 平台把收到的 client secret 回显在错误正文里：不能出现在任何返回给用户的内容里
    if (fake.tokenFail) return json(fake.tokenFail, { error: "shop_not_permitted", echo: form.get("client_secret") });
    if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== "shop-cid" || !String(form.get("client_secret") ?? "").startsWith(SECRET_PREFIX))
      return json(400, { error: "invalid_client", echo: form.get("client_secret") });
    const token = `shpat_cc-${++fake.n}-tok`;
    fake.valid.add(token);
    return json(200, { access_token: token, scope: "read_orders,read_products", expires_in: fake.expiresIn });
  }
  if (u.pathname === "/admin/api/2026-10/graphql.json") {
    fake.apiCalls.push(req.headers);
    const tok = String(req.headers["x-shopify-access-token"] ?? "");
    if (fake.reject401 > 0) {
      fake.reject401--;
      return json(401, { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" });
    }
    if (!fake.valid.has(tok)) return json(401, { errors: "[API] Invalid API key or access token", echo: tok });
    return json(200, { data: { shop: { name: "Kumi Test", currencyCode: "USD" } } });
  }
  json(404, {});
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const SHOP = "http://127.0.0.1:" + (platform.address() as any).port;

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

const ws = "ws_intcc";
await seedWorkspace({ workspaceId: ws, userId: "u_cc_owner", name: "CC" });
const owner = { workspaceId: ws, userId: "u_cc_owner", role: "owner" as const };
await addMember(ws, "u_cc_editor", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_cc_owner");
const EDITOR = await cookieOf("u_cc_editor");
const responses: string[] = [];
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  responses.push(text);
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text };
};

const shopifyDef = (oauth: any = {}, extra: any = {}) => ({
  slug: "shop-x",
  description: "假 Shopify",
  baseUrl: SHOP + "/admin/api/2026-10",
  auth: {
    type: "oauth2",
    oauth: { grantType: "client_credentials", tokenUrl: SHOP + "/admin/oauth/access_token", scopes: [], clientId: "", tokenHeader: "X-Shopify-Access-Token", tokenPrefix: "", ...oauth },
  },
  credentialScope: "workspace",
  headers: {},
  actions: [
    {
      name: "get_shop",
      title: "店铺",
      description: "",
      method: "POST",
      path: "/graphql.json",
      input: { type: "object", properties: { query: { type: "string", const: "query { shop { name currencyCode } }" } } },
      effect: "read",
    },
  ],
  status: "draft",
  ...extra,
});
let slugN = 0;
const make = async (oauth: any = {}, extra: any = {}) => {
  const r = await call(OWNER, "/resources", "POST", { kind: "integration", name: "Shop " + ++slugN, data: shopifyDef(oauth, { slug: `shop-${slugN}`, ...extra }) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};
const load = (id: string) => resource(owner, id, "integration");
const wsEnvelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};
/** 所有者登记 Client ID 与 Client Secret（集成详情「认证与连接」第 2 步） */
const register = (id: string, secret: string, clientId = "shop-cid") => call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId, clientSecret: secret });
const usedSecrets: string[] = [];
const secretFor = (name: string) => {
  const s = SECRET_PREFIX + name + "-0123456789";
  usedSecrets.push(s);
  return s;
};

// ---- 定义规则 ------------------------------------------------------------------
const rules = (data: any) => assertIntegrationRules(parse(integrationSchema, data) as any);

test("定义：客户端凭据不要授权地址；只能全空间凭据；令牌请求头不能用保留头、不能和固定头 / 额外请求头重名；前缀只能是一个词", () => {
  const ok = parse(integrationSchema, shopifyDef()) as any;
  assert.equal(ok.auth.oauth.grantType, "client_credentials");
  assert.equal(ok.auth.oauth.authorizeUrl, "");
  assert.doesNotThrow(() => rules(shopifyDef()));
  // 默认仍是授权码模式，要授权地址
  const code = parse(integrationSchema, shopifyDef({ grantType: undefined, authorizeUrl: SHOP + "/authorize" })) as any;
  assert.equal(code.auth.oauth.grantType, "authorization_code");
  assert.throws(() => rules(shopifyDef({ grantType: "authorization_code" })), (e: any) => e.status === 400);
  assert.throws(() => rules(shopifyDef({}, { credentialScope: "user" })), (e: any) => e.status === 400 && /全空间|工作空间/.test(e.message));
  for (const bad of ["Host", "Cookie", "Content-Type", "X-Amz-Date", "bad header"]) assert.throws(() => rules(shopifyDef({ tokenHeader: bad })), (e: any) => e.status === 400, bad);
  assert.doesNotThrow(() => rules(shopifyDef({ tokenHeader: "Authorization", tokenPrefix: "token" })));
  assert.throws(() => rules(shopifyDef({}, { headers: { "x-shopify-access-token": "x" } })), (e: any) => e.status === 400);
  assert.throws(() => rules(shopifyDef({}, { secretHeaders: [{ name: "X-Shopify-Access-Token" }] })), (e: any) => e.status === 400);
  for (const bad of ["Bearer x", "a:b", "x".repeat(41)]) assert.throws(() => rules(shopifyDef({ tokenPrefix: bad })), (e: any) => e.status === 400, bad);
});

// ---- 自定义令牌请求头 ------------------------------------------------------------
test("自定义令牌请求头：授权码模式的 token 也能放进 X-Shopify-Access-Token（不带前缀、不发 Authorization）；默认仍是 Authorization: Bearer", async () => {
  const id = await make({ grantType: "authorization_code", authorizeUrl: SHOP + "/authorize", clientId: "shop-cid" });
  fake.valid.add("code-flow-token");
  await setCredential(owner, id, "workspace", { oauth: { accessToken: "code-flow-token", expiresAt: Date.now() + 3600_000 } });
  const r = await callIntegration(owner, await load(id), "get_shop", {});
  assert.equal(r.ok, true, JSON.stringify(r));
  const h = fake.apiCalls.at(-1)!;
  assert.equal(h["x-shopify-access-token"], "code-flow-token");
  assert.equal(h.authorization, undefined);

  // 前缀：Authorization: token <令牌>（GitHub 旧写法那种）
  const id2 = await make({ grantType: "authorization_code", authorizeUrl: SHOP + "/authorize", clientId: "shop-cid", tokenHeader: "Authorization", tokenPrefix: "token" });
  await setCredential(owner, id2, "workspace", { oauth: { accessToken: "code-flow-token", expiresAt: Date.now() + 3600_000 } });
  await callIntegration(owner, await load(id2), "get_shop", {});
  assert.equal(fake.apiCalls.at(-1)!.authorization, "token code-flow-token");

  // 没写 tokenHeader / tokenPrefix：Authorization: Bearer
  const id3 = await make({ grantType: "authorization_code", authorizeUrl: SHOP + "/authorize", clientId: "shop-cid", tokenHeader: undefined, tokenPrefix: undefined });
  await setCredential(owner, id3, "workspace", { oauth: { accessToken: "code-flow-token", expiresAt: Date.now() + 3600_000 } });
  await callIntegration(owner, await load(id3), "get_shop", {});
  assert.equal(fake.apiCalls.at(-1)!.authorization, "Bearer code-flow-token");
  assert.equal(fake.apiCalls.at(-1)!["x-shopify-access-token"], undefined);
});

// ---- 客户端凭据 --------------------------------------------------------------------
test("登记 Client ID 与 Secret 时立即换令牌：表单带 grant_type / client_id / client_secret；存下 token 与 24 小时有效期；连接状态已连接", async () => {
  const id = await make();
  const before = await call(OWNER, `/integrations/${id}/connection`);
  assert.equal(before.body.connected, false);
  assert.equal(before.body.setupRequired, true);
  // 客户端凭据不需要回调地址
  assert.equal(before.body.redirectUri, undefined);
  const secret = secretFor("register");
  const n = fake.tokenCalls.length;
  const r = await register(id, secret);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.connected, true);
  assert.equal(r.body.redirectUri, undefined);
  assert.equal(fake.tokenCalls.length - n, 1);
  const form = fake.tokenCalls.at(-1)!.form;
  assert.equal(form.get("grant_type"), "client_credentials");
  assert.equal(form.get("client_id"), "shop-cid");
  assert.equal(form.get("client_secret"), secret);
  // scopes 是空的：不带 scope 参数（Shopify 的权限在开发者后台配）
  assert.equal(form.has("scope"), false);
  const env = await wsEnvelope(id);
  assert.equal(env.clientSecret, secret);
  assert.match(env.oauth.accessToken, /^shpat_cc-/);
  assert.equal(env.oauth.refreshToken, undefined);
  assert.ok(Math.abs(env.oauth.expiresAt - (Date.now() + 86399_000)) < 10_000);
  const ok = await callIntegration(owner, await load(id), "get_shop", {});
  assert.equal(ok.ok, true);
  assert.equal(fake.apiCalls.at(-1)!["x-shopify-access-token"], env.oauth.accessToken);
});

test("缓存：连续调用不再换令牌；快过期（60 秒内）先换新的再调用", async () => {
  const id = await make();
  await register(id, secretFor("cache"));
  const integ = await load(id);
  const n = fake.tokenCalls.length;
  for (let i = 0; i < 3; i++) assert.equal((await callIntegration(owner, integ, "get_shop", {})).ok, true);
  assert.equal(fake.tokenCalls.length, n, "有效期内不换令牌");
  // 快过期
  const env = await getCredential(owner, integ);
  const old = env!.oauth!.accessToken;
  await setCredential(owner, id, "workspace", { clientSecret: env!.clientSecret, oauth: { ...env!.oauth!, expiresAt: Date.now() + 30_000 } });
  const r = await callIntegration(owner, integ, "get_shop", {});
  assert.equal(r.ok, true);
  assert.equal(fake.tokenCalls.length - n, 1);
  const fresh = (await getCredential(owner, integ))!.oauth!;
  assert.notEqual(fresh.accessToken, old);
  assert.equal(fake.apiCalls.at(-1)!["x-shopify-access-token"], fresh.accessToken);
  assert.ok(fresh.expiresAt! > Date.now() + 86_000_000);
});

test("没有令牌（只填了 Secret）：第一次调用时换令牌；并发调用只换一次", async () => {
  const id = await make({ clientId: "shop-cid" });
  await setCredential(owner, id, "workspace", { clientSecret: secretFor("lazy") });
  const integ = await load(id);
  assert.equal((await connectionOf(owner, integ)).connected, true);
  const n = fake.tokenCalls.length;
  fake.delayMs = 120;
  try {
    const out = await Promise.all([0, 1, 2].map(() => callIntegration(owner, integ, "get_shop", {})));
    for (const r of out) assert.equal(r.ok, true);
  } finally {
    fake.delayMs = 0;
  }
  assert.equal(fake.tokenCalls.length - n, 1, "并发只换一次令牌");
});

test("401：令牌被提前作废时重新换一次再试；再 401 就把平台的 401 交回，不无限重试", async () => {
  const id = await make();
  await register(id, secretFor("401"));
  const integ = await load(id);
  const n = fake.tokenCalls.length;
  fake.reject401 = 1;
  const r = await callIntegration(owner, integ, "get_shop", {});
  assert.equal(r.ok, true);
  assert.equal(fake.tokenCalls.length - n, 1);
  fake.reject401 = 5;
  const apiBefore = fake.apiCalls.length;
  const r2 = await callIntegration(owner, integ, "get_shop", {});
  fake.reject401 = 0;
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 401);
  assert.equal(fake.tokenCalls.length - n, 2, "只多换一次");
  assert.equal(fake.apiCalls.length - apiBefore, 2, "只重试一次");
  // 401 不算凭据失效
  assert.equal((await connectionOf(owner, integ)).needsReauth, undefined);
});

test("令牌端点拒绝：登记时报错（不带 secret 与正文）、标记需要重新填写；调用 409；重新填对 Secret 后恢复", async () => {
  const id = await make();
  const bad = secretFor("rejected");
  fake.tokenFail = 400;
  let r;
  try {
    r = await register(id, bad);
  } finally {
    fake.tokenFail = 0;
  }
  assert.ok(r.status >= 400, r.text);
  assert.ok(!r.text.includes(bad));
  assert.ok(!r.text.includes("shop_not_permitted"));
  const integ = await load(id);
  const conn = await connectionOf(owner, integ);
  assert.equal(conn.connected, false);
  assert.equal(conn.needsReauth, true);
  // Client ID 与 Secret 都留着（只是换不到令牌）
  assert.equal((await wsEnvelope(id)).clientSecret, bad);
  await assert.rejects(callIntegration(owner, integ, "get_shop", {}), (e: any) => e.status === 409 && e.code === "integration_not_connected");
  const good = secretFor("fixed");
  const r2 = await register(id, good);
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.body.connected, true);
  assert.equal(r2.body.needsReauth, undefined);
  assert.equal((await callIntegration(owner, await load(id), "get_shop", {})).ok, true);
});

test("平台临时出错（5xx）：调用 502，不标记需要重新填写", async () => {
  const id = await make({ clientId: "shop-cid" });
  await setCredential(owner, id, "workspace", { clientSecret: secretFor("5xx") });
  const integ = await load(id);
  fake.tokenFail = 503;
  try {
    await assert.rejects(callIntegration(owner, integ, "get_shop", {}), (e: any) => e.status === 502);
  } finally {
    fake.tokenFail = 0;
  }
  assert.equal((await connectionOf(owner, integ)).needsReauth, undefined);
});

test("客户端凭据不能发起授权码授权；编辑者不能登记 Client Secret；断开后调用 409", async () => {
  const id = await make();
  const s = await call(OWNER, `/integrations/${id}/oauth/start`, "POST", { scope: "workspace" });
  assert.equal(s.status, 400);
  assert.equal((await call(EDITOR, `/integrations/${id}/oauth-app`, "PUT", { clientId: "shop-cid", clientSecret: secretFor("editor") })).status, 403);
  await register(id, secretFor("disconnect"));
  assert.equal((await call(OWNER, `/integrations/${id}/credentials?scope=workspace`, "DELETE")).status, 200);
  await assert.rejects(callIntegration(owner, await load(id), "get_shop", {}), (e: any) => e.status === 409);
});

test("发布检查：没登记 Client ID、没填 Secret 都不能发布；填好后可以", async () => {
  const id = await make();
  const p1 = await publishProblems(owner, await load(id));
  assert.ok(p1.problems.some((x) => /Client ID/.test(x)));
  await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "shop-cid" });
  const p2 = await publishProblems(owner, await load(id));
  assert.ok(p2.problems.some((x) => /Client Secret/.test(x)), JSON.stringify(p2));
  await register(id, secretFor("publish"));
  const p3 = await publishProblems(owner, await load(id));
  assert.deepEqual(p3.problems, []);
});

test("日志、接口响应与审计里都没有 client secret 与访问令牌", async () => {
  const audits = JSON.stringify(await findRows("audit", { workspaceId: ws }));
  const logs = logged.join("\n");
  const said = responses.join("\n");
  assert.ok(usedSecrets.length > 5);
  for (const s of usedSecrets) {
    assert.ok(!logs.includes(s), "日志里出现了 client secret");
    assert.ok(!said.includes(s), "接口响应里出现了 client secret");
    assert.ok(!audits.includes(s), "审计里出现了 client secret");
  }
  for (const s of fake.valid) {
    assert.ok(!logs.includes(s), "日志里出现了访问令牌");
    assert.ok(!said.includes(s), "接口响应里出现了访问令牌");
    assert.ok(!audits.includes(s), "审计里出现了访问令牌");
  }
});
