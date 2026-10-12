/**
 * 计费 B1 × 走查 11 X1：Kumi 模型（平台托管）的调用也经过采样参数守卫（server/engine/sampling.ts），计量只记成功的那次。
 *   - 守卫包在 kumiStream 换成上游模型名之后：Claude Opus 5.5（上游 claude-opus-5-5）在能力表里，请求体直接不带 temperature、
 *     不带 thinking disabled；
 *   - 能力表没覆盖的上游（DeepSeek）回「temperature 不支持」400：去掉参数重试一次成功；被吞掉的那次 400 不计费，
 *     usage_events 只有一行、tokens 是成功那次的；同一模型之后直接不带；
 *   - harness 的 Kumi 连接（kumi-provider.ts）注册的也是同一个 kumiStream，走同一层守卫。
 * 假上游，不调真实模型。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-platform-deepseek-sampling-01";
process.env.KUMI_MODEL_KEY_ANTHROPIC = "platform-anthropic-sampling-02";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns, countRows, findRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("billing-kumi-sampling");
const app = await startApp();

const seen: { url: string; body: any }[] = [];
const upstream: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  seen.push({ url: req.url ?? "", body });
  if (!req.url?.endsWith("/chat/completions")) {
    res.writeHead(400, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fake upstream" } }));
  }
  if ("temperature" in body) {
    res.writeHead(400, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported.", type: "invalid_request_error", param: "temperature" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta: unknown, finish: string | null = null) =>
    res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant" });
  chunk({ content: "季度复盘" });
  chunk({}, "stop");
  res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`);
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;

const { _setUpstreamBaseUrlForTests, kumiModel, kumiStream } = await import("../server/billing/kumi-catalog.ts");
_setUpstreamBaseUrlForTests("deepseek", `${origin}/v1`);
_setUpstreamBaseUrlForTests("anthropic", origin);
const meter = await import("../server/billing/meter.ts");
const { _resetLearnedSamplingForTests } = await import("../server/engine/sampling.ts");
await meter.syncModelPrices();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await new Promise<void>((r) => upstream.close(() => r()));
  _setUpstreamBaseUrlForTests("deepseek", undefined);
  _setUpstreamBaseUrlForTests("anthropic", undefined);
  await teardownTestDb();
});
const owner = (await app.request("/bootstrap")).body.user as { id: string };
const kumi = { id: "prov_kumi_sampling", kind: "provider", name: "Kumi", data: { protocol: "kumi", model: "" } } as any;
const meta = { workspaceId: app.workspace, userId: owner.id, source: "title" as const };
const context = { systemPrompt: "起一个标题", messages: [{ role: "user", content: "标题", timestamp: Date.now() }] };

test("能力表里的上游（Claude Opus 5.5 → claude-opus-5-5）：Kumi 模型的请求体不带 temperature、不带 thinking disabled", async () => {
  seen.length = 0;
  const model = kumiModel("claude-opus-5.5", 256)!;
  assert.equal(model.id, "claude-opus-5.5", "Kumi 的模型 id 不在能力表里——守卫要按上游模型名判断");
  const r = await meter.meteredStream(kumi, meta)(model, context as any, { temperature: 0.3, reasoning: undefined, apiKey: "ignored" } as any).result();
  assert.equal(r.stopReason, "error", "假上游对 /v1/messages 回 400");
  assert.equal(seen.length, 1, "不是能力表的那类 400，不重试");
  assert.match(seen[0].url, /\/v1\/messages/);
  assert.equal(seen[0].body.model, "claude-opus-5-5");
  assert.equal("temperature" in seen[0].body, false, JSON.stringify(seen[0].body));
  assert.notEqual(seen[0].body.thinking?.type, "disabled");
});

test("能力表没覆盖的上游回温度 400：去掉重试一次成功；被吞掉的 400 不计费，用量只记成功那次；之后直接不带", async () => {
  _resetLearnedSamplingForTests();
  seen.length = 0;
  const before = await countRows("usage_events", {});
  const model = kumiModel("deepseek-flash", 256)!;
  // pi-ai 目录把 deepseek-v4-flash 改名成 deepseek-flash：compat（DeepSeek 推理字段回放）仍要从目录取到
  assert.equal((model as any).compat?.thinkingFormat, "deepseek");
  assert.equal((model as any).compat?.requiresReasoningContentOnAssistantMessages, true);
  const r = await meter.meteredStream(kumi, meta)(model, context as any, { temperature: 0.3, apiKey: "ignored" } as any).result();
  assert.equal(r.stopReason, "stop", r.errorMessage);
  assert.equal(seen.length, 2, "第一次带温度被拒，第二次去掉");
  assert.equal(seen[0].body.temperature, 0.3);
  assert.equal("temperature" in seen[1].body, false);
  assert.equal(seen[1].body.model, "deepseek-v4-flash");
  await meter.meterIdle();
  assert.equal((await countRows("usage_events", {})) - before, 1, "两次上游请求只记一行");
  const rows = (await findRows<any>("usage_events", { workspaceId: app.workspace, source: "title" })).filter((x) => x.model === "deepseek-flash");
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].inputTokens), 11);
  assert.equal(Number(rows[0].outputTokens), 7);
  assert.ok(Number(rows[0].managed) === 1 || rows[0].managed === true, "记成 Kumi 模型（托管）");
  // 记住了：同一个模型下一次直接不带，只发一次
  seen.length = 0;
  const again = await kumiStream("streamSimple")(model, context, { temperature: 0.3 }).result();
  assert.equal(again.stopReason, "stop");
  assert.equal(seen.length, 1);
  assert.equal("temperature" in seen[0].body, false);
});

test("harness 的 Kumi 连接注册的就是带守卫的 kumiStream", async () => {
  _resetLearnedSamplingForTests();
  seen.length = 0;
  const kp = await import("../server/billing/kumi-provider.ts");
  assert.equal(kp.kumiStream, kumiStream, "kumi-provider 与 streamFor 共用同一个 kumiStream");
  const r = await kumiStream("stream")(kumiModel("claude-opus-5.5", 256), context, { temperature: 0.5 }).result();
  assert.equal(r.stopReason, "error");
  assert.equal("temperature" in seen[0].body, false);
});
