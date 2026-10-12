/**
 * 走查 11 X1：新一代模型不接受自定义温度（「claude-sonnet-5-5 does not support non-default temperature」）。
 *   - 能力表里的模型（claude-sonnet-5-5 等）：请求体里不带 temperature，运行成功；
 *   - 能力表没覆盖的模型：上游回 400 后去掉温度自动重试一次，运行成功；之后的请求直接不带；
 *   - 其他模型仍带 Agent 配置的温度；新建 Agent 默认不设温度（让模型用默认值）；
 *   - 标题 / 起草 / 评判等走 streamFor 的调用同样适用。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("model-sampling");
const { rejectsSamplingParams, isSamplingParamError, stripSamplingParams, withSamplingGuard, _resetLearnedSamplingForTests, forbidsDisabledThinking, forbidsForcedToolChoice, isDisabledThinkingError, isForcedToolChoiceError } = await import("../server/engine/sampling");
const { modelFor, streamFor } = await import("../server/runtime");
const { patchPayload } = await import("../server/engine/generation");
const { TITLE_STREAM_OPTIONS } = await import("../server/engine/session-title");
const { AssistantMessageEventStream } = await import("@earendil-works/pi-ai/utils/event-stream");

/** 假上游：Anthropic（/v1/messages）与 OpenAI 兼容（/chat/completions）；STRICT 里的模型收到采样参数就照真实服务回 400 */
const STRICT = new Set(["claude-sonnet-5-5", "acme-strict-model", "gpt-strict-model"]);
type Rec = { api: "anthropic" | "openai"; body: any; status: number };
const reqs: Rec[] = [];
const upstream: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  const sampling = ["temperature", "top_p", "top_k"].some((k) => k in body);
  if (req.url?.includes("/v1/messages")) {
    const reject = (message: string) => {
      reqs.push({ api: "anthropic", body, status: 400 });
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
    };
    if (STRICT.has(body.model) && sampling) return reject(`${body.model} does not support non-default temperature`);
    if (STRICT.has(body.model) && body.thinking?.type === "disabled") return reject("thinking.type: disabled is not supported for this model. Omit thinking or use adaptive.");
    if (STRICT.has(body.model) && ["any", "tool"].includes(body.tool_choice?.type)) return reject('tool_choice: type "tool" and "any" are not supported for this model.');
    reqs.push({ api: "anthropic", body, status: 200 });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev("message_start", { message: { id: "msg_s", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "好的" } });
    ev("content_block_stop", { index: 0 });
    ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } });
    ev("message_stop", {});
    return void res.end();
  }
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  if (STRICT.has(body.model) && sampling) {
    reqs.push({ api: "openai", body, status: 400 });
    res.writeHead(400, { "Content-Type": "application/json" });
    return void res.end(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported.", type: "invalid_request_error", param: "temperature" } }));
  }
  reqs.push({ api: "openai", body, status: 200 });
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta: unknown, finish: string | null = null) =>
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant" });
  chunk({ content: "好的" });
  chunk({}, "stop");
  res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(upstream.address() as any).port}`;

const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await new Promise<void>((r) => {
    upstream.closeAllConnections();
    upstream.close(() => r());
  });
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = (protocol: "anthropic" | "openai", model: string, extra: Record<string, unknown> = {}) =>
  created("provider", `${protocol} ${model} ${Math.random().toString(36).slice(2, 6)}`, { protocol, baseUrl: protocol === "anthropic" ? origin : origin + "/v1", model, contextWindow: 16000, maxRetries: 0, ...extra }, "k");
const agent = async (providerId: string, model: string, extra: Record<string, unknown> = {}) => {
  const a = await created("agent", "采样测试 " + model + " " + Math.random().toString(36).slice(2, 6), { prompt: "你是测试助手", providerId, model, memoryEnabled: false, interactiveUi: false, artifactEnabled: false, ...extra });
  assert.equal((await app.request(`/agents/${a.id}/publish`, "POST", {})).status, 200);
  return a;
};
const ask = async (agentId: string, text: string) => {
  const s = await app.request("/sessions", "POST", { agentId });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: text });
  assert.equal(r.status, 201, r.text);
  return app.waitRun(r.body.runId);
};
/** 这次运行的正式请求（带用户这句话的那几个；标题请求的 max_tokens 是 32，排除） */
const runReqs = (model: string, text: string) => reqs.filter((r) => r.body.model === model && JSON.stringify(r.body.messages).includes(text) && r.body.max_tokens !== 32);

// ---------------- 能力表 ----------------

test("能力表：Sonnet 5+、Opus 4.7+、Fable / Mythos 拒绝采样参数；Opus 4.6、Sonnet 4.6、Haiku 4.5、非 Anthropic 模型不拒绝", () => {
  for (const id of ["claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-fable-5-1", "claude-fable-5", "claude-mythos-5-1", "anthropic/claude-sonnet-5.5", "us.anthropic.claude-opus-5-5", "~anthropic/claude-opus-5", "claude-sonnet-5-5-20260901"])
    assert.equal(rejectsSamplingParams(id), true, id);
  for (const id of ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-4-5-20251101", "claude-opus-4-20250514", "claude-sonnet-4-5", "claude-3-5-sonnet-20241022", "gpt-5-mini", "deepseek-chat", "gemini-2.5-flash", ""])
    assert.equal(rejectsSamplingParams(id), false, id);
});

test("modelFor：能力表里的模型标 compat.supportsTemperature=false，其他模型不标", () => {
  const p = (model: string) => ({ id: "p", data: { protocol: "anthropic", baseUrl: origin, model } }) as any;
  assert.equal((modelFor(p("claude-sonnet-5-5"), "", 1024).compat as any).supportsTemperature, false);
  assert.equal((modelFor(p("claude-sonnet-4-6"), "", 1024).compat as any).supportsTemperature, undefined);
});

test("isSamplingParamError：认得 Anthropic / OpenAI 的采样参数报错，不误认别的 400", () => {
  assert.ok(isSamplingParamError('400 {"error":{"message":"claude-sonnet-5-5 does not support non-default temperature"}}'));
  assert.ok(isSamplingParamError("400 temperature is deprecated for this model"));
  assert.ok(isSamplingParamError("Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported."));
  assert.ok(isSamplingParamError("`top_p` is not supported for this model"));
  assert.ok(!isSamplingParamError("400 prompt is too long"));
  assert.ok(!isSamplingParamError("Requests which include `tool_use` or `tool_result` blocks must define tools."));
  assert.ok(!isSamplingParamError(undefined));
});

test("patchPayload：不设温度时不写；模型不支持温度时两种协议都不写；其他模型照写", () => {
  const openai = (compat: Record<string, unknown> = {}) => ({ api: "openai-completions", compat }) as any;
  const anthropic = (compat: Record<string, unknown> = {}) => ({ api: "anthropic-messages", compat }) as any;
  assert.equal((patchPayload({}, openai(), { temperature: null, maxTokens: 100 }) as any).temperature, undefined);
  assert.equal((patchPayload({}, anthropic(), { temperature: null, maxTokens: 100 }) as any).temperature, undefined);
  assert.equal((patchPayload({}, openai({ supportsTemperature: false }), { temperature: 0.3, maxTokens: 100 }) as any).temperature, undefined);
  assert.equal((patchPayload({}, openai(), { temperature: 0.3, maxTokens: 100 }) as any).temperature, 0.3);
  assert.equal((patchPayload({}, anthropic(), { temperature: 0.3, maxTokens: 100 }) as any).temperature, 0.3);
});

test("stripSamplingParams：删 temperature / top_p / top_k，别的字段不动", () => {
  assert.deepEqual(stripSamplingParams({ a: 1, temperature: 0.3, top_p: 0.9, top_k: 5 }), { a: 1 });
  const same = { a: 1 };
  assert.equal(stripSamplingParams(same), same);
  assert.equal(stripSamplingParams("x"), "x");
});

// ---------------- 兜底重试（假 impl） ----------------

const fakeImpl = (fail: (call: number, model: any, options: any) => string | null) => {
  const calls: { model: any; options: any }[] = [];
  const impl = (model: any, _context: any, options: any) => {
    calls.push({ model, options });
    const s = new AssistantMessageEventStream();
    const msg = fail(calls.length, model, options);
    queueMicrotask(() => {
      if (msg) s.push({ type: "error", reason: "error", error: { role: "assistant", content: [], stopReason: "error", errorMessage: msg } } as any);
      else s.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" } } as any);
      s.end();
    });
    return s;
  };
  return { impl, calls };
};

test("withSamplingGuard：采样参数 400 → 去掉参数重试一次成功；同一模型之后直接不带", async () => {
  _resetLearnedSamplingForTests();
  const { impl, calls } = fakeImpl((_n, _m, o) => (o.temperature !== undefined ? "400 acme does not support non-default temperature" : null));
  const guarded = withSamplingGuard(impl);
  const model = { id: "acme-x", provider: "p1", baseUrl: "http://x", api: "openai-completions", compat: {} };
  const r = await guarded(model, {}, { temperature: 0.3 }).result();
  assert.equal(r.stopReason, "stop");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.temperature, undefined);
  assert.equal(calls[1].model.compat.supportsTemperature, false);
  // 重试时 onPayload 最后一步删掉请求体里的采样参数（before_payload 钩子写进去的也算）
  assert.deepEqual(await calls[1].options.onPayload({ temperature: 0.3, top_p: 1, x: 1 }, model), { x: 1 });
  const again = await guarded(model, {}, { temperature: 0.3 }).result();
  assert.equal(again.stopReason, "stop");
  assert.equal(calls.length, 3, "学到之后不再先挨一个 400");
  assert.equal(calls[2].options.temperature, undefined);
});

test("withSamplingGuard：只重试一次；别的错误不重试；能力表里的模型第一次就不带", async () => {
  _resetLearnedSamplingForTests();
  const always = fakeImpl(() => "400 temperature is not supported");
  const r = await withSamplingGuard(always.impl)({ id: "acme-y", provider: "p", baseUrl: "b", compat: {} }, {}, { temperature: 0.3 }).result();
  assert.equal(r.stopReason, "error");
  assert.equal(always.calls.length, 2, "重试仍失败就交出错误，不无限重试");
  const other = fakeImpl(() => "400 prompt is too long");
  await withSamplingGuard(other.impl)({ id: "acme-z", provider: "p", baseUrl: "b", compat: {} }, {}, { temperature: 0.3 }).result();
  assert.equal(other.calls.length, 1);
  const table = fakeImpl(() => null);
  await withSamplingGuard(table.impl)({ id: "claude-opus-5-5", provider: "p", baseUrl: "b", compat: {} }, {}, { temperature: 0 }).result();
  assert.equal(table.calls.length, 1);
  assert.equal(table.calls[0].options.temperature, undefined);
});

// ---------------- 假上游端到端 ----------------

test("X1 复现：Anthropic 协议 claude-sonnet-5-5 + 温度 0.3 的 Agent，第一问成功、请求里不带温度", async () => {
  const p = await provider("anthropic", "claude-sonnet-5-5");
  const a = await agent(p.id, "claude-sonnet-5-5", { temperature: 0.3 });
  const run = await ask(a.id, "积分兑换率是多少-A");
  assert.equal(run.status, "completed", run.error ?? "");
  const rs = runReqs("claude-sonnet-5-5", "积分兑换率是多少-A");
  assert.ok(rs.length >= 1);
  for (const r of rs) {
    assert.equal(r.status, 200);
    assert.equal("temperature" in r.body, false);
  }
});

test("能力表外的模型：上游回 400 后去掉温度自动重试，运行成功；同一模型后续请求直接不带", async () => {
  _resetLearnedSamplingForTests();
  const p = await provider("anthropic", "acme-strict-model");
  const a = await agent(p.id, "acme-strict-model", { temperature: 0.3 });
  const run = await ask(a.id, "积分兑换率是多少-B");
  assert.equal(run.status, "completed", run.error ?? "");
  // 第一次带温度的请求回 400、去掉温度重试成功；之后（会话标题与运行共用同一个模型的能力记录）都不再带温度。
  // 会话标题请求（运行外，经工作空间 Models 的同一套采样守卫）可能先到上游，先学会的是它
  const all = reqs.filter((r) => r.body.model === "acme-strict-model");
  // 两个请求可能同时带着温度出发（各自回 400、各自去掉重试）；学会之后的请求都不带
  const shape = JSON.stringify(all.map((r) => [r.status, r.body.temperature]));
  assert.equal(all[0].status, 400, shape);
  assert.ok(all.filter((r) => r.status === 400).every((r) => typeof r.body.temperature === "number"), shape);
  const firstOk = all.findIndex((r) => r.status === 200);
  assert.ok(firstOk > 0 && all.slice(firstOk).every((r) => r.status === 200 && !("temperature" in r.body)), shape);
  const rs = runReqs("acme-strict-model", "积分兑换率是多少-B");
  assert.ok(rs.some((r) => r.status === 200 && !("temperature" in r.body)), "运行的请求成功且不带温度");
  const run2 = await ask(a.id, "积分兑换率是多少-C");
  assert.equal(run2.status, "completed", run2.error ?? "");
  for (const r of runReqs("acme-strict-model", "积分兑换率是多少-C")) assert.equal(r.status, 200);
});

test("OpenAI 协议同样适用：拒绝温度的模型重试成功；其他模型仍带温度", async () => {
  _resetLearnedSamplingForTests();
  const strict = await provider("openai", "gpt-strict-model");
  const a = await agent(strict.id, "gpt-strict-model", { temperature: 0.3 });
  const run = await ask(a.id, "积分兑换率是多少-D");
  assert.equal(run.status, "completed", run.error ?? "");
  const loose = await provider("openai", "gpt-loose-model");
  const b = await agent(loose.id, "gpt-loose-model", { temperature: 0.42 });
  const run2 = await ask(b.id, "积分兑换率是多少-E");
  assert.equal(run2.status, "completed", run2.error ?? "");
  const rs = runReqs("gpt-loose-model", "积分兑换率是多少-E");
  assert.equal(rs[0].body.temperature, 0.42);
});

test("新建 Agent 默认不设温度：保存为 null，请求里不带温度（模型用自己的默认值）", async () => {
  const p = await provider("openai", "gpt-default-model");
  const a = await agent(p.id, "gpt-default-model");
  assert.equal(a.data.temperature, null);
  const run = await ask(a.id, "积分兑换率是多少-F");
  assert.equal(run.status, "completed", run.error ?? "");
  for (const r of runReqs("gpt-default-model", "积分兑换率是多少-F")) assert.equal("temperature" in r.body, false);
});

test("streamFor（标题 / 起草 / 评判 / 评估 / 连接测试共用）：温度 0 的标题请求对 claude-sonnet-5-5 不带温度，对能力表外的模型重试成功", async () => {
  _resetLearnedSamplingForTests();
  const context = { systemPrompt: "起标题", messages: [{ role: "user", content: "标题请求-G", timestamp: Date.now() }] };
  for (const model of ["claude-sonnet-5-5", "acme-strict-model"]) {
    const p = { id: "prov_" + model, data: { protocol: "anthropic", baseUrl: origin, model } } as any;
    const before = reqs.length;
    const r = await streamFor(p)(modelFor(p, model, 32), context as any, { ...TITLE_STREAM_OPTIONS, apiKey: "k", maxRetries: 0 }).result();
    assert.equal(r.stopReason, "stop", model + "：" + r.errorMessage);
    const last = reqs.slice(before).at(-1)!;
    assert.equal(last.status, 200);
    assert.equal("temperature" in last.body, false, model);
  }
});

// ---------------- 关闭思考与强制指定工具（同一张能力表的另外两列） ----------------

test("能力表：不接受 thinking disabled 的（Opus 5.5+、Sonnet 5.5+、Fable / Mythos）；不接受强制指定工具的（Opus 5.5+、Sonnet 5.5+、Fable / Mythos 5.1+）", () => {
  for (const id of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5", "claude-fable-5-1", "claude-mythos-5-1", "anthropic/claude-sonnet-5.5"]) assert.equal(forbidsDisabledThinking(id), true, id);
  for (const id of ["claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-sonnet-5", "claude-sonnet-4-6", "claude-haiku-4-5", "gpt-5-mini"]) assert.equal(forbidsDisabledThinking(id), false, id);
  for (const id of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1", "claude-mythos-5-1"]) assert.equal(forbidsForcedToolChoice(id), true, id);
  for (const id of ["claude-fable-5", "claude-opus-5", "claude-sonnet-5", "claude-opus-4-8", "claude-sonnet-4-6", "deepseek-chat"]) assert.equal(forbidsForcedToolChoice(id), false, id);
});

test("错误识别：thinking disabled 与强制 tool_choice 的 400；不误认别的", () => {
  assert.ok(isDisabledThinkingError("400 thinking.type: disabled is not supported for this model"));
  assert.ok(isDisabledThinkingError('400 {"message":"thinking: {type: \\"disabled\\"} is not allowed"}'));
  assert.ok(!isDisabledThinkingError("400 thinking 块缺少 signature"));
  assert.ok(!isDisabledThinkingError("400 temperature is not supported"));
  assert.ok(isForcedToolChoiceError('tool_choice: type "tool" and "any" are not supported for this model.'));
  assert.ok(!isForcedToolChoiceError("Requests which include `tool_use` or `tool_result` blocks must define tools."));
});

test("withSamplingGuard：表内模型——思考关闭不发 disabled（thinkingLevelMap.off 置 null，请求体里的 disabled 删掉），强制 tool_choice 去掉；none / auto 保留", async () => {
  _resetLearnedSamplingForTests();
  const { impl, calls } = fakeImpl(() => null);
  const g = withSamplingGuard(impl);
  await g({ id: "claude-sonnet-5-5", provider: "p", baseUrl: "b", compat: {}, thinkingLevelMap: { high: "high" } }, {}, { toolChoice: { type: "tool", name: "x" } }).result();
  assert.equal(calls[0].model.thinkingLevelMap.off, null);
  assert.equal(calls[0].model.thinkingLevelMap.high, "high");
  assert.equal(calls[0].options.toolChoice, undefined);
  const onPayload = calls[0].options.onPayload;
  assert.deepEqual(await onPayload({ thinking: { type: "disabled" }, tool_choice: { type: "any" }, x: 1 }, {}), { x: 1 });
  assert.deepEqual(await onPayload({ tool_choice: "required" }, {}), {});
  assert.deepEqual(await onPayload({ tool_choice: { type: "function", function: { name: "x" } } }, {}), {});
  assert.deepEqual(await onPayload({ thinking: { type: "adaptive" }, tool_choice: { type: "none" } }, {}), { thinking: { type: "adaptive" }, tool_choice: { type: "none" } });
  assert.deepEqual(await onPayload({ tool_choice: "none" }, {}), { tool_choice: "none" });
  // 表外的普通模型：强制 tool_choice、thinking 原样
  await g({ id: "claude-sonnet-4-6", provider: "p", baseUrl: "b", compat: {} }, {}, { toolChoice: { type: "tool", name: "x" } }).result();
  assert.deepEqual(calls[1].options.toolChoice, { type: "tool", name: "x" });
  assert.equal(calls[1].options.onPayload, undefined);
});

test("withSamplingGuard：表外模型依次回 thinking disabled、强制 tool_choice 的 400——每类去掉后重试一次，最终成功；学到后直接不带", async () => {
  _resetLearnedSamplingForTests();
  const { impl, calls } = fakeImpl((_n, m, o) =>
    m.thinkingLevelMap?.off !== null ? "400 thinking.type: disabled is not supported for this model" : o.toolChoice ? '400 tool_choice: type "tool" and "any" are not supported for this model.' : null,
  );
  const g = withSamplingGuard(impl);
  const model = { id: "acme-next", provider: "p2", baseUrl: "b", compat: {} };
  const r = await g(model, {}, { toolChoice: { type: "any" } }).result();
  assert.equal(r.stopReason, "stop");
  assert.equal(calls.length, 3);
  await g(model, {}, { toolChoice: { type: "any" } }).result();
  assert.equal(calls.length, 4, "学到之后一次就成");
  const never = fakeImpl(() => "400 thinking.type: disabled is not supported");
  const r2 = await withSamplingGuard(never.impl)({ id: "acme-never", provider: "p3", baseUrl: "b", compat: {} }, {}, {}).result();
  assert.equal(r2.stopReason, "error");
  assert.equal(never.calls.length, 2, "同一类只重试一次");
});

test("假上游端到端：claude-sonnet-5-5 连接开了「支持推理」、思考等级关闭，请求里不带 thinking disabled，运行成功；表外模型 400 后重试成功", async () => {
  _resetLearnedSamplingForTests();
  for (const model of ["claude-sonnet-5-5", "acme-strict-model"]) {
    const p = await provider("anthropic", model, { supportsReasoning: true });
    const a = await agent(p.id, model, { reasoningLevel: "off" });
    const text = "积分兑换率是多少-H-" + model;
    const run = await ask(a.id, text);
    assert.equal(run.status, "completed", run.error ?? "");
    const rs = runReqs(model, text);
    assert.equal(rs.at(-1)!.status, 200);
    assert.notEqual(rs.at(-1)!.body.thinking?.type, "disabled");
    if (model === "claude-sonnet-5-5") assert.ok(rs.every((r) => r.status === 200), "表内模型第一次就不挨 400");
  }
});

test("streamFor 强制指定工具（起草 agent-draft 的用法）：claude-sonnet-5-5 不发强制 tool_choice；表外模型 400 后去掉重试成功；普通模型照发", async () => {
  _resetLearnedSamplingForTests();
  const tool = { name: "submit_draft", description: "交草稿", parameters: { type: "object", properties: {} } };
  for (const [model, forced] of [["claude-sonnet-5-5", false], ["acme-strict-model", false], ["claude-sonnet-4-6", true]] as const) {
    const p = { id: "prov_tc_" + model, data: { protocol: "anthropic", baseUrl: origin, model } } as any;
    const context = { systemPrompt: "起草", messages: [{ role: "user", content: "起草-I", timestamp: Date.now() }], tools: [tool] };
    const before = reqs.length;
    const r = await streamFor(p)(modelFor(p, model, 1000), context as any, { apiKey: "k", maxRetries: 0, toolChoice: { type: "tool", name: "submit_draft" } } as any).result();
    assert.equal(r.stopReason, "stop", model + "：" + r.errorMessage);
    const last = reqs.slice(before).at(-1)!;
    assert.equal(last.body.tool_choice?.type === "tool", forced, model);
  }
});
