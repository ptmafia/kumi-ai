/**
 * Kumi 模型（平台托管模型，计划 B1；设计 9.1）。上游是本地假的 OpenAI 兼容服务（不调真实模型、不读 .env）：
 *   - 可选模型 = 本区域目录 ∩ 已配 Key 的上游；一个都没配时不建连接（本地开发、测试照旧演示模型）；
 *   - 出站请求带平台 Key、发到上游地址、经过 llmFetch（私网保护照旧）；Key 不进资源、Model 对象、日志；
 *   - 租户不能新建、修改、删除、设密钥这条连接；自建连接即便指向上游地址也用不到平台 Key；
 *   - 新工作空间有连接且是默认、示例 Agent 用它；已有默认不改；启动补建幂等；
 *   - harness 真跑（runs.mode = live）；会话标题、Agent 起草、评估评判三处走 kumi 连接能调通。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, stopInflightRuns } from "./helpers/db.ts";

// 只用测试自己设的值：先清掉进程里可能有的平台 Key 与区域
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
const DEEPSEEK_KEY = "sk-platform-deepseek-7f3a9c2e5b81d4";
const ANTHROPIC_KEY = "platform-anthropic-plain-key-93c1e0aa";
const allowPrivate = () => {
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
};
const denyPrivate = () => {
  delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
  delete process.env.PRIVATE_INTEGRATION_HOSTS;
};
allowPrivate();

await setupTestDb("kumi-provider");

// ---- 假上游：记录每次请求（地址、认证头、请求体），OpenAI 兼容流式回复；/v1/messages 记下后回 400 ----
type Seen = { url: string; authorization: string; apiKeyHeader: string; body: any };
const seen: Seen[] = [];
let reply: (body: any) => { text: string } | { tool: string; args: unknown } = () => ({ text: "你好，我是 Kumi 模型" });
const upstream: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seen.push({ url: req.url ?? "", authorization: String(req.headers.authorization ?? ""), apiKeyHeader: String(req.headers["x-api-key"] ?? ""), body });
  if (!req.url?.endsWith("/chat/completions")) {
    res.writeHead(400, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fake upstream" } }));
  }
  const r = reply(body);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta: unknown, finish: string | null = null) =>
    res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant" });
  if ("tool" in r) {
    chunk({ tool_calls: [{ index: 0, id: "call_k1", type: "function", function: { name: r.tool, arguments: JSON.stringify(r.args) } }] });
    chunk({}, "tool_calls");
  } else {
    chunk({ content: r.text });
    chunk({}, "stop");
  }
  res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`);
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const upstreamOrigin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;

const kp = await import("../server/billing/kumi-provider.ts");
const { _setUpstreamBaseUrlForTests, providerSupportsImages } = await import("../server/billing/kumi-catalog.ts");
for (const u of ["deepseek", "dashscope", "moonshot", "openrouter", "openai"] as const) _setUpstreamBaseUrlForTests(u, `${upstreamOrigin}/v1`);
_setUpstreamBaseUrlForTests("anthropic", upstreamOrigin);

const { resources, resource, addResource, updateResource } = await import("../server/store");
const { createWorkspace } = await import("../server/seed");
const { storedDefaultProviderId, setDefaultProviderId } = await import("../server/default-model");
const { createKumiModels } = await import("../server/engine/models");
const { modelFor, streamFor } = await import("../server/runtime");
const { log, createLogger } = await import("../server/log");
const { repo } = await import("../server/db/data-source.ts");
const { Workspaces, Sessions } = await import("../server/db/entities.ts");
import type { Context } from "../server/store";
import type { Resource } from "../shared/types";

// 拦截 log.*：整个文件里写出的日志都不能带平台 Key
const logged: string[] = [];
for (const level of ["debug", "info", "warn", "error"] as const) {
  const orig = log[level];
  (log as Record<string, unknown>)[level] = (m: string, f?: Record<string, unknown>) => {
    logged.push(m + " " + JSON.stringify(f ?? {}, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v)));
    return orig(m, f);
  };
}

// 接口用例的工作空间（首个账号的 setup 只能做一次，所以在种别的用户之前建）：建的那一刻平台配着 DeepSeek，于是有 Kumi 模型连接
const { startApp } = await import("./helpers/scripted-model.ts");
process.env.KUMI_REGION = "cn";
process.env.KUMI_MODEL_KEY_DEEPSEEK = DEEPSEEK_KEY;
const app = await startApp();
delete process.env.KUMI_REGION;
delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
after(async () => {
  await stopInflightRuns();
  await app.close();
  await new Promise<void>((r) => {
    upstream.closeAllConnections();
    upstream.close(() => r());
  });
  await teardownTestDb();
  for (const l of logged) {
    assert.ok(!l.includes(DEEPSEEK_KEY), "日志里不能有平台 Key：" + l.slice(0, 200));
    assert.ok(!l.includes(ANTHROPIC_KEY), "日志里不能有平台 Key：" + l.slice(0, 200));
  }
});

const ids = (list: readonly { id: string }[]) => list.map((m) => m.id).sort();
const kumiOf = async (ctx: Context) => (await resources(ctx, "provider")).filter((p) => p.data?.protocol === "kumi");
const ownerCtx = (workspaceId: string, userId: string): Context => ({ workspaceId, userId, role: "owner" });

test("可选模型：本区域目录 ∩ 已配 Key 的上游；一个都没配时为空", () => {
  assert.deepEqual(kp.availableManagedModels("cn"), []);
  assert.deepEqual(kp.availableManagedModels("global"), []);
  process.env.KUMI_MODEL_KEY_DEEPSEEK = DEEPSEEK_KEY;
  try {
    assert.deepEqual(ids(kp.availableManagedModels("cn")), ["deepseek-flash", "deepseek-v4-pro"]);
    // global 名单里只有 DeepSeek Flash 走 deepseek 上游
    assert.deepEqual(ids(kp.availableManagedModels("global")), ["deepseek-flash"]);
    process.env.KUMI_MODEL_KEY_OPENAI = "openai-platform-key-123456";
    process.env.KUMI_MODEL_KEY_ANTHROPIC = ANTHROPIC_KEY;
    process.env.KUMI_MODEL_KEY_OPENROUTER = "or-platform-key-123456";
    process.env.KUMI_MODEL_KEY_DASHSCOPE = "ds-platform-key-123456";
    process.env.KUMI_MODEL_KEY_MOONSHOT = "ms-platform-key-123456";
    assert.deepEqual(ids(kp.availableManagedModels("global")), ["claude-haiku-4.5", "claude-opus-5.5", "claude-sonnet-5.5", "deepseek-flash", "gemini-3.8-flash", "gpt-5.6-luna", "gpt-5.6-sol"]);
    // 中国区只放国产模型：配了境外上游的 Key 也不出现
    assert.deepEqual(ids(kp.availableManagedModels("cn")), ["deepseek-flash", "deepseek-v4-pro", "kimi-k2.6", "kimi-k3", "qwen-flash", "qwen-max"]);
    assert.equal(kp.defaultManagedModel("global")?.id, "gpt-5.6-luna");
    assert.equal(kp.defaultManagedModel("cn")?.id, "deepseek-flash");
    // 看不看得懂图片按 Agent 选的模型（空 = 默认模型）
    process.env.KUMI_REGION = "global";
    assert.equal(providerSupportsImages({ data: { protocol: "kumi" } }, ""), true, "GPT-5.6 Luna 能看图片");
    assert.equal(providerSupportsImages({ data: { protocol: "kumi" } }, "deepseek-flash"), false);
    assert.equal(providerSupportsImages({ data: { protocol: "openai", supportsImages: true } }, "deepseek-flash"), true);
    delete process.env.KUMI_REGION;
    // 空白值等于没配
    process.env.KUMI_MODEL_KEY_OPENAI = "  ";
    assert.equal(kp.defaultManagedModel("global")?.id, "deepseek-flash", "默认模型的上游没配 Key 时退到第一个可用的");
  } finally {
    for (const u of ["OPENAI", "ANTHROPIC", "OPENROUTER", "DASHSCOPE", "MOONSHOT", "DEEPSEEK"]) delete process.env[`KUMI_MODEL_KEY_${u}`];
  }
});

test("平台一个托管模型都没配：新工作空间不建连接，示例 Agent 照旧用演示模型；启动补建什么都不做", async () => {
  const { seedUser } = await import("./helpers/db.ts");
  await seedUser("u_nokey");
  const ws = await createWorkspace("u_nokey", "无托管模型");
  const ctx = ownerCtx(ws.id, "u_nokey");
  assert.equal((await kumiOf(ctx)).length, 0);
  const agents = await resources(ctx, "agent");
  assert.equal(agents[0].data.providerId, "demo");
  assert.equal(await kp.ensureKumiConnections(), 0);
  assert.equal((await kumiOf(ctx)).length, 0);
});

// 以下用例：中国区、平台配了 DeepSeek 的 Key（顶层语句在所有用例之前执行，所以放进一个准备用例里按顺序生效）
test("准备：KUMI_REGION=cn、配 KUMI_MODEL_KEY_DEEPSEEK", () => {
  process.env.KUMI_REGION = "cn";
  process.env.KUMI_MODEL_KEY_DEEPSEEK = DEEPSEEK_KEY;
});

let kumiWs = "";
let kumi: Resource;
test("新工作空间：建「Kumi 模型」连接、设成默认、示例 Agent 用它；资源里看不到 Key、带可选模型", async () => {
  const { seedUser } = await import("./helpers/db.ts");
  await seedUser("u_kumi");
  const ws = await createWorkspace("u_kumi", "有托管模型", "en");
  kumiWs = ws.id;
  const ctx = ownerCtx(ws.id, "u_kumi");
  const list = await kumiOf(ctx);
  assert.equal(list.length, 1);
  kumi = list[0];
  assert.equal(kumi.name, "Kumi models", "名字按创建者的语言");
  assert.equal(kumi.hasSecret, true, "列表上算「有密钥」：默认模型的选取与「还没填 API Key」都按它");
  assert.equal(await storedDefaultProviderId(ws.id), kumi.id);
  const agents = await resources(ctx, "agent");
  // Kumi 行上不写死连接（稳定性反馈 I8）：用哪条按设置现算——没选时是工作空间默认，即「Kumi 模型」
  const { kumiModelChoice } = await import("../server/engine/kumi");
  assert.equal(agents[0].data.providerId, "demo");
  assert.equal((await kumiModelChoice(ws.id, null, { providerId: agents[0].data.providerId, model: "" })).providerId, kumi.id);
  assert.equal(kumi.data.model, "deepseek-flash");
  assert.deepEqual(
    kumi.data.models.map((m: { id: string; tier: string; estimate: number; allowed: boolean }) => [m.id, m.tier, m.estimate, m.allowed]),
    [
      ["deepseek-flash", "economy", 6, true],
      ["deepseek-v4-pro", "standard", 21, true],
    ],
  );
  const json = JSON.stringify(await resources(ctx)) + JSON.stringify(await resource(ctx, kumi.id));
  assert.ok(!json.includes(DEEPSEEK_KEY), "资源返回里不能有平台 Key");
  // Model 对象（会被序列化、写日志）里也没有
  const m = modelFor(kumi, "deepseek-v4-pro", 1024);
  assert.equal(m.id, "deepseek-v4-pro");
  assert.equal(m.api, "openai-completions");
  assert.equal(m.maxTokens, 1024);
  assert.ok(m.cost.input > 0 && m.cost.output > 0, "单价换算成每百万 tokens 美元");
  assert.ok(!JSON.stringify(m).includes(DEEPSEEK_KEY));
  assert.throws(() => modelFor(kumi, "claude-opus-5.5", 1024), /Kumi 模型/, "本区域没有、或上游没配 Key 的模型不能用");
});

test("已有默认模型的不改；启动补建幂等（缺的补上、已有的不重复建）", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_kumi_existing", userId: "u_existing" });
  const own = await addResource(ctx, "provider", "自己的 OpenAI", { protocol: "openai", baseUrl: "https://api.example.com/v1", model: "m", contextWindow: 16000, maxRetries: 0 }, "tenant-key-123456");
  await setDefaultProviderId(ctx.workspaceId, own.id);
  const { seedUser } = await import("./helpers/db.ts");
  await seedUser("u_bare");
  await repo(Workspaces).insert({ id: "ws_kumi_bare", name: "没有默认", createdAt: Date.now(), settings: "{}" });
  const { Memberships } = await import("../server/db/entities.ts");
  await repo(Memberships).insert({ workspaceId: "ws_kumi_bare", userId: "u_bare", role: "owner" });
  const created = await kp.ensureKumiConnections();
  assert.ok(created >= 2, `补建了 ${created} 条`);
  assert.equal(await kp.ensureKumiConnections(), 0, "第二次什么都不建");
  assert.equal((await kumiOf(ctx)).length, 1);
  assert.equal(await storedDefaultProviderId(ctx.workspaceId), own.id, "已有默认的不改");
  const bare = ownerCtx("ws_kumi_bare", "u_bare");
  const k = await kumiOf(bare);
  assert.equal(k.length, 1);
  assert.equal(await storedDefaultProviderId("ws_kumi_bare"), k[0].id, "没有默认的设成 Kumi 模型");
  assert.equal(k[0].name, "Kumi 模型");
  // 同一工作空间并发补建只留一条
  await Promise.all([kp.ensureKumiConnection(bare), kp.ensureKumiConnection(bare)]);
  assert.equal((await kumiOf(bare)).length, 1);
});

test("出站：Authorization 是平台 Key、地址是上游、模型名换成上游的；调用方传的 apiKey 不用", async () => {
  seen.length = 0;
  const ctx = ownerCtx(kumiWs, "u_kumi");
  const model = modelFor(kumi, "deepseek-flash", 64);
  const result = await streamFor(kumi)(model as any, { systemPrompt: "hi", messages: [{ role: "user", content: "你好", timestamp: Date.now() }] }, { apiKey: "tenant-supplied-key", maxTokens: 64, maxRetries: 0 } as any).result();
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "/v1/chat/completions");
  assert.equal(seen[0].authorization, `Bearer ${DEEPSEEK_KEY}`);
  assert.equal(seen[0].body.model, "deepseek-v4-flash");
  // harness 路径：Models 上的认证结果只是占位，不是平台 Key
  const models = await createKumiModels(ctx);
  const auth = await (models as any).getAuth(kumi.id);
  assert.ok(auth, "Kumi 模型算已配置");
  assert.ok(!JSON.stringify(auth).includes(DEEPSEEK_KEY), "认证结果里不放平台 Key");
  const listed = models.getProvider(kumi.id)!.getModels();
  assert.deepEqual(ids(listed), ["deepseek-flash", "deepseek-v4-pro"]);
  assert.ok(listed.every((m) => m.provider === kumi.id));
  assert.ok(!JSON.stringify(listed).includes(DEEPSEEK_KEY));
  void ctx;
});

test("出站经过 llmFetch：私网地址没放行时请求被拦下，假上游收不到", async () => {
  seen.length = 0;
  denyPrivate();
  try {
    const model = modelFor(kumi, "deepseek-flash", 64);
    const result = await streamFor(kumi)(model as any, { systemPrompt: "hi", messages: [{ role: "user", content: "你好", timestamp: Date.now() }] }, { maxTokens: 64, maxRetries: 0 } as any).result();
    assert.equal(result.stopReason, "error");
    assert.equal(seen.length, 0);
    assert.ok(!String(result.errorMessage).includes(DEEPSEEK_KEY));
  } finally {
    allowPrivate();
  }
});

test("Anthropic 上游：x-api-key 是平台 Key（global 区域）", async () => {
  seen.length = 0;
  process.env.KUMI_REGION = "global";
  process.env.KUMI_MODEL_KEY_ANTHROPIC = ANTHROPIC_KEY;
  try {
    const m = modelFor(kumi, "claude-haiku-4.5", 64);
    assert.equal(m.api, "anthropic-messages");
    const result = await streamFor(kumi)(m as any, { systemPrompt: "hi", messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }, { maxTokens: 64, maxRetries: 0 } as any).result();
    assert.equal(result.stopReason, "error", "假上游对 /v1/messages 回 400");
    assert.equal(seen.length, 1);
    assert.ok(seen[0].url.startsWith("/v1/messages"), seen[0].url);
    assert.equal(seen[0].apiKeyHeader, ANTHROPIC_KEY);
    assert.equal(seen[0].body.model, "claude-haiku-4-5");
  } finally {
    process.env.KUMI_REGION = "cn";
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
  }
});

test("日志脱敏：平台 Key 即使不是 sk- 开头，写进日志也被遮掉", () => {
  process.env.KUMI_MODEL_KEY_ANTHROPIC = ANTHROPIC_KEY;
  try {
    const lines: string[] = [];
    const l = createLogger({ format: "json", write: (x) => void lines.push(x) });
    l.error("upstream failed", { err: new Error(`401 invalid key ${ANTHROPIC_KEY}`), header: `x-api-key: ${ANTHROPIC_KEY}` });
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes(ANTHROPIC_KEY), lines[0]);
  } finally {
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
  }
});

// ---- 租户接口（登录用户）：四条写路径全部拒绝 ----
test("租户不能新建、修改、设密钥、删除、改名、分享「Kumi 模型」连接", async () => {
  const list = (await app.request("/resources")).body as Resource[];
  const k = list.find((r) => r.kind === "provider" && r.data?.protocol === "kumi");
  assert.ok(k, "setup 建的工作空间有 Kumi 模型连接");
  assert.ok(!JSON.stringify(list).includes(DEEPSEEK_KEY));
  const create = await app.request("/resources", "POST", { kind: "provider", name: "冒充", data: { protocol: "kumi", baseUrl: "", model: "deepseek-flash" } });
  assert.equal(create.status, 403, create.text);
  assert.match(create.text, /Kumi 模型由平台提供/);
  const update = await app.request(`/resources/${k!.id}`, "PUT", { kind: "provider", name: "改名", data: { protocol: "openai", baseUrl: "https://evil.example.com/v1", model: "x" } });
  assert.equal(update.status, 403, update.text);
  const secret = await app.request(`/resources/${k!.id}`, "PUT", { kind: "provider", name: k!.name, data: { protocol: "openai", baseUrl: "https://api.deepseek.com", model: "x" }, secret: "tenant-key-123456" });
  assert.equal(secret.status, 403, secret.text);
  const del = await app.request(`/resources/${k!.id}`, "DELETE");
  assert.equal(del.status, 403, del.text);
  const delAsset = await app.request(`/assets/${k!.id}?purge=1`, "DELETE");
  assert.equal(delAsset.status, 403, delAsset.text);
  const rename = await app.request(`/assets/${k!.id}`, "PATCH", { name: "改个名" });
  assert.equal(rename.status, 403, rename.text);
  const test2 = await app.request(`/providers/${k!.id}/test`, "POST", {});
  assert.equal(test2.status, 400, test2.text);
  const still = (await app.request(`/resources/${k!.id}`)).body as Resource;
  assert.equal(still.data.protocol, "kumi");
  assert.equal(still.name, k!.name);
  // 设为默认可以
  const def = await app.request("/settings/default-model", "PATCH", { providerId: k!.id });
  assert.equal(def.status, 200, def.text);
});

test("租户自建 openai 兼容连接、地址指向上游：用的是工作空间密钥，用不到平台 Key", async () => {
  seen.length = 0;
  const r = await app.request("/resources", "POST", { kind: "provider", name: "自建 DeepSeek", data: { protocol: "openai", baseUrl: `${upstreamOrigin}/v1`, model: "deepseek-v4-flash", contextWindow: 16000, maxRetries: 0 } });
  assert.equal(r.status, 201, r.text);
  const own = r.body as Resource;
  const ctx: Context = { workspaceId: app.workspace, userId: "x", role: "owner", trusted: true };
  const models = await createKumiModels(ctx);
  assert.equal(await (models as any).getAuth(own.id), undefined, "没填密钥就是未配置，绝不回落平台 Key");
  // 没有密钥：pi-ai 直接拒绝（No API key），根本不发请求
  await assert.rejects(async () => streamFor(own)(modelFor(own, "", 64) as any, { systemPrompt: "hi", messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }, { maxTokens: 64, maxRetries: 0 } as any).result(), /No API key/);
  for (const s of seen) assert.ok(!s.authorization.includes(DEEPSEEK_KEY), "自建连接的请求不带平台 Key");
  const t = await app.request(`/providers/${own.id}/test`, "POST", {});
  assert.equal(t.status, 400, "没有密钥不能测试");
  for (const s of seen) assert.ok(!s.authorization.includes(DEEPSEEK_KEY));
});

test("Agent 选 Kumi 模型：模型必须是可选模型之一", async () => {
  const k = ((await app.request("/resources")).body as Resource[]).find((r) => r.data?.protocol === "kumi")!;
  const bad = await app.request("/resources", "POST", { kind: "agent", name: "错模型", data: { prompt: "p", providerId: k.id, model: "gpt-unknown" } });
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.text, /Kumi 模型/);
  const ok = await app.request("/resources", "POST", { kind: "agent", name: "对模型", data: { prompt: "p", providerId: k.id, model: "deepseek-v4-pro" } });
  assert.equal(ok.status, 201, ok.text);
});

test("harness 真跑：不填 Key，示例 Agent 用 Kumi 模型回答（runs.mode = live）；会话标题也走 Kumi 模型", async () => {
  seen.length = 0;
  reply = (body) => {
    // 会话标题的请求只要 32 个 token（TITLE_STREAM_OPTIONS）
    return Number(body.max_tokens ?? body.max_completion_tokens) <= 64 ? { text: "Kumi 测试会话" } : { text: "你好，我是 Kumi 模型" };
  };
  const agents = ((await app.request("/resources")).body as Resource[]).filter((r) => r.kind === "agent");
  const example = agents.find((a) => a.data.status === "ready")!;
  const k = ((await app.request("/resources")).body as Resource[]).find((r) => r.data?.protocol === "kumi")!;
  const { kumiModelChoice } = await import("../server/engine/kumi");
  assert.equal((await kumiModelChoice(example.workspaceId, null, { providerId: example.data.providerId, model: "" })).providerId, k.id, "示例 Agent（Kumi）默认用 Kumi 模型（按设置现算，稳定性反馈 I8）");
  const s = await app.request("/sessions", "POST", { agentId: example.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "你好" });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 500));
  assert.equal(done.mode, "live");
  const msgs = await app.request(`/sessions/${s.body.id}`);
  assert.match(JSON.stringify(msgs.body), /你好，我是 Kumi 模型/);
  assert.ok(seen.length >= 1);
  assert.ok(seen.every((x) => x.authorization === `Bearer ${DEEPSEEK_KEY}`));
  // 会话标题（不经 harness）：等它异步写好
  let title = "";
  for (let i = 0; i < 100 && title !== "Kumi 测试会话"; i++) {
    title = (await repo(Sessions).findOneBy({ id: s.body.id }))?.name ?? "";
    if (title !== "Kumi 测试会话") await new Promise((res) => setTimeout(res, 30));
  }
  assert.equal(title, "Kumi 测试会话");
});

test("评估评判与 Agent 起草走 Kumi 模型能调通", async () => {
  const k = ((await app.request("/resources")).body as Resource[]).find((r) => r.data?.protocol === "kumi")!;
  const ctx: Context = { workspaceId: app.workspace, userId: "x", role: "owner" };
  seen.length = 0;
  reply = () => ({ text: '{"score": 1, "reason": "ok"}' });
  const { providerCompleter } = await import("../server/evals/deepeval.ts");
  const complete = await providerCompleter(ctx, k.id, "deepseek-v4-pro");
  assert.match(await complete("评一下", undefined), /score/);
  assert.equal(seen.at(-1)!.body.model, "deepseek-v4-pro");
  assert.equal(seen.at(-1)!.authorization, `Bearer ${DEEPSEEK_KEY}`);

  seen.length = 0;
  const { DRAFT_TOOL, resetDraftLimits } = await import("../server/engine/agent-draft.ts");
  resetDraftLimits?.();
  reply = () => ({
    tool: DRAFT_TOOL,
    args: {
      name: "活动策划助手",
      description: "根据目标和预算产出活动方案",
      instructions: "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时一次问完。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n数据和假设分开写；拿不到的数据直说，不编。",
      emoji: "📣",
      color: "violet",
      capabilities: [],
      starters: ["帮我策划双 11 大促"],
      interactiveCards: true,
      suggestions: [],
    },
  });
  const d = await app.request("/agents/draft", "POST", { description: "帮我策划营销活动：问清目标和预算，给出时间线、渠道组合和预算拆分。" });
  assert.equal(d.status, 200, d.text);
  assert.equal(d.body.draft?.name ?? d.body.name, "活动策划助手");
  assert.ok(seen.length >= 1);
  assert.ok(seen.every((x) => x.authorization === `Bearer ${DEEPSEEK_KEY}`));
});
