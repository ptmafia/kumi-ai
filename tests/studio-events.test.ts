import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-events-"));
// 与 tests/studio-harness.test.ts 一致：fixture 服务器跑在 127.0.0.1，需要显式放行
// safeFetch 的私有地址守卫。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { now, addResource } = await import("../server/store");
const { legacyDb: db } = await import("./helpers/db.ts");
// store 不再在 import 时建连接（ORM 迁移 Task 6-8），先 initDb 再碰任何表
await (await import("../server/db/data-source.ts")).initDb();
const { createHarness } = await import("../server/studio/harness");
const { subscribeLaneEvents } = await import("../server/studio/events");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

const workspaceId = "ws_studio_events_fixture";
(await db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Events Fixture",
  now(),
));
// 审批钩子（before_tool，见 server/studio/approval.ts:134）对 cookie 会话上下文会
// 重新查 memberships 表鉴权，需要一条真实的 users/memberships 行，否则任何工具调用
// 都会被拒（"你无权访问这个工作空间"），与 tests/studio-tools.test.ts 的
// makeMember() 做法一致。
(await db.prepare(
  "INSERT INTO users(id,email,name,password,createdAt) VALUES(?,?,?,?,?)",
).run("u_fixture", "u_fixture@example.com", "u_fixture", "x", now()));
(await db.prepare(
  "INSERT INTO memberships(workspaceId,userId,role) VALUES(?,?,?)",
).run(workspaceId, "u_fixture", "owner"));
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

// ---- fixture HTTP 服务器：按请求里的模式返回不同内容 ----
// mode 三选一：
//   "plain"      —— 正常文本回复
//   "tool-once"  —— 第一次请求要求模型调用一次固定工具，随后收尾
//   "overflow-once" —— 第一次请求返回一个能被 isContextOverflow() 识别的 400 错误
let fixture: Server;
let fixtureBase = "";
let mode: "plain" | "tool-once" | "overflow-once" = "plain";
let toolCalled = false;
let overflowSent = false;
// 摘要请求用 pi-agent-core 固定的 SUMMARIZATION_SYSTEM_PROMPT（见
// node_modules/@earendil-works/pi-agent-core/dist/harness/compaction/compaction.js:295，
// 开头是 "You are a context summarization assistant."），跟普通对话轮走同一个
// /v1/chat/completions 端点、同样 stream:true——只能靠系统提示词内容区分。开启
// 这个开关后，只让"摘要请求"这一类请求失败，普通对话轮照常成功，用来实测
// compaction_end 的 status==="failed" 分支。
let failCompactionSummary = false;
function isSummarizationRequest(body: any): boolean {
  const messages = body.messages || [];
  const sys = messages.find((m: any) => m.role === "system" || m.role === "developer");
  const text =
    typeof sys?.content === "string"
      ? sys.content
      : (sys?.content || []).map((x: any) => x.text || "").join("\n");
  return text.includes("context summarization assistant");
}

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
    if (failCompactionSummary && isSummarizationRequest(body)) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fixture 强制的摘要请求失败", type: "server_error" } }));
      return;
    }
    if (mode === "overflow-once" && !overflowSent) {
      overflowSent = true;
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "Your input exceeds the context window of this model.",
            type: "invalid_request_error",
          },
        }),
      );
      return;
    }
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
    if (mode === "tool-once" && !toolCalled) {
      toolCalled = true;
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_events_fixture",
            type: "function",
            function: { name: "get_fixed_string", arguments: "{}" },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      // 拆成两段 delta，制造至少两条 text_delta。
      chunk({ content: "这是第一段回复，" });
      chunk({ content: "这是第二段回复。" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-fixture",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  fixtureBase = "http://127.0.0.1:" + (fixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => fixture.close(() => r()));
});

let providerCounter = 0;
async function makeProvider(overrides: Partial<Record<string, unknown>> = {}) {
  providerCounter++;
  return (await addResource(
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
  ));
}

async function makeAgent(
  providerId: string,
  overrides: Partial<AgentConfig> = {},
) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手，负责验证 Harness 事件到 SSE 事件的映射。",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    status: "ready",
    ...overrides,
  };
  return await addResource(ctx, "agent", "Events fixture agent", cfg);
}

// 一个最简单的固定工具，供工具调用场景使用；与 spike-findings.md Q3 的最小可用
// AgentHarnessTool 写法一致。
const fixedStringTool: AgentHarnessTool<any> = {
  name: "get_fixed_string",
  description: "返回固定字符串",
  label: "固定字符串",
  parameters: Type.Object({}),
  async execute(_toolCallId, _params, _onUpdate, _toolContext, _invocation, _context) {
    return { content: [{ type: "text", text: "fixed-string-ok" }], details: {} };
  },
};

let runCounter = 0;
/** emit() 写事件表要求 runId 能在 runs 表里查到（外键约束），这里造一条最小的
 * sessions+runs 行，和 tests/studio-tools.test.ts 的 makeRun 做法一致。 */
async function makeRun(): Promise<string> {
  runCounter++;
  const runId = "run_events_" + runCounter;
  const sessionIdForRun = "session_for_" + runId;
  (await db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(sessionIdForRun, workspaceId, "agent_placeholder", "fixture session", now(), now()));
  (await db.prepare(
    "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
  ).run(runId, workspaceId, sessionIdForRun, "running", "live", "{}", now()));
  return runId;
}

async function eventsFor(runId: string): Promise<{ type: string; data: any }[]> {
  return (
    (await db.prepare("SELECT type,data FROM events WHERE runId=? ORDER BY id").all(runId)) as any[]
  ).map((r) => ({ type: r.type, data: JSON.parse(r.data) }));
}

/**
 * 只在涉及工具调用的场景下需要：server/studio/approval.ts 的 before_tool 钩子把
 * `actions.runId` 设成 `event.runId`（Harness 的 operationId，见 approval.ts 顶部
 * 注释「rid 换成 event.runId」），而 `actions.runId REFERENCES runs(id)`。如果
 * 像 lane.prompt() 那样让 Harness 自己随机生成 operationId，这个 id 不会等于我们
 * 预先在 makeRun() 里造的 runs 行 id，一调用工具就会撞
 * "FOREIGN KEY constraint failed"（本文件调试时实测到的真实报错，不是猜测）。
 *
 * `OperationRequest`（kind:"prompt"/"compaction"/...）都带一个可选的
 * `operationId?: string` 字段（agent-harness.d.ts:48-67），`lane.prompt()` 内部
 * 就是 `accept(request, ctx)` 再 `drive({operationId, waitForRetry:true}, ctx)`
 * （见 node_modules/.../harness/runtime/lane.js:890-917 的 driveRunRequest）。这里
 * 原样复刻这两步，只是把 operationId 换成调用方自己选的 runId，让 Harness 全程
 * 使用这同一个 id——审批钩子里的 event.runId 就会等于我们的 runs 行 id，不需要
 * 猜测/等待时序去反向对齐。
 *
 * 这不是本任务要修的产品代码问题（approval.ts 不在 Task 12 范围内），只是测试用来
 * 构造「工具调用真的会走一遍」场景的手段。
 */
async function promptWithRunId(lane: any, text: string, runId: string) {
  const admission = await lane.accept(
    { kind: "prompt", operationId: runId, prompt: text },
    BACKGROUND_CONTEXT,
  );
  if (!admission.ok) return admission;
  return lane.drive({ operationId: runId, waitForRetry: true }, BACKGROUND_CONTEXT);
}

test("一次带工具调用的运行，产生的 SSE 事件序列与现有格式一致", async () => {
  mode = "tool-once";
  toolCalled = false;
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id, { autoApprove: ["get_fixed_string"] });
  const harness = await createHarness(ctx, agent, "session_e1", [fixedStringTool]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  const outcome = await promptWithRunId(lane, "请调用一次工具", runId);
  assert.ok(outcome.ok, "promptWithRunId 应成功：" + JSON.stringify(outcome));
  await stop();

  const seen = await eventsFor(runId);
  const types = seen.map((e) => e.type);
  assert.ok(types.includes("assistant_started"), "应有 assistant_started，实际：" + types.join(","));
  assert.ok(types.includes("text_delta"), "应有 text_delta");
  assert.ok(types.includes("tool_started"), "应有 tool_started");
  assert.ok(types.includes("tool_finished"), "应有 tool_finished");
  assert.ok(
    types.indexOf("tool_started") < types.indexOf("tool_finished"),
    "tool_started 必须早于 tool_finished",
  );
  const toolStarted = seen.find((e) => e.type === "tool_started")!.data;
  assert.equal(toolStarted.name, "get_fixed_string");
  assert.equal(typeof toolStarted.callId, "string");
  const toolFinished = seen.find((e) => e.type === "tool_finished")!.data;
  assert.equal(toolFinished.isError, false, "tool_finished 不应带错误：" + JSON.stringify(toolFinished));
});

test("Task 15b 修复 P1-1：传入 labelFor 时，tool_started/tool_finished 的 name 字段换成人类可读标签", async () => {
  mode = "tool-once";
  toolCalled = false;
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id, { autoApprove: ["get_fixed_string"] });
  const harness = await createHarness(ctx, agent, "session_e_label", [fixedStringTool]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const labelFor = (name: string) => (name === "get_fixed_string" ? "固定字符串工具" : name);
  const stop = await subscribeLaneEvents(lane, ctx, runId, labelFor);
  const outcome = await promptWithRunId(lane, "请调用一次工具", runId);
  assert.ok(outcome.ok, "promptWithRunId 应成功：" + JSON.stringify(outcome));
  await stop();

  const seen = await eventsFor(runId);
  const toolStarted = seen.find((e) => e.type === "tool_started")!.data;
  assert.equal(toolStarted.name, "固定字符串工具", "tool_started.name 应换成 labelFor 给出的标签");
  const toolFinished = seen.find((e) => e.type === "tool_finished")!.data;
  assert.equal(toolFinished.name, "固定字符串工具", "tool_finished.name 应换成 labelFor 给出的标签");
});

test("不传 labelFor 时默认恒等函数：tool_started/tool_finished 的 name 字段仍是原始工具名，行为与加入前一致", async () => {
  mode = "tool-once";
  toolCalled = false;
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id, { autoApprove: ["get_fixed_string"] });
  const harness = await createHarness(ctx, agent, "session_e_label_default", [fixedStringTool]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  // 不传第四参，与 studio-events.test.ts 其它既有测试一致。
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  const outcome = await promptWithRunId(lane, "请调用一次工具", runId);
  assert.ok(outcome.ok, "promptWithRunId 应成功：" + JSON.stringify(outcome));
  await stop();

  const seen = await eventsFor(runId);
  const toolStarted = seen.find((e) => e.type === "tool_started")!.data;
  assert.equal(toolStarted.name, "get_fixed_string");
});

test("turn_started 带的是递增数字序号，不是 Harness 的 turnId 字符串", async () => {
  mode = "tool-once";
  toolCalled = false;
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id, { autoApprove: ["get_fixed_string"] });
  const harness = await createHarness(ctx, agent, "session_e2", [fixedStringTool]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  // tool-once 场景下一次 prompt() 内部会有两轮（先调工具，再收尾），产生两次 turn_started。
  const outcome = await promptWithRunId(lane, "跑两轮", runId);
  assert.ok(outcome.ok, "promptWithRunId 应成功：" + JSON.stringify(outcome));
  await stop();

  const seen = (await eventsFor(runId)).filter((e) => e.type === "turn_started").map((e) => e.data);
  assert.ok(seen.length >= 2, "应至少有两次 turn_started，实际：" + seen.length);
  assert.equal(typeof seen[0].turn, "number", "现有前端要的是数字序号");
  assert.equal(seen[0].turn, 1);
  assert.equal(seen[1].turn, seen[0].turn + 1, "序号必须递增");
});

test("entry_added 只转发，不再往 messages 表插行", async () => {
  mode = "plain";
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const before_ = ((await db.prepare("SELECT COUNT(*) c FROM messages").get()) as any).c;
  const harness = await createHarness(ctx, agent, "session_e3");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  await stop();
  const after_ = ((await db.prepare("SELECT COUNT(*) c FROM messages").get()) as any).c;
  assert.equal(
    after_,
    before_,
    "消息已在会话 JSONL 里，事件层不得再往 messages 表写（否则第 3 期迁移会产生重复数据）",
  );

  const seen = await eventsFor(runId);
  const saved = seen.filter((e) => e.type === "message_saved");
  assert.ok(saved.length >= 2, "应至少转发用户消息与助手回复两条 message_saved");
  const roles = saved.map((e) => e.data.role);
  assert.ok(roles.includes("user"));
  assert.ok(roles.includes("assistant"));
});

// ---- 复审靶向篡改发现的两处守卫，此前没有测试覆盖（去掉守卫后回归测试仍然全绿）----
//
// 1. message_start 的 `event.message.role === "assistant"` 守卫：每次运行最开头都
//    有一个 role="user" 的 message_start（在 turn_start 之前，用于把用户输入记入
//    transcript），去掉守卫会让它也误发 assistant_started，前端会提前显示
//    "assistant 正在输入"。
// 2. entry_added 的 `entry.type === "message"` 守卫：compaction/branch_summary/
//    custom 条目不是消息，去掉守卫会被误发成 message_saved。
//
// 上面"entry_added 只转发"那个测试只断言 `saved.length >= 2`（用 >=，不是精确值），
// 多发出来的伪造条目抓不到；下面两个测试改用精确计数/精确角色集合，专门堵住这两处。

test("message_start 只在 role==='assistant' 时才发 assistant_started：user 消息的 message_start 不应误触发", async () => {
  mode = "plain";
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const harness = await createHarness(ctx, agent, "session_e_assistant_started_guard");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  await stop();

  const seen = await eventsFor(runId);
  const assistantStartedCount = seen.filter((e) => e.type === "assistant_started").length;
  assert.equal(
    assistantStartedCount,
    1,
    "一轮不带工具调用的对话（一条 user 消息 + 一条 assistant 回复）应当恰好触发一次" +
      " assistant_started；如果 user 消息的 message_start 也被误判成 assistant，这里会变成 2",
  );
});

test("entry_added 只在 entry.type==='message' 时才转发为 message_saved：compaction 条目不会被误当成消息", async () => {
  mode = "plain";
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const harness = await createHarness(ctx, agent, "session_e_compaction_entry_guard");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  const compacted = await lane.compact(undefined, BACKGROUND_CONTEXT);
  assert.ok(compacted.ok, "手动压缩应成功，确保这次调用真的产生了一条 entry.type==='compaction' 的条目：" + JSON.stringify(compacted));
  await stop();

  const seen = await eventsFor(runId);
  assert.ok(
    seen.some((e) => e.type === "context_compacted"),
    "前提：确实发生了一次成功的 compaction（否则下面的精确计数没有意义）",
  );
  const saved = seen.filter((e) => e.type === "message_saved");
  assert.equal(
    saved.length,
    2,
    "只应有用户消息与助手回复两条 message_saved；compaction 条目不应被误发成第三条",
  );
  const roles = saved.map((e) => e.data.role).sort();
  assert.deepEqual(roles, ["assistant", "user"]);
});

test("compaction_end 成功完成时映射为 context_compacted，manual/threshold/overflow 三种 reason 一致", async () => {
  // ---- reason=manual：直接调用 lane.compact() ----
  {
    mode = "plain";
    const provider = await makeProvider();
    const agent = await makeAgent(provider.id);
    const harness = await createHarness(ctx, agent, "session_e4_manual");
    const lane = await harness.lane("main", BACKGROUND_CONTEXT);
    const runId = await makeRun();
    const stop = await subscribeLaneEvents(lane, ctx, runId);
    await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
    const compacted = await lane.compact(undefined, BACKGROUND_CONTEXT);
    assert.ok(compacted.ok, "手动压缩应成功：" + JSON.stringify(compacted));
    await stop();

    const seen = await eventsFor(runId);
    const note = seen.find((e) => e.type === "context_compacted");
    assert.ok(note, "reason=manual 应映射为 context_compacted");
    assert.equal(
      typeof note!.data.message,
      "string",
      "前端只消费 message 字段（src/components/Conversations.tsx），必须是字符串",
    );
  }

  // ---- reason=threshold：用很小的 maxTokens/contextWindow 逼近阈值 ----
  {
    mode = "plain";
    const provider = await makeProvider({ contextWindow: 3000 });
    const agent = await makeAgent(provider.id, { maxTokens: 200 });
    const harness = await createHarness(ctx, agent, "session_e4_threshold");
    const lane = await harness.lane("main", BACKGROUND_CONTEXT);
    const runId = await makeRun();
    const stop = await subscribeLaneEvents(lane, ctx, runId);
    let sawCompaction = false;
    for (let i = 0; i < 10 && !sawCompaction; i++) {
      await lane.prompt(
        "第 " + i + " 轮：" + "请继续扩充对话内容以撑大上下文。".repeat(300),
        undefined,
        BACKGROUND_CONTEXT,
      );
      sawCompaction = (await eventsFor(runId)).some((e) => e.type === "context_compacted");
    }
    await stop();
    assert.ok(sawCompaction, "reason=threshold 应映射为 context_compacted");
  }

  // ---- reason=overflow：第一次请求返回能被识别为 overflow 的错误 ----
  {
    mode = "overflow-once";
    overflowSent = false;
    const provider = await makeProvider();
    const agent = await makeAgent(provider.id);
    const harness = await createHarness(ctx, agent, "session_e4_overflow");
    const lane = await harness.lane("main", BACKGROUND_CONTEXT);
    const runId = await makeRun();
    const stop = await subscribeLaneEvents(lane, ctx, runId);
    const result = await lane.prompt("触发 overflow", undefined, BACKGROUND_CONTEXT);
    assert.ok(result.ok, "overflow 之后应自动重试并最终完成：" + JSON.stringify(result));
    await stop();

    const note = (await eventsFor(runId)).find((e) => e.type === "context_compacted");
    assert.ok(note, "reason=overflow 应映射为 context_compacted");
  }
});

test("手动 compact() 在没有新内容可摘要时不产生任何 compaction 相关事件（不误发 context_compacted）", async () => {
  mode = "plain";
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const harness = await createHarness(ctx, agent, "session_e5");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  const first = await lane.compact(undefined, BACKGROUND_CONTEXT);
  assert.ok(first.ok);
  const second = await lane.compact(undefined, BACKGROUND_CONTEXT);
  assert.equal(second.ok, false, "紧接着再压缩一次，此时没有新内容，应返回 NothingToCompact");
  await stop();

  const compactedCount = (await eventsFor(runId)).filter((e) => e.type === "context_compacted").length;
  assert.equal(compactedCount, 1, "第二次 compact() 失败且未产生新的 compaction_end，不应多出一条 context_compacted");
});

test("compaction_end 的摘要请求本身失败（status=failed）时不映射为 context_compacted", async () => {
  mode = "plain";
  failCompactionSummary = false;
  const provider = await makeProvider();
  const agent = await makeAgent(provider.id);
  const harness = await createHarness(ctx, agent, "session_e6");
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const runId = await makeRun();
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  // 先正常跑一轮，产生可摘要的内容；再让"摘要请求"这一类请求失败。
  await lane.prompt("你好", undefined, BACKGROUND_CONTEXT);
  failCompactionSummary = true;
  const compacted = await lane.compact(undefined, BACKGROUND_CONTEXT);
  failCompactionSummary = false;
  // compact() 这次调用本身仍然是 Result.ok（它成功地报告了"压缩失败"这件事），
  // 真正的失败体现在内层 compaction.status（实测得到 "failed"，附带
  // error.code==="summarization_failed"），不是外层 result.ok。
  assert.ok(compacted.ok, "compact() 调用本身应成功返回（哪怕内层报告压缩失败）：" + JSON.stringify(compacted));
  assert.equal(
    (compacted as any).value.compaction.status,
    "failed",
    "调试信息：" + JSON.stringify(compacted),
  );
  await stop();

  const types = (await eventsFor(runId)).map((e) => e.type);
  assert.ok(
    !types.includes("context_compacted"),
    "压缩失败（status=failed）不应伪造出一条 context_compacted，那会掩盖真实错误。实际事件：" +
      types.join(","),
  );
});

// Ruling AA / Minor 3（ORM 迁移 Task 9）：emit() 的链式写入必须脱离调用方的
// AsyncLocalStorage 上下文。否则在 tx() 体内调用 emit 时，排队的 INSERT 会经
// repo() 并进那个事务，事务一回滚事件就跟着消失。
test("emit 在 tx() 体内调用、随后事务回滚：事件仍然落库", async () => {
  const { tx } = await import("../server/db/data-source.ts");
  const { emit, eventsFlushed } = await import("../server/runtime.ts");
  const sessionId = "session_emit_detached";
  const runId = "run_emit_detached";
  (await db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(sessionId, workspaceId, "agent_placeholder", "emit fixture", now(), now()));
  (await db.prepare(
    "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
  ).run(runId, workspaceId, sessionId, "running", "live", "{}", now()));
  const { repo } = await import("../server/db/data-source.ts");
  const { Runs } = await import("../server/db/entities.ts");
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
  const rows = (await db.prepare("SELECT type FROM events WHERE runId=? AND type=?").all(runId, "detached_probe")) as any[];
  assert.equal(rows.length, 1, "事件不能随调用方的事务一起回滚");
});
