/** 走查 K-03：工作空间默认模型（PATCH /settings/default-model），bootstrap 带出；构建助手也用它。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("default-model-api");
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
const ws = "ws_default_model";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_dm_owner", name: "DM" });
await addMember(ws, "u_dm_editor", "editor");
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}`;
  await insertRow("auth_sessions", { token: sha(token), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_dm_owner");
const EDITOR = await cookieOf("u_dm_editor");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const providerData = (model: string) => ({ protocol: "openai", baseUrl: "https://api.openai.com/v1", model, contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 2 });

test("默认模型：所有者可以设、可以清空；编辑者不能设；不存在的连接不能设；bootstrap 带出", async () => {
  const p1 = await addResource(owner, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const p2 = await addResource(owner, "provider", "备用模型", providerData("gpt-b"), "sk-2");
  assert.equal((await call(EDITOR, "/settings/default-model", "PATCH", { providerId: p2.id })).status, 403);
  assert.equal((await call(OWNER, "/settings/default-model", "PATCH", { providerId: "provider_missing" })).status, 404);
  const set = await call(OWNER, "/settings/default-model", "PATCH", { providerId: p2.id });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await call(EDITOR, "/bootstrap")).body.settings.defaultProviderId, p2.id);
  assert.equal((await call(OWNER, "/settings/default-model", "PATCH", { providerId: null })).status, 200);
  assert.equal((await call(OWNER, "/bootstrap")).body.settings.defaultProviderId ?? null, null);
  void p1;
});

test("构建助手：新建时用工作空间默认模型（不是第一个连接）", async () => {
  // 选「服务端列表里排第一的」以外的那一条：之前的实现直接取第一条，这样才测得出区别
  const { resources } = await import("../server/store");
  const list = await resources(owner, "provider");
  const second = list[list.length - 1];
  assert.notEqual(second.id, list[0].id);
  await call(OWNER, "/settings/default-model", "PATCH", { providerId: second.id });
  const { ensureIntegrationAssistant } = await import("../server/integrations/assistant.ts");
  const id = await ensureIntegrationAssistant(owner, "zh");
  const agent = (await call(OWNER, "/bootstrap")).body.resources.find((r: any) => r.id === id);
  assert.equal(agent.data.providerId, second.id);
});
