/**
 * pi-durable 运行批：durable 会话的读取路径（server/engine/durable/read.ts、session-read.ts、cards/sources.ts、sessions.ts）。
 * DurableHost + faux provider 跑一轮带工具调用的对话（含一条 kumi.hidden 隐藏提示），宿主仍开着（持有租约）时只读读出：
 *   - 会话详情只有可见消息（user / assistant / toolResult），kumi.hidden、pi.system 不在；runId 按 message_saved 对上；assistant 带 durationMs；
 *   - readEntryImage / branchMessages / sessionToolResults 也走 durable；durableUsage 与 Harness.usage 一致；
 *   - 读不抢所有权；删除会话后 session_owners / session_commits / session_meta 清掉。
 * TEST_DB 选 sqlite / pg。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("durable-session-read");
after(async () => {
  await teardownTestDb();
});

const { id, now } = await import("../server/store");
const H = await import("../server/engine/durable/host");
const own = await import("../server/engine/durable/ownership");
const X = await import("../server/engine/durable/extensions");
const { toEventRows } = await import("../server/engine/durable/events-map");
const R = await import("../server/engine/durable/read");
const SR = await import("../server/engine/session-read");
const { deleteSessionStorage } = await import("../server/engine/sessions");
const { sessionToolResults } = await import("../server/engine/cards/sources");
const piAi = await import("@earendil-works/pi-ai");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");
import type { KumiToolLike } from "../server/engine/durable/tools";
import type { ToolContext } from "../server/engine/tools";
import type { HostRunBoundary } from "../server/engine/durable/host";

const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, createModels, Type } = piAi;

const workspaceId = "ws_durable_read";
const userId = "u_durable_read";
await seedWorkspace({ workspaceId, userId, name: "Durable Read" });
const ctx = { workspaceId, userId, role: "owner" as const };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}

/** 临时设 / 清 KUMI_RUNTIME（undefined = 不在 durable 轨道），跑完复原 */
async function withRuntime<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.KUMI_RUNTIME;
  if (value === undefined) delete process.env.KUMI_RUNTIME;
  else process.env.KUMI_RUNTIME = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.KUMI_RUNTIME;
    else process.env.KUMI_RUNTIME = prev;
  }
}

function kumiTool(name: string, run: (params: any) => Promise<string>): KumiToolLike<object> {
  return {
    name,
    description: name,
    parameters: Type.Object({ id: Type.Optional(Type.String()) }),
    async execute(_id, params) {
      return { content: [{ type: "text", text: await run(params) }], details: {} };
    },
  };
}

function makeHost() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const tc = { labels: new Map(), approvalPolicy: new Map(), idempotent: new Map([["read_reference", true]]), readOnly: new Map() } as unknown as ToolContext;
  const readRef = kumiTool("read_reference", async (p) => JSON.stringify({ id: p.id ?? "as_1", total: 42, url: "https://example.com/r" }));
  const toolsExt = X.kumiToolsExtension([readRef] as never, tc);
  const approveAll = { needsApproval: () => false, decide: async () => ({ approved: true as const }) };
  const boundaries: HostRunBoundary[] = [];
  const host = new H.DurableHost({
    setup: () => ({
      models,
      extensions: [toolsExt, X.kumiApprovalExtension(approveAll), X.kumiSourcesExtension()],
      initialTools: X.initialToolSelection(toolsExt, tc),
      agent: { model: { provider: "faux", modelId: "faux-1" } },
    }),
    lease: (onLost) => ({ instance: "inst-read", leaseMs: 60_000, onLost }),
    // 与 wiring 一样把映射出的事件写进 events 表（message_saved 带条目号与运行号）
    onEvents: async ({ runId, events }) => {
      for (const row of toEventRows(events, { workspaceId, runId })) await insertRow("events", row);
    },
    onRunBoundary: (b) => void boundaries.push(b),
  });
  return { host, faux, boundaries };
}

test("durable 会话：详情只读出可见消息（无隐藏提示）、runId / durationMs 正确；其它读路径与用量；删除清掉存储与所有权", async () => {
  const t = makeHost();
  const sessionId = id("session");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_kumi", name: "durable 读", createdAt: now(), updatedAt: now() });
  const runId = id("run");
  const startedAt = now();
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: startedAt });

  assert.equal(await withRuntime(undefined, () => R.isDurableSession(workspaceId, sessionId)), false, "没有 durable 存储、也不在 durable 轨道：按旧格式");
  const s = await t.host.open({ workspaceId, sessionId });
  assert.equal(await R.isDurableSession(workspaceId, sessionId), true, "session_meta.storageVersion = 2");

  // 模型响应在调用时现造（时间戳晚于流开始，pi-ai 才会给 durationMs）
  t.faux.setResponses([
    () => fauxAssistantMessage([fauxText("我查一下。"), fauxToolCall("read_reference", { id: "as_1" }, { id: "c1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("合计 42。")]),
  ]);
  const sub = await s.submit({ content: "看看报表", runId }, { uiContext: () => "隐藏的界面状态：报表页" });
  assert.equal((await sub.wait()).status, "done");
  await until(() => t.boundaries.some((b) => b.type === "run_end"), "run_end");

  const entries = await R.durableRootEntries({ workspaceId, sessionId });
  assert.ok(entries.some((e) => e.kind === "kumi.hidden"), "隐藏提示确实落进了记录");

  // 宿主仍开着（持有租约）时只读读出
  const lease = await own.sessionOwner(sessionId);
  const detail = await SR.readSessionDetail(ctx, sessionId);
  assert.deepEqual(detail.messages.map((m) => m.role), ["user", "assistant", "toolResult", "assistant"]);
  assert.deepEqual(detail.messages.map((m) => m.content), ["看看报表", "我查一下。", "[step:c1]\n" + JSON.stringify({ id: "as_1", total: 42, url: "https://example.com/r" }), "合计 42。"]);
  assert.ok(!detail.messages.some((m) => m.content.includes("隐藏的界面状态")), "kumi.hidden 不展示");
  assert.ok(detail.messages.every((m) => m.runId === runId), "runId 按 message_saved 对上");
  assert.ok(detail.messages.every((m) => typeof m.createdAt === "number" && m.createdAt >= startedAt - 1000));
  const ids = detail.messages.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, "条目号唯一");
  for (const m of detail.messages.filter((m) => m.role === "assistant")) assert.equal(typeof (m as { durationMs?: number }).durationMs, "number", "assistant 带 durationMs");
  assert.equal((detail.messages[1].data as any).content[1].type, "toolCall", "data 是完整的模型消息");
  assert.deepEqual(detail.subRuns, []);
  assert.deepEqual(detail.runs.map((r: any) => r.id), [runId]);
  assert.deepEqual(await own.sessionOwner(sessionId), lease, "只读不动所有权");

  // memory 用的 branchMessages、卡片出处
  assert.deepEqual((await SR.branchMessages(ctx, sessionId, "main", [{ id: runId, createdAt: startedAt, finishedAt: null }])).map((m) => m.id), ids);
  assert.deepEqual(await SR.branchMessages(ctx, sessionId, "sub:x", []), []);
  const results = await sessionToolResults({ ctx, sessionId } as ToolContext, ["read_reference"]);
  assert.deepEqual(results, [{ toolCallId: "c1", tool: "read_reference", value: { id: "as_1", total: 42, url: "https://example.com/r" } }]);
  assert.equal((await R.durableEntry({ workspaceId, sessionId }, ids[1]))?.kind, "pi.assistant");
  await assert.rejects(SR.readEntryImage(ctx, sessionId, ids[0], 0), (e: any) => e.status === 404);

  // 用量：Harness.usage 口径
  const u = await s.harness.usage(cc);
  const sum = (k: "input" | "output" | "cacheRead" | "cacheWrite") => [...Object.values(u.models), ...Object.values(u.tools)].reduce((a, x) => a + x[k], 0);
  const mine = await R.durableUsage(workspaceId, sessionId);
  assert.deepEqual(mine, { input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") });
  assert.ok(mine.input > 0 && mine.output > 0);
  assert.deepEqual(await R.durableUsage(workspaceId, id("session")), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

  // 删除：先关宿主（调用方的职责），再删正文
  await t.host.close(sessionId);
  assert.equal(await countRows("session_owners", { sessionId }), 1);
  await deleteSessionStorage(ctx, sessionId);
  assert.equal(await countRows("session_owners", { sessionId }), 0);
  assert.equal(await countRows("session_commits", { sessionId }), 0);
  assert.equal(await countRows("session_meta", { sessionId }), 0);
  await t.host.closeAll();
});

test("durable 轨道下还没跑过的新会话按 durable 读（空），不为它建旧格式正文", async () => {
  const sessionId = id("session");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_kumi", name: "新会话", createdAt: now(), updatedAt: now() });
  const prev = process.env.KUMI_RUNTIME;
  process.env.KUMI_RUNTIME = "durable";
  try {
    assert.equal(await R.isDurableSession(workspaceId, sessionId), true);
    const detail = await SR.readSessionDetail(ctx, sessionId);
    assert.deepEqual(detail.messages, []);
    assert.deepEqual(await sessionToolResults({ ctx, sessionId } as ToolContext, ["read_reference"]), []);
    assert.equal(await countRows("session_meta", { sessionId }), 0, "读不建存储");
  } finally {
    if (prev === undefined) delete process.env.KUMI_RUNTIME;
    else process.env.KUMI_RUNTIME = prev;
  }
});

test("durable 轨道下只在 messages 表的老会话按旧格式读，不当成 durable", async () => {
  const sessionId = id("session");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "agent_kumi", name: "老会话", createdAt: now(), updatedAt: now() });
  await insertRow("messages", { seq: 1, id: id("m"), workspaceId, sessionId, runId: "", role: "user", content: "老问题", data: JSON.stringify({ role: "user", content: "老问题" }), createdAt: now() });
  await withRuntime("durable", async () => {
    assert.equal(await R.isDurableSession(workspaceId, sessionId), false);
    const detail = await SR.readSessionDetail(ctx, sessionId);
    assert.deepEqual(detail.messages.map((m) => m.content), ["老问题"]);
  });
});
