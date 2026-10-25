// 确认卡「不，改成…」（T 可信与可控，设计 §4）：拒绝并把修改意见交回给模型——工具结果以「用户拒绝了本次工具调用，并要求改成」开头，
// 写明这一步没有执行、按用户说的改好后重新调用；落库（reason + answer 标记），跨实例轮询也认得；步骤行写「你让 Kumi 改成：…」。
import { BACKGROUND_CONTEXT } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, updateRows, actionsOfRun, eventsOfRun } from "./helpers/db.ts";
import { toolFailure, toolFailureView } from "../shared/tool-error.ts";

await setupTestDb("approval-revise");
after(async () => { await teardownTestDb(); });

const { now, id, addResource } = await import("../server/store");
const { createApprovalHook, decideApproval, reviseReason, computeActionId, _setApprovalPollMsForTests } = await import("../server/engine/approval");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_approval_revise";
await seedWorkspace({ workspaceId, userId: "u_fixture", name: "Revise" });
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };
const chordContext = BACKGROUND_CONTEXT;
const hookWith = (agent: any) => createApprovalHook(() => ({ ctx, agent, needsApproval: () => true, labelFor: (n: string) => n }));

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
 * pg 下测试走另一条连接，可能在钩子恢复执行之前就读到这一行——只等行的话，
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


test("不，改成…：block 的话以「用户拒绝了本次工具调用，并要求改成」开头、带上原话、说明没有执行并要重新调用；理由与标记落库", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const p = hookWith(agent).handler({ lane: "main", runId, toolCallId: "tc_r1", toolName: "update_budget", args: { budget: 500 } }, chordContext);
  const pending = await waitForAwaitingApproval(runId);
  await decideApproval(ctx, pending.id, false, "预算改成 300", undefined, { revise: true });
  const r = await p;
  const text = r?.block?.reason ?? "";
  assert.match(text, /^用户拒绝了本次工具调用，并要求改成：「预算改成 300」。这一步没有执行/);
  assert.match(text, /重新调用/);
  const row = (await actionsOfRun(runId))[0] as any;
  assert.equal(row.status, "rejected");
  assert.equal(row.reason, "预算改成 300");
  assert.deepEqual(JSON.parse(row.answer), { revise: true });
  const ev = (await eventsOfRun(runId, "approval_decided")).map((e) => JSON.parse(e.data));
  assert.equal(ev.at(-1).revise, true);
});

test("不，改成…：没写字不行（400）；允许执行时 revise 不生效", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const p = hookWith(agent).handler({ lane: "main", runId, toolCallId: "tc_r2", toolName: "update_budget", args: { budget: 1 } }, chordContext);
  const pending = await waitForAwaitingApproval(runId);
  await assert.rejects(decideApproval(ctx, pending.id, false, "  ", undefined, { revise: true }), (e: any) => e.status === 400);
  await decideApproval(ctx, pending.id, true, "", undefined, { revise: true });
  const r = await p;
  assert.equal(r?.block, undefined);
});

test("跨实例：别处写了「改成」的拒绝，本进程轮询到时同样按「改成」交给模型", { timeout: 5000 }, async () => {
  _setApprovalPollMsForTests(30);
  try {
    const runId = id("run");
    await makeRun(runId);
    const agent = await makeAgent({ approvalTimeoutSeconds: 4 });
    const p = hookWith(agent).handler({ lane: "main", runId, toolCallId: "tc_r3", toolName: "x_tool", args: { a: 1 } }, chordContext);
    const row = await waitForAwaitingApproval(runId);
    await updateRows("actions", { id: row.id }, { status: "rejected", decidedBy: "u_other", reason: "换成第二个", answer: JSON.stringify({ revise: true }), updatedAt: now() });
    assert.match((await p)?.block?.reason ?? "", /^用户拒绝了本次工具调用，并要求改成：「换成第二个」/);
  } finally {
    _setApprovalPollMsForTests(undefined);
  }
});

test("步骤行：「改成」认成拒绝（不算失败），写「你让 Kumi 改成：…」；原话里有「」也取得全", () => {
  const f = toolFailure(reviseReason("把「双 11」换成「618」"));
  assert.equal(f.kind, "denied");
  assert.equal((f as { revise?: string }).revise, "把「双 11」换成「618」");
  assert.deepEqual(toolFailureView(f), { key: "你让 Kumi 改成：「{text}」", params: { text: "把「双 11」换成「618」" } });
  assert.deepEqual(toolFailureView(toolFailure("用户拒绝了本次工具调用（用户在确认卡上没有确认）")), { key: "你拒绝了这一步" });
});

test("复核 I3：崩溃重放时这一行已经是「改成」的拒绝——照样按「改成」交给模型（不是只给原话）", async () => {
  const runId = id("run");
  await makeRun(runId);
  const agent = await makeAgent();
  const event = { lane: "main", runId, toolCallId: "tc_replay", toolName: "update_budget", args: { budget: 9 } };
  await insertRow("actions", { id: computeActionId(runId, event.toolCallId, event.toolName, event.args), workspaceId, runId, toolCallId: event.toolCallId, name: event.toolName, args: JSON.stringify(event.args), status: "rejected", decidedBy: "u_fixture", reason: "预算改成 300", answer: JSON.stringify({ revise: true }), result: null, createdAt: now(), updatedAt: now() });
  const r = await hookWith(agent).handler(event as never, chordContext);
  assert.match(r?.block?.reason ?? "", /^用户拒绝了本次工具调用，并要求改成：「预算改成 300」/);
});
