// 取消排队（durable 运行时）：运行中插话 / 追加后，点「取消排队」要真的撤回这条——返回 cancelled、
// 排队显示（queue_updated）去掉它、模型之后读不到它。
// 回归：排队项的 entryId 是提交号的十进制字符串，按字符串去 pi-durable 取提交（按数字作键）取不到 → 一直返回 not_found。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, findRows, stopInflightRuns } from "./helpers/db.ts";
import { startScriptedChat, startCountingTool, seedCrashScenario, type ChatReply, type ChatRequest } from "./helpers/durable-crash.ts";

await setupTestDb("durable-cancel-queued");
after(async () => {
  await teardownTestDb();
});

const { runWithHarness, whenRunSettles, decideKumiAction, steerKumiRun, cancelQueuedKumiRun, cancelKumiRun } = await import("../server/engine/wiring.ts");
const { harnessRuns } = await import("../server/engine/concurrency.ts");
const { _setApprovalPollMsForTests } = await import("../server/engine/approval.ts");
const { _setBeforeMainSubmitForTests } = await import("../server/engine/durable/kumi-run.ts");
const { durableRootEntries, displayMessage, isVisibleEntry } = await import("../server/engine/durable/read.ts");
_setApprovalPollMsForTests(30);

const { ctx } = await seedWorkspace({ workspaceId: "ws_durable_cancelq", userId: "u_cancelq" });

afterEach(async () => {
  const left = [...harnessRuns.keys()];
  if (!left.length) return;
  await stopInflightRuns();
  assert.fail("用例结束时仍有运行在途：" + left.join(", "));
});

async function waitRow(table: Parameters<typeof findRows>[0], where: Record<string, unknown>, ok: (row: any) => boolean, timeoutMs = 10_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = (await findRows(table, where)).find(ok);
    if (row) return row;
    if (Date.now() > deadline) throw new Error(`等 ${table} ${JSON.stringify(where)} 超时`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const toolResultText = (r: ChatRequest) => (r.lastRole === "tool" ? r.lastText : "");

async function scenario(label: string, reply: (r: ChatRequest) => ChatReply) {
  const chat = await startScriptedChat(reply);
  const tool = await startCountingTool();
  const seeded = await seedCrashScenario(ctx, { chatBase: chat.base, toolUrl: tool.url, approval: true, label });
  return { ...seeded, chat, tool, close: async () => { await chat.close(); await tool.close(); } };
}

for (const mode of ["steer", "followUp"] as const) {
  test(`运行中${mode === "steer" ? "插话" : "追加"}后取消排队：返回 cancelled，排队显示去掉它，模型读不到它`, async () => {
    const s = await scenario(`cancelq-${mode}`, (r) => {
      if (toolResultText(r)) return { type: "text", text: "订单已记录" };
      return { type: "tool" };
    });
    try {
      const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
      const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
      const q = await steerKumiRun(ctx, runId, "顺便备注加急", mode);
      assert.equal(q.ok, true);
      const queued = await waitRow("events", { runId, type: "queue_updated" }, (e) => JSON.parse(e.data).items?.some((i: any) => i.text === "顺便备注加急"));
      const item = JSON.parse(queued.data).items.find((i: any) => i.text === "顺便备注加急");
      assert.equal(typeof item.entryId, "string", "前端拿到的 entryId 是字符串");
      assert.equal(item.entryId, q.entryId, "排队显示里的 entryId 与插话返回的一致");

      const r = await cancelQueuedKumiRun(ctx, runId, item.entryId);
      assert.equal(r.kind, "cancelled");
      await waitRow("events", { runId, type: "queue_updated" }, (e) => Number(e.id) > Number(queued.id) && !JSON.parse(e.data).items?.some((i: any) => i.entryId === item.entryId));

      const again = await cancelQueuedKumiRun(ctx, runId, item.entryId);
      assert.notEqual(again.kind, "cancelled", "已撤回的再取消不会再报成功");
      const bogus = await cancelQueuedKumiRun(ctx, runId, "不是提交号");
      assert.equal(bogus.kind, "not_found");

      await decideKumiAction(ctx, card.id, true);
      await whenRunSettles(runId);
      const row = await findRow("runs", { id: runId });
      assert.equal(row.status, "completed", row.error ?? "");
      assert.ok(!s.chat.requests.some((x) => x.lastText.includes("顺便备注加急")), "撤回的消息没有发给模型");
    } finally {
      await s.close();
    }
  });
}

test("排队的消息已经被模型读到（已进入运行）时再点取消：返回 already_consumed，运行照常继续、不被停掉", async () => {
  const s = await scenario("cancelq-placed", (r) => {
    if (r.lastText.includes("顺便备注加急")) return { type: "hang" };
    if (toolResultText(r)) return { type: "text", text: "订单已记录" };
    return { type: "tool" };
  });
  try {
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    const q = await steerKumiRun(ctx, runId, "顺便备注加急", "followUp");
    assert.equal(q.ok, true);
    await decideKumiAction(ctx, card.id, true);
    const deadline = Date.now() + 15_000;
    while (!s.chat.requests.some((x) => x.lastText.includes("顺便备注加急"))) {
      if (Date.now() > deadline) throw new Error("模型没有读到排队的消息");
      await new Promise((r) => setTimeout(r, 20));
    }
    const r = await cancelQueuedKumiRun(ctx, runId, q.entryId!);
    assert.equal(r.kind, "already_consumed");
    await new Promise((r) => setTimeout(r, 200));
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "running", "取消排队没有停掉整个运行");
    await cancelKumiRun(ctx, runId);
    await whenRunSettles(runId);
  } finally {
    await s.close();
  }
});

// 插话先于这次运行自己的消息到达（会话 session_67f72e70… 的事故）：运行登记好之后、第一条消息提交之前要算隐藏提示，
// 这几秒里用户补了一句「可以通过 mcp」——它先进了空闲会话直接开跑，排到第一条前面、被当成孤立消息先回答，第一条反而成了排队项。
// 以提交顺序为准：第一条先进会话、先被处理；插话排在后面；取消排队撤回的是插话，不是第一条。
async function userMessages(sessionId: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await durableRootEntries({ workspaceId: ctx.workspaceId, sessionId })) {
    if (!isVisibleEntry(e)) continue;
    const m = displayMessage(e);
    if (m?.role !== "user") continue;
    out.push(typeof m.content === "string" ? m.content : (m.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join(""));
  }
  return out;
}
/** 让下一次运行的消息提交停在门口，直到 release() */
function holdMainSubmit() {
  let entered!: () => void;
  const reached = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  _setBeforeMainSubmitForTests(async () => {
    _setBeforeMainSubmitForTests(undefined);
    entered();
    await gate;
  });
  return { reached, release };
}

test("第一条消息还没提交进会话时就插话：第一条先被处理、记录里排在前面，插话排在它后面", async () => {
  const s = await scenario("order-steer-early", (r) => ({ type: "text", text: r.lastText.includes("顺便备注加急") ? "备注好了" : "订单已记录" }));
  try {
    const hold = holdMainSubmit();
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await hold.reached;
    const steering = steerKumiRun(ctx, runId, "顺便备注加急", "steer");
    await new Promise((r) => setTimeout(r, 150));
    hold.release();
    const q = await steering;
    assert.equal(q.ok, true);
    await whenRunSettles(runId);
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "completed", row.error ?? "");
    assert.ok(s.chat.requests.length >= 1);
    assert.ok(s.chat.requests[0].lastText.includes("帮我记一单"), "模型先读到的是第一条：" + s.chat.requests[0].lastText);
    assert.deepEqual(await userMessages(s.sessionId), ["帮我记一单", "顺便备注加急"], "记录里按发送顺序");
  } finally {
    _setBeforeMainSubmitForTests(undefined);
    await s.close();
  }
});

test("第一条消息还没提交时插话、随后取消这条插话：撤回的是插话（模型读不到、排队显示去掉），第一条照常处理", async () => {
  const s = await scenario("order-steer-cancel", (r) => {
    if (toolResultText(r)) return { type: "text", text: "订单已记录" };
    return { type: "tool" };
  });
  try {
    const hold = holdMainSubmit();
    const { runId } = await runWithHarness(ctx, s.agentId, s.sessionId, "帮我记一单");
    await hold.reached;
    const steering = steerKumiRun(ctx, runId, "顺便备注加急", "steer");
    await new Promise((r) => setTimeout(r, 150));
    hold.release();
    const q = await steering;
    assert.equal(q.ok, true);
    const card = await waitRow("actions", { runId }, (a) => a.status === "awaiting_approval");
    assert.ok(s.chat.requests[0].lastText.includes("帮我记一单"), "模型先读到的是第一条：" + s.chat.requests[0].lastText);
    const queued = await waitRow("events", { runId, type: "queue_updated" }, (e) => JSON.parse(e.data).items?.some((i: any) => i.entryId === q.entryId));
    const items = JSON.parse(queued.data).items;
    assert.ok(!items.some((i: any) => String(i.text).includes("帮我记一单")), "第一条不在排队里：" + JSON.stringify(items));
    assert.equal(items.find((i: any) => i.entryId === q.entryId).text, "顺便备注加急");

    const r = await cancelQueuedKumiRun(ctx, runId, q.entryId!);
    assert.equal(r.kind, "cancelled");
    await waitRow("events", { runId, type: "queue_updated" }, (e) => Number(e.id) > Number(queued.id) && !JSON.parse(e.data).items?.some((i: any) => i.entryId === q.entryId));

    await decideKumiAction(ctx, card.id, true);
    await whenRunSettles(runId);
    const row = await findRow("runs", { id: runId });
    assert.equal(row.status, "completed", row.error ?? "");
    assert.ok(!s.chat.requests.some((x) => x.lastText.includes("顺便备注加急")), "撤回的插话没有发给模型");
    assert.deepEqual(await userMessages(s.sessionId), ["帮我记一单"], "记录里只有第一条");
  } finally {
    _setBeforeMainSubmitForTests(undefined);
    await s.close();
  }
});
