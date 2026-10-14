// 运行事件（SSE / events 表）的用户可见形状，durable 运行时端到端（收尾批 E3 由旧运行时事件映射的同名用例改写）：
// 走 runWithHarness 真实路径，看 events 表里这次运行的事件。逐字段 / 逐分支的映射规则见 tests/durable-events-map.test.ts
// （faux 真跑 pi-durable + 合成事件），这里只验接到真实 wiring 之后前端依赖的那几点。
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("events");
// fixture 服务器跑在 127.0.0.1，需要显式放行 safeFetch 的私有地址守卫。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, addResource } = await import("../server/store");
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { closeKumiHost } = await import("../server/engine/durable/kumi-run");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_engine_events_fixture";
await seedWorkspace({ workspaceId, userId: "u_fixture", name: "Kumi Events Fixture" });
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// ---- fixture 模型服务 ----
//   "plain"         —— 正常文本回复（两段 delta）
//   "tool-once"     —— 最后一条是用户消息时调一次 tool_ 开头的工具，之后作答
//   "overflow-once" —— 第一次请求返回能被识别为上下文溢出的 400
// failSummary：只让压缩的摘要请求失败（摘要请求的系统提示词以 "You are a context summarization assistant" 开头）。
let fixture: Server;
let fixtureBase = "";
let mode: "plain" | "tool-once" | "overflow-once" = "plain";
let overflowSent = false;
let failSummary = false;
let summaryRequests = 0;
const isSummary = (body: any) => /context summarization assistant|<conversation>/.test(JSON.stringify(body.messages ?? []));

before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      res.end();
      return;
    }
    const summary = isSummary(body);
    if (summary) summaryRequests++;
    if (summary && failSummary) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fixture 强制的摘要请求失败", type: "invalid_request_error" } }));
      return;
    }
    if (!summary && mode === "overflow-once" && !overflowSent) {
      overflowSent = true;
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Your input exceeds the context window of this model.", type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const write = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
    const chunk = (delta: any, finish: any = null) =>
      write({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    chunk({ role: "assistant" });
    const last = body.messages?.[body.messages.length - 1];
    const toolName = (body.tools || []).map((t: any) => t.function?.name).find((n: string) => n?.startsWith("tool_"));
    if (!summary && mode === "tool-once" && toolName && last?.role === "user") {
      chunk({ tool_calls: [{ index: 0, id: "call_events_" + Date.now(), type: "function", function: { name: toolName, arguments: "{}" } }] });
      chunk({}, "tool_calls");
    } else if (summary) {
      chunk({ content: "这是摘要。" });
      chunk({}, "stop");
    } else {
      chunk({ content: "这是第一段回复，" });
      chunk({ content: "这是第二段回复。" });
      chunk({}, "stop");
    }
    // 按请求体大小报 prompt_tokens（约 4 字符一个 token）：压缩阈值按上次回答报的用量算
    const promptTokens = Math.ceil(JSON.stringify(body.messages ?? []).length / 4);
    write({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 } });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  fixtureBase = "http://127.0.0.1:" + (fixture.address() as any).port;
});

after(async () => {
  await closeKumiHost();
  await new Promise<void>((r) => fixture.close(() => r()));
  await teardownTestDb();
});

let providerCounter = 0;
async function makeProvider(overrides: Partial<Record<string, unknown>> = {}) {
  providerCounter++;
  return await addResource(
    ctx,
    "provider",
    `Events fixture provider ${providerCounter}`,
    {
      protocol: "openai",
      baseUrl: fixtureBase + "/v1",
      model: `events-fixture-model-${providerCounter}`,
      contextWindow: 200000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short",
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
      ...overrides,
    },
    "fixture-only-key",
  );
}

async function makeAgent(providerId: string, overrides: Partial<AgentConfig> = {}) {
  const cfg = {
    description: "",
    prompt: "你是测试助手，负责验证运行事件。",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: false,
    interactiveUi: false,
    sandboxTools: false,
    workspaceAssets: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
    ...overrides,
  } as AgentConfig;
  return await addResource(ctx, "agent", "Events fixture agent", cfg);
}

async function makeSession(agentId: string): Promise<string> {
  const sessionId = "session_events_" + id("s");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId, name: "events", createdAt: now(), updatedAt: now() });
  return sessionId;
}

async function send(agentId: string, sessionId: string, text: string): Promise<any> {
  const { runId } = await runWithHarness(ctx, agentId, sessionId, text);
  await whenRunSettles(runId);
  return findRow("runs", { id: runId });
}

async function eventsFor(runId: string): Promise<{ type: string; data: any }[]> {
  return (await eventsOfRun(runId)).map((r) => ({ type: r.type, data: JSON.parse(r.data) }));
}

/** 会话里全部运行的事件（durable 的压缩在后台，摘要可能在运行结束后才写入、记在这次或下一次运行上） */
async function sessionEvents(sessionId: string): Promise<{ type: string; data: any }[]> {
  const out: { type: string; data: any }[] = [];
  for (const r of await findRows("runs", { sessionId })) out.push(...(await eventsFor(r.id)));
  return out;
}

async function until(cond: () => Promise<boolean>, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
}

test("一次带工具调用的运行：事件序列与前端依赖的格式一致，工具名是可读标签，turn_started 是递增数字", async () => {
  mode = "tool-once";
  const tool = await addResource(ctx, "tool", "查当前时间", {
    description: "内置工具 fixture",
    type: "builtin",
    builtin: "current_time",
    url: "",
    method: "POST",
    schema: { type: "object", properties: {} },
    headers: {},
    approval: false,
    enabled: true,
  });
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id, { toolIds: [tool.id] });
  const sessionId = await makeSession(agent.id);
  const run = await send(agent.id, sessionId, "请调用一次工具");
  assert.equal(run.status, "completed", run.error ?? "");

  const seen = await eventsFor(run.id);
  const types = seen.map((e) => e.type);
  assert.ok(types.includes("assistant_started"), "应有 assistant_started，实际：" + types.join(","));
  assert.ok(types.includes("text_delta"), "应有 text_delta");
  assert.ok(types.indexOf("tool_started") >= 0 && types.indexOf("tool_started") < types.indexOf("tool_finished"), "tool_started 必须早于 tool_finished");
  const started = seen.find((e) => e.type === "tool_started")!.data;
  assert.equal(started.name, "查当前时间", "工具名换成人类可读标签（资源名），不是编译后的 tool_ 名");
  assert.equal(typeof started.callId, "string");
  const finished = seen.find((e) => e.type === "tool_finished")!.data;
  assert.equal(finished.isError, false, "tool_finished 不应带错误：" + JSON.stringify(finished));
  assert.equal(finished.name, "查当前时间");

  // 一次运行两轮（先调工具、再收尾）：turn_started 是 1、2，不是 Harness 内部的 turn 标识
  const turns = seen.filter((e) => e.type === "turn_started").map((e) => e.data.turn);
  assert.deepEqual(turns, [1, 2]);
});

test("纯文本一轮：assistant_started 恰好一次；message_saved 只有用户消息与回答两条", async () => {
  mode = "plain";
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id);
  const run = await send(agent.id, sessionId, "你好");
  assert.equal(run.status, "completed", run.error ?? "");
  const seen = await eventsFor(run.id);
  assert.equal(seen.filter((e) => e.type === "assistant_started").length, 1, "用户消息不应误发 assistant_started");
  const saved = seen.filter((e) => e.type === "message_saved");
  assert.deepEqual(saved.map((e) => e.data.role), ["user", "assistant"]);
  assert.equal(saved[1].data.content, "这是第一段回复，这是第二段回复。");
  assert.equal(seen.filter((e) => e.type === "text_delta").map((e) => e.data.delta).join(""), saved[1].data.content, "text_delta 拼起来等于落库的回答");
});

test("上下文接近窗口上限时自动压缩：发 context_compacted（message 是字符串），摘要不当成消息发 message_saved", async () => {
  mode = "plain";
  failSummary = false;
  const provider = await makeProvider({ contextWindow: 3000 });
  const agent = await makeAgent(provider.id, { maxTokens: 200 });
  const sessionId = await makeSession(agent.id);
  let compacted: { type: string; data: any } | undefined;
  for (let i = 0; i < 10 && !compacted; i++) {
    const run = await send(agent.id, sessionId, "第 " + i + " 轮：" + "请继续扩充对话内容以撑大上下文。".repeat(60));
    assert.equal(run.status, "completed", run.error ?? "");
    await until(async () => (await sessionEvents(sessionId)).some((e) => e.type === "context_compacted"), 1500);
    compacted = (await sessionEvents(sessionId)).find((e) => e.type === "context_compacted");
  }
  assert.ok(compacted, "上下文超过阈值应压缩并发 context_compacted");
  assert.equal(compacted!.data.reason, "threshold");
  assert.equal(typeof compacted!.data.message, "string", "前端只消费 message 字段，必须是字符串");
  const saved = (await sessionEvents(sessionId)).filter((e) => e.type === "message_saved");
  assert.ok(!saved.some((e) => String(e.data.content ?? "").includes("这是摘要")), "摘要条目不发 message_saved");
});

test("模型报上下文溢出：压缩后重试，运行照常完成，并发 context_compacted", async () => {
  mode = "plain";
  failSummary = false;
  // 窗口 16000：保留最近 4000 tokens，阈值约 14000；先攒八轮够切的历史（每轮约 1200 tokens，不到阈值）
  const provider = await makeProvider({ contextWindow: 16000 });
  const agent = await makeAgent(provider.id, { maxTokens: 200 });
  const sessionId = await makeSession(agent.id);
  for (let i = 0; i < 8; i++) assert.equal((await send(agent.id, sessionId, "第 " + i + " 轮：" + "请继续扩充对话内容以撑大上下文。".repeat(300))).status, "completed");
  assert.ok(!(await sessionEvents(sessionId)).some((e) => e.type === "context_compacted"), "前提：溢出之前没有压缩过");
  mode = "overflow-once";
  overflowSent = false;
  const run = await send(agent.id, sessionId, "触发 overflow");
  mode = "plain";
  assert.equal(run.status, "completed", "溢出后应压缩并重试完成：" + (run.error ?? ""));
  assert.ok(overflowSent);
  assert.ok(await until(async () => (await eventsFor(run.id)).some((e) => e.type === "context_compacted" && e.data.reason === "overflow")), "溢出压缩应在这次运行上发 context_compacted（reason=overflow）");
});

test("压缩的摘要请求本身失败：不伪造 context_compacted", async () => {
  mode = "plain";
  failSummary = true;
  const before = summaryRequests;
  try {
    const provider = await makeProvider({ contextWindow: 3000 });
    const agent = await makeAgent(provider.id, { maxTokens: 200 });
    const sessionId = await makeSession(agent.id);
    for (let i = 0; i < 12 && summaryRequests === before; i++) {
      await send(agent.id, sessionId, "第 " + i + " 轮：" + "请继续扩充对话内容以撑大上下文。".repeat(60));
      await until(async () => summaryRequests > before, 1500);
    }
    assert.ok(summaryRequests > before, "前提：确实发起过摘要请求");
    // 确定性信号：会话里的压缩任务（失败的摘要请求）结束、会话空闲后关掉它（关闭会把事件流里已产出的事件投递完），
    // 再等事件落库——这之后还没有 context_compacted 就是真的没有
    const { kumiHost } = await import("../server/engine/durable/kumi-run");
    const { allEventsFlushed } = await import("../server/runtime.ts");
    assert.ok(await until(() => kumiHost().closeIfIdle(sessionId), 10_000), "压缩任务结束、会话空闲");
    await allEventsFlushed();
    const types = (await sessionEvents(sessionId)).map((e) => e.type);
    assert.ok(!types.includes("context_compacted"), "压缩失败不应伪造 context_compacted：" + types.join(","));
  } finally {
    failSummary = false;
  }
});

// Ruling AA / Minor 3（ORM 迁移 Task 9）：emit() 的链式写入必须脱离调用方的
// AsyncLocalStorage 上下文。否则在 tx() 体内调用 emit 时，排队的 INSERT 会经
// repo() 并进那个事务，事务一回滚事件就跟着消失。
test("emit 在 tx() 体内调用、随后事务回滚：事件仍然落库", async () => {
  const { tx, repo } = await import("../server/db/data-source.ts");
  const { emit, eventsFlushed } = await import("../server/runtime.ts");
  const { Runs } = await import("../server/db/entities.ts");
  const sessionId = "session_emit_detached";
  const runId = "run_emit_detached";
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_placeholder", name: "emit fixture", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  await assert.rejects(
    tx(async () => {
      emit(ctx, runId, "detached_probe", { n: 1 });
      // 事务体里再做几次数据库调用，给排队的写入足够的调度点——
      // 若它继承了本事务的上下文，就会在这期间并进事务
      for (let i = 0; i < 3; i++) await repo(Runs).findOneBy({ id: runId });
      throw new Error("故意回滚");
    }),
    /故意回滚/,
  );
  await eventsFlushed(runId);
  const rows = await eventsOfRun(runId, "detached_probe");
  assert.equal(rows.length, 1, "事件不能随调用方的事务一起回滚");
});
