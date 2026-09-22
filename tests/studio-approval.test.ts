import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-approval-"));

const { db, now, id, addResource } = await import("../server/store");
const {
  createApprovalHook,
  computeActionId,
  decideApproval,
  onApprovalRequired,
} = await import("../server/studio/approval");
const { compileTools, toolNeedsApproval } = await import(
  "../server/studio/tools"
);
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { StudioToolContext } from "../server/studio/tools";

// 跟 tests/studio-harness.test.ts 一致的写法：单一共享工作空间，只是为了满足外键
// 约束（actions.runId -> runs.id -> runs.sessionId -> sessions.id -> workspaceId）。
const workspaceId = "ws_studio_approval_fixture";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Approval Fixture",
  now(),
);
// before_tool 钩子现在会对没有 apiKeyId 的（cookie 会话）上下文重新查 memberships
// 表（与 server/studio/tools.ts 的 check() 用同一个模式），所以这里需要一条真实的
// membership 行（以及它外键指向的 users 行）。
db.prepare(
  "INSERT INTO users(id,email,name,password,createdAt) VALUES(?,?,?,?,?)",
).run("u_fixture", "u_fixture@example.com", "u_fixture", "x", now());
db.prepare(
  "INSERT INTO memberships(workspaceId,userId,role) VALUES(?,?,?)",
).run(workspaceId, "u_fixture", "owner");
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };
const chordContext = BACKGROUND_CONTEXT;

// createApprovalHook 内部对 actions/runs/events 三张表都有写入，其中
// actions.runId REFERENCES runs(id)、events.runId REFERENCES runs(id)、
// runs.sessionId REFERENCES sessions(id)——这里补齐这条外键链，让每个测试用的
// runId 都对应一行真实存在的 sessions/runs 记录（brief 里的示例测试代码没有处理
// 这一层，是因为它只是"意图说明"，不是可直接运行的代码，见任务交底）。
function makeRun(runId: string): void {
  const sessionId = "session_for_" + runId;
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(sessionId, workspaceId, "agent_placeholder", "fixture session", now(), now());
  db.prepare(
    "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
  ).run(runId, workspaceId, sessionId, "running", "live", "{}", now());
}

function makeAgent(overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手",
    color: "blue",
    providerId: "provider_placeholder",
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: false,
    memoryWrite: false,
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
  return addResource(ctx, "agent", "Fixture agent", cfg);
}

/** 由于 createApprovalHook 的 handler 在真正等待人类决策前没有任何 await 点
 * （所有 db 读写都是同步的 node:sqlite 调用），handler(event, ctx) 返回的 promise
 * 一旦拿到手，"向人发起审批"这一段就已经同步跑完了。这里仍然做一次轮询等待，
 * 而不是假设同步时序——这是对实现细节的防御，不是对它的依赖。*/
async function waitForAwaitingApproval(runId: string, timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    const row = db
      .prepare(
        "SELECT * FROM actions WHERE runId=? AND status='awaiting_approval' ORDER BY createdAt DESC LIMIT 1",
      )
      .get(runId) as any;
    if (row) return row;
    if (Date.now() - start > timeoutMs)
      throw new Error("等待 awaiting_approval 超时：runId=" + runId);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("命中 autoApprove 白名单的工具直接放行并记 decidedBy=auto", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent({ autoApprove: ["safe_tool"] });

  const hook = createApprovalHook(ctx, agent);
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

  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.ok(row, "应在 actions 表留下一条记录");
  assert.equal(row.status, "approved");
  assert.equal(row.decidedBy, "auto", "应记 decidedBy=auto");
});

test("拒绝审批时返回 block 并带上理由，理由落库", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent();

  const hook = createApprovalHook(ctx, agent);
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
  decideApproval(ctx, pending.id, false, "参数不对");
  const r = await p;

  assert.equal(r?.block?.reason, "参数不对", "block.reason 应带上拒绝理由");

  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.equal(row.status, "rejected");
  assert.equal(row.reason, "参数不对", "拒绝理由必须落库");
});

test("超时未处理按拒绝处理", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent({ approvalTimeoutSeconds: 0.05 });

  const hook = createApprovalHook(ctx, agent);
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

  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.equal(row.status, "rejected");
});

test("崩溃重启后钩子重跑，已有决策直接采用，不重复询问", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent();
  const event = {
    lane: "main",
    runId,
    toolCallId: "tc4",
    toolName: "risky_tool",
    args: { z: 3 },
  };

  // 第一次：人工批准。
  const hook1 = createApprovalHook(ctx, agent);
  const p1 = hook1.handler(event, chordContext);
  const pending = await waitForAwaitingApproval(runId);
  decideApproval(ctx, pending.id, true, "");
  await p1;

  // 模拟进程重启：全新的钩子实例（内存态——pending Map、in-flight Promise——全丢），
  // 同一个 event 重放。
  const hook2 = createApprovalHook(ctx, agent);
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
  makeRun(runId);
  // approvalTimeoutSeconds 故意设很短：如果修复缺失，钩子不会在进入等待前就
  // 拒绝，而是走到"向人发起审批"分支，此时靠短超时让测试能在合理时间内失败，
  // 而不是挂到默认的 300s。
  const agent = makeAgent({ approvalTimeoutSeconds: 0.05 });

  // 独立的 userId，只影响这一条 membership 行，不干扰其它测试共用的 u_fixture。
  const revokedUserId = "u_revoked_mid_run_approval";
  db.prepare(
    "INSERT INTO users(id,email,name,password,createdAt) VALUES(?,?,?,?,?)",
  ).run(revokedUserId, revokedUserId + "@example.com", revokedUserId, "x", now());
  db.prepare(
    "INSERT INTO memberships(workspaceId,userId,role) VALUES(?,?,?)",
  ).run(workspaceId, revokedUserId, "owner");
  const revokedCtx: Context = {
    workspaceId,
    userId: revokedUserId,
    role: "owner",
  };

  const hook = createApprovalHook(revokedCtx, agent);

  // 撤权：删除 membership 行，模拟运行期间被踢出工作空间。
  db.prepare(
    "DELETE FROM memberships WHERE workspaceId=? AND userId=?",
  ).run(workspaceId, revokedUserId);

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
  makeRun(runId);
  const agent = makeAgent({ autoApprove: ["safe_tool"] });

  const apiKeyUserId = "u_api_key_no_membership";
  assert.equal(
    db
      .prepare("SELECT 1 FROM memberships WHERE workspaceId=? AND userId=?")
      .get(workspaceId, apiKeyUserId),
    undefined,
    "前提：这个 userId 确实没有 membership 行",
  );
  const apiKeyCtx: Context = {
    workspaceId,
    userId: apiKeyUserId,
    role: "editor",
    apiKeyId: "key_fixture_no_membership",
  };

  const hook = createApprovalHook(apiKeyCtx, agent);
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

  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.ok(row, "应在 actions 表留下一条记录");
  assert.equal(row.status, "approved");
});

test("old.status 为非终态（崩溃恰好发生在等待人类决策的当口）时重新发起审批", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent();
  const event = {
    lane: "main",
    runId,
    toolCallId: "tc5",
    toolName: "risky_tool",
    args: { w: 5 },
  };
  const aid = computeActionId(runId, event.toolName, event.args);

  // 模拟"崩溃恰好发生在等待人类决策的当口"：actions 表里已经有一条记录，但状态
  // 停留在 awaiting_approval——决策从未真正落地（不同于"approved"/"rejected"两种
  // 已有决策的分支）。
  db.prepare(
    "INSERT INTO actions(id,workspaceId,runId,toolCallId,name,args,status,result,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?)",
  ).run(
    aid,
    workspaceId,
    runId,
    "tc-crashed",
    event.toolName,
    JSON.stringify(event.args),
    "awaiting_approval",
    null,
    now(),
    now(),
  );

  const hook = createApprovalHook(ctx, agent);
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
    assert.equal(asked, true, "没有决策可复用时，必须重新向用户发起一轮审批");

    decideApproval(ctx, pending.id, true, "");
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
// compileTools（server/studio/tools.ts）另外产出 tc.approvalPolicy，登记哪些工具
// 不需要审批；toolNeedsApproval(tc, name) 把它转成一个可以直接喂给 needsApproval
// 的判定函数。

test("needsApproval 返回 false 时，工具调用完全放行：不查/写 actions 表、不发 approval_required、不阻塞", { timeout: 3000 }, async () => {
  const runId = id("run");
  makeRun(runId);
  // approvalTimeoutSeconds 故意设很短：如果豁免机制没有生效，钩子会走到"向人发起
  // 审批"分支并挂起等待，用短超时让测试能在合理时间内失败，而不是拖到默认 300s。
  const agent = makeAgent({ approvalTimeoutSeconds: 0.05 });

  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  const hook = createApprovalHook(ctx, agent, (name) => name !== "search_memory");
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
    const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId);
    assert.equal(
      row,
      undefined,
      "不需要审批的工具不应在 actions 表留下任何记录（不是自动批准，是完全不经过这条流程）",
    );
  } finally {
    off();
  }
});

test("needsApproval 返回 true 的工具（未被豁免）仍然正常走完整审批流程", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent();

  const hook = createApprovalHook(ctx, agent, (name) => name !== "search_memory");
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
  decideApproval(ctx, pending.id, true, "");
  const r = await p;
  assert.equal(r?.block, undefined, "人工批准后应当放行");
  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.equal(row.status, "approved");
  assert.notEqual(row.decidedBy, "auto", "人工批准不应记成 auto");
});

test("不传 needsApproval 时默认所有工具都走审批（迁移前的旧行为不变）", async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent({ autoApprove: ["search_memory"] });

  // 不传第三参：应表现得跟"所有工具都需要审批，只有 autoApprove 能跳过"完全一致。
  const hook = createApprovalHook(ctx, agent);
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
  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get(runId) as any;
  assert.ok(row, "默认策略下，即便是 search_memory 也应在 actions 表留痕");
  assert.equal(row.decidedBy, "auto", "命中 autoApprove 才放行，走的是白名单分支");
});

test("集成：compileTools 产出的 approvalPolicy 接入 createApprovalHook 后，search_memory 调用不再触发审批", { timeout: 5000 }, async () => {
  const runId = id("run");
  makeRun(runId);
  const agent = makeAgent({ memoryEnabled: true, memoryWrite: false });
  const sessionId = "session_for_" + runId;

  const tc: StudioToolContext = {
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
  compileTools(tc);

  let asked = false;
  const off = onApprovalRequired(() => {
    asked = true;
  });
  const hook = createApprovalHook(ctx, agent, (name) => toolNeedsApproval(tc, name));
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
    decideApproval(ctx, pending.id, true, "");
    const r2 = await p2;
    assert.equal(r2?.block, undefined);
  } finally {
    off();
  }
});
