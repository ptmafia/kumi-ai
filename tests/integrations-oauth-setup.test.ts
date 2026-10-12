/**
 * K-02：OAuth 集成的分步设置——定义里的 Client ID 可以先留空（集成构建助手不可能知道客户的 Client ID），
 * 所有者在界面里登记 Client ID 与 Client Secret（PUT /integrations/:id/oauth-app，换 Client ID 时清空已有凭据），
 * 没登记好之前不能发起授权、连接状态带 setupRequired；成员可以一键通知所有者（站内通知，未读的不重复发）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows } from "./helpers/db.ts";

await setupTestDb("integrations-oauth-setup");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, decrypt, resource } = await import("../server/store");
const { setCredential, getCredential } = await import("../server/integrations/credentials.ts");

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_intsetup";
await seedWorkspace({ workspaceId: ws, userId: "u_is_owner", name: "IS" });
const owner = { workspaceId: ws, userId: "u_is_owner", role: "owner" as const };
const alice = await addMember(ws, "u_is_alice", "editor");
await addMember(ws, "u_is_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_is_owner");
const ALICE = await cookieOf("u_is_alice");
const VIEWER = await cookieOf("u_is_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const def = (clientId: string, slug: string, scope = "user") => ({
  slug,
  description: "",
  baseUrl: "http://127.0.0.1:9/v1",
  auth: { type: "oauth2", oauth: { authorizeUrl: "http://127.0.0.1:9/authorize", tokenUrl: "http://127.0.0.1:9/token", scopes: ["read"], clientId, tokenAuth: "body" } },
  credentialScope: scope,
  headers: {},
  actions: [{ name: "me", title: "我", description: "", method: "GET", path: "/me", input: { type: "object", properties: {} }, effect: "read" }],
  status: "ready",
});
const wsEnvelope = async (id: string) => {
  const row = await findRow("asset_integrations", { id: (await findRow("assets", { id }))!.locatorId });
  return row?.secret ? JSON.parse(decrypt(row.secret)) : null;
};

let id = "";
test("Client ID 可以先留空：连接状态带 setupRequired，不能发起授权（409，code integration_setup_required）", async () => {
  const made = await call(ALICE, "/resources", "POST", { kind: "integration", name: "Google Sheets", data: def("", "gsheets") });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  id = made.body.id;
  const c = await call(ALICE, `/integrations/${id}/connection`);
  assert.equal(c.body.setupRequired, true);
  assert.equal(c.body.connected, false);
  const s = await call(ALICE, `/integrations/${id}/oauth/start`, "POST", { scope: "user" });
  assert.equal(s.status, 409, JSON.stringify(s.body));
  assert.equal(s.body.code, "integration_setup_required");
});

test("所有者登记 Client ID 与 Client Secret：写进定义与工作空间凭据；编辑者、查看者不行", async () => {
  assert.equal((await call(ALICE, `/integrations/${id}/oauth-app`, "PUT", { clientId: "cid-1", clientSecret: "cs-1" })).status, 403);
  assert.equal((await call(VIEWER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "cid-1" })).status, 403);
  const r = await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: " cid-1 ", clientSecret: "cs-1" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.setupRequired, true);
  assert.equal((await resource(owner, id, "integration")).data.auth.oauth.clientId, "cid-1");
  assert.equal((await wsEnvelope(id))?.clientSecret, "cs-1");
  assert.notEqual((await call(ALICE, `/integrations/${id}/connection`)).body.setupRequired, true);
  // 只改 Client Secret（Client ID 不变）：不动成员的连接
  await setCredential(alice, id, "user", { oauth: { accessToken: "alice-at" } } as any);
  assert.equal((await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "cid-1", clientSecret: "cs-2" })).status, 200);
  assert.equal((await wsEnvelope(id))?.clientSecret, "cs-2");
  assert.ok(await getCredential(alice, (await resource(alice, id, "integration")) as any), "Client ID 没变，成员的连接还在");
});

test("换 Client ID：已有凭据（成员的连接、旧的 Client Secret）全部清空；同一次给了新 Secret 就用新的", async () => {
  assert.equal((await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "cid-2" })).status, 200);
  assert.equal((await findRows("integration_credentials", { integrationId: id })).length, 0, "成员的连接清空");
  assert.equal(await wsEnvelope(id), null, "旧的 Client Secret 清空");
  await setCredential(alice, id, "user", { oauth: { accessToken: "alice-at-2" } } as any);
  assert.equal((await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "cid-3", clientSecret: "cs-3" })).status, 200);
  assert.equal((await findRows("integration_credentials", { integrationId: id })).length, 0);
  assert.equal((await wsEnvelope(id))?.clientSecret, "cs-3");
  assert.equal((await call(OWNER, `/integrations/${id}/oauth-app`, "PUT", { clientId: "" })).status, 400, "Client ID 不能为空");
});

test("不是 OAuth 的集成不能登记 OAuth 应用", async () => {
  const made = await call(OWNER, "/resources", "POST", { kind: "integration", name: "Bearer", data: { ...def("x", "bearer-x"), auth: { type: "bearer" } } });
  assert.equal((await call(OWNER, `/integrations/${made.body.id}/oauth-app`, "PUT", { clientId: "c" })).status, 400);
});

test("成员请所有者完成设置：所有者收到站内通知（点开去这个集成）；未读时不重复发；所有者自己不用发", async () => {
  const made = await call(ALICE, "/resources", "POST", { kind: "integration", name: "Slack", data: def("", "slack-x") });
  const sid = made.body.id;
  const r = await call(ALICE, `/integrations/${sid}/setup-request`, "POST", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await call(ALICE, `/integrations/${sid}/setup-request`, "POST", {})).status, 200);
  const list = (await call(OWNER, "/notifications")).body.items.filter((n: any) => n.kind === "setup_request");
  assert.equal(list.length, 1, "未读的不重复");
  assert.equal(list[0].assetId, sid);
  assert.equal(list[0].data.name, "Slack");
  assert.equal(list[0].data.assetKind, "integration");
  assert.equal((await call(OWNER, `/integrations/${sid}/setup-request`, "POST", {})).status, 400);
  assert.equal((await call(VIEWER, `/integrations/${sid}/setup-request`, "POST", {})).status, 200, "查看者也可以提醒所有者");
});

test("K-38：编辑者做应用遇到前置条件不满足，可以通知所有者（同一机制：setup_request，点开去设置）；未读时不重复", async () => {
  // 平台没开通执行服务、也没开通应用发布：都只有平台管理员能处理，不打扰所有者
  delete process.env.CF_SANDBOX_URL;
  assert.equal((await call(ALICE, "/apps/create/setup-request", "POST", {})).status, 400);
  // 平台开通了应用发布、工作空间没打开：所有者能开，通知他
  Object.assign(process.env, { CF_ACCOUNT_ID: "acc", CF_API_TOKEN: "tok", CF_PUBLISH_NAMESPACE: "ns", CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/" });
  const r = await call(ALICE, "/apps/create/setup-request", "POST", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await call(ALICE, "/apps/create/setup-request", "POST", {})).status, 200);
  const list = (await call(OWNER, "/notifications")).body.items.filter((n: any) => n.kind === "setup_request" && n.data.topic === "apps");
  assert.equal(list.length, 1);
  assert.equal(list[0].assetId, null);
  assert.deepEqual(list[0].data.missing, ["publish_disabled"]);
  assert.equal(list[0].data.settings, "publish");
  assert.equal((await call(OWNER, "/apps/create/setup-request", "POST", {})).status, 400);
  assert.equal((await call(VIEWER, "/apps/create/setup-request", "POST", {})).status, 403, "查看者本来就不能做应用");
});
