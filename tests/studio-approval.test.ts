import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-approval-"));

const { db, now, id, addResource } = await import("../server/store");
const {
  createApprovalHook,
  decideApproval,
  onApprovalRequired,
} = await import("../server/studio/approval");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

// 跟 tests/studio-harness.test.ts 一致的写法：单一共享工作空间，只是为了满足外键
// 约束（actions.runId -> runs.id -> runs.sessionId -> sessions.id -> workspaceId）。
const workspaceId = "ws_studio_approval_fixture";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Approval Fixture",
  now(),
);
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

  const hook = createApprovalHook(ctx, agent, runId);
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

  const hook = createApprovalHook(ctx, agent, runId);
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

  const hook = createApprovalHook(ctx, agent, runId);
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
  const hook1 = createApprovalHook(ctx, agent, runId);
  const p1 = hook1.handler(event, chordContext);
  const pending = await waitForAwaitingApproval(runId);
  decideApproval(ctx, pending.id, true, "");
  await p1;

  // 模拟进程重启：全新的钩子实例（内存态——pending Map、in-flight Promise——全丢），
  // 同一个 event 重放。
  const hook2 = createApprovalHook(ctx, agent, runId);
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
