/**
 * 新工作空间沿用哪个模型（fix/sp-speed-model；2026-10-27 本体实测）：Martech 空间的「工作空间默认」是 gemini-2.5-flash，
 * 创建者在那里的 Kumi 单独选了 claude-sonnet-5-5——修前新空间沿用的是工作空间默认（gemini，正确率约 46%），
 * 修后先找够 Kumi 推荐水平的（shared/billing/models.ts recommended，目录里标的是 Claude Sonnet 5.5），没有时沿用 Kumi 在那边真正用的。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("provider-inherit-recommended");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { sha, resources, resource } = await import("../server/store");
const { kumiAgentId, resolveKumiConfig, updateAssistantSettings } = await import("../server/engine/kumi.ts");
const { setDefaultProviderId } = await import("../server/default-model.ts");
const { lockedModelId } = await import("../server/provider-inherit.ts");

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const call = async (cookie: string, path: string, method = "GET", body?: unknown, ws = "") => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, body: json, text };
};
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const data = (model: string) => ({ protocol: "openai", baseUrl: "http://127.0.0.1:9/v1", model, contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 });
const ctxOf = (workspaceId: string, userId: string) => ({ workspaceId, userId, role: "owner" as const });
const inheritedModel = async (ws: string, userId: string) => {
  const p = (await resources(ctxOf(ws, userId), "provider")).find((x) => (x.data as any)?.inherited);
  assert.ok(p, "新空间应该沿用了一条模型");
  const kumi = await resource(ctxOf(ws, userId), await kumiAgentId(ctxOf(ws, userId)), "agent");
  const cfg = await resolveKumiConfig(ctxOf(ws, userId), kumi);
  assert.equal(cfg.providerId, p!.id, "Kumi 用沿用来的这条");
  return lockedModelId(p!, cfg.model);
};

test("实测原样：工作空间默认是 gemini-2.5-flash、Kumi 选了 claude-sonnet-5-5 → 新空间沿用 claude-sonnet-5-5", async () => {
  const W = "ws_rec_martech";
  await seedWorkspace({ workspaceId: W, userId: "u_rec_1", name: "Martech 工作空间" });
  const U = await cookieOf("u_rec_1");
  const mk = async (name: string, model: string) => (await call(U, "/resources", "POST", { kind: "provider", name, data: data(model), secret: "sk-" + name }, W)).body.id as string;
  await mk("openrouter-claude", "~deepseek/deepseek-flash-latest");
  const gemini = await mk("tokenops", "gemini-2.5-flash");
  const sonnet = await mk("低价(sub2api)", "claude-sonnet-5-5");
  await setDefaultProviderId(W, gemini);
  await kumiAgentId(ctxOf(W, "u_rec_1"));
  await updateAssistantSettings({ ...ctxOf(W, "u_rec_1") }, { providerId: sonnet });
  const r = await call(U, "/workspaces", "POST", { name: "新空间" }, W);
  assert.equal(r.status, 201, r.text);
  assert.equal(await inheritedModel(r.body.id, "u_rec_1"), "claude-sonnet-5-5");
});

test("哪里都没有够推荐水平的：沿用 Kumi 在那边真正用的（连接 + 选的模型），不是工作空间默认", async () => {
  const W = "ws_rec_plain";
  await seedWorkspace({ workspaceId: W, userId: "u_rec_2", name: "只有便宜模型" });
  const U = await cookieOf("u_rec_2");
  const mk = async (name: string, model: string) => (await call(U, "/resources", "POST", { kind: "provider", name, data: data(model), secret: "sk-" + name }, W)).body.id as string;
  const flash = await mk("openrouter", "~deepseek/deepseek-flash-latest");
  const gateway = await mk("网关", "gemini-2.5-flash");
  await setDefaultProviderId(W, flash);
  await kumiAgentId(ctxOf(W, "u_rec_2"));
  // Kumi 在那边选了网关这条连接上的另一个模型
  await updateAssistantSettings({ ...ctxOf(W, "u_rec_2") }, { providerId: gateway, model: "gemini-3.8-flash" });
  const r = await call(U, "/workspaces", "POST", { name: "新空间 2" }, W);
  assert.equal(r.status, 201, r.text);
  assert.equal(await inheritedModel(r.body.id, "u_rec_2"), "gemini-3.8-flash");
});
