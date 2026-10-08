/**
 * Agent 发布 / 改回草稿的服务端（统一规范）：POST /agents/:id/publish 做与前端一致的检查、写审计；
 * POST /agents/:id/unpublish 改回草稿；「保存」（PUT /resources）不改状态；新建的 Agent 一律是草稿；
 * 草稿只有对它有编辑权限的人能用它开始会话（Agent 默认全员可编辑，编辑者之间能一起调试；只能查看的人只用已发布的）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("agent-publish-api");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const ws = "ws_agent_publish";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_ap_owner", name: "AP" });
await addMember(ws, "u_ap_editor", "editor");
await addMember(ws, "u_ap_reader", "editor");
for (const u of ["u_ap_owner", "u_ap_editor", "u_ap_reader"]) await insertRow("auth_sessions", { token: sha(`tok_${u}`), userId: u, expiresAt: Date.now() + 3600_000 });
const call = async (user: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: `kumi_session=tok_${user}`, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const provider = await addResource(owner, "provider", "主力模型", { protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-x", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 2 }, "sk");
const agentData = (o: any = {}) => ({ description: "", prompt: "你是周报助手。", providerId: provider.id, ...o });

test("新建时传 status: \"ready\" 直接 400（code use_publish），提示改用 POST /agents/:id/publish（用户决定 2026-10-09）", async () => {
  const r = await call("u_ap_owner", "/resources", "POST", { kind: "agent", name: "想直接发布", data: agentData({ status: "ready" }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "use_publish");
  assert.match(r.body.error, /\/agents\/:id\/publish/);
});

test("新建的 Agent 一律是草稿；保存不改状态", async () => {
  const created = await call("u_ap_owner", "/resources", "POST", { kind: "agent", name: "周报助手", data: agentData({ status: "draft" }) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.status, "draft");
  const saved = await call("u_ap_owner", `/resources/${created.body.id}`, "PUT", { kind: "agent", name: "周报助手", data: agentData({ status: "ready" }) });
  assert.equal(saved.body.data.status, "draft", "保存只保存内容，不发布");
});

test("发布：没选模型时列出缺什么、不能发布；齐了才发布并写审计；改回草稿同样写审计", async () => {
  const demo = (await call("u_ap_owner", "/resources", "POST", { kind: "agent", name: "演示", data: agentData({ providerId: "demo" }) })).body;
  const blocked = await call("u_ap_owner", `/agents/${demo.id}/publish`, "POST", {});
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /还没选模型/);
  const a = (await call("u_ap_owner", "/resources", "POST", { kind: "agent", name: "日报助手", data: agentData() })).body;
  const ok = await call("u_ap_owner", `/agents/${a.id}/publish`, "POST", {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.status, "ready");
  const back = await call("u_ap_owner", `/agents/${a.id}/unpublish`, "POST", {});
  assert.equal(back.body.data.status, "draft");
  const audit = await call("u_ap_owner", "/audit");
  const actions = (audit.body.entries ?? audit.body).map((e: any) => e.action);
  assert.ok(actions.includes("agent.publish") && actions.includes("agent.unpublish"), JSON.stringify(actions.slice(0, 5)));
});

test("草稿：能编辑它的人都能用它开始会话；只能查看的人要等发布", async () => {
  const a = (await call("u_ap_owner", "/resources", "POST", { kind: "agent", name: "客服助手", data: agentData() })).body;
  assert.equal((await call("u_ap_owner", "/sessions", "POST", { agentId: a.id })).status, 201, "所有者能用草稿");
  assert.equal((await call("u_ap_editor", "/sessions", "POST", { agentId: a.id })).status, 201, "Agent 默认全员可编辑：编辑者能一起调试草稿");
  // 只给 reader 查看权限（模拟「只用不建」的人）
  assert.equal((await call("u_ap_owner", `/assets/${a.id}/sharing`, "PUT", { visibility: "private", grants: [{ userId: "u_ap_reader", permission: "view" }] })).status, 200);
  const denied = await call("u_ap_reader", "/sessions", "POST", { agentId: a.id });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /草稿/);
  await call("u_ap_owner", `/agents/${a.id}/publish`, "POST", {});
  assert.equal((await call("u_ap_reader", "/sessions", "POST", { agentId: a.id })).status, 201, "发布后只能查看的人也能用");
});
