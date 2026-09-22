// Task 15：新旧运行时的行为对比测试。
//
// 目的：server/api.ts 现在按 STUDIO_RUNTIME 环境变量把三处运行时调用（会话内发
// 消息、外部 API 发消息、HTTP 审批决策）分发到旧运行时（server/runtime.ts）或新
// 运行时（server/studio/wiring.ts），默认仍是旧的。本文件同一组输入分别跑两条
// 路径，断言"对外可观测行为"一致：SSE 事件类型序列（用 events 表核对，
// streamRunEvents 就是原样吐这张表）、runs 表最终状态与字段、actions 表的审批
// 记录、工具调用次数与结果。
//
// 刻意通过真实的 HTTP 层（handleApi）驱动，不直接调用 createRun/runWithHarness——
// 这样如果 api.ts 的分发逻辑本身被改坏（例如永远走旧运行时、或把决策入口换回
// 单一的 decideAction），下面标着 [harness] 的用例会因为走错了运行时而挂红，
// 而不是像直接调用 runWithHarness 那样绕过 api.ts 这层，测不出分发逻辑本身的坏。
//
// 已知差异（brief 明确要求显式断言、不能被抹平）：
//   Harness 下 context_trimmed 事件没有自然触发点（旧实现在摘要生成失败时仍会
//   物理砍掉上下文并发这个事件；Harness 的压缩失败就是失败，不会伪造一个"降级
//   成功"的信号）。该事件在 server/studio/events.ts 的成功/declined/failed 三种
//   compaction_end 分支下的映射已经被 tests/studio-events.test.ts 详尽覆盖，这里
//   只对每个 harness 用例做一次"确实没有出现"的断言，不重新构造一次完整的
//   压缩失败场景。
//
// 上一个任务（Task 15）跑这套对比测试时额外发现了 4 处 brief 没有预料到的差异
// （P0-1/P0-2/P1-1/P1-2，详见 .superpowers/sdd/2026-09-22-harness-migration-phase3/
// task-15b-report.md），本任务（Task 15b，切换前最后一批修复）已经修完其中 4 处：
//   - P0-1（会话历史）、P0-2（demo 模式）：这两处不是 SSE/actions 层面能直接断言
//     的差异，覆盖在别处（server/api.ts 的会话读取路径、server/studio/harness.ts
//     的 demo provider 支持），本文件不重复断言，见对应的单元测试。
//   - P1-1（actions.name / tool_finished.name 应为人类可读标签）、P1-2
//     （runs.turns 应正确计数）：这两处是本文件断言覆盖的差异，已经从"已知差异，
//     断言与 legacy 不同"改成"两套运行时现在断言相同"，不再保留"已知差异"分支。
//
// 仍然保留、评估后判定"不需要改"的差异（P2-1，详见任务报告）：
//   3. SSE 事件顺序：harness 下"用户消息的 message_saved"出现在"turn_started"
//      之前，legacy 相反；工具调用场景下 tool_started 相对 approval_required/
//      approval_decided 的先后也不同。纯粹的顺序差异（两边事件类型的集合与计数
//      完全相同），已核对 src/components/Conversations.tsx 的消费逻辑，判定不
//      依赖具体顺序，不需要修。
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "pi-runtime-parity-"));
process.env.DATA_DIR = dir;
process.env.ALLOW_SIGNUP = "true";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { handleApi } = await import("../server/api");
const { db, addResource, id } = await import("../server/store");
import type { Context } from "../server/store";

let app: Server;
let base = "";
let account: { id: string; cookie: string };
let workspaceId = "";
let ctx: Context;

function setRuntime(runtime: "legacy" | "harness") {
  if (runtime === "harness") process.env.STUDIO_RUNTIME = "harness";
  else delete process.env.STUDIO_RUNTIME;
}

async function request(
  path: string,
  method = "GET",
  body?: any,
  extraHeaders: Record<string, string> = {},
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      cookie: account?.cookie || "",
      "x-workspace-id": workspaceId,
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let result: any = {};
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    result = text;
  }
  return { status: r.status, result };
}

before(async () => {
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (app.address() as any).port;

  const signup = await fetch(base + "/api/auth/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "runtime-parity@example.test",
      name: "runtime-parity",
      password: "runtime-parity-only-928!",
    }),
  });
  const signupBody = await signup.json();
  assert.equal(signup.status, 200, JSON.stringify(signupBody));
  const cookie = signup.headers.get("set-cookie")!.split(";")[0];
  account = { id: signupBody.user.id, cookie };

  const boot = await request("/bootstrap");
  assert.equal(boot.status, 200, JSON.stringify(boot.result));
  workspaceId = boot.result.workspace.id;
  ctx = { workspaceId, userId: account.id, role: "owner" };
});
after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
});

// ---- 简单单轮对话 fixture：无工具调用，一次文本回复。----
let simpleFixture: Server;
let simpleFixtureBase = "";
before(async () => {
  simpleFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "parity-simple",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "你好，我是对比测试助手" });
    chunk({}, "stop");
    res.write(
      "data: " +
        JSON.stringify({
          id: "parity-simple",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => simpleFixture.listen(0, "127.0.0.1", r));
  simpleFixtureBase = "http://127.0.0.1:" + (simpleFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => simpleFixture.close(() => r()));
});

// ---- MCP fixture：单一工具 fixture_echo，需要审批。----
let mcpFixture: Server;
let mcpFixtureBase = "";
before(async () => {
  mcpFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result: any = {};
    if (b.method === "initialize")
      result = {
        protocolVersion: b.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "parity-fixture-mcp", version: "1.0" },
      };
    else if (b.method === "tools/list")
      result = {
        tools: [
          {
            name: "fixture_echo",
            description: "回显输入内容",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
              required: ["message"],
            },
          },
        ],
      };
    else if (b.method === "tools/call") {
      const message = b.params?.arguments?.message;
      result = { content: [{ type: "text", text: "echo:" + message }] };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => mcpFixture.listen(0, "127.0.0.1", r));
  mcpFixtureBase = "http://127.0.0.1:" + (mcpFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => mcpFixture.close(() => r()));
});

// ---- 工具调用 fixture：第一轮调用可用的 mcp_* 工具，第二轮收尾。----
let toolFixture: Server;
let toolFixtureBase = "";
before(async () => {
  toolFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const hasToolResult = messages.some((m: any) => m.role === "tool");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "parity-tool",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (!hasToolResult) {
      const mcpTool = (body.tools || [])
        .map((t: any) => t.function)
        .find((f: any) => f?.name?.startsWith("mcp_"));
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_parity_1",
            type: "function",
            function: {
              name: mcpTool?.name,
              arguments: JSON.stringify({ message: "parity-hello" }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "已完成" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "parity-tool",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => toolFixture.listen(0, "127.0.0.1", r));
  toolFixtureBase = "http://127.0.0.1:" + (toolFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => toolFixture.close(() => r()));
});

// ---- 自定义内置工具（kind:"tool", type:"builtin"）调用 fixture：第一轮调用可用
// 的 tool_* 工具（计算器），第二轮收尾。Task 15b 在修复 P0-2 过程中发现的新差异
// （详见任务报告）：server/studio/tools.ts 在本次修复之前从未编译 cfg.toolIds
// 绑定的自定义工具（builtin 或 http 类型都没有），不只是 demo 模式的
// metrics_demo/calculator 用不了——任何绑定了自定义工具的 Agent 切到 Harness 后
// 都会静默丢失这部分能力，模型的工具列表里压根不会出现这些工具。这个 fixture 与
// 下面的测试专门钉住这条新修的能力，用的是与 demo 无关的普通实时 Agent。 ----
let builtinToolFixture: Server;
let builtinToolFixtureBase = "";
before(async () => {
  builtinToolFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const hasToolResult = messages.some((m: any) => m.role === "tool");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "parity-builtin-tool",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (!hasToolResult) {
      const builtinTool = (body.tools || [])
        .map((t: any) => t.function)
        .find((f: any) => f?.name?.startsWith("tool_"));
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_parity_builtin",
            type: "function",
            function: {
              name: builtinTool?.name,
              arguments: JSON.stringify({ operation: "add", a: 2, b: 3 }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "计算完成" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "parity-builtin-tool",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => builtinToolFixture.listen(0, "127.0.0.1", r));
  builtinToolFixtureBase = "http://127.0.0.1:" + (builtinToolFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => builtinToolFixture.close(() => r()));
});

let providerCounter = 0;
async function makeProvider(baseUrl: string) {
  providerCounter++;
  return addResource(
    ctx,
    "provider",
    `parity provider ${providerCounter}`,
    {
      protocol: "openai" as const,
      baseUrl,
      model: `parity-model-${providerCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short" as const,
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
    },
    "fixture-only-key",
  );
}

function makeAgent(providerId: string, overrides: any = {}) {
  const cfg: any = {
    description: "",
    prompt: "你是对比测试助手",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 30,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    status: "ready",
    ...overrides,
  };
  return addResource(ctx, "agent", "parity agent " + id("run"), cfg);
}

function makeMcpResource() {
  return addResource(ctx, "mcp", "parity mcp " + id("run"), {
    url: mcpFixtureBase + "/mcp",
    transport: "streamable-http" as const,
    auth: "none" as const,
    headers: {},
    tools: [],
    enabledTools: ["fixture_echo"],
    approval: true,
    status: "unverified" as const,
  });
}

function eventTypes(runId: string): string[] {
  return (
    db.prepare("SELECT type FROM events WHERE runId=? ORDER BY id").all(runId) as any[]
  ).map((e) => e.type);
}
function actionsFor(runId: string): any[] {
  return db
    .prepare("SELECT * FROM actions WHERE runId=? ORDER BY createdAt")
    .all(runId) as any[];
}
function messageCount(): number {
  return (db.prepare("SELECT COUNT(*) c FROM messages").get() as any).c;
}

async function waitRun(
  runId: string,
  stopWhen: (r: any) => boolean = (r) =>
    !["running", "awaiting_approval"].includes(r.status),
  timeoutMs = 10000,
): Promise<any> {
  const start = Date.now();
  for (;;) {
    const r = await request("/runs/" + runId);
    assert.equal(r.status, 200, JSON.stringify(r.result));
    if (stopWhen(r.result)) return r.result;
    if (Date.now() - start > timeoutMs)
      throw new Error("等待运行状态超时：runId=" + runId + " 最新状态=" + JSON.stringify(r.result));
    await new Promise((res) => setTimeout(res, 15));
  }
}

// ============================================================
// 场景 1：单轮对话，无工具调用。
// ============================================================
const SIMPLE_EXPECTED_EVENT_TYPES: Record<"legacy" | "harness", string[]> = {
  legacy: [
    "run_started",
    "turn_started",
    "message_saved", // 用户消息
    "assistant_started",
    "text_delta",
    "message_saved", // 助手回复
    "run_finished",
  ],
  // 差异 3：harness 下用户消息的 message_saved 出现在 turn_started 之前。
  harness: [
    "run_started",
    "message_saved", // 用户消息
    "turn_started",
    "assistant_started",
    "text_delta",
    "message_saved", // 助手回复
    "run_finished",
  ],
};

for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 单轮对话的对外行为`, async () => {
    setRuntime(runtime);
    const provider = await makeProvider(simpleFixtureBase + "/v1");
    const agent = makeAgent(provider.id);
    const s = await request("/sessions", "POST", { agentId: agent.id });
    assert.equal(s.status, 201, JSON.stringify(s.result));
    const sessionId = s.result.id;

    const before_ = messageCount();
    const started = await request(`/sessions/${sessionId}/runs`, "POST", {
      input: "你好",
    });
    assert.equal(started.status, 201, JSON.stringify(started.result));
    const runId = started.result.runId;

    const finalRow = await waitRun(runId);
    assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));
    assert.equal(finalRow.inputTokens, 5, JSON.stringify(finalRow));
    assert.equal(finalRow.outputTokens, 5, JSON.stringify(finalRow));

    const types = eventTypes(runId);
    assert.deepEqual(
      types,
      SIMPLE_EXPECTED_EVENT_TYPES[runtime],
      `[${runtime}] SSE 事件类型序列不符合预期：` + JSON.stringify(types),
    );

    const after_ = messageCount();
    if (runtime === "legacy") {
      assert.ok(after_ > before_, "legacy 仍应往 messages 表写入");
      assert.equal(finalRow.turns, 1, JSON.stringify(finalRow));
    } else {
      assert.equal(after_, before_, "harness 不应再往 messages 表写入（消息只进 JSONL）");
      // Task 15b 修复 P1-2：driveStudioRun 尾部此前从未写 runs.turns，harness
      // 路径下这一列永远是 0（前端 Conversations.tsx 用它显示"最近运行 N
      // 轮"）。修复后口径与 legacy 完全一致（本运行产生的 turn_started SSE
      // 事件条数），单轮对话应当是 1，与 legacy 分支的断言相同。
      assert.equal(finalRow.turns, 1, JSON.stringify(finalRow));
      assert.ok(
        !types.includes("context_trimmed"),
        "已知差异（brief 已预期）：harness 下没有 context_trimmed 的自然触发点",
      );
    }
  });
}

// ============================================================
// 场景 2：带工具调用与审批的运行。
// ============================================================
const TOOL_EXPECTED_EVENT_TYPES: Record<"legacy" | "harness", string[]> = {
  legacy: [
    "run_started",
    "turn_started",
    "message_saved", // 用户消息
    "assistant_started",
    "message_saved", // 助手：toolCall
    "tool_started",
    "approval_required",
    "approval_decided",
    "tool_finished",
    "message_saved", // toolResult
    "turn_started",
    "assistant_started",
    "text_delta",
    "message_saved", // 助手：最终回复
    "run_finished",
  ],
  // 差异 3：harness 下 tool_started 在 approval_decided 之后才出现（legacy 里
  // tool_started 在 approval_required 之前——旧 Agent 框架把"开始执行"记在
  // perform() 内部真正阻塞等待审批之前；Harness 的 before_tool 钩子在
  // "工具调用被记为已开始"之前就跑完了整个审批等待）。
  harness: [
    "run_started",
    "message_saved", // 用户消息
    "turn_started",
    "assistant_started",
    "message_saved", // 助手：toolCall
    "approval_required",
    "approval_decided",
    "tool_started",
    "tool_finished",
    "message_saved", // toolResult
    "turn_started",
    "assistant_started",
    "text_delta",
    "message_saved", // 助手：最终回复
    "run_finished",
  ],
};

for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 带工具调用与审批的运行`, async () => {
    setRuntime(runtime);
    const mcp = makeMcpResource();
    const provider = await makeProvider(toolFixtureBase + "/v1");
    const agent = makeAgent(provider.id, { mcpIds: [mcp.id] });
    const s = await request("/sessions", "POST", { agentId: agent.id });
    assert.equal(s.status, 201, JSON.stringify(s.result));
    const sessionId = s.result.id;

    const started = await request(`/sessions/${sessionId}/runs`, "POST", {
      input: "请调用工具",
    });
    assert.equal(started.status, 201, JSON.stringify(started.result));
    const runId = started.result.runId;

    const awaiting = await waitRun(runId, (r) => r.status !== "running");
    assert.equal(awaiting.status, "awaiting_approval", JSON.stringify(awaiting));
    const pending = actionsFor(runId).find((a) => a.status === "awaiting_approval");
    assert.ok(pending, "应当有一条待审批的 action：" + JSON.stringify(actionsFor(runId)));

    // 走真实的 HTTP 决策入口——这里如果 api.ts 把 decideStudioAction 换回单一的
    // decideAction，harness 这条运行的决策会因为 liveRuns 里找不到这个 runId 而
    // 直接把 action 标成 expired、resumed:false，运行会永远卡在 awaiting_approval，
    // 下面的 waitRun(runId) 会超时失败。
    const decided = await request(`/actions/${pending.id}/decision`, "POST", {
      approved: true,
      reason: "对比测试批准",
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.result));
    assert.equal(
      decided.result.resumed,
      true,
      `[${runtime}] 决策必须唤醒这次运行的等待：` + JSON.stringify(decided.result),
    );

    const finalRow = await waitRun(runId);
    assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));
    assert.equal(finalRow.toolCalls, 1, JSON.stringify(finalRow));
    assert.equal(finalRow.inputTokens, 12, JSON.stringify(finalRow));
    assert.equal(finalRow.outputTokens, 8, JSON.stringify(finalRow));
    // Task 15b 修复 P1-2：两轮对话（先调工具，再收尾）应产生 2 次 turn_started，
    // 两套运行时口径一致。
    assert.equal(finalRow.turns, 2, JSON.stringify(finalRow));

    // 不管走哪条运行时，工具调用本身都必须真的执行成功——用 tool_finished 事件
    // 核对（两边都会发这个事件），而不是 actions.result，因为这一列在两套运行时
    // 下的语义并不相同（见下面的分支断言）。
    const toolFinished = (
      db
        .prepare("SELECT data FROM events WHERE runId=? AND type='tool_finished'")
        .all(runId) as any[]
    ).map((e) => JSON.parse(e.data));
    assert.equal(toolFinished.length, 1, JSON.stringify(toolFinished));
    assert.notEqual(toolFinished[0].isError, true, JSON.stringify(toolFinished[0]));
    assert.match(
      JSON.stringify(toolFinished[0].result),
      /echo:parity-hello/,
      "工具调用结果应真的执行成功，不是被吞成 isError",
    );
    // Task 15b 修复 P1-1：tool_finished 事件的 name 字段两套运行时都应是人类可读
    // 标签（"<mcp 资源名> / <远程工具名>"），不是内部原始工具名。
    assert.match(
      toolFinished[0].name,
      /^parity mcp .* \/ fixture_echo$/,
      `[${runtime}] tool_finished.name 应为人类可读标签：` + JSON.stringify(toolFinished[0]),
    );

    const acts = actionsFor(runId);
    assert.equal(acts.length, 1, JSON.stringify(acts));
    assert.equal(acts[0].decidedBy, account.id);
    assert.equal(acts[0].reason, "对比测试批准");
    if (runtime === "legacy") {
      // legacy 的 perform() 在工具真正执行成功后，把 actions 行从 "approved" 推进
      // 到 "completed" 并把结果写回 actions.result（runtime.ts:703-704）——这同时
      // 是崩溃后的幂等缓存：同一个 actionId 再次走到 perform() 时，old.status===
      // "completed" 会直接返回缓存结果，不重新执行工具（runtime.ts:626）。
      assert.equal(acts[0].status, "completed", JSON.stringify(acts[0]));
      assert.match(
        JSON.stringify(JSON.parse(acts[0].result || "null")),
        /echo:parity-hello/,
        "legacy 下 actions.result 应当缓存真实的工具结果",
      );
    } else {
      // 差异 4（本次对比测试新发现，但其实是此前任务的既有设计决定，只是没有被
      // 对比测试正面验证过）：server/studio/approval.ts 的文件头注释明确记录了
      // 这处"语义变化"——故意删除了"old.status==='completed' 就返回缓存结果"这条
      // 分支，理由是"幂等由 Harness 自己的操作模型承担，actions 表不再兼任幂等
      // 账本"。外部可观测的结果是：harness 下 actions 行审批通过后永远停在
      // "approved"，never 推进到 "completed"，result 列永远是 null——真实的工具
      // 结果只体现在 tool_finished 事件与 toolResult 消息里，不会被写回 actions
      // 表。这是设计决定，不是缺陷，这里只是把它钉成一条可观测的回归测试。
      assert.equal(acts[0].status, "approved", JSON.stringify(acts[0]));
      assert.equal(
        acts[0].result,
        null,
        "已知差异（设计决定）：harness 下 actions.result 永远不会被工具执行结果回填",
      );
    }

    const types = eventTypes(runId);
    assert.deepEqual(
      types,
      TOOL_EXPECTED_EVENT_TYPES[runtime],
      `[${runtime}] SSE 事件类型序列不符合预期：` + JSON.stringify(types),
    );

    // Task 15b 修复 P1-1：actions.name 两套运行时现在都应为人类可读标签
    // （"<mcp 资源名> / <远程工具名>"），不再是 harness 下的内部原始工具名
    // （此前是 "mcp_<8位id>_<8位hash>"——人工审批时看到的是一串无意义的哈希）。
    assert.match(
      acts[0].name,
      /^parity mcp .* \/ fixture_echo$/,
      `[${runtime}] actions.name 应为人类可读标签：` + JSON.stringify(acts[0]),
    );
    if (runtime === "harness")
      assert.ok(
        !types.includes("context_trimmed"),
        "已知差异（brief 已预期）：harness 下没有 context_trimmed 的自然触发点",
      );
  });
}

// ============================================================
// 场景 3：外部 API 路径（POST /agents/:id/runs）的 Idempotency-Key 语义，两套
// 运行时下都不能被破坏——这是"对外提供 AI 能力"的核心路径。
// ============================================================
for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 外部 API 路径：Idempotency-Key 语义不因切换运行时而改变`, async () => {
    setRuntime(runtime);
    const provider = await makeProvider(simpleFixtureBase + "/v1");
    const agent = makeAgent(provider.id);
    const key = "parity-idem-" + runtime + "-" + id("run");

    const first = await request(
      `/agents/${agent.id}/runs`,
      "POST",
      { input: "外部调用" },
      { "Idempotency-Key": key },
    );
    assert.equal(first.status, 201, JSON.stringify(first.result));
    const runId = first.result.runId;
    const sessionId = first.result.sessionId;
    assert.ok(runId && sessionId, JSON.stringify(first.result));

    const second = await request(
      `/agents/${agent.id}/runs`,
      "POST",
      { input: "外部调用（重复请求，应当被去重）" },
      { "Idempotency-Key": key },
    );
    assert.equal(second.status, 200, JSON.stringify(second.result));
    assert.equal(second.result.reused, true, JSON.stringify(second.result));
    assert.equal(second.result.runId, runId);
    assert.equal(second.result.sessionId, sessionId);

    const runsForSession = db
      .prepare("SELECT COUNT(*) c FROM runs WHERE sessionId=?")
      .get(sessionId) as any;
    assert.equal(
      runsForSession.c,
      1,
      "同一个 Idempotency-Key 重复调用不应产生第二条 run 行",
    );

    const finalRow = await waitRun(runId);
    assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));
  });
}

// ============================================================
// 场景 4（Task 15b 新增，P0-1）：会话跑完之后重新打开（GET /sessions/:id），
// 历史必须完整显示——harness 下的消息只进 JSONL，不进 messages 表（见
// server/studio/events.ts entry_added 分支注释），GET 接口此前无条件只读
// messages 表，harness 会话重开后历史是空的，已实测确认（见任务报告）。
//
// 两套运行时用完全相同的断言（不是"harness 单独测，形状看起来一样就算过"）：
//   - messages[].role 的取值集合必须逐字相同，不只是字段形状相同——两套运行时
//     底层都用 pi-agent-core/pi-ai 的 AgentMessage 类型，但这条假设本身也应该
//     被测试钉住，而不是靠读代码猜。
//   - sessions.updatedAt 运行结束后必须真的推进（前端会话列表按 updatedAt 与
//     当天零点分「今天/更早」两组，停在旧时间戳会让刚聊完的会话被分到"更早"）。
//   - /export 分支同样要能正常工作，返回的消息数与 GET 一致。
// ============================================================
for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 会话跑完后重新打开，历史正常显示（P0-1）；role 取值与 sessions.updatedAt 两套运行时一致`, async () => {
    setRuntime(runtime);
    const provider = await makeProvider(simpleFixtureBase + "/v1");
    const agent = makeAgent(provider.id);
    const s = await request("/sessions", "POST", { agentId: agent.id });
    assert.equal(s.status, 201, JSON.stringify(s.result));
    const sessionId = s.result.id;

    const beforeUpdatedAt = (
      db.prepare("SELECT updatedAt FROM sessions WHERE id=?").get(sessionId) as any
    ).updatedAt;
    // 保证下面 updatedAt 断言不会因为"同一毫秒内跑完"而误报——真实浏览器场景里
    // 网络往返本身也会有这个量级的间隔，这里用一次最小 sleep 显式拉开时间戳。
    await new Promise((r) => setTimeout(r, 5));

    const started = await request(`/sessions/${sessionId}/runs`, "POST", {
      input: "你好，这是重开会话测试",
    });
    assert.equal(started.status, 201, JSON.stringify(started.result));
    const runId = started.result.runId;
    await waitRun(runId);

    // ---- P0-1：重新打开会话，历史必须完整显示，返回形状与旧接口完全一致 ----
    const reopened = await request(`/sessions/${sessionId}`);
    assert.equal(reopened.status, 200, JSON.stringify(reopened.result));
    const messages = reopened.result.messages;
    assert.ok(
      messages.length >= 2,
      `[${runtime}] 重新打开会话应看到完整历史（用户+助手）：` + JSON.stringify(messages),
    );
    for (const m of messages) {
      assert.equal(typeof m.id, "string", JSON.stringify(m));
      assert.equal(typeof m.role, "string", JSON.stringify(m));
      assert.equal(typeof m.content, "string", JSON.stringify(m));
      assert.ok(m.data && typeof m.data === "object", "data 应为已解析的对象：" + JSON.stringify(m));
      assert.equal(typeof m.runId, "string", JSON.stringify(m));
      assert.equal(typeof m.createdAt, "number", JSON.stringify(m));
    }

    // ---- role 取值：两套运行时必须是完全相同的字面量集合，不只是字段形状相同。
    // 前端消息气泡靠 role==="user" 左/右对齐渲染，取值一旦不一致就是直接可见的
    // 渲染错误。----
    const roles = [...new Set(messages.map((m: any) => m.role))].sort();
    assert.deepEqual(
      roles,
      ["assistant", "user"],
      `[${runtime}] messages[].role 取值集合必须是 {"assistant","user"}，实际：` +
        JSON.stringify(roles),
    );

    // ---- export 分支同样要能正常工作 ----
    const exported = await request(`/sessions/${sessionId}/export`);
    assert.equal(exported.status, 200, JSON.stringify(exported.result));
    assert.equal(
      exported.result.messages.length,
      messages.length,
      "export 分支应返回与 GET 相同数量的消息",
    );

    // ---- sessions.updatedAt 必须照常推进 ----
    const afterUpdatedAt = (
      db.prepare("SELECT updatedAt FROM sessions WHERE id=?").get(sessionId) as any
    ).updatedAt;
    assert.ok(
      afterUpdatedAt > beforeUpdatedAt,
      `[${runtime}] 运行结束后 sessions.updatedAt 必须推进（before=${beforeUpdatedAt}, after=${afterUpdatedAt}），` +
        "否则前端「今天/更早」分组会把刚聊完的会话分到更早",
    );
  });
}

// ============================================================
// 场景 5（Task 15b 新增，P0-2）：demo provider 在 harness 下必须能完整对话——
// 新工作空间的种子 Agent（server/seed.ts 的"落地页诊断助手"）默认就是
// providerId==="demo"，切换后新用户第一次进来就得能用。用 /bootstrap 自带的
// 种子 Agent（真正体现新用户第一次打开产品会看到的东西），走完整的
// 先加载技能、再调用示例指标工具、最终给出说明这三步，同时顺带覆盖 P0-1
// （跑完重新打开）。legacy 侧同样跑一遍作为对照——demo 模式在两套运行时下都应该
// 可用，这不是只属于 harness 的新能力。
// ============================================================
for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] demo 模式（种子 Agent）可以完整对话：加载技能→调用示例指标工具→给出说明（P0-2）`, async () => {
    setRuntime(runtime);
    const boot = await request("/bootstrap");
    assert.equal(boot.status, 200, JSON.stringify(boot.result));
    const demoAgent = boot.result.resources.find(
      (r: any) => r.kind === "agent" && r.data.providerId === "demo",
    );
    assert.ok(demoAgent, "种子工作空间应当有一个 providerId=demo 的 Agent");

    const s = await request("/sessions", "POST", { agentId: demoAgent.id });
    assert.equal(s.status, 201, JSON.stringify(s.result));
    const sessionId = s.result.id;

    const started = await request(`/sessions/${sessionId}/runs`, "POST", {
      input: "帮我看看转化率为什么下降了",
    });
    assert.equal(started.status, 201, JSON.stringify(started.result));
    const runId = started.result.runId;

    const finalRow = await waitRun(runId);
    assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));

    const types = eventTypes(runId);
    assert.ok(
      types.includes("skill_loaded"),
      `[${runtime}] demo 模式应先加载绑定的技能：` + types.join(","),
    );

    const reopened = await request(`/sessions/${sessionId}`);
    assert.equal(reopened.status, 200, JSON.stringify(reopened.result));
    const finalText = reopened.result.messages
      .filter((m: any) => m.role === "assistant")
      .map((m: any) => m.content)
      .join("\n");
    assert.match(
      finalText,
      /演示模式/,
      `[${runtime}] demo 模式的最终回复应说明这是演示模式：` + finalText,
    );
  });
}

// ============================================================
// 场景 6（Task 15b 新增，修复 P0-2 过程中发现的新差异）：自定义内置工具
// （kind:"tool", toolIds 绑定，非 MCP）在一个普通实时 Agent 下能被正确编译并
// 调用——不只是 demo 模式的问题，见上面 builtinToolFixture 的注释与任务报告。
// 顺带验证 P1-1：tool_finished 事件与 actions.name 都应是人类可读标签
// （这个工具资源自己的 name），不是内部原始工具名 "tool_<12位id后缀>"。
// ============================================================
for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 自定义内置工具（kind:"tool"，toolIds 绑定，非 MCP）在实时 Agent 下能被正确编译并调用`, async () => {
    setRuntime(runtime);
    const calc = addResource(ctx, "tool", "parity calculator " + id("run"), {
      description: "加减乘除计算",
      type: "builtin",
      builtin: "calculator",
      url: "",
      method: "POST",
      schema: {
        type: "object",
        properties: {
          operation: { type: "string" },
          a: { type: "number" },
          b: { type: "number" },
        },
        required: ["operation", "a", "b"],
        additionalProperties: false,
      },
      headers: {},
      approval: false,
      enabled: true,
    });
    const provider = await makeProvider(builtinToolFixtureBase + "/v1");
    const agent = makeAgent(provider.id, { toolIds: [calc.id] });
    const s = await request("/sessions", "POST", { agentId: agent.id });
    assert.equal(s.status, 201, JSON.stringify(s.result));
    const sessionId = s.result.id;

    const started = await request(`/sessions/${sessionId}/runs`, "POST", {
      input: "帮我算 2+3",
    });
    assert.equal(started.status, 201, JSON.stringify(started.result));
    const runId = started.result.runId;

    const finalRow = await waitRun(runId);
    assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));
    assert.equal(finalRow.toolCalls, 1, JSON.stringify(finalRow));

    const toolFinished = (
      db
        .prepare("SELECT data FROM events WHERE runId=? AND type='tool_finished'")
        .all(runId) as any[]
    ).map((e) => JSON.parse(e.data));
    assert.equal(toolFinished.length, 1, JSON.stringify(toolFinished));
    assert.notEqual(toolFinished[0].isError, true, JSON.stringify(toolFinished[0]));
    assert.match(
      JSON.stringify(toolFinished[0].result),
      /result\\?"\s*:\s*5/,
      `[${runtime}] 计算器应正确算出 2+3=5：` + JSON.stringify(toolFinished[0]),
    );
    assert.equal(
      toolFinished[0].name,
      calc.name,
      `[${runtime}] tool_finished.name 应为人类可读标签（这个工具资源的 name），不是内部工具名：` +
        JSON.stringify(toolFinished[0]),
    );
  });
}
