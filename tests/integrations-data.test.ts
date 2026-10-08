/**
 * 系统集成的数据层（docs/superpowers/specs/2026-10-07-integrations-design.md §2、§6）：
 * 新建 / 读取 / 版本历史；定义里不能有密钥、地址与路径规则；slug 工作空间内唯一（含并发）；编辑者能建能改、查看者不能；
 * 只有工作空间所有者能设全空间密钥；baseUrl 换了主机后全空间与每个人的凭据都清掉；能放进目录；
 * 凭据里的字符串会被脱敏；被 Agent 绑定时不能删；前端的打开方式。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, assetSecretRow } from "./helpers/db.ts";

await setupTestDb("integrations-data");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { _setDnsLookupForTests } = await import("../server/network.ts");
// 公网地址：validateUrl 只做 DNS 解析与私网判断，不真的连
_setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  _setDnsLookupForTests(undefined);
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});
const { addResource, sha, encrypt, decrypt } = await import("../server/store");

const ws = "ws_int";
await seedWorkspace({ workspaceId: ws, userId: "u_int_owner", name: "I" });
const owner = { workspaceId: ws, userId: "u_int_owner", role: "owner" as const };
await addMember(ws, "u_int_ed", "editor");
await addMember(ws, "u_int_ed2", "editor");
await addMember(ws, "u_int_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_int_owner");
const ED = await cookieOf("u_int_ed");
const VIEWER = await cookieOf("u_int_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};

const def = (extra: any = {}) => ({
  slug: "acme-crm",
  description: "Acme CRM 的联系人",
  baseUrl: "https://api.acme.example/v1",
  auth: { type: "bearer" },
  credentialScope: "workspace",
  headers: { Accept: "application/json" },
  actions: [
    {
      name: "get_contact",
      title: "读取联系人",
      description: "按 id 读取一个联系人",
      method: "GET",
      path: "/contacts/{id}",
      input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      effect: "read",
    },
  ],
  status: "draft",
  ...extra,
});
const create = (cookie: string, data: any, name = "Acme CRM", secret?: string) => call(cookie, "/resources", "POST", { kind: "integration", name, data, ...(secret !== undefined ? { secret } : {}) });

let intId = "";
test("编辑者能新建、能读回；默认全员可查看、在资产列表与 bootstrap 里；列表摘要带 slug / 状态 / 认证方式 / 动作数", async () => {
  const r = await create(ED, def());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  intId = r.body.id;
  assert.match(intId, /^integration_/);
  assert.equal(r.body.kind, "integration");
  assert.equal(r.body.visibility, "view");
  assert.equal(r.body.hasSecret, false);
  const got = await call(VIEWER, `/resources/${intId}`);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.slug, "acme-crm");
  assert.equal(got.body.data.actions[0].path, "/contacts/{id}");
  assert.equal(got.body.data.credentialScope, "workspace");
  const list = await call(OWNER, "/resources");
  assert.ok(list.body.some((x: any) => x.id === intId), "配置类列表里有集成");
  const lib = await call(OWNER, "/assets?kind=integration");
  const item = lib.body.items.find((x: any) => x.id === intId);
  assert.deepEqual(item.summary, { slug: "acme-crm", status: "draft", authType: "bearer", credentialScope: "workspace", actions: 1 });
  assert.equal(item.description, "Acme CRM 的联系人");
});

test("查看者不能建、不能改；编辑者改自己建的会留版本历史", async () => {
  assert.equal((await create(VIEWER, def({ slug: "viewer-made" }))).status, 403);
  assert.equal((await call(VIEWER, `/resources/${intId}`, "PUT", { kind: "integration", name: "x", data: def() })).status, 403);
  // 发布前检查要有工作空间凭据（server/integrations/publish.ts）
  assert.equal((await call(OWNER, `/integrations/${intId}/credentials`, "PUT", { scope: "workspace", credentials: { token: "t-data" } })).status, 200);
  const upd = await call(ED, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def({ status: "ready", description: "改过的说明" }) });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.equal(upd.body.data.status, "ready");
  const versions = await call(ED, `/resources/${intId}/versions`);
  assert.equal(versions.status, 200);
  assert.equal(versions.body.length, 1);
  assert.equal(versions.body[0].data.status, "draft", "版本里是修改前的定义");
  // 编辑者也能回滚（与工具不同：不需要所有者）
  const rolled = await call(ED, `/resources/${intId}/rollback`, "POST", { version: 1 });
  assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
  assert.equal(rolled.body.data.status, "draft");
});

test("定义里不能有密钥：Authorization / Cookie / *token* / *key* 一类固定请求头、带默认值的密钥参数、带凭据的地址一律 400", async () => {
  const bad = [
    def({ slug: "h1", headers: { Authorization: "Bearer abc" } }),
    def({ slug: "h2", headers: { "X-Api-Key": "abc" } }),
    def({ slug: "h3", headers: { cookie: "sid=1" } }),
    def({ slug: "h4", headers: { "X-Auth-Token": "abc" } }),
    def({ slug: "h5", headers: { "x-client-secret": "abc" } }),
    def({ slug: "h6", headers: { "X-Password": "abc" } }),
    def({ slug: "q1", actions: [{ ...def().actions[0], input: { type: "object", properties: { id: { type: "string" }, access_token: { type: "string", default: "tok123" } } } }] }),
    def({ slug: "q2", actions: [{ ...def().actions[0], input: { type: "object", properties: { id: { type: "string" }, apiKey: { type: "string", enum: ["k-123"] } } } }] }),
    def({ slug: "u1", baseUrl: "https://user:pass@api.acme.example/v1" }),
    def({ slug: "u2", baseUrl: "https://api.acme.example/v1?key=abc" }),
    def({ slug: "o1", auth: { type: "oauth2", oauth: { authorizeUrl: "https://acme.example/auth", tokenUrl: "https://acme.example/token", scopes: [], clientId: "cid", tokenAuth: "body", authParams: { client_secret: "s" } } } }),
  ];
  for (const d of bad) {
    const r = await create(ED, d, d.slug);
    assert.equal(r.status, 400, `${d.slug}: ${JSON.stringify(r.body)}`);
  }
  // api_key 的参数名本身可以叫 X-Api-Key（值在连接时填）；普通固定头照常
  const ok = await create(ED, def({ slug: "keyed", auth: { type: "api_key", in: "header", name: "X-Api-Key" }, headers: { Accept: "application/json", "X-Client": "kumi" } }), "Keyed");
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test("地址与路径：baseUrl 必须是 https；动作路径以 / 开头，不能有 //、..、协议或主机；api_key 要写明放哪；动作名唯一、根类型 object", async () => {
  const action = def().actions[0];
  const bad = [
    def({ slug: "b1", baseUrl: "http://api.acme.example/v1" }),
    def({ slug: "b2", baseUrl: "ftp://api.acme.example/v1" }),
    def({ slug: "p1", actions: [{ ...action, path: "contacts" }] }),
    def({ slug: "p2", actions: [{ ...action, path: "//evil.example/x" }] }),
    def({ slug: "p3", actions: [{ ...action, path: "/a/../admin" }] }),
    def({ slug: "p4", actions: [{ ...action, path: "/a/%2e%2e/admin" }] }),
    def({ slug: "p5", actions: [{ ...action, path: "https://evil.example/x" }] }),
    def({ slug: "p6", actions: [{ ...action, path: "/x?token=1" }] }),
    def({ slug: "p7", actions: [{ ...action, path: "/contacts/{nope}" }] }),
    def({ slug: "a1", auth: { type: "api_key" } }),
    def({ slug: "a2", auth: { type: "oauth2" } }),
    def({ slug: "n1", actions: [action, action] }),
    def({ slug: "n2", actions: [{ ...action, name: "Get-Contact" }] }),
    def({ slug: "n3", actions: [{ ...action, input: { type: "array" } }] }),
    def({ slug: "s1" + "x".repeat(40) }),
    def({ slug: "Bad_Slug" }),
  ];
  for (const d of bad) {
    const r = await create(ED, d, "x");
    assert.equal(r.status, 400, `${d.slug}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await create(ED, def({ slug: "many", actions: Array.from({ length: 51 }, (_, i) => ({ ...action, name: `a${i}` })) }), "x")).status, 400, "最多 50 个动作");
});

test("动作的 query：列出的参数要在 input 里声明、不能是路径参数、不能与 API Key 的查询参数同名；重复的去掉", async () => {
  const append = {
    name: "append_row",
    title: "追加行",
    description: "",
    method: "POST",
    path: "/sheets/{sheet}/values/{range}:append",
    input: { type: "object", properties: { sheet: { type: "string" }, range: { type: "string" }, valueInputOption: { type: "string" }, values: { type: "array" } } },
    query: ["valueInputOption"],
    effect: "write",
  };
  const bad = [
    def({ slug: "q1", actions: [{ ...append, query: ["nope"] }] }),
    def({ slug: "q2", actions: [{ ...append, query: ["range"] }] }),
    def({ slug: "q3", auth: { type: "api_key", in: "query", name: "valueInputOption" }, actions: [append] }),
    def({ slug: "q4", actions: [{ ...append, query: "valueInputOption" }] }),
    def({ slug: "q5", actions: [{ ...append, query: ["toString"] }] }),
  ];
  for (const d of bad) {
    const r = await create(ED, d, "x");
    assert.equal(r.status, 400, `${d.slug}: ${JSON.stringify(r.body)}`);
  }
  assert.match((await create(ED, bad[0], "x")).body.error, /查询参数「nope」要在参数里声明/);
  const ok = await create(ED, def({ slug: "q-ok", actions: [{ ...append, query: ["valueInputOption", "valueInputOption"] }] }), "Sheets");
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.data.actions[0].query, ["valueInputOption"]);
  // 不写 query 的动作照旧没有这个字段
  assert.equal((await create(ED, def({ slug: "q-none" }), "x")).body.data.actions[0].query, undefined);
});

test("slug 在工作空间内唯一：重复新建 409、改成别人的 slug 409；同时新建同名的只有一个成功", async () => {
  assert.equal((await create(ED, def(), "另一个")).status, 409);
  const other = await create(ED, def({ slug: "other-one" }), "Other");
  assert.equal(other.status, 201);
  assert.equal((await call(ED, `/resources/${other.body.id}`, "PUT", { kind: "integration", name: "Other", data: def() })).status, 409);
  // 改自己的其他字段、slug 不变不算冲突
  assert.equal((await call(ED, `/resources/${other.body.id}`, "PUT", { kind: "integration", name: "Other", data: def({ slug: "other-one", description: "x" }) })).status, 200);
  const results = await Promise.all(Array.from({ length: 5 }, () => create(ED, def({ slug: "race-slug" }), "Race")));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
});

test("全空间密钥只有工作空间所有者能设；信封必须是合法 JSON；密钥不进版本历史", async () => {
  const env = JSON.stringify({ token: "acme-workspace-token-123" });
  assert.equal((await create(ED, def({ slug: "ed-secret" }), "x", env)).status, 403, "编辑者新建时不能带密钥");
  assert.equal((await call(ED, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def(), secret: env })).status, 403, "编辑者修改时不能带密钥");
  assert.equal((await call(OWNER, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def(), secret: "not json" })).status, 400);
  assert.equal((await call(OWNER, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def(), secret: JSON.stringify({ token: 1 }) })).status, 400);
  const r = await call(OWNER, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def(), secret: env });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.hasSecret, true);
  assert.equal(decrypt((await assetSecretRow(intId))!.secret), env);
  // 编辑者改定义（不带 secret）不动密钥
  const e = await call(ED, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def({ description: "又改了" }) });
  assert.equal(e.status, 200);
  assert.equal(e.body.hasSecret, true);
  const versions = await call(OWNER, `/resources/${intId}/versions`);
  assert.ok(!JSON.stringify(versions.body).includes("acme-workspace-token-123"), "版本历史里没有密钥");
});

test("baseUrl 换了主机：全空间密钥清空、每个人的凭据删除；同主机换路径不动", async () => {
  await insertRow("integration_credentials", { integrationId: intId, userId: "u_int_ed", workspaceId: ws, secret: encrypt(JSON.stringify({ oauth: { accessToken: "ed-access-token-xyz" } })), updatedAt: Date.now() });
  await insertRow("integration_credentials", { integrationId: intId, userId: "u_int_viewer", workspaceId: ws, secret: encrypt(JSON.stringify({ apiKey: "viewer-api-key-xyz" })), updatedAt: Date.now() });
  const same = await call(ED, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def({ baseUrl: "https://api.acme.example/v2" }) });
  assert.equal(same.status, 200);
  assert.equal(same.body.hasSecret, true);
  assert.equal(await countRows("integration_credentials", { integrationId: intId }), 2);
  const moved = await call(ED, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def({ baseUrl: "https://evil.example/v1" }) });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.hasSecret, false, "全空间密钥清空");
  assert.equal((await assetSecretRow(intId))!.secret, null);
  assert.equal(await countRows("integration_credentials", { integrationId: intId }), 0, "每个人的凭据删除");
  // 回滚回原主机同样是换主机
  await call(OWNER, `/resources/${intId}`, "PUT", { kind: "integration", name: "Acme CRM", data: def({ baseUrl: "https://evil.example/v1" }), secret: JSON.stringify({ token: "new-host-token-123" }) });
  await insertRow("integration_credentials", { integrationId: intId, userId: "u_int_ed", workspaceId: ws, secret: encrypt("{}"), updatedAt: Date.now() });
  const versions = await call(OWNER, `/resources/${intId}/versions`);
  const old = versions.body.find((v: any) => v.data.baseUrl === "https://api.acme.example/v2");
  const rolled = await call(ED, `/resources/${intId}/rollback`, "POST", { version: old.version });
  assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
  assert.equal(rolled.body.hasSecret, false);
  assert.equal(await countRows("integration_credentials", { integrationId: intId }), 0);
});

test("能放进目录：移进目录后跟随目录", async () => {
  const f = await call(ED, "/assets/folders", "POST", { name: "集成" });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  const mine = await create(ED, def({ slug: "in-folder" }), "In folder");
  const moved = await call(ED, `/assets/${mine.body.id}`, "PATCH", { parentId: f.body.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const got = await call(ED, `/resources/${mine.body.id}`);
  assert.equal(got.body.parentId, f.body.id);
  assert.equal(got.body.visibility, "private");
  // 在目录里新建也行
  const inside = await call(ED, "/resources", "POST", { kind: "integration", name: "Inside", data: def({ slug: "inside-folder" }) });
  assert.equal(inside.status, 201);
  const p = await call(ED, `/assets/${inside.body.id}`, "PATCH", { parentId: f.body.id });
  assert.equal(p.status, 200);
});

test("脱敏：全空间信封与每个人凭据里的密钥字段进工作区密钥清单，出现在输出里会被替换", async () => {
  const r = await create(OWNER, def({ slug: "redact-me", credentialScope: "user", auth: { type: "basic" } }), "Redact", JSON.stringify({ username: "acme-user-name", password: "acme-pass-word-1", clientSecret: "acme-client-secret-1" }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await insertRow("integration_credentials", { integrationId: r.body.id, userId: "u_int_ed", workspaceId: ws, secret: encrypt(JSON.stringify({ oauth: { accessToken: "per-user-access-1", refreshToken: "per-user-refresh-1", expiresAt: 1 } })), updatedAt: Date.now() });
  const { collectWorkspaceSecrets, workspaceRedactor, invalidateWorkspaceSecrets } = await import("../server/redact.ts");
  const secrets = await collectWorkspaceSecrets(ws);
  for (const s of ["acme-pass-word-1", "acme-client-secret-1", "per-user-access-1", "per-user-refresh-1"]) assert.ok(secrets.includes(s), s);
  invalidateWorkspaceSecrets(ws);
  const hide = await workspaceRedactor(ws);
  const out = hide({ text: "token=per-user-access-1 and acme-pass-word-1 / " + Buffer.from("acme-user-name:acme-pass-word-1").toString("base64") });
  assert.ok(!out.text.includes("per-user-access-1"));
  assert.ok(!out.text.includes("acme-pass-word-1"));
});

test("被 Agent 绑定（integrationIds）时不能删；删掉没被绑定的集成同时删掉每个人的凭据", async () => {
  const r = await create(ED, def({ slug: "bound-one" }), "Bound");
  // Agent 的 integrationIds 字段在 Task 4 才进 agentSchema：这里直接写资产
  await addResource(owner, "agent", "用集成的 Agent", { description: "", prompt: "p", providerId: "demo", skillIds: [], toolIds: [], mcpIds: [], subAgentIds: [], integrationIds: [r.body.id] });
  const del = await call(ED, `/resources/${r.body.id}`, "DELETE");
  assert.equal(del.status, 409, JSON.stringify(del.body));
  assert.match(del.body.error, /用集成的 Agent/);
  assert.equal((await call(ED, `/assets/${r.body.id}`, "DELETE")).status, 409, "资产库删除同样拦下");

  const free = await create(ED, def({ slug: "free-one" }), "Free");
  await insertRow("integration_credentials", { integrationId: free.body.id, userId: "u_int_ed", workspaceId: ws, secret: encrypt("{}"), updatedAt: Date.now() });
  const ok = await call(ED, `/resources/${free.body.id}`, "DELETE");
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(await countRows("integration_credentials", { integrationId: free.body.id }), 0);
  assert.equal((await call(ED, `/resources/${free.body.id}`)).status, 404);
  // slug 释放后可以再用
  assert.equal((await create(ED, def({ slug: "free-one" }), "Free again")).status, 201);
});

test("前端：资产库里的叫法、能放进目录；点开去「连接与能力 · 系统集成」并带上 id", async () => {
  const { assetRoute } = await import("../src/app/assetRoute.ts");
  const { toHash, parseHash } = await import("../src/app/routes.ts");
  const lib = await import("../src/features/assets/library.ts");
  const route = assetRoute("integration", "integration_abc");
  assert.deepEqual(route, { name: "connections", tab: "integrations", id: "integration_abc" });
  assert.equal(toHash(route), "#/connections/integrations?id=integration_abc");
  assert.deepEqual(parseHash("#/connections/integrations?id=integration_abc"), route);
  assert.deepEqual(parseHash("#/connections/integrations"), { name: "connections", tab: "integrations" });
  assert.ok(lib.FOLDERABLE.includes("integration"));
  assert.ok(lib.LIBRARY_KINDS.includes("integration"));
  assert.ok(lib.KIND_LABEL.integration);
});

test("动作方法与读写：DELETE / PUT / PATCH 必须是写操作（effect=write，否则 400）；POST 可以是读操作（查询类接口）", async () => {
  const action = def().actions[0];
  for (const method of ["DELETE", "PUT", "PATCH"]) {
    const r = await create(ED, def({ slug: `m-${method.toLowerCase()}`, actions: [{ ...action, method, effect: "read" }] }), "x");
    assert.equal(r.status, 400, `${method}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, new RegExp(method));
    assert.equal((await create(ED, def({ slug: `mw-${method.toLowerCase()}`, actions: [{ ...action, method, effect: "write" }] }), "x")).status, 201, method);
  }
  assert.equal((await create(ED, def({ slug: "m-post-read", actions: [{ ...action, method: "POST", path: "/contacts/search", input: { type: "object", properties: {} }, effect: "read" }] }), "x")).status, 201);
});

test("脱敏只收真正的密钥字段：apiKey / token / password / clientSecret / access / refresh token 隐藏；用户名、OAuth scope、过期时间不收", async () => {
  const r = await create(OWNER, def({ slug: "redact-fields", credentialScope: "user", auth: { type: "basic" } }), "Redact fields", JSON.stringify({ username: "plain-login-name", password: "real-pass-word-2", clientSecret: "real-client-secret-2", apiKey: "real-api-key-2", token: "real-bearer-token-2" }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const scopeUrl = "https://www.googleapis.com/auth/spreadsheets";
  await insertRow("integration_credentials", { integrationId: r.body.id, userId: "u_int_ed2", workspaceId: ws, secret: encrypt(JSON.stringify({ username: "another-login-name", oauth: { accessToken: "user-access-2", refreshToken: "user-refresh-2", expiresAt: 1791000000000, scope: scopeUrl } })), updatedAt: Date.now() });
  const { collectWorkspaceSecrets, workspaceRedactor, invalidateWorkspaceSecrets } = await import("../server/redact.ts");
  const secrets = await collectWorkspaceSecrets(ws);
  for (const s of ["real-pass-word-2", "real-client-secret-2", "real-api-key-2", "real-bearer-token-2", "user-access-2", "user-refresh-2"]) assert.ok(secrets.includes(s), s);
  for (const s of ["plain-login-name", "another-login-name", scopeUrl, "1791000000000"]) assert.ok(!secrets.includes(s), s);
  invalidateWorkspaceSecrets(ws);
  const hide = await workspaceRedactor(ws);
  const out = hide({ text: `user plain-login-name, scope ${scopeUrl}, token real-bearer-token-2, ` + Buffer.from("plain-login-name:real-pass-word-2").toString("base64") });
  assert.match(out.text, /plain-login-name/);
  assert.ok(out.text.includes(scopeUrl), out.text);
  assert.ok(!out.text.includes("real-bearer-token-2"));
  assert.ok(!out.text.includes(Buffer.from("plain-login-name:real-pass-word-2").toString("base64")), "Basic 凭据的 base64 照样隐藏");
});
