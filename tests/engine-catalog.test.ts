import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("catalog");
after(async () => {
  await teardownTestDb();
});
const { addResource } = await import("../server/store");
const { builtinCatalog, builtinModel, buildBuiltinProvider, builtinStreamSimple, isBuiltinProvider, _setOutboundFetchForTests, ALLOWED_BUILTIN_APIS, EXCLUDED_BUILTIN_PROVIDERS } = await import("../server/engine/catalog");
const { createKumiModels } = await import("../server/engine/models");
const { modelFor } = await import("../server/runtime");
import type { Context } from "../server/store";

const workspaceId = "ws_catalog";
await seedWorkspace({ workspaceId, userId: "u_cat", name: "Catalog" });
const ctx: Context = { workspaceId, userId: "u_cat", role: "owner" };

test("builtinCatalog：含 anthropic / openai / mistral（google 因不支持注入 fetch 被白名单排除），模型带 contextWindow 与目录价格", () => {
  const cat = builtinCatalog();
  const ids = cat.map((p) => p.id);
  for (const id of ["anthropic", "openai", "mistral"]) assert.ok(ids.includes(id), id);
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
    const models = await createKumiModels(ctx);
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
  // contextWindow / 单价填 0 = 沿用目录（非 0 会覆盖，见终审 I6 的用例）
  const resource = { id: "r", data: { protocol: "builtin", builtinProvider: "anthropic", model: m.id, contextWindow: 0, inputCost: 0, outputCost: 0 } } as any;
  const out = modelFor(resource, "", 2048);
  assert.equal(out.id, m.id);
  assert.equal(out.api, "anthropic-messages");
  assert.equal(out.contextWindow, m.contextWindow);
  assert.equal(out.maxTokens, 2048);
  assert.deepEqual(out.cost.input, m.cost.input);
  assert.throws(() => modelFor({ id: "r", data: { protocol: "builtin", builtinProvider: "anthropic", model: "no-such" } } as any, "", 1), /内置模型列表/);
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

test("终审 C4：内置目录只列出支持注入 fetch 且只需 API Key 的 provider；bedrock / google / azure / cloudflare / copilot / codex 不在其中", () => {
  const ids = builtinCatalog().map((p) => p.id);
  for (const bad of ["amazon-bedrock", "google", "google-vertex", "azure-openai-responses", "azure", "cloudflare-ai-gateway", "cloudflare-workers-ai", "github-copilot", "openai-codex", "radius"]) {
    assert.ok(!ids.includes(bad), `${bad} 不该出现在目录里`);
    assert.equal(isBuiltinProvider(bad), false, bad);
  }
  for (const good of ["anthropic", "openai", "openrouter", "deepseek", "mistral"]) assert.ok(ids.includes(good), good);
  assert.ok(EXCLUDED_BUILTIN_PROVIDERS.has("azure"), "pi-ai 1.0.3 起 azure 也有 openai-completions 模型，endpoint 来自运营方环境变量，必须排除");
  for (const p of builtinCatalog()) {
    assert.ok(p.models.length > 0, p.id);
    for (const m of p.models) assert.ok(ALLOWED_BUILTIN_APIS.has(m.api), `${p.id}/${m.id} 的 api ${m.api} 不在白名单`);
  }
});

test("终审 C4：目录里每个 provider 的流函数都真的走注入的 fetch（出站受控）", async () => {
  const calls: string[] = [];
  _setOutboundFetchForTests(async (input: any) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ error: { message: "probe" } }), { status: 500, headers: { "Content-Type": "application/json" } });
  });
  try {
    for (const p of builtinCatalog()) {
      const m = builtinModel(p.id, p.models[0].id)!;
      calls.length = 0;
      try {
        const r = await builtinStreamSimple(p.id)({ ...m, provider: p.id }, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "probe-key", maxRetries: 0 });
        // 有的实现返回可迭代流，需要消费到底才会发请求
        if (r && typeof r[Symbol.asyncIterator] === "function") for await (const _ of r) { /* drain */ }
        else if (r && typeof r.result === "function") await r.result().catch(() => undefined);
      } catch {
        /* 500 会以异常或错误事件结束，这里只关心 fetch 是否被调用 */
      }
      assert.ok(calls.length >= 1, `${p.id}（api ${m.api}）没有经过注入的 fetch`);
      assert.ok(!calls.some((u) => u.includes("probe-key")), "URL 里不能有 API Key");
    }
  } finally {
    _setOutboundFetchForTests(undefined);
  }
});

test("终审 I6：builtin 连接上手改的 contextWindow / 单价（非 0）覆盖目录值，0 表示沿用目录", () => {
  const m = builtinCatalog().find((p) => p.id === "anthropic")!.models[0];
  const base = { id: "p", kind: "provider", name: "x", createdAt: 0, updatedAt: 0, workspaceId, data: { protocol: "builtin", builtinProvider: "anthropic", model: m.id } } as any;
  const overridden = modelFor({ ...base, data: { ...base.data, contextWindow: 5000, inputCost: 1.5, outputCost: 2.5 } }, "", 1024);
  assert.equal(overridden.contextWindow, 5000);
  assert.equal(overridden.cost.input, 1.5);
  assert.equal(overridden.cost.output, 2.5);
  const fromCatalog = modelFor({ ...base, data: { ...base.data, contextWindow: 0, inputCost: 0, outputCost: 0 } }, "", 1024);
  assert.equal(fromCatalog.contextWindow, m.contextWindow);
  assert.equal(fromCatalog.cost.input, m.cost.input);
});
