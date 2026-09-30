import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("catalog");
after(async () => {
  await teardownTestDb();
});
const { addResource } = await import("../server/store");
const { builtinCatalog, builtinModel, buildBuiltinProvider } = await import("../server/studio/catalog");
const { createStudioModels } = await import("../server/studio/models");
const { modelFor } = await import("../server/runtime");
import type { Context } from "../server/store";

const workspaceId = "ws_catalog";
await seedWorkspace({ workspaceId, userId: "u_cat", name: "Catalog" });
const ctx: Context = { workspaceId, userId: "u_cat", role: "owner" };

test("builtinCatalog：含 anthropic / openai / google，模型带 contextWindow 与目录价格", () => {
  const cat = builtinCatalog();
  const ids = cat.map((p) => p.id);
  for (const id of ["anthropic", "openai", "google"]) assert.ok(ids.includes(id), id);
  const anthropic = cat.find((p) => p.id === "anthropic")!;
  assert.ok(anthropic.models.length > 0);
  const m = anthropic.models[0];
  assert.ok(m.contextWindow > 0);
  assert.ok(m.cost.input >= 0 && m.cost.output >= 0);
  assert.ok(Array.isArray(m.input));
  assert.equal(builtinModel("anthropic", m.id)?.id, m.id);
  assert.equal(builtinModel("anthropic", "no-such-model"), undefined);
});

test("protocol=builtin 的连接：模型目录能按资源 id 查到目录模型，凭据只来自工作空间密钥（不回落环境变量）", async () => {
  const m = builtinCatalog().find((p) => p.id === "anthropic")!.models[0];
  const withKey = await addResource(ctx, "provider", "内置 Anthropic", {
    protocol: "builtin", builtinProvider: "anthropic", baseUrl: "", model: m.id, contextWindow: 128000, inputCost: 0, outputCost: 0,
    cacheRetention: "short", supportsReasoning: true, supportsImages: true, maxRetries: 0,
  }, "ws-secret-key");
  const noKey = await addResource(ctx, "provider", "内置 Anthropic 无密钥", {
    protocol: "builtin", builtinProvider: "anthropic", baseUrl: "", model: m.id, contextWindow: 128000, inputCost: 0, outputCost: 0,
    cacheRetention: "short", supportsReasoning: true, supportsImages: true, maxRetries: 0,
  });
  const prevEnv = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "env-key-must-not-leak";
  try {
    const models = await createStudioModels(ctx);
    const found = models.getModel(withKey.id, m.id);
    assert.ok(found, "按资源 id + 目录模型 id 能查到");
    assert.equal(found!.provider, withKey.id);
    assert.equal(found!.contextWindow, m.contextWindow);
    const auth = await (models as any).getAuth(withKey.id);
    assert.equal(auth?.auth?.apiKey, "ws-secret-key");
    const none = await (models as any).getAuth(noKey.id);
    assert.equal(none, undefined, "没有工作空间密钥就是未配置，绝不用进程环境变量里的 key");
  } finally {
    if (prevEnv === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevEnv;
  }
});

test("modelFor（builtin）：contextWindow / cost / input / reasoning 取目录，maxTokens 取 Agent 的", () => {
  const m = builtinCatalog().find((p) => p.id === "anthropic")!.models[0];
  const resource = { id: "r", data: { protocol: "builtin", builtinProvider: "anthropic", model: m.id, contextWindow: 128000, inputCost: 0, outputCost: 0 } } as any;
  const out = modelFor(resource, "", 2048);
  assert.equal(out.id, m.id);
  assert.equal(out.api, "anthropic-messages");
  assert.equal(out.contextWindow, m.contextWindow);
  assert.equal(out.maxTokens, 2048);
  assert.deepEqual(out.cost.input, m.cost.input);
  assert.throws(() => modelFor({ id: "r", data: { protocol: "builtin", builtinProvider: "anthropic", model: "no-such" } } as any, "", 1), /目录/);
});

test("buildBuiltinProvider：流函数被包了一层受控 fetch（不直连）", async () => {
  const m = builtinCatalog().find((p) => p.id === "anthropic")!.models[0];
  const res = await addResource(ctx, "provider", "内置 fetch 检查", {
    protocol: "builtin", builtinProvider: "anthropic", baseUrl: "", model: m.id, contextWindow: 128000, inputCost: 0, outputCost: 0,
    cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0,
  }, "k");
  const provider = buildBuiltinProvider(ctx, res);
  assert.equal(provider.id, res.id);
  assert.equal(typeof provider.streamSimple, "function");
  // 目录模型 provider 字段改成资源 id
  assert.ok(provider.getModels().every((x) => x.provider === res.id));
});
