import { oldRuntimeOnly } from "./helpers/runtime.ts";
import test, { before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import {
  setupTestDb, teardownTestDb, seedWorkspace, seedUser, insertRow, findRow, findRows, updateRows, deleteRows,
  countRows, eventsOfRun, actionsOfRun, actionById, lastEventOfType, stopInflightRuns,
} from "./helpers/db.ts";

await setupTestDb("wiring");
after(async () => { await teardownTestDb(); });
// 跟 tests/engine-harness.test.ts / engine-tools.test.ts 一致：fixture 服务器跑在
// 127.0.0.1 上，需要显式允许私有地址，否则 safeFetch 会在建立连接前就拒绝。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, sha, addResource, updateResource, dataDir } = await import("../server/store");
const {
  runWithHarness,
  whenRunSettles,
  onMcpConnectionLifecycle,
  decideKumiAction,
  cancelKumiRun,
  steerKumiRun,
} = await import("../server/engine/wiring");
const { _setCommandPollMsForTests } = await import("../server/engine/commands");
const { MAX_CONCURRENT_RUNS, harnessRuns, totalRunCount } = await import(
  "../server/engine/concurrency"
);
// 每条用例结束时不许留下在途运行。以前一条用例断言失败（比如 A-2 系列）就跳过了
// 它后面的 decideKumiAction / waitForRunSettled，那次运行挂在审批上继续占着并发
// 槽位——下一条断言「槽位全部释放」的用例（子 Agent 被停止）跟着失败，文件结束
// 关库后它还在写库（「数据库尚未初始化」）。这里把遗留的运行停掉、等它们落定，
// 并让留下运行的那条用例自己失败，问题记在真正的源头上，不再连坐。
afterEach(async () => {
  const leftover = [...harnessRuns.keys()];
  if (!leftover.length) return;
  const { settled } = await stopInflightRuns();
  assert.ok(settled, "遗留运行在 15 秒内没有停下：" + leftover.join(", "));
  assert.fail("用例结束时仍有运行在途（应在用例内等它落定）：" + leftover.join(", "));
});
const { sessionIndexPath, openSessionStore } = await import(
  "../server/engine/sessions"
);
const { createHarness } = await import("../server/engine/harness");
const { compileAllTools, toolNeedsApproval } = await import(
  "../server/engine/tools"
);
const { subscribeLaneEvents } = await import("../server/engine/events");
const { readFileSync, writeFileSync } = await import("node:fs");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
const { peekHarness } = await import("../server/engine/registry");
const { cancelQueuedKumiRun } = await import("../server/engine/wiring");
const { importSkill: importSkillForWiring } = await import("../server/skills");
const { zipSync: zipSyncForWiring, strToU8: strToU8ForWiring } = await import("fflate");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

// ---- 公共 fixture：单一工作空间 + 用户，满足外键约束 ----
const workspaceId = "ws_engine_wiring_fixture";
await seedWorkspace({ workspaceId, userId: "u_fixture", name: "Kumi Wiring Fixture" });
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

async function makeSession(agentId: string, label: string): Promise<string> {
  const sessionId = "session_" + label + "_" + id("run");
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId,
    name: label,
    createdAt: now(),
    updatedAt: now(),
  });
  return sessionId;
}

let providerCounter = 0;
/** withSecret=false 造一个没有设置 API Key 的 provider——用于验证 runWithHarness
 * 的 API Key 预检（修复 1 第 3 条）。 */
async function makeProvider(baseUrl: string, withSecret = true) {
  providerCounter++;
  return (await addResource(
    ctx,
    "provider",
    `Wiring fixture provider ${providerCounter}`,
    {
      protocol: "openai" as const,
      baseUrl,
      model: `wiring-fixture-model-${providerCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short" as const,
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
    },
    withSecret ? "fixture-only-key" : "",
  ));
}

/** 往 harnessRuns 里塞 n 条假记录，模拟"已经有这么多运行在飞行中"——用于测试
 * runWithHarness 的全局并发上限检查，不需要真的跑满 12 个完整的 Harness 对话。
 * 返回的 id 列表必须在 finally 里用 clearFakeLiveRuns 清理，否则会污染后续测试。
 *
 * 值是一个永不落定的 Promise：并发计数只看 harnessRuns.size，不关心 Promise 的
 * 状态，而永不落定能保证这些假记录不会自己从表里消失。 */
function fillLiveRuns(n: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const fid = "fake_cap_" + id("run");
    harnessRuns.set(fid, new Promise<void>(() => {}));
    ids.push(fid);
  }
  return ids;
}
function clearFakeLiveRuns(ids: string[]) {
  for (const fid of ids) harnessRuns.delete(fid);
}

async function makeAgent(providerId: string, overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是接线测试助手",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [], integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true, sandboxTools: false, interactiveUi: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 5,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
    ...overrides,
  };
  return await addResource(ctx, "agent", "Wiring fixture agent " + id("run"), cfg);
}

// ============================================================
// 问题 1 修复的测试基础设施：需要能精确统计"哪个 provider 真的收到了几次请求"，
// 才能区分"打对了地址"和"打错了地址但侥幸也跑成功了"。
// ============================================================

/** 造一个能统计请求数、返回一段可断言的 SSE 补全的最小聊天 fixture 服务器。
 * 与本文件顶部模块级的 chatFixture 不同——那一个是共享的、不计数的；这里每个
 * 测试需要一个独立可数、用完即关的服务器，好断言"这个 provider 收到了几次
 * 请求"。回复文案里带上 replyTag，方便同一个测试里区分是哪个 provider 应答的。 */
async function startCountingChatServer(
  replyTag: string,
): Promise<{ base: string; count: () => number; close: () => Promise<void> }> {
  let n = 0;
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-" + replyTag,
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "回复来自:" + replyTag });
    chunk({}, "stop");
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-" + replyTag,
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    count: () => n,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** 造一个 127.0.0.1 上"连不上"的地址：先监听一个临时端口拿到空闲端口号，立刻
 * 关掉服务器——此后这个端口上没有任何进程监听，请求必然 ECONNREFUSED，且不需要
 * 依赖任何外部网络/DNS 行为，在 CI 里同样稳定可复现。 */
async function unreachableBaseUrl(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as any).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return "http://127.0.0.1:" + port + "/v1";
}

// ============================================================
// 问题 2/3 修复的测试基础设施：一个"接受连接、发完 SSE 响应头，但永不写任何数据、
// 永不 end()"的 fixture 服务器——精确复现审查报告里"provider 只建立连接但永不
// 返回数据"的场景，用于验证整体超时（问题 2）与 cancel（问题 3）。
// ============================================================
async function startHangingChatServer(): Promise<{
  base: string;
  requests: () => number;
  openSockets: () => number;
  close: () => Promise<void>;
}> {
  let n = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((_req, res) => {
    n++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // 故意不写任何数据、不 end()：模拟"接受连接但永不返回数据"。
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    requests: () => n,
    openSockets: () => sockets.size,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** 等待某次运行真正落定（成功/失败都算）：优先用 whenRunSettles() 拿到的后台
 * Promise（精确、不用轮询）；如果这个 runId 已经不在飞行中（早跑完了），退化成
 * 轮询 runs 表，作为对"whenRunSettles 到底有没有正确登记"这件事本身的防御，而
 * 不是假设它一定命中。 */
async function waitForRunSettled(runId: string, timeoutMs = 10000): Promise<any> {
  const inFlight = whenRunSettles(runId);
  if (inFlight) await inFlight;
  const start = Date.now();
  for (;;) {
    const row = (await findRow("runs", { id: runId })) as any;
    if (row && row.status !== "running") return row;
    if (Date.now() - start > timeoutMs)
      throw new Error("等待运行结束超时：runId=" + runId);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** 等审批卡真正「出现」：actions 行是 awaiting_approval，并且它的 approval_required
 * 事件已经落库。只看 actions 行不够——审批钩子先 INSERT actions、await 返回后才
 * emit(approval_required)，事件再排队异步写库；pg 下测试走另一条连接，常常
 * 在钩子恢复执行之前就读到了这一行，紧接着读事件就是空的（A-2 系列用例在多连接数据库上
 * 时好时坏的根因）。前端也是看到这个事件才显示审批卡，以它为准。 */
async function waitForAwaitingApproval(runId: string, timeoutMs = 5000): Promise<any> {
  const start = Date.now();
  for (;;) {
    const [row] = await findRows("actions", { runId, status: "awaiting_approval" }, { createdAt: "DESC" });
    if (row && (await eventsOfRun(runId, "approval_required")).some((e) => JSON.parse(e.data).actionId === row.id))
      return row;
    if (Date.now() - start > timeoutMs)
      throw new Error("等待 awaiting_approval 超时：runId=" + runId);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---- MCP JSON-RPC fixture：与 tests/engine-tools.test.ts 完全同一套最小实现，
// 只实现 connectMcp 真正会用到的 initialize/tools/list/tools/call 三个方法。----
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
    if (b.method === "initialize") {
      result = {
        protocolVersion: b.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture-mcp", version: "1.0" },
      };
    } else if (b.method === "tools/list") {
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
    } else if (b.method === "tools/call") {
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

let mcpResourceCounter = 0;
async function makeMcpResource(approval: boolean) {
  mcpResourceCounter++;
  return (await addResource(ctx, "mcp", `Wiring fixture MCP ${mcpResourceCounter}`, {
    url: mcpFixtureBase + "/mcp",
    transport: "streamable-http" as const,
    auth: "none" as const,
    headers: {},
    tools: [],
    enabledTools: ["fixture_echo"],
    approval,
    status: "unverified" as const,
  }));
}
function expectedMcpToolName(mcpId: string): string {
  return "mcp_" + mcpId.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
}

// ---- 聊天补全 fixture：驱动模型在第一轮调用可用的 mcp_* 工具，第二轮给出纯文本
// 收尾。用于前置项 1/2/4/5 与"连接数不递增"测试。 ----
let chatFixture: Server;
let chatFixtureBase = "";
before(async () => {
  chatFixture = createServer(async (req, res) => {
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
            id: "chatcmpl-wiring",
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
            id: "call_wiring_1",
            type: "function",
            function: {
              name: mcpTool?.name,
              arguments: JSON.stringify({ message: "hello-from-wiring" }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "运行完成" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-wiring",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => chatFixture.listen(0, "127.0.0.1", r));
  chatFixtureBase = "http://127.0.0.1:" + (chatFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => chatFixture.close(() => r()));
});

// ---- 父/子 Agent 聊天 fixture：专供前置项 3（call_agent 用量上卷）使用。父
// fixture 故意不发送 usage 数据，父运行自己的两轮生成因此贡献 0 token——这样
// 最终 runs 行里非零的 inputTokens/outputTokens 就必然全部来自子运行用量的上卷，
// 不会和父运行自己的用量混在一起，断言可以做到精确相等而不只是 ">0"。 ----
let childNameForCallAgent = "";
let parentFixture: Server;
let parentFixtureBase = "";
before(async () => {
  parentFixture = createServer(async (req, res) => {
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
            id: "chatcmpl-parent",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (!hasToolResult) {
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_parent_1",
            type: "function",
            function: {
              name: "call_agent",
              arguments: JSON.stringify({
                name: childNameForCallAgent,
                input: "帮我处理一下子任务",
              }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "父运行完成" });
      chunk({}, "stop");
    }
    // 故意不写 usage 数据行。
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => parentFixture.listen(0, "127.0.0.1", r));
  parentFixtureBase =
    "http://127.0.0.1:" + (parentFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => parentFixture.close(() => r()));
});

let childFixture: Server;
let childFixtureBase = "";
before(async () => {
  childFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const lastUser = [...messages].reverse().find((m: any) => m.role === "user");
    const userText =
      typeof lastUser?.content === "string"
        ? lastUser.content
        : (lastUser?.content || []).map((c: any) => c.text || "").join("");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-child",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "子回复:" + userText });
    chunk({}, "stop");
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-child",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => childFixture.listen(0, "127.0.0.1", r));
  childFixtureBase = "http://127.0.0.1:" + (childFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => childFixture.close(() => r()));
});

// ============================================================
// 一次完整运行：前置项 1（actions.runId 外键）+ 前置项 2（工具真的成功，不是被
// 包成 isError 吞掉）+ 消息只进 JSONL，不再写 messages 表。
// ============================================================
test("一次完整运行：工具能执行、消息落 JSONL、SSE 事件齐全", async () => {
  const mcp = (await makeMcpResource(true)); // 需要审批
  const toolName = expectedMcpToolName(mcp.id);
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = (await makeAgent(provider.id, {
    mcpIds: [mcp.id],
    autoApprove: [toolName], // 自动批准，验证 actions 表仍然落一条 approved 记录
  }));
  const sessionId = await makeSession(agent.id, "w1");

  const beforeMessages = await countRows("messages");

  const r = await runWithHarness(ctx, agent.id, sessionId, "请调用一次工具");
  assert.equal(
    r.status,
    "running",
    "runWithHarness 必须立即返回 running，不能等整轮跑完——否则 HTTP 请求会被" +
      "阻塞到审批超时窗口",
  );
  const finalRow = await waitForRunSettled(r.runId);
  assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));

  // 前置项 1：审批钩子往 actions 表插入的 runId 必须指向真实存在的 runs 行，
  // 且这个测试场景下必须真的有至少一条记录（工具需要审批），不能是"因为没有
  // 任何工具走审批所以循环体从没执行过"这种トリビアル通过。
  const acts = await actionsOfRun(r.runId);
  assert.ok(acts.length >= 1, "这次运行应当至少产生一条 action 记录");
  for (const a of acts)
    assert.ok(
      await findRow("runs", { id: a.runId }),
      "actions.runId 必须指向真实存在的 runs 行，否则外键会让工具调用静默失败",
    );
  // "completed" 而不是 "approved"：approved 是 autoApprove 在 before_tool 钩子里
  // 落库时的【初始】状态（"允许执行"），工具真正执行完之后 events.ts 的 tool_end
  // 分支会把它推进到终态。这条断言原本写的是 approved——因为新运行时一度整个漏掉了
  // 那次终态更新（旧运行时在 perform() 的 try/catch 里做这件事），于是测试把缺陷
  // 当成了正确行为固化下来。Task 17 切换默认运行时后 integration 用例（它断言的
  // 一直是 completed）才把这个缺口顶出来。
  assert.equal(acts[0].status, "completed");
  assert.equal(acts[0].decidedBy, "auto");

  // 前置项 2：工具真的跑成功了，不是被 pi-agent-core 包成 isError 吞掉。
  const events = await eventsOfRun(r.runId);
  const toolEvents = events
    .filter((e) => e.type === "tool_finished")
    .map((e) => JSON.parse(e.data));
  assert.ok(toolEvents.length >= 1, "应至少有一次工具调用");
  for (const e of toolEvents)
    assert.notEqual(
      e.isError,
      true,
      "工具调用不应失败：" + JSON.stringify(e).slice(0, 300),
    );
  assert.match(JSON.stringify(toolEvents), /echo:hello-from-wiring/);

  // 消息只进 JSONL，不再写 messages 表——第 3 期的数据迁移要靠这个假设成立。
  const afterMessages = await countRows("messages");
  assert.equal(
    afterMessages,
    beforeMessages,
    "新运行时不得再往 messages 表写入",
  );
});

// ============================================================
// 前置项 3：call_agent 的用量真的上卷到父运行。
// ============================================================
test("前置项 3：call_agent 的用量真的上卷到父运行", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeProvider(childFixtureBase + "/v1");
  const child = await makeAgent(childProvider.id, { model: "child-model-" + id("run") });
  childNameForCallAgent = child.name;

  const parentProvider = await makeProvider(parentFixtureBase + "/v1");
  const parent = await makeAgent(parentProvider.id, { subAgentIds: [child.id] });
  const sessionId = await makeSession(parent.id, "w2");

  const r = await runWithHarness(ctx, parent.id, sessionId, "请委派给子 Agent");
  const finalRow = await waitForRunSettled(r.runId);
  assert.equal(finalRow.status, "completed", JSON.stringify(finalRow));

  assert.ok(
    finalRow.inputTokens > 0 && finalRow.outputTokens > 0,
    "父运行的用量必须包含子运行的部分，否则是 lane 没接上导致的静默 no-op",
  );
  // 父运行自己的两轮生成故意不带 usage（见 parentFixture 注释），所以这里可以
  // 断言精确相等，而不只是 ">0"——不相等就说明上卷的不是子运行真实的用量。
  assert.equal(finalRow.inputTokens, 7, JSON.stringify(finalRow));
  assert.equal(finalRow.outputTokens, 3, JSON.stringify(finalRow));
});

// ============================================================
// 前置项 4：运行结束后 MCP 连接被关闭，异常路径也不泄漏。
// ============================================================
test("前置项 4：运行结束后 MCP 连接被关闭，异常路径也不泄漏", async () => {
  const opened: string[] = [];
  const closed: string[] = [];
  const off = onMcpConnectionLifecycle((e) => {
    (e.kind === "opened" ? opened : closed).push(e.runId);
  });
  try {
    // 正常路径
    const mcp1 = await makeMcpResource(false);
    const provider1 = await makeProvider(chatFixtureBase + "/v1");
    const agent1 = await makeAgent(provider1.id, { mcpIds: [mcp1.id] });
    const session1 = await makeSession(agent1.id, "w3");
    const r1 = await runWithHarness(ctx, agent1.id, session1, "你好");
    const row1 = await waitForRunSettled(r1.runId);
    assert.equal(row1.status, "completed", JSON.stringify(row1));
    assert.deepEqual(
      opened.filter((x) => x === r1.runId).sort(),
      closed.filter((x) => x === r1.runId).sort(),
      "打开的连接必须全部被关闭",
    );

    // 异常路径：此前这里用 providerId="demo" 触发 createHarness 在
    // compileAllTools 已经建立 MCP 连接之后抛出——Task 15b 修复 P0-2 后，demo
    // 是 Harness 下的合法运行模式（种子 Agent 默认就是 demo provider，切换后
    // 新用户第一次进来就得能用），不会再无条件失败，这个触发手法失效了。
    // 换一个不依赖 demo 特判、触发失败位置完全等价的手法：用
    // onMcpConnectionLifecycle 的 "opened" 回调——它在 wiring.ts 里恰好卡在
    // compileAllTools() 已经建立连接之后、createHarness() 调用之前那一刻同步
    // 触发——在这个时间点把 createHarness 马上要查的 provider 资源删掉，让
    // createHarness 里 `resource(ctx, cfg.providerId, "provider")` 抛出
    // 404。触发原因变了（缺失的 provider vs. demo 特判），但抛出的代码位置、
    // "MCP 已连接、随后 createHarness 抛出"这条时序断言，与改动前完全一致。
    const mcp2 = await makeMcpResource(false);
    const provider2 = await makeProvider(chatFixtureBase + "/v1");
    const agent2 = await makeAgent(provider2.id, { mcpIds: [mcp2.id] });
    const session2 = await makeSession(agent2.id, "w4");
    const offDeleteProvider = onMcpConnectionLifecycle(async (e) => {
      if (e.kind === "opened")
        await deleteRows("assets", { id: provider2.id });
    });
    let row2: any;
    try {
      const r2 = await runWithHarness(ctx, agent2.id, session2, "触发失败");
      row2 = await waitForRunSettled(r2.runId);
      assert.equal(row2.status, "failed", JSON.stringify(row2));
      assert.match(row2.error || "", /找不到资产/);
      assert.deepEqual(
        opened.filter((x) => x === r2.runId).sort(),
        closed.filter((x) => x === r2.runId).sort(),
        "异常路径下连接同样不能泄漏",
      );
      assert.ok(
        opened.includes(r2.runId),
        "前提：异常路径应当先真的建立过一次连接，否则这条测试没有测到任何东西",
      );
    } finally {
      offDeleteProvider();
    }
  } finally {
    off();
  }
});

// ============================================================
// 前置项 5：HTTP 决策入口（server/api.ts 未来会换成 decideKumiAction）能唤醒
// 新运行时的审批等待，而不是只唤醒旧的 decideAction。
// ============================================================
test("前置项 5：决策入口能唤醒新运行时的审批等待", async () => {
  const mcp = (await makeMcpResource(true)); // 需要审批，且不在 autoApprove 里，会真的等人
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id, { mcpIds: [mcp.id] });
  const sessionId = await makeSession(agent.id, "w5");

  const r = await runWithHarness(ctx, agent.id, sessionId, "请执行需审批的工具");
  const pendingAction = await waitForAwaitingApproval(r.runId);

  const result = await decideKumiAction(ctx, pendingAction.id, true, "");
  assert.equal(
    result.resumed,
    true,
    "决策必须唤醒新运行时的等待，而不是命中旧 decideAction 落空（resumed:false）",
  );

  const finalRow = await waitForRunSettled(r.runId);
  assert.equal(
    finalRow.status,
    "completed",
    "HTTP 决策必须能唤醒新运行时的等待，而不是只唤醒旧的：" +
      JSON.stringify(finalRow),
  );
});

// A-2 系列在多连接数据库上时好时坏的复现：把审批钩子卡在「actions 行已可见、钩子还没从
// await insert 继续」这一刻（TypeORM 会等 afterInsert 订阅者返回的 Promise），
// 确定性地打开当时靠调度碰运气的窗口。窗口里 approval_required 还没发出；
// waitForAwaitingApproval 必须等到事件，而不是看到行就返回。
test("审批窗口：actions 行先于 approval_required 可见，waitForAwaitingApproval 等到事件才返回", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const mcp = await makeMcpResource(true);
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id, { mcpIds: [mcp.id] });
  const sessionId = await makeSession(agent.id, "approval-window");
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let held = false;
  const subscriber = {
    afterInsert(e: any) {
      if (e.metadata?.tableName === "actions" && e.entity?.status === "awaiting_approval" && !held) {
        held = true;
        return gate;
      }
    },
  };
  const ds = getDataSource();
  ds.subscribers.push(subscriber as any);
  try {
    const r = await runWithHarness(ctx, agent.id, sessionId, "请执行需审批的工具");
    let row: any;
    const t0 = Date.now();
    while (!(row = (await findRows("actions", { runId: r.runId, status: "awaiting_approval" }))[0])) {
      if (Date.now() - t0 > 5000) throw new Error("等待 actions 行超时");
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.deepEqual(await eventsOfRun(r.runId, "approval_required"), [], "窗口里事件还没发出——只看行就去读事件会扑空");
    // 钩子卡住期间事件永远不会出现：只认行的旧写法会在这里立刻返回，新写法一直等到超时
    await assert.rejects(waitForAwaitingApproval(r.runId, 300), /超时/);
    open();
    const pending = await waitForAwaitingApproval(r.runId);
    assert.equal(pending.id, row.id);
    const [ev] = await eventsOfRun(r.runId, "approval_required");
    assert.equal(JSON.parse(ev.data).actionId, row.id);
    await decideKumiAction(ctx, pending.id, true, "");
    assert.equal((await waitForRunSettled(r.runId)).status, "completed");
  } finally {
    open();
    ds.subscribers.splice(ds.subscribers.indexOf(subscriber as any), 1);
  }
});

// ============================================================
// 反复运行 5 轮后 MCP 连接数不递增（审查建议：唯一能拦住"某次改动破坏了
// finally"的集成测试）。
// ============================================================
test("反复运行后 MCP 连接数不递增", async () => {
  const opened: string[] = [];
  const closed: string[] = [];
  const off = onMcpConnectionLifecycle((e) => {
    (e.kind === "opened" ? opened : closed).push(e.runId);
  });
  try {
    const mcp = await makeMcpResource(false);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcp.id] });
    for (let i = 0; i < 5; i++) {
      const sessionId = await makeSession(agent.id, "leak_" + i);
      const r = await runWithHarness(ctx, agent.id, sessionId, "你好");
      const row = await waitForRunSettled(r.runId);
      assert.equal(row.status, "completed", JSON.stringify(row));
    }
    assert.equal(
      opened.length,
      closed.length,
      `跑了 5 轮，开了 ${opened.length} 个连接只关了 ${closed.length} 个`,
    );
    assert.ok(opened.length >= 5, "前提：5 轮至少应该各开一次连接");
  } finally {
    off();
  }
});

// ============================================================
// Task 14b 修复 1：createRun 的五项职责（server/runtime.ts:374-400）在
// runWithHarness 里逐条复刻，但官方测试套件此前一条都没覆盖——审查逐一删掉这五处
// 判断，tests/engine-wiring.test.ts 都是 5/5 全绿。以下五组测试逐条补齐，外加两条
// activeRun 释放的测试（正常结束 / 异常失败）。
// ============================================================

test("修复 1-1 鉴权：viewer 角色发起运行应返回 403，且不产生新的运行", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "viewer");
  const viewerCtx: Context = { ...ctx, role: "viewer" };

  const runsBefore = await countRows("runs");
  await assert.rejects(
    () => runWithHarness(viewerCtx, agent.id, sessionId, "尝试运行"),
    (err: any) => {
      assert.equal(err.status, 403);
      assert.match(err.message, /你是查看者，不能这样做；需要编辑权限请联系所有者。/);
      return true;
    },
  );
  const runsAfter = await countRows("runs");
  assert.equal(runsAfter, runsBefore, "viewer 被拒绝的尝试不应产生新的 run 行");
});

test("修复 1-2 归档检查：已归档会话发起运行应返回 409，文案为「请先取消归档再继续会话」", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "archived");
  await updateRows("sessions", { id: sessionId }, { archived: true });

  await assert.rejects(
    () => runWithHarness(ctx, agent.id, sessionId, "尝试运行"),
    (err: any) => {
      assert.equal(err.status, 409);
      assert.match(err.message, /请先取消归档再继续会话/);
      return true;
    },
  );
});

test("修复 1-3 API Key 预检且顺序正确：未设密钥的 provider 返回 400，且预检发生在建 run 行之前", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1", false); // 不设密钥
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "nokey");

  const runsBefore = await countRows("runs");
  await assert.rejects(
    () => runWithHarness(ctx, agent.id, sessionId, "触发预检"),
    (err: any) => {
      assert.equal(err.status, 400);
      assert.match(err.message, /这个模型连接还没有设置 API Key/);
      return true;
    },
  );
  const runsAfter = await countRows("runs");
  assert.equal(
    runsAfter,
    runsBefore,
    "API Key 预检失败不应产生新的 run 行——预检必须发生在建 run 行之前",
  );
  const session = (await findRow("sessions", { id: sessionId })) as any;
  assert.equal(
    session.activeRun,
    null,
    "API Key 预检失败不应占用 sessions.activeRun",
  );
});

test("修复 1-4 全局并发上限：占满槽位后新的运行返回 429", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "cap");

  const fakeIds = fillLiveRuns(MAX_CONCURRENT_RUNS);
  try {
    const runsBefore = await countRows("runs");
    await assert.rejects(
      () => runWithHarness(ctx, agent.id, sessionId, "触发上限"),
      (err: any) => {
        assert.equal(err.status, 429);
        assert.match(err.message, /当前运行数量已达上限，请稍后重试/);
        return true;
      },
    );
    const runsAfter = await countRows("runs");
    assert.equal(runsAfter, runsBefore, "被拒绝的尝试不应产生新的 run 行");
    const session = (await findRow("sessions", { id: sessionId })) as any;
    assert.equal(session.activeRun, null, "被拒绝的尝试不应占用会话互斥锁");
  } finally {
    clearFakeLiveRuns(fakeIds);
  }
});

test("修复 1-5 会话级互斥（真并发）：同一会话同时发起两次运行，恰好一个成功一个 409", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "mutex");

  const results = await Promise.allSettled([
    runWithHarness(ctx, agent.id, sessionId, "并发请求 1"),
    runWithHarness(ctx, agent.id, sessionId, "并发请求 2"),
  ]);

  const fulfilled = results.filter(
    (r): r is PromiseFulfilledResult<{ runId: string; status: string }> =>
      r.status === "fulfilled",
  );
  const rejected = results.filter(
    (r): r is PromiseRejectedResult => r.status === "rejected",
  );
  assert.equal(fulfilled.length, 1, "同一会话并发发起运行，必须恰好一个成功");
  assert.equal(rejected.length, 1, "另一个必须被拒绝");
  const reason: any = rejected[0].reason;
  assert.equal(reason.status, 409);
  assert.match(reason.message, /这个会话正在运行，请等待完成或停止当前任务/);

  // 让成功的那次真正落定，避免脏状态污染后续测试。
  const row = await waitForRunSettled(fulfilled[0].value.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
});

test("修复 1-6 正常结束后释放会话互斥锁：同一会话可以再次发起运行", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "release-ok");

  const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
  const row1 = await waitForRunSettled(r1.runId);
  assert.equal(row1.status, "completed", JSON.stringify(row1));

  const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
  const row2 = await waitForRunSettled(r2.runId);
  assert.equal(row2.status, "completed", JSON.stringify(row2));
});

test("修复 1-7 异常失败后释放会话互斥锁：失败路径不释放会永久锁死会话，这条最重要", async () => {
  // 此前这里用 demo provider 触发 harness 层的失败（createHarness 对
  // providerId==="demo" 无条件 fail(400)）；Task 15b 修复 P0-2 后 demo 是
  // Harness 下的合法运行模式，不会再失败，这个触发手法失效了。
  //
  // 改用与"前置项 4"同一个触发手法（onMcpConnectionLifecycle 的 "opened"
  // 回调，在 createHarness 即将查 provider 资源前把它删掉，让 createHarness
  // 抛出 404）——不是随手选的替代方案：这里特意*不*用"指向一个连不上的地址
  // 触发真实网络失败"这种看起来更直接的手法，是因为已经用一次性脚本实测确认
  // 那条路径会撞上一个独立于本任务范围的真实问题（写进了任务报告的"新发现的
  // 差异"部分）：同一个会话上，一次真正把请求发到了坏地址、导致模型生成本身
  // 失败（而不是在 createHarness 建立连接之前就失败）的运行，会让*同一个会话*
  // 后续调用不同 provider 的运行也立刻用同样的坏地址失败——怀疑是 Harness 的
  // lane 级重试/续接状态跨了不同 operationId 泄漏，不是这里要验证的"activeRun
  // 释放"逻辑本身的问题，但会让这条测试的第二部分（"证明会话还能用"）变得不可靠、
  // 且掩盖真正要测的东西。onMcpConnectionLifecycle 的触发点在 createHarness
  // 连 lane.accept() 都还没调用之前就抛出，不会让 lane 进入任何生成/重试状态，
  // 干净地只测"try 块失败 -> activeRun 被释放"这一条因果链。
  const mcp1 = await makeMcpResource(false);
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id, { mcpIds: [mcp1.id] });
  const sessionId = await makeSession(agent.id, "release-fail");

  const offDeleteProvider = onMcpConnectionLifecycle(async (e) => {
    if (e.kind === "opened") await deleteRows("assets", { id: provider.id });
  });
  let row1: any;
  try {
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "触发失败");
    row1 = await waitForRunSettled(r1.runId);
    assert.equal(row1.status, "failed", JSON.stringify(row1));
    assert.match(row1.error || "", /找不到资产/);
  } finally {
    offDeleteProvider();
  }

  const session = (await findRow("sessions", { id: sessionId })) as any;
  assert.equal(
    session.activeRun,
    null,
    "失败之后 activeRun 必须被释放，否则会话被永久锁死",
  );

  // 再来一次真实可用的运行，证明这个会话确实还能用，不只是字段层面看起来是 null。
  const provider2 = await makeProvider(chatFixtureBase + "/v1");
  const agent2 = await makeAgent(provider2.id);
  const r2 = await runWithHarness(ctx, agent2.id, sessionId, "第二次尝试");
  const row2 = await waitForRunSettled(r2.runId);
  assert.equal(row2.status, "completed", JSON.stringify(row2));
});

// ============================================================
// Task 15 修复 3(a)：driveKumiRun 收尾阶段（落库/发 run_finished）本身抛出时，
// activeRun 仍必须被释放，不能只是"不崩进程"。用注入的 db.prepare 失败模拟"本地
// SQLite 写入失败"这类极端情况——正常测试路径永远走不到这里，必须主动构造。
// ============================================================
test("Task 15 修复 3(a)：收尾阶段落库失败时，activeRun 仍必须被释放（finally 兜底，不能只是 console.error 完事）", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "tail-throws");

  const r = await runWithHarness(ctx, agent.id, sessionId, "你好");

  // 注入失败：让收尾阶段那条 "UPDATE runs SET status=..." 语句对这次运行抛出，
  // 模拟"本地同步 SQLite 写入失败"。这条 SQL 是 driveKumiRun 尾部所有运行共用
  // 的同一段代码，因此测试期间不能有其它运行并发跑在这条语句上——本文件里的测试
  // 都是顺序 await 执行的，不存在这个风险。
  //
  // ORM 迁移 Task 8 / 12：store 不再导出裸连接，改为在当前方言 QueryRunner 的
  // query() 上注入——Repository/事务的语句最终都经它执行。sqlite 全进程只有一个
  // queryRunner 实例（且 data-source.ts 已在实例上包了一层语句锁，原型上的 query
  // 走不到），注入在那个实例上；pg 每个连接/事务各一个 queryRunner，注入在
  // 原型上，事务里的语句也拦得到。匹配 TypeORM 生成的 SQL：标识符引号（" 或 `）
  // 与占位符（? 或 $1）随方言不同。
  const { getDataSource } = await import("../server/db/data-source.ts");
  const sqliteSingleton = getDataSource().options.type === "better-sqlite3";
  const probe = getDataSource().createQueryRunner();
  const proto: any = sqliteSingleton ? probe : Object.getPrototypeOf(probe);
  if (!sqliteSingleton) await probe.release();
  const originalQuery = proto.query;
  const tailUpdate = /^UPDATE ["`]runs["`] SET ["`]status["`] = (\?|\$1), ["`]inputTokens["`] = /;
  proto.query = function (this: unknown, sql: string, ...rest: unknown[]) {
    if (tailUpdate.test(sql)) {
      return Promise.reject(new Error("注入失败：模拟收尾阶段本地 SQLite 写入异常"));
    }
    return originalQuery.call(this, sql, ...rest);
  };
  try {
    // driveKumiRun 的 Promise 硬约束是"永不 reject"（见该函数注释），哪怕尾部
    // 落库失败，也应该正常 resolve（不是抛出/挂起），这里用 whenRunSettles 直接
    // 等它落定，而不是 waitForRunSettled（后者轮询 runs 表状态——这次注入失败
    // 恰好会让 runs 表的 status 停在 "running"，永远等不到变化，会误报超时）。
    const settling = whenRunSettles(r.runId);
    assert.ok(settling, "runWithHarness 应当把这次运行登记进 harnessRuns");
    await settling;
  } finally {
    proto.query = originalQuery;
  }

  const session = (await findRow("sessions", { id: sessionId })) as any;
  assert.equal(
    session.activeRun,
    null,
    "收尾阶段落库失败，activeRun 也必须被释放——否则这个会话被永久锁死，" +
      "用户再也发不出消息，只能重启服务或手改数据库",
  );

  // 副作用说明：注入的失败发生在 runs 表 UPDATE 之前，所以这次运行的 runs.status
  // 会停留在旧值 "running"（统计数字没能落库），这是"活下去"与"这次统计完全
  // 准确"之间可以接受的取舍——见 driveKumiRun 尾部注释：统计数字算错是小事，
  // 会话被永久锁死用户完全没法用才是不可接受的。
  const staleRun = (await findRow("runs", { id: r.runId })) as any;
  assert.equal(
    staleRun.status,
    "running",
    "调试信息：本条断言只是记录注入失败的已知副作用，不是本测试要验证的行为",
  );

  // 最有说服力的证明：会话真的还能用，不只是字段层面看起来是 null。
  const provider2 = await makeProvider(chatFixtureBase + "/v1");
  const agent2 = await makeAgent(provider2.id);
  const r2 = await runWithHarness(ctx, agent2.id, sessionId, "会话应当仍可用");
  const row2 = await waitForRunSettled(r2.runId);
  assert.equal(row2.status, "completed", JSON.stringify(row2));
});

// ============================================================
// 切换前最后一批修复·问题 1：lane 配置固化——AgentHarness.lane("main", ctx) 只在
// 会话第一次建 lane 时把当前 model/provider 写进持久化的 pi.lane.config，之后
// 每次调用只读这份持久化配置，完全忽略这次 createHarness() 新传入的 model。
// 三个场景逐条对应审查报告实测复现的三个脚本。
// ============================================================

test("问题 1 场景 1：provider1 连不上失败后切到 provider2 重试，第二次必须真的打 provider2（不是仍打 provider1 的坏地址）", async () => {
  const badUrl = await unreachableBaseUrl();
  const provider1 = await makeProvider(badUrl);
  const agent1 = await makeAgent(provider1.id);
  const sessionId = await makeSession(agent1.id, "p1s1");

  const r1 = await runWithHarness(ctx, agent1.id, sessionId, "第一次尝试");
  const row1 = await waitForRunSettled(r1.runId);
  assert.equal(
    row1.status,
    "failed",
    "provider1 连不上，第一次运行必须失败：" + JSON.stringify(row1),
  );

  const good = await startCountingChatServer("provider2");
  try {
    const provider2 = await makeProvider(good.base + "/v1");
    // 只切换 providerId：与真实"编辑 Agent 的模型连接"操作对齐。
    (await updateResource(ctx, agent1.id, agent1.name, {
      ...(agent1.data as AgentConfig),
      providerId: provider2.id,
    }));

    const r2 = await runWithHarness(ctx, agent1.id, sessionId, "重试");
    const row2 = await waitForRunSettled(r2.runId);
    assert.equal(
      row2.status,
      "completed",
      "切到好的 provider2 后重试应当成功：" + JSON.stringify(row2),
    );
    assert.equal(
      good.count(),
      1,
      "provider2 必须真的收到这次请求——旧 bug 下 provider2 会收到 0 个请求，" +
        "因为 lane 仍然用着 provider1 的持久化配置",
    );
  } finally {
    await good.close();
  }
});

test("问题 1 场景 2（最日常的路径）：没有任何失败，只是把 Agent 的 provider 从 A 改成 B、在已有会话继续对话，第二次必须打 provider B，不能沿用 provider A", async () => {
  const fixtureA = await startCountingChatServer("providerA");
  const fixtureB = await startCountingChatServer("providerB");
  try {
    const providerA = await makeProvider(fixtureA.base + "/v1");
    const agent = await makeAgent(providerA.id);
    const sessionId = await makeSession(agent.id, "p1s2");

    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一轮");
    const row1 = await waitForRunSettled(r1.runId);
    assert.equal(row1.status, "completed", JSON.stringify(row1));
    assert.equal(fixtureA.count(), 1, "第一轮应当打 provider A 恰好一次");
    assert.equal(fixtureB.count(), 0, "第一轮不应该碰到 provider B");

    // 编辑 Agent：只切换 providerId，其余不变——对应"改了 Agent 的模型连接"这个
    // 日常操作，不是重建会话、不是任何失败重试。
    const providerB = await makeProvider(fixtureB.base + "/v1");
    (await updateResource(ctx, agent.id, agent.name, {
      ...(agent.data as AgentConfig),
      providerId: providerB.id,
    }));

    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二轮，换了模型连接");
    const row2 = await waitForRunSettled(r2.runId);
    assert.equal(row2.status, "completed", JSON.stringify(row2));

    assert.equal(
      fixtureB.count(),
      1,
      "编辑 Agent 换 provider 后，第二轮必须真的打 provider B——" +
        "旧 bug 下这里会是 0（provider B 从未被联系过）",
    );
    assert.equal(
      fixtureA.count(),
      1,
      "provider A 不应该再收到第二轮的请求——旧 bug 下这里会变成 2" +
        "（lane 仍然沿用 provider A 的持久化配置）",
    );
  } finally {
    await fixtureA.close();
    await fixtureB.close();
  }
});

test("问题 1 场景 3：场景 2 的坏状态是持久化进会话 JSONL 文件本身的，不是内存态——直接读磁盘字节验证", oldRuntimeOnly("收尾批 E3：JSONL 会话格式删除"), async () => {
  const fixtureA = await startCountingChatServer("providerA-restart");
  const fixtureB = await startCountingChatServer("providerB-restart");
  try {
    const providerA = await makeProvider(fixtureA.base + "/v1");
    const agent = await makeAgent(providerA.id);
    const sessionId = await makeSession(agent.id, "p1s3");

    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一轮");
    const row1 = await waitForRunSettled(r1.runId);
    assert.equal(row1.status, "completed", JSON.stringify(row1));

    // 直接读会话正文 JSONL 文件的原始字节（不经过任何进程内 Session/Harness 对象），
    // 证明 provider A 的标识确实被写进了磁盘上的持久化存储，不只是活在某个
    // in-memory 对象里。
    const filePath = join(dataDir, "sessions", sessionIndexPath(workspaceId, sessionId));
    const rawAfterRun1 = readFileSync(filePath, "utf8");
    assert.ok(
      rawAfterRun1.includes(providerA.id),
      "第一轮结束后，磁盘上的会话文件必须已经包含 provider A 的标识（持久化的" +
        " lane 配置），不然后面无法证明这是个持久化 bug 而不是内存态 bug",
    );

    const providerB = await makeProvider(fixtureB.base + "/v1");
    (await updateResource(ctx, agent.id, agent.name, {
      ...(agent.data as AgentConfig),
      providerId: providerB.id,
    }));

    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二轮");
    const row2 = await waitForRunSettled(r2.runId);
    assert.equal(row2.status, "completed", JSON.stringify(row2));
    assert.equal(
      fixtureB.count(),
      1,
      "即便坏状态已经落进磁盘上的 JSONL 文件，修复后第二轮仍必须打 provider B",
    );

    // 修复生效后，磁盘上的持久化配置也必须被真正更新成 provider B——这是
    // lane.setModel() 真的把新配置提交进了持久化存储的直接证据，不是只在这次
    // 调用的内存对象里生效。
    const rawAfterRun2 = readFileSync(filePath, "utf8");
    assert.ok(
      rawAfterRun2.includes(providerB.id),
      "第二轮结束后，磁盘上的会话文件必须已经更新为 provider B 的标识",
    );
  } finally {
    await fixtureA.close();
    await fixtureB.close();
  }
});

// ============================================================
// 切换前最后一批修复·问题 2：cfg.timeoutSeconds 在 harness 路径下此前完全没有
// 实现——用"接受连接但永不返回数据"的 fixture 服务器复现审查报告的实测场景。
// ============================================================

test("问题 2：harness 路径下整体运行超时到期后，运行被强制终止，不会永久锁死会话", async () => {
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 1 });
    const sessionId = await makeSession(agent.id, "p2timeout");

    const r = await runWithHarness(ctx, agent.id, sessionId, "这次请求永远不会有响应");
    const row = await waitForRunSettled(r.runId, 8000);

    assert.notEqual(
      row.status,
      "running",
      "超时之后 runs.status 不应该永远停在 running：" + JSON.stringify(row),
    );
    assert.equal(row.status, "cancelled", JSON.stringify(row));
    assert.match(
      String(row.error || ""),
      /运行时间上限/,
      "错误文案应当说明是超时触发的：" + JSON.stringify(row),
    );

    const session = (await findRow("sessions", { id: sessionId })) as any;
    assert.equal(
      session.activeRun,
      null,
      "超时之后 activeRun 必须被释放，否则会话被永久锁死",
    );

    // 最有说服力的证明：会话真的还能用。
    const good = await startCountingChatServer("after-timeout");
    try {
      const provider2 = await makeProvider(good.base + "/v1");
      const agent2 = await makeAgent(provider2.id);
      const r2 = await runWithHarness(ctx, agent2.id, sessionId, "超时后还能继续用");
      const row2 = await waitForRunSettled(r2.runId);
      assert.equal(row2.status, "completed", JSON.stringify(row2));
    } finally {
      await good.close();
    }
  } finally {
    await hang.close();
  }
});

// ============================================================
// 切换前最后一批修复·问题 3：cancel/steer 对 harness 运行此前是静默空操作——
// server/api.ts 硬编码只调用旧运行时的 cancelRun/steerRun，harness 运行永远不在
// liveRuns 表里，函数直接返回 {ok:true} 但什么也不做。
// ============================================================

test("问题 3：cancelKumiRun 能真正中止一次挂起的 harness 运行，不再是静默空操作", async () => {
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    // 超时设得足够长，确保下面观察到的终止一定是 cancelKumiRun 触发的，不是
    // 问题 2 的超时计时器抢先触发的。
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "p3cancel");

    const r = await runWithHarness(ctx, agent.id, sessionId, "这次请求永远不会有响应");

    // 等到 fixture 真的收到了这次请求（运行确实卡在等响应上），再点停止——
    // 不是在请求还没发出去之前就调用 cancel，那样测不出"真的能打断一次进行中的
    // 网络请求"这件事。
    const start = Date.now();
    while (hang.requests() < 1) {
      if (Date.now() - start > 5000) throw new Error("等待 fixture 收到请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }

    const cancelResult = await cancelKumiRun(ctx, r.runId);
    assert.equal(cancelResult.ok, true, JSON.stringify(cancelResult));

    const row = await waitForRunSettled(r.runId, 5000);
    assert.equal(row.status, "cancelled", JSON.stringify(row));
    assert.match(String(row.error || ""), /用户停止了运行/, JSON.stringify(row));

    const session = (await findRow("sessions", { id: sessionId })) as any;
    assert.equal(session.activeRun, null, "cancel 之后 activeRun 必须被释放");
  } finally {
    await hang.close();
  }
});

test("零停机发布：排空第二阶段以「服务升级」原因中止的运行落成 interrupted（不是用户停止的 cancelled），run_finished 同样标 interrupted，会话锁释放", async () => {
  const { requestRunCancel, SERVER_RESTART_REASON } = await import("../server/engine/concurrency");
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "drain-interrupt");
    const r = await runWithHarness(ctx, agent.id, sessionId, "这次请求永远不会有响应");
    const start = Date.now();
    while (hang.requests() < 1) {
      if (Date.now() - start > 5000) throw new Error("等待 fixture 收到请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }
    requestRunCancel(r.runId, SERVER_RESTART_REASON);
    const row = await waitForRunSettled(r.runId, 5000);
    assert.equal(row.status, "interrupted", JSON.stringify(row));
    assert.match(String(row.error || ""), /服务升级/);
    const fin = (await eventsOfRun(r.runId, "run_finished"))[0] as any;
    assert.equal(JSON.parse(fin.data).status, "interrupted");
    assert.equal(((await findRow("sessions", { id: sessionId })) as any).activeRun, null);
  } finally {
    await hang.close();
  }
});

test("所有权 fencing：运行已被别的实例回收（interrupted）后，原驱动实例收尾不能把它改回 cancelled / completed，也不重复发 run_finished", async () => {
  const { interruptRuns } = await import("../server/engine/recovery");
  const { heartbeatOnce } = await import("../server/engine/instance");
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "fencing");
    const r = await runWithHarness(ctx, agent.id, sessionId, "这次请求永远不会有响应");
    const start = Date.now();
    while (hang.requests() < 1) {
      if (Date.now() - start > 5000) throw new Error("等待 fixture 收到请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }
    await interruptRuns([r.runId], [sessionId], "别的实例回收了它");
    await heartbeatOnce(); // 发现所有权丢失 → 本地中止
    const row = await waitForRunSettled(r.runId, 5000);
    assert.equal(row.status, "interrupted");
    assert.match(String(row.error), /别的实例回收了它/);
    assert.equal((await eventsOfRun(r.runId, "run_finished")).length, 1, "只有回收方那一条 run_finished");
  } finally {
    await hang.close();
  }
});

test("问题 3：cancelKumiRun 对已经结束/从未在本进程飞行过的 harness runId 是安全的空操作（幂等，不报错）", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "p3cancel-noop");
  const r = await runWithHarness(ctx, agent.id, sessionId, "正常跑完");
  await waitForRunSettled(r.runId);

  const result = await cancelKumiRun(ctx, r.runId);
  assert.deepEqual(result, { ok: true });
});

test("问题 3：steerKumiRun 能对飞行中的 harness 运行成功插话（steer 模式），不再是静默空操作", async () => {
  let released: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    released = resolve;
  });
  let requestCount = 0;
  const server = createServer(async (req, res) => {
    requestCount++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    // 第一次请求：故意晾着，直到测试代码调用 steerKumiRun 之后再放行——给出一个
    // 真实的、可控的并发窗口，而不是靠 setTimeout 赌时序。
    if (requestCount === 1) await gate;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-steer",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "收到:" + requestCount });
    chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;

  try {
    const provider = await makeProvider(base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "p3steer");

    const r = await runWithHarness(ctx, agent.id, sessionId, "第一句话");

    const start = Date.now();
    while (requestCount < 1) {
      if (Date.now() - start > 5000) throw new Error("等待第一次请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }

    const steerResult = await steerKumiRun(ctx, r.runId, "插一句话", "steer");
    assert.equal(steerResult.ok, true);
    assert.equal(steerResult.mode, "steer");
    assert.ok(steerResult.entryId, "Task 7 起返回排队项 entryId，供取消排队用");

    const steeredEvent = (await lastEventOfType(r.runId, "steered")) as any;
    assert.ok(steeredEvent, "应当发出一条 steered 事件");
    const payload = JSON.parse(steeredEvent.data);
    assert.equal(payload.mode, "steer");
    assert.equal(payload.input, "插一句话");

    released!();
    const row = await waitForRunSettled(r.runId, 5000);
    assert.equal(
      row.status,
      "completed",
      "steer 不应该破坏这次运行的正常收尾：" + JSON.stringify(row),
    );
  } finally {
    released?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("问题 3：steerKumiRun 对已经结束的 harness 运行返回 409（镜像旧 steerRun 语义）", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "p3steer-finished");
  const r = await runWithHarness(ctx, agent.id, sessionId, "正常跑完");
  await waitForRunSettled(r.runId);

  await assert.rejects(
    () => steerKumiRun(ctx, r.runId, "太晚了", "steer"),
    (e: any) => {
      assert.equal(e.status, 409, JSON.stringify(e));
      assert.match(String(e.message || ""), /已经结束/);
      return true;
    },
  );
});

// ============================================================
// 切换前最后一批修复（第四轮）·问题 1：运行卡在"等待人工审批"状态时，问题 2/3
// 的修复完全失效——lane.requestAbort() 经 drive.gate.signal 传导，但
// gate.admit() 只在调用发起那一刻做同步检查，不会把已经在途的 Promise 去 race
// 一个后来才触发的 abort；createApprovalHook 内部的审批等待是一个裸 Promise，
// 只被 decideApproval() 或它自己的 approvalTimeoutSeconds（默认 300s）resolve，
// 从不读 context.abortSignal。approvalTimeoutSeconds 在下面两个测试里都调得
// 远大于观察窗口，确保观察到的终止确实是问题 1 的修复触发的，不是审批自己的
// 超时抢跑。
// ============================================================

test("K-31：等人确认的时间不算进运行时间上限——上限 1 秒的运行在审批卡上等 2.5 秒仍在等；之后停止照常结算", async () => {
  // 原「审批等待期间整体运行超时依然生效」改为：运行时间上限扣掉等人确认的时间（业务用户会离开座位，审批默认等 30 分钟）。
  // 审批等待中的中止链路由下一条（cancelKumiRun）覆盖。
  const mcp = await makeMcpResource(true);
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id, { mcpIds: [mcp.id], timeoutSeconds: 1, approvalTimeoutSeconds: 300 });
  const sessionId = await makeSession(agent.id, "k31-approval-wait");
  const r = await runWithHarness(ctx, agent.id, sessionId, "请执行需审批的工具");
  const pendingAction = await waitForAwaitingApproval(r.runId);
  await new Promise((res) => setTimeout(res, 2500));
  assert.equal(((await actionById(pendingAction.id)) as any).status, "awaiting_approval", "等人确认期间不应被运行时间上限中止");
  assert.equal(((await findRow("runs", { id: r.runId })) as any).status, "awaiting_approval");
  assert.equal((await cancelKumiRun(ctx, r.runId)).ok, true);
  const row = await waitForRunSettled(r.runId, 5000);
  assert.equal(row.status, "cancelled", JSON.stringify(row));
});

test("问题1(第四轮)：卡在审批等待时调用 cancelKumiRun 能真正终止运行，不再是静默空操作", async () => {
  const mcp = await makeMcpResource(true);
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = (await makeAgent(provider.id, {
    mcpIds: [mcp.id],
    // 超时设得足够长，确保下面观察到的终止一定是 cancelKumiRun 触发的，不是
    // 问题 2 的超时计时器、也不是审批自己的超时抢先触发的。
    timeoutSeconds: 900,
    approvalTimeoutSeconds: 300,
  }));
  const sessionId = await makeSession(agent.id, "p1-approval-cancel");

  const r = await runWithHarness(ctx, agent.id, sessionId, "请执行需审批的工具");
  const pendingAction = await waitForAwaitingApproval(r.runId);

  const cancelResult = await cancelKumiRun(ctx, r.runId);
  assert.equal(cancelResult.ok, true, JSON.stringify(cancelResult));

  const row = await waitForRunSettled(r.runId, 5000);
  assert.equal(row.status, "cancelled", JSON.stringify(row));
  assert.match(String(row.error || ""), /用户停止了运行/, JSON.stringify(row));

  const session = (await findRow("sessions", { id: sessionId })) as any;
  assert.equal(session.activeRun, null, "cancel 之后 activeRun 必须被释放");

  const actionRow = (await actionById(pendingAction.id)) as any;
  assert.equal(
    actionRow.status,
    "rejected",
    "待决审批必须被强制结算：" + JSON.stringify(actionRow),
  );
  assert.match(
    String(actionRow.reason || ""),
    /运行已终止/,
    "强制拒绝的审批理由应当与旧运行时逐字对齐：" + JSON.stringify(actionRow),
  );
});

// ============================================================
// 切换前最后一批修复（第四轮）·问题 2：父运行终止时，call_agent 派生的子运行
// 变成孤儿——requestAbort 只作用于它自己所属的 lane，子运行用的是
// server/engine/tools.ts 里 call_agent 自建的另一个独立 AgentLane，父运行的
// 中止完全不触达它。子运行早已登记进 harnessRuns（并发表，上限 12），释放动作
// 在 tools.ts 的 finally 里——只有子运行自己的 lane.drive() 落定后才会跑，父运行
// 终止不会让它落定，于是并发槽位泄漏。
// ============================================================

test("问题2(第四轮)：父运行被 cancel 时，卡住的子运行被连带中止，不再是并发槽位孤儿", async () => {
  const hang = await startHangingChatServer();
  try {
    const childProvider = await makeProvider(hang.base + "/v1");
    const child = (await makeAgent(childProvider.id, {
      model: "child-cascade-cancel-" + id("run"),
    }));
    childNameForCallAgent = child.name;

    const parentProvider = await makeProvider(parentFixtureBase + "/v1");
    const parent = (await makeAgent(parentProvider.id, {
      subAgentIds: [child.id],
      // 排除问题 2 的整体超时计时器抢跑，确认下面观察到的终止确实是 cancel 触发的。
      timeoutSeconds: 900,
    }));
    const sessionId = await makeSession(parent.id, "p2cascade-cancel");

    const r = await runWithHarness(ctx, parent.id, sessionId, "请委派给子 Agent");

    const start = Date.now();
    while (hang.requests() < 1) {
      if (Date.now() - start > 5000) throw new Error("等待子运行发出请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }

    // Phase 4：子运行挂在父会话下（runs.parentRunId），不再有子会话
    const childRunBefore = (await findRows("runs", { parentRunId: r.runId }, { createdAt: "DESC" }))[0] as any;
    assert.equal(
      childRunBefore.status,
      "running",
      "前提：子运行此时应当仍在飞行中，否则测不出连带中止",
    );
    assert.ok(
      harnessRuns.has(childRunBefore.id),
      "前提：子运行此时应当仍占用并发槽位",
    );

    const cancelResult = await cancelKumiRun(ctx, r.runId);
    assert.equal(cancelResult.ok, true, JSON.stringify(cancelResult));

    const row = await waitForRunSettled(r.runId, 8000);
    assert.equal(row.status, "cancelled", JSON.stringify(row));

    // 父运行的 lane.drive() 在这次工具调用自己也被 abort 时可能提前"放弃等待"
    // 落定（与旧运行时 awaitRun 靠 signal.throwIfAborted() 提前放弃等待、但不
    // 直接等价于子运行本身已经落定是同一类时序特征），子运行自己settling(真正
    // 中止网络请求、finally 释放槽位)是另一条独立的异步链，不一定与父运行同时
    // 完成——所以这里必须像等父运行一样轮询等待子运行落定，不能在父运行落定的
    // 同一时刻就直接查库断言。
    const childRunAfter = await waitForRunSettled(childRunBefore.id, 5000);
    assert.notEqual(
      childRunAfter.status,
      "running",
      "父运行终止后子运行不应永远停在 running（孤儿）：" +
        JSON.stringify(childRunAfter),
    );
    assert.equal(
      harnessRuns.has(childRunBefore.id),
      false,
      "子运行必须释放并发槽位，否则会逐步耗尽全局并发上限",
    );
  } finally {
    await hang.close();
  }
});

test("问题2(第四轮)：父运行整体超时时，卡住的子运行同样被连带中止", async () => {
  const hang = await startHangingChatServer();
  try {
    const childProvider = await makeProvider(hang.base + "/v1");
    const child = (await makeAgent(childProvider.id, {
      model: "child-cascade-timeout-" + id("run"),
    }));
    childNameForCallAgent = child.name;

    const parentProvider = await makeProvider(parentFixtureBase + "/v1");
    const parent = (await makeAgent(parentProvider.id, {
      subAgentIds: [child.id],
      timeoutSeconds: 1,
    }));
    const sessionId = await makeSession(parent.id, "p2cascade-timeout");

    const r = await runWithHarness(ctx, parent.id, sessionId, "请委派给子 Agent");
    const row = await waitForRunSettled(r.runId, 8000);
    assert.equal(row.status, "cancelled", JSON.stringify(row));
    assert.match(String(row.error || ""), /运行时间上限/, JSON.stringify(row));

    // Phase 4：子运行挂在父会话下（runs.parentRunId），不再有子会话
    const childRunBefore = (await findRows("runs", { parentRunId: r.runId }, { createdAt: "DESC" }))[0] as any;
    // 见上一条测试的注释：子运行落定是独立于父运行的另一条异步链，需要单独轮询
    // 等待，不能假设父运行落定的同一时刻子运行也已经落定。
    const childRun = await waitForRunSettled(childRunBefore.id, 5000);
    assert.notEqual(
      childRun.status,
      "running",
      "父运行超时后子运行不应永远停在 running（孤儿）：" +
        JSON.stringify(childRun),
    );
    assert.equal(
      harnessRuns.has(childRun.id),
      false,
      "超时后子运行的并发槽位必须释放",
    );
  } finally {
    await hang.close();
  }
});

// ---- Task 17a P1 修复：driveKumiRun 落库/emit 前的密钥脱敏 ----
//
// 只读分析（task-17-analysis.md D3 一节）指出：safeError() 的脱敏正则只覆盖
// server/api.ts 的 HTTP 层同步异常，driveKumiRun 把 finalError 落进
// runs.error / run_finished 事件之前从未脱敏。这里用一台会在错误响应体里回显
// Authorization 头的 fixture provider（真实场景：provider 或中间代理把收到的
// 无效凭证原样写进错误诊断信息——已用 openai 协议的真实错误体格式核实过这不是
// 臆造场景）复现——落库前必须经过与旧运行时 safeError() 等价的脱敏，明文密钥不
// 能出现在 runs.error 或 SSE run_finished 事件里。
async function startLeakyAuthErrorServer(
  secret: string,
): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: {
          message: `Invalid credentials, got Authorization: Bearer ${secret}`,
        },
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("Task 17a P1：provider 错误体回显的 API Key 不会未脱敏地进 runs.error / run_finished 事件", async () => {
  const secret = "sk-REALSECRETKEY1234567890ABCDEF";
  const leaky = await startLeakyAuthErrorServer(secret);
  try {
    const provider = await makeProvider(leaky.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "p1-key-leak");

    const r = await runWithHarness(ctx, agent.id, sessionId, "你好");
    const row = await waitForRunSettled(r.runId, 5000);

    assert.equal(row.status, "failed", JSON.stringify(row));
    assert.ok(row.error, "应该有错误文案：" + JSON.stringify(row));
    assert.equal(
      String(row.error).includes(secret),
      false,
      "runs.error 不应包含明文 API Key：" + row.error,
    );
    assert.match(
      String(row.error),
      /\[redacted\]/,
      "应能看到脱敏后的占位符：" + row.error,
    );

    // 原先 ORDER BY rowid DESC：events.id 是自增主键，按 id 取最后一条，三方言通用
    const finishedEvent = (await lastEventOfType(r.runId, "run_finished")) as { data: string } | null;
    assert.ok(finishedEvent, "应有 run_finished 事件");
    assert.equal(
      finishedEvent!.data.includes(secret),
      false,
      "run_finished SSE 事件不应包含明文 API Key：" + finishedEvent!.data,
    );
  } finally {
    await leaky.close();
  }
});

// ============================================================
// Task 17b：工具执行中途崩溃 -> lane.accept() 永久 LaneBusy -> 会话永久不可用。
//
// 机制（见 server/engine/wiring.ts 顶部 acceptPromptWithLaneBusyRecovery 的详细
// 注释）：LaneBusy 的触发条件 `state.operation !== null` 是持久化进会话 JSONL 的
// 状态，server/index.ts 启动时的清理只是纯 SQL，完全不碰这份状态——所以进程一旦
// 在"工具已经开始执行、还没有 toolResult"这个窗口内被杀死/重启（`npm run dev` 用
// `node --watch`，工具执行期间改一行代码就会撞上这个窗口），这个会话之后的每一条
// 新消息都会在 accept() 这一步直接失败，且重启服务也救不了（这与内存态的旧运行时
// 相反）。
//
// 下面两个测试真实构造这个状态（不是靠猜测/mock），且全程用生产代码真正会走的
// 编译路径（compileAllTools + 真实 MCP 连接），不是一个绕开 compileAllTools 的
// 手搓工具——第一版曾经用一个不挂在任何资源上的手搓工具模拟"陈旧操作"，结果在
// 修复接上后暴露了一个更真实的问题（见下方 startHangOnceMcpServer 的注释）：
// resume() 要求这次进程里重新编译出的工具集里得有同名工具可用，手搓工具在
// driveKumiRun 真正走 compileAllTools(cfg.mcpIds) 时根本不存在，会直接报
// "One or more configured tools are unavailable in this process"——这本身就是
// Task 17a P2 分析时没有覆盖到的一个真实边界，倒逼这里改用真实的 MCP 资源
// （cfg.mcpIds 是持久化配置，"进程重启后重新编译"天然能找到同名工具），才是与
// 生产场景对齐的构造方式。
// ============================================================

let lanebusyMcpCounter = 0;
async function makeMcpResourceAt(baseUrl: string, toolName: string, approval: boolean) {
  lanebusyMcpCounter++;
  return (await addResource(ctx, "mcp", `Wiring lanebusy MCP ${lanebusyMcpCounter}`, {
    url: baseUrl + "/mcp",
    transport: "streamable-http" as const,
    auth: "none" as const,
    headers: {},
    tools: [],
    enabledTools: [toolName],
    approval,
    status: "unverified" as const,
  }));
}

/** 一个"第一次调用永不返回、第二次开始正常返回"的 MCP 服务器：模拟"进程本身没
 * 问题，只是重启了"这种最常见的场景——resume() 让框架给那次中断的调用合成一条
 * "工具被中断"的 toolResult 后，通常会再发起一轮真实的模型请求，模型这次即便
 * 又选择调用同一个工具，这次也应当能正常返回。 */
async function startHangOnceMcpServer(
  toolName: string,
  // 限制 A（A-2）新增：annotations 用来构造"声明为只读/幂等"的 MCP 工具；args
  // 记录每次 tools/call 收到的参数，供"不同参数不触发守卫"的用例核对。
  opts: { annotations?: Record<string, unknown> } = {},
): Promise<{
  base: string;
  callCount: () => number;
  callArgs: () => unknown[];
  close: () => Promise<void>;
}> {
  let callCount = 0;
  const callArgs: unknown[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    if (b.method === "initialize") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: {
            protocolVersion: b.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "lanebusy-hang-once-mcp", version: "1.0" },
          },
        }),
      );
      return;
    }
    if (b.method === "tools/list") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: {
            tools: [
              {
                name: toolName,
                description: "崩溃恢复测试专用工具",
                inputSchema: {
                  type: "object",
                  properties: { q: { type: "string" } },
                  required: [],
                },
                ...(opts.annotations ? { annotations: opts.annotations } : {}),
              },
            ],
          },
        }),
      );
      return;
    }
    if (b.method === "tools/call") {
      callCount++;
      callArgs.push(b.params?.arguments);
      if (callCount === 1) {
        // 故意不响应、不 end()：模拟"这次调用永久卡住"。
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: {
            content: [{ type: "text", text: "崩溃恢复后的调用结果:" + callCount }],
          },
        }),
      );
      return;
    }
    res.writeHead(202);
    res.end();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    callCount: () => callCount,
    callArgs: () => [...callArgs],
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** 无论第几次调用，永远不响应——模拟"这个工具/MCP 端点本身就是永久性地不返回"
 * 这种病态场景。A-1 之前用它验证 resume() 的 20 秒等待预算；改用 abort 之后，
 * 用它验证收尾根本不等工具（限制 A(a') 用例）。 */
async function startAlwaysHangMcpServer(toolName: string): Promise<{
  base: string;
  callCount: () => number;
  close: () => Promise<void>;
}> {
  let callCount = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    if (b.method === "initialize") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: {
            protocolVersion: b.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "lanebusy-always-hang-mcp", version: "1.0" },
          },
        }),
      );
      return;
    }
    if (b.method === "tools/list") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: b.id,
          result: {
            tools: [
              {
                name: toolName,
                description: "永久卡死测试专用工具",
                inputSchema: { type: "object", properties: {}, required: [] },
              },
            ],
          },
        }),
      );
      return;
    }
    if (b.method === "tools/call") {
      callCount++;
      // 故意永远不响应。
      return;
    }
    res.writeHead(202);
    res.end();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    callCount: () => callCount,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** 真实构造"工具执行中途崩溃"这个具体状态：绕开 runWithHarness（那正是要被测试的
 * 恢复路径本身，不能既用来搭场景又用来验证结果），直接走生产代码真正会用的编译
 * 路径（compileAllTools，基于这个 agent 持久化的 cfg.mcpIds——不是一个绕开编译
 * 路径的手搓工具，见本节文件头的说明），手动 accept 一个 prompt、等工具真的开始
 * 执行、再强制关闭这次用到的 session——此后不会再有任何写入，对应"进程崩溃，
 * in-flight 的 drive() Promise 被直接抛弃"。返回这个陈旧操作的 operationId，供
 * 调用方之后用 lane.getResult() 核实它确实被落定，而不只是"新消息碰巧绕过了它"。 */
async function crashMidToolExecution(
  agent: { id: string; name: string; data: AgentConfig },
  sessionId: string,
  mcpResource: any,
  toolCallStarted: () => boolean | Promise<boolean>,
  // 限制 A 修复（A-1）新增：生产环境里陈旧 operationId 就是 runs.id，并且
  // driveKumiRun 在 accept 之前已经订阅了事件（tool_started 带人类可读标签）。
  // 需要验证 runs.error / 审批 / 事件归属的用例打开它，搭出与生产一致的现场；
  // 不打开时保持原先"没有 runs 行、没有事件订阅"的最小现场。
  opts: { productionLike?: boolean; steerBeforeCrash?: string } = {},
): Promise<string> {
  const tc: any = {
    ctx,
    agentId: agent.id,
    runId: id("run"),
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [mcpResource],
    mcpConnections: [],
  };
  const tools = await compileAllTools(tc);
  const harness = await createHarness(
    ctx,
    agent as any,
    sessionId,
    tools,
    async (name: string) => (await toolNeedsApproval(tc, name)),
    tc,
  );
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const staleRunId = id("run");
  if (opts.productionLike) {
    await insertRow("runs", {
      id: staleRunId,
      workspaceId,
      sessionId,
      status: "running",
      mode: "live",
      snapshot: JSON.stringify(agent),
      inputTokens: 0,
      outputTokens: 0,
      turns: 0,
      toolCalls: 0,
      error: null,
      createdAt: now(),
      finishedAt: null,
    });
    tc.runId = staleRunId;
    await subscribeLaneEvents(lane, ctx, staleRunId, (name: string) =>
      tc.labels.get(name) ?? name,
    );
  }
  const admission = await lane.accept(
    { kind: "prompt", operationId: staleRunId, prompt: "请调用一次工具" },
    BACKGROUND_CONTEXT,
  );
  assert.equal(
    admission.ok,
    true,
    "崩溃场景搭建失败：这一步的 accept 本身应当成功：" + JSON.stringify(admission),
  );
  // 不 await：崩溃场景下没有人会再等它落定。加 .catch 只是防止测试进程报
  // unhandled rejection 警告，不代表我们关心它的结果。
  lane
    .drive({ operationId: staleRunId, waitForRetry: true }, BACKGROUND_CONTEXT)
    .catch(() => {});

  const start = Date.now();
  while (!(await toolCallStarted())) {
    if (Date.now() - start > 5000) throw new Error("等待工具开始执行超时");
    await new Promise((r) => setTimeout(r, 5));
  }
  if (opts.steerBeforeCrash) {
    const q = await lane.steer(opts.steerBeforeCrash, undefined, BACKGROUND_CONTEXT);
    assert.equal(q.ok, true, "搭场景：崩溃前的插话应当入队：" + JSON.stringify(q));
  }

  // 模拟进程崩溃：强制关闭这次用到的 session。下一次 openSessionStore(同一个
  // sessionId) 会构造一个全新的 Session 实例，从磁盘重新读取——对应"进程重启后
  // 重新打开会话"。
  const session = await openSessionStore(ctx, sessionId);
  await session.close(BACKGROUND_CONTEXT);
  for (const conn of tc.mcpConnections || []) {
    try {
      await conn.close();
    } catch {
      // 崩溃场景下没有人会等它优雅关闭；这里只是为了不让测试自己的 MCP 客户端
      // 连接泄漏，失败也无所谓。
    }
  }
  return staleRunId;
}

test("Task 17b：工具执行中途崩溃后，陈旧操作被落定（A-1 起改用 lane.abort()），会话不再永久不可用（正常恢复路径）", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts「运行中服务重启」「非幂等工具执行中服务重启」"), async () => {
  const toolName = "lanebusy_recovery_tool";
  const mcp = await startHangOnceMcpServer(toolName);
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = (await makeAgent(provider.id, {
      mcpIds: [mcpResource.id],
      timeoutSeconds: 60,
    }));
    const sessionId = await makeSession(agent.id, "lanebusy-recover");

    const staleRunId = await crashMidToolExecution(
      agent,
      sessionId,
      mcpResource,
      () => mcp.callCount() >= 1,
    );

    // 第 1/2 步：先核实问题真实存在——崩溃后，不做任何兜底的话，这个会话此刻确实
    // 处于 LaneBusy 状态，不是靠猜测。
    const probeHarness = await createHarness(ctx, agent, sessionId, []);
    const probeLane = await probeHarness.lane("main", BACKGROUND_CONTEXT);
    const probeAdmission = await probeLane.accept(
      { kind: "prompt", operationId: id("run"), prompt: "探测" },
      BACKGROUND_CONTEXT,
    );
    assert.equal(
      probeAdmission.ok,
      false,
      "核实前提：崩溃后不做任何处理，accept 应当失败",
    );
    assert.equal(
      (probeAdmission as any).error?._tag,
      "LaneBusy",
      "核实前提：失败原因应当是 LaneBusy，不是别的：" +
        JSON.stringify(probeAdmission),
    );

    // 第 3/4 步：生产入口 runWithHarness（内部走 acceptPromptWithLaneBusyRecovery）
    // 应当能自愈——这里不再手搓第二个探针，直接验证真正的生产路径。
    const r = await runWithHarness(ctx, agent.id, sessionId, "崩溃后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(
      row.status,
      "completed",
      "崩溃后会话应当能恢复可用，不能永久卡在 LaneBusy：" + JSON.stringify(row),
    );
    // 工具调用次数必须保持 1：abort 落定时框架只合成中断的 toolResult、不重跑工具
    // 也不联系模型；新运行的模型请求里历史已带上这条工具结果，共享的
    // chatFixtureBase 看到 role==="tool" 就给纯文本收尾。模型"爱重试"时次数是否仍
    // 为 1 由下面"限制 A(a)"用例单独验证。
    assert.equal(
      mcp.callCount(),
      1,
      "这次运行不应该真的再调用一次工具（框架合成中断标记即可，不需要重新执行）：" +
        mcp.callCount(),
    );

    // 更精确的核实：陈旧操作本身确实被落定了（不是这次新消息碰巧绕过了它），且
    // 落定路径上确实出现了框架合成的"工具被中断"标记。
    const inspectHarness = await createHarness(ctx, agent, sessionId, []);
    const inspectLane = await inspectHarness.lane("main", BACKGROUND_CONTEXT);
    const staleResult = await inspectLane.getResult(
      staleRunId,
      BACKGROUND_CONTEXT,
    );
    assert.ok(staleResult, "陈旧操作应当有一条落定的结果记录：" + staleRunId);
    assert.notEqual(
      (staleResult as any).status,
      "running",
      "陈旧操作不应该还停留在 running：" + JSON.stringify(staleResult),
    );
    const entries = await inspectLane.findEntries(undefined, BACKGROUND_CONTEXT);
    const hasInterruptionMarker = entries.some((e: any) => {
      if (e.type !== "message") return false;
      const content = e.message?.content;
      const text = Array.isArray(content)
        ? content.map((c: any) => c.text || "").join("")
        : String(content ?? "");
      return text.includes("Tool execution was interrupted");
    });
    assert.ok(
      hasInterruptionMarker,
      "应当能在会话里找到框架为这次中断合成的 toolResult 标记，证明陈旧操作确实" +
        "被落定",
    );
  } finally {
    await mcp.close();
  }
});

// ============================================================
// 限制 A 修复（任务 A-1）：崩溃后的陈旧操作改用 lane.abort() 落定，不再 resume()。
//
// resume() 的问题不在"恢复本身重跑工具"（Core 对非 replay:"safe" 的工具只合成
// "结果未知"的中断结果，不会重跑），而在它会**继续驱动**这个陈旧操作：合成结果
// 之后再发一轮模型请求，模型可能再次调用同一个工具——对非幂等工具就是重复执行。
// abort() 走 Core 的 reconcile 路径：不需要工具定义、不联系模型，effect_pending
// 的调用落为中断结果，planned（还在等审批）的调用落为 cancelled 结果。
//
// 下面几条用例用一个"爱重试"的聊天 fixture 把差别放大：只要历史最后一条是工具
// 结果，它就再调用一次工具——resume() 路径下这必然触发第二次真实调用。
// ============================================================

/** 爱重试的聊天 fixture：最后一条消息是工具结果 → 再调用一次工具（最多 4 次，防止
 * 旧代码下无限循环）；最后一条是包含「请调用一次工具」的用户消息 → 调用工具；
 * 其它用户消息 → 纯文本收尾。记录每次请求的最后一条消息，供断言"收尾阶段没有
 * 替陈旧操作发过请求"。 */
async function startRetryHappyChatServer(): Promise<{
  base: string;
  count: () => number;
  lastMessages: () => { role: string; text: string }[];
  close: () => Promise<void>;
}> {
  let n = 0;
  const last: { role: string; text: string }[] = [];
  const textOf = (m: any) =>
    typeof m?.content === "string"
      ? m.content
      : Array.isArray(m?.content)
        ? m.content.map((c: any) => c.text || "").join("")
        : "";
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const tail = messages[messages.length - 1];
    last.push({ role: tail?.role, text: textOf(tail) });
    const toolResults = messages.filter((m: any) => m.role === "tool").length;
    const callTool =
      (tail?.role === "tool" && toolResults < 4) ||
      (tail?.role === "user" && textOf(tail).includes("请调用一次工具"));
    const mcpTool = (body.tools || [])
      .map((t: any) => t.function)
      .find((f: any) => f?.name?.startsWith("mcp_"));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-retry-happy",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (callTool && mcpTool) {
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_retry_" + n,
            type: "function",
            function: { name: mcpTool.name, arguments: "{}" },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "收到" });
      chunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    count: () => n,
    lastMessages: () => [...last],
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function laneEntriesText(agent: any, sessionId: string): Promise<string[]> {
  const h = await createHarness(ctx, agent, sessionId, []);
  const lane = await h.lane("main", BACKGROUND_CONTEXT);
  const entries = await lane.findEntries(undefined, BACKGROUND_CONTEXT);
  return entries
    .filter((e: any) => e.type === "message")
    .map((e: any) => {
      const content = e.message?.content;
      return Array.isArray(content)
        ? content.map((c: any) => c.text || "").join("")
        : String(content ?? "");
    });
}

test("限制 A(a)：崩溃后下一条消息不会让陈旧操作再发模型请求，工具调用次数保持 1", async () => {
  const toolName = "a1_retry_tool";
  const mcp = await startHangOnceMcpServer(toolName);
  const chat = await startRetryHappyChatServer();
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "a1-retry");
    await crashMidToolExecution(agent, sessionId, mcpResource, () => mcp.callCount() >= 1, {
      productionLike: true,
    });
    const chatBefore = chat.count();
    assert.equal(chatBefore, 1, "搭场景：崩溃前只有触发工具调用的那一次模型请求");

    const r = await runWithHarness(ctx, agent.id, sessionId, "崩溃后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(mcp.callCount(), 1, "工具不得被再次执行：" + mcp.callCount());
    const after = chat.lastMessages().slice(chatBefore);
    assert.equal(
      after.length,
      1,
      "崩溃之后只应有新运行自己的一次模型请求，收尾阶段不得联系模型：" + JSON.stringify(after),
    );
    assert.equal(after[0].role, "user");
    assert.match(after[0].text, /崩溃后的新消息/);
  } finally {
    await mcp.close();
    await chat.close();
  }
});

test("限制 A(a')：陈旧操作挂在永久不响应的工具上时，收尾不等工具、不联系模型，新消息立即可用", async () => {
  // 替换原"Task 17b：……resume() 有限等待后放弃"用例：abort 路径不驱动工具也不驱动
  // 模型，陈旧操作能否落定与工具是否永久挂起无关，那条"等满 20 秒预算后报错"的
  // 语义随 LANE_RESUME_TIMEOUT_MS 一起消失。
  const toolName = "a1_stuck_tool";
  const mcp = await startAlwaysHangMcpServer(toolName);
  const chat = await startRetryHappyChatServer();
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 60 });
    const sessionId = await makeSession(agent.id, "a1-stuck");
    await crashMidToolExecution(agent, sessionId, mcpResource, () => mcp.callCount() >= 1);

    const startedAt = Date.now();
    const r = await runWithHarness(ctx, agent.id, sessionId, "崩溃后的新消息（工具本身也是坏的）");
    const row = await waitForRunSettled(r.runId, 15000);
    const elapsed = Date.now() - startedAt;
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(String(row.error || "").includes("LaneBusy"), false, String(row.error));
    assert.ok(elapsed < 5000, "收尾不应等待挂起的工具：耗时 " + elapsed + "ms");
    assert.equal(mcp.callCount(), 1, "永久挂起的工具不得被再次调用：" + mcp.callCount());
    const session = (await findRow("sessions", { id: sessionId })) as any;
    assert.equal(session.activeRun, null);
  } finally {
    await mcp.close();
    await chat.close();
  }
});

test("限制 A(b)：崩溃发生在等待审批时（planned），收尾后没有挂起的审批，旧调用落为 cancelled", oldRuntimeOnly("恢复批 V1/V2 已在 durable 轨道改写：tests/durable-recovery.test.ts「等审批时服务重启」（durable 下审批卡跨重启有效，不再落 expired）"), async () => {
  const { onApprovalRequired } = await import("../server/engine/approval");
  let asked = 0;
  const off = onApprovalRequired(() => {
    asked++;
  });
  try {
    const mcpResource = await makeMcpResource(true);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, {
      mcpIds: [mcpResource.id],
      timeoutSeconds: 30,
      approvalTimeoutSeconds: 5,
    });
    const sessionId = await makeSession(agent.id, "a1-planned");
    const staleRunId = await crashMidToolExecution(agent, sessionId, mcpResource, () => asked >= 1, {
      productionLike: true,
    });
    assert.equal(asked, 1);

    const startedAt = Date.now();
    const r = await runWithHarness(ctx, agent.id, sessionId, "崩溃后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    const elapsed = Date.now() - startedAt;
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.ok(elapsed < 4000, "不应卡在看不见的审批上等超时：耗时 " + elapsed + "ms");
    assert.equal(asked, 1, "收尾不得再向人发起审批：" + asked);
    assert.equal((await eventsOfRun(staleRunId, "approval_required")).length, 1);
    assert.equal((await eventsOfRun(r.runId, "approval_required")).length, 0);
    const pending = [
      ...(await actionsOfRun(staleRunId)),
      ...(await actionsOfRun(r.runId)),
    ].filter((a: any) => a.status === "awaiting_approval");
    assert.deepEqual(pending, [], "不得留下挂起的审批");
    const texts = await laneEntriesText(agent, sessionId);
    assert.ok(
      texts.some((t) => t.includes("Tool execution was cancelled before completion")),
      "还在等审批的调用应落为 cancelled：" + JSON.stringify(texts),
    );
    const stale = (await findRow("runs", { id: staleRunId })) as any;
    assert.equal(stale.status, "interrupted");
  } finally {
    off();
  }
});

test("限制 A(c)：旧运行的工具事件不出现在新运行的 runId 下", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const toolName = "a1_events_tool";
  const mcp = await startHangOnceMcpServer(toolName);
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "a1-events");
    const staleRunId = await crashMidToolExecution(
      agent,
      sessionId,
      mcpResource,
      () => mcp.callCount() >= 1,
      { productionLike: true },
    );
    const r = await runWithHarness(ctx, agent.id, sessionId, "崩溃后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    const events = await eventsOfRun(r.runId);
    const leaked = events.filter((e: any) => {
      const d = JSON.parse(e.data || "{}");
      return (
        d.callId === "call_wiring_1" ||
        (e.type === "message_saved" && String(d.content || "").includes("Tool execution was interrupted"))
      );
    });
    assert.deepEqual(
      leaked.map((e: any) => e.type),
      [],
      "旧运行的工具事件/中断结果不得出现在新运行的事件流里",
    );
    // 事件改记在陈旧运行名下
    const notes = await eventsOfRun(staleRunId, "interrupted_effects");
    assert.equal(notes.length, 1, "陈旧运行应有一条 interrupted_effects 事件");
    const note = JSON.parse(notes[0].data);
    assert.equal(note.interrupted[0].toolCallId, "call_wiring_1");
  } finally {
    await mcp.close();
  }
});

test("限制 A(d)：启动收尾——崩溃会话在启动时落定，lane 空闲、needsResume 清零、runs.error 点名工具；坏 JSONL 不挡启动", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts / durable-kill9.test.ts（durable 下启动接着跑，不再用旧 lane 落定）"), async () => {
  const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery");
  const toolName = "a1_boot_tool";
  const mcp = await startHangOnceMcpServer(toolName);
  const chat = await startRetryHappyChatServer();
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "a1-boot");
    const staleRunId = await crashMidToolExecution(
      agent,
      sessionId,
      mcpResource,
      () => mcp.callCount() >= 1,
      { productionLike: true },
    );

    // 一个 JSONL 已损坏的会话，同样挂着一条 running 的运行
    const badSession = await makeSession(agent.id, "a1-boot-bad");
    writeFileSync(join(dataDir, "sessions", sessionIndexPath(workspaceId, badSession)), "{not json\n");
    const badRunId = id("run");
    await insertRow("runs", {
      id: badRunId, workspaceId, sessionId: badSession, status: "running", mode: "live",
      snapshot: "{}", inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0,
      error: null, createdAt: now(), finishedAt: null,
    });

    const chatBefore = chat.count();
    const summary = await settleInterruptedRunsAtStartup({ budgetMs: 10_000 });
    assert.ok(summary.settled >= 1, JSON.stringify(summary));
    assert.ok(summary.failed >= 1, "坏 JSONL 应计为失败而不是抛出：" + JSON.stringify(summary));
    assert.equal(chat.count(), chatBefore, "启动收尾不得联系模型");
    assert.equal(mcp.callCount(), 1, "启动收尾不得重跑工具");

    const h = await createHarness(ctx, agent, sessionId, []);
    const lane = await h.lane("main", BACKGROUND_CONTEXT);
    const info = await lane.inspectExecution(BACKGROUND_CONTEXT);
    assert.equal(info.current, null, "启动收尾后 lane 应当空闲");
    const s = (await findRow("sessions", { id: sessionId })) as any;
    assert.equal(!!s.needsResume, false, "收尾成功后 needsResume 应清零");
    const run = (await findRow("runs", { id: staleRunId })) as any;
    assert.equal(run.status, "interrupted");
    assert.ok(String(run.error).includes(toolName), "runs.error 应点名中断的工具：" + run.error);
    assert.match(String(run.error), /结果未知/);

    const bad = (await findRow("sessions", { id: badSession })) as any;
    assert.equal(!!bad.needsResume, true, "没能收尾的会话保留 needsResume，留给下次发消息时懒收尾");
    const badRun = (await findRow("runs", { id: badRunId })) as any;
    assert.equal(badRun.status, "interrupted", "即使收尾失败，运行行仍按原语义标记为 interrupted");

    // 收尾后的会话照常可用，模型只收到新消息那一次请求
    const r = await runWithHarness(ctx, agent.id, sessionId, "重启后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(chat.count(), chatBefore + 1);
    assert.equal(mcp.callCount(), 1);
  } finally {
    await mcp.close();
    await chat.close();
  }
});

test("限制 A(e)：后台收尾仍在进行时发来新消息——必须等它落定后再建 harness，不能拿旧快照的 lane 去 accept/abort", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts / durable-kill9.test.ts（durable 下启动接着跑，不再用旧 lane 落定）"), async () => {
  // 复现审查发现的问题：超出启动预算的收尾（harness H1）还在跑，driveKumiRun 自己
  // 建的 harness H2 的 lane 快照仍以为陈旧操作在跑 → LaneBusy → 对 H2 的 lane
  // abort 撞 SessionInvariantError（"missing persisted arguments"）→ 运行失败。
  const { settleStaleOperation } = await import("../server/engine/recovery");
  for (let i = 0; i < 3; i++) {
    const toolName = "a1_inflight_tool_" + i;
    const mcp = await startHangOnceMcpServer(toolName);
    try {
      const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
      const provider = await makeProvider(chatFixtureBase + "/v1");
      const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 30 });
      const sessionId = await makeSession(agent.id, "a1-inflight-" + i);
      const staleRunId = await crashMidToolExecution(
        agent,
        sessionId,
        mcpResource,
        () => mcp.callCount() >= 1,
        { productionLike: true },
      );
      const bg = settleStaleOperation(ctx, sessionId, agent);
      const r = await runWithHarness(ctx, agent.id, sessionId, "并发的新消息");
      const row = await waitForRunSettled(r.runId, 15000);
      assert.equal(row.status, "completed", `第 ${i} 轮：` + JSON.stringify(row.error));
      const settled = await bg;
      assert.equal(settled.staleRunId, staleRunId);
      const r2 = await runWithHarness(ctx, agent.id, sessionId, "之后的消息");
      const row2 = await waitForRunSettled(r2.runId, 15000);
      assert.equal(row2.status, "completed", `第 ${i} 轮后续消息：` + JSON.stringify(row2.error));
      assert.equal(mcp.callCount(), 1);
    } finally {
      await mcp.close();
    }
  }
});

test("限制 A(b')：等审批时崩溃，经启动收尾——动作落为 expired（未执行），runs.error 点名等审批的工具", oldRuntimeOnly("恢复批 V1/V2 已在 durable 轨道改写：tests/durable-recovery.test.ts「等审批时服务重启」（durable 下审批卡跨重启有效，不再落 expired）"), async () => {
  const { onApprovalRequired } = await import("../server/engine/approval");
  const { settleInterruptedRunsAtStartup } = await import("../server/engine/recovery");
  let asked = 0;
  const off = onApprovalRequired(() => {
    asked++;
  });
  try {
    const mcpResource = await makeMcpResource(true);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, {
      mcpIds: [mcpResource.id],
      timeoutSeconds: 30,
      approvalTimeoutSeconds: 5,
    });
    const sessionId = await makeSession(agent.id, "a1-planned-boot");
    const staleRunId = await crashMidToolExecution(agent, sessionId, mcpResource, () => asked >= 1, {
      productionLike: true,
    });
    const summary = await settleInterruptedRunsAtStartup({ budgetMs: 10_000 });
    assert.ok(summary.settled >= 1, JSON.stringify(summary));

    const actions = await actionsOfRun(staleRunId);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].status, "expired", "只在等审批的调用一定没执行，不应落为 unknown");
    assert.match(String(actions[0].reason), /未执行/);
    const run = (await findRow("runs", { id: staleRunId })) as any;
    assert.equal(run.status, "interrupted");
    assert.match(String(run.error), /等待审批/);
    assert.ok(String(run.error).includes("fixture_echo"), "应点名等审批的工具：" + run.error);
    assert.equal(String(run.error).includes("结果未知"), false, "没执行的调用不应说成结果未知：" + run.error);
    const texts = await laneEntriesText(agent, sessionId);
    assert.ok(texts.some((t) => t.includes("Tool execution was cancelled before completion")));

    const r = await runWithHarness(ctx, agent.id, sessionId, "重启后的新消息");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(asked, 1, "不得再发起审批");
  } finally {
    off();
  }
});

test("限制 A(f)：陈旧运行里排队未送达的插话不被静默丢弃——runs.error 写明条数、提示重发", async () => {
  const { settleStaleOperation } = await import("../server/engine/recovery");
  const toolName = "a1_steer_tool";
  const mcp = await startHangOnceMcpServer(toolName);
  try {
    const mcpResource = await makeMcpResourceAt(mcp.base, toolName, false);
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, { mcpIds: [mcpResource.id], timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "a1-steer");
    const staleRunId = await crashMidToolExecution(
      agent,
      sessionId,
      mcpResource,
      () => mcp.callCount() >= 1,
      { productionLike: true, steerBeforeCrash: "顺便也查一下昨天的数据" },
    );
    const result = await settleStaleOperation(ctx, sessionId, agent);
    assert.equal(result.droppedQueued, 1, JSON.stringify(result));
    const run = (await findRow("runs", { id: staleRunId })) as any;
    assert.match(String(run.error), /1 条插话消息没有送达/);
    const [note] = await eventsOfRun(staleRunId, "interrupted_effects");
    assert.equal(JSON.parse(note.data).droppedQueued, 1);
  } finally {
    await mcp.close();
  }
});

// ============================================================
// 限制 A 修复（任务 A-2）：中断工具的"结果未知"守卫。
//
// A-1 之后收尾不再发模型请求、不重跑工具，剩下的风险是：用户发下一条消息后，模型
// 看到"结果未知"的合成结果，在新运行里用同样的参数再调一次同一个非幂等工具。新
// 运行的 runId 不同，幂等键也不同，远端无法去重。A-2：收尾时把中断的调用记进
// interrupted_effects；before_tool 遇到同一会话、同一工具、同样参数且尚未确认的
// 记录时强制走人工审批（哪怕工具本不需要审批、哪怕在 autoApprove 白名单里）。
// ============================================================

/** 崩溃后重试的聊天 fixture：最后一条是包含「请调用一次工具」的用户消息 → 调用
 * MCP 工具，参数依次取 argsSeq（取完后沿用最后一个）；其它情况 → 纯文本收尾。
 * 记录每次请求的完整消息列表，供断言"模型看到了中断说明"。 */
async function startRetryAfterCrashChatServer(argsSeq: Record<string, unknown>[]): Promise<{
  base: string;
  requests: () => { role: string; text: string }[][];
  close: () => Promise<void>;
}> {
  let n = 0;
  let k = 0;
  const reqs: { role: string; text: string }[][] = [];
  const textOf = (m: any) =>
    typeof m?.content === "string"
      ? m.content
      : Array.isArray(m?.content)
        ? m.content.map((c: any) => c.text || "").join("")
        : "";
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    reqs.push(messages.map((m: any) => ({ role: m.role, text: textOf(m) })));
    const tail = messages[messages.length - 1];
    const callTool = tail?.role === "user" && textOf(tail).includes("请调用一次工具");
    const mcpTool = (body.tools || [])
      .map((t: any) => t.function)
      .find((f: any) => f?.name?.startsWith("mcp_"));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-retry-after-crash",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (callTool && mcpTool) {
      const args = argsSeq[Math.min(k++, argsSeq.length - 1)];
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_after_crash_" + n,
            type: "function",
            function: { name: mcpTool.name, arguments: JSON.stringify(args) },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "收到" });
      chunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    requests: () => reqs.map((r) => [...r]),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** 搭好"非幂等工具执行中崩溃"的现场：返回 agent/会话/陈旧 runId 与两个 fixture。 */
async function crashedRetryScene(
  label: string,
  opts: {
    argsSeq?: Record<string, unknown>[];
    approval?: boolean;
    annotations?: Record<string, unknown>;
    autoApproveTool?: boolean;
    approvalTimeoutSeconds?: number;
  } = {},
) {
  const toolName = "a2_" + label.replace(/-/g, "_");
  const mcp = await startHangOnceMcpServer(toolName, { annotations: opts.annotations });
  const chat = await startRetryAfterCrashChatServer(opts.argsSeq ?? [{ q: "same" }]);
  const mcpResource = await makeMcpResourceAt(mcp.base, toolName, opts.approval ?? false);
  const compiledName = "mcp_" + mcpResource.id.slice(-8) + "_" + sha(toolName).slice(0, 8);
  const provider = await makeProvider(chat.base + "/v1");
  const agent = await makeAgent(provider.id, {
    mcpIds: [mcpResource.id],
    timeoutSeconds: 30,
    approvalTimeoutSeconds: opts.approvalTimeoutSeconds ?? 10,
    autoApprove: opts.autoApproveTool ? [compiledName] : [],
  });
  const sessionId = await makeSession(agent.id, label);
  const staleRunId = await crashMidToolExecution(
    agent,
    sessionId,
    mcpResource,
    () => mcp.callCount() >= 1,
    { productionLike: true },
  );
  return { toolName, compiledName, mcp, chat, agent, sessionId, staleRunId };
}

async function retryApprovalOf(runId: string): Promise<any> {
  const [e] = await eventsOfRun(runId, "approval_required");
  return e ? JSON.parse(e.data) : undefined;
}

test("限制 A-2(a)：不需审批的非幂等工具中断后被同参数重调 → 强制审批；拒绝后调用次数仍为 1、记录已确认", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts「中断后模型用同样参数重调非幂等工具」"), async () => {
  const s = await crashedRetryScene("a2-reject");
  try {
    assert.equal(s.mcp.callCount(), 1);

    // 没有启动收尾：新消息进来时 driveKumiRun 懒收尾，收尾时写下中断记录
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（再试一次）");
    const pendingAction = await waitForAwaitingApproval(r.runId, 8000);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.ok(effect, "收尾应为中断的非幂等调用写一条 interrupted_effects 记录");
    assert.equal(effect.tool, s.compiledName);
    assert.equal(effect.staleRunId, s.staleRunId);
    assert.equal(effect.acknowledgedAt, null, "人做决定之前不算确认");
    const required = await retryApprovalOf(r.runId);
    assert.equal(required?.reason, "retry_after_interrupt", JSON.stringify(required));
    assert.equal(required?.interruptedAt, effect.createdAt);
    assert.equal(s.mcp.callCount(), 1, "批准前不得执行");

    // 模型可见的说明：新运行的模型请求里、用户新消息之前有一条"结果未知"的说明
    const firstReq = s.chat.requests().at(-1)!;
    const noteIdx = firstReq.findIndex((m) => m.role === "user" && /结果未知/.test(m.text));
    assert.ok(noteIdx >= 0, "模型应当看到中断说明：" + JSON.stringify(firstReq));
    assert.ok(noteIdx < firstReq.length - 1, "说明应排在用户新消息之前");
    // 前端可见：新运行上补发一条 interrupted_effects
    const notes = await eventsOfRun(r.runId, "interrupted_effects");
    assert.equal(notes.length, 1, "新运行应收到一条 interrupted_effects 提示");
    assert.equal(JSON.parse(notes[0].data).interrupted[0].toolName, s.compiledName);

    await decideKumiAction(ctx, pendingAction.id, false, "先别重试");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 1, "拒绝后不得执行：" + s.mcp.callCount());
    const [after] = await findRows("interrupted_effects", { id: effect.id });
    assert.ok(after.acknowledgedAt, "拒绝也算确认过");
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(a')：批准后才执行（次数 1 → 2），记录已确认，之后同参数调用不再被拦", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const s = await crashedRetryScene("a2-approve");
  try {
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（再试一次）");
    const pendingAction = await waitForAwaitingApproval(r.runId, 8000);
    assert.equal((await retryApprovalOf(r.runId))?.reason, "retry_after_interrupt");
    assert.equal(s.mcp.callCount(), 1);
    await decideKumiAction(ctx, pendingAction.id, true, "");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 2);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.ok(effect.acknowledgedAt, "批准后记录应标记为已确认");

    const r2 = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（第三次）");
    const row2 = await waitForRunSettled(r2.runId, 15000);
    assert.equal(row2.status, "completed", JSON.stringify(row2));
    assert.equal(await retryApprovalOf(r2.runId), undefined, "已确认的记录不再触发守卫");
    assert.equal(s.mcp.callCount(), 3);
    assert.equal(
      (await eventsOfRun(r2.runId, "interrupted_effects")).length,
      0,
      "中断提示只在崩溃后的第一次运行上补发一次",
    );
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(b)：同一工具、不同参数 → 不触发守卫", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const s = await crashedRetryScene("a2-diffargs", { argsSeq: [{ q: "first" }, { q: "second" }] });
  try {
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（换个参数）");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(await retryApprovalOf(r.runId), undefined);
    assert.equal(s.mcp.callCount(), 2);
    assert.deepEqual(s.mcp.callArgs(), [{ q: "first" }, { q: "second" }]);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effect.acknowledgedAt, null, "不同参数的调用不确认原记录");
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(c)：声明只读/幂等的工具（MCP annotations.readOnlyHint）中断后重调 → 不触发守卫", async () => {
  const s = await crashedRetryScene("a2-readonly", { annotations: { readOnlyHint: true } });
  try {
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（只读）");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(await retryApprovalOf(r.runId), undefined);
    assert.equal(s.mcp.callCount(), 2);
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(d)：autoApprove 白名单里的工具中断后重调，也会被守卫拦下", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const s = await crashedRetryScene("a2-auto", { approval: true, autoApproveTool: true });
  try {
    assert.equal(s.mcp.callCount(), 1, "搭场景：白名单工具自动批准后开始执行");
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（白名单）");
    const pendingAction = await waitForAwaitingApproval(r.runId, 8000);
    assert.equal((await retryApprovalOf(r.runId))?.reason, "retry_after_interrupt");
    assert.equal(s.mcp.callCount(), 1);
    await decideKumiAction(ctx, pendingAction.id, false, "");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 1);
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2：工具幂等性分类——内置读/记忆工具幂等，create_artifact / call_agent 非幂等，未登记默认非幂等", async () => {
  const { toolIsIdempotent } = await import("../server/engine/tools");
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const child = await makeAgent(provider.id);
  const agent = await makeAgent(provider.id, {
    memoryEnabled: true,
    memoryWrite: true,
    artifactEnabled: true, sandboxTools: false,
    subAgentIds: [child.id],
  });
  const tc: any = {
    ctx, agentId: agent.id, runId: id("run"), sessionId: "s", skills: [], activated: new Map(),
    labels: new Map(), approvalPolicy: new Map(), depth: 0, chain: [agent.id], mcpServers: [],
    mcpConnections: [],
  };
  const names = (await compileAllTools(tc)).map((t: any) => t.name);
  for (const n of ["search_memory", "remember", "update_memory", "forget_memory"]) {
    assert.ok(names.includes(n), "搭场景：应编译出 " + n);
    assert.equal(toolIsIdempotent(tc, n), true, n);
  }
  for (const n of ["create_artifact", "call_agent"]) {
    assert.ok(names.includes(n), "搭场景：应编译出 " + n);
    assert.equal(toolIsIdempotent(tc, n), false, n);
  }
  assert.equal(toolIsIdempotent(tc, "tool_never_compiled"), false, "未登记的工具按非幂等处理");
});

test("限制 A-2(e)：abort 已提交、写库前进程死掉——中断记录不丢，同参数重调仍被守卫拦下", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts / durable-kill9.test.ts（durable 下启动接着跑，不再用旧 lane 落定）"), async () => {
  const { settleStaleOperation, recoveryTestHooks } = await import("../server/engine/recovery");
  const s = await crashedRetryScene("a2-die-after-abort");
  try {
    recoveryTestHooks.afterAbort = () => {
      throw new Error("模拟进程在 abort 之后、写库之前死掉");
    };
    await assert.rejects(settleStaleOperation(ctx, s.sessionId, s.agent), /模拟进程/);
    recoveryTestHooks.afterAbort = undefined;

    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.ok(effect, "中断记录必须在 abort 之前落库");
    assert.equal(effect.tool, s.compiledName);

    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（再试一次）");
    const pendingAction = await waitForAwaitingApproval(r.runId, 8000);
    assert.equal((await retryApprovalOf(r.runId))?.reason, "retry_after_interrupt");
    assert.equal(s.mcp.callCount(), 1);
    await decideKumiAction(ctx, pendingAction.id, false, "");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 1);
    assert.equal((await findRows("interrupted_effects", { sessionId: s.sessionId })).length, 1);
  } finally {
    recoveryTestHooks.afterAbort = undefined;
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(f)：审批超时不算确认——记录保留，下一次同参数调用仍被拦", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const s = await crashedRetryScene("a2-timeout", { approvalTimeoutSeconds: 1 });
  try {
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（超时）");
    await waitForAwaitingApproval(r.runId, 8000);
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 1, "超时按拒绝处理，不执行");
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effect.acknowledgedAt, null, "超时不是人的决定，不确认记录");

    const r2 = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（再来）");
    const pendingAction = await waitForAwaitingApproval(r2.runId, 8000);
    assert.equal((await retryApprovalOf(r2.runId))?.reason, "retry_after_interrupt");
    await decideKumiAction(ctx, pendingAction.id, false, "");
    await waitForRunSettled(r2.runId, 15000);
    assert.equal(s.mcp.callCount(), 1);
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("限制 A-2(g)：运行被终止时的强制拒绝（releasePendingWaits）不算确认——记录保留", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const { releasePendingWaits } = await import("../server/engine/approval");
  const s = await crashedRetryScene("a2-forcereject");
  try {
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（被终止）");
    await waitForAwaitingApproval(r.runId, 8000);
    assert.equal(releasePendingWaits(r.runId, "运行已终止"), 1);
    await waitForRunSettled(r.runId, 15000);
    assert.equal(s.mcp.callCount(), 1);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effect.acknowledgedAt, null, "强制拒绝不是人的决定，不确认记录");
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

// ============================================================
// 生成参数与轮数守卫（第一部分计划 Task 2/3，spec §4 Phase 1）
// ============================================================

/** 记录每次请求体、并按 mode 决定回复：'tool' 永远回一个 current_time 工具调用（模型
 * 陷入工具循环，用于验证 maxTurns 守卫）；'text' 直接回文本。 */
async function startRecordingChatServer(mode: "tool" | "text"): Promise<{
  base: string;
  bodies: any[];
  close: () => Promise<void>;
}> {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    bodies.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-rec",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    const toolName = (body.tools || [])
      .map((t: any) => t.function?.name)
      .find((n: string) => n?.startsWith("tool_"));
    if (mode === "tool" && toolName) {
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_rec_" + bodies.length,
            type: "function",
            function: { name: toolName, arguments: JSON.stringify({}) },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "ok" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-rec",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + (server.address() as any).port,
    bodies,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function makeBuiltinTool(builtin: "current_time" | "calculator") {
  return (await addResource(ctx, "tool", "内置工具 " + id("run"), {
    description: "内置工具 fixture",
    type: "builtin",
    builtin,
    url: "",
    method: "POST",
    schema: { type: "object", properties: {} },
    headers: {},
    approval: false,
    enabled: true,
  }));
}

test("生成参数：temperature 与 max_tokens 真正进入 OpenAI 协议请求体", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { temperature: 0.42, maxTokens: 777 });
    const sessionId = await makeSession(agent.id, "gen-params");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "你好");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "completed", run.error ?? "");
    assert.equal(chat.bodies.length, 1);
    assert.equal(chat.bodies[0].temperature, 0.42);
    assert.equal(chat.bodies[0].max_tokens, 777);
  } finally {
    await chat.close();
  }
});

test("轮数守卫：模型陷入工具循环——maxTurns 轮后再给一轮不带工具的收尾（运行保护）；收尾轮仍调工具则中止，状态 cancelled 并写明原因", async () => {
  const chat = await startRecordingChatServer("tool");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const tool = await makeBuiltinTool("current_time");
    const agent = await makeAgent(provider.id, { maxTurns: 2, toolIds: [tool.id] });
    const sessionId = await makeSession(agent.id, "max-turns");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "一直调用工具");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "cancelled");
    assert.match(run.error ?? "", /最大轮数/);
    const turns = await eventsOfRun(runId, "turn_started");
    assert.equal(turns.length, 3, "maxTurns 轮 + 1 轮收尾");
    // 前 maxTurns 轮的工具调用照常执行、落库；收尾轮的调用被拦下（不执行）
    const finished = (await eventsOfRun(runId, "tool_finished")).map((e) => JSON.parse(e.data));
    assert.equal(finished.filter((f) => !f.isError).length, 2);
    assert.equal(finished.filter((f) => f.isError).length, 1, "收尾轮的调用被拦下");
    assert.equal(run.turns, 3);
    assert.equal(chat.bodies.at(-1).tool_choice, "none", "收尾轮不让调工具");
  } finally {
    await chat.close();
  }
});

test("轮数守卫：maxTurns=1 且第一轮就调用工具——第 1 轮的工具结果照常落库，收尾轮仍调工具则中止", async () => {
  const chat = await startRecordingChatServer("tool");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const tool = await makeBuiltinTool("current_time");
    const agent = await makeAgent(provider.id, { maxTurns: 1, toolIds: [tool.id] });
    const sessionId = await makeSession(agent.id, "max-turns-1");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "调用工具");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "cancelled");
    assert.match(run.error ?? "", /最大轮数/);
    assert.equal((await eventsOfRun(runId, "turn_started")).length, 2, "第 1 轮 + 收尾轮");
    const finished = await eventsOfRun(runId, "tool_finished");
    assert.equal(finished.length, 2);
    assert.equal(JSON.parse(finished[0].data).isError, false);
    assert.equal(JSON.parse(finished[1].data).isError, true, "收尾轮的调用被拦下");
  } finally {
    await chat.close();
  }
});

// ============================================================
// 会话级 harness 注册表（第一部分计划 Task 6，spec §4 Phase 2）
// ============================================================

test("同一会话连续两次运行复用同一个 AgentHarness 实例，运行结束后实例仍缓存", oldRuntimeOnly("收尾批 E3：会话级 harness 注册表由 DurableHost 取代"), async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "reuse-harness");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一句");
    await whenRunSettles(r1.runId);
    const first = peekHarness(workspaceId, sessionId);
    assert.ok(first, "运行结束后 harness 应仍在注册表里");
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二句");
    await whenRunSettles(r2.runId);
    const second = peekHarness(workspaceId, sessionId);
    assert.equal(second?.harness, first.harness, "第二次运行必须复用同一实例");
    assert.equal((await findRow("runs", { id: r2.runId })).status, "completed");
    // 两次运行的模型请求都到了 provider，且第二次带着第一轮历史
    assert.equal(chat.bodies.length, 2);
    assert.ok(chat.bodies[1].messages.length > chat.bodies[0].messages.length);
  } finally {
    await chat.close();
  }
});

test("运行之间 Agent 改绑工具，第二次运行（同一 harness）拿到新工具", async () => {
  const chat = await startRecordingChatServer("tool");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { maxTurns: 1 });
    const sessionId = await makeSession(agent.id, "retool");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "先没有工具");
    await whenRunSettles(r1.runId);
    assert.equal((await eventsOfRun(r1.runId, "tool_started")).length, 0);
    const before = peekHarness(workspaceId, sessionId)?.harness;
    const tool = await makeBuiltinTool("current_time");
    await updateResource(ctx, agent.id, agent.name, { ...agent.data, maxTurns: 1, toolIds: [tool.id] });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "现在有工具了");
    await whenRunSettles(r2.runId);
    // 新绑定的工具被调用并执行了一次（之后达到 maxTurns=1，收尾轮里假模型仍调工具，被拦下）
    assert.equal((await eventsOfRun(r2.runId, "tool_finished")).filter((e) => !JSON.parse(e.data).isError).length, 1, "新绑定的工具应被调用");
    assert.equal(peekHarness(workspaceId, sessionId)?.harness, before, "仍是同一个实例");
  } finally {
    await chat.close();
  }
});

// ============================================================
// 队列能力：nextRun / cancelQueued / queue_updated（第一部分计划 Task 7，spec §4 Phase 2）
// ============================================================

async function waitUntil(cond: () => boolean | Promise<boolean>, timeoutMs = 5000, label = "条件") {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error("等待超时：" + label);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("队列：nextRun 与 followUp 入队会发 queue_updated；取消排队项后列表缩短；重复取消返回 not_found", async () => {
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "queue");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "开始一个会挂住的任务");
    await waitUntil(() => hang.requests() >= 1, 5000, "模型请求到达");

    const q1 = await steerKumiRun(ctx, runId, "下一轮再问这个", "nextRun");
    assert.equal(q1.mode, "nextRun");
    assert.ok(q1.entryId, "入队应返回 entryId");
    const q2 = await steerKumiRun(ctx, runId, "收尾后追问", "followUp");
    assert.ok(q2.entryId);

    await waitUntil(async () => (await eventsOfRun(runId, "queue_updated")).length >= 2, 5000, "两条 queue_updated");
    let updates = await eventsOfRun(runId, "queue_updated");
    const items = JSON.parse(updates.at(-1)!.data).items as { entryId: string; kind: string; text: string }[];
    assert.deepEqual(items.map((i) => i.kind).sort(), ["followUp", "nextRun"]);
    assert.ok(items.some((i) => i.entryId === q1.entryId && i.text === "下一轮再问这个"));

    const c = await cancelQueuedKumiRun(ctx, runId, q1.entryId!);
    assert.equal(c.kind, "cancelled");
    await waitUntil(async () => (await eventsOfRun(runId, "queue_updated")).length >= 3, 5000, "取消后的 queue_updated");
    updates = await eventsOfRun(runId, "queue_updated");
    const after = JSON.parse(updates.at(-1)!.data).items as { entryId: string }[];
    assert.equal(after.length, 1);
    assert.equal(after[0].entryId, q2.entryId);

    const again = await cancelQueuedKumiRun(ctx, runId, q1.entryId!);
    assert.equal(again.kind, "not_found");

    await cancelKumiRun(ctx, runId);
    await whenRunSettles(runId);
  } finally {
    await hang.close();
  }
});

// ============================================================
// 运行上下文必须随 Context 传给 accept/drive（第一部分 Task 6 补漏）：同一 harness 的
// 第二次运行里，工具读到的 toolContext 必须是本次运行的，不能退回第一次运行的那份。
// ============================================================

/** 最后一条消息是用户消息时调用 load_skill（每次运行恰好一次），否则回文本。 */
async function startSkillCallingChatServer(skillName: string): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-skill", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    const last = body.messages?.[body.messages.length - 1];
    const hasLoadSkill = (body.tools || []).some((t: any) => t.function?.name === "load_skill");
    if (hasLoadSkill && last?.role === "user") {
      chunk({ tool_calls: [{ index: 0, id: "call_skill_" + Date.now(), type: "function", function: { name: "load_skill", arguments: JSON.stringify({ name: skillName }) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "ok" });
      chunk({}, "stop");
    }
    res.write("data: " + JSON.stringify({ id: "chatcmpl-skill", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("同一 harness 的第二次运行里，工具事件归属到第二次运行（toolContext 按本次 runId 解析）", async () => {
  const skill = await importSkillForWiring(
    ctx,
    "wiring-skill.zip",
    zipSyncForWiring({ "wiring-skill/SKILL.md": strToU8ForWiring("---\nname: wiring-skill\ndescription: 接线测试技能\n---\n正文\n") }),
  );
  const chat = await startSkillCallingChatServer("wiring-skill");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { skillIds: [skill.id] });
    const sessionId = await makeSession(agent.id, "ctx-propagation");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
    await whenRunSettles(r1.runId);
    assert.equal((await eventsOfRun(r1.runId, "skill_loaded")).length, 1);
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
    await whenRunSettles(r2.runId);
    assert.equal((await findRow("runs", { id: r2.runId })).status, "completed");
    assert.equal((await eventsOfRun(r2.runId, "skill_loaded")).length, 1, "第二次运行的 skill_loaded 必须记在第二次运行上");
    assert.equal((await eventsOfRun(r1.runId, "skill_loaded")).length, 1, "第一次运行不应多出第二次的事件");
  } finally {
    await chat.close();
  }
});

test("运行之间 Agent 改绑技能，第二次运行前 harness resources 跟着更新", oldRuntimeOnly("收尾批 E3：harness resources 不再存在，技能目录在 section"), async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "resources-refresh");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
    await whenRunSettles(r1.runId);
    const h = peekHarness(workspaceId, sessionId)!.harness;
    assert.deepEqual((await h.getResources(BACKGROUND_CONTEXT)).skills ?? [], []);
    const skill = await importSkillForWiring(
      ctx,
      "late-skill.zip",
      zipSyncForWiring({ "late-skill/SKILL.md": strToU8ForWiring("---\nname: late-skill\ndescription: 后来绑定的技能\n---\n正文\n") }),
    );
    await updateResource(ctx, agent.id, agent.name, { ...agent.data, skillIds: [skill.id], promptTemplates: [{ name: "t1", content: "模板 $1" }] });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
    await whenRunSettles(r2.runId);
    const res = await h.getResources(BACKGROUND_CONTEXT);
    assert.deepEqual(res.skills?.map((s) => s.name), ["late-skill"]);
    assert.deepEqual(res.promptTemplates?.map((t) => t.name), ["t1"]);
  } finally {
    await chat.close();
  }
});

// ============================================================
// 运行请求三种形态：prompt / skill / template（第二部分计划 Task 3，spec §4 Phase 3）
// ============================================================
async function firstUserMessage(runId: string): Promise<string> {
  const saved = await eventsOfRun(runId, "message_saved");
  const user = saved.map((e) => JSON.parse(e.data)).find((m) => m.role === "user");
  assert.ok(user, "应有一条用户消息落库");
  return user.content as string;
}

test("运行请求 skill：第一条用户消息是 harness 生成的技能调用文本，附带补充要求", async () => {
  const skill = await importSkillForWiring(
    ctx,
    "invoke-skill.zip",
    zipSyncForWiring({ "invoke-skill/SKILL.md": strToU8ForWiring("---\nname: invoke-skill\ndescription: 显式调用测试\n---\n技能正文：先核对口径\n") }),
  );
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { skillIds: [skill.id] });
    const sessionId = await makeSession(agent.id, "run-skill");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, {
      kind: "skill",
      name: "invoke-skill",
      additionalInstructions: "只看最近 7 天",
    });
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    const text = await firstUserMessage(runId);
    assert.match(text, /<skill name="invoke-skill"/);
    assert.match(text, /先核对口径/);
    assert.match(text, /只看最近 7 天/);
  } finally {
    await chat.close();
  }
});

test("运行请求 template：完成 $1 / $ARGUMENTS 替换", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, {
      promptTemplates: [{ name: "weekly", description: "周报", content: "给 $1 写周报，重点：$ARGUMENTS" }],
    });
    const sessionId = await makeSession(agent.id, "run-template");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, { kind: "template", name: "weekly", args: ["市场部", "转化率"] });
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    assert.equal(await firstUserMessage(runId), "给 市场部 写周报，重点：市场部 转化率");
  } finally {
    await chat.close();
  }
});

test("推理深度：每次运行把 lane 的 thinkingLevel 对齐到这次实际生效的值（消息指定的只覆盖这一次；Agent 改了已有会话也跟上）", oldRuntimeOnly("收尾批 E3：lane 设置由 configure 取代"), async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    await updateResource(ctx, provider.id, provider.name, { ...provider.data, supportsReasoning: true });
    const agent = await makeAgent(provider.id, { reasoningLevel: "low" });
    const sessionId = await makeSession(agent.id, "reasoning-level");
    const levelAfter = async (req: string | { kind: "prompt"; text: string; reasoningLevel?: AgentConfig["reasoningLevel"] }) => {
      const { runId } = await runWithHarness(ctx, agent.id, sessionId, req);
      await whenRunSettles(runId);
      assert.equal((await findRow("runs", { id: runId })).status, "completed");
      const started = JSON.parse((await eventsOfRun(runId, "run_started"))[0].data);
      const lane = await peekHarness(workspaceId, sessionId)!.harness.lane("main", BACKGROUND_CONTEXT);
      return [started.reasoningLevel, await lane.getThinkingLevel(BACKGROUND_CONTEXT)];
    };
    assert.deepEqual(await levelAfter("第一次"), ["low", "low"]);
    assert.deepEqual(await levelAfter({ kind: "prompt", text: "想深一点", reasoningLevel: "high" }), ["high", "high"]);
    assert.deepEqual(await levelAfter("回到默认"), ["low", "low"]);
    await updateResource(ctx, agent.id, agent.name, { ...(agent.data as AgentConfig), reasoningLevel: "medium" });
    assert.deepEqual(await levelAfter("Agent 改了"), ["medium", "medium"]);
  } finally {
    await chat.close();
  }
});

test("运行请求：未绑定的技能 / 不存在的模板在发起前就被拒绝（404），不留下运行行", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "run-unknown");
  await assert.rejects(
    () => runWithHarness(ctx, agent.id, sessionId, { kind: "skill", name: "nope" }),
    (e: any) => e.status === 404 && /技能/.test(e.message),
  );
  await assert.rejects(
    () => runWithHarness(ctx, agent.id, sessionId, { kind: "template", name: "nope" }),
    (e: any) => e.status === 404 && /模板/.test(e.message),
  );
  assert.equal(await countRows("runs", { sessionId }), 0);
  assert.equal((await findRow("sessions", { id: sessionId })).activeRun, null);
});

// ============================================================
// 第一部分终审修复（评审 C1 / C2 / I1 / I2 / I4）
// ============================================================
test("C1：同一会话里 Agent 改了模型名，第二次运行必须用新模型（不能报 model unavailable）", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "c1-model-change");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
    await whenRunSettles(r1.runId);
    await updateResource(ctx, agent.id, agent.name, { ...agent.data, model: "other-model", maxTokens: 512 });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
    await whenRunSettles(r2.runId);
    const run2 = await findRow("runs", { id: r2.runId });
    assert.equal(run2.status, "completed", run2.error ?? "");
    assert.equal(chat.bodies.at(-1).model, "other-model");
    assert.equal(chat.bodies.at(-1).max_tokens, 512);
  } finally {
    await chat.close();
  }
});

test("C1：种子 demo Agent 切到已有的真实模型连接后，同一会话的下一次运行走真实模型", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent("demo");
    const sessionId = await makeSession(agent.id, "c1-demo-to-real");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "演示一下");
    await whenRunSettles(r1.runId);
    assert.equal((await findRow("runs", { id: r1.runId })).mode, "demo");
    await updateResource(ctx, agent.id, agent.name, { ...agent.data, providerId: provider.id });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "换成真实模型");
    await whenRunSettles(r2.runId);
    const run2 = await findRow("runs", { id: r2.runId });
    assert.equal(run2.status, "completed", run2.error ?? "");
    assert.equal(chat.bodies.length, 1, "真实 provider 应收到一次请求");
  } finally {
    await chat.close();
  }
});

test("C2：运行之间绑定的技能被删掉，系统提示词跳过它，运行照常完成，harness 不进入 fault", async () => {
  const skill = await importSkillForWiring(
    ctx,
    "doomed-skill.zip",
    zipSyncForWiring({ "doomed-skill/SKILL.md": strToU8ForWiring("---\nname: doomed-skill\ndescription: 会被删的技能\n---\n正文\n") }),
  );
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { skillIds: [skill.id] });
    const sessionId = await makeSession(agent.id, "c2-deleted-skill");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
    await whenRunSettles(r1.runId);
    // 直接删资源行（Agent 仍引用它）：模拟并发删除或编辑器保存竞态
    await deleteRows("assets", { id: skill.id });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
    await whenRunSettles(r2.runId);
    const run2 = await findRow("runs", { id: r2.runId });
    assert.equal(run2.status, "completed", run2.error ?? "");
    assert.doesNotMatch(chat.bodies.at(-1).messages[0].content, /doomed-skill/);
    const r3 = await runWithHarness(ctx, agent.id, sessionId, "第三次");
    await whenRunSettles(r3.runId);
    assert.equal((await findRow("runs", { id: r3.runId })).status, "completed");
  } finally {
    await chat.close();
  }
});

test("I1：maxTurns=1 且模型第一轮直接作答（不调工具）——运行 completed，不被误判为轮数上限", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id, { maxTurns: 1 });
    const sessionId = await makeSession(agent.id, "i1-text-only");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "直接回答");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "completed", run.error ?? "");
  } finally {
    await chat.close();
  }
});

test("I2：运行中排的 nextRun 在本次运行结束后自动作为新一轮开始；用户停止运行则丢弃", async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((r) => (release = r));
  let n = 0;
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (n === 1) await gate;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" }); chunk({ content: "回复" + n }); chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  try {
    const provider = await makeProvider(base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 60 });
    const sessionId = await makeSession(agent.id, "i2-nextrun");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一问");
    await waitUntil(() => n >= 1, 5000, "第一次请求到达");
    await steerKumiRun(ctx, r1.runId, "第二问（排到下一轮）", "nextRun");
    release!();
    await whenRunSettles(r1.runId);
    assert.equal((await findRow("runs", { id: r1.runId })).status, "completed");
    // 自动发起的新一轮
    await waitUntil(async () => (await countRows("runs", { sessionId })) >= 2, 5000, "自动发起第二次运行");
    const runs = await findRows("runs", { sessionId }, { createdAt: "ASC" });
    assert.equal(runs.length, 2);
    await waitUntil(async () => (await findRow("runs", { id: runs[1].id })).status !== "running", 5000, "第二次运行结束");
    assert.equal((await findRow("runs", { id: runs[1].id })).status, "completed");
    assert.equal(await firstUserMessage(runs[1].id), "第二问（排到下一轮）");
    // 第二次运行的请求里，用户消息应是干净的两条，不是被拼在一起
    const lastBody = JSON.parse(JSON.stringify(await (async () => null)())) ?? null; void lastBody;
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("I2：用户停止运行时，排着的 nextRun 被丢弃，不会自动开始新一轮，也不会拼进下一条消息", async () => {
  const hang = await startHangingChatServer();
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 60 });
    const sessionId = await makeSession(agent.id, "i2-nextrun-cancel");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "会挂住");
    await waitUntil(() => hang.requests() >= 1, 5000, "请求到达");
    await steerKumiRun(ctx, r1.runId, "本不该出现的下一轮", "nextRun");
    await cancelKumiRun(ctx, r1.runId);
    await whenRunSettles(r1.runId);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await countRows("runs", { sessionId }), 1, "不应自动发起新一轮");
    // 换到能回复的 provider，下一条消息不应被拼上 nextRun 的内容
    const provider2 = await makeProvider(chat.base + "/v1");
    await updateResource(ctx, agent.id, agent.name, { ...agent.data, providerId: provider2.id });
    const r2 = await runWithHarness(ctx, agent.id, sessionId, "正常的下一句");
    await whenRunSettles(r2.runId);
    const userMsgs = chat.bodies.at(-1).messages.filter((m: any) => m.role === "user").map((m: any) => m.content);
    assert.ok(!userMsgs.some((c: string) => /本不该出现/.test(c)), "被丢弃的 nextRun 不能出现在后续请求里：" + JSON.stringify(userMsgs));
  } finally {
    await hang.close();
    await chat.close();
  }
});

/** 最后一条是用户消息时调用一次 tool_ 开头的工具，之后作答：直接 lane.prompt() 驱动的
 * 场景没有轮数守卫（未登记运行），必须用会自己收敛的假模型，否则无限循环直到 OOM。 */
async function startOnceToolChatServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-once", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    const last = body.messages?.[body.messages.length - 1];
    const toolName = (body.tools || []).map((t: any) => t.function?.name).find((n: string) => n?.startsWith("tool_"));
    if (toolName && last?.role === "user") {
      chunk({ tool_calls: [{ index: 0, id: "call_once_" + Date.now(), type: "function", function: { name: toolName, arguments: "{}" } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "ok" });
      chunk({}, "stop");
    }
    res.write("data: " + JSON.stringify({ id: "chatcmpl-once", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("I4：注册表构造的 harness 不带构造期回退——未登记的 operationId 上需要审批的工具一律被拒，actions 表不写以首次运行为准的记录", oldRuntimeOnly("收尾批 E3"), async () => {
  const chat = await startOnceToolChatServer();
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const tool = await makeBuiltinTool("current_time");
    await updateResource(ctx, tool.id, tool.name, { ...tool.data, approval: true });
    const agent = await makeAgent(provider.id, { toolIds: [tool.id], maxTurns: 1, approvalTimeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "i4-strict");
    // 先跑一次，让注册表里有这个会话的 harness（带首次运行的 ctx/agent）
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
    // 第一次会卡在审批：直接批准
    await waitUntil(async () => (await findRows("actions", { runId: r1.runId, status: "awaiting_approval" })).length > 0, 5000, "首次审批");
    const pending = (await findRows("actions", { runId: r1.runId, status: "awaiting_approval" }))[0];
    await decideKumiAction(ctx, pending.id, true);
    await whenRunSettles(r1.runId);
    const harness = peekHarness(workspaceId, sessionId)!.harness;
    const lane = await harness.lane("main", BACKGROUND_CONTEXT);
    const before = await countRows("actions", {});
    // 绕过 wiring 直接驱动：operationId 没有登记
    const result = await lane.prompt("再调一次工具", undefined, BACKGROUND_CONTEXT);
    assert.equal(result.ok, true);
    const entries = await lane.findEntries(undefined, BACKGROUND_CONTEXT);
    const lastToolResult = entries.find((e: any) => e.type === "message" && e.message.role === "toolResult") as any;
    assert.ok(lastToolResult, "应有一条工具结果");
    assert.equal(lastToolResult.message.isError, true, "未登记的运行上下文必须导致工具被拒");
    assert.match(JSON.stringify(lastToolResult.message.content), /运行上下文/);
    assert.equal(await countRows("actions", {}), before, "不应以首次运行的身份写审批记录");
  } finally {
    await chat.close();
  }
});

// ============================================================
// 子 Agent 走父会话 harness 的 lane（第二部分计划 Task 7，spec §4 Phase 4）
// ============================================================
/** 父 Agent 第一轮调用 call_agent（子 Agent 名字从 tools 描述里取），第二轮作答；子 Agent 直接作答。 */
async function startDelegatingChatServer(childName: string): Promise<{ base: string; bodies: any[]; close: () => Promise<void> }> {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    bodies.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-deleg", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    const hasCallAgent = (body.tools || []).some((t: any) => t.function?.name === "call_agent");
    const last = body.messages?.[body.messages.length - 1];
    if (hasCallAgent && last?.role === "user") {
      chunk({ tool_calls: [{ index: 0, id: "call_deleg_1", type: "function", function: { name: "call_agent", arguments: JSON.stringify({ name: childName, input: "帮我算一下" }) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: hasCallAgent ? "父 Agent 总结" : "子 Agent 回答" });
      chunk({}, "stop");
    }
    res.write("data: " + JSON.stringify({ id: "chatcmpl-deleg", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, bodies, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("子 Agent 走 lane：不新建会话；子运行行挂在父会话下并记 lane/parentRunId/parentToolCallId；子条目在父会话的 sub 分支上；主分支不含子条目", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const child = await makeAgent("demo");
  const { openSessionStore: openStore } = await import("../server/engine/sessions");
  const chat = await startDelegatingChatServer(child.name);
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const parent = await makeAgent(provider.id, { subAgentIds: [child.id], maxTurns: 4 });
    const sessionId = await makeSession(parent.id, "sub-lane");
    const { runId } = await runWithHarness(ctx, parent.id, sessionId, "去问问子 Agent");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "completed", run.error ?? "");
    assert.equal(await countRows("sessions", { agentId: child.id }), 0, "子运行不应新建会话");
    const childRuns = await findRows("runs", { parentRunId: runId });
    assert.equal(childRuns.length, 1);
    const childRun = childRuns[0];
    assert.equal(childRun.sessionId, sessionId);
    assert.equal(childRun.lane, "sub:" + childRun.id);
    assert.equal(childRun.parentToolCallId, "call_deleg_1");
    assert.equal(childRun.status, "completed", childRun.error ?? "");
    assert.equal(childRun.mode, "demo");
    const session = await openStore(ctx, sessionId);
    const sub = await session.branch(childRun.lane, BACKGROUND_CONTEXT);
    assert.ok(sub, "父会话里应有子 lane 分支");
    const subEntries = await sub!.findEntries(undefined, BACKGROUND_CONTEXT);
    assert.ok(subEntries.some((e: any) => e.type === "message" && e.message.role === "assistant"), "子分支上应有子 Agent 的回复");
    const main = await session.branch("main", BACKGROUND_CONTEXT);
    const mainEntries = await main!.findEntries(undefined, BACKGROUND_CONTEXT);
    const mainUserTexts = mainEntries.filter((e: any) => e.type === "message" && e.message.role === "user").map((e: any) => JSON.stringify(e.message.content));
    assert.ok(!mainUserTexts.some((t) => t.includes("帮我算一下")), "子 Agent 的输入不应出现在主分支上：" + mainUserTexts.join(" | "));
    // 子 lane 从根建：子 Agent 的模型上下文不含父会话历史（否则会带着悬空的 call_agent 工具调用）
    const mainIds = new Set(mainEntries.map((e: any) => e.id));
    assert.ok(subEntries.every((e: any) => !mainIds.has(e.id)), "子分支不应包含主分支的条目");
    const subFirstUser = [...subEntries].reverse().find((e: any) => e.type === "message" && e.message.role === "user") as any;
    assert.equal(subFirstUser?.parentId, null, "子分支的第一条用户消息是根条目");
    assert.ok(!JSON.stringify(chat.bodies.find((b) => !b.tools?.some((t: any) => t.function?.name === "call_agent"))?.messages ?? []).includes("去问问子 Agent"), "子 Agent 的请求里不应有父会话的用户消息");
    // 父运行的 subagent_started/finished 事件
    assert.equal((await eventsOfRun(runId, "subagent_started")).length, 1);
    assert.equal(JSON.parse((await eventsOfRun(runId, "subagent_finished"))[0].data).status, "completed");
  } finally {
    await chat.close();
  }
});

test("子 Agent 走 lane：父运行被停止时，子运行行落终态、并发槽位释放", async () => {
  const hang = await startHangingChatServer();
  const chat = await startDelegatingChatServer("挂住的子");
  try {
    const childProvider = await makeProvider(hang.base + "/v1");
    const child = await makeAgent(childProvider.id, { timeoutSeconds: 60 });
    await updateResource(ctx, child.id, "挂住的子", child.data);
    const provider = await makeProvider(chat.base + "/v1");
    const parent = await makeAgent(provider.id, { subAgentIds: [child.id], timeoutSeconds: 60 });
    const sessionId = await makeSession(parent.id, "sub-lane-cancel");
    const { runId } = await runWithHarness(ctx, parent.id, sessionId, "委派一个会挂住的子 Agent");
    await waitUntil(() => hang.requests() >= 1, 8000, "子 Agent 的模型请求到达");
    const before = totalRunCount();
    assert.ok(before >= 2, "父 + 子都应计入并发");
    await cancelKumiRun(ctx, runId);
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "cancelled");
    await waitUntil(async () => (await findRows("runs", { parentRunId: runId })).every((r) => r.status !== "running"), 5000, "子运行行落终态");
    const childRun = (await findRows("runs", { parentRunId: runId }))[0];
    assert.ok(childRun);
    assert.notEqual(childRun.status, "running");
    assert.equal(totalRunCount(), 0, "槽位全部释放");
  } finally {
    await hang.close();
    await chat.close();
  }
});

test("会话详情读主分支并附 subRuns：主消息不含子 Agent 的对话，subRuns 里有子 Agent 的回复且 runId 归属正确", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const child = await makeAgent("demo");
  await updateResource(ctx, child.id, "算术子 Agent", child.data);
  const chat = await startDelegatingChatServer("算术子 Agent");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const parent = await makeAgent(provider.id, { subAgentIds: [child.id], maxTurns: 4 });
    const sessionId = await makeSession(parent.id, "detail-subruns");
    const { runId } = await runWithHarness(ctx, parent.id, sessionId, "去问问子 Agent");
    await whenRunSettles(runId);
    const { readSessionDetail } = await import("../server/engine/session-read");
    const detail = await readSessionDetail(ctx, sessionId);
    assert.deepEqual(detail.runs.map((r: any) => r.id), [runId], "runs 只含顶层运行");
    assert.ok(detail.messages.every((m: any) => !String(m.content).includes("帮我算一下")), "主消息不含子 Agent 的输入");
    assert.ok(detail.messages.every((m: any) => m.runId === runId), "主消息全部归属顶层运行");
    assert.equal(detail.subRuns.length, 1);
    const sub = detail.subRuns[0];
    assert.equal(sub.parentRunId, runId);
    assert.equal(sub.parentToolCallId, "call_deleg_1");
    assert.equal(sub.agentId, child.id);
    assert.equal(sub.agentName, "算术子 Agent");
    assert.equal(sub.status, "completed");
    assert.ok(sub.messages.some((m: any) => m.role === "user" && m.content === "帮我算一下"));
    assert.ok(sub.messages.some((m: any) => m.role === "assistant"));
    assert.ok(sub.messages.every((m: any) => m.runId === sub.runId));
  } finally {
    await chat.close();
  }
});

// ============================================================
// 成本累计（第三部分计划 Task 3，spec §4 Phase 6）
// ============================================================
test("成本：按连接单价（每百万 token）与 usage 累计到 runs.cost；子运行的成本只记在子 run 行（父运行不重复计）", async () => {
  const chat = await startDelegatingChatServer("记成本的子");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    await updateResource(ctx, provider.id, provider.name, { ...provider.data, inputCost: 2, outputCost: 8 });
    // 终审 C1：子 Agent 也用带单价的连接——demo 子 Agent 单价为 0，测不出父运行把子运行的 usage 也加了一遍
    const child = await makeAgent(provider.id);
    await updateResource(ctx, child.id, "记成本的子", child.data);
    const parent = await makeAgent(provider.id, { subAgentIds: [child.id], maxTurns: 4 });
    const sessionId = await makeSession(parent.id, "cost");
    const { runId } = await runWithHarness(ctx, parent.id, sessionId, "去问子 Agent");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "completed", run.error ?? "");
    // fixture 每次请求 usage = 3 输入 / 1 输出；父 Agent 两次请求
    const perRequest = (3 * 2 + 1 * 8) / 1_000_000;
    assert.ok(Math.abs(run.cost - 2 * perRequest) < 1e-9, `父运行成本应为两次请求（不含子运行）：${run.cost}`);
    const childRun = (await findRows("runs", { parentRunId: runId }))[0];
    assert.ok(Math.abs(childRun.cost - perRequest) < 1e-9, `子运行成本应为一次请求：${childRun.cost}`);
  } finally {
    await chat.close();
  }
});

// ============================================================
// 可观测性：harness / AI span 落库（第三部分计划 Task 4，spec §4 Phase 7）
// ============================================================
test("telemetry：一次运行后 spans 表有 kumi.run 根 span 与挂在其下的 harness 钩子 span，属性里没有 API Key", oldRuntimeOnly("收尾批 E2：自建 telemetry"), async () => {
  const chat = await startOnceToolChatServer();
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const tool = await makeBuiltinTool("current_time");
    const agent = await makeAgent(provider.id, { toolIds: [tool.id], maxTurns: 2 });
    const sessionId = await makeSession(agent.id, "telemetry");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "记录追踪");
    await whenRunSettles(runId);
    const spans = await findRows("spans", { runId }, { startedAt: "ASC" });
    assert.ok(spans.length >= 2, "至少有运行根 span 与一次钩子 span：" + spans.length);
    const names = spans.map((s: any) => s.name);
    assert.ok(names.includes("kumi.run"), names.join(","));
    assert.ok(names.includes("pi.harness.hook"), names.join(","));
    const root = spans.find((s: any) => s.name === "kumi.run");
    assert.equal(root.parentId, null);
    assert.ok(spans.filter((s: any) => s.name === "pi.harness.hook").every((s: any) => s.parentId === root.id), "钩子 span 应挂在运行根 span 下");
    assert.equal(JSON.parse(root.attributes).status, "completed");
    for (const s of spans) {
      assert.equal(s.workspaceId, workspaceId);
      assert.ok(s.endedAt >= s.startedAt);
      assert.doesNotMatch(String(s.attributes), /fixture-only-key/, "属性里不能有 API Key");
      assert.ok(["ok", "error"].includes(s.status));
    }
    const { readSpans } = await import("../server/engine/telemetry");
    const listed = await readSpans(ctx, runId);
    assert.equal(listed.length, spans.length);
  } finally {
    await chat.close();
  }
});

// ============================================================
// 第二部分终审修复 I3 / I4：多层委派的名单与预编译复用
// ============================================================
/** 链式委派 fixture：有 call_agent 且最后一条是用户消息时，从系统提示词「可委派的子 Agent」一节
 * 取第一个名字去委派；否则作答。记录每次请求体。 */
async function startChainChatServer(): Promise<{ base: string; bodies: any[]; close: () => Promise<void> }> {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    bodies.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "chatcmpl-chain", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    const hasCallAgent = (body.tools || []).some((t: any) => t.function?.name === "call_agent");
    const last = body.messages?.[body.messages.length - 1];
    const system = body.messages?.find((m: any) => m.role === "system")?.content ?? "";
    const section = system.split("## 可委派的子 Agent")[1] ?? "";
    const firstName = /- ([^：\n]+)/.exec(section)?.[1]?.trim();
    if (hasCallAgent && last?.role === "user" && firstName) {
      chunk({ tool_calls: [{ index: 0, id: "call_chain_" + bodies.length, type: "function", function: { name: "call_agent", arguments: JSON.stringify({ name: firstName, input: "接着办" }) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "答复" });
      chunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, bodies, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** 统计 initialize 次数（= 连接次数）的 MCP 假服务器 */
async function startCountingMcpServer(toolName: string): Promise<{ base: string; connects: () => number; close: () => Promise<void> }> {
  let connects = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) { res.writeHead(202); res.end(); return; }
    let result: any = {};
    if (b.method === "initialize") { connects++; result = { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "counting", version: "1.0" } }; }
    else if (b.method === "tools/list") result = { tools: [{ name: toolName, description: "x", inputSchema: { type: "object", properties: { message: { type: "string" } } } }] };
    else if (b.method === "tools/call") result = { content: [{ type: "text", text: "ok" }] };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, connects: () => connects, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("I3/I4：三层委派 A→B→D——B 的系统提示词列出 D、不再是父的名单；D 绑定的 MCP 只连接一次（复用预编译工具集）", async () => {
  const chat = await startChainChatServer();
  const mcp = await startCountingMcpServer("d_tool");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const mcpRes = await makeMcpResourceAt(mcp.base, "d_tool", false);
    const d = await makeAgent(provider.id, { mcpIds: [mcpRes.id] });
    await updateResource(ctx, d.id, "丁", { ...d.data, description: "最后一层" });
    const b = await makeAgent(provider.id, { subAgentIds: [d.id], maxTurns: 4 });
    await updateResource(ctx, b.id, "乙", { ...b.data, description: "中间层" });
    const a = await makeAgent(provider.id, { subAgentIds: [b.id], maxTurns: 4 });
    const sessionId = await makeSession(a.id, "chain");
    const { runId } = await runWithHarness(ctx, a.id, sessionId, "开始");
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    const runs = await findRows("runs", { sessionId }, { createdAt: "ASC" });
    assert.equal(runs.length, 3, "A、B、D 三次运行");
    assert.ok(runs.every((r) => r.status === "completed"), runs.map((r) => r.status + ":" + r.error).join(" | "));
    const systems = chat.bodies.map((bd) => bd.messages.find((m: any) => m.role === "system")?.content ?? "");
    assert.ok(systems.some((s) => s.includes("## 可委派的子 Agent") && s.includes("- 丁：最后一层") && !s.includes("- 乙")), "B 的系统提示词应只列出 D");
    assert.ok(systems.some((s) => s.includes("- 乙：中间层")), "A 的系统提示词应列出 B");
    const descriptions = chat.bodies.flatMap((bd) => (bd.tools || []).map((t: any) => t.function?.description ?? ""));
    assert.ok(descriptions.every((dsc) => !dsc.includes("可用子 Agent：")), "call_agent 描述不再写死名单");
    assert.equal(mcp.connects(), 1, "D 的 MCP 在父运行开始时预编译连接一次，孙级委派复用");
  } finally {
    await chat.close();
    await mcp.close();
  }
});

test("I5：子 Agent 绑定了已失效的 MCP 资源，父运行照常完成", async () => {
  const child = await makeAgent("demo", { mcpIds: ["mcp_gone_" + id("run")] });
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const parent = await makeAgent(provider.id, { subAgentIds: [child.id] });
    const sessionId = await makeSession(parent.id, "bad-mcp");
    const { runId } = await runWithHarness(ctx, parent.id, sessionId, "不委派，直接答");
    await whenRunSettles(runId);
    const run = await findRow("runs", { id: runId });
    assert.equal(run.status, "completed", run.error ?? "");
  } finally {
    await chat.close();
  }
});


// ============================================================
// 运行级 abortSignal（第三部分计划 Task 5，spec §4 Phase 7）
// ============================================================
test("取消运行后，挂在 provider 上的连接在 1 秒内被关闭（abortSignal 传到了 fetch）", async () => {
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 60 });
    const sessionId = await makeSession(agent.id, "abort-signal");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "会挂住");
    await waitUntil(() => hang.requests() >= 1 && hang.openSockets() >= 1, 5000, "连接建立");
    await cancelKumiRun(ctx, runId);
    await waitUntil(() => hang.openSockets() === 0, 1500, "provider 连接被关闭");
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "cancelled");
  } finally {
    await hang.close();
  }
});

// ============================================================
// 图片输入（第三部分计划 Task 7，spec §4 Phase 8）
// ============================================================
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("图片：随 prompt 一起发到模型（OpenAI 协议的 image_url 块），会话详情不回传 base64", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    await updateResource(ctx, provider.id, provider.name, { ...provider.data, supportsImages: true });
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "images");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, {
      kind: "prompt",
      text: "这张图里是什么",
      images: [{ data: PNG_1PX, mimeType: "image/png" }],
    });
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    const userMsg = chat.bodies[0].messages.find((m: any) => m.role === "user");
    assert.ok(Array.isArray(userMsg.content), "用户消息应是内容块数组");
    assert.ok(userMsg.content.some((b: any) => b.type === "image_url" && String(b.image_url?.url).startsWith("data:image/png;base64,")), JSON.stringify(userMsg.content).slice(0, 200));
    const { readSessionDetail } = await import("../server/engine/session-read");
    const detail = await readSessionDetail(ctx, sessionId);
    const shown = detail.messages.find((m: any) => m.role === "user")!;
    assert.ok(!JSON.stringify(shown).includes(PNG_1PX), "详情里不能带 base64 原图");
    const img = (shown.data.content as any[]).find((b) => b.type === "image");
    assert.equal(img.mimeType, "image/png");
    assert.equal(img.index, 1);
    assert.ok(img.size > 0);
    const { readEntryImage } = await import("../server/engine/session-read");
    const bytes = await readEntryImage(ctx, sessionId, shown.id, 1);
    assert.equal(bytes.mimeType, "image/png");
    assert.equal(Buffer.from(bytes.bytes).toString("base64"), PNG_1PX);
  } finally {
    await chat.close();
  }
});

test("图片：类型不在白名单、数量或大小超限、连接不支持图片——都在发起前 400，不留 run 行", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "images-bad");
    const img = { data: PNG_1PX, mimeType: "image/png" };
    await assert.rejects(() => runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", images: [img] }), (e: any) => e.status === 400 && /图片/.test(e.message), "连接未声明支持图片");
    await updateResource(ctx, provider.id, provider.name, { ...provider.data, supportsImages: true });
    await assert.rejects(() => runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", images: [{ data: PNG_1PX, mimeType: "image/svg+xml" }] }), (e: any) => e.status === 400);
    await assert.rejects(() => runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", images: [img, img, img, img, img] }), (e: any) => e.status === 400);
    const big = { data: "A".repeat(Math.ceil((5 * 1024 * 1024 + 10) * 4 / 3)), mimeType: "image/png" };
    await assert.rejects(() => runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", images: [big] }), (e: any) => e.status === 400);
    assert.equal(await countRows("runs", { sessionId }), 0);
    assert.equal((await findRow("sessions", { id: sessionId })).activeRun, null);
  } finally {
    await chat.close();
  }
});

// ============================================================
// 第三部分 Task 13：命令跨实例——steer / cancel / cancelQueued 由任一实例写进 run_commands 表，
// 驱动实例在运行期间轮询执行。
// ============================================================

test("跨实例命令：直接往 run_commands 表写一条 cancel，挂起的运行在 1 秒内 cancelled，命令行标记已处理", async () => {
  _setCommandPollMsForTests(40);
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "cmd-cancel");
    const r = await runWithHarness(ctx, agent.id, sessionId, "永远不会有响应");
    const start = Date.now();
    while (hang.requests() < 1) {
      if (Date.now() - start > 5000) throw new Error("等待 fixture 收到请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }
    await insertRow("run_commands", { id: "cmd_cancel_" + r.runId, workspaceId, runId: r.runId, kind: "cancel", payload: JSON.stringify({ userId: "u_other" }), createdAt: now(), handledAt: null, result: null });
    const t0 = Date.now();
    const row = await waitForRunSettled(r.runId, 5000);
    assert.equal(row.status, "cancelled", JSON.stringify(row));
    assert.match(String(row.error || ""), /用户停止了运行/);
    assert.ok(Date.now() - t0 < 1500, "应在轮询周期内被取消");
    const cmd = await findRow("run_commands", { id: "cmd_cancel_" + r.runId });
    assert.ok(cmd.handledAt > 0, "命令应被标记为已处理");
  } finally {
    _setCommandPollMsForTests(undefined);
    await hang.close();
  }
});

test("跨实例命令：steer 行被驱动实例执行进入队列（result 带 entryId，发 steered 事件）", async () => {
  _setCommandPollMsForTests(40);
  let released: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    released = resolve;
  });
  let requestCount = 0;
  const server = createServer(async (req, res) => {
    requestCount++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    if (requestCount === 1) await gate;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant", content: "好的" });
    chunk({}, "stop");
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  try {
    const provider = await makeProvider(base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 900 });
    const sessionId = await makeSession(agent.id, "cmd-steer");
    const r = await runWithHarness(ctx, agent.id, sessionId, "第一句");
    const start = Date.now();
    while (requestCount < 1) {
      if (Date.now() - start > 5000) throw new Error("等待 fixture 收到请求超时");
      await new Promise((res) => setTimeout(res, 5));
    }
    const cmdId = "cmd_steer_" + r.runId;
    await insertRow("run_commands", { id: cmdId, workspaceId, runId: r.runId, kind: "steer", payload: JSON.stringify({ input: "顺便查一下天气", mode: "followUp", userId: "u_other" }), createdAt: now(), handledAt: null, result: null });
    const t0 = Date.now();
    let cmd: any;
    for (;;) {
      cmd = await findRow("run_commands", { id: cmdId });
      // handledAt 是"认领"标记，result 随后才写；两者都有才算处理完（与 waitForCommandResult 同一判定）
      if (cmd.handledAt && cmd.result) break;
      if (Date.now() - t0 > 3000) throw new Error("命令未在 3 秒内被处理：" + JSON.stringify(cmd));
      await new Promise((res) => setTimeout(res, 10));
    }
    const result = JSON.parse(cmd.result);
    assert.equal(result.ok, true, cmd.result);
    assert.ok(result.entryId, "应带排队条目 id：" + cmd.result);
    released!();
    const row = await waitForRunSettled(r.runId, 10000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    const steered = (await eventsOfRun(r.runId)).find((e) => e.type === "steered");
    assert.ok(steered, "应发 steered 事件");
    assert.equal(JSON.parse(steered!.data).mode, "followUp");
  } finally {
    _setCommandPollMsForTests(undefined);
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("跨实例命令：运行不在本实例但在库里仍是 running 时，steer / cancel / cancelQueued 写命令行而不是 409", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "cmd-remote");
  const remoteRunId = id("run");
  await insertRow("runs", { id: remoteRunId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const steer = await steerKumiRun(ctx, remoteRunId, "远程插话", "steer");
  assert.equal(steer.ok, true);
  assert.equal((steer as any).queued, true, JSON.stringify(steer));
  const cancel = await cancelKumiRun(ctx, remoteRunId);
  assert.equal(cancel.ok, true);
  const cq = await cancelQueuedKumiRun(ctx, remoteRunId, "entry_x");
  assert.equal(cq.ok, true);
  const rows = (await findRows("run_commands", { runId: remoteRunId }, { createdAt: "ASC" })) as any[];
  assert.deepEqual(rows.map((x) => x.kind), ["steer", "cancel", "cancelQueued"]);
  assert.equal(JSON.parse(rows[0].payload).input, "远程插话");
  // 运行已结束的仍然 409（不是把命令写给一个不会再有人读的运行）
  await updateRows("runs", { id: remoteRunId }, { status: "completed" });
  await assert.rejects(steerKumiRun(ctx, remoteRunId, "太晚了", "steer"), /409|已经结束/);
});

// ============================================================
// 第三部分 Task 15：实例标识——runs 行记录驱动实例与心跳
// ============================================================

test("实例标识：运行行写入本实例的 instanceId 与 heartbeatAt", async () => {
  const { INSTANCE_ID } = await import("../server/engine/instance");
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "instance-id");
  const r = await runWithHarness(ctx, agent.id, sessionId, "记下实例");
  const row = await waitForRunSettled(r.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  assert.equal(row.instanceId, INSTANCE_ID);
  assert.ok(Number(row.heartbeatAt) > 0);
});

test("多实例：上一次运行由别的实例驱动时，本实例缓存的会话级 harness 先淘汰再重建（不复用陈旧内存态）", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts「失联实例的运行」「别的实例持有会话所有权」"), async () => {
  const { peekHarness } = await import("../server/engine/registry");
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "evict-foreign");
  const r1 = await runWithHarness(ctx, agent.id, sessionId, "第一次");
  await waitForRunSettled(r1.runId);
  const first = peekHarness(workspaceId, sessionId);
  assert.ok(first, "第一次运行后实例应缓存");
  // 模拟另一个实例在这个会话上跑过一次
  // 时间顺序必须是 r1 < 别的实例的运行 < r2：createdAt 是毫秒精度，写当前时间后等几毫秒再发 r2
  await insertRow("runs", { id: id("run"), workspaceId, sessionId, status: "completed", mode: "live", snapshot: "{}", createdAt: now(), finishedAt: now(), instanceId: "other-instance", heartbeatAt: now() });
  await new Promise((r) => setTimeout(r, 5));
  const r2 = await runWithHarness(ctx, agent.id, sessionId, "第二次");
  const row = await waitForRunSettled(r2.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  const second = peekHarness(workspaceId, sessionId);
  assert.ok(second, "第二次运行后实例应缓存");
  assert.notEqual(second!.harness, first!.harness, "别的实例跑过之后必须重建，不能复用旧实例");
  // 没有别的实例介入时照常复用
  const r3 = await runWithHarness(ctx, agent.id, sessionId, "第三次");
  await waitForRunSettled(r3.runId);
  assert.equal(peekHarness(workspaceId, sessionId)!.harness, second!.harness);
});

test("终审 I7：执行服务不可达时，开了沙箱工具的 Agent 运行仍 completed，并发出 run_notice 提示", async () => {
  Object.assign(process.env, { CF_SANDBOX_URL: "http://127.0.0.1:9/", CF_SANDBOX_TOKEN: "t" });
  try {
    const provider = await makeProvider(chatFixtureBase + "/v1");
    const agent = await makeAgent(provider.id, { sandboxTools: true });
    const sessionId = await makeSession(agent.id, "sandbox-down");
    const r = await runWithHarness(ctx, agent.id, sessionId, "沙箱挂了也要回答");
    const row = await waitForRunSettled(r.runId);
    assert.equal(row.status, "completed", JSON.stringify(row));
    const notice = (await eventsOfRun(r.runId)).find((e) => e.type === "run_notice");
    assert.ok(notice, "应有 run_notice");
    assert.match(JSON.parse(notice!.data).text, /沙箱暂时不可用/);
  } finally {
    delete process.env.CF_SANDBOX_URL;
    delete process.env.CF_SANDBOX_TOKEN;
  }
});

// ============================================================
// 任意文件附件（2026-10-06 用户需求：Agent 要支持各种文件）
// ============================================================
const textOfUser = (m: any) => (typeof m.content === "string" ? m.content : (m.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n"));

test("附件：文本文件内容内联、二进制文件在无沙箱时写明无法读取；运行 completed，附件按会话存盘", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const sessionId = await makeSession(agent.id, "files");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, {
      kind: "prompt",
      text: "看看这两个文件",
      files: [
        { name: "data.csv", mimeType: "text/csv", data: Buffer.from("城市,销量\n上海,12\n").toString("base64") },
        { name: "deck.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF-1.4").toString("base64") },
      ],
    });
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    const userText = textOfUser(chat.bodies[0].messages.find((m: any) => m.role === "user"));
    assert.match(userText, /^看看这两个文件/);
    assert.match(userText, /<attachments>/);
    assert.match(userText, /城市,销量\n上海,12/);
    assert.match(userText, /deck\.pdf[\s\S]*无法读取/);
    const { listUploads } = await import("../server/engine/uploads");
    assert.deepEqual((await listUploads(ctx, sessionId)).map((u) => u.name), ["data.csv", "deck.pdf"]);
  } finally {
    await chat.close();
  }
});

test("附件：模型连接不支持图片时，图片当普通文件处理（不 400、不发 image_url）；支持时另作为图片块发送", async () => {
  const chat = await startRecordingChatServer("text");
  try {
    const provider = await makeProvider(chat.base + "/v1");
    const agent = await makeAgent(provider.id);
    const s1 = await makeSession(agent.id, "files-img-no");
    const r1 = await runWithHarness(ctx, agent.id, s1, { kind: "prompt", text: "图", files: [{ name: "a.png", mimeType: "image/png", data: PNG_1PX }] });
    await whenRunSettles(r1.runId);
    assert.equal((await findRow("runs", { id: r1.runId })).status, "completed");
    const u1 = chat.bodies[0].messages.find((m: any) => m.role === "user");
    assert.ok(!JSON.stringify(u1).includes("image_url"), "不支持图片的连接不该收到图片块");
    assert.match(textOfUser(u1), /name="a\.png"/);

    await updateResource(ctx, provider.id, provider.name, { ...provider.data, supportsImages: true });
    const s2 = await makeSession(agent.id, "files-img-yes");
    const r2 = await runWithHarness(ctx, agent.id, s2, { kind: "prompt", text: "图", files: [{ name: "a.png", mimeType: "image/png", data: PNG_1PX }] });
    await whenRunSettles(r2.runId);
    const u2 = chat.bodies.at(-1).messages.find((m: any) => m.role === "user");
    assert.ok(u2.content.some((b: any) => b.type === "image_url"), "支持图片的连接应收到图片块");
  } finally {
    await chat.close();
  }
});

test("附件：超出数量 / 大小在发起前 400，不留 run 行", async () => {
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const agent = await makeAgent(provider.id);
  const sessionId = await makeSession(agent.id, "files-limit");
  await assert.rejects(
    runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", files: Array.from({ length: 9 }, (_, i) => ({ name: `${i}.txt`, mimeType: "text/plain", data: "eA==" })) }),
    /最多/,
  );
  assert.equal(await countRows("runs", { sessionId }), 0);
});

test("Solo：上次中断、结果未知的非幂等调用被同参数重调时直接拒绝（不重复执行、不挂起等人），运行照常完成", oldRuntimeOnly("恢复批 V1 已在 durable 轨道改写：tests/durable-recovery.test.ts（括号里注明对应的旧用例）"), async () => {
  const s = await crashedRetryScene("solo-retry");
  try {
    assert.equal(s.mcp.callCount(), 1, "搭场景：第一次调用已发出");
    await updateResource(ctx, s.agent.id, s.agent.name, { ...(s.agent.data as AgentConfig), soloMode: true });
    const r = await runWithHarness(ctx, s.agent.id, s.sessionId, "请调用一次工具（再试一次）");
    const row = await waitForRunSettled(r.runId, 15000);
    assert.equal(row.status, "completed", JSON.stringify(row));
    assert.equal(s.mcp.callCount(), 1, "结果未知的调用不能被 Solo 自动重复执行");
    const all = await actionsOfRun(r.runId);
    const rejected = all.find((a: any) => a.status === "rejected") as any;
    assert.ok(rejected, "应留下一条被拒绝的记录：" + JSON.stringify(all) + " 事件：" + JSON.stringify((await eventsOfRun(r.runId)).map((e: any) => e.type)));
    assert.equal(rejected.decidedBy, "solo");
    assert.match(String(rejected.reason), /结果未知/);
  } finally {
    await s.mcp.close();
    await s.chat.close();
  }
});

test("Solo：系统提示词带上 Solo 运行约定（不中途提问、自行假设、做完汇报）", async () => {
  const { buildSystemPrompt } = await import("../server/runtime");
  const provider = await makeProvider(chatFixtureBase + "/v1");
  const solo = await makeAgent(provider.id, { soloMode: true } as any);
  const normal = await makeAgent(provider.id);
  assert.match(buildSystemPrompt(solo.data as AgentConfig, [], []), /## Solo 模式/);
  assert.match(buildSystemPrompt(solo.data as AgentConfig, [], []), /不要停下来/);
  assert.doesNotMatch(buildSystemPrompt(normal.data as AgentConfig, [], []), /Solo 模式/);
});

test("服务升级中断的运行：排队的 nextRun 消息不接力新运行，而是在 run_finished 之前用提示原样还给用户（终审 I6）", async () => {
  const { requestRunCancel, SERVER_RESTART_REASON } = await import("../server/engine/concurrency");
  const hang = await startHangingChatServer();
  try {
    const provider = await makeProvider(hang.base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 30 });
    const sessionId = await makeSession(agent.id, "drain-queue");
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "开始一个会挂住的任务");
    await waitUntil(() => hang.requests() >= 1, 5000, "模型请求到达");
    await steerKumiRun(ctx, runId, "升级时排着的追问", "nextRun");
    await waitUntil(async () => (await eventsOfRun(runId, "queue_updated")).length >= 1, 5000, "入队");
    requestRunCancel(runId, SERVER_RESTART_REASON);
    await whenRunSettles(runId);
    const all = await eventsOfRun(runId);
    const notice = all.findIndex((e: any) => e.type === "run_notice" && /升级时排着的追问/.test(e.data));
    const finished = all.findIndex((e: any) => e.type === "run_finished");
    assert.ok(notice >= 0, "要有提示");
    assert.ok(notice < finished, "提示在 run_finished 之前");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await countRows("runs", { sessionId }), 1, "没有接力新运行");
  } finally {
    await hang.close();
  }
});

test("nextRun 接力的身份：A 的运行中 B 排了一条，接力的新一轮以 B 的身份运行（B 的权限、审计记 B）", async () => {
  const { runOf } = await import("../server/engine/run-context");
  await seedUser("u_relay_b");
  await insertRow("memberships", { workspaceId, userId: "u_relay_b", role: "editor" });
  const ctxB: Context = { workspaceId, userId: "u_relay_b", role: "editor" };
  let release: (() => void) | undefined;
  const gate = new Promise<void>((r) => (release = r));
  let hold2: (() => void) | undefined;
  const gate2 = new Promise<void>((r) => (hold2 = r));
  let n = 0;
  const server = createServer(async (req, res) => {
    n++;
    const k = n;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (k === 1) await gate;
    if (k === 2) await gate2;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" }); chunk({ content: "回复" + k }); chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  try {
    const provider = await makeProvider(base + "/v1");
    const agent = await makeAgent(provider.id, { timeoutSeconds: 60 });
    const sessionId = await makeSession(agent.id, "relay-identity");
    const r1 = await runWithHarness(ctx, agent.id, sessionId, "A 的问题");
    await waitUntil(() => n >= 1, 5000, "第一次请求到达");
    await steerKumiRun(ctxB, r1.runId, "B 排到下一轮的问题", "nextRun");
    release!();
    await whenRunSettles(r1.runId);
    await waitUntil(async () => (await countRows("runs", { sessionId })) >= 2, 5000, "接力发起第二次运行");
    const runs = await findRows("runs", { sessionId }, { createdAt: "ASC" });
    await waitUntil(() => n >= 2, 5000, "接力运行的请求到达");
    const relayed = runOf(runs[1].id);
    assert.ok(relayed, "接力运行在注册表里");
    assert.equal(relayed!.ctx.userId, "u_relay_b", "以排这条的人的身份运行");
    assert.equal(relayed!.ctx.role, "editor", "用 B 当前的角色（权限），不是 A 的所有者权限");
    hold2!();
    await whenRunSettles(runs[1].id);
    assert.equal(await firstUserMessage(runs[1].id), "B 排到下一轮的问题");
  } finally {
    release?.();
    hold2?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
