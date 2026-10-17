/**
 * 调用被中止（超时 / 取消）后，到上游的连接要真的断开（2026-10-17：怀疑评判超时后客户端没关连接，真实服务商下会一直占着连接、
 * 继续生成、继续计费）。假上游无限流出分片，记录连接断开的时间：中止后 1 秒内必须看到断开，之后不再往外写、也不再记计量。
 * 覆盖运行外的模型调用（评估评判、会话标题、Agent 起草、记忆整理共用的 meteredStream：工作空间 Models 与旧路径、OpenAI 兼容 /
 * Anthropic 协议、流到一半 / 还没到响应头、Kumi 模型的上游流）、集成调用、MCP 工具调用。运行内的取消见 tests/engine-wiring.test.ts
 * 「取消运行后，挂在 provider 上的连接在 1 秒内被关闭」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.EVAL_JUDGE_TIMEOUT_MS = "1500";
process.env.EVAL_JUDGE_RETRY_BACKOFF_MS = "50";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("eval-judge-abort");
const { addResource, now } = await import("../server/store");
const { providerCompleter } = await import("../server/evals/deepeval");
const { meterIdle, meteredStream } = await import("../server/billing/meter");
const { modelFor } = await import("../server/runtime");
const { kumiStream, _setUpstreamBaseUrlForTests } = await import("../server/billing/kumi-catalog");
const { callIntegration } = await import("../server/integrations/engine");
const { connectMcp } = await import("../server/mcp");
const { repo } = await import("../server/db/data-source");
const { UsageEvents } = await import("../server/db/entities");

/** 每个请求：路径、开始时间、连接断开时间、断开前流出的分片数 */
type Hit = { path: string; model: string; startedAt: number; closedAt?: number; written: number };
const hits: Hit[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 每 100ms 流出一块，直到客户端断开 */
function endless(res: ServerResponse, hit: Hit, piece: () => string) {
  const timer = setInterval(() => {
    if (hit.closedAt) return clearInterval(timer);
    hit.written++;
    res.write(piece());
  }, 100);
}
const mcpSessions = new Set<string>();
const raw: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  const body = text ? JSON.parse(text) : {};
  const path = new URL(req.url ?? "/", "http://x").pathname;
  // MCP：握手、列工具正常回；tools/call 回一条永远不结束的 SSE（只发注释保活）
  if (path === "/mcp") {
    if (req.method === "GET") return void res.writeHead(405).end();
    if (body.id == null) return void res.writeHead(202).end();
    const json = (result: unknown, headers: Record<string, string> = {}) => res.writeHead(200, { "content-type": "application/json", ...headers }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    if (body.method === "initialize") {
      const s = "sess-" + mcpSessions.size;
      mcpSessions.add(s);
      return json({ protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "endless", version: "1" } }, { "Mcp-Session-Id": s });
    }
    if (body.method === "tools/list") return json({ tools: ["slow", "fast"].map((name) => ({ name, inputSchema: { type: "object", properties: {} } })) });
    if (body.params?.name === "fast") return json({ content: [{ type: "text", text: "fast-ok" }] });
    const hit: Hit = { path, model: "mcp", startedAt: Date.now(), written: 0 };
    hits.push(hit);
    res.on("close", () => (hit.closedAt ??= Date.now()));
    res.writeHead(200, { "content-type": "text/event-stream" });
    return endless(res, hit, () => ": keep-alive\n\n");
  }
  const model = String(body.model ?? path);
  const hit: Hit = { path, model, startedAt: Date.now(), written: 0 };
  hits.push(hit);
  res.on("close", () => (hit.closedAt ??= Date.now()));
  // late：响应头迟迟不来（连接建立、请求已发出，上游还在排队 / 首字慢）
  if (model.startsWith("late")) {
    await sleep(10_000);
    if (hit.closedAt) return;
  }
  if (path === "/int/endless") {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"rows":[');
    return endless(res, hit, () => '{"x":1},');
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (path.endsWith("/messages")) {
    const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    res.write(ev("message_start", { message: { id: "m", type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } }));
    res.write(ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
    return endless(res, hit, () => ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "·" } }));
  }
  const sse = (delta: unknown) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
  res.write(sse({ role: "assistant" }));
  endless(res, hit, () => sse({ content: "·" }));
});
await new Promise<void>((r) => raw.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(raw.address() as any).port}`;

after(async () => {
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  raw.closeAllConnections();
  raw.close();
  await teardownTestDb();
});

const ws = "ws_judge_abort";
await seedWorkspace({ workspaceId: ws, userId: "u_ja", name: "J" });
const ctx = { workspaceId: ws, userId: "u_ja", role: "owner" as const };
const openai = await addResource(ctx, "provider", "OpenAI 兼容", { protocol: "openai", baseUrl: origin + "/v1", model: "endless", contextWindow: 16000, maxRetries: 2 }, "k");
const anthropic = await addResource(ctx, "provider", "Anthropic", { protocol: "anthropic", baseUrl: origin, model: "endless-a", contextWindow: 16000, maxRetries: 2 }, "k");
const usageRows = () => repo(UsageEvents).count({ where: { workspaceId: ws } });

/** 断言：中止时刻 abortedAt 之后 1 秒内上游看到断开，再等 800ms 不再流出分片、计量行数不变 */
async function assertReleased(hit: Hit | undefined, abortedAt: number, label: string) {
  assert.ok(hit, `${label}：请求没有到达上游`);
  for (let i = 0; i < 20 && !hit.closedAt; i++) await sleep(50);
  assert.ok(hit.closedAt, `${label}：中止 1 秒后上游还没看到连接断开（已流出 ${hit.written} 块）`);
  assert.ok(hit.closedAt - abortedAt < 1000, `${label}：连接在中止 ${hit.closedAt - abortedAt}ms 后才断开`);
  await meterIdle();
  const written = hit.written;
  const rows = await usageRows();
  await sleep(800);
  await meterIdle();
  assert.equal(hit.written, written, `${label}：断开后上游不应再流出分片`);
  assert.equal(await usageRows(), rows, `${label}：断开后不应再记计量`);
}

for (const [label, providerId, model] of [
  ["OpenAI 兼容、流到一半", openai.id, "endless"],
  ["OpenAI 兼容、响应头还没到", openai.id, "late"],
  ["Anthropic、流到一半", anthropic.id, "endless-a"],
  ["Anthropic、响应头还没到", anthropic.id, "late-a"],
] as const)
  test(`评判超时被中止（${label}）：到上游的连接在中止后 1 秒内断开，之后不再往外流、不再记计量`, async () => {
    const complete = await providerCompleter(ctx, providerId, model);
    const before = hits.length;
    const t0 = Date.now();
    await assert.rejects(complete("p", undefined), { message: "评判超时（2 秒）" });
    assert.ok(Date.now() - t0 < 1500 + 1000, "评判按时限报超时");
    assert.equal(hits.length - before, 1, "超时不重试");
    await assertReleased(hits.at(-1), t0 + 1500, label);
  });

test("meteredStream 旧路径（连接不在工作空间 Models 里）：调用方中止后连接断开", async () => {
  const unsaved = { ...openai, id: "provider_unsaved" };
  const ac = new AbortController();
  const before = hits.length;
  const stream = meteredStream(unsaved, { workspaceId: ws, userId: "u_ja", source: "title" })(
    modelFor(unsaved, "endless", 64) as any,
    { systemPrompt: "s", messages: [{ role: "user", content: "p", timestamp: now() }] },
    { apiKey: "k", signal: ac.signal, maxRetries: 0 },
  );
  await sleep(500);
  const abortedAt = Date.now();
  ac.abort();
  const r = await stream.result();
  assert.equal(r.stopReason, "aborted");
  assert.equal(hits.length - before, 1);
  await assertReleased(hits.at(-1), abortedAt, "旧路径");
});

test("Kumi 模型的上游流：调用方中止后连接断开", async () => {
  process.env.KUMI_REGION = "cn";
  process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-test-deepseek";
  _setUpstreamBaseUrlForTests("deepseek", origin + "/v1");
  try {
    const ac = new AbortController();
    const before = hits.length;
    const stream = kumiStream("streamSimple")({ id: "deepseek-flash", name: "DeepSeek Flash", api: "openai-completions", provider: "kumi", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 16000, maxTokens: 64 } as any, { systemPrompt: "s", messages: [{ role: "user", content: "p", timestamp: now() }] } as any, { signal: ac.signal, maxRetries: 0 });
    await sleep(500);
    const abortedAt = Date.now();
    ac.abort();
    const r = await stream.result();
    assert.equal(r.stopReason, "aborted", r.errorMessage);
    assert.equal(hits.length - before, 1);
    await assertReleased(hits.at(-1), abortedAt, "Kumi 模型");
  } finally {
    delete process.env.KUMI_REGION;
    delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  }
});

test("集成调用超时：到平台的连接在时限后 1 秒内断开", async () => {
  const integration = await addResource(ctx, "integration", "无尽接口", {
    slug: "endless", description: "测试", baseUrl: origin, auth: { type: "none" }, credentialScope: "workspace", headers: {}, status: "ready",
    actions: [{ name: "rows", title: "取数", description: "", method: "GET", path: "/int/endless", input: { type: "object", properties: {} }, effect: "read" }],
  });
  const before = hits.length;
  const t0 = Date.now();
  await assert.rejects(callIntegration(ctx, integration as any, "rows", {}, { timeoutMs: 1000 }), (e: any) => e.status === 504);
  assert.equal(hits.length - before, 1);
  await assertReleased(hits.at(-1), t0 + 1000, "集成调用");
});

test("MCP 工具调用超时 / 被取消：这次调用的响应流在 1 秒内断开（不等整条 MCP 连接关闭）", async () => {
  const mcp = await addResource(ctx, "mcp", "无尽 MCP", { url: origin + "/mcp", auth: "none", headers: {}, tools: [], enabledTools: ["slow", "fast"], approval: false, status: "unverified" });
  const c = await connectMcp(ctx, mcp.id);
  try {
    let before = hits.length;
    const t0 = Date.now();
    await assert.rejects(c.callTool({ name: "slow", arguments: {} }, { timeout: 1000 }), (e: any) => e.name === "McpTimeoutError");
    assert.equal(hits.length - before, 1);
    await assertReleased(hits.at(-1), t0 + 1000, "MCP 调用超时");
    // 运行取消（signal）同样断开；同一个客户端之后还能接着调
    const ac = new AbortController();
    before = hits.length;
    const p = c.callTool({ name: "slow", arguments: {} }, { signal: ac.signal, timeout: 60_000 });
    await sleep(500);
    const abortedAt = Date.now();
    ac.abort();
    await assert.rejects(p);
    assert.equal(hits.length - before, 1);
    await assertReleased(hits.at(-1), abortedAt, "MCP 调用取消");
    // 只掐断被取消的那一次：并行的另一次调用照常在流；之后的调用照常返回
    const sibling = c.callTool({ name: "slow", arguments: {} }, { timeout: 60_000 });
    sibling.catch(() => {});
    await sleep(200);
    const siblingHit = hits.at(-1)!;
    await assert.rejects(c.callTool({ name: "slow", arguments: {} }, { timeout: 500 }), (e: any) => e.name === "McpTimeoutError");
    await sleep(500);
    assert.equal(siblingHit.closedAt, undefined, "并行的另一次调用不受影响");
    const fast = await c.callTool({ name: "fast", arguments: {} }, { timeout: 5000 });
    assert.equal((fast.content[0] as { text: string }).text, "fast-ok");
  } finally {
    await c.close();
  }
});
