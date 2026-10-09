import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("harness");
after(async () => { await teardownTestDb(); });
// 这台 fixture 服务器跑在 127.0.0.1 上，跟 tests/integration.test.ts 的做法一致：
// 显式允许私有地址，否则 safeFetch 会在建立连接前就拒绝（这正是
// tests/engine-models.test.ts 反过来验证的行为）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { addResource } = await import("../server/store");
const { createHarness } = await import("../server/engine/harness");
const { openSessionStore } = await import("../server/engine/sessions");
const { buildSystemPrompt } = await import("../server/runtime");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
const { systemPreamble } = await import("../server/engine/language-reminder");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_engine_harness_fixture";
await seedWorkspace({ workspaceId, name: "Kumi Harness Fixture", member: false });
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// ---- fixture HTTP 服务器：仿 tests/integration.test.ts 的 /v1/chat/completions 分支 ----
// 记录每次请求的系统提示词与请求头，供下面的测试断言；固定回复一段不带工具调用的
// 助手文本（本任务不注册任何业务工具，见 harness.ts 顶部注释）。
let fixture: Server;
let fixtureBase = "";
let lastSystemPrompt = "";
let lastHeaders: Record<string, string | string[] | undefined> = {};
// Task 15b 新增：统计真实发到这台 fixture 服务器的请求数，供 demo 模式的测试
// 断言"完全没有发起过网络请求"。
let fixtureRequestCount = 0;

before(async () => {
  fixture = createServer(async (req, res) => {
    fixtureRequestCount++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (req.url === "/v1/chat/completions") {
      lastHeaders = req.headers;
      const messages = body.messages || [];
      const system = messages.find(
        (m: any) => m.role === "system" || m.role === "developer",
      );
      lastSystemPrompt =
        typeof system?.content === "string"
          ? system.content
          : (system?.content || [])
              .map((x: any) => x.text || "")
              .join("\n");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta: any, finish: any = null) =>
        res.write(
          "data: " +
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion.chunk",
              created: 1,
              model: body.model,
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            "\n\n",
        );
      chunk({ role: "assistant" });
      chunk({ content: "Harness 接线测试完成。" });
      chunk({}, "stop");
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }) +
          "\n\n",
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  fixtureBase = "http://127.0.0.1:" + (fixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => fixture.close(() => r()));
});

let providerCounter = 0;
async function makeProvider(
  protocol: "openai" | "anthropic" | "openrouter",
  overrides: Partial<Record<string, unknown>> = {},
) {
  providerCounter++;
  return (await addResource(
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
  ));
}

async function makeAgent(
  providerId: string,
  overrides: Partial<AgentConfig> = {},
) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手，负责验证 harness 接线是否打通。",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [], integrationIds: [],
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

test("Harness 能跑通一次单轮对话并把消息写进会话", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id);

  const harness = await createHarness(ctx, agent, "session_h1");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  // brief 原始示例代码写的是 harness.prompt(...)，但 AgentHarness 本身没有 prompt()
  // 方法（只有 harness.lane(name, ctx) 返回的 AgentLane 才有，见
  // node_modules/.../harness/agent-harness.d.ts 里 AgentLane 与 AgentHarness 两个
  // 接口的定义，以及 spike-findings.md Q3 的实测结论）。这里改成先取 lane 再
  // prompt，断言意图（"跑一次单轮对话"）不变。
  const result = await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  assert.ok(
    result.ok,
    "prompt 应返回成功的 RunResult：" + JSON.stringify(result),
  );

  const entries = await (
    await openSessionStore(ctx, "session_h1")
  ).findEntries(undefined, BACKGROUND_CONTEXT);
  assert.ok(entries.length >= 2, "至少应有用户消息与助手回复两条");
  const roles = entries
    .map((e: any) => e.message?.role)
    .filter((r: unknown) => typeof r === "string");
  assert.ok(roles.includes("user"), "应包含用户消息");
  assert.ok(roles.includes("assistant"), "应包含助手回复");
});

test("Harness 的系统提示词包含 Agent 配置的提示词", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, {
    prompt: "你是测试助手，负责验证系统提示词是否来自 agent 配置。",
  });

  const harness = await createHarness(ctx, agent, "session_h2");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  assert.ok(
    lastSystemPrompt.includes("你是测试助手"),
    "系统提示词应来自 agent 配置，实际收到：" + lastSystemPrompt,
  );
});

test("Harness 按 agent 的 cfg.maxTokens 构造模型，而不是 Models 目录里 workspace 级的兜底值", async () => {
  // models.ts 的 CATALOG_MAX_TOKENS 兜底值是 4096（workspace 级构造拿不到某个具体
  // agent 的 maxTokens，见 models.ts 顶部注释与 task-3-report.md 的顾虑 1）。这里
  // 特意选一个远离 4096 的 maxTokens，用来验证 harness.ts 是否真的按 agent 覆盖了
  // 它——如果没覆盖，下面的断言会读到 4096 而不是 12345。
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, { maxTokens: 12345 });

  const harness = await createHarness(ctx, agent, "session_maxtokens");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  // lane.getModel() 是 AgentHarness 公开接口的一部分（不是内部实现细节）：它每次都
  // 重新从 Harness 自己的 Models 实例里查一次模型（跟真实生成轮用的是同一条路径，
  // 见 node_modules/.../harness/runtime/lane.js 的 getModel() 实现），所以这条断言
  // 反映的正是一次真实对话轮会用到的 model.maxTokens，而不是构造时的快照。
  const model = await lane.getModel(BACKGROUND_CONTEXT);
  assert.ok(model, "应能取到当前配置的模型");
  assert.equal(
    model!.maxTokens,
    12345,
    "应使用 agent 的 cfg.maxTokens，而不是 Models 目录里的兜底值 4096",
  );
});

test("OpenRouter 归属 header 真的出现在了出站请求上", async () => {
  const provider = await makeProvider("openrouter");
  const agent = await makeAgent(provider.id);

  const harness = await createHarness(ctx, agent, "session_openrouter");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  // 与 server/runtime.ts 里 openrouterHeaders 常量的字面量一致（该常量未导出，这里
  // 按其真实值复核，而不是只检查 header 名存在）。
  // 没有公开的项目地址，不带 HTTP-Referer（OpenRouter 只用 X-Title 显示应用名）
  assert.equal(lastHeaders["http-referer"], undefined);
  assert.equal(lastHeaders["x-title"], "Kumi");
});

// ---- Task 15b 修复 P0-2：demo provider 在 Harness 下不再被 fail(400) 拒绝 ----
//
// 这里只验证最基础的一层：createHarness 对 providerId==="demo" 不再抛出，
// lane.prompt() 能跑通一整轮，且给出的是 demoStream() 的固定说明文案，完全不
// 触达 fixture HTTP 服务器（demo 模式压根不应该发起任何真实网络请求）。skill/
// metricsTool 两条分支（demoStream 先加载技能、再调用示例指标工具）需要完整的
// compileTools/compileAllTools 编译出的工具列表 + 一条真实的 runs 行（skill_loaded
// 事件要写 events 表，runId 外键要求），这一层裸调用 createHarness 的测试文件不
// 具备这个条件（本文件其它用例也都不传 tools 参数）——这部分留给
// tests/runtime-parity.test.ts 走完整的 wiring.ts/api.ts 路径验证。

test("createHarness 对 providerId===\"demo\" 不再拒绝，且完全不发起真实网络请求", async () => {
  const requestsBefore = fixtureRequestCount;
  const agent = await makeAgent("demo");

  const harness = await createHarness(ctx, agent, "session_demo_basic");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const result = await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  assert.ok(result.ok, "demo 模式下 prompt 应成功：" + JSON.stringify(result));

  const entries = await (
    await openSessionStore(ctx, "session_demo_basic")
  ).findEntries(undefined, BACKGROUND_CONTEXT);
  const assistantMsg = entries.find(
    (e: any) => e.type === "message" && e.message?.role === "assistant",
  ) as any;
  assert.ok(assistantMsg, "应有一条助手回复");
  const text = (assistantMsg.message.content || [])
    .filter((x: any) => x.type === "text")
    .map((x: any) => x.text)
    .join("");
  assert.match(text, /演示模式/, "demo 模式的回复应说明这是演示模式：" + text);

  assert.equal(
    fixtureRequestCount,
    requestsBefore,
    "demo 模式不应发起任何真实的 HTTP 请求（demoStream 完全在内存里合成回复）",
  );
});

test("createHarness 对 providerId===\"demo\" 时 cfg.maxTokens 仍然生效在合成的演示模型上", async () => {
  const agent = await makeAgent("demo", { maxTokens: 54321 });
  const harness = await createHarness(ctx, agent, "session_demo_maxtokens");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const model = await lane.getModel(BACKGROUND_CONTEXT);
  assert.ok(model, "应能取到 demo 演示模型");
  assert.equal(model!.maxTokens, 54321);
});

// ---- Task 17a P0 修复：系统提示词四段拼接（Agent 指令 + 运行约束防注入文案 +
// 技能目录 + 记忆注入）----
//
// 只读分析（task-17-analysis.md D2 一节）发现 createHarness 曾经只传
// `systemPrompt: cfg.prompt`——运行约束文案、技能目录、记忆注入这三段全部缺失。
// 上面"Harness 的系统提示词包含 Agent 配置的提示词"那条测试只断言 includes()，
// 不会发现"技能目录/记忆注入整段消失"这类回归（技能目录缺失时模型根本不知道有
// 哪些技能名字可以传给 load_skill，但不会报错，只是"恰好不知道"）。
//
// 这里直接对 wire 上收到的系统提示词做逐字符比较：期望值由 buildSystemPrompt()
// 算出——这个函数现在是 server/runtime.ts（旧运行时 executeRun 的 prompt 拼接）与
// server/engine/harness.ts（新运行时 createHarness）共用的同一份实现，不是测试
// 自己另抄一份公式；两条运行时按定义不可能在这个函数之外再各自漂移一次。
//
// 记忆资源统一用 scope:"agent" 并绑定到本测试专属的 agent id，避免与本文件其它
// 测试共享同一个 workspace 造成"记忆列表包含了别的测试建的记忆"的串扰（技能资源
// 天然按 skillIds 显式引用，不存在这个问题）。
// 每次请求在前面加用户语言写的「回复语言」规则与今天的日期（server/engine/language-reminder.ts，第五轮真实模型走查）：
// 「你好」是中文，没有运行记录时用服务器时区
function assertPrompt(expected: string) {
  assert.equal(lastSystemPrompt, systemPreamble("zh", new Date()) + expected, "实际收到：" + lastSystemPrompt);
}
let promptSkillCounter = 0;
async function makeSkill(description: string) {
  promptSkillCounter++;
  return (await addResource(ctx, "skill", `提示词测试技能_${promptSkillCounter}`, {
    description,
    body: "技能正文占位",
    frontmatter: {},
    files: [],
    version: "1.0",
    digest: "fixture-digest-" + promptSkillCounter,
  }));
}
async function makeAgentMemory(agentId: string, content: string) {
  return (await addResource(ctx, "memory", content.slice(0, 20), {
    content,
    scope: "agent" as const,
    agentId,
    enabled: true,
    source: "test-seed",
  }));
}

test("系统提示词四段拼接：有技能有记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const skill = await makeSkill(
    "这是一个用于验证系统提示词技能目录拼接的测试技能。",
  );
  const agent = await makeAgent(provider.id, {
    skillIds: [skill.id],
    memoryEnabled: true,
  });
  const memory = await makeAgentMemory(agent.id, "用户偏好使用简体中文回复。");

  const harness = await createHarness(ctx, agent, "session_prompt_both");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  const expected = buildSystemPrompt(agent.data as AgentConfig, [skill], [
    { name: memory.name, content: (memory.data as any).content },
  ]);
  assertPrompt(expected);
  assert.match(lastSystemPrompt, /## 运行约束/);
  assert.match(lastSystemPrompt, /## 可用技能/);
  assert.match(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：有技能无记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const skill = await makeSkill(
    "另一个用于验证技能目录拼接、但不启用记忆的测试技能。",
  );
  const agent = await makeAgent(provider.id, {
    skillIds: [skill.id],
    memoryEnabled: false,
  });

  const harness = await createHarness(ctx, agent, "session_prompt_skill_only");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  const expected = buildSystemPrompt(agent.data as AgentConfig, [skill], []);
  assertPrompt(expected);
  assert.match(lastSystemPrompt, /## 可用技能/);
  assert.doesNotMatch(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：无技能有记忆，与 buildSystemPrompt() 逐字符相同", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, {
    skillIds: [],
    memoryEnabled: true,
  });
  const memory = await makeAgentMemory(agent.id, "用户所在时区是 Asia/Tokyo。");

  const harness = await createHarness(ctx, agent, "session_prompt_memory_only");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  const expected = buildSystemPrompt(agent.data as AgentConfig, [], [
    { name: memory.name, content: (memory.data as any).content },
  ]);
  assertPrompt(expected);
  assert.doesNotMatch(lastSystemPrompt, /## 可用技能/);
  assert.match(lastSystemPrompt, /## 已授权记忆/);
});

test("系统提示词四段拼接：都没有技能也没有记忆，只有 agent 指令 + 运行约束", async () => {
  const provider = await makeProvider("openai");
  const agent = await makeAgent(provider.id, {
    skillIds: [],
    memoryEnabled: false,
  });

  const harness = await createHarness(ctx, agent, "session_prompt_neither");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);

  const expected = buildSystemPrompt(agent.data as AgentConfig, [], []);
  assertPrompt(expected);
  assert.match(lastSystemPrompt, /## 运行约束/);
  assert.doesNotMatch(lastSystemPrompt, /## 可用技能/);
  assert.doesNotMatch(lastSystemPrompt, /## 已授权记忆/);
});

// ---- 第二部分 Task 2：harness resources 承载技能与模板 ----
test("createHarness 把绑定技能与提示词模板放进 harness resources（lane.skill / promptFromTemplate 按此查找）", async () => {
  const provider = await makeProvider("openai");
  const skill = await makeSkill("resources 测试技能");
  const agent = await makeAgent(provider.id, {
    skillIds: [skill.id],
    promptTemplates: [{ name: "weekly", description: "周报", content: "给 $1 写周报" }],
  });
  const harness = await createHarness(ctx, agent, "session_resources");
  const res = await harness.getResources(BACKGROUND_CONTEXT);
  assert.deepEqual(res.skills?.map((s) => s.name), [skill.name]);
  assert.equal(res.skills![0].content, (skill.data as any).body, "content 是技能正文（SKILL.md body）");
  assert.equal(res.skills![0].filePath, `skills/${skill.name}/SKILL.md`);
  assert.deepEqual(res.promptTemplates, [{ name: "weekly", description: "周报", content: "给 $1 写周报" }]);
});
