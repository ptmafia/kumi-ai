// 一次运行的模型请求接线（durable 运行时；收尾批 E3 由旧运行时的同名用例改写）：走 runWithHarness 真实路径，
// 在 fixture 模型服务上看出站请求——系统提示词、OpenRouter 归属 header、演示模型不联网、会话设置里的重试分层；
// 回答写进会话记录。（按 Agent 的 maxTokens 进请求体见 tests/engine-wiring.test.ts「生成参数」）
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("harness");
// fixture 服务器跑在 127.0.0.1 上，需要显式允许私有地址，否则 safeFetch 会在建立连接前就拒绝。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, addResource } = await import("../server/store");
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { buildSystemPrompt } = await import("../server/runtime");
const { systemPreamble } = await import("../server/engine/language-reminder");
const { kumiHost, closeKumiHost } = await import("../server/engine/durable/kumi-run");
const { durableRootEntries, displayMessage, isVisibleEntry } = await import("../server/engine/durable/read");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
// 回答写完后质量把关的 d2（WP15）每条回答都会在后台问一次 leak（shadow 不等结果）；本文件按次数数请求，关掉它（d2 见 tests/lang-wp15-d2.test.ts）
process.env.KUMI_DECIDE_LEAK = "off";

const workspaceId = "ws_engine_harness_fixture";
await seedWorkspace({ workspaceId, userId: "u_harness_fixture", name: "Kumi Harness Fixture" });
const ctx: Context = { workspaceId, userId: "u_harness_fixture", role: "owner" };

// ---- fixture 模型服务：记录每次正式请求（不含压缩摘要请求）的系统提示词、请求头、请求体；固定回复一段文字 ----
let fixture: Server;
let fixtureBase = "";
let lastSystemPrompt = "";
let lastHeaders: Record<string, string | string[] | undefined> = {};
let fixtureRequestCount = 0;
const isSummary = (body: any) => /context summarization assistant|<conversation>/.test(JSON.stringify(body.messages ?? []));

before(async () => {
  fixture = createServer(async (req, res) => {
    fixtureRequestCount++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (!isSummary(body)) {
      lastHeaders = req.headers;
      const system = (body.messages || []).find((m: any) => m.role === "system" || m.role === "developer");
      lastSystemPrompt = typeof system?.content === "string" ? system.content : (system?.content || []).map((x: any) => x.text || "").join("\n");
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const write = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
    const chunk = (delta: any, finish: any = null) =>
      write({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    chunk({ role: "assistant" });
    chunk({ content: "Harness 接线测试完成。" });
    chunk({}, "stop");
    write({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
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
async function makeProvider(protocol: "openai" | "openrouter", overrides: Partial<Record<string, unknown>> = {}) {
  providerCounter++;
  return await addResource(
    ctx,
    "provider",
    `Fixture provider ${providerCounter}`,
    {
      protocol,
      baseUrl: fixtureBase + "/v1",
      model: `fixture-model-${providerCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short",
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 2,
      ...overrides,
    },
    "fixture-only-key",
  );
}

async function makeAgent(providerId: string, overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手，负责验证 harness 接线是否打通。",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true,
    // 交互卡片的内置技能会进系统提示词的技能目录；这些用例比的是拼接本身，关掉它们
    interactiveUi: false,
    sandboxTools: false,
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
  };
  return await addResource(ctx, "agent", "Fixture agent", cfg);
}

/** 建会话、发一条消息、等运行落定；返回会话号与运行行 */
async function runOnce(agentId: string, text = "你好"): Promise<{ sessionId: string; run: any }> {
  const sessionId = "session_harness_" + id("s");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId, name: "harness", createdAt: now(), updatedAt: now() });
  const { runId } = await runWithHarness(ctx, agentId, sessionId, text);
  await whenRunSettles(runId);
  const run = await findRow("runs", { id: runId });
  assert.equal(run.status, "completed", run.error ?? "");
  return { sessionId, run };
}

async function transcript(sessionId: string): Promise<{ role: string; text: string }[]> {
  const out: { role: string; text: string }[] = [];
  for (const e of await durableRootEntries({ workspaceId, sessionId })) {
    if (!isVisibleEntry(e)) continue;
    const m = displayMessage(e);
    if (!m) continue;
    const text = typeof m.content === "string" ? m.content : (m.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("");
    out.push({ role: m.role, text });
  }
  return out;
}

test("一次单轮对话跑通，用户消息与回答写进会话记录", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id);
  const { sessionId } = await runOnce(agent.id);
  const t = await transcript(sessionId);
  assert.deepEqual(t.map((m) => m.role), ["user", "assistant"]);
  assert.equal(t[0].text, "你好");
  assert.equal(t[1].text, "Harness 接线测试完成。");
});

test("OpenRouter 归属 header 真的出现在了出站请求上", async () => {
  const provider = await makeProvider("openrouter");
  const agent = await makeAgent(provider.id);
  await runOnce(agent.id);
  // 没有公开的项目地址，不带 HTTP-Referer（OpenRouter 只用 X-Title 显示应用名）
  assert.equal(lastHeaders["http-referer"], undefined);
  assert.equal(lastHeaders["x-title"], "Kumi");
});

test("会话设置里的重试分层：内层按连接的次数、整轮最多再来 1 次", async () => {
  const provider = await makeProvider("openai", { maxRetries: 3 });
  const agent = await makeAgent(provider.id);
  const { sessionId } = await runOnce(agent.id);
  const s = kumiHost().get(sessionId);
  assert.ok(s, "运行后会话仍开着");
  assert.equal(s!.settings.current.retry?.maxRetries, 1);
  assert.equal((s!.settings.current.stream as any)?.maxRetries, 3);
});

test("演示模型（providerId=demo）照常跑完，回复说明是演示模式，完全不发起网络请求", async () => {
  const before = fixtureRequestCount;
  const agent = await makeAgent("demo");
  const { sessionId } = await runOnce(agent.id);
  const answer = (await transcript(sessionId)).find((m) => m.role === "assistant");
  assert.ok(answer, "应有一条助手回复");
  assert.match(answer!.text, /演示模式/);
  assert.equal(fixtureRequestCount, before, "演示模式不应发起任何真实的 HTTP 请求");
});

// ---- 系统提示词：Agent 指令 + 运行约束 + 技能目录 + 记忆，四段拼接 ----
//
// 期望值由 buildSystemPrompt() 算出（server/runtime.ts；durable 的各 section 拼起来与它逐字符等价，见
// tests/durable-prompt.test.ts）；每次请求在前面加语言无关的「回复语言」规则与今天的日期（beforeRequest，不入记录）。
// 记忆资源用 scope:"agent" 并绑定到本用例专属的 Agent，避免与本文件其它用例串扰。
// 各 section 之间用空行连接（旧整段拼接有的地方只隔一个换行），比较时把连续换行折成一个（与 tests/durable-prompt.test.ts 同口径）
const norm = (s: string) => s.replace(/\n+/g, "\n").trim();
function assertPrompt(expected: string) {
  assert.equal(norm(lastSystemPrompt), norm(systemPreamble(new Date()) + expected), "实际收到：" + lastSystemPrompt);
}
let promptSkillCounter = 0;
async function makeSkill(description: string) {
  promptSkillCounter++;
  return await addResource(ctx, "skill", `提示词测试技能_${promptSkillCounter}`, {
    description,
    body: "技能正文占位",
    frontmatter: {},
    files: [],
    version: "1.0",
    digest: "fixture-digest-" + promptSkillCounter,
  });
}
async function makeAgentMemory(agentId: string, content: string) {
  return await addResource(ctx, "memory", content.slice(0, 20), { content, scope: "agent" as const, agentId, enabled: true, source: "test-seed" });
}

test("系统提示词四段拼接：有技能有记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const skill = await makeSkill("这是一个用于验证系统提示词技能目录拼接的测试技能。");
  const agent = await makeAgent(provider.id, { skillIds: [skill.id], memoryEnabled: true });
  const memory = await makeAgentMemory(agent.id, "用户偏好使用简体中文回复。");
  await runOnce(agent.id);
  assertPrompt(buildSystemPrompt(agent.data as AgentConfig, [skill], [{ name: memory.name, content: (memory.data as any).content }]));
  assert.match(lastSystemPrompt, /## 运行约束/);
  assert.match(lastSystemPrompt, /## 可用技能/);
  assert.ok(lastSystemPrompt.includes(skill.name), "技能目录里有绑定的技能");
  assert.match(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：有技能无记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const skill = await makeSkill("另一个用于验证技能目录拼接、但不启用记忆的测试技能。");
  const agent = await makeAgent(provider.id, { skillIds: [skill.id], memoryEnabled: false });
  await runOnce(agent.id);
  assertPrompt(buildSystemPrompt(agent.data as AgentConfig, [skill], []));
  assert.match(lastSystemPrompt, /## 可用技能/);
  assert.doesNotMatch(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：无技能有记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, { skillIds: [], memoryEnabled: true });
  const memory = await makeAgentMemory(agent.id, "用户所在时区是 Asia/Tokyo。");
  await runOnce(agent.id);
  assertPrompt(buildSystemPrompt(agent.data as AgentConfig, [], [{ name: memory.name, content: (memory.data as any).content }]));
  assert.doesNotMatch(lastSystemPrompt, /## 可用技能/);
  assert.match(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：都没有技能也没有记忆，只有 Agent 指令 + 运行约束", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, { skillIds: [], memoryEnabled: false });
  await runOnce(agent.id);
  assertPrompt(buildSystemPrompt(agent.data as AgentConfig, [], []));
  assert.ok(lastSystemPrompt.includes("你是测试助手，负责验证 harness 接线是否打通。"), "系统提示词来自 Agent 配置");
  assert.match(lastSystemPrompt, /## 运行约束/);
  assert.doesNotMatch(lastSystemPrompt, /## 可用技能/);
  assert.doesNotMatch(lastSystemPrompt, /## 已授权记忆/);
});
