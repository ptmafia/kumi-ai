import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import {
  setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, deleteRows, updateRows,
  actionsOfRun, eventsOfRun, lastEventOfType,
} from "./helpers/db.ts";

await setupTestDb("approval");
after(async () => { await teardownTestDb(); });
// P2-2 崩溃恢复验证需要一台真实的 fixture 聊天补全服务器（跑在 127.0.0.1），
// 与 tests/engine-harness.test.ts / engine-events.test.ts 一致：显式放行
// safeFetch 的私有地址守卫。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { now, id, addResource } = await import("../server/store");
const {
  createApprovalHook,
  computeActionId,
  decideApproval,
  approvalWaitMs,
  _setApprovalRemindMsForTests,
  onApprovalRequired,
  _setApprovalPollMsForTests,
} = await import("../server/engine/approval");
const { compileTools, toolNeedsApproval } = await import(
  "../server/engine/tools"
);
const { createHarness } = await import("../server/engine/harness");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

// 跟 tests/engine-harness.test.ts 一致的写法：单一共享工作空间，只是为了满足外键
// 约束（actions.runId -> runs.id -> runs.sessionId -> sessions.id -> workspaceId）。
const workspaceId = "ws_engine_approval_fixture";
await seedWorkspace({ workspaceId, userId: "u_fixture", name: "Kumi Approval Fixture" });
// before_tool 钩子现在会对没有 apiKeyId 的（cookie 会话）上下文重新查 memberships
// 表（与 server/engine/tools.ts 的 check() 用同一个模式），所以这里需要一条真实的
// membership 行（以及它外键指向的 users 行）。
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };
const chordContext = BACKGROUND_CONTEXT;

/** Task 4 之后 createApprovalHook 只接一个"按 runId 解析运行上下文"的函数。这里的测试
 * 大多只关心某一次运行，用这个 helper 把旧的 (ctx, agent, needsApproval?, labelFor?)
 * 写法映射成固定返回同一份上下文的 resolver。 */
function hookWith(
  hookCtx: Context,
  agent: any,
  needsApproval?: (name: string, args?: unknown) => boolean | Promise<boolean>,
  labelFor?: (name: string) => string,
) {
  return createApprovalHook(() => ({
    ctx: hookCtx,
    agent,
    needsApproval: needsApproval ?? (() => true),
    labelFor: labelFor ?? ((n) => n),
  }));
}

// createApprovalHook 内部对 actions/runs/events 三张表都有写入，其中
// actions.runId REFERENCES runs(id)、events.runId REFERENCES runs(id)、
// runs.sessionId REFERENCES sessions(id)——这里补齐这条外键链，让每个测试用的
// runId 都对应一行真实存在的 sessions/runs 记录（brief 里的示例测试代码没有处理
// 这一层，是因为它只是"意图说明"，不是可直接运行的代码，见任务交底）。
async function makeRun(runId: string): Promise<void> {
  const sessionId = "session_for_" + runId;
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId: "agent_placeholder",
    name: "fixture session",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: runId,
    workspaceId,
    sessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });
}

async function makeAgent(overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手",
    color: "blue",
    providerId: "provider_placeholder",
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [], integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true,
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

/** 等审批真正发起：actions 行是 awaiting_approval，且它的 approval_required 事件已落库。
 * 钩子先 INSERT actions、await 返回后才 emit(approval_required)（事件再排队异步写库），
 * pg / mysql 下测试走另一条连接，可能在钩子恢复执行之前就读到这一行——只等行的话，
 * 紧接着读事件会时有时无。*/
async function waitForAwaitingApproval(runId: string, timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    const [row] = await findRows("actions", { runId, status: "awaiting_approval" }, { createdAt: "DESC" });
    if (row && (await eventsOfRun(runId, "approval_required")).some((e) => JSON.parse(e.data).actionId === row.id))
      return row;
    if (Date.now() - start > timeoutMs)
      throw new Error("等待 awaiting_approval 超时：runId=" + runId);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("命中 autoApprove 白名单的工具直接放行并记 decidedBy=auto", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ autoApprove: ["safe_tool"] });

  const hook = hookWith(ctx, agent);
  const r = await hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc1",
      toolName: "safe_tool",
      args: { x: 1 },
    },
    chordContext,
  );
  assert.equal(r?.block, undefined, "白名单工具不应被 block");

  const row = (await actionsOfRun(runId))[0] as any;
  assert.ok(row, "应在 actions 表留下一条记录");
  assert.equal(row.status, "approved");
  assert.equal(row.decidedBy, "auto", "应记 decidedBy=auto");
});

test("拒绝审批时返回 block 并带上理由，理由落库", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();

  const hook = hookWith(ctx, agent);
  const p = hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc2",
      toolName: "risky_tool",
      args: { y: 2 },
    },
    chordContext,
  );
  const pending = await waitForAwaitingApproval(runId);
  await decideApproval(ctx, pending.id, false, "参数不对");
  const r = await p;

  assert.equal(r?.block?.reason, "参数不对", "block.reason 应带上拒绝理由");

  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.status, "rejected");
  assert.equal(row.reason, "参数不对", "拒绝理由必须落库");
});

test("超时未处理按拒绝处理", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 0.05 });

  const hook = hookWith(ctx, agent);
  const r = await hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc3",
      toolName: "risky_tool",
      args: {},
    },
    chordContext,
  );

  assert.ok(r?.block, "超时应 block");
  assert.match(r!.block!.reason, /超时/);

  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.status, "rejected");
});

test("崩溃重启后钩子重跑，已有决策直接采用，不重复询问", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const event = {
    lane: "main",
    runId,
    toolCallId: "tc4",
    toolName: "risky_tool",
    args: { z: 3 },
  };

  // 第一次：人工批准。
  const hook1 = hookWith(ctx, agent);
  const p1 = hook1.handler(event, chordContext);
  const pending = await waitForAwaitingApproval(runId);
  await decideApproval(ctx, pending.id, true, "");
  await p1;

  // 模拟进程重启：全新的钩子实例（内存态——pending Map、in-flight Promise——全丢），
  // 同一个 event 重放。
  const hook2 = hookWith(ctx, agent);
  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  try {
    const r2 = await hook2.handler(event, chordContext);
    assert.equal(r2?.block, undefined, "已批准过的动作重放时应直接放行");
    assert.equal(asked, false, "不应再次向用户发起审批");
  } finally {
    off();
  }
});

test("工作空间成员权限被撤销后，审批钩子必须实时拒绝，而不是继续放行", async () => {
  const runId = id("run");
  await makeRun(runId);
  // approvalTimeoutSeconds 故意设很短：如果修复缺失，钩子不会在进入等待前就
  // 拒绝，而是走到"向人发起审批"分支，此时靠短超时让测试能在合理时间内失败，
  // 而不是挂到默认的 300s。
  const agent = await makeAgent({ approvalTimeoutSeconds: 0.05 });

  // 独立的 userId，只影响这一条 membership 行，不干扰其它测试共用的 u_fixture。
  const revokedUserId = "u_revoked_mid_run_approval";
  await insertRow("users", {
    id: revokedUserId,
    email: revokedUserId + "@example.com",
    name: revokedUserId,
    password: "x",
    createdAt: now(),
  });
  await insertRow("memberships", { workspaceId, userId: revokedUserId, role: "owner" });
  const revokedCtx: Context = {
    workspaceId,
    userId: revokedUserId,
    role: "owner",
  };

  const hook = hookWith(revokedCtx, agent);

  // 撤权：删除 membership 行，模拟运行期间被踢出工作空间。
  await deleteRows("memberships", { workspaceId, userId: revokedUserId });

  await assert.rejects(
    async () => {
      await hook.handler(
        {
          lane: "main",
          runId,
          toolCallId: "tc-revoked",
          toolName: "safe_tool",
          args: {},
        },
        chordContext,
      );
    },
    /你无权访问这个工作空间/,
    "运行期间撤权后，审批钩子必须实时拒绝",
  );
});

test("API Key 上下文（无 membership 行）审批钩子应正常放行，不应被误伤", async () => {
  // 复审的靶向篡改点：createApprovalHook 里 `ctx.apiKeyId ? requireEdit(ctx) :
  // requireEdit(authorize(...))` 这个分支专门保护 API Key 路径不被要求一条它本来
  // 就没有的 memberships 行。这里构造一个只有 apiKeyId、workspaces 里没有对应
  // membership 的 Context，验证它能正常放行，而不是被 authorize() 误伤成 403。
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ autoApprove: ["safe_tool"] });

  const apiKeyUserId = "u_api_key_no_membership";
  assert.equal(
    await findRow("memberships", { workspaceId, userId: apiKeyUserId }),
    null,
    "前提：这个 userId 确实没有 membership 行",
  );
  const apiKeyCtx: Context = {
    workspaceId,
    userId: apiKeyUserId,
    role: "editor",
    apiKeyId: "key_fixture_no_membership",
  };

  const hook = hookWith(apiKeyCtx, agent);
  const r = await hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc-apikey",
      toolName: "safe_tool",
      args: { x: 1 },
    },
    chordContext,
  );
  assert.equal(r?.block, undefined, "API Key 上下文不应被误伤拒绝");

  const row = (await actionsOfRun(runId))[0] as any;
  assert.ok(row, "应在 actions 表留下一条记录");
  assert.equal(row.status, "approved");
});

test("同一运行里两次不同的工具调用、参数完全相同：第二次是独立的审批，不会卡在第一次已执行的记录上", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 3 });
  const args = { command: "cd /home/user/projects/todo-board && cat > dbg.mjs" };
  const hook = hookWith(ctx, agent);

  // 第一次调用：人工批准，之后工具执行完（actions 行变成 completed）
  const p1 = hook.handler({ lane: "main", runId, toolCallId: "call-first", toolName: "risky_tool", args }, chordContext);
  const first = await waitForAwaitingApproval(runId);
  await decideApproval(ctx, first.id, true, "");
  assert.equal((await p1)?.block, undefined);
  await updateRows("actions", { id: first.id }, { status: "completed" });

  // 模型在下一轮发了一条一模一样的命令（新的 toolCallId）
  const p2 = hook.handler({ lane: "main", runId, toolCallId: "call-second", toolName: "risky_tool", args }, chordContext);
  const second = await waitForAwaitingApproval(runId);
  assert.notEqual(second.id, first.id, "第二次调用要有自己的审批记录");
  await decideApproval(ctx, second.id, true, "");
  const r2 = await Promise.race([p2, new Promise((r) => setTimeout(() => r("hung"), 2000))]);
  assert.notEqual(r2, "hung", "批准后钩子应放行，不能一直挂着");
  assert.equal((r2 as any)?.block, undefined);
});

test("已经执行过的调用（completed / failed）再次进入审批钩子：不挂起等人，直接拦下并说明", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 3 });
  const event = { lane: "main", runId, toolCallId: "tc-done", toolName: "risky_tool", args: { d: 1 } };
  await insertRow("actions", {
    id: computeActionId(runId, event.toolCallId, event.toolName, event.args),
    workspaceId,
    runId,
    toolCallId: event.toolCallId,
    name: event.toolName,
    args: JSON.stringify(event.args),
    status: "completed",
    result: null,
    createdAt: now(),
    updatedAt: now(),
  });
  const hook = hookWith(ctx, agent);
  const r = await Promise.race([hook.handler(event, chordContext), new Promise((res) => setTimeout(() => res("hung"), 2000))]);
  assert.notEqual(r, "hung", "不能挂起等一个永远无法决策的审批");
  assert.match((r as any)?.block?.reason ?? "", /已经执行过/);
});

test("old.status 为非终态（崩溃恰好发生在等待人类决策的当口）时重新发起审批", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const event = {
    lane: "main",
    runId,
    toolCallId: "tc5",
    toolName: "risky_tool",
    args: { w: 5 },
  };
  const aid = computeActionId(runId, event.toolCallId, event.toolName, event.args);

  // 模拟"崩溃恰好发生在等待人类决策的当口"：actions 表里已经有一条记录，但状态
  // 停留在 awaiting_approval——决策从未真正落地（不同于"approved"/"rejected"两种
  // 已有决策的分支）。
  await insertRow("actions", {
    id: aid,
    workspaceId,
    runId,
    toolCallId: "tc-crashed",
    name: event.toolName,
    args: JSON.stringify(event.args),
    status: "awaiting_approval",
    result: null,
    createdAt: now(),
    updatedAt: now(),
  });

  const hook = hookWith(ctx, agent);
  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  try {
    const p = hook.handler(event, chordContext);
    const pending = await waitForAwaitingApproval(runId);
    assert.equal(
      pending.id,
      aid,
      "应当继续等待同一个 actionId 的决策，而不是新建一条（id 是主键，重复 INSERT 会冲突）",
    );
    // 行在钩子运行前就已是 awaiting_approval，上面的轮询会立即返回；钩子异步化后
    // （ORM 迁移 Task 8）在登记 resolver 之前还有几次 await，这里再等它真正发起审批
    for (let i = 0; !asked && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(asked, true, "没有决策可复用时，必须重新向用户发起一轮审批");

    await decideApproval(ctx, pending.id, true, "");
    const r = await p;
    assert.equal(r?.block, undefined, "人工批准后应当放行");
  } finally {
    off();
  }
});

// ---- Task 8b：审批需求映射（架构级缺口修复）----
//
// createApprovalHook 现在接受第三个可选参数 needsApproval(toolName)：不传时默认
// () => true（与迁移前完全一致——所有工具都走审批流程，只有 autoApprove 能跳过），
// 保持 harness.ts 现有调用点 `createApprovalHook(ctx, agent)` 不用修改就仍是旧行为。
// compileTools（server/engine/tools.ts）另外产出 tc.approvalPolicy，登记哪些工具
// 不需要审批；toolNeedsApproval(tc, name) 把它转成一个可以直接喂给 needsApproval
// 的判定函数。

test("needsApproval 返回 false 时，工具调用完全放行：不查/写 actions 表、不发 approval_required、不阻塞", { timeout: 3000 }, async () => {
  const runId = id("run");
  await makeRun(runId);
  // approvalTimeoutSeconds 故意设很短：如果豁免机制没有生效，钩子会走到"向人发起
  // 审批"分支并挂起等待，用短超时让测试能在合理时间内失败，而不是拖到默认 300s。
  const agent = await makeAgent({ approvalTimeoutSeconds: 0.05 });

  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  const hook = hookWith(ctx, agent, (name) => name !== "search_memory");
  try {
    const r = await hook.handler(
      {
        lane: "main",
        runId,
        toolCallId: "tc-exempt",
        toolName: "search_memory",
        args: { query: "" },
      },
      chordContext,
    );
    assert.equal(r?.block, undefined, "不需要审批的工具应直接放行");
    assert.equal(asked, false, "不应向用户发起审批");
    const [row] = await actionsOfRun(runId);
    assert.equal(
      row,
      undefined,
      "不需要审批的工具不应在 actions 表留下任何记录（不是自动批准，是完全不经过这条流程）",
    );
  } finally {
    off();
  }
});

test("needsApproval 拿到这次调用的参数：同一个工具按参数决定要不要确认（test_integration 按要试的动作）", { timeout: 3000 }, async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 0.05 });
  const seen: unknown[] = [];
  const hook = hookWith(ctx, agent, (_name, args) => {
    seen.push(args);
    return (args as { action?: string })?.action === "create_item";
  });
  const r = await hook.handler({ lane: "main", runId, toolCallId: "tc-args", toolName: "test_integration", args: { id: "x", action: "get_item" } }, chordContext);
  assert.equal(r?.block, undefined, "读操作的参数判定为不需要确认，直接放行");
  assert.deepEqual(seen, [{ id: "x", action: "get_item" }]);
  assert.equal((await actionsOfRun(runId)).length, 0);
});

test("needsApproval 返回 true 的工具（未被豁免）仍然正常走完整审批流程", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();

  const hook = hookWith(ctx, agent, (name) => name !== "search_memory");
  const p = hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc-not-exempt",
      toolName: "risky_tool",
      args: {},
    },
    chordContext,
  );
  const pending = await waitForAwaitingApproval(runId);
  await decideApproval(ctx, pending.id, true, "");
  const r = await p;
  assert.equal(r?.block, undefined, "人工批准后应当放行");
  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.status, "approved");
  assert.notEqual(row.decidedBy, "auto", "人工批准不应记成 auto");
});

test("不传 needsApproval 时默认所有工具都走审批（迁移前的旧行为不变）", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ autoApprove: ["search_memory"] });

  // 不传第三参：应表现得跟"所有工具都需要审批，只有 autoApprove 能跳过"完全一致。
  const hook = hookWith(ctx, agent);
  const r = await hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc-default-policy",
      toolName: "search_memory",
      args: { query: "" },
    },
    chordContext,
  );
  assert.equal(r?.block, undefined);
  const row = (await actionsOfRun(runId))[0] as any;
  assert.ok(row, "默认策略下，即便是 search_memory 也应在 actions 表留痕");
  assert.equal(row.decidedBy, "auto", "命中 autoApprove 才放行，走的是白名单分支");
});

test("集成：compileTools 产出的 approvalPolicy 接入 createApprovalHook 后，search_memory 调用不再触发审批", { timeout: 5000 }, async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ memoryEnabled: true, memoryWrite: false });
  const sessionId = "session_for_" + runId;

  const tc: ToolContext = {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [],
    approvalPolicy: new Map(),
  };
  await compileTools(tc);

  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  const hook = hookWith(ctx, agent, async (name) => (await toolNeedsApproval(tc, name)));
  try {
    const r = await hook.handler(
      {
        lane: "main",
        runId,
        toolCallId: "tc-integration",
        toolName: "search_memory",
        args: { query: "" },
      },
      chordContext,
    );
    assert.equal(r?.block, undefined);
    assert.equal(asked, false, "search_memory 经由 compileTools 的策略应被完全豁免");

    // 对照组：一个 compileTools 从未产出、也没有登记进 approvalPolicy 的工具名，
    // 必须仍然走完整审批流程（默认安全值），证明豁免是"点名单"而不是"放过一切"。
    const p2 = hook.handler(
      {
        lane: "main",
        runId,
        toolCallId: "tc-integration-2",
        toolName: "mcp_未来才会有的工具",
        args: {},
      },
      chordContext,
    );
    const pending = await waitForAwaitingApproval(runId);
    await decideApproval(ctx, pending.id, true, "");
    const r2 = await p2;
    assert.equal(r2?.block, undefined);
  } finally {
    off();
  }
});

// ---- Task 15b 修复 P1-1：actions.name / approval_required 事件的 name 字段应为
// 人类可读标签，不是内部原始工具名。createApprovalHook 新增第四个可选参数
// labelFor(toolName) => string，省略时默认恒等函数（原样返回工具名），保持
// 本文件其它所有不传第四参的调用点行为不变。----

test("labelFor（第四参）把 actions.name 与 approval_required 事件的 name 字段都换成人类可读标签，tool 字段仍是原始工具名", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const labelFor = (toolName: string) =>
    toolName === "mcp_abcd1234_ef567890" ? "Ptengine / 查询指标" : toolName;

  const hook = hookWith(ctx, agent, undefined, labelFor);
  const p = hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc-label",
      toolName: "mcp_abcd1234_ef567890",
      args: { period: "7d" },
    },
    chordContext,
  );
  const pending = await waitForAwaitingApproval(runId);

  assert.equal(
    pending.name,
    "Ptengine / 查询指标",
    "actions.name 应落库人类可读标签，不是内部工具名",
  );

  const event = (await lastEventOfType(runId, "approval_required")) as any;
  const eventData = JSON.parse(event.data);
  assert.equal(
    eventData.name,
    "Ptengine / 查询指标",
    "approval_required 事件的 name 字段应为人类可读标签",
  );
  assert.equal(
    eventData.tool,
    "mcp_abcd1234_ef567890",
    "approval_required 事件的 tool 字段应仍是内部原始工具名（供前端/日志按工具类型分支判断）",
  );

  await decideApproval(ctx, pending.id, true, "");
  await p;
});

test("不传 labelFor（第四参）时默认恒等函数：actions.name 仍是原始工具名，行为与加入前一致", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ autoApprove: ["safe_tool"] });

  // 不传第四参：与本文件其它测试用例一致。
  const hook = hookWith(ctx, agent);
  await hook.handler(
    {
      lane: "main",
      runId,
      toolCallId: "tc-default-label",
      toolName: "safe_tool",
      args: {},
    },
    chordContext,
  );
  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.name, "safe_tool", "省略 labelFor 时应保持加入前的行为：原样使用工具名");
});

// ---- P2-2：验证"actions 表不再兼任幂等账本"这个设计决定，在崩溃恢复场景下确实
// 成立——审批通过、工具执行到一半进程重启，不会重复执行外部副作用。----
//
// 结论（已用下面这条测试实测确认，不是只读 dist 源码推断）：pi-agent-core 的
// runTools()/recoverToolInvocation()（dist/harness/runtime/drive/tools.js）在
// 恢复一个状态停在 "effect_pending" 的工具调用时，只有 `call.replay==="safe" &&
// tool.replay==="safe"` 才会重新调用 execute()；否则（我们编译的全部工具都没有
// 声明 replay:"safe"，publishToolIntent 会把未声明的工具按 "never" 持久化）会
// 直接合成一条 "Tool execution was interrupted..." 的 toolResult 消息收尾，
// **不会**再调用一次 execute()。approval.ts 删除"old.status==='completed' 就
// 返回缓存结果"这条分支是安全的——真正防止副作用重复执行的是 Harness 自己的
// replay 语义，不是 actions 表。
//
// 测试手法：不是真的杀掉进程重启，而是在同一个会话（同一份 JSONL 存储）上构造
// 两个独立的 AgentHarness/AgentLane 实例——第一个的 drive() 在工具 execute()
// 执行到一半（卡在一个永不 resolve 的 Promise 上，模拟"外部副作用可能已经真实
// 发起、但结果未知"）时被晾在一边、永远不 await 它到底；第二个全新构造的
// harness/lane 对着同一个 runId 再发起一次 drive()，模拟"进程重启后重新打开同一
// 份会话继续跑"。这个手法只依赖 Harness 自己的持久化状态（不依赖任何进程内存），
// 是这条断言在单进程测试里能验证到的最接近真实崩溃重启的方式。
const p22ChatFixture = { server: undefined as Server | undefined, base: "" };
before(async () => {
  const server = createServer(async (req, res) => {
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
            id: "p22",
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
            id: "call_p22",
            type: "function",
            function: { name: "side_effect_tool", arguments: "{}" },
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
          id: "p22",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  p22ChatFixture.server = server;
  p22ChatFixture.base = "http://127.0.0.1:" + (server.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => p22ChatFixture.server!.close(() => r()));
});

test(
  "P2-2：审批通过后工具执行到一半模拟进程重启，恢复时不会重新调用 execute()（不会重复执行外部副作用），最终以一条 interrupted 消息收尾",
  { timeout: 10000 },
  async () => {
    const provider = (await addResource(
      ctx,
      "provider",
      "P2-2 fixture provider",
      {
        protocol: "openai" as const,
        baseUrl: p22ChatFixture.base + "/v1",
        model: "p22-fixture-model",
        contextWindow: 16000,
        inputCost: 0,
        outputCost: 0,
        cacheRetention: "short" as const,
        supportsReasoning: false,
        supportsImages: false,
        maxRetries: 0,
      },
      "fixture-only-key",
    ));
    const agent = await makeAgent({ providerId: provider.id, approvalTimeoutSeconds: 300 });

    let sideEffectCount = 0;
    const sideEffectTool: AgentHarnessTool<any> = {
      name: "side_effect_tool",
      label: "有外部副作用的工具",
      description: "调用一次就会产生一个真实的外部副作用",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _onUpdate, _toolContext, _invocation, _context) {
        sideEffectCount++;
        // 模拟一个耗时的外部副作用：真实崩溃时，这类请求会被晾在半空中，永远
        // 等不到响应——这里用一个永不 resolve 的 Promise 模拟"结果未知"的状态。
        await new Promise<never>(() => {});
        throw new Error("不会到达这里");
      },
    };

    const sessionId = "session_p22_" + id("run");
    const runId = id("run");
    await insertRow("sessions", {
      id: sessionId,
      workspaceId,
      agentId: agent.id,
      name: "p22 fixture session",
      createdAt: now(),
      updatedAt: now(),
    });
    await insertRow("runs", {
      id: runId,
      workspaceId,
      sessionId,
      status: "running",
      mode: "live",
      snapshot: "{}",
      createdAt: now(),
    });

    // ---- 第一个 harness：审批通过后工具开始执行，永远卡住（模拟外部副作用发起
    // 但结果未知），我们不等它到底，直接晾在一边。----
    const harness1 = await createHarness(ctx, agent, sessionId, [sideEffectTool]);
    const lane1 = await harness1.lane("main", BACKGROUND_CONTEXT);
    const admission = await lane1.accept(
      { kind: "prompt", operationId: runId, prompt: "调用一次工具" },
      BACKGROUND_CONTEXT,
    );
    assert.ok(admission.ok, "accept 应成功：" + JSON.stringify(admission));

    // 特意不 await：这就是"晾在一边、模拟进程崩溃"的核心——drive1 的 Promise
    // 永远不会落定（sideEffectTool.execute() 内部的 Promise 永不 resolve），
    // 真实崩溃时也不会有任何代码在等它。
    // 「崩溃前」的这次驱动没人再等它落定（execute() 永不返回）。挂上 catch：用例中途失败时 harness2
    // 接管同一会话，它会以 HarnessFault 拒绝——不接住就是「用例结束后的异步活动」（unhandledRejection）
    void lane1.drive({ operationId: runId, waitForRetry: true }, BACKGROUND_CONTEXT).catch(() => {});

    const pending = await waitForAwaitingApproval(runId);
    await decideApproval(ctx, pending.id, true, "");

    // 等到 execute() 真的被调用过一次、且卡在里面没有返回——这是 effect_pending
    // 状态在测试里唯一可观察的信号。
    const start = Date.now();
    while (sideEffectCount !== 1) {
      if (Date.now() - start > 5000) throw new Error("等待 execute() 首次调用超时");
      await new Promise((r) => setTimeout(r, 5));
    }
    // 再多等一点，确保 execute() 真的已经进入了它自己永不 resolve 的那个
    // await，而不是恰好卡在别的同步代码上——sideEffectCount 已经是 1，且
    // 5ms 之内不可能再变化（execute() 只会被调用这一次，除非 Harness 自己
    // 悄悄重跑了它，这正是本测试要否定的事）。
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sideEffectCount, 1, "前提：execute() 应当已经被调用过恰好一次");

    // ---- 模拟进程重启：构造一个全新的 AgentHarness/AgentLane，对着同一个
    // session/runId 再发起一次 drive()。真实重启后，Harness 会从同一份
    // JSONL 里恢复出这次运行的状态（这里同进程复用同一个 Session 对象，见
        // openSessionStore 的缓存注释——它只是"同一份持久化状态"的另一个视图，
    // 不代表 harness1 遗留了任何内存态帮 harness2 作弊）。----
    const harness2 = await createHarness(ctx, agent, sessionId, [sideEffectTool]);
    const lane2 = await harness2.lane("main", BACKGROUND_CONTEXT);
    const driven2 = await lane2.drive(
      { operationId: runId, waitForRetry: true },
      BACKGROUND_CONTEXT,
    );
    assert.ok(driven2.ok, "恢复后的 drive() 应当成功落定：" + JSON.stringify(driven2));
    if (driven2.ok)
      assert.equal(
        driven2.value.kind,
        "settled",
        "应当在同步等待窗口内完成（收尾成一条 interrupted 消息，不是继续悬挂）：" +
          JSON.stringify(driven2.value),
      );

    // ---- 核心断言：execute() 不应该被再调用一次。----
    assert.equal(
      sideEffectCount,
      1,
      "恢复运行不应该重新调用 execute()——工具没有声明 replay:'safe'，" +
        "重复调用意味着外部副作用可能被真实执行两次",
    );

    // ---- 恢复产生的 toolResult 应该是"已中断"的合成消息，isError:true，前端/
    // 模型能看到"这个结果未知"，而不是被静默伪造成一个成功结果。----
    const entries = await lane2.findEntries(undefined, BACKGROUND_CONTEXT);
    const toolResultEntry = entries.find(
      (e: any) => e.type === "message" && e.message?.role === "toolResult",
    ) as any;
    assert.ok(toolResultEntry, "应有一条 toolResult 消息收尾这次工具调用");
    assert.equal(toolResultEntry.message.isError, true);
    assert.match(
      JSON.stringify(toolResultEntry.message.content),
      /interrupted/i,
      "恢复产生的 toolResult 应说明这次调用被中断、结果未知：" +
        JSON.stringify(toolResultEntry.message),
    );

    // ---- actions 表的既有设计（Task 15b 文档化的差异）：永远停在 approved，
    // 从不被工具的执行结果回填——这是刻意的（幂等由 Harness 自己的操作模型承担），
    // 上面的断言已经证明这个设计在崩溃恢复场景下确实成立，不产生重复副作用。----
    const actionRow = (await actionsOfRun(runId))[0] as any;
    assert.equal(actionRow.status, "approved");
    assert.equal(actionRow.result, null);
  },
);

// Ruling AA / Minor 4（ORM 迁移 Task 9）：resolver 必须在 actions 行变得可见之前
// 就登记好。用 afterInsert 订阅者在 INSERT 语句执行完的那一刻（钩子还没从
// await insert 返回）就发出决策、并让 insert() 等它做完——这是决策所能到达的
// 最早时刻，也把竞态的最坏情况变成确定性的复现。resolver 若排在
// INSERT 之后才登记，decideApproval 会落进"本进程里没有等待者"分支，把行改成
// expired，钩子只能干等到超时。
test("决策在 actions 行刚可见时就到达：仍被采用（approved），不会被当成 expired", { timeout: 5000 }, async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 2 });
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  let decided: Promise<any> | undefined;
  const subscriber = {
    // EntitySchema 的 metadata.target 不是 Actions 对象本身，listenTo 对不上，改按表名过滤
    afterInsert(e: any) {
      if (e.metadata?.tableName === "actions" && e.entity?.runId === runId && !decided) {
        decided = decideApproval(ctx, e.entity.id, true, "");
        // TypeORM 会 await 订阅者返回的 Promise 之后，insert() 才返回给钩子：这就把
        // "决策抢在钩子从 await insert 继续之前完成"这个微任务竞态的最坏情况固定下来
        return decided.catch(() => {});
      }
    },
  };
  ds.subscribers.push(subscriber as any);
  try {
    const r = await hookWith(ctx, agent).handler(
      { lane: "main", runId, toolCallId: "tc_fast", toolName: "fast_tool", args: { f: 1 } },
      chordContext,
    );
    assert.ok(decided, "前提：订阅者应当在 INSERT 时发出了决策");
    const d = await decided;
    assert.equal(d.resumed, true, "决策应唤醒等待方，而不是 resumed:false：" + JSON.stringify(d));
    assert.equal(r?.block, undefined, "决策已批准，钩子不应 block：" + JSON.stringify(r));
    const row = (await actionsOfRun(runId))[0] as any;
    assert.equal(row.status, "approved", "不应被改成 expired");
    // 决策早于通知时，不能在 approval_decided 之后再补发 approval_required——
    // 前端会留下一张只能点出 409 的过期卡片
    const types = (await eventsOfRun(runId))
      .map((e) => e.type).filter((t) => t.startsWith("approval_"));
    const decidedAt = types.indexOf("approval_decided");
    assert.ok(decidedAt >= 0, "应有 approval_decided：" + types.join(","));
    assert.ok(!types.slice(decidedAt).includes("approval_required"), "approval_required 不能排在 approval_decided 之后：" + types.join(","));
  } finally {
    ds.subscribers.splice(ds.subscribers.indexOf(subscriber as any), 1);
  }
});

// ============================================================
// 第一部分计划 Task 4：钩子不再闭包 ctx/agent，改为按 event.runId 解析运行上下文
// ============================================================
test("按 runId 解析不到运行上下文时一律 block，不会静默放行", async () => {
  const runId = id("run");
  await makeRun(runId);
  const hook = createApprovalHook(() => undefined);
  const r = await hook.handler(
    { lane: "main", runId, toolCallId: "tc-noctx", toolName: "risky_tool", args: {} },
    chordContext,
  );
  assert.ok(r?.block, "找不到运行上下文必须拒绝");
  assert.match(r!.block!.reason, /运行上下文/);
});

// ============================================================
// 第三部分 Task 12：审批跨实例——决策可能由另一个实例写库，本进程没有 resolver 被唤醒，
// 钩子必须靠轮询 actions 行落定。
// ============================================================

test("跨实例：另一实例直接把 actions 行改成 approved，本进程钩子在轮询中放行", { timeout: 5000 }, async () => {
  _setApprovalPollMsForTests(30);
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 4 });
  try {
    const pending = hookWith(ctx, agent).handler(
      { lane: "main", runId, toolCallId: "tc_x1", toolName: "x_tool", args: { a: 1 } },
      chordContext,
    );
    const row = await waitForAwaitingApproval(runId);
    // 模拟另一个实例的 decideApproval：只写库，本进程的 pending 一无所知
    await updateRows("actions", { id: row.id }, { status: "approved", decidedBy: "u_other_instance", reason: "跨实例批准", updatedAt: now() });
    const started = Date.now();
    const r = await pending;
    assert.ok(Date.now() - started < 2000, "应在轮询周期内放行");
    assert.equal(r?.block, undefined, "已批准应放行：" + JSON.stringify(r));
    assert.equal((await findRow("runs", { id: runId })).status, "running");
  } finally {
    _setApprovalPollMsForTests(undefined);
  }
});

test("跨实例：另一实例把行改成 rejected，本进程钩子在轮询中以该理由 block", { timeout: 5000 }, async () => {
  _setApprovalPollMsForTests(30);
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ approvalTimeoutSeconds: 4 });
  try {
    const pending = hookWith(ctx, agent).handler(
      { lane: "main", runId, toolCallId: "tc_x2", toolName: "x_tool", args: { a: 2 } },
      chordContext,
    );
    const row = await waitForAwaitingApproval(runId);
    await updateRows("actions", { id: row.id }, { status: "rejected", decidedBy: "u_other_instance", reason: "别处拒绝", updatedAt: now() });
    const r = await pending;
    assert.equal(r?.block?.reason, "别处拒绝");
  } finally {
    _setApprovalPollMsForTests(undefined);
  }
});

test("decideApproval：本进程没有 resolver 时只写库并发 approval_decided，状态保持 approved（不再改成 expired）", async () => {
  const runId = id("run");
  await makeRun(runId);
  const aid = computeActionId(runId, "tc_remote", "remote_tool", { z: 1 });
  await insertRow("actions", {
    id: aid, workspaceId, runId, toolCallId: "tc_remote", name: "remote_tool", args: "{}",
    status: "awaiting_approval", result: null, createdAt: now(), updatedAt: now(),
  });
  const d = await decideApproval(ctx, aid, true, "远端实例在跑");
  assert.equal(d.ok, true);
  assert.equal(d.resumed, false);
  assert.equal((await findRow("actions", { id: aid })).status, "approved");
  assert.ok((await eventsOfRun(runId)).some((e) => e.type === "approval_decided"), "前端要靠这个事件移除待批卡片");
});

// ============================================================
// Solo 模式（2026-10-06）：Agent 独立跑完整个任务，需要审批的工具一律自动放行并留痕
// ============================================================
test("Solo：需要审批的工具直接放行，不发 approval_required；actions 行 approved、decidedBy=solo", { timeout: 5000 }, async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent({ soloMode: true } as any);
  const r = await hookWith(ctx, agent).handler({ lane: "main", runId, toolCallId: "tc_solo", toolName: "danger_tool", args: { x: 1 } }, chordContext);
  assert.equal(r, undefined, "Solo 下应直接放行");
  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.status, "approved");
  assert.equal(row.decidedBy, "solo");
  assert.ok(!(await eventsOfRun(runId)).some((e) => e.type === "approval_required"));
});

test("Solo：子 Agent 自己没开 Solo，但顶层运行的 Agent 开了——子运行的审批同样自动放行", { timeout: 5000 }, async () => {
  const { cascadeParent } = await import("../server/engine/run-tree");
  const { registerRun } = await import("../server/engine/run-context");
  const parentRun = id("run");
  const childRun = id("run");
  await makeRun(parentRun);
  await makeRun(childRun);
  const parentAgent = await makeAgent({ soloMode: true } as any);
  const childAgent = await makeAgent();
  const unregister = registerRun({ runId: parentRun, ctx, agent: parentAgent as any, tc: {} as any, sessionId: "s", turns: 0 });
  cascadeParent.set(childRun, parentRun);
  try {
    const r = await hookWith(ctx, childAgent).handler({ lane: "sub:x", runId: childRun, toolCallId: "tc_child", toolName: "danger_tool", args: { y: 2 } }, chordContext);
    assert.equal(r, undefined);
    assert.equal(((await actionsOfRun(childRun))[0] as any).decidedBy, "solo");
  } finally {
    cascadeParent.delete(childRun);
    unregister();
  }
});

test("K-31：等人确认的时间按运行累计（approvalWaitMs），运行时间上限不把它算进去；默认审批等待 30 分钟", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const hook = hookWith(ctx, agent);
  assert.equal(approvalWaitMs(runId), 0);
  const p = hook.handler({ lane: "main", runId, toolCallId: "tcw", toolName: "risky_tool", args: { w: 1 } }, chordContext);
  const pendingRow = await waitForAwaitingApproval(runId);
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(approvalWaitMs(runId) >= 100, "等待中的也算");
  await decideApproval(ctx, pendingRow.id, true, "");
  await p;
  const after = approvalWaitMs(runId);
  assert.ok(after >= 100);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(approvalWaitMs(runId), after, "确认之后不再累计");
  const { agentSchema } = await import("../server/store");
  assert.equal(agentSchema.shape.approvalTimeoutSeconds.parse(undefined), 1800);
  const { runTimeLeftMs } = await import("../server/engine/approval");
  assert.equal(runTimeLeftMs({ startedAt: 1000, limitMs: 180_000, waitedMs: 600_000, now: 601_000 + 60_000 }), 120_000, "扣掉等人确认的 10 分钟，只用了 1 分钟");
  assert.equal(runTimeLeftMs({ startedAt: 0, limitMs: 1000, waitedMs: 0, now: 5000 }), 0);
});

test("K-31：等了一会儿还没人确认，给发起人发一条站内通知（点开回到会话）；确认得快就不发", async () => {
  _setApprovalRemindMsForTests(80);
  try {
    const runId = id("run");
    await makeRun(runId);
    const agent = await makeAgent();
    const hook = hookWith(ctx, agent);
    const p = hook.handler({ lane: "main", runId, toolCallId: "tcr", toolName: "risky_tool", args: { r: 1 } }, chordContext);
    const row = await waitForAwaitingApproval(runId);
    const { findRows } = await import("./helpers/db.ts");
    const notified = async (rid: string) =>
      (await findRows("notifications", { userId: ctx.userId, kind: "approval_pending" })).filter((n: any) => n.assetId === "session_for_" + rid);
    // 等通知出现（条件等待），不是睡一个估计够用的时长
    const t0 = Date.now();
    while (!(await notified(runId)).length) {
      if (Date.now() - t0 > 10_000) throw new Error("等待审批提醒通知超时");
      await new Promise((r) => setTimeout(r, 10));
    }
    const ntf = await notified(runId);
    assert.equal(ntf.length, 1);
    assert.equal(JSON.parse(ntf[0].data).name, "risky_tool");
    // 工具名一起存（N9a-2）：认得的工具，通知按界面语言写名字
    assert.equal(JSON.parse(ntf[0].data).tool, "risky_tool");
    assert.equal(ntf[0].readAt, null);
    await decideApproval(ctx, row.id, true, "");
    await p;
    // 处理过了：这条提醒标为已读（真实模型走查 11 G7：铃铛里已经确认过的还是未读）
    assert.notEqual((await notified(runId))[0].readAt, null, "确认后提醒标已读");

    // 确认得快：决策在提醒计时器启动之前就已发出（actions 行一可见就决策），
    // 并把决策的落库卡在提醒到点之后——这正是 pg / mysql 上决策落库要几次往返时的
    // 真实时序：人已经点了确认（等待方已被取走），提醒仍不能发。以前提醒只看
    // h.settled（唤醒之后才为 true），这里会多发一条「还在等你确认」。
    const quick = id("run");
    await makeRun(quick);
    const { getDataSource } = await import("../server/db/data-source.ts");
    const ds = getDataSource();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let taken!: () => void;
    const decisionTaken = new Promise<void>((r) => (taken = r));
    let decision: Promise<unknown> | undefined;
    const subscriber = {
      afterInsert(e: any) {
        if (e.metadata?.tableName === "actions" && e.entity?.runId === quick && !decision) {
          decision = decideApproval(ctx, e.entity.id, true, "");
          // 等到决策取走等待方（它紧接着就发 UPDATE）再让钩子继续去启动提醒计时器
          return decisionTaken;
        }
      },
      beforeUpdate(e: any) {
        if (e.metadata?.tableName === "actions" && decision && e.entity?.status === "approved") {
          taken();
          return gate;
        }
      },
    };
    ds.subscribers.push(subscriber as any);
    try {
      const p2 = hook.handler({ lane: "main", runId: quick, toolCallId: "tcq", toolName: "risky_tool", args: { r: 2 } }, chordContext);
      // runs.status 变成 awaiting_approval = waitForHuman 已经启动了提醒计时器
      const t1 = Date.now();
      while ((await findRows("runs", { id: quick }))[0]?.status !== "awaiting_approval") {
        if (Date.now() - t1 > 10_000) throw new Error("等待进入 awaiting_approval 超时");
        await new Promise((r) => setTimeout(r, 5));
      }
      // 让提醒计时器到点：计时器只会晚到不会早到，这个更晚到期的计时器一定排在它后面
      await new Promise((r) => setTimeout(r, 160));
      open();
      await decision;
      await p2;
      // 等待结束时会等在途的提醒写完，所以这里读到的就是最终结果
      assert.equal((await notified(quick)).length, 0, "已经确认（决策在落库途中）的审批不应再发提醒");
    } finally {
      open();
      ds.subscribers.splice(ds.subscribers.indexOf(subscriber as any), 1);
    }
  } finally {
    _setApprovalRemindMsForTests(undefined);
  }
});
