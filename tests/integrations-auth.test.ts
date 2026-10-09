/**
 * 系统集成的额外密钥请求头与 AWS SigV4 认证（docs/superpowers/plans/2026-10-08-integration-auth.md）：
 * - 定义：secretHeaders 的保留头 / 重名 / 和固定头冲突，aws_sigv4 要区域与服务、区域与基础地址一致，固定头里放密钥时提示改用 secretHeaders；
 * - 凭据：额外请求头逐个合并（空串清除），重填主凭据保留请求头，连接状态只有「已配置 / 未配置」，范围规则（全空间要所有者、共享头由所有者填）；
 * - 调用：每次都带上额外请求头（和 Bearer / OAuth / 无认证组合），必填没填 409，输入里同名参数盖不掉；
 * - SigV4 端到端：假 AWS 服务端用独立实现（aws4）按收到的请求重算签名，GET 查询串（空格、中文、重复键）、POST 请求体（中文）、
 *   路径参数（特殊字符）、Session Token、额外请求头一起签；篡改请求体后签名对不上（核对方法本身有效）；
 * - 四条调用路径（试调用、Agent 工具、应用 integrations.call、确认卡预览的 lookups）都走新认证；
 * - 密钥不出现在响应、审计、运行事件、日志里（平台回显的错误已脱敏）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "2000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, type TableName } from "./helpers/db.ts";

const aws4: any = createRequire(import.meta.url)("aws4");

await setupTestDb("integrations-auth");
await import("../server/assets/hooks");
const { addMember, startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
const cf = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const { sha, resource, now, ApiError } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { setCredential, setCredentialHeaders, connectionOf, connectionsOf } = await import("../server/integrations/credentials.ts");
const { assertIntegrationRules, integrationSchema, credentialEnvelopeSchema } = await import("../server/integrations/schema.ts");
const { workspaceRedactor } = await import("../server/redact.ts");
const { compileTools } = await import("../server/engine/tools");
const { integrationPreview } = await import("../server/engine/cards/preview.ts");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { defaultAgent } = await import("../shared/types");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";


// ---- 日志：测试期间所有 console 输出都收下来，最后检查里面没有密钥 -------------------------
const logged: string[] = [];
for (const k of ["log", "info", "warn", "error", "debug"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" "));
    orig(...args);
  };
}

// ---- 假 AWS / 假平台 ---------------------------------------------------------
const AWS = { accessKeyId: "AKIAKUMITESTKEY12345", secretAccessKey: "kumi/Test+Secret/Access/Key/0123456789ab", sessionToken: "FwoGZXIvYXdzEKumiSessionToken0123456789" };
const DEV_TOKEN = "dev-token-kumi-0123456789";
type Seen = { method: string; url: string; path: string; query: [string, string][]; headers: IncomingMessage["headers"]; body: string; verified?: boolean };
const seen: Seen[] = [];
const last = () => seen[seen.length - 1];
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });

/**
 * 用 aws4（独立实现）按收到的请求重算 Authorization：只取 SignedHeaders 里列出的头，日期用 X-Amz-Date，
 * 请求体用收到的原文——签名对上就说明发出去的路径、查询串、请求头、请求体与签的完全一致。
 */
function verifySigV4(req: IncomingMessage, body: string, region: string, service: string, creds: { accessKeyId: string; secretAccessKey: string; sessionToken?: string }): boolean {
  const auth = String(req.headers.authorization ?? "");
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(auth);
  if (!m || m[1] !== creds.accessKeyId || m[3] !== region || m[4] !== service) return false;
  const signed = m[5].split(";");
  if (!signed.includes("host") || !signed.includes("x-amz-date")) return false;
  const headers: Record<string, string> = {};
  for (const h of signed) {
    const v = req.headers[h];
    if (v === undefined) return false;
    headers[h] = Array.isArray(v) ? v.join(",") : v;
  }
  const signer = new aws4.RequestSigner({ host: req.headers.host, path: req.url, method: req.method, headers, body, service, region, doNotModifyHeaders: true }, creds);
  signer.datetime = String(req.headers["x-amz-date"]);
  return signer.authHeader() === auth;
}

const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  const s: Seen = { method: req.method!, url: req.url!, path: u.pathname, query: [...u.searchParams.entries()], headers: req.headers, body };
  seen.push(s);
  const json = (status: number, v: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  if (u.pathname.startsWith("/aws/")) {
    s.verified = verifySigV4(req, body, "us-east-1", "ses", AWS);
    if (!s.verified) return json(403, { message: "The request signature we calculated does not match the signature you provided." });
    if (u.pathname === "/aws/v2/echo-fail")
      // 平台把收到的凭据回显在错误里
      return json(400, { message: "bad", echo: { token: req.headers["x-amz-security-token"], dev: req.headers["developer-token"] } });
    return json(200, { ok: true, method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: body ? JSON.parse(body) : null });
  }
  if (u.pathname === "/v1/echo-fail") return json(500, { error: "boom", echo: String(req.headers["developer-token"] ?? "") });
  json(200, { ok: true, method: req.method, path: u.pathname, devToken: req.headers["developer-token"] === DEV_TOKEN });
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
  await cf.close();
  await teardownTestDb();
});

const ws = "ws_intauth";
await seedWorkspace({ workspaceId: ws, userId: "u_iau_owner", name: "IAU" });
const owner: Context = { workspaceId: ws, userId: "u_iau_owner", role: "owner" };
const alice = await addMember(ws, "u_iau_alice", "editor");
const bob = await addMember(ws, "u_iau_bob", "editor");
await addMember(ws, "u_iau_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_iau_owner");
const ALICE = await cookieOf("u_iau_alice");
const VIEWER = await cookieOf("u_iau_viewer");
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
  { name: "get_item", title: "读取", description: "", method: "GET", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" }, q: { type: "string" }, tags: { type: "array" } }, required: ["id"] }, effect: "read" },
  { name: "create_item", title: "新建", description: "", method: "POST", path: "/items", input: { type: "object", properties: { title: { type: "string" } } }, effect: "write" },
  { name: "echo_fail", title: "出错", description: "", method: "GET", path: "/echo-fail", input: { type: "object", properties: {} }, effect: "read" },
];
const sesActions = [
  { name: "get_account", title: "账户", description: "", method: "GET", path: "/v2/email/account", input: { type: "object", properties: {} }, effect: "read" },
  {
    name: "list_identities",
    title: "列出发件身份",
    description: "",
    method: "GET",
    path: "/v2/email/identities/{name}",
    input: { type: "object", properties: { name: { type: "string" }, PageSize: { type: "number" }, NextToken: { type: "string" }, tags: { type: "array" } } },
    effect: "read",
  },
  {
    name: "send_email",
    title: "发邮件",
    description: "",
    method: "POST",
    path: "/v2/email/outbound-emails",
    input: { type: "object", properties: { FromEmailAddress: { type: "string" }, Destination: { type: "object" }, Content: { type: "object" }, mode: { type: "string" } } },
    query: ["mode"],
    effect: "write",
    preview: {
      component: "email",
      fields: { subject: "/Content/Simple/Subject/Data", text: "/Content/Simple/Body/Text/Data", fromAddress: "/FromEmailAddress", fromName: "lookup:acct#/path" },
      lookups: [{ id: "acct", action: "get_account" }],
    },
  },
  { name: "echo_fail", title: "出错", description: "", method: "GET", path: "/v2/echo-fail", input: { type: "object", properties: {} }, effect: "read" },
];
let n = 0;
const make = async (data: any, envelope?: object) => {
  n++;
  const r = await call(OWNER, "/resources", "POST", {
    kind: "integration",
    name: "Auth " + n,
    data: { slug: `auth-${n}`, description: "", baseUrl: PLATFORM + "/v1", auth: { type: "bearer" }, credentialScope: "workspace", headers: {}, actions, status: "ready", ...data },
    ...(envelope ? { secret: JSON.stringify(envelope) } : {}),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; name: string; updatedAt: number };
};
const sesDef = (extra: any = {}) => ({ baseUrl: PLATFORM + "/aws", auth: { type: "aws_sigv4", aws: { region: "us-east-1", service: "ses" } }, actions: sesActions, ...extra });
const load = (ctx: Context, id: string) => resource(ctx, id, "integration") as any;
const rejects409 = (p: Promise<unknown>, re?: RegExp) =>
  assert.rejects(p, (e: any) => e instanceof ApiError && e.status === 409 && e.code === "integration_not_connected" && (!re || re.test(e.message)));

// ---- 定义 -------------------------------------------------------------------
const rules = (data: any) => () => assertIntegrationRules(integrationSchema.parse({ slug: "x-1", baseUrl: "https://api.example.com", auth: { type: "bearer" }, actions: [], ...data }) as any);

test("定义：secretHeaders 不能用保留头、不能重名、不能和固定头 / API Key 头冲突；固定头里放密钥时提示改用 secretHeaders", () => {
  for (const name of ["Authorization", "host", "Cookie", "Content-Type", "X-Amz-Date", "x-amz-security-token", "Proxy-Authorization", "Content-Length"])
    assert.throws(rules({ secretHeaders: [{ name }] }), (e: any) => e.status === 400 && /不能用/.test(e.message), name);
  assert.throws(rules({ secretHeaders: [{ name: "developer-token" }, { name: "Developer-Token" }] }), /重复/);
  assert.throws(rules({ headers: { "X-Client": "kumi" }, secretHeaders: [{ name: "x-client" }] }), /固定请求头重名/);
  assert.throws(rules({ auth: { type: "api_key", in: "header", name: "X-Api-Key" }, secretHeaders: [{ name: "x-api-key" }] }), /API Key/);
  assert.throws(rules({ secretHeaders: [{ name: "bad header" }] }), /请求头名只能用字母、数字和 -/);
  assert.throws(rules({ secretHeaders: Array.from({ length: 11 }, (_, i) => ({ name: `h-${i}` })) }));
  assert.throws(rules({ headers: { "developer-token": "abc" } }), /secretHeaders/);
  assert.doesNotThrow(rules({ auth: { type: "oauth2", oauth: { authorizeUrl: "https://a.example.com/o", tokenUrl: "https://a.example.com/t", clientId: "" } }, secretHeaders: [{ name: "developer-token", description: "Google Ads 的 developer token", shared: true }] }));
});

test("定义：aws_sigv4 要写区域与服务；区域与 amazonaws.com 基础地址里的区域要一致", () => {
  assert.throws(rules({ baseUrl: "https://email.us-east-1.amazonaws.com", auth: { type: "aws_sigv4" } }), /区域与服务名/);
  assert.throws(rules({ baseUrl: "https://email.us-east-1.amazonaws.com", auth: { type: "aws_sigv4", aws: { region: "eu-west-1", service: "ses" } } }), /对不上/);
  assert.throws(rules({ baseUrl: "https://email.us-east-1.amazonaws.com", auth: { type: "aws_sigv4", aws: { region: "US East", service: "ses" } } }));
  assert.doesNotThrow(rules({ baseUrl: "https://email.us-east-1.amazonaws.com", auth: { type: "aws_sigv4", aws: { region: "us-east-1", service: "ses" } } }));
  assert.doesNotThrow(rules({ baseUrl: "https://ses-proxy.example.com", auth: { type: "aws_sigv4", aws: { region: "ap-northeast-1", service: "ses" } } }));
});

test("凭据信封：aws 与 headers 字段；请求头的值不能有换行；未知字段拒绝", () => {
  const ok = credentialEnvelopeSchema.parse({ aws: { accessKeyId: "AK", secretAccessKey: "SK" }, headers: { "Developer-Token": "v" } });
  assert.deepEqual(ok.headers, { "developer-token": "v" });
  assert.equal(credentialEnvelopeSchema.safeParse({ headers: { "x-a": "v\r\nInjected: 1" } }).success, false);
  assert.equal(credentialEnvelopeSchema.safeParse({ aws: { accessKeyId: "AK" } }).success, false);
  assert.equal(credentialEnvelopeSchema.safeParse({ aws: { accessKeyId: "AK", secretAccessKey: "SK", region: "x" } }).success, false);
});

// ---- 凭据与连接状态 -----------------------------------------------------------
test("额外请求头：所有者逐个设置（空串清除），连接状态只有已配置 / 未配置；必填没填算没连接；重填主凭据保留请求头", async () => {
  const integ = await make({ secretHeaders: [{ name: "developer-token", description: "开发者令牌" }, { name: "x-optional", required: false }] }, { token: "bearer-token-abc" });
  let c = await call(OWNER, `/integrations/${integ.id}/connection`);
  assert.deepEqual(c.body, { connected: false, scope: "workspace", headers: { "developer-token": false, "x-optional": false }, authorized: true });

  // 编辑者、查看者不能设全空间的请求头；没声明的头 400
  assert.equal((await call(ALICE, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": "x" } })).status, 403);
  assert.equal((await call(VIEWER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": "x" } })).status, 403);
  assert.equal((await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "x-unknown": "x" } })).status, 400);
  assert.equal((await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": "a\nb" } })).status, 400);

  const set = await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "Developer-Token": DEV_TOKEN } });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual(set.body, { connected: true, scope: "workspace", headers: { "developer-token": true, "x-optional": false }, authorized: true });
  assert.ok(!set.text.includes(DEV_TOKEN));
  // 所有角色看到的都只是是否
  c = await call(VIEWER, `/integrations/${integ.id}/connection`);
  assert.deepEqual(c.body.headers, { "developer-token": true, "x-optional": false });
  const all = await call(VIEWER, `/integrations/connections`);
  assert.deepEqual(all.body[integ.id].headers, { "developer-token": true, "x-optional": false });
  assert.ok(!all.text.includes(DEV_TOKEN));
  // 读资源也拿不到值
  assert.ok(!(await call(OWNER, `/resources/${integ.id}`)).text.includes(DEV_TOKEN));

  // 重填主凭据（没给 headers）：请求头保留，token 换成新的
  await call(OWNER, `/integrations/${integ.id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "bearer-token-new" } });
  await callIntegration(owner, await load(owner, integ.id), "get_item", { id: "1" });
  assert.equal(last().headers["developer-token"], DEV_TOKEN);
  assert.equal(last().headers.authorization, "Bearer bearer-token-new");
  assert.equal(last().headers["x-optional"], undefined, "选填没填就不带");

  // 空串清除
  const cleared = await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": "" } });
  assert.deepEqual(cleared.body.headers, { "developer-token": false, "x-optional": false });
  assert.equal(cleared.body.connected, false);
  const before = seen.length;
  await rejects409(callIntegration(owner, await load(owner, integ.id), "get_item", { id: "1" }), /developer-token/);
  assert.equal(seen.length, before, "必填请求头没填时不发请求");

  // 审计只记头名
  const audits = (await findRows("audit", { workspaceId: ws })).filter((a: any) => a.action === "integration.credentials.headers");
  assert.ok(audits.length >= 2);
  assert.deepEqual(JSON.parse(audits[0].detail).scope, "workspace");
  assert.ok(!JSON.stringify(audits).includes(DEV_TOKEN));
});

test("每个人凭据的集成：共享请求头由所有者在全空间填一份，大家共用；非共享的每人各填各的；范围不对 400", async () => {
  const integ = await make({ credentialScope: "user", secretHeaders: [{ name: "developer-token", shared: true }, { name: "x-user-key" }] });
  await setCredential(alice, integ.id, "user", { token: "alice-token-1" });
  // alice 不能填共享头；所有者不能在全空间填每个人的头
  assert.equal((await call(ALICE, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "user", headers: { "developer-token": "x" } })).status, 400);
  assert.equal((await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "x-user-key": "x" } })).status, 400);
  assert.equal((await call(OWNER, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "workspace", headers: { "developer-token": DEV_TOKEN } })).status, 200);
  let c = await connectionOf(alice, await load(alice, integ.id));
  assert.deepEqual(c, { connected: false, scope: "user", headers: { "developer-token": true, "x-user-key": false }, authorized: true }, "主凭据有了、请求头没填齐");
  assert.equal((await call(ALICE, `/integrations/${integ.id}/credentials/headers`, "PUT", { scope: "user", headers: { "x-user-key": "alice-user-key-1" } })).status, 200);
  c = await connectionOf(alice, await load(alice, integ.id));
  assert.equal(c.connected, true);
  const batch = await connectionsOf(alice, [await load(alice, integ.id)]);
  assert.deepEqual(batch[integ.id], c);
  // bob 没连接：共享头填了也没用，他自己的不全
  const cb = await connectionOf(bob, await load(bob, integ.id));
  assert.deepEqual(cb, { connected: false, scope: "user", headers: { "developer-token": true, "x-user-key": false }, authorized: false });

  await callIntegration(alice, await load(alice, integ.id), "get_item", { id: "1" });
  assert.equal(last().headers["developer-token"], DEV_TOKEN);
  assert.equal(last().headers["x-user-key"], "alice-user-key-1");
  assert.equal(last().headers.authorization, "Bearer alice-token-1");
  await rejects409(callIntegration(bob, await load(bob, integ.id), "get_item", { id: "1" }));
});

test("组合：无认证 + 额外请求头、OAuth + developer-token（Google Ads 的样子）；输入里同名参数盖不掉请求头", async () => {
  const none = await make({ auth: { type: "none" }, secretHeaders: [{ name: "x-api-secret" }] });
  assert.deepEqual(await connectionOf(owner, await load(owner, none.id)), { connected: false, scope: "workspace", headers: { "x-api-secret": false }, authorized: true });
  await rejects409(callIntegration(owner, await load(owner, none.id), "get_item", { id: "1" }));
  await setCredentialHeaders(owner, none.id, "workspace", { "x-api-secret": "none-secret-123456" });
  assert.equal((await connectionOf(owner, await load(owner, none.id))).connected, true);
  await callIntegration(owner, await load(owner, none.id), "get_item", { id: "1", "x-api-secret": "spoof" } as any);
  assert.equal(last().headers["x-api-secret"], "none-secret-123456");
  assert.equal(last().headers.authorization, undefined);

  const ads = await make(
    {
      auth: { type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/authorize", tokenUrl: PLATFORM + "/token", scopes: ["https://www.googleapis.com/auth/adwords"], clientId: "cid", tokenAuth: "body" } },
      headers: { "login-customer-id": "1234567890" },
      secretHeaders: [{ name: "developer-token", description: "Google Ads API Center 里的 developer token" }],
    },
    { clientSecret: "client-secret-xyz", oauth: { accessToken: "ads-access-token-1" } },
  );
  await setCredentialHeaders(owner, ads.id, "workspace", { "developer-token": DEV_TOKEN });
  const r = await callIntegration(owner, await load(owner, ads.id), "create_item", { title: "活动" });
  assert.equal(r.ok, true);
  assert.equal(last().headers.authorization, "Bearer ads-access-token-1");
  assert.equal(last().headers["developer-token"], DEV_TOKEN);
  assert.equal(last().headers["login-customer-id"], "1234567890");
  // 设请求头没有动 OAuth token 与 clientSecret
  const { getCredential } = await import("../server/integrations/credentials.ts");
  const env = await getCredential(owner, await load(owner, ads.id));
  assert.equal(env?.clientSecret, "client-secret-xyz");
  assert.equal(env?.oauth?.accessToken, "ads-access-token-1");

  // 平台把 developer token 回显在错误里：返回前脱敏
  const fail = await callIntegration(owner, await load(owner, ads.id), "echo_fail", {});
  assert.equal(fail.ok, false);
  assert.ok(!JSON.stringify(fail.data).includes(DEV_TOKEN), JSON.stringify(fail.data));
});

// ---- SigV4 端到端 ---------------------------------------------------------------
test("SigV4：假 AWS 服务端用 aws4 重算签名——GET 查询串（空格、中文、重复键、特殊字符）、路径参数、POST 中文请求体、Session Token、额外请求头一起签", async () => {
  const ses = await make(sesDef({ secretHeaders: [{ name: "x-kumi-tenant" }], headers: { "X-Api-Version": "2019-09-27" } }));
  // 没有 AWS 凭据：未连接
  assert.deepEqual(await connectionOf(owner, await load(owner, ses.id)), { connected: false, scope: "workspace", headers: { "x-kumi-tenant": false }, authorized: false });
  const put = await call(OWNER, `/integrations/${ses.id}/credentials`, "PUT", { scope: "workspace", credentials: { aws: AWS } });
  assert.equal(put.status, 200, put.text);
  assert.ok(!put.text.includes(AWS.secretAccessKey));
  await setCredentialHeaders(owner, ses.id, "workspace", { "x-kumi-tenant": "tenant-secret-0001" });
  assert.equal((await connectionOf(owner, await load(owner, ses.id))).connected, true);

  const integ = await load(owner, ses.id);
  let r = await callIntegration(owner, integ, "get_account", {});
  assert.equal(r.ok, true, JSON.stringify(r.data));
  assert.equal(last().verified, true);
  assert.equal(last().headers["x-amz-security-token"], AWS.sessionToken);
  assert.match(String(last().headers["x-amz-date"]), /^\d{8}T\d{6}Z$/);
  const signedHeaders = /SignedHeaders=([^,]+)/.exec(String(last().headers.authorization))![1].split(";");
  for (const h of ["host", "x-amz-date", "x-amz-security-token", "x-kumi-tenant", "x-api-version", "accept"]) assert.ok(signedHeaders.includes(h), `${h} 要签进去：${signedHeaders}`);

  r = await callIntegration(owner, integ, "list_identities", { name: "a b/c!*'()ü", PageSize: 10, NextToken: "tok en+/=中文", tags: ["z", "a", "a"] });
  assert.equal(r.ok, true, JSON.stringify(r.data));
  assert.equal(last().verified, true);
  // 发出去的是严格编码（空格 %20，! * ' ( ) 也编码）
  assert.ok(last().url.startsWith("/aws/v2/email/identities/a%20b%2Fc%21%2A%27%28%29%C3%BC?"), last().url);
  assert.ok(!last().url.includes("+"), last().url);
  assert.deepEqual((r.data as any).query.NextToken, "tok en+/=中文");

  const content = { Simple: { Subject: { Data: "你好，Kumi" }, Body: { Text: { Data: "第一行\n第二行 🎉" } } } };
  r = await callIntegration(owner, integ, "send_email", { FromEmailAddress: "a@example.com", Destination: { ToAddresses: ["b@example.com"] }, Content: content, mode: "x y" });
  assert.equal(r.ok, true, JSON.stringify(r.data));
  assert.equal(last().verified, true);
  assert.deepEqual(JSON.parse(last().body), { FromEmailAddress: "a@example.com", Destination: { ToAddresses: ["b@example.com"] }, Content: content });
  assert.deepEqual(last().query, [["mode", "x y"]]);
  assert.match(String(last().headers["content-type"]), /application\/json/);
  assert.ok(signedHeaders.length > 0 && /content-type/.test(String(last().headers.authorization)), "POST 的 Content-Type 签进去");
});

test("SigV4：核对方法本身有效——改了请求体 / 换了密钥 / 换了区域，aws4 都判定签名不对", async () => {
  const ses = await make(sesDef(), { aws: AWS });
  await callIntegration(owner, await load(owner, ses.id), "send_email", { FromEmailAddress: "a@example.com", Content: { x: 1 } });
  const s = last();
  assert.equal(s.verified, true);
  const fake = (body: string, creds = AWS, region = "us-east-1") => verifySigV4({ headers: s.headers, url: s.url, method: s.method } as any, body, region, "ses", creds);
  assert.equal(fake(s.body), true);
  assert.equal(fake(s.body.replace("a@example.com", "z@example.com")), false);
  assert.equal(fake(s.body, { ...AWS, secretAccessKey: "wrong" }), false);
  assert.equal(fake(s.body, AWS, "eu-west-1"), false);
  // 服务端签名对不上时平台回 403：作为 ok:false 原样交回（这里用不带 Session Token 的凭据对不上服务端预期的 Access Key 来触发）
  const wrong = await make(sesDef(), { aws: { accessKeyId: "AKIAWRONGKEY", secretAccessKey: "x" } });
  const r = await callIntegration(owner, await load(owner, wrong.id), "get_account", {});
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
});

test("SigV4：没有 Access Key 时 409；只填 Access Key ID 不行（信封校验）；凭据接口不回显", async () => {
  const ses = await make(sesDef());
  await rejects409(callIntegration(owner, await load(owner, ses.id), "get_account", {}));
  const bad = await call(OWNER, `/integrations/${ses.id}/credentials`, "PUT", { scope: "workspace", credentials: { aws: { accessKeyId: "AKIAONLY" } } });
  assert.equal(bad.status, 400);
  assert.ok(!bad.text.includes("AKIAONLY"));
});

// ---- 四条调用路径 -----------------------------------------------------------------
let sessionN = 0;
const runTc = async (who: Context, agentId: string): Promise<ToolContext> => {
  const sessionId = `sess_iau_${++sessionN}`;
  await insertRow("sessions", { id: sessionId, workspaceId: ws, agentId, name: "s", createdAt: now(), updatedAt: now() });
  return { ctx: { ...who, trusted: true }, agentId, runId: "", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agentId], mcpServers: [] };
};
const invocation: AgentHarnessToolInvocation = {
  invocationId: "inv",
  operationId: "op",
  turnId: "turn",
  async getMemo() {
    return undefined;
  },
  async setMemo() {},
};

test("四条路径都走新认证：试调用（HTTP）、Agent 工具、应用 integrations.call、确认卡预览的 lookups", async () => {
  const ses = await make(sesDef({ slug: "ses-paths", secretHeaders: [{ name: "x-kumi-tenant" }] }), { aws: AWS });
  await setCredentialHeaders(owner, ses.id, "workspace", { "x-kumi-tenant": "tenant-secret-0002" });

  // 1. 试调用
  const t = await call(OWNER, `/integrations/${ses.id}/test`, "POST", { action: "get_account", input: {} });
  assert.equal(t.status, 200, t.text);
  assert.equal(t.body.ok, true);
  assert.equal(last().verified, true);
  assert.equal(last().headers["x-kumi-tenant"], "tenant-secret-0002");

  // 2. Agent 工具
  const ag = await call(OWNER, "/resources", "POST", { kind: "agent", name: "SES Agent", data: { ...defaultAgent, prompt: "p", memoryEnabled: false, artifactEnabled: false, integrationIds: [ses.id] } });
  assert.equal(ag.status, 201, ag.text);
  const tc = await runTc(owner, ag.body.id);
  const tools = await compileTools(tc);
  const tool = tools.find((x: any) => x.name === `int_${ses.id.slice(-8)}_list_identities`)!;
  const out = await tool.execute("tc-1", { name: "me@example.com", PageSize: 5 }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
  assert.equal(JSON.parse((out.content[0] as any).text).ok, true);
  assert.equal(last().verified, true);

  // 3. 确认卡预览的 lookups（同一集成的读操作，用运行者的凭据）
  const before = seen.length;
  const preview = await integrationPreview({ ...owner, trusted: true }, ses.id, "send_email", { FromEmailAddress: "a@example.com", Destination: { ToAddresses: ["b@example.com"] }, Content: { Simple: { Subject: { Data: "S" }, Body: { Text: { Data: "B" } } } } });
  assert.ok(preview, "有预览");
  assert.equal(preview!.lookupErrors, undefined, JSON.stringify(preview));
  assert.equal(seen.length, before + 1);
  assert.equal(last().path, "/aws/v2/email/account");
  assert.equal(last().verified, true);

  // 4. 应用 integrations.call
  const app = await publishTestApp(owner, "ses-app", { permissions: ["integrations.call:ses-paths"] });
  const ref = apps.refOf(app.id);
  await apps.setVisibility(owner, ref, "workspace");
  await apps.install(owner, ref as any, {});
  const r: any = await invokeCapability(owner, ref as any, "integrations.call", { integration: "ses-paths", action: "get_account", input: {} }, () => {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(last().verified, true);

  // Agent 工具：必填请求头没填时告诉模型去哪里填
  const ses2 = await make(sesDef({ secretHeaders: [{ name: "x-kumi-tenant" }] }), { aws: AWS });
  const ag2 = await call(OWNER, "/resources", "POST", { kind: "agent", name: "SES Agent 2", data: { ...defaultAgent, prompt: "p", memoryEnabled: false, artifactEnabled: false, integrationIds: [ses2.id] } });
  const tc2 = await runTc(owner, ag2.body.id);
  const tool2 = (await compileTools(tc2)).find((x: any) => x.name === `int_${ses2.id.slice(-8)}_get_account`)!;
  await assert.rejects(tool2.execute("tc-2", {}, () => {}, tc2, invocation, BACKGROUND_CONTEXT), (e: any) => {
    assert.equal(e.code, "integration_not_connected");
    assert.match(e.message, /还没有填写请求头「x-kumi-tenant」：请让用户到「连接与能力 → 系统集成」里打开/);
    return true;
  });
});

test("脱敏与泄露检查：平台回显的 Session Token / developer token 被遮掉；审计、运行事件、日志里都没有密钥", async () => {
  const ses = await make(sesDef({ secretHeaders: [{ name: "developer-token" }] }), { aws: AWS });
  await setCredentialHeaders(owner, ses.id, "workspace", { "developer-token": DEV_TOKEN });
  const r = await callIntegration(owner, await load(owner, ses.id), "echo_fail", {});
  assert.equal(r.ok, false);
  const text = JSON.stringify(r.data);
  assert.ok(!text.includes(AWS.sessionToken) && !text.includes(DEV_TOKEN), text);
  const redact = await workspaceRedactor(ws);
  for (const secret of [AWS.secretAccessKey, AWS.sessionToken, AWS.accessKeyId, DEV_TOKEN]) assert.ok(!redact(`x ${secret} y`).includes(secret), secret);

  const secrets = [AWS.secretAccessKey, AWS.sessionToken, DEV_TOKEN, "tenant-secret-0001", "tenant-secret-0002", "none-secret-123456", "alice-user-key-1"];
  for (const table of ["audit", "events", "actions", "spans", "messages", "notifications", "sessions"] as TableName[]) {
    const dump = JSON.stringify(await findRows(table));
    for (const s of secrets) assert.ok(!dump.includes(s), `${table} 里出现了密钥`);
  }
  const logs = logged.join("\n");
  for (const s of secrets) assert.ok(!logs.includes(s), "日志里出现了密钥");
});

test("发布前检查：必填的额外请求头没填不能发布；共享头由所有者填了才算", async () => {
  const draft = await make({ status: "draft", secretHeaders: [{ name: "developer-token" }] }, { token: "bearer-token-pub" });
  let c = await call(OWNER, `/integrations/${draft.id}/publish-check`);
  assert.deepEqual(c.body.problems, ["还有必填的额外请求头没有填写"]);
  assert.equal((await call(OWNER, `/integrations/${draft.id}/publish`, "POST")).status, 409);
  await setCredentialHeaders(owner, draft.id, "workspace", { "developer-token": DEV_TOKEN });
  c = await call(OWNER, `/integrations/${draft.id}/publish-check`);
  assert.deepEqual(c.body.problems, []);

  const user = await make({ status: "draft", credentialScope: "user", secretHeaders: [{ name: "developer-token", shared: true }] });
  await setCredential(alice, user.id, "user", { token: "alice-token-pub" });
  c = await call(OWNER, `/integrations/${user.id}/publish-check`);
  assert.deepEqual(c.body.problems, ["还有必填的额外请求头没有填写"]);
  await setCredentialHeaders(owner, user.id, "workspace", { "developer-token": DEV_TOKEN });
  c = await call(OWNER, `/integrations/${user.id}/publish-check`);
  assert.deepEqual(c.body.problems, []);
});

test("集成构建助手的参考：SES 与 Google Ads 的完整例子都能通过定义校验；不再说要经中转服务", async () => {
  const { readFileSync } = await import("node:fs");
  const dir = new URL("../server/engine/builtin-skills/integration-creator/", import.meta.url).pathname;
  const examples = (file: string) =>
    [...readFileSync(dir + file, "utf8").matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.trimStart().startsWith("{") && b.includes('"baseUrl"')).map((b) => JSON.parse(b));
  const ses = examples("references/email.md").find((e) => e.slug === "amazon-ses");
  const ads = examples("references/google.md").find((e) => e.slug === "google-ads");
  assert.ok(ses && ads);
  for (const e of [ses, ads]) {
    const { name: _n, ...def } = e;
    assert.doesNotThrow(() => assertIntegrationRules(integrationSchema.parse(def) as any), e.slug);
  }
  assert.equal(ses.auth.type, "aws_sigv4");
  assert.deepEqual(ads.secretHeaders.map((h: any) => h.name), ["developer-token"]);
  for (const f of ["SKILL.md", "references/email.md", "references/google.md"]) assert.doesNotMatch(readFileSync(dir + f, "utf8"), /不支持这种认证|中转服务/, f);
});
