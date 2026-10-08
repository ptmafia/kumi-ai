/**
 * 系统集成「草稿 → 已发布」是明确的操作（用户反馈）：发布前检查（至少一个动作；需要认证的已填工作空间凭据 / 至少有人连接过；
 * 没有成功的试调用只提醒不拦），发布 / 改回草稿写审计；改回草稿前能看到有几个 Agent 绑定着它；
 * 通用 PUT 把草稿改成已发布同样过这套检查；集成构建助手（save_integration）只能保存草稿，发布由人来点。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows } from "./helpers/db.ts";

await setupTestDb("integrations-publish");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, resource, addResource } = await import("../server/store");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { defaultAgent } = await import("../shared/types");

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});
const ws = "ws_intpub";
await seedWorkspace({ workspaceId: ws, userId: "u_ip_owner", name: "IP" });
const owner = { workspaceId: ws, userId: "u_ip_owner", role: "owner" as const };
const alice = await addMember(ws, "u_ip_alice", "editor");
await addMember(ws, "u_ip_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ip_owner");
const ALICE = await cookieOf("u_ip_alice");
const VIEWER = await cookieOf("u_ip_viewer");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
let n = 0;
const action = { name: "me", title: "我", description: "", method: "GET", path: "/me", input: { type: "object", properties: {} }, effect: "read" };
const make = async (o: any = {}, cookie = OWNER) => {
  const r = await call(cookie, "/resources", "POST", { kind: "integration", name: "平台 " + ++n, data: { slug: `pub-${n}`, description: "", baseUrl: "http://127.0.0.1:9/v1", auth: { type: "bearer" }, credentialScope: "workspace", headers: {}, actions: [action], status: "draft", ...o } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};

test("发布前检查：没有动作、没填工作空间凭据都列出来，发布被拒（409）；补齐后可以发布，没有成功的试调用只提醒", async () => {
  const empty = await make({ actions: [] });
  const c1 = await call(OWNER, `/integrations/${empty}/publish-check`);
  assert.equal(c1.status, 200);
  assert.ok(c1.body.problems.includes("至少要有一个动作"), JSON.stringify(c1.body));
  assert.ok(c1.body.problems.includes("还没有填写工作空间凭据"));
  const p1 = await call(OWNER, `/integrations/${empty}/publish`, "POST", {});
  assert.equal(p1.status, 409);
  assert.equal((await resource(owner, empty, "integration")).data.status, "draft");

  const id = await make();
  assert.deepEqual((await call(OWNER, `/integrations/${id}/publish-check`)).body.problems, ["还没有填写工作空间凭据"]);
  await setCredential(owner, id, "workspace", { token: "t-1" });
  const c2 = (await call(OWNER, `/integrations/${id}/publish-check`)).body;
  assert.deepEqual(c2.problems, []);
  assert.deepEqual(c2.warnings, ["还没有成功的试调用，建议先在「试调用」里试一次"]);
  const p2 = await call(OWNER, `/integrations/${id}/publish`, "POST", {});
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  assert.equal((await resource(owner, id, "integration")).data.status, "ready");
  assert.equal((await findRows("audit", { target: id, action: "integration.publish" })).length, 1);
});

test("每个人连自己账号的集成：至少要有一位成员连接过才能发布", async () => {
  const id = await make({ credentialScope: "user" });
  assert.deepEqual((await call(OWNER, `/integrations/${id}/publish-check`)).body.problems, ["还没有成员连接过自己的账号"]);
  await setCredential(alice, id, "user", { token: "alice-t" });
  assert.deepEqual((await call(OWNER, `/integrations/${id}/publish-check`)).body.problems, []);
});

test("改回草稿：检查结果带绑定它的 Agent 数；改回后写审计；查看者不能发布或改回", async () => {
  const id = await make({ auth: { type: "none" } });
  assert.equal((await call(OWNER, `/integrations/${id}/publish`, "POST", {})).status, 200);
  await addResource(owner, "agent", "周报助手", { ...defaultAgent, providerId: "demo", integrationIds: [id] });
  const check = (await call(OWNER, `/integrations/${id}/publish-check`)).body;
  assert.equal(check.usage.agents, 1);
  assert.equal(check.usage.apps, 0);
  assert.equal((await call(VIEWER, `/integrations/${id}/unpublish`, "POST", {})).status, 403);
  assert.equal((await call(OWNER, `/integrations/${id}/unpublish`, "POST", {})).status, 200);
  assert.equal((await resource(owner, id, "integration")).data.status, "draft");
  assert.equal((await findRows("audit", { target: id, action: "integration.unpublish" })).length, 1);
  assert.equal((await call(VIEWER, `/integrations/${id}/publish`, "POST", {})).status, 403);
});

test("通用 PUT 把草稿改成已发布：同一套检查，不满足 409；满足时照常并写审计", async () => {
  const id = await make();
  const cur = await resource(owner, id, "integration");
  const r = await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: { ...cur.data, status: "ready" } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  await setCredential(owner, id, "workspace", { token: "t-2" });
  const ok = await call(OWNER, `/resources/${id}`, "PUT", { kind: "integration", name: cur.name, data: { ...cur.data, status: "ready" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await findRows("audit", { target: id, action: "integration.publish" })).length, 1);
  void ALICE;
});
