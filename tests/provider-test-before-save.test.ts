/**
 * 走查 K-32：「保存并测试」测试失败也已保存，列表里留下坏连接。改成先测再存：POST /providers/test 用表单里的配置测试，
 * 不落库；通过了界面再保存。改已有连接时没填新密钥就用已存的那个。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

// 假模型：OpenAI 兼容的流式回复；Authorization 不是 sk-good 时回 401
const model = createServer(async (req, res) => {
  for await (const _ of req);
  if (req.headers.authorization !== "Bearer sk-good") {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.write(chunk({ role: "assistant", content: "OK" }));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const modelUrl = `http://127.0.0.1:${(model.address() as any).port}/v1`;

await setupTestDb("provider-test-before-save");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  model.close();
  await teardownTestDb();
});
const { sha, resources } = await import("../server/store");
const ws = "ws_provider_test";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_pt_owner", name: "PT" });
await insertRow("auth_sessions", { token: sha("tok_pt"), userId: "u_pt_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_pt", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const data = { protocol: "openai", baseUrl: modelUrl, model: "m", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 2 };

test("POST /providers/test：用表单配置测试，失败回 400，不会建出连接", async () => {
  const bad = await call("/providers/test", "POST", { kind: "provider", name: "坏连接", data, secret: "sk-bad" });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.match(bad.body.error, /API Key/);
  assert.equal(bad.body.details?.kind, "auth");
  assert.equal((await resources(owner, "provider")).length, 0, "测试失败不应留下连接");
});

test("POST /providers/test：通过时返回回复，也不落库；已有连接没填新密钥时用已存的密钥", async () => {
  const ok = await call("/providers/test", "POST", { kind: "provider", name: "好连接", data, secret: "sk-good" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.message, "OK");
  assert.equal((await resources(owner, "provider")).length, 0);
  const saved = await call("/resources", "POST", { kind: "provider", name: "好连接", data, secret: "sk-good" });
  assert.equal(saved.status, 201);
  const edited = await call("/providers/test", "POST", { id: saved.body.id, kind: "provider", name: "好连接", data: { ...data, model: "m2" } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
});

test("testThenSave：测试失败不保存，返回失败原因；通过了才保存", async () => {
  const { testThenSave } = await import("../src/features/settings/providers/providerForm.ts");
  const calls: string[] = [];
  const failed = await testThenSave({ test: async () => Promise.reject(new Error("401")), save: async () => (calls.push("save"), { id: "p" }) });
  assert.deepEqual(failed, { ok: false, error: "401" });
  assert.equal(calls.length, 0);
  const passed = await testThenSave({ test: async () => ({ message: "OK" }), save: async () => (calls.push("save"), { id: "p" }) });
  assert.deepEqual(passed, { ok: true, reply: "OK", saved: { id: "p" } });
  assert.deepEqual(calls, ["save"]);
  // 测试通过但保存没成功（校验、冲突、网络）：不算成功
  assert.deepEqual(await testThenSave({ test: async () => ({ message: "OK" }), save: async () => null }), { ok: false, error: null });
});
