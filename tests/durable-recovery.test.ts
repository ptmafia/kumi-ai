// 恢复批 V1 / V2（迁移计划 §5.3）：durable 轨道下的重启恢复、审批跨重启、失联实例接管——进程内版本。
//
// 「重启」在进程内这样模拟：suspendDurableHost() 关掉进程内宿主（与停机交接同一条路：Harness 落盘、释放所有权，运行落成
// suspended、不收尾），再调启动接管 settleInterruptedRunsAtStartup()（server/index.ts 启动时调的同一个函数）。真正的 kill -9
// 见 tests/durable-kill9.test.ts（子进程）。
//
// 这里同时是 tests/engine-wiring.test.ts 里原「恢复批 V1」旧运行时用例（收尾批 E3 已删）在 durable 下的改写：
// 每条用例名后面的括号写明对应的旧用例。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, updateRows, eventsOfRun, stopInflightRuns, insertRow, deleteRows } from "./helpers/db.ts";
import { startScriptedChat, startCountingTool, seedCrashScenario, type ChatReply, type ChatRequest } from "./helpers/durable-crash.ts";

await setupTestDb("durable-recovery");
after(async () => {
  await teardownTestDb();
});

const { now } = await import("../server/store.ts");
const { runWithHarness, whenRunSettles, decideKumiAction, steerKumiRun } = await import("../server/engine/wiring.ts");
const { harnessRuns } = await import("../server/engine/concurrency.ts");
const { settleInterruptedRunsAtStartup, RESUMED_NOTICE, TAKEOVER_NOTICE } = await import("../server/engine/recovery.ts");
const { reclaimStaleRuns, INSTANCE_ID, INSTANCE_STALE_MS } = await import("../server/engine/instance.ts");
const { suspendDurableHost } = await import("../server/engine/durable/kumi-run.ts");
const { _setApprovalPollMsForTests } = await import("../server/engine/approval.ts");
const { durableRootEntries, displayMessage, isVisibleEntry } = await import("../server/engine/durable/read.ts");
/** 会话记录里看得见的消息（角色 + 文字） */
async function readDurableTranscript(workspaceId: string, sessionId: string): Promise<{ role: string; text: string }[]> {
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
_setApprovalPollMsForTests(30);

const { ctx } = await seedWorkspace({ workspaceId: "ws_durable_recovery", userId: "u_recovery" });

afterEach(async () => {
  const left = [...harnessRuns.keys()];
  if (!left.length) return;
  await stopInflightRuns();
  assert.fail("用例结束时仍有运行在途：" + left.join(", "));
});

/** 「服务停了又起来」：交接（不收尾）→ 启动接管 */
async function restart(runId: string): Promise<{ resumed: number }> {
  await suspendDurableHost();
  await whenRunSettles(runId);
  const r = await settleInterruptedRunsAtStartup();
  return { resumed: r.resumed };
}

async function waitRow(table: Parameters<typeof findRows>[0], where: Record<string, unknown>, ok: (row: any) => boolean, timeoutMs = 10_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = (await findRows(table, where)).find(ok);
    if (row) return row;
    if (Date.now() > deadline) throw new Error(`等 ${table} ${JSON.stringify(where)} 超时`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function settled(runId: string): Promise<any> {
  await whenRunSettles(runId);
  return findRow("runs", { id: runId });
}

const toolResultText = (r: ChatRequest) => (r.lastRole === "tool" ? r.lastText : "");

async function scenario(label: string, o: { approval: boolean; reply: (r: ChatRequest) => ChatReply; agent?: Record<string, unknown> | ((toolName: string) => Record<string, unknown>) }) {
  const chat = await startScriptedChat(o.reply);
  const tool = await startCountingTool();
  const seeded = await seedCrashScenario(ctx, { chatBase: chat.base, toolUrl: tool.url, approval: o.approval, label, ...(o.agent ? { agent: o.agent } : {}) });
  return { chat, tool, ...seeded, close: async () => (await chat.close(), await tool.close()) };
}

test("运行中服务重启：模型请求进行到一半被打断，重启后接着把同一次运行跑完（旧：Task 17b 会话不再卡死）", async () => {
  let hang = true;
  const s = await scenario("mid-generation", { approval: false, reply: () => (hang ? { type: "hang" } : { type: "text", text: "续跑完成" }) });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "你好");
    await s.chat.waitFor(1);
    hang = false;
    const r = await restart(runId);
    assert.equal(r.resumed, 1, "启动接管接上了这一次运行");
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.chat.requests.length, 2, "重启后重发了一次模型请求");
    assert.equal((await findRow("sessions", { id: s.sessionId })).activeRun, null, "会话锁释放");
    const notices = (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text);
    assert.ok(notices.includes(RESUMED_NOTICE), "会话里提示已接着进行：" + JSON.stringify(notices));
    assert.equal((await eventsOfRun(runId, "run_finished")).length, 1, "只有一次 run_finished");
    // 记录里用户消息只有一条（resume 不重复提交），回答是续跑的那段
    const transcript = await readDurableTranscript(ctx.workspaceId, s.sessionId);
    assert.deepEqual(transcript.filter((m) => m.role === "user").map((m) => m.text), ["你好"]);
    assert.equal(transcript.filter((m) => m.role === "assistant").at(-1)?.text, "续跑完成");
  } finally {
    await s.close();
  }
});

test("等审批时服务重启：审批卡仍然有效，重启后批准，工具只执行一次（旧：限制 A(b) / A(b') 审批落为 expired）", async () => {
  const s = await scenario("approval-restart", {
    approval: true,
    reply: (r) => (toolResultText(r) ? { type: "text", text: "订单已记录" } : { type: "tool" }),
  });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    const r = await restart(runId);
    assert.equal(r.resumed, 1);
    assert.equal((await findRow("actions", { id: card.id })).status, "awaiting_approval", "审批卡没有因重启失效");
    assert.equal((await findRow("runs", { id: runId })).status === "interrupted", false);
    // 重启后钩子重跑：同一个动作号（memo），审批卡重新发到前端
    let required: string[] = [];
    for (const deadline = Date.now() + 10_000; required.length < 2 && Date.now() < deadline; await new Promise((r) => setTimeout(r, 20)))
      required = (await eventsOfRun(runId, "approval_required")).map((e) => JSON.parse(e.data).actionId);
    assert.ok(required.length >= 2 && required.every((x) => x === card.id), "重启前后是同一张卡：" + JSON.stringify(required));
    assert.equal((await findRows("actions", { runId })).length, 1, "没有新建第二条审批记录");
    assert.equal(s.tool.calls(), 0, "批准之前没有执行");
    await decideKumiAction(ctx, card.id, true);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "工具只执行一次");
    assert.equal((await findRow("actions", { id: card.id })).status, "completed");
  } finally {
    await s.close();
  }
});

test("优雅停机（SIGTERM 走的同一串：排空第一阶段 → 交接 → 关会话）时在等审批：运行不取消、不中断，重启后确认卡仍可操作，批准后接着执行", async () => {
  const { finishHarnessRuns, suspendHarnessRuns } = await import("../server/engine/concurrency.ts");
  const { closeKumiHost } = await import("../server/engine/durable/kumi-run.ts");
  const s = await scenario("approval-sigterm", {
    approval: true,
    reply: (r) => (toolResultText(r) ? { type: "text", text: "订单已记录" } : { type: "tool" }),
  });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    // server/index.ts stop()：开发环境 DRAIN_TIMEOUT_MS=0 → 第一阶段立刻结束（只在等人），第二阶段交接，最后关会话
    const first = await finishHarnessRuns(0);
    assert.equal(first.finished, false);
    const handed = await suspendHarnessRuns(5_000);
    assert.equal(handed.settled, true, "交接后运行落定（不挂住停机）");
    await closeKumiHost();
    const down = await findRow("runs", { id: runId });
    assert.ok(!["cancelled", "interrupted", "failed"].includes(down.status), "停机没有把运行收尾：" + down.status + " " + (down.error ?? ""));
    assert.equal((await findRow("actions", { id: card.id })).status, "awaiting_approval", "确认卡没有被强制拒绝");
    assert.equal((await eventsOfRun(runId, "run_finished")).length, 0, "停机没有发 run_finished");

    const r = await settleInterruptedRunsAtStartup();
    assert.equal(r.resumed, 1, "启动接管接上了这次运行");
    await decideKumiAction(ctx, card.id, true);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "批准后工具执行一次");
    assert.equal((await findRow("actions", { id: card.id })).status, "completed");
  } finally {
    await s.close();
  }
});

test("服务停着时有人批准了：重启后直接放行，不再等、不重复问，工具只执行一次", async () => {
  const s = await scenario("approved-while-down", {
    approval: true,
    reply: (r) => (toolResultText(r) ? { type: "text", text: "订单已记录" } : { type: "tool" }),
  });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    await suspendDurableHost();
    await whenRunSettles(runId);
    // 停机期间别的实例上有人点了批准：决定只落进 actions 表
    await decideKumiAction(ctx, card.id, true);
    const before = (await eventsOfRun(runId, "approval_required")).length;
    assert.equal((await settleInterruptedRunsAtStartup()).resumed, 1);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1);
    assert.equal((await eventsOfRun(runId, "approval_required")).length, before, "已批准的不再发审批卡");
  } finally {
    await s.close();
  }
});

test("非幂等工具执行中服务重启：不重跑，模型拿到 interrupted；审批记录改「结果未知」，会话里提示（旧：Task 17b / 限制 A(c)）", async () => {
  const s = await scenario("mid-tool", {
    approval: true,
    reply: (r) => (toolResultText(r) ? { type: "text", text: "已核实：这一单可能已经记上，请到记录里核对。" } : { type: "tool" }),
  });
  try {
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    await decideKumiAction(ctx, card.id, true);
    await s.tool.waitFor(1);
    await restart(runId);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "unsafe 工具不重跑");
    const toModel = s.chat.requests.at(-1)!;
    assert.equal(toModel.lastRole, "tool");
    assert.match(toModel.lastText, /interrupted and may have partially run/, "模型拿到 interrupted 结果");
    assert.equal((await findRow("actions", { id: card.id })).status, "unknown", "可能已经生效：结果未知");
    const ie = (await eventsOfRun(runId, "interrupted_effects")).map((e) => JSON.parse(e.data));
    assert.equal(ie.length, 1);
    assert.equal(ie[0].interrupted[0].toolName, s.toolName);
    const effects = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effects.length, 1, "非幂等调用记进中断记录（同参数重调先问人）");
    assert.equal(effects[0].announcedRunId, runId);
    // 事件都挂在同一次运行上：工具开始一次（重启前）、结束一次（重启后的 interrupted）
    const started = await eventsOfRun(runId, "tool_started");
    const finished = (await eventsOfRun(runId, "tool_finished")).map((e) => JSON.parse(e.data));
    assert.equal(started.length, 1);
    assert.equal(finished.length, 1);
    assert.equal(finished[0].isError, true);
  } finally {
    await s.close();
  }
});

test("中断后模型用同样参数重调非幂等工具：先问人（retry_after_interrupt）；拒绝后不执行，批准后才执行（旧：限制 A-2(a) / (a')）", async () => {
  let toolResults = 0;
  const s = await scenario("retry-guard", {
    approval: false,
    reply: (r) => {
      if (r.lastRole !== "tool") return { type: "tool" };
      toolResults++;
      // 第一次拿到 interrupted：同参数再调一次；之后收尾
      return toolResults === 1 ? { type: "tool" } : { type: "text", text: "好的" };
    },
  });
  try {
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await s.tool.waitFor(1);
    s.tool.setHang(false);
    await restart(runId);
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    // 审批行先落库、approval_required 事件随后写入（事件链异步落库）：等事件到了再看（pg 门槛跑表里负载高时读早了）
    let req: any;
    for (const deadline = Date.now() + 10_000; !req && Date.now() < deadline; await new Promise((r) => setTimeout(r, 20)))
      req = (await eventsOfRun(runId, "approval_required")).map((e) => JSON.parse(e.data)).find((d) => d.actionId === card.id);
    assert.ok(req, "发了审批卡");
    assert.equal(req.reason, "retry_after_interrupt", "平时不用确认的工具，中断后同参数重调也要问人");
    await decideKumiAction(ctx, card.id, false, "先别重复");
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1, "拒绝后没有再执行");
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.ok(effect.acknowledgedAt, "人做了决定，中断记录算确认过");

    // 批准的分支：新的一次中断 → 重调 → 批准 → 执行（次数 +1）
    toolResults = 0;
    s.tool.setHang(true);
    const second = await runWithHarness(ctx, s.agentId, s.sessionId, "再记一单");
    await s.tool.waitFor(2);
    s.tool.setHang(false);
    await restart(second.runId);
    const card2 = await waitRow("actions", { runId: second.runId }, (a) => a.status === "awaiting_approval");
    await decideKumiAction(ctx, card2.id, true);
    assert.equal((await settled(second.runId)).status, "completed");
    assert.equal(s.tool.calls(), 3, "批准后才执行");
  } finally {
    await s.close();
  }
});

test("Solo：中断后同参数重调直接拒绝，不挂起等人、不重复执行（旧：Solo 中断重调）", async () => {
  let toolResults = 0;
  const s = await scenario("solo-retry", {
    approval: true,
    agent: { soloMode: true },
    reply: (r) => {
      if (r.lastRole !== "tool") return { type: "tool" };
      toolResults++;
      return toolResults === 1 ? { type: "tool" } : { type: "text", text: "好的" };
    },
  });
  try {
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await s.tool.waitFor(1);
    s.tool.setHang(false);
    await restart(runId);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 1);
    const rejected = (await findRows("actions", { runId })).filter((a: any) => a.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].decidedBy, "solo");
  } finally {
    await s.close();
  }
});

test("等审批期间用户发来新消息：进 inbox 排队（queue_updated 带这条），批准后同一次运行接着读到它", async () => {
  const s = await scenario("steer-while-waiting", {
    approval: true,
    reply: (r) => {
      if (toolResultText(r)) return { type: "text", text: "订单已记录" };
      if (r.lastRole === "user" && r.lastText.includes("顺便")) return { type: "text", text: "收到补充" };
      return { type: "tool" };
    },
  });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    const q = await steerKumiRun(ctx, runId, "顺便备注加急", "followUp");
    assert.equal(q.ok, true);
    const queued = await waitRow("events", { runId, type: "queue_updated" }, (e) => JSON.parse(e.data).items?.some((i: any) => i.text === "顺便备注加急"));
    assert.ok(queued, "排队显示里有这条消息");
    assert.equal(s.chat.requests.length, 1, "等审批时没有打断去回答它");
    await decideKumiAction(ctx, card.id, true);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.ok(s.chat.requests.some((r) => r.lastRole === "user" && r.lastText.includes("顺便备注加急")), "批准后读到了排队的消息");
  } finally {
    await s.close();
  }
});

test("失联实例的运行：活着的实例拿到所有权后接着跑，并提示已交接（旧：多实例淘汰陈旧 harness 缓存）", async () => {
  let hang = true;
  const s = await scenario("takeover", { approval: false, reply: () => (hang ? { type: "hang" } : { type: "text", text: "接管后完成" }) });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "你好");
    await s.chat.waitFor(1);
    hang = false;
    await suspendDurableHost();
    await whenRunSettles(runId);
    // 这次运行原来由另一个实例驱动，它的心跳停了
    await updateRows("runs", { id: runId }, { instanceId: "dead-peer", heartbeatAt: now() - INSTANCE_STALE_MS - 5000 });
    await updateRows("session_owners", { sessionId: s.sessionId }, { ownerInstance: "dead-peer", leaseUntil: now() - 1000 });
    const r = await reclaimStaleRuns();
    assert.equal(r.resumed, 1);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(row.instanceId, INSTANCE_ID, "运行改由本实例驱动");
    const owner = await findRow("session_owners", { sessionId: s.sessionId });
    assert.equal(owner.ownerInstance, INSTANCE_ID, "先拿到了会话所有权");
    const notices = (await eventsOfRun(runId, "run_notice")).map((e) => JSON.parse(e.data).text);
    assert.ok(notices.includes(TAKEOVER_NOTICE));
  } finally {
    await s.close();
  }
});

test("别的实例持有会话所有权（租约有效）：启动接管不碰它——不 resume、不落 interrupted", async () => {
  let hang = true;
  const s = await scenario("busy-owner", { approval: false, reply: () => (hang ? { type: "hang" } : { type: "text", text: "完成" }) });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "你好");
    await s.chat.waitFor(1);
    await suspendDurableHost();
    await whenRunSettles(runId);
    await updateRows("runs", { id: runId }, { instanceId: "live-peer", heartbeatAt: now() - INSTANCE_STALE_MS - 5000 });
    await updateRows("session_owners", { sessionId: s.sessionId }, { ownerInstance: "live-peer", leaseUntil: now() + 60_000 });
    assert.equal((await settleInterruptedRunsAtStartup()).resumed, 0);
    assert.equal((await findRow("runs", { id: runId })).status, "running", "不落 interrupted");
    assert.equal(harnessRuns.has(runId), false);
    // 租约到期后才接得上
    hang = false;
    await updateRows("session_owners", { sessionId: s.sessionId }, { leaseUntil: now() - 1 });
    assert.equal((await settleInterruptedRunsAtStartup()).resumed, 1);
    assert.equal((await settled(runId)).status, "completed");
  } finally {
    await s.close();
  }
});

test("接不上的运行（发起人已不是成员）：落 interrupted、会话剩下的任务中止不执行，之后发消息照常可用", async () => {
  const other = await seedWorkspace({ workspaceId: "ws_durable_recovery_gone", userId: "u_recovery_gone" });
  const s = await (async () => {
    const chat = await startScriptedChat((r) => (toolResultText(r) ? { type: "text", text: "好" } : r.lastText.includes("新消息") ? { type: "text", text: "新消息回复" } : { type: "tool" }));
    const tool = await startCountingTool();
    const seeded = await seedCrashScenario(other.ctx, { chatBase: chat.base, toolUrl: tool.url, approval: true, label: "gone" });
    return { chat, tool, ...seeded, close: async () => (await chat.close(), await tool.close()) };
  })();
  try {
    const { runId } = await runWithHarness(other.ctx, s.agentId, s.sessionId, "帮我记一单");
    await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    await suspendDurableHost();
    await whenRunSettles(runId);
    await deleteRows("memberships", { workspaceId: other.workspaceId, userId: other.userId });
    assert.equal((await settleInterruptedRunsAtStartup()).resumed, 0);
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "interrupted");
    assert.equal((await findRows("actions", { runId }))[0].status, "expired", "审批卡失效（没有执行）");
    assert.equal(s.tool.calls(), 0);
    // 成员恢复后，这个会话能接着发消息（剩下的任务已中止，不会卡住、不会执行旧的调用）
    await insertRow("memberships", { workspaceId: other.workspaceId, userId: other.userId, role: "owner" });
    const next = await runWithHarness(other.ctx, s.agentId, s.sessionId, "新消息");
    assert.equal((await settled(next.runId)).status, "completed");
    assert.equal(s.tool.calls(), 0);
  } finally {
    await s.close();
  }
});

test("同一次启动接管里有一个会话接不上：不挡别的会话，接得上的照常跑完，接不上的落 interrupted（旧：限制 A(d) 坏会话不挡启动）", async () => {
  const gone = await seedWorkspace({ workspaceId: "ws_durable_recovery_gone2", userId: "u_recovery_gone2" });
  let hang = true;
  const reply = (r: ChatRequest): ChatReply => (hang ? { type: "hang" } : { type: "text", text: "续跑完成" });
  const good = await scenario("boot-good", { approval: false, reply });
  const badChat = await startScriptedChat(reply);
  const badTool = await startCountingTool();
  const bad = await seedCrashScenario(gone.ctx, { chatBase: badChat.base, toolUrl: badTool.url, approval: false, label: "boot-bad" });
  try {
    const g = await runWithHarness(ctx, good.agentId, good.sessionId, "你好");
    const b = await runWithHarness(gone.ctx, bad.agentId, bad.sessionId, "你好");
    await good.chat.waitFor(1);
    await badChat.waitFor(1);
    hang = false;
    await suspendDurableHost();
    await whenRunSettles(g.runId);
    await whenRunSettles(b.runId);
    await deleteRows("memberships", { workspaceId: gone.workspaceId, userId: gone.userId });
    const r = await settleInterruptedRunsAtStartup();
    assert.equal(r.resumed, 1, "接得上的那个照常接上：" + JSON.stringify(r));
    assert.equal((await settled(g.runId)).status, "completed");
    assert.equal((await findRow("runs", { id: b.runId })).status, "interrupted", "接不上的落 interrupted，不挂着");
    assert.equal((await findRow("sessions", { id: bad.sessionId })).activeRun, null, "接不上的会话锁也释放");
  } finally {
    await good.close();
    await badChat.close();
    await badTool.close();
  }
});

test("只读工具（HTTP GET）执行中服务重启：重启后安全地再取一次，不问人、不记中断（旧：限制 A-2(c) 只读工具不触发守卫）", async () => {
  const s = await scenario("mid-readonly", { approval: false, reply: (r) => (toolResultText(r) ? { type: "text", text: "查到了" } : { type: "tool" }) });
  try {
    const { resource, updateResource } = await import("../server/store.ts");
    const tool = await resource(ctx, s.toolId, "tool");
    await updateResource(ctx, tool.id, tool.name, { ...(tool.data as object), method: "GET" } as never);
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "查一下");
    await s.tool.waitFor(1);
    s.tool.setHang(false);
    await restart(runId);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.equal(s.tool.calls(), 2, "只读工具重启后重跑");
    assert.equal((await findRows("actions", { runId })).filter((a: any) => a.status === "awaiting_approval" || a.status === "rejected").length, 0, "不问人");
    assert.equal((await findRows("interrupted_effects", { sessionId: s.sessionId })).length, 0, "只读调用不记中断");
    assert.equal(s.chat.requests.at(-1)!.lastRole, "tool");
    assert.doesNotMatch(s.chat.requests.at(-1)!.lastText, /interrupted/, "模型拿到的是真实结果");
  } finally {
    await s.close();
  }
});

test("工具执行中用户插话、随后服务重启：插话不丢，接着跑之后模型读到它（旧：限制 A(f) 排队未送达的插话）", async () => {
  const s = await scenario("steer-restart", {
    approval: false,
    reply: (r) => {
      if (r.lastRole === "user" && r.lastText.includes("顺便")) return { type: "text", text: "收到补充" };
      if (r.lastRole === "tool") return { type: "text", text: "订单已记录" };
      return { type: "tool" };
    },
  });
  try {
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await s.tool.waitFor(1);
    const q = await steerKumiRun(ctx, runId, "顺便查一下昨天的数据", "followUp");
    assert.equal(q.ok, true);
    await waitRow("events", { runId, type: "queue_updated" }, (e) => JSON.parse(e.data).items?.some((i: any) => i.text === "顺便查一下昨天的数据"));
    s.tool.setHang(false);
    await restart(runId);
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    assert.ok(s.chat.requests.some((r) => r.lastRole === "user" && r.lastText.includes("顺便查一下昨天的数据")), "重启后模型读到了排队的插话");
    const transcript = await readDurableTranscript(ctx.workspaceId, s.sessionId);
    assert.ok(transcript.some((m) => m.role === "user" && m.text.includes("顺便查一下昨天的数据")), "插话进了会话记录");
    assert.equal(s.tool.calls(), 1, "非幂等工具不重跑");
  } finally {
    await s.close();
  }
});

/** 非幂等工具执行中重启，模型拿到 interrupted 后用 retryArgs 再调一次（之后收尾） */
async function interruptThenRetry(label: string, o: { retryArgs: Record<string, unknown>; agent?: Record<string, unknown> | ((toolName: string) => Record<string, unknown>) }) {
  let toolResults = 0;
  const s = await scenario(label, {
    approval: false,
    ...(o.agent ? { agent: o.agent } : {}),
    reply: (r) => {
      if (r.lastRole !== "tool") return { type: "tool" };
      toolResults++;
      return toolResults === 1 ? { type: "tool", args: o.retryArgs } : { type: "text", text: "好的" };
    },
  });
  s.tool.setHang(true);
  const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
  await s.tool.waitFor(1);
  s.tool.setHang(false);
  await restart(runId);
  return { s, runId };
}

test("中断后换了参数重调：不触发守卫，直接执行（旧：限制 A-2(b)）", async () => {
  const { s, runId } = await interruptThenRetry("retry-other-args", { retryArgs: { item: "茶叶" } });
  try {
    assert.equal((await settled(runId)).status, "completed");
    assert.equal(s.tool.calls(), 2, "不同参数照常执行");
    assert.equal((await findRows("actions", { runId })).filter((a: any) => a.status === "awaiting_approval" || a.status === "rejected").length, 0);
  } finally {
    await s.close();
  }
});

test("免确认名单里的工具中断后同参数重调，也要先问人（旧：限制 A-2(d)）", async () => {
  const { s, runId } = await interruptThenRetry("retry-auto-approve", { retryArgs: { item: "咖啡豆" }, agent: (toolName) => ({ autoApprove: [toolName] }) });
  try {
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    await decideKumiAction(ctx, card.id, false);
    assert.equal((await settled(runId)).status, "completed");
    assert.equal(s.tool.calls(), 1);
  } finally {
    await s.close();
  }
});

test("重调的确认超时不算确认过：中断记录保留，下一次同参数调用仍被拦（旧：限制 A-2(f)）", async () => {
  const { s, runId } = await interruptThenRetry("retry-timeout", { retryArgs: { item: "咖啡豆" }, agent: { approvalTimeoutSeconds: 1 } });
  try {
    const row = await settled(runId);
    assert.equal(row.status, "completed", row.error ?? "");
    const card = (await findRows("actions", { runId }))[0];
    assert.equal(card.status, "rejected");
    assert.match(card.reason ?? "", /审批超时/);
    assert.equal(s.tool.calls(), 1);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effect.acknowledgedAt, null, "超时不算人确认过");
  } finally {
    await s.close();
  }
});

test("重调的确认还在等时运行被停止：强制拒绝不算确认过，中断记录保留（旧：限制 A-2(g)）", async () => {
  const { s, runId } = await interruptThenRetry("retry-cancel", { retryArgs: { item: "咖啡豆" } });
  try {
    await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    const { cancelKumiRun } = await import("../server/engine/wiring.ts");
    await cancelKumiRun(ctx, runId);
    const row = await settled(runId);
    assert.equal(row.status, "cancelled");
    assert.equal(s.tool.calls(), 1);
    const [effect] = await findRows("interrupted_effects", { sessionId: s.sessionId });
    assert.equal(effect.acknowledgedAt, null);
  } finally {
    await s.close();
  }
});

test("重启接着跑的运行，它的事件都在原来的运行号下；之后的新运行不带旧运行的工具事件（旧：限制 A(c)）", async () => {
  const s = await scenario("events-owner", {
    approval: false,
    reply: (r) => (r.lastRole === "tool" ? { type: "text", text: "完成" } : r.lastText.includes("第二条") ? { type: "text", text: "第二条回复" } : { type: "tool" }),
  });
  try {
    s.tool.setHang(true);
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await s.tool.waitFor(1);
    s.tool.setHang(false);
    await restart(runId);
    assert.equal((await settled(runId)).status, "completed");
    const next = await runWithHarness(ctx, s.agentId, s.sessionId, "第二条");
    assert.equal((await settled(next.runId)).status, "completed");
    assert.equal((await eventsOfRun(next.runId, "tool_started")).length, 0);
    assert.equal((await eventsOfRun(next.runId, "tool_finished")).length, 0);
    assert.equal((await eventsOfRun(next.runId, "interrupted_effects")).length, 0, "中断只在接着跑的那次运行上提示一次");
    assert.equal((await eventsOfRun(runId, "tool_finished")).length, 1);
  } finally {
    await s.close();
  }
});

test("稳定性 S7（kill -9 后续跑慢）：重启接着跑的运行，工具上下文里的用户原话还在（口径、场景、时段的判断都按它；以前是空串，口径卡反复要问、模型多跑好几轮）", async () => {
  const s = await scenario("resume-user-text", { approval: false, reply: () => ({ type: "hang" }) });
  try {
    const { runOf } = await import("../server/engine/run-context.ts");
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "双 11 平台口径 ROAS 各是多少");
    await s.chat.waitFor(1);
    assert.equal(runOf(runId)?.tc.userText, "双 11 平台口径 ROAS 各是多少");
    const r = await restart(runId);
    assert.equal(r.resumed, 1);
    await s.chat.waitFor(2);
    assert.equal(runOf(runId)?.tc.userText, "双 11 平台口径 ROAS 各是多少", "续跑后用户原话还在");
    const { cancelKumiRun } = await import("../server/engine/wiring.ts");
    await cancelKumiRun(ctx, runId);
    await settled(runId);
  } finally {
    await s.close();
  }
});
